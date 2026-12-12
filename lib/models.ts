import { request } from './api'
import { isPublicCatalogAllowed } from './private-ai'

// The live catalog, ids only, sorted. /v1/models is OpenAI-shaped:
// { data: [{ id }] }. Nothing here is ever invented — an empty catalog
// returns an empty list and the caller renders that honestly. Private research
// models and unreleased Zen 7 checkpoints are strictly scrubbed.
export async function models(): Promise<string[]> {
  const catalog = await request<{ data?: { id?: unknown }[] }>('/models')
  const ids = new Set<string>()
  for (const row of catalog.data ?? []) {
    if (typeof row?.id === 'string' && row.id && isPublicCatalogAllowed(row.id)) ids.add(row.id)
  }
  return [...ids].sort()
}

const NON_CHAT_MODALITY =
  /(?:^|-)(?:image|img|tts|voice|video|vl|vision|embed|embedding|audio|whisper|ocr|rerank|transcribe|speech)(?:$|-)/i

// Pick a live chat text model from the catalog — never a modality SKU like
// zen3-image, zen3-tts, zen-image, or zen-vl. Prefers the free-tier flagship
// chat alias (`hanzo/zen`), then `zen7`, `zen-coder`, `zen6`, `zen5`, then any
// non-modality zen text generation, then any non-modality model.
export function defaultModel(ids: string[]): string | null {
  for (const preferred of ['hanzo/zen', 'zen7', 'zen-coder', 'zen6', 'zen5']) {
    if (ids.includes(preferred)) return preferred
  }
  return (
    ids.find((id) => /^zen\d/.test(id) && !NON_CHAT_MODALITY.test(id)) ??
    ids.find((id) => !NON_CHAT_MODALITY.test(id)) ??
    ids[0] ??
    null
  )
}

// The vision modality: a turn with an image attached is sent here.
export const vision = 'zen-vl'
