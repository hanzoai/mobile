import { fetch as expoFetch } from 'expo/fetch'

import { Refused, bearer, currentBase, reason, refusal, v1 } from './api'
import * as prefs from './prefs'
import { parser, utf8 } from './sse'
import {
  METHOD_LOCAL_AI_CHAT,
  METHOD_LOCAL_AI_CONTROL,
  ZapStatusError,
  decodeUtf8,
  isZapWebSocketRelayUrl,
  zapWebSocketCall,
  type WebSocketFactory,
} from './zap-ws'

export type ExecutionLocation = 'local' | 'remote_private' | 'cloud'
export type DeviceAvailability = 'online' | 'offline' | 'sleeping' | 'revoked'
export type DeviceShareScope = 'private' | 'devices' | 'team' | 'org'
export type ReasoningEffort = 'off' | 'low' | 'medium' | 'high'

export type ParsedModelRef = {
  kind: ExecutionLocation
  raw: string
  modelId: string
  deviceId?: string
  provider?: string
}

export type PrivateDeviceModel = {
  id: string
  modelId: string
  title: string
  variantLabel: string
  provider: string
  running: boolean
  supportsReasoning: boolean
}

export type LinkedPrivateDevice = {
  id: string
  name: string
  availability: DeviceAvailability
  hardwareSummary: string
  os?: string
  arch?: string
  ramGb?: number
  vramGb?: number
  gpuName?: string
  shareScope: DeviceShareScope
  owned: boolean
  ownerLabel?: string
  models: PrivateDeviceModel[]
  runningModels: string[]
  zapUrl?: string
  lastSeen?: string
}

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>

// Privacy invariant: private research models, unreleased Zen 7 checkpoints,
// interim adapters, and internal weights must NEVER appear in public catalogs.
const PRIVATE_RESEARCH_PATTERNS: readonly RegExp[] = [
  /(?:^|\/|:|-|_)zen-?7(?:$|\/|:|-|_|\.|[a-z0-9])/i,
  /(?:^|\/|-|_)v[2-5]-(?:clean|deep|public)(?:$|\/|-|_)/i,
  /(?:^|\/)adapter(?:$|\/|[-_])/i,
  /(?:^|\/|:|-|_)(?:satori|sekai|kai-internal|kai-alpha|mode-bank)(?:$|\/|:|-|_)/i,
  /(?:^|\/)internal[-_]/i,
]

export function isPublicCatalogAllowed(idOrRepo: string): boolean {
  const value = (idOrRepo ?? '').trim()
  if (!value) return false
  return !PRIVATE_RESEARCH_PATTERNS.some((re) => re.test(value))
}

export function filterPublicCatalog(ids: readonly string[]): string[] {
  return ids.filter((id) => isPublicCatalogAllowed(id))
}

// Canonical model ID parsing:
//  - `local:<id>` -> local on-device execution
//  - `device:<deviceId>:local:<modelId>` (or `device:<deviceId>:<provider>:<modelId>`,
//    `device:<deviceId>:<modelId>`, `team:<deviceId>:<provider>:<modelId>`) -> private remote
//  - everything else -> cloud
export function parseModelRef(raw?: string | null): ParsedModelRef {
  const value = (raw ?? '').trim()
  if (!value) return { kind: 'cloud', raw: '', modelId: '' }

  if (value.startsWith('local:')) {
    return {
      kind: 'local',
      raw: value,
      modelId: value.slice('local:'.length).trim(),
    }
  }

  if (value.startsWith('device:') || value.startsWith('team:')) {
    const prefix = value.startsWith('team:') ? 'team:' : 'device:'
    const rest = value.slice(prefix.length)
    const parts = rest.split(':')
    const deviceId = (parts[0] ?? '').trim()
    if (parts.length >= 3) {
      const provider = (parts[1] ?? '').trim() || 'local'
      const modelId = parts.slice(2).join(':').trim()
      return { kind: 'remote_private', raw: value, deviceId, provider, modelId }
    }
    const modelId = parts.slice(1).join(':').trim()
    return { kind: 'remote_private', raw: value, deviceId, provider: 'local', modelId }
  }

  return { kind: 'cloud', raw: value, modelId: value }
}

export function isPrivateModelId(raw?: string | null): boolean {
  const kind = parseModelRef(raw).kind
  return kind === 'local' || kind === 'remote_private'
}

export function formatDeviceModelId(deviceId: string, modelId: string, provider = 'local'): string {
  return `device:${deviceId.trim()}:${provider.trim() || 'local'}:${modelId.trim()}`
}

const NON_REASONING_RE = /(?:^|[-_/])(image|img|tts|voice|video|vl|vision|embed|embedding|audio|whisper|ocr|rerank|nano-0\.6b|nano-2b)(?:$|[-_/])/i
const REASONING_RE = /(?:think|reason|r1\b|zen7(?:$|[-_/.\d])|zen6-nano-[49]b|zen-eco-4b|hanzo\/zen\b|zen-coder|zen6\b|zen5-coder|qwen3|qwen4|o1\b|o3\b|o4\b|claude-3\.7|claude-4|opus|sonnet|deepseek-r|coder)/i

export function supportsReasoning(modelId?: string | null): boolean {
  const parsed = parseModelRef(modelId)
  const target = (parsed.modelId || parsed.raw).toLowerCase()
  if (!target || NON_REASONING_RE.test(target)) return false
  return REASONING_RE.test(target)
}

function inferFormat(repoOrId: string): 'MLX' | 'GGUF' | 'Safetensors' {
  const lower = repoOrId.toLowerCase()
  if (lower.includes('mlx')) return 'MLX'
  if (lower.includes('gguf')) return 'GGUF'
  return 'Safetensors'
}

function inferQuant(repoOrId: string): string {
  const match = repoOrId.match(/\b(Q[2-8]_[A-Z0-9_]+|Q[2-8]|FP8|FP16|BF16|INT4|INT8|[23468]-?bit|4bit|8bit)\b/i)
  if (match?.[1]) {
    const raw = match[1].toUpperCase()
    if (/^[23468]BIT$/.test(raw)) return `${raw[0]}-bit`
    return raw
  }
  if (/mlx/i.test(repoOrId)) return '4-bit'
  if (/gguf/i.test(repoOrId)) return 'Q4_K_M'
  return 'BF16'
}

export function formatPrivateModelTitle(repoOrId: string): string {
  const leaf = (repoOrId.split('/').filter(Boolean).pop() ?? repoOrId).trim()
  const stripped = leaf
    .replace(/[-_.](?:mlx|gguf|safetensors|awq|gptq|exl2|fp8|fp16|bf16|int4|int8|q[2-8](?:_[a-z0-9_]+)?|[23468]-?bit|agent|instruct|thinking|chat)(?=$|[-_.])/gi, '')
    .replace(/[-_.]+/g, '-')
    .replace(/^-|-$/g, '')
  const key = stripped || leaf
  return key
    .split(/[-_]+/)
    .filter(Boolean)
    .map((part) => {
      if (/^zen\d+$/i.test(part)) return `Zen ${part.slice(3)}`
      if (/^qwen\d+(?:\.\d+)?$/i.test(part)) return `Qwen ${part.slice(4)}`
      if (/^\d+(?:\.\d+)?[bm]$/i.test(part)) return part.toUpperCase()
      if (/^a\d+b$/i.test(part)) return part.toUpperCase()
      if (/^v\d+(?:\.\d+)?$/i.test(part)) return part.toLowerCase()
      if (/^vl$/i.test(part)) return 'VL'
      return part.charAt(0).toUpperCase() + part.slice(1)
    })
    .join(' ')
}

export function formatModelDisplay(
  raw?: string | null,
  devices: readonly LinkedPrivateDevice[] = []
): { title: string; subtitle?: string; location: ExecutionLocation } {
  const parsed = parseModelRef(raw)
  if (parsed.kind === 'local') {
    return {
      title: formatPrivateModelTitle(parsed.modelId || parsed.raw),
      subtitle: 'Local Private AI',
      location: 'local',
    }
  }
  if (parsed.kind === 'remote_private') {
    const dev = devices.find((d) => d.id === parsed.deviceId)
    const devName = dev?.name ?? parsed.deviceId ?? 'Private device'
    return {
      title: formatPrivateModelTitle(parsed.modelId || parsed.raw),
      subtitle: `Private · ${devName}`,
      location: 'remote_private',
    }
  }
  return {
    title: parsed.raw || 'model',
    location: 'cloud',
  }
}

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]', '0.0.0.0'])

// Encrypted ZAP URL sanitizer: strictly HTTPS/WSS on non-loopback public hosts.
// Rejects plain HTTP/WS and loopback/local addresses.
export function sanitizeEncryptedDeviceUrl(raw?: string | null): string | undefined {
  if (!raw || typeof raw !== 'string') return undefined
  const trimmed = raw.trim().replace(/\/+$/, '')
  if (!trimmed) return undefined
  const withScheme = /^(https?|wss?):\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`
  try {
    const parsed = new URL(withScheme)
    const host = parsed.hostname.toLowerCase()
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'wss:') return undefined
    if (LOOPBACK_HOSTS.has(host) || host.endsWith('.localhost') || host.endsWith('.local')) {
      return undefined
    }
    return parsed.toString().replace(/\/+$/, '')
  } catch {
    return undefined
  }
}

type RawCloudDeviceProvider = {
  provider?: string
  instance?: string
  kind?: string
  state?: string
  plan?: string
  models?: string[]
  shared?: boolean
}

const LOCAL_AI_ENGINE_RE = /^(?:hanzo-engine|hanzod|ollama|vllm|lmstudio|llama-cpp|mlx|zen-local|local)$/i

type RawCloudDevice = {
  id?: string
  name?: string
  hostname?: string
  os?: string
  arch?: string
  state?: string
  status?: string
  share_scope?: string
  shareScope?: string
  owned?: boolean
  owner_label?: string
  last_seen?: string
  lastSeen?: string
  zap?: string
  ram_gb?: number
  vram_gb?: number
  gpu_name?: string
  providers?: RawCloudDeviceProvider[]
  models?: string[]
}

function normalizeAvailability(raw?: string): DeviceAvailability {
  const s = (raw ?? '').toLowerCase().trim()
  if (s === 'online' || s === 'ready' || s === 'active') return 'online'
  if (s === 'sleeping' || s === 'idle' || s === 'standby') return 'sleeping'
  if (s === 'revoked' || s === 'unauthorized') return 'revoked'
  return 'offline'
}

function normalizeShareScope(raw?: string): DeviceShareScope {
  const s = (raw ?? '').toLowerCase().trim()
  if (s === 'devices' || s === 'team' || s === 'org') return s
  return 'private'
}

function formatOsLabel(os?: string): string | undefined {
  const lower = (os ?? '').toLowerCase().trim()
  if (!lower) return undefined
  if (lower === 'darwin' || lower === 'macos') return 'macOS'
  if (lower === 'linux') return 'Linux'
  if (lower === 'windows' || lower === 'win32') return 'Windows'
  return os?.trim()
}

function formatHardwareSummary(row: RawCloudDevice): string {
  const parts: string[] = []
  const osLabel = formatOsLabel(row.os)
  if (osLabel) parts.push(osLabel)
  if (row.arch?.trim()) parts.push(row.arch.trim())
  if (typeof row.ram_gb === 'number' && Number.isFinite(row.ram_gb) && row.ram_gb > 0) {
    parts.push(`${Math.round(row.ram_gb)} GB RAM`)
  }
  if (row.gpu_name?.trim()) {
    parts.push(row.gpu_name.trim())
  } else if (typeof row.vram_gb === 'number' && Number.isFinite(row.vram_gb) && row.vram_gb > 0) {
    parts.push(`${Math.round(row.vram_gb)} GB VRAM`)
  }
  return parts.join(' · ') || 'Private machine'
}

function defaultFetcher(): FetchLike {
  return globalThis.fetch as unknown as FetchLike
}

function streamFetcher(): FetchLike {
  return (expoFetch as unknown as FetchLike) ?? defaultFetcher()
}

// Authenticated `/v1/devices?scope=team` fetching. Falls back to `/v1/devices`
// on 404 for older gateways; returns [] cleanly when unauthenticated.
export async function fetchLinkedPrivateDevices(opts?: {
  signal?: AbortSignal
  fetcher?: FetchLike
}): Promise<LinkedPrivateDevice[]> {
  const auth = await bearer()
  if (!auth.Authorization) return []

  const fetchImpl = opts?.fetcher ?? defaultFetcher()
  const headers: Record<string, string> = { Accept: 'application/json', ...auth }

  let response: Response
  try {
    response = await fetchImpl(v1('/devices?scope=team'), {
      headers,
      signal: opts?.signal,
    })
    if (response.status === 404) {
      response = await fetchImpl(v1('/devices'), {
        headers,
        signal: opts?.signal,
      })
      if (response.status === 404) return []
    }
  } catch {
    throw new Refused(0, refusal(0, 'Could not reach api.hanzo.ai to sync linked devices.'))
  }

  if (!response.ok) {
    const body = await response.text().catch(() => '')
    throw new Refused(response.status, refusal(response.status, reason(body)))
  }

  const payload = (await response.json().catch(() => ({}))) as {
    devices?: RawCloudDevice[]
    sources?: RawCloudDevice[]
    machines?: RawCloudDevice[]
  }
  const rows = payload.devices ?? payload.sources ?? payload.machines ?? []
  const out: LinkedPrivateDevice[] = []

  for (const row of rows) {
    const id = (row.id ?? '').trim()
    if (!id) continue
    const availability = normalizeAvailability(row.state ?? row.status)
    const shareScope = normalizeShareScope(row.share_scope ?? row.shareScope)

    // Strict encrypted ZAP URL handling: reject loopback or plain HTTP explicitly.
    // Only synthesize a public WSS relay URL when the device omitted `zap` and is online.
    const rawZap = typeof row.zap === 'string' && row.zap.trim() ? row.zap : undefined
    const zapUrl = rawZap
      ? sanitizeEncryptedDeviceUrl(rawZap)
      : availability === 'online'
        ? sanitizeEncryptedDeviceUrl(`${currentBase().replace(/^https:/i, 'wss:')}/v1/devices/${encodeURIComponent(id)}/zap`)
        : undefined

    const models: PrivateDeviceModel[] = []
    const runningModels: string[] = []
    const seen = new Set<string>()

    const pushModel = (rawModel: string, running: boolean, rawProvider?: string) => {
      const clean = rawModel.trim().replace(/^local:/i, '').replace(/^hanzo-local\//i, '')
      if (!clean || clean === 'default' || seen.has(clean.toLowerCase())) return
      seen.add(clean.toLowerCase())
      const provider =
        rawProvider && !/^(hanzo-engine|hanzod|local)$/i.test(rawProvider.trim())
          ? rawProvider.trim()
          : 'local'
      const canonicalId = formatDeviceModelId(id, clean, provider)
      models.push({
        id: canonicalId,
        modelId: clean,
        title: formatPrivateModelTitle(clean),
        variantLabel: `${inferFormat(clean)} ${inferQuant(clean)}`,
        provider,
        running,
        supportsReasoning: supportsReasoning(clean),
      })
      if (running) runningModels.push(clean)
    }

    for (const m of row.models ?? []) {
      if (typeof m === 'string') pushModel(m, availability === 'online')
    }
    for (const p of row.providers ?? []) {
      const pState = String(p.state ?? '').toLowerCase()
      const pPlan = String(p.plan ?? '').toLowerCase()
      const provReady = pState === 'online' || pState === 'ready' || pState === 'active'
      const provRunning = provReady && pPlan !== 'available' && pPlan !== 'stopped' && pPlan !== 'unloaded'
      const isLocalEngine = p.kind === 'local_ai' || LOCAL_AI_ENGINE_RE.test((p.provider ?? '').trim())
      if (Array.isArray(p.models) && p.models.length > 0) {
        for (const m of p.models) {
          if (typeof m === 'string') pushModel(m, provRunning && availability === 'online', p.provider)
        }
      } else if (isLocalEngine && p.instance) {
        pushModel(p.instance, provRunning && availability === 'online', p.provider)
      }
    }

    models.sort((a, b) => Number(b.running) - Number(a.running) || a.title.localeCompare(b.title))

    out.push({
      id,
      name: row.name?.trim() || row.hostname?.trim() || id,
      availability,
      hardwareSummary: formatHardwareSummary(row),
      os: row.os,
      arch: row.arch,
      ramGb: row.ram_gb,
      vramGb: row.vram_gb,
      gpuName: row.gpu_name,
      shareScope,
      owned: typeof row.owned === 'boolean' ? row.owned : true,
      ownerLabel: row.owner_label?.trim() || undefined,
      models,
      runningModels,
      zapUrl,
      lastSeen: row.last_seen ?? row.lastSeen,
    })
  }

  out.sort((a, b) => {
    if (a.availability !== b.availability) return a.availability === 'online' ? -1 : 1
    return a.name.localeCompare(b.name)
  })
  return out
}

// Explicit share scope update via authenticated `PATCH /v1/devices/:id/share`.
export async function updateDeviceShareScope(
  deviceId: string,
  scope: DeviceShareScope,
  opts?: { fetcher?: FetchLike }
): Promise<void> {
  const auth = await bearer()
  if (!auth.Authorization) {
    throw new Refused(401, refusal(401, 'Sign in required to change device permissions.'))
  }
  const fetchImpl = opts?.fetcher ?? defaultFetcher()
  let response: Response
  try {
    response = await fetchImpl(v1(`/devices/${encodeURIComponent(deviceId)}/share`), {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', Accept: 'application/json', ...auth },
      body: JSON.stringify({ share_scope: scope }),
    })
  } catch {
    throw new Refused(0, refusal(0, 'Could not reach api.hanzo.ai to update device permissions.'))
  }
  if (!response.ok) {
    const body = await response.text().catch(() => '')
    throw new Refused(response.status, refusal(response.status, reason(body)))
  }
}

// 1-tap revocation via authenticated `DELETE /v1/devices/:id`.
// 404 is treated as already revoked so revocation is idempotent.
export async function revokeDeviceAccess(
  deviceId: string,
  opts?: { fetcher?: FetchLike }
): Promise<void> {
  const auth = await bearer()
  if (!auth.Authorization) {
    throw new Refused(401, refusal(401, 'Sign in required to revoke device access.'))
  }
  const fetchImpl = opts?.fetcher ?? defaultFetcher()
  let response: Response
  try {
    response = await fetchImpl(v1(`/devices/${encodeURIComponent(deviceId)}`), {
      method: 'DELETE',
      headers: { Accept: 'application/json', ...auth },
    })
  } catch {
    throw new Refused(0, refusal(0, 'Could not reach api.hanzo.ai to revoke device access.'))
  }
  if (!response.ok && response.status !== 404) {
    const body = await response.text().catch(() => '')
    throw new Refused(response.status, refusal(response.status, reason(body)))
  }
}

async function releaseDispatchLease(
  fetchImpl: FetchLike,
  deviceId: string,
  leaseId: string | undefined,
  auth: Record<string, string>
): Promise<void> {
  if (!leaseId) return
  try {
    await fetchImpl(v1(`/devices/${encodeURIComponent(deviceId)}/dispatch/${encodeURIComponent(leaseId)}`), {
      method: 'DELETE',
      headers: auth,
    })
  } catch {
    // Best-effort lease cleanup must never mask the primary result or error.
  }
}

type DispatchLeasePayload = {
  lease?: string
  zap?: string
  endpoint?: string
  provider?: string
  instance?: string
}

// Remote start/stop of a model on an authorized linked device via
// `POST /v1/devices/:id/dispatch` -> encrypted ZAP `/v1/local-ai/(start|stop)`,
// always releasing the lease in `finally`.
export async function controlRemoteModel(
  deviceId: string,
  action: 'start' | 'stop',
  modelId: string,
  opts?: { fetcher?: FetchLike; wsFactory?: WebSocketFactory; signal?: AbortSignal }
): Promise<{ ok: true; data?: Record<string, unknown> }> {
  const auth = await bearer()
  if (!auth.Authorization) {
    throw new Refused(401, refusal(401, 'Sign in required for remote device control.'))
  }
  const fetchImpl = opts?.fetcher ?? defaultFetcher()
  const cleanModelId = modelId.trim().replace(/^local:/i, '').replace(/^hanzo-local\//i, '')
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    Accept: 'application/json',
    ...auth,
  }

  let leaseId: string | undefined
  try {
    let dispatchRes: Response
    try {
      dispatchRes = await fetchImpl(v1(`/devices/${encodeURIComponent(deviceId)}/dispatch`), {
        method: 'POST',
        headers,
        body: JSON.stringify({
          provider: 'hanzo-engine',
          instance: cleanModelId || 'local',
          action,
        }),
        signal: opts?.signal,
      })
    } catch {
      throw new Refused(503, refusal(503, 'Remote device is unreachable. Check that the device is online.'))
    }

    if (dispatchRes.status === 401) {
      const body = await dispatchRes.text().catch(() => '')
      throw new Refused(401, refusal(401, reason(body)))
    }
    if (dispatchRes.status === 403 || dispatchRes.status === 404) {
      const body = await dispatchRes.text().catch(() => '')
      throw new Refused(
        dispatchRes.status,
        refusal(403, reason(body) || 'Device access was revoked or is outside your authorized scope.')
      )
    }
    if (!dispatchRes.ok) {
      const body = await dispatchRes.text().catch(() => '')
      throw new Refused(dispatchRes.status, refusal(dispatchRes.status, reason(body) || `Device is unavailable (${dispatchRes.status}).`))
    }

    const lease = (await dispatchRes.json().catch(() => ({}))) as DispatchLeasePayload
    leaseId = lease.lease
    const safeZap = sanitizeEncryptedDeviceUrl(lease.zap ?? lease.endpoint)
    if (!safeZap) {
      throw new Refused(503, refusal(503, 'Device has no encrypted ZAP endpoint. Refusing insecure transport.'))
    }

    const useWsRelay = isZapWebSocketRelayUrl(safeZap) && (Boolean(opts?.wsFactory) || !opts?.fetcher)
    if (useWsRelay) {
      const rawToken = auth.Authorization.replace(/^Bearer\s+/i, '').trim()
      try {
        const bodyBytes = await zapWebSocketCall({
          url: safeZap,
          token: rawToken,
          method: METHOD_LOCAL_AI_CONTROL,
          payload: { action, model: cleanModelId, lease: leaseId },
          signal: opts?.signal,
          wsFactory: opts?.wsFactory,
        })
        const rawText = decodeUtf8(bodyBytes)
        let data: Record<string, unknown> | undefined
        try {
          data = rawText ? (JSON.parse(rawText) as Record<string, unknown>) : undefined
        } catch {
          data = undefined
        }
        return { ok: true, data }
      } catch (err) {
        if (err instanceof ZapStatusError) {
          const kindStatus = err.status === 403 || err.status === 404 ? 403 : err.status
          throw new Refused(err.status, refusal(kindStatus, reason(err.message) || err.message))
        }
        throw new Refused(503, refusal(503, `Could not reach device to ${action} ${cleanModelId}.`))
      }
    }

    const httpEndpoint = safeZap.replace(/^wss:/i, 'https:')

    let ctrlRes: Response
    try {
      ctrlRes = await fetchImpl(`${httpEndpoint}/v1/local-ai/${action}`, {
        method: 'POST',
        headers: {
          ...headers,
          ...(leaseId ? { 'X-Hanzo-Lease': leaseId } : {}),
        },
        body: JSON.stringify({ model: cleanModelId }),
        signal: opts?.signal,
      })
    } catch {
      throw new Refused(503, refusal(503, `Could not reach device to ${action} ${cleanModelId}.`))
    }

    const rawText = await ctrlRes.text().catch(() => '')
    if (!ctrlRes.ok) {
      throw new Refused(
        ctrlRes.status,
        refusal(ctrlRes.status, reason(rawText) || `Remote ${action} failed (${ctrlRes.status}).`)
      )
    }
    let data: Record<string, unknown> | undefined
    try {
      data = rawText ? (JSON.parse(rawText) as Record<string, unknown>) : undefined
    } catch {
      data = undefined
    }
    return { ok: true, data }
  } finally {
    await releaseDispatchLease(fetchImpl, deviceId, leaseId, auth)
  }
}

export type RemoteChatOptions = {
  model: string
  messages: unknown[]
  reasoningEffort?: ReasoningEffort
  deviceName?: string
  knownDevice?: LinkedPrivateDevice
  signal?: AbortSignal
  onDelta(text: string): void
  onReasoningDelta?(text: string): void
  fetcher?: FetchLike
  wsFactory?: WebSocketFactory
}

export function extractStreamDelta(payload: unknown): { content: string; reasoning: string } {
  if (!payload || typeof payload !== 'object') return { content: '', reasoning: '' }
  const rec = payload as {
    choices?: {
      delta?: { content?: unknown; reasoning_content?: unknown; reasoning?: unknown }
      message?: { content?: unknown; reasoning_content?: unknown; reasoning?: unknown }
      text?: unknown
    }[]
    delta?: unknown
    message?: { content?: unknown; reasoning_content?: unknown }
    content?: unknown
    reasoning_content?: unknown
  }
  const choice = rec.choices?.[0]
  const content =
    typeof choice?.delta?.content === 'string'
      ? choice.delta.content
      : typeof choice?.message?.content === 'string'
        ? choice.message.content
        : typeof choice?.text === 'string'
          ? choice.text
          : typeof rec.delta === 'string'
            ? rec.delta
            : typeof rec.message?.content === 'string'
              ? rec.message.content
              : typeof rec.content === 'string'
                ? rec.content
                : ''
  const reasoning =
    typeof choice?.delta?.reasoning_content === 'string'
      ? choice.delta.reasoning_content
      : typeof choice?.delta?.reasoning === 'string'
        ? choice.delta.reasoning
        : typeof choice?.message?.reasoning_content === 'string'
          ? choice.message.reasoning_content
          : typeof choice?.message?.reasoning === 'string'
            ? choice.message.reasoning
            : typeof rec.message?.reasoning_content === 'string'
              ? rec.message.reasoning_content
              : typeof rec.reasoning_content === 'string'
                ? rec.reasoning_content
                : ''
  return { content, reasoning }
}

// Authenticated remote private inference over encrypted ZAP with lease cleanup.
// STRICT NO SILENT CLOUD FALLBACK: any offline, sleeping, revoked, unreachable,
// or local-only private model throws an explicit `Refused` error and NEVER calls
// Cloud `/v1/chat/completions`.
export async function dispatchRemotePrivateChat(options: RemoteChatOptions): Promise<void> {
  const parsed = parseModelRef(options.model)

  if (parsed.kind === 'local') {
    throw new Refused(
      503,
      refusal(
        503,
        `Local Private AI model "${parsed.modelId || parsed.raw}" cannot run on Cloud. Start an authorized device or explicitly switch to a Cloud model. Never silently routed to Cloud.`
      )
    )
  }

  if (parsed.kind !== 'remote_private' || !parsed.deviceId || !parsed.modelId) {
    throw new Refused(
      400,
      refusal(400, `Invalid private device model "${options.model}". Never silently routed to Cloud.`)
    )
  }

  const label = options.deviceName?.trim() || options.knownDevice?.name || parsed.deviceId

  if (options.knownDevice && options.knownDevice.availability !== 'online') {
    const state = options.knownDevice.availability
    if (state === 'revoked') {
      throw new Refused(
        403,
        refusal(
          403,
          `Access to ${label} was revoked. Re-link the device in Settings or explicitly switch to a Cloud model. Never silently routed to Cloud.`
        )
      )
    }
    throw new Refused(
      503,
      refusal(
        503,
        `${label} is ${state}. Wake or reconnect the device, or explicitly switch to a Cloud model. Never silently routed to Cloud.`
      )
    )
  }

  const auth = await bearer()
  if (!auth.Authorization) {
    throw new Refused(
      401,
      refusal(401, `Sign in to Hanzo to send private inference to ${label}. Never silently routed to Cloud.`)
    )
  }

  const fetchImpl = options.fetcher ?? streamFetcher()
  const cleanModelId = parsed.modelId.trim().replace(/^local:/i, '').replace(/^hanzo-local\//i, '')
  const provider = !parsed.provider || parsed.provider === 'local' ? 'hanzo-engine' : parsed.provider
  const baseHeaders: Record<string, string> = {
    'content-type': 'application/json',
    ...auth,
  }

  let leaseId: string | undefined
  try {
    let dispatchRes: Response
    try {
      dispatchRes = await fetchImpl(v1(`/devices/${encodeURIComponent(parsed.deviceId)}/dispatch`), {
        method: 'POST',
        headers: { ...baseHeaders, Accept: 'application/json' },
        body: JSON.stringify({ provider, instance: cleanModelId }),
        signal: options.signal,
      })
    } catch {
      if (options.signal?.aborted) return
      throw new Refused(
        503,
        refusal(
          503,
          `${label} is unreachable. Check the device connection or explicitly switch to a Cloud model. Never silently routed to Cloud.`
        )
      )
    }

    if (dispatchRes.status === 401) {
      const body = await dispatchRes.text().catch(() => '')
      throw new Refused(401, refusal(401, reason(body)))
    }
    if (dispatchRes.status === 403 || dispatchRes.status === 404) {
      const body = await dispatchRes.text().catch(() => '')
      throw new Refused(
        dispatchRes.status,
        refusal(
          403,
          reason(body) ||
            `Access to ${label} was revoked or the device is no longer linked. Never silently routed to Cloud.`
        )
      )
    }
    if (!dispatchRes.ok) {
      const body = await dispatchRes.text().catch(() => '')
      throw new Refused(
        dispatchRes.status,
        refusal(
          dispatchRes.status,
          reason(body) ||
            `${label} is offline or sleeping. Reconnect the device or explicitly switch to a Cloud model. Never silently routed to Cloud.`
        )
      )
    }

    const lease = (await dispatchRes.json().catch(() => ({}))) as DispatchLeasePayload
    leaseId = lease.lease
    const safeZap = sanitizeEncryptedDeviceUrl(lease.zap ?? lease.endpoint)
    if (!safeZap) {
      throw new Refused(
        503,
        refusal(
          503,
          `${label} has no encrypted ZAP endpoint. Refusing insecure or cloud fallback. Never silently routed to Cloud.`
        )
      )
    }

    const payload: Record<string, unknown> = {
      model: cleanModelId,
      provider: lease.provider ?? provider,
      instance: lease.instance ?? cleanModelId,
      messages: options.messages,
      stream: true,
      ...(leaseId ? { lease: leaseId } : {}),
    }
    if (options.reasoningEffort && options.reasoningEffort !== 'off' && supportsReasoning(options.model)) {
      payload.reasoning_effort = options.reasoningEffort
    }

    const handleSseFrame = (frameData: string) => {
      if (frameData === '[DONE]') return
      let chunk: { error?: { message?: unknown } | string } & Record<string, unknown>
      try {
        chunk = JSON.parse(frameData) as typeof chunk
      } catch {
        return
      }
      if (chunk.error) {
        const said =
          typeof chunk.error === 'object' && typeof chunk.error.message === 'string'
            ? chunk.error.message
            : typeof chunk.error === 'string'
              ? chunk.error
              : `${label} returned an inference error.`
        throw new Refused(0, refusal(0, said))
      }
      const { content, reasoning } = extractStreamDelta(chunk)
      if (reasoning) options.onReasoningDelta?.(reasoning)
      if (content) options.onDelta(content)
    }

    const useWsRelay = isZapWebSocketRelayUrl(safeZap) && (Boolean(options.wsFactory) || !options.fetcher)
    if (useWsRelay) {
      const rawToken = auth.Authorization.replace(/^Bearer\s+/i, '').trim()
      const feed = parser((frame) => handleSseFrame(frame.data))
      const decoder = utf8()
      try {
        await zapWebSocketCall({
          url: safeZap,
          token: rawToken,
          method: METHOD_LOCAL_AI_CHAT,
          payload,
          signal: options.signal,
          wsFactory: options.wsFactory,
          onChunk: (bytes) => feed.feed(decoder.decode(bytes)),
        })
        const tail = decoder.flush()
        if (tail) feed.feed(tail)
        return
      } catch (error) {
        if (options.signal?.aborted) return
        if (error instanceof Refused) throw error
        if (error instanceof ZapStatusError) {
          const kindStatus = error.status === 403 || error.status === 404 ? 403 : error.status === 401 ? 401 : 503
          const detail = reason(error.message) || error.message
          throw new Refused(
            error.status,
            refusal(kindStatus, `${detail || `${label} is offline.`} Never silently routed to Cloud.`)
          )
        }
        throw new Refused(
          503,
          refusal(503, `${label} became unreachable during inference. Never silently routed to Cloud.`)
        )
      }
    }

    const httpEndpoint = safeZap.replace(/^wss:/i, 'https:')
    let chatRes: Response
    try {
      chatRes = await fetchImpl(`${httpEndpoint}/v1/local-ai/chat`, {
        method: 'POST',
        headers: {
          ...baseHeaders,
          Accept: 'text/event-stream',
          ...(leaseId ? { 'X-Hanzo-Lease': leaseId } : {}),
        },
        body: JSON.stringify(payload),
        signal: options.signal,
      })
    } catch {
      if (options.signal?.aborted) return
      throw new Refused(
        503,
        refusal(
          503,
          `${label} became unreachable during inference. Never silently routed to Cloud.`
        )
      )
    }

    if (!chatRes.ok) {
      const body = await chatRes.text().catch(() => '')
      const status = chatRes.status
      const kindStatus = status === 403 || status === 404 ? 403 : status
      throw new Refused(
        status,
        refusal(
          kindStatus,
          reason(body) ||
            `${label} refused the request (${status}). Never silently routed to Cloud.`
        )
      )
    }

    const ct = (chatRes.headers.get('content-type') || '').toLowerCase()
    if (ct.includes('application/json') || !chatRes.body) {
      const json = (await chatRes.json().catch(() => null)) as { error?: { message?: unknown } | string } | null
      if (json && typeof json === 'object' && json.error) {
        const msg =
          typeof json.error === 'object' && typeof json.error.message === 'string'
            ? json.error.message
            : typeof json.error === 'string'
              ? json.error
              : `${label} returned an error. Never silently routed to Cloud.`
        throw new Refused(503, refusal(503, msg))
      }
      const { content, reasoning } = extractStreamDelta(json)
      if (reasoning) options.onReasoningDelta?.(reasoning)
      if (content) options.onDelta(content)
      return
    }

    const reader = chatRes.body.getReader()
    const feed = parser((frame) => handleSseFrame(frame.data))
    const decoder = utf8()
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        if (value) feed.feed(decoder.decode(value))
      }
      const tail = decoder.flush()
      if (tail) feed.feed(tail)
    } catch (error) {
      if (options.signal?.aborted) return
      throw error
    } finally {
      reader.releaseLock?.()
    }
  } finally {
    await releaseDispatchLease(fetchImpl, parsed.deviceId, leaseId, auth)
  }
}

// Favorites persistence backed by `lib/prefs.ts` (AsyncStorage + reactive store).
export function getFavorites(): string[] {
  return prefs.snapshot().favorites
}

export function isFavorite(modelId: string): boolean {
  const clean = modelId.trim()
  if (!clean) return false
  return prefs.snapshot().favorites.includes(clean)
}

export async function setFavorites(favorites: string[]): Promise<string[]> {
  const next = await prefs.update({ favorites })
  return next.favorites
}

export async function toggleFavorite(modelId: string): Promise<string[]> {
  const clean = modelId.trim()
  if (!clean) return prefs.snapshot().favorites
  const current = prefs.snapshot().favorites
  const nextList = current.includes(clean)
    ? current.filter((id) => id !== clean)
    : [...current, clean]
  const next = await prefs.update({ favorites: nextList })
  return next.favorites
}
