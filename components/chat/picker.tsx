import { Button, Input, ScrollView, Sheet, Spinner, Text, XStack, YStack } from '@hanzo/gui'
import { Check, Play, RefreshCw, Search, Square, Star, X } from '@hanzogui/lucide-icons-2'
import { useMemo, useState } from 'react'
import { useSafeAreaInsets } from 'react-native-safe-area-context'

import { PrivateModelBadges } from '@/components/private-model-badges'
import type { Refusal } from '@/lib/api'
import {
  classifyPrivateModelStability,
  formatModelDisplay,
  supportsReasoning,
  type LinkedPrivateDevice,
  type ReasoningEffort,
} from '@/lib/private-ai'

const EFFORT_OPTIONS: { value: ReasoningEffort; label: string }[] = [
  { value: 'off', label: 'Off' },
  { value: 'low', label: 'Low' },
  { value: 'medium', label: 'Medium' },
  { value: 'high', label: 'High' },
]

function availabilityLabel(state: LinkedPrivateDevice['availability']): string {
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

function StatusDot({ active }: { active: boolean }) {
  return (
    <YStack
      width={7}
      height={7}
      rounded={9999}
      bg={active ? '#ffffff' : 'transparent'}
      borderWidth={1}
      borderColor={active ? '#ffffff' : 'rgba(255,255,255,0.35)'}
    />
  )
}

export function Picker(props: {
  open: boolean
  onClose(): void
  model: string | null
  ids: string[] | null
  note: Refusal | null
  devices: LinkedPrivateDevice[]
  devicesLoading: boolean
  devicesError: string | null
  favorites: string[]
  reasoningEffort: ReasoningEffort
  onPick(id: string): void
  onReload(): void
  onToggleFavorite(id: string): void
  onReasoningEffort(effort: ReasoningEffort): void
  onControlModel(deviceId: string, action: 'start' | 'stop', modelId: string): Promise<void>
  onOpenDevicesSettings(): void
}) {
  const insets = useSafeAreaInsets()
  const [query, setQuery] = useState('')
  const [busyKey, setBusyKey] = useState<string | null>(null)
  const [controlNote, setControlNote] = useState<string | null>(null)

  const needle = query.trim().toLowerCase()
  const showReasoning = supportsReasoning(props.model)

  const favoriteSet = useMemo(() => new Set(props.favorites), [props.favorites])

  const filteredFavorites = useMemo(() => {
    if (!props.favorites.length) return []
    return props.favorites.filter((fav) => {
      if (!needle) return true
      const display = formatModelDisplay(fav, props.devices)
      const stability = display.location === 'cloud' ? null : classifyPrivateModelStability(fav)
      const hay =
        `${fav} ${display.title} ${display.subtitle ?? ''} ${stability?.stabilityLabel ?? ''} ${stability?.privateScopeLabel ?? ''}`.toLowerCase()
      return hay.includes(needle)
    })
  }, [props.favorites, props.devices, needle])

  const filteredDevices = useMemo(() => {
    if (!needle) return props.devices
    return props.devices
      .map((device) => {
        const deviceMatches = `${device.name} ${device.hardwareSummary}`.toLowerCase().includes(needle)
        const matchingModels = deviceMatches
          ? device.models
          : device.models.filter((m) =>
              `${m.title} ${m.modelId} ${m.variantLabel} ${m.stabilityLabel ?? ''} ${m.privateScopeLabel ?? ''}`
                .toLowerCase()
                .includes(needle)
            )
        if (!deviceMatches && matchingModels.length === 0) return null
        return { ...device, models: matchingModels }
      })
      .filter((d): d is LinkedPrivateDevice => d !== null)
  }, [props.devices, needle])

  const filteredCloud = useMemo(() => {
    const list = props.ids ?? []
    if (!needle) return list
    return list.filter((id) => id.toLowerCase().includes(needle))
  }, [props.ids, needle])

  async function handleControl(deviceId: string, action: 'start' | 'stop', modelId: string) {
    const key = `${deviceId}:${modelId}`
    if (busyKey) return
    setBusyKey(key)
    setControlNote(null)
    try {
      await props.onControlModel(deviceId, action, modelId)
    } catch (err) {
      setControlNote(err instanceof Error ? err.message : `Could not ${action} ${modelId}.`)
    } finally {
      setBusyKey(null)
    }
  }

  return (
    <Sheet
      modal
      open={props.open}
      onOpenChange={(open: boolean) => {
        if (!open) {
          setQuery('')
          setControlNote(null)
          props.onClose()
        }
      }}
      snapPointsMode="percent"
      snapPoints={[82]}
      dismissOnSnapToBottom
    >
      <Sheet.Overlay bg="rgba(0,0,0,0.72)" />
      <Sheet.Frame
        bg="#000000"
        borderTopWidth={1}
        borderColor="rgba(255,255,255,0.12)"
        rounded="$6"
        pb={Math.max(insets.bottom, 16)}
      >
        <Sheet.Handle bg="rgba(255,255,255,0.24)" />

        <YStack px="$4" pt="$2" pb="$3" gap="$3" borderBottomWidth={1} borderColor="rgba(255,255,255,0.08)">
          <XStack items="center" justify="space-between">
            <Text color="#ffffff" fontSize={17} fontWeight="600">
              Models
            </Text>
            <Button
              size="$2.5"
              circular
              chromeless
              icon={<RefreshCw size={15} color="#a1a1aa" />}
              onPress={props.onReload}
              aria-label="Refresh models and devices"
            />
          </XStack>

          <XStack
            bg="#0d0d10"
            borderWidth={1}
            borderColor="rgba(255,255,255,0.1)"
            rounded="$4"
            px="$3"
            height={42}
            items="center"
            gap="$2"
          >
            <Search size={15} color="#71717a" />
            <Input
              flex={1}
              value={query}
              onChangeText={setQuery}
              placeholder="Search favorites, devices, or cloud"
              placeholderTextColor="$color10"
              bg="transparent"
              borderWidth={0}
              px={0}
              height={40}
              color="#ffffff"
              fontSize={14}
              autoCapitalize="none"
              autoCorrect={false}
            />
            {query.length > 0 ? (
              <Button
                size="$2"
                circular
                chromeless
                icon={<X size={14} color="#a1a1aa" />}
                onPress={() => setQuery('')}
                aria-label="Clear search"
              />
            ) : null}
          </XStack>

          {showReasoning ? (
            <XStack items="center" justify="space-between" gap="$2" flexWrap="wrap">
              <Text color="rgba(255,255,255,0.58)" fontSize={12} fontWeight="500">
                Reasoning
              </Text>
              <XStack
                bg="#0d0d10"
                borderWidth={1}
                borderColor="rgba(255,255,255,0.1)"
                rounded={9999}
                p={2}
                gap={2}
              >
                {EFFORT_OPTIONS.map((opt) => {
                  const active = props.reasoningEffort === opt.value
                  return (
                    <Button
                      key={opt.value}
                      size="$2"
                      height={28}
                      px="$2.5"
                      rounded={9999}
                      bg={active ? '#ffffff' : 'transparent'}
                      color={active ? '#09090b' : 'rgba(255,255,255,0.68)'}
                      fontSize={12}
                      fontWeight={active ? '600' : '500'}
                      onPress={() => props.onReasoningEffort(opt.value)}
                    >
                      {opt.label}
                    </Button>
                  )
                })}
              </XStack>
            </XStack>
          ) : null}
        </YStack>

        <ScrollView flex={1} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
          <YStack px="$4" py="$3" gap="$4">
            {controlNote ? (
              <YStack
                px="$3"
                py="$2.5"
                bg="#0d0d10"
                borderWidth={1}
                borderColor="rgba(255,255,255,0.14)"
                rounded="$3"
              >
                <Text color="#fafafa" fontSize={12} lineHeight={17}>
                  {controlNote}
                </Text>
              </YStack>
            ) : null}

            {filteredFavorites.length > 0 ? (
              <YStack gap="$1.5">
                <Text color="rgba(255,255,255,0.48)" fontSize={11} fontWeight="600" letterSpacing={1}>
                  FAVORITES
                </Text>
                <YStack
                  bg="#0d0d10"
                  borderWidth={1}
                  borderColor="rgba(255,255,255,0.08)"
                  rounded="$4"
                  overflow="hidden"
                >
                  {filteredFavorites.map((fav, idx) => {
                    const display = formatModelDisplay(fav, props.devices)
                    const stability = display.location === 'cloud' ? null : classifyPrivateModelStability(fav)
                    const selected = fav === props.model
                    return (
                      <XStack
                        key={fav}
                        minH={48}
                        px="$3.5"
                        py="$2.5"
                        items="center"
                        justify="space-between"
                        gap="$2"
                        borderTopWidth={idx > 0 ? 1 : 0}
                        borderColor="rgba(255,255,255,0.06)"
                        pressStyle={{ bg: 'rgba(255,255,255,0.05)' }}
                        onPress={() => {
                          props.onPick(fav)
                          props.onClose()
                        }}
                      >
                        <YStack flex={1} minW={0} gap={3}>
                          <Text color={selected ? '#ffffff' : '#e4e4e7'} fontSize={14} fontWeight={selected ? '600' : '500'} numberOfLines={1}>
                            {display.title}
                          </Text>
                          <XStack items="center" gap="$1.5" flexWrap="wrap">
                            <Text color="rgba(255,255,255,0.45)" fontSize={11} numberOfLines={1}>
                              {display.subtitle ?? 'Cloud'}
                            </Text>
                            {stability ? (
                              <PrivateModelBadges
                                stabilityTier={stability.stabilityTier}
                                stabilityLabel={stability.stabilityLabel}
                                privateScopeLabel={stability.privateScopeLabel}
                              />
                            ) : null}
                          </XStack>
                        </YStack>
                        <XStack items="center" gap="$1.5">
                          {selected ? <Check size={15} color="#ffffff" /> : null}
                          <Button
                            size="$2.5"
                            circular
                            chromeless
                            icon={<Star size={15} color="#ffffff" fill="#ffffff" />}
                            onPress={() => props.onToggleFavorite(fav)}
                            aria-label={`Remove ${display.title} from favorites`}
                          />
                        </XStack>
                      </XStack>
                    )
                  })}
                </YStack>
              </YStack>
            ) : null}

            <YStack gap="$2">
              <XStack items="center" justify="space-between">
                <Text color="rgba(255,255,255,0.48)" fontSize={11} fontWeight="600" letterSpacing={1}>
                  LOCAL PRIVATE AI
                </Text>
                <Text color="rgba(255,255,255,0.38)" fontSize={11}>
                  Private remote
                </Text>
              </XStack>

              {props.devicesLoading && props.devices.length === 0 ? (
                <XStack
                  px="$3.5"
                  py="$3.5"
                  bg="#0d0d10"
                  borderWidth={1}
                  borderColor="rgba(255,255,255,0.08)"
                  rounded="$4"
                  items="center"
                  gap="$2.5"
                >
                  <Spinner size="small" color="#a1a1aa" />
                  <Text color="rgba(255,255,255,0.58)" fontSize={13}>
                    Checking linked devices
                  </Text>
                </XStack>
              ) : props.devices.length === 0 ? (
                <YStack
                  p="$3.5"
                  bg="#0d0d10"
                  borderWidth={1}
                  borderColor="rgba(255,255,255,0.08)"
                  rounded="$4"
                  gap="$2.5"
                >
                  <Text color="#fafafa" fontSize={13} fontWeight="500">
                    No private devices linked
                  </Text>
                  <Text color="rgba(255,255,255,0.5)" fontSize={12} lineHeight={18}>
                    {props.devicesError ??
                      'Link Hanzo Desktop to run private local models remotely without routing through Cloud.'}
                  </Text>
                  <XStack>
                    <Button
                      size="$2.5"
                      height={36}
                      px="$3"
                      bg="#ffffff"
                      color="#09090b"
                      fontSize={12}
                      fontWeight="600"
                      rounded={9999}
                      onPress={() => {
                        props.onClose()
                        props.onOpenDevicesSettings()
                      }}
                    >
                      Devices in Settings
                    </Button>
                  </XStack>
                </YStack>
              ) : filteredDevices.length === 0 ? (
                <YStack
                  px="$3.5"
                  py="$3"
                  bg="#0d0d10"
                  borderWidth={1}
                  borderColor="rgba(255,255,255,0.08)"
                  rounded="$4"
                >
                  <Text color="rgba(255,255,255,0.5)" fontSize={13}>
                    No linked device models match “{query.trim()}”.
                  </Text>
                </YStack>
              ) : (
                <YStack gap="$2.5">
                  {filteredDevices.map((device) => {
                    const online = device.availability === 'online'
                    return (
                      <YStack
                        key={device.id}
                        bg="#0d0d10"
                        borderWidth={1}
                        borderColor="rgba(255,255,255,0.08)"
                        rounded="$4"
                        overflow="hidden"
                      >
                        <XStack
                          px="$3.5"
                          py="$2.5"
                          items="center"
                          justify="space-between"
                          borderBottomWidth={1}
                          borderColor="rgba(255,255,255,0.06)"
                        >
                          <XStack items="center" gap="$2" flex={1}>
                            <StatusDot active={online} />
                            <YStack flex={1}>
                              <Text color="#ffffff" fontSize={13} fontWeight="600" numberOfLines={1}>
                                {device.name}
                              </Text>
                              <Text color="rgba(255,255,255,0.44)" fontSize={11} numberOfLines={1}>
                                {device.hardwareSummary}
                              </Text>
                            </YStack>
                          </XStack>
                          <Text color={online ? 'rgba(255,255,255,0.78)' : 'rgba(255,255,255,0.38)'} fontSize={11}>
                            {availabilityLabel(device.availability)}
                          </Text>
                        </XStack>

                        {device.models.length === 0 ? (
                          <XStack px="$3.5" py="$3" items="center" justify="space-between">
                            <Text color="rgba(255,255,255,0.45)" fontSize={12}>
                              {online ? 'No models loaded on this machine.' : 'Device offline — reconnect to run locally.'}
                            </Text>
                          </XStack>
                        ) : (
                          device.models.map((item, idx) => {
                            const selected = props.model === item.id
                            const starred = favoriteSet.has(item.id)
                            const key = `${device.id}:${item.modelId}`
                            const controlling = busyKey === key
                            return (
                              <XStack
                                key={item.id}
                                minH={48}
                                px="$3.5"
                                py="$2.5"
                                items="center"
                                justify="space-between"
                                gap="$2"
                                borderTopWidth={idx > 0 ? 1 : 0}
                                borderColor="rgba(255,255,255,0.06)"
                                opacity={online ? 1 : 0.55}
                                pressStyle={{ bg: 'rgba(255,255,255,0.05)' }}
                                onPress={() => {
                                  props.onPick(item.id)
                                  props.onClose()
                                }}
                              >
                                <XStack items="center" gap="$2.5" flex={1} minW={0}>
                                  <StatusDot active={online && item.running} />
                                  <YStack flex={1} minW={0} gap={3}>
                                    <Text
                                      color={selected ? '#ffffff' : '#e4e4e7'}
                                      fontSize={14}
                                      fontWeight={selected ? '600' : '500'}
                                      numberOfLines={1}
                                    >
                                      {item.title}
                                    </Text>
                                    <XStack items="center" gap="$1.5" flexWrap="wrap">
                                      <Text color="rgba(255,255,255,0.45)" fontSize={11} numberOfLines={1}>
                                        {item.variantLabel}
                                      </Text>
                                      <PrivateModelBadges
                                        stabilityTier={item.stabilityTier}
                                        stabilityLabel={item.stabilityLabel}
                                        privateScopeLabel={item.privateScopeLabel}
                                      />
                                    </XStack>
                                  </YStack>
                                </XStack>

                                <XStack items="center" gap="$1.5" shrink={0}>
                                  {online ? (
                                    <Button
                                      size="$2"
                                      height={30}
                                      px="$2.5"
                                      rounded={9999}
                                      bg={item.running ? '#18181d' : '#ffffff'}
                                      borderWidth={1}
                                      borderColor={item.running ? 'rgba(255,255,255,0.14)' : '#ffffff'}
                                      color={item.running ? '#fafafa' : '#09090b'}
                                      fontSize={11}
                                      fontWeight="600"
                                      disabled={controlling}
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
                                        void handleControl(device.id, item.running ? 'stop' : 'start', item.modelId)
                                      }
                                    >
                                      {item.running ? 'Stop' : 'Start'}
                                    </Button>
                                  ) : null}
                                  {selected ? <Check size={15} color="#ffffff" /> : null}
                                  <Button
                                    size="$2.5"
                                    circular
                                    chromeless
                                    icon={
                                      <Star
                                        size={15}
                                        color={starred ? '#ffffff' : 'rgba(255,255,255,0.35)'}
                                        fill={starred ? '#ffffff' : 'none'}
                                      />
                                    }
                                    onPress={() => props.onToggleFavorite(item.id)}
                                    aria-label={starred ? `Unfavorite ${item.title}` : `Favorite ${item.title}`}
                                  />
                                </XStack>
                              </XStack>
                            )
                          })
                        )}
                      </YStack>
                    )
                  })}
                </YStack>
              )}
            </YStack>

            <YStack gap="$1.5">
              <XStack items="center" justify="space-between">
                <Text color="rgba(255,255,255,0.48)" fontSize={11} fontWeight="600" letterSpacing={1}>
                  CLOUD
                </Text>
                <Text color="rgba(255,255,255,0.38)" fontSize={11}>
                  api.hanzo.ai
                </Text>
              </XStack>

              {props.ids === null && !props.note ? (
                <XStack
                  px="$3.5"
                  py="$4"
                  bg="#0d0d10"
                  borderWidth={1}
                  borderColor="rgba(255,255,255,0.08)"
                  rounded="$4"
                  items="center"
                  justify="center"
                  gap="$2.5"
                >
                  <Spinner size="small" color="#a1a1aa" />
                  <Text color="rgba(255,255,255,0.58)" fontSize={13}>
                    Loading catalog
                  </Text>
                </XStack>
              ) : props.note ? (
                <YStack
                  p="$4"
                  bg="#0d0d10"
                  borderWidth={1}
                  borderColor="rgba(255,255,255,0.08)"
                  rounded="$4"
                  items="center"
                  gap="$2.5"
                >
                  <Text color="#fafafa" fontSize={13} text="center" lineHeight={19}>
                    {props.note.message}
                  </Text>
                  {props.note.kind === 'service' ? (
                    <Button
                      size="$2.5"
                      height={36}
                      px="$3.5"
                      bg="#ffffff"
                      color="#09090b"
                      fontWeight="600"
                      rounded={9999}
                      onPress={props.onReload}
                    >
                      Reload
                    </Button>
                  ) : null}
                </YStack>
              ) : filteredCloud.length === 0 ? (
                <YStack
                  px="$3.5"
                  py="$3.5"
                  bg="#0d0d10"
                  borderWidth={1}
                  borderColor="rgba(255,255,255,0.08)"
                  rounded="$4"
                >
                  <Text color="rgba(255,255,255,0.5)" fontSize={13}>
                    {needle ? `No cloud models match “${query.trim()}”.` : 'The catalog returned no models.'}
                  </Text>
                </YStack>
              ) : (
                <YStack
                  bg="#0d0d10"
                  borderWidth={1}
                  borderColor="rgba(255,255,255,0.08)"
                  rounded="$4"
                  overflow="hidden"
                >
                  {filteredCloud.map((id, idx) => {
                    const selected = id === props.model
                    const starred = favoriteSet.has(id)
                    return (
                      <XStack
                        key={id}
                        minH={46}
                        px="$3.5"
                        py="$2.5"
                        items="center"
                        justify="space-between"
                        gap="$2"
                        borderTopWidth={idx > 0 ? 1 : 0}
                        borderColor="rgba(255,255,255,0.06)"
                        pressStyle={{ bg: 'rgba(255,255,255,0.05)' }}
                        onPress={() => {
                          props.onPick(id)
                          props.onClose()
                        }}
                      >
                        <Text
                          flex={1}
                          color={selected ? '#ffffff' : '#d4d4d8'}
                          fontSize={14}
                          fontWeight={selected ? '600' : '400'}
                          numberOfLines={1}
                        >
                          {id}
                        </Text>
                        <XStack items="center" gap="$1.5">
                          {selected ? <Check size={15} color="#ffffff" /> : null}
                          <Button
                            size="$2.5"
                            circular
                            chromeless
                            icon={
                              <Star
                                size={15}
                                color={starred ? '#ffffff' : 'rgba(255,255,255,0.35)'}
                                fill={starred ? '#ffffff' : 'none'}
                              />
                            }
                            onPress={() => props.onToggleFavorite(id)}
                            aria-label={starred ? `Unfavorite ${id}` : `Favorite ${id}`}
                          />
                        </XStack>
                      </XStack>
                    )
                  })}
                </YStack>
              )}
            </YStack>
          </YStack>
        </ScrollView>
      </Sheet.Frame>
    </Sheet>
  )
}
