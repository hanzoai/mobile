// ZAP v2 binary RPC codec + encrypted WebSocket relay transport for Hanzo Mobile.
// Wire-compatible byte-for-byte with `zap-proto.io/go/rpc` and `cloud/apps/device/ws.go`
// (`wss://api.hanzo.ai/v1/devices/:id/zap`).

import { utf8 } from './sse'

const HEADER_SIZE = 16
const VERSION2 = 2
const ROUTER_FLAGS = 200 << 8

export const METHOD_LOCAL_AI_CHAT = 0x00010001
export const METHOD_LOCAL_AI_CONTROL = 0x00010002
export const METHOD_LOCAL_AI_MODELS = 0x00010003

export type ZapCall = {
  method: number
  promiseId: number
  target?: number
  cap?: Uint8Array
  payload?: Uint8Array
}

export type ZapResponse = {
  status: number
  promiseId: number
  body: Uint8Array
}

export class ZapStatusError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.name = 'ZapStatusError'
    this.status = status
  }
}

export function encodeUtf8(text: string): Uint8Array {
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(text)
  }
  const bytes: number[] = []
  for (let i = 0; i < text.length; i++) {
    let cp = text.charCodeAt(i)
    if (cp >= 0xd800 && cp <= 0xdbff && i + 1 < text.length) {
      const low = text.charCodeAt(i + 1)
      if (low >= 0xdc00 && low <= 0xdfff) {
        cp = 0x10000 + ((cp - 0xd800) << 10) + (low - 0xdc00)
        i++
      }
    }
    if (cp < 0x80) {
      bytes.push(cp)
    } else if (cp < 0x800) {
      bytes.push(0xc0 | (cp >> 6), 0x80 | (cp & 0x3f))
    } else if (cp < 0x10000) {
      bytes.push(0xe0 | (cp >> 12), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f))
    } else {
      bytes.push(
        0xf0 | (cp >> 18),
        0x80 | ((cp >> 12) & 0x3f),
        0x80 | ((cp >> 6) & 0x3f),
        0x80 | (cp & 0x3f)
      )
    }
  }
  return Uint8Array.from(bytes)
}

export function decodeUtf8(bytes: Uint8Array): string {
  const d = utf8()
  return d.decode(bytes) + d.flush()
}

export function buildZapRequest(call: ZapCall): Uint8Array {
  const cap = call.cap ?? new Uint8Array(0)
  const payload = call.payload ?? new Uint8Array(0)
  const fixedSize = 28
  const totalSize = HEADER_SIZE + fixedSize + cap.length + payload.length
  const buf = new Uint8Array(totalSize)
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength)

  buf[0] = 0x5a
  buf[1] = 0x41
  buf[2] = 0x50
  buf[3] = 0x00
  view.setUint16(4, VERSION2, true)
  view.setUint16(6, ROUTER_FLAGS, true)
  view.setUint32(8, HEADER_SIZE, true)
  view.setUint32(12, totalSize, true)

  const root = HEADER_SIZE
  view.setUint32(root + 0, call.method >>> 0, true)
  view.setUint32(root + 4, call.promiseId >>> 0, true)
  view.setUint32(root + 8, (call.target ?? 0) >>> 0, true)

  let cursor = root + fixedSize
  if (cap.length > 0) {
    view.setUint32(root + 12, cursor - (root + 12), true)
    view.setUint32(root + 16, cap.length, true)
    buf.set(cap, cursor)
    cursor += cap.length
  }
  if (payload.length > 0) {
    view.setUint32(root + 20, cursor - (root + 20), true)
    view.setUint32(root + 24, payload.length, true)
    buf.set(payload, cursor)
  }
  return buf
}

export function buildZapResponse(status: number, promiseId: number, body: Uint8Array = new Uint8Array(0)): Uint8Array {
  const fixedSize = 20
  const totalSize = HEADER_SIZE + fixedSize + body.length
  const buf = new Uint8Array(totalSize)
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength)

  buf[0] = 0x5a
  buf[1] = 0x41
  buf[2] = 0x50
  buf[3] = 0x00
  view.setUint16(4, VERSION2, true)
  view.setUint16(6, ROUTER_FLAGS, true)
  view.setUint32(8, HEADER_SIZE, true)
  view.setUint32(12, totalSize, true)

  const root = HEADER_SIZE
  view.setUint32(root + 0, status >>> 0, true)
  view.setUint32(root + 4, promiseId >>> 0, true)
  if (body.length > 0) {
    const cursor = root + fixedSize
    view.setUint32(root + 12, cursor - (root + 12), true)
    view.setUint32(root + 16, body.length, true)
    buf.set(body, cursor)
  }
  return buf
}

function readBytesField(buf: Uint8Array, view: DataView, root: number, fieldOffset: number, size: number): Uint8Array {
  const pos = root + fieldOffset
  if (pos + 8 > size) return new Uint8Array(0)
  const rel = view.getUint32(pos, true)
  if (rel === 0) return new Uint8Array(0)
  const len = view.getUint32(pos + 4, true)
  const abs = pos + rel
  if (abs < HEADER_SIZE || abs + len > size) return new Uint8Array(0)
  return buf.subarray(abs, abs + len)
}

export function parseZapRequest(raw: Uint8Array | ArrayBuffer): Required<ZapCall> {
  const buf = raw instanceof Uint8Array ? raw : new Uint8Array(raw)
  if (buf.length < HEADER_SIZE) throw new Error('zap: short request header')
  if (buf[0] !== 0x5a || buf[1] !== 0x41 || buf[2] !== 0x50 || buf[3] !== 0x00) {
    throw new Error('zap: invalid magic')
  }
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength)
  const root = view.getUint32(8, true)
  const size = view.getUint32(12, true)
  if (size < HEADER_SIZE || size > buf.length) throw new Error('zap: short request body')
  return {
    method: view.getUint32(root + 0, true),
    promiseId: view.getUint32(root + 4, true),
    target: view.getUint32(root + 8, true),
    cap: readBytesField(buf, view, root, 12, size),
    payload: readBytesField(buf, view, root, 20, size),
  }
}

export function parseZapResponse(raw: Uint8Array | ArrayBuffer): ZapResponse {
  const buf = raw instanceof Uint8Array ? raw : new Uint8Array(raw)
  if (buf.length < HEADER_SIZE) throw new Error('zap: short response header')
  if (buf[0] !== 0x5a || buf[1] !== 0x41 || buf[2] !== 0x50 || buf[3] !== 0x00) {
    throw new Error('zap: invalid magic')
  }
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength)
  const root = view.getUint32(8, true)
  const size = view.getUint32(12, true)
  if (size < HEADER_SIZE || size > buf.length) throw new Error('zap: short response body')
  return {
    status: view.getUint32(root + 0, true),
    promiseId: view.getUint32(root + 4, true),
    body: readBytesField(buf, view, root, 12, size),
  }
}

export function isZapWebSocketRelayUrl(url?: string | null): boolean {
  if (!url) return false
  return /^wss:\/\/[^/]+\/v1\/(?:devices|sources)\/[^/]+\/zap$/i.test(url.trim())
}

export type WebSocketLike = {
  binaryType: string
  send(data: Uint8Array | ArrayBuffer): void
  close(code?: number, reason?: string): void
  onopen: ((ev: unknown) => void) | null
  onmessage: ((ev: { data: unknown }) => void) | null
  onerror: ((ev: unknown) => void) | null
  onclose: ((ev: unknown) => void) | null
}

export type WebSocketFactory = (url: string) => WebSocketLike

function defaultWebSocketFactory(url: string): WebSocketLike {
  return new WebSocket(url) as unknown as WebSocketLike
}

function toBytes(data: unknown): Uint8Array | null {
  if (data instanceof Uint8Array) return data
  if (data instanceof ArrayBuffer) return new Uint8Array(data)
  if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
  return null
}

let promiseSeq = 1

async function dialOnce(options: {
  url: string
  token: string
  method: number
  payload: Uint8Array
  signal?: AbortSignal
  wsFactory: WebSocketFactory
  onChunk?: (chunk: Uint8Array) => void
}): Promise<{ retryableOffline?: boolean; body?: Uint8Array }> {
  if (options.signal?.aborted) return {}

  return new Promise((resolve, reject) => {
    let settled = false
    let sawChunk = false
    const ws = options.wsFactory(options.url)
    ws.binaryType = 'arraybuffer'
    const promiseId = ++promiseSeq

    const cleanup = () => {
      options.signal?.removeEventListener('abort', onAbort)
      ws.onopen = null
      ws.onmessage = null
      ws.onerror = null
      ws.onclose = null
    }

    const finishOk = (res: { retryableOffline?: boolean; body?: Uint8Array }) => {
      if (settled) return
      settled = true
      cleanup()
      try {
        ws.close()
      } catch {}
      resolve(res)
    }

    const finishErr = (err: Error) => {
      if (settled) return
      settled = true
      cleanup()
      try {
        ws.close()
      } catch {}
      reject(err)
    }

    const onAbort = () => finishOk({})
    options.signal?.addEventListener('abort', onAbort, { once: true })

    ws.onopen = () => {
      if (settled) return
      try {
        const frame = buildZapRequest({
          method: options.method,
          promiseId,
          cap: encodeUtf8(options.token),
          payload: options.payload,
        })
        ws.send(frame)
      } catch (err) {
        finishErr(err instanceof Error ? err : new Error('Failed to send ZAP frame'))
      }
    }

    ws.onmessage = (ev) => {
      if (settled) return
      const bytes = toBytes(ev.data)
      if (!bytes || bytes.length === 0) return
      let resp: ZapResponse
      try {
        resp = parseZapResponse(bytes)
      } catch {
        return
      }
      if (resp.status === 206) {
        sawChunk = true
        if (resp.body.length > 0) {
          try {
            options.onChunk?.(resp.body)
          } catch (err) {
            finishErr(err instanceof Error ? err : new Error(String(err)))
          }
        }
        return
      }
      if (resp.status === 200) {
        finishOk({ body: resp.body })
        return
      }
      const msg = decodeUtf8(resp.body).trim()
      if (resp.status === 409 && !sawChunk) {
        finishOk({ retryableOffline: true })
        return
      }
      finishErr(new ZapStatusError(resp.status, msg || `Device refused request (${resp.status}).`))
    }

    ws.onerror = () => {
      finishErr(new ZapStatusError(503, 'Encrypted ZAP connection failed.'))
    }

    ws.onclose = () => {
      if (!settled) {
        if (options.signal?.aborted) {
          finishOk({})
        } else {
          finishErr(new ZapStatusError(503, 'Encrypted ZAP connection closed unexpectedly.'))
        }
      }
    }
  })
}

export async function zapWebSocketCall(options: {
  url: string
  token: string
  method: number
  payload: unknown
  signal?: AbortSignal
  wsFactory?: WebSocketFactory
  onChunk?: (chunk: Uint8Array) => void
  maxReplicaRetries?: number
}): Promise<Uint8Array> {
  const payloadBytes = encodeUtf8(JSON.stringify(options.payload ?? {}))
  const wsFactory = options.wsFactory ?? defaultWebSocketFactory
  const retries = options.maxReplicaRetries ?? 4

  for (let attempt = 0; attempt <= retries; attempt++) {
    const res = await dialOnce({
      url: options.url,
      token: options.token,
      method: options.method,
      payload: payloadBytes,
      signal: options.signal,
      wsFactory,
      onChunk: options.onChunk,
    })
    if (options.signal?.aborted) return new Uint8Array(0)
    if (!res.retryableOffline) return res.body ?? new Uint8Array(0)
  }

  throw new ZapStatusError(409, 'Device is offline on the ZAP relay.')
}
