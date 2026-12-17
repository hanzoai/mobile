import { Button, Card, Text, XStack, YStack } from '@hanzo/gui'
import { ChevronDown, Ghost, Trash2, X } from '@hanzogui/lucide-icons-2'
import { useFocusEffect, useRouter } from 'expo-router'
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { FlatList, KeyboardAvoidingView, Platform } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'

import { refuse, type Refusal } from '@/lib/api'
import { activeBrand } from '@/lib/brand'
import { defaultModel, models, vision } from '@/lib/models'
import * as prefs from '@/lib/prefs'
import {
  controlRemoteModel,
  fetchLinkedPrivateDevices,
  formatModelDisplay,
  isPrivateModelId,
  parseModelRef,
  toggleFavorite,
  type LinkedPrivateDevice,
  type ReasoningEffort,
} from '@/lib/private-ai'
import { token } from '@/lib/store'

import { Composer } from './composer'
import type { Shot } from './draft'
import * as history from './history'
import { Bubble } from './message'
import type { Message } from './message'
import { Picker } from './picker'
import { turn } from './turn'

let seq = 0
function id(): string {
  return `m-${Date.now().toString(36)}-${++seq}`
}

function note(text: string): Message {
  return { id: id(), role: 'note', text, at: Date.now() }
}

// The one chat surface, mounted twice: the tab, and /chat/private with
// ephemeral set — same components, same turn, no second implementation. The
// ephemeral mount persists nothing and starts empty every time.
export function Chat({ ephemeral }: { ephemeral?: boolean }) {
  const router = useRouter()
  const insets = useSafeAreaInsets()
  const list = useRef<FlatList<Message>>(null)
  const abort = useRef<AbortController | null>(null)
  const currentPrefs = useSyncExternalStore(prefs.subscribe, prefs.snapshot)

  const [signed, setSigned] = useState<boolean | null>(null)
  const [guest, setGuest] = useState<boolean>(false)
  const [messages, setMessages] = useState<Message[]>([])
  const [loaded, setLoaded] = useState(ephemeral === true)
  const [streaming, setStreaming] = useState(false)
  const [model, setModel] = useState<string | null>(null)
  const [ids, setIds] = useState<string[] | null>(null)
  const [catalogNote, setCatalogNote] = useState<Refusal | null>(null)
  const [devices, setDevices] = useState<LinkedPrivateDevice[]>([])
  const [devicesLoading, setDevicesLoading] = useState(false)
  const [devicesError, setDevicesError] = useState<string | null>(null)
  const [picking, setPicking] = useState(false)

  const refreshDevices = useCallback(() => {
    setDevicesLoading(true)
    setDevicesError(null)
    fetchLinkedPrivateDevices()
      .then((found) => {
        setDevices(found)
      })
      .catch((error) => {
        setDevicesError(refuse(error).message)
      })
      .finally(() => {
        setDevicesLoading(false)
      })
  }, [])

  // Re-check the credential on every focus so returning from /auth or from a
  // sign-out in Settings flips the surface without a restart.
  useFocusEffect(
    useCallback(() => {
      let live = true
      Promise.all([token(), prefs.hydrate()]).then(([value, loadedPrefs]) => {
        if (!live) return
        setGuest(loadedPrefs.guestMode)
        setSigned(value !== null)
        if (value !== null) refreshDevices()
      })
      return () => {
        live = false
      }
    }, [refreshDevices])
  )

  const catalog = useCallback(() => {
    setCatalogNote(null)
    models()
      .then((loaded) => {
        setIds(loaded)
        setModel((current) => current ?? defaultModel(loaded))
      })
      .catch((error) => {
        setIds(null)
        setCatalogNote(refuse(error))
      })
    refreshDevices()
  }, [refreshDevices])

  useEffect(() => {
    if (signed) catalog()
  }, [signed, catalog])

  useEffect(() => {
    if (ephemeral || !signed || loaded) return
    history.load().then((stored) => {
      setMessages((current) => (current.length ? current : stored))
      setLoaded(true)
    })
  }, [ephemeral, signed, loaded])

  useEffect(() => {
    if (!ephemeral && loaded) void history.save(messages)
  }, [ephemeral, loaded, messages])

  useEffect(() => {
    if (!ephemeral && signed === false && !guest) {
      router.replace('/auth')
    }
  }, [ephemeral, signed, guest, router])

  // The unmount must not leave a stream running into dead state.
  useEffect(() => () => abort.current?.abort(), [])

  const modelDisplay = useMemo(() => formatModelDisplay(model, devices), [model, devices])

  const activeDevice = useMemo(() => {
    const parsed = parseModelRef(model)
    if (parsed.kind !== 'remote_private' || !parsed.deviceId) return undefined
    return devices.find((d) => d.id === parsed.deviceId)
  }, [model, devices])

  async function handleControlModel(deviceId: string, action: 'start' | 'stop', modelId: string) {
    await controlRemoteModel(deviceId, action, modelId)
    refreshDevices()
  }

  function handleReasoningEffort(effort: ReasoningEffort) {
    void prefs.update({ reasoningEffort: effort })
  }

  function send(text: string, shots: Shot[]) {
    if (streaming) return
    // Attached images route to the vision modality on Cloud; private models
    // stay strictly private and never silently switch to Cloud vision.
    const used = shots.length && !isPrivateModelId(model) ? vision : model
    if (!used) {
      setMessages((current) => [
        ...current,
        note(catalogNote ? `The model catalog has not loaded. ${catalogNote.message}` : 'The model catalog is still loading.'),
      ])
      return
    }
    const user: Message = {
      id: id(),
      role: 'user',
      text,
      images: shots.length ? shots.map((shot) => shot.uri) : undefined,
      at: Date.now(),
    }
    const reply: Message = { id: id(), role: 'assistant', text: '', at: Date.now() }
    const sent = [...messages, user]
    setMessages([...sent, reply])
    setStreaming(true)
    const control = new AbortController()
    abort.current = control
    turn({
      model: used,
      messages: sent,
      reasoningEffort: currentPrefs.reasoningEffort,
      deviceName: activeDevice?.name,
      knownDevice: activeDevice,
      signal: control.signal,
      onDelta: (delta) =>
        setMessages((current) =>
          current.map((message) => (message.id === reply.id ? { ...message, text: message.text + delta } : message))
        ),
      onReasoningDelta: (delta) =>
        setMessages((current) =>
          current.map((message) =>
            message.id === reply.id ? { ...message, reasoning: (message.reasoning ?? '') + delta } : message
          )
        ),
    })
      .catch((error) => {
        const said = refuse(error)
        setMessages((current) => [
          // A reply that never received a token is removed rather than left
          // as a blank bubble pretending something was said.
          ...current.filter((message) => message.id !== reply.id || message.text !== '' || Boolean(message.reasoning)),
          note(said.message),
        ])
      })
      .finally(() => {
        abort.current = null
        setStreaming(false)
      })
  }

  function stop() {
    abort.current?.abort()
  }

  function clear() {
    abort.current?.abort()
    setMessages([])
    if (!ephemeral) void history.clear()
  }

  const last = messages[messages.length - 1]

  if (signed === null || (!signed && !guest && !ephemeral)) {
    return <YStack flex={1} bg="#000000" />
  }

  if (!signed) {
    return (
      <YStack flex={1} bg="#000000" items="center" justify="center" p="$6">
        <Card
          p="$5"
          width="100%"
          maxW={400}
          bg="#0d0d10"
          borderWidth={1}
          borderColor="rgba(255,255,255,0.08)"
          rounded="$4"
          gap="$2.5"
        >
          <Text color="#ffffff" fontSize={18} fontWeight="600">
            {ephemeral ? 'Private chat' : `${activeBrand.name} Local Mode`}
          </Text>
          <Text color="rgba(250,250,250,0.58)" fontSize={14} lineHeight={20}>
            {`Sign in with ${activeBrand.iamLabel} for cloud models and linked private devices, or configure a local node in Settings.`}
          </Text>
          <XStack gap="$2.5" mt="$2">
            <Button
              flex={1}
              bg="#ffffff"
              color="#09090b"
              fontWeight="600"
              rounded={10}
              onPress={() => router.push('/auth')}
            >
              Sign in
            </Button>
            <Button
              flex={1}
              bg="#16161c"
              borderWidth={1}
              borderColor="rgba(255,255,255,0.1)"
              color="#fafafa"
              fontWeight="500"
              rounded={10}
              onPress={() => router.push('/(tabs)/settings')}
            >
              Open Settings
            </Button>
          </XStack>
        </Card>
      </YStack>
    )
  }

  return (
    <YStack flex={1} bg="$background">
      <XStack
        pt={insets.top + 8}
        px="$3"
        pb="$2.5"
        items="center"
        justify="space-between"
        borderBottomWidth={1}
        borderColor="$borderColor"
        gap="$2"
      >
        <XStack items="center" gap="$2">
          {ephemeral ? (
            <Button
              size="$2.5"
              circular
              chromeless
              icon={<X size={18} color="$color10" />}
              onPress={() => router.back()}
              aria-label="Close"
            />
          ) : null}
          <YStack>
            <Text color="$color" fontSize={16} fontWeight="600">
              {ephemeral ? 'Private' : 'Chat'}
            </Text>
            {ephemeral ? (
              <Text color="$color10" fontSize={11}>
                Nothing is kept
              </Text>
            ) : null}
          </YStack>
        </XStack>

        <XStack items="center" gap="$2" shrink={1}>
          <XStack
            bg="#0d0d10"
            borderWidth={1}
            borderColor="rgba(255,255,255,0.1)"
            rounded="$10"
            px="$3"
            py={modelDisplay.subtitle ? '$1.5' : '$2'}
            items="center"
            gap="$2"
            maxW={230}
            pressStyle={{ bg: 'rgba(255,255,255,0.06)' }}
            onPress={() => {
              refreshDevices()
              setPicking(true)
            }}
            aria-label="Pick model"
          >
            <YStack shrink={1}>
              <Text color="#fafafa" fontSize={13} fontWeight="500" numberOfLines={1}>
                {modelDisplay.title}
              </Text>
              {modelDisplay.subtitle ? (
                <Text color="rgba(255,255,255,0.5)" fontSize={10} numberOfLines={1}>
                  {modelDisplay.subtitle}
                </Text>
              ) : null}
            </YStack>
            <ChevronDown size={14} color="$color10" />
          </XStack>

          {ephemeral ? (
            <Button
              size="$2.5"
              circular
              chromeless
              icon={<Trash2 size={18} color="$color10" />}
              onPress={clear}
              aria-label="Clear"
            />
          ) : (
            <Button
              size="$2.5"
              circular
              chromeless
              icon={<Ghost size={18} color="$color10" />}
              onPress={() => router.push('/chat/private')}
              aria-label="Private chat"
            />
          )}
        </XStack>
      </XStack>

      <KeyboardAvoidingView
        style={{ flex: 1 }}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        keyboardVerticalOffset={0}
      >
        {messages.length === 0 ? (
          <YStack flex={1} items="center" justify="center" p="$6" gap="$2">
            <Text color="$color" fontSize={18} fontWeight="600">
              {ephemeral ? 'Private' : activeBrand.name}
            </Text>
            <Text color="$color10" fontSize={14} text="center" lineHeight={20}>
              {ephemeral
                ? 'This conversation is never stored and clears when you leave.'
                : model
                  ? modelDisplay.subtitle
                    ? `${modelDisplay.title} · ${modelDisplay.subtitle}`
                    : `Ask anything — ${modelDisplay.title} answers.`
                  : catalogNote
                    ? catalogNote.message
                    : 'Loading the model catalog.'}
            </Text>
          </YStack>
        ) : (
          <FlatList
            ref={list}
            data={messages}
            keyExtractor={(message) => message.id}
            renderItem={({ item }) => (
              <Bubble
                message={item}
                streaming={streaming && item.role === 'assistant' && item.id === last?.id}
              />
            )}
            contentContainerStyle={{ paddingVertical: 12 }}
            onContentSizeChange={() => list.current?.scrollToEnd({ animated: true })}
            keyboardDismissMode="interactive"
          />
        )}
        <Composer streaming={streaming} bottomInset={ephemeral ? insets.bottom : 0} onSend={send} onStop={stop} />
      </KeyboardAvoidingView>

      <Picker
        open={picking}
        onClose={() => setPicking(false)}
        model={model}
        ids={ids}
        note={catalogNote}
        devices={devices}
        devicesLoading={devicesLoading}
        devicesError={devicesError}
        favorites={currentPrefs.favorites}
        reasoningEffort={currentPrefs.reasoningEffort}
        onPick={setModel}
        onReload={catalog}
        onToggleFavorite={(target) => void toggleFavorite(target)}
        onReasoningEffort={handleReasoningEffort}
        onControlModel={handleControlModel}
        onOpenDevicesSettings={() => router.push('/(tabs)/settings')}
      />
    </YStack>
  )
}
