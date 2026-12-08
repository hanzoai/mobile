import { Refused, refusal } from '@/lib/api'
import {
  dispatchRemotePrivateChat,
  extractStreamDelta,
  isPrivateModelId,
  supportsReasoning,
  type LinkedPrivateDevice,
  type ReasoningEffort,
} from '@/lib/private-ai'
import * as runs from '@/lib/runs'
import { sse } from '@/lib/sse'
import type { WebSocketFactory } from '@/lib/zap-ws'

import type { Message } from './message'

// The OpenAI content-parts shape: text, or text with image_url parts when a
// message carries images. Images travel as data: URIs.
type Part = { type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } }
type Wire = { role: 'user' | 'assistant'; content: string | Part[] }

function wire(messages: Message[]): Wire[] {
  // Only the LAST user message carries its images as inline parts. An image is
  // a data: URI of the full photo; resending every historical one would grow
  // each request by megabytes for the rest of the transcript (history keeps
  // 200 messages) until the gateway's body limit refused the turn. Older
  // images collapse to a placeholder the model can still anchor on.
  const trailing = [...messages].reverse().find((m) => m.role === 'user')
  const out: Wire[] = []
  for (const message of messages) {
    // Notes are surface state (refusals, clears) — the model never sees them.
    if (message.role === 'note') continue
    if (message.role === 'user' && message.images?.length) {
      if (message === trailing) {
        const content: Part[] = message.images.map((url) => ({ type: 'image_url', image_url: { url } }))
        if (message.text) content.push({ type: 'text', text: message.text })
        out.push({ role: 'user', content })
      } else {
        const note = message.images.length === 1 ? '[image attached earlier]' : `[${message.images.length} images attached earlier]`
        out.push({ role: 'user', content: message.text ? `${note}\n${message.text}` : note })
      }
    } else {
      out.push({ role: message.role, content: message.text })
    }
  }
  return out
}

type Chunk = {
  choices?: { delta?: { content?: string; reasoning_content?: string; reasoning?: string } }[]
  error?: unknown
}

// One streaming chat turn. Private models (`local:*` and `device:*`) route
// strictly through `dispatchRemotePrivateChat` with ZERO silent cloud fallback.
// Cloud models stream against `/v1/chat/completions`.
export async function turn(options: {
  model: string
  messages: Message[]
  reasoningEffort?: ReasoningEffort
  deviceName?: string
  knownDevice?: LinkedPrivateDevice
  signal?: AbortSignal
  onDelta(text: string): void
  onReasoningDelta?(text: string): void
  fetcher?: (input: string, init?: RequestInit) => Promise<Response>
  wsFactory?: WebSocketFactory
}): Promise<void> {
  const run = runs.start({ kind: 'chat', title: options.model, phase: 'streaming' })
  const started = Date.now()
  let count = 0
  let text = ''
  let stamp = 0

  function narrate(label?: string) {
    const now = Date.now()
    // Every frame would spam a native PiP surface; four a second reads live.
    if (now - stamp < 250) return
    stamp = now
    const rate = Math.round(count / Math.max((now - started) / 1000, 0.001))
    const lines = text.trimEnd().split('\n')
    const last = label ?? (lines[lines.length - 1]?.slice(0, 80) ?? '')
    runs.update(run.id, { detail: last ? `${rate} tok/s · ${last}` : `${rate} tok/s` })
  }

  function handleDelta(delta: string) {
    count += 1
    text += delta
    options.onDelta(delta)
    narrate()
  }

  function handleReasoningDelta(delta: string) {
    count += 1
    options.onReasoningDelta?.(delta)
    narrate(text ? undefined : 'Thinking…')
  }

  try {
    if (isPrivateModelId(options.model)) {
      await dispatchRemotePrivateChat({
        model: options.model,
        messages: wire(options.messages),
        reasoningEffort: options.reasoningEffort,
        deviceName: options.deviceName,
        knownDevice: options.knownDevice,
        signal: options.signal,
        fetcher: options.fetcher,
        wsFactory: options.wsFactory,
        onDelta: handleDelta,
        onReasoningDelta: handleReasoningDelta,
      })
    } else {
      const bodyPayload: Record<string, unknown> = {
        model: options.model,
        messages: wire(options.messages),
        stream: true,
      }
      if (options.reasoningEffort && options.reasoningEffort !== 'off' && supportsReasoning(options.model)) {
        bodyPayload.reasoning_effort = options.reasoningEffort
      }
      await sse(
        '/chat/completions',
        { body: JSON.stringify(bodyPayload) },
        (frame) => {
          if (frame.data === '[DONE]') return
          let chunk: Chunk
          try {
            chunk = JSON.parse(frame.data) as Chunk
          } catch {
            // A malformed frame is dropped, not fatal — the terminator or the
            // reader ending still closes the turn.
            return
          }
          if (chunk.error) {
            // Some gateways refuse mid-stream with an error chunk instead of a
            // status. Surface the server's own sentence when it stated one.
            const said =
              typeof chunk.error === 'object' && typeof (chunk.error as { message?: unknown }).message === 'string'
                ? (chunk.error as { message: string }).message
                : ''
            throw new Refused(0, refusal(0, said))
          }
          const { content, reasoning } = extractStreamDelta(chunk)
          if (reasoning) handleReasoningDelta(reasoning)
          if (content) handleDelta(content)
        },
        options.signal
      )
    }
    runs.end(run.id, { phase: options.signal?.aborted ? 'stopped' : 'done' })
  } catch (error) {
    const stopped = options.signal?.aborted === true
    runs.end(run.id, {
      phase: stopped ? 'stopped' : 'error',
      detail: stopped ? undefined : error instanceof Error ? error.message : String(error),
    })
    throw error
  }
}
