import { Button, Separator, Spinner, Text, XStack, YStack } from '@hanzo/gui'
import { Laptop, Play, RefreshCw, Square, Trash2 } from '@hanzogui/lucide-icons-2'
import { useState } from 'react'

import { PrivateModelBadges } from '@/components/private-model-badges'
import {
  SETTINGS_CARD_BG,
  SETTINGS_CARD_BORDER,
  SETTINGS_ICON_BG,
  SETTINGS_ROW_DIVIDER,
} from '@/components/settings/primitives'
import type { DeviceShareScope, LinkedPrivateDevice } from '@/lib/private-ai'

const SHARE_SCOPES: { value: DeviceShareScope; label: string }[] = [
  { value: 'private', label: 'Private' },
  { value: 'devices', label: 'Devices' },
  { value: 'team', label: 'Team' },
  { value: 'org', label: 'Org' },
]

function availabilityText(state: LinkedPrivateDevice['availability']): string {
  switch (state) {
    case 'online':
      return 'Online'
    case 'sleeping':
      return 'Sleeping'
    case 'revoked':
      return 'Revoked'
    default:
      return 'Offline'
  }
}

export function DevicesSection(props: {
  signedIn: boolean
  devices: LinkedPrivateDevice[]
  loading: boolean
  error: string | null
  onRefresh(): void
  onShareScope(deviceId: string, scope: DeviceShareScope): Promise<void>
  onControlModel(deviceId: string, action: 'start' | 'stop', modelId: string): Promise<void>
  onRevoke(deviceId: string): Promise<void>
}) {
  const [busyKey, setBusyKey] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)

  async function runAction(key: string, fn: () => Promise<void>) {
    if (busyKey) return
    setBusyKey(key)
    setActionError(null)
    try {
      await fn()
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Action failed.')
    } finally {
      setBusyKey(null)
    }
  }

  return (
    <YStack gap="$1.5">
      <XStack items="center" justify="space-between" px="$1">
        <Text
          color="rgba(250,250,250,0.48)"
          fontSize={11}
          fontWeight="600"
          letterSpacing={1.1}
        >
          DEVICES
        </Text>
        {props.signedIn ? (
          <Button
            size="$2"
            circular
            chromeless
            icon={props.loading ? <Spinner size="small" color="#a1a1aa" /> : <RefreshCw size={13} color="#a1a1aa" />}
            onPress={props.onRefresh}
            aria-label="Refresh linked devices"
          />
        ) : null}
      </XStack>

      <YStack
        bg={SETTINGS_CARD_BG}
        borderWidth={1}
        borderColor={SETTINGS_CARD_BORDER}
        rounded="$4"
        overflow="hidden"
      >
        {actionError ? (
          <YStack px="$3.5" py="$2.5" borderBottomWidth={1} borderColor={SETTINGS_ROW_DIVIDER}>
            <Text color="#fafafa" fontSize={12} lineHeight={17}>
              {actionError}
            </Text>
          </YStack>
        ) : null}

        {!props.signedIn ? (
          <YStack px="$3.5" py="$3.5" gap="$1">
            <Text color="#fafafa" fontSize={14} fontWeight="500">
              Sign in to link devices
            </Text>
            <Text color="rgba(250,250,250,0.48)" fontSize={12} lineHeight={17}>
              Authorized machines run private models remotely over encrypted ZAP.
            </Text>
          </YStack>
        ) : props.loading && props.devices.length === 0 ? (
          <XStack px="$3.5" py="$3.5" items="center" gap="$2.5">
            <Spinner size="small" color="#a1a1aa" />
            <Text color="rgba(250,250,250,0.58)" fontSize={13}>
              Loading linked devices
            </Text>
          </XStack>
        ) : props.devices.length === 0 ? (
          <YStack px="$3.5" py="$3.5" gap="$1">
            <Text color="#fafafa" fontSize={14} fontWeight="500">
              No linked devices
            </Text>
            <Text color="rgba(250,250,250,0.48)" fontSize={12} lineHeight={17}>
              {props.error ?? 'Sign in on Hanzo Desktop to authorize a machine for private remote inference.'}
            </Text>
          </YStack>
        ) : (
          props.devices.map((device, idx) => {
            const online = device.availability === 'online'
            const revoking = busyKey === `revoke:${device.id}`
            return (
              <YStack key={device.id}>
                {idx > 0 ? <Separator borderColor={SETTINGS_ROW_DIVIDER} /> : null}
                <YStack px="$3.5" py="$3" gap="$2.5">
                  <XStack items="center" justify="space-between" gap="$2.5">
                    <XStack items="center" gap="$2.5" flex={1}>
                      <YStack
                        width={30}
                        height={30}
                        rounded={8}
                        bg={SETTINGS_ICON_BG}
                        borderWidth={1}
                        borderColor="rgba(255,255,255,0.06)"
                        items="center"
                        justify="center"
                      >
                        <Laptop size={15} color="#fafafa" />
                      </YStack>
                      <YStack flex={1} gap={2}>
                        <XStack items="center" gap="$2">
                          <YStack
                            width={7}
                            height={7}
                            rounded={9999}
                            bg={online ? '#ffffff' : 'transparent'}
                            borderWidth={1}
                            borderColor={online ? '#ffffff' : 'rgba(255,255,255,0.35)'}
                          />
                          <Text color="#fafafa" fontSize={14} fontWeight="600" numberOfLines={1} flex={1}>
                            {device.name}
                          </Text>
                        </XStack>
                        <Text color="rgba(250,250,250,0.48)" fontSize={12} numberOfLines={1}>
                          {device.hardwareSummary} · {availabilityText(device.availability)}
                        </Text>
                      </YStack>
                    </XStack>

                    <Button
                      size="$2"
                      height={30}
                      px="$2.5"
                      bg="#16161c"
                      borderWidth={1}
                      borderColor="rgba(255,255,255,0.12)"
                      color="#fafafa"
                      fontSize={11}
                      fontWeight="500"
                      rounded={9999}
                      disabled={Boolean(busyKey)}
                      icon={revoking ? <Spinner size="small" color="#fafafa" /> : <Trash2 size={12} color="#fafafa" />}
                      onPress={() => void runAction(`revoke:${device.id}`, () => props.onRevoke(device.id))}
                      aria-label={`Revoke ${device.name}`}
                    >
                      Revoke
                    </Button>
                  </XStack>

                  <XStack items="center" justify="space-between" gap="$2" flexWrap="wrap">
                    <Text color="rgba(250,250,250,0.45)" fontSize={11}>
                      Share scope
                    </Text>
                    <XStack
                      bg="#000000"
                      borderWidth={1}
                      borderColor="rgba(255,255,255,0.1)"
                      rounded={9999}
                      p={2}
                      gap={2}
                    >
                      {SHARE_SCOPES.map((scope) => {
                        const active = device.shareScope === scope.value
                        return (
                          <Button
                            key={scope.value}
                            size="$2"
                            height={26}
                            px="$2"
                            rounded={9999}
                            bg={active ? '#ffffff' : 'transparent'}
                            color={active ? '#09090b' : 'rgba(255,255,255,0.62)'}
                            fontSize={11}
                            fontWeight={active ? '600' : '500'}
                            disabled={Boolean(busyKey)}
                            onPress={() =>
                              void runAction(`scope:${device.id}:${scope.value}`, () =>
                                props.onShareScope(device.id, scope.value)
                              )
                            }
                          >
                            {scope.label}
                          </Button>
                        )
                      })}
                    </XStack>
                  </XStack>

                  {device.models.length > 0 ? (
                    <YStack
                      bg="#000000"
                      borderWidth={1}
                      borderColor="rgba(255,255,255,0.06)"
                      rounded="$3"
                      overflow="hidden"
                    >
                      {device.models.map((item, mIdx) => {
                        const actionKey = `ctrl:${device.id}:${item.modelId}`
                        const controlling = busyKey === actionKey
                        return (
                          <XStack
                            key={item.id}
                            px="$3"
                            py="$2"
                            minH={42}
                            items="center"
                            justify="space-between"
                            gap="$2"
                            borderTopWidth={mIdx > 0 ? 1 : 0}
                            borderColor="rgba(255,255,255,0.06)"
                          >
                            <YStack flex={1} minW={0} gap={3}>
                              <Text color="#fafafa" fontSize={13} fontWeight="500" numberOfLines={1}>
                                {item.title}
                              </Text>
                              <XStack items="center" gap="$1.5" flexWrap="wrap">
                                <Text color="rgba(250,250,250,0.44)" fontSize={11} numberOfLines={1}>
                                  {item.variantLabel} · {item.running && online ? 'Running' : 'Stopped'}
                                </Text>
                                <PrivateModelBadges
                                  stabilityTier={item.stabilityTier}
                                  stabilityLabel={item.stabilityLabel}
                                  privateScopeLabel={item.privateScopeLabel}
                                />
                              </XStack>
                            </YStack>
                            {online ? (
                              <Button
                                size="$2"
                                height={28}
                                px="$2.5"
                                shrink={0}
                                rounded={9999}
                                bg={item.running ? '#16161c' : '#ffffff'}
                                borderWidth={1}
                                borderColor={item.running ? 'rgba(255,255,255,0.14)' : '#ffffff'}
                                color={item.running ? '#fafafa' : '#09090b'}
                                fontSize={11}
                                fontWeight="600"
                                disabled={Boolean(busyKey)}
                                icon={
                                  controlling ? (
                                    <Spinner size="small" color={item.running ? '#fafafa' : '#09090b'} />
                                  ) : item.running ? (
                                    <Square size={10} color="#fafafa" />
                                  ) : (
                                    <Play size={10} color="#09090b" />
                                  )
                                }
                                onPress={() =>
                                  void runAction(actionKey, () =>
                                    props.onControlModel(device.id, item.running ? 'stop' : 'start', item.modelId)
                                  )
                                }
                              >
                                {item.running ? 'Stop' : 'Start'}
                              </Button>
                            ) : null}
                          </XStack>
                        )
                      })}
                    </YStack>
                  ) : null}
                </YStack>
              </YStack>
            )
          })
        )}
      </YStack>
    </YStack>
  )
}
