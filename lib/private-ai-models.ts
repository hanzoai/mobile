export type ExecutionLocation = 'local' | 'remote_private' | 'cloud'
export type DeviceAvailability = 'online' | 'offline' | 'sleeping' | 'revoked'
export type DeviceShareScope = 'private' | 'devices' | 'team' | 'org'
export type ReasoningEffort = 'off' | 'low' | 'medium' | 'high'
export type ModelStabilityTier = 'qualified' | 'experimental' | null

export type PrivateModelStability = {
  stabilityTier: ModelStabilityTier
  stabilityLabel?: 'Qualified' | 'Experimental'
  privateScopeLabel?: 'Private · Nio'
  isDefaultFallback?: boolean
}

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
  stabilityTier: ModelStabilityTier
  stabilityLabel?: 'Qualified' | 'Experimental'
  privateScopeLabel?: 'Private · Nio'
  isDefaultFallback?: boolean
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
const REASONING_RE = /(?:think|reason|r1\b|zen-?7(?:$|[-_/.\d])|zen6-nano-[49]b|zen-eco-4b|hanzo\/zen\b|zen-coder|zen6\b|zen5-coder|qwen3|qwen4|o1\b|o3\b|o4\b|claude-3\.7|claude-4|opus|sonnet|deepseek-r|coder)/i

export function supportsReasoning(modelId?: string | null): boolean {
  const parsed = parseModelRef(modelId)
  const target = (parsed.modelId || parsed.raw).toLowerCase()
  if (!target || NON_REASONING_RE.test(target)) return false
  return REASONING_RE.test(target)
}

const EXPERIMENTAL_MODEL_RE = /(?:^|[-_.])(?:exp|experimental)(?:$|[-_.])/i
const ZEN7_MINI_RE = /(?:^|[-_.])zen-?7[-_.]mini(?:$|[-_.])/i
const ZEN7_CYBER_RE = /(?:^|[-_.])zen-?7[-_.]cyber(?:$|[-_.])/i
const ZEN7_QUALIFIED_DEFAULT_RE = /^zen-?7[-_.]35b[-_.]a3b(?:[-_.][a-z0-9]+)*[-_.]v6(?:$|[-_.])/i
const ZEN7_QUALIFIED_BASE_RE = /^zen-?7[-_.]35b[-_.]a3b(?:[-_.][a-z0-9]+)*[-_.]v\d+(?:\.\d+)?(?:$|[-_.])/i

export function classifyPrivateModelStability(modelId?: string | null): PrivateModelStability {
  const parsed = parseModelRef(modelId)
  const cleaned = (parsed.modelId || parsed.raw).trim().replace(/^hanzo-local\//i, '')
  const leaf = (cleaned.split('/').filter(Boolean).pop() ?? cleaned).trim()
  if (!leaf) return { stabilityTier: null }

  const privateScopeLabel = ZEN7_CYBER_RE.test(leaf) ? ('Private · Nio' as const) : undefined

  if (EXPERIMENTAL_MODEL_RE.test(leaf) || ZEN7_MINI_RE.test(leaf)) {
    return {
      stabilityTier: 'experimental',
      stabilityLabel: 'Experimental',
      ...(privateScopeLabel ? { privateScopeLabel } : {}),
    }
  }

  if (ZEN7_QUALIFIED_DEFAULT_RE.test(leaf)) {
    return {
      stabilityTier: 'qualified',
      stabilityLabel: 'Qualified',
      isDefaultFallback: true,
      ...(privateScopeLabel ? { privateScopeLabel } : {}),
    }
  }

  if (ZEN7_QUALIFIED_BASE_RE.test(leaf)) {
    return {
      stabilityTier: 'qualified',
      stabilityLabel: 'Qualified',
      ...(privateScopeLabel ? { privateScopeLabel } : {}),
    }
  }

  return {
    stabilityTier: null,
    ...(privateScopeLabel ? { privateScopeLabel } : {}),
  }
}

function stabilitySortRank(model: PrivateDeviceModel): number {
  if (model.isDefaultFallback) return 0
  if (model.stabilityTier === 'qualified') return 1
  if (model.stabilityTier === 'experimental') return 3
  return 2
}

export function comparePrivateDeviceModels(a: PrivateDeviceModel, b: PrivateDeviceModel): number {
  if (a.running !== b.running) return a.running ? -1 : 1
  const rankDiff = stabilitySortRank(a) - stabilitySortRank(b)
  if (rankDiff !== 0) return rankDiff
  return a.title.localeCompare(b.title) || a.modelId.localeCompare(b.modelId)
}

export function inferFormat(repoOrId: string): 'MLX' | 'GGUF' | 'Safetensors' {
  const lower = repoOrId.toLowerCase()
  if (lower.includes('mlx')) return 'MLX'
  if (lower.includes('gguf')) return 'GGUF'
  return 'Safetensors'
}

export function inferQuant(repoOrId: string): string {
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
    .replace(
      /[-_.](?:mlx|gguf|safetensors|awq|gptq|exl2|fp8|fp16|bf16|int4|int8|q[2-8](?:_[a-z0-9_]+)?|[23468]-?bit|agent|instruct|thinking|chat|exp|experimental)(?=$|[-_.])/gi,
      ''
    )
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
