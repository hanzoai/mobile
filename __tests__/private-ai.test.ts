import { turn } from '@/components/chat/turn'
import { Refused } from '@/lib/api'
import { defaultModel, models } from '@/lib/models'
import * as prefs from '@/lib/prefs'
import {
  controlRemoteModel,
  dispatchRemotePrivateChat,
  fetchLinkedPrivateDevices,
  filterPublicCatalog,
  formatDeviceModelId,
  formatModelDisplay,
  getFavorites,
  isFavorite,
  isPrivateModelId,
  isPublicCatalogAllowed,
  parseModelRef,
  revokeDeviceAccess,
  sanitizeEncryptedDeviceUrl,
  supportsReasoning,
  toggleFavorite,
  updateDeviceShareScope,
  type LinkedPrivateDevice,
} from '@/lib/private-ai'
import * as store from '@/lib/store'

function sseResponse(frames: string[], status = 200): Response {
  const enc = new TextEncoder()
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const frame of frames) controller.enqueue(enc.encode(frame))
      controller.close()
    },
  })
  return new Response(body, {
    status,
    headers: { 'content-type': 'text/event-stream; charset=utf-8' },
  })
}

beforeEach(async () => {
  prefs.resetForTests()
  await store.clear()
})

describe('privacy scrub (isPublicCatalogAllowed)', () => {
  test('strictly blocks Zen 7 checkpoints, interim adapters, and internal research models', () => {
    const blocked = [
      'zen7',
      'zen7-35b-a3b-mlx-4bit',
      'zenlm/zen7-35b-a3b-mlx-4bit',
      'Zen7-v2-clean/adapter',
      'Zen7-v3-deep',
      'Zen7-v4-public',
      'Zen7-v5-public/adapter',
      'zenlm/model-v2-clean',
      'zenlm/model-v3-deep',
      'zenlm/model-v4-public',
      'zenlm/model-v5-public',
      'zenlm/foo/adapter',
      'zenlm/satori-alpha',
      'internal-benchmark',
    ]
    for (const id of blocked) {
      expect(isPublicCatalogAllowed(id)).toBe(false)
    }

    const allowed = [
      'hanzo/zen',
      'zen6',
      'zen6-nano-4b-mlx',
      'zenlm/zen-eco-4b-agent-gguf',
      'zen5',
      'zen-coder',
      'zen-vl',
    ]
    for (const id of allowed) {
      expect(isPublicCatalogAllowed(id)).toBe(true)
    }

    expect(filterPublicCatalog([...blocked, ...allowed])).toEqual(allowed)
  })

  test('models() scrubs private Zen 7 and adapter IDs from live /v1/models catalog', async () => {
    const real = globalThis.fetch
    globalThis.fetch = jest.fn(async () =>
      new Response(
        JSON.stringify({
          data: [
            { id: 'hanzo/zen' },
            { id: 'zen7' },
            { id: 'Zen7-v5-public/adapter' },
            { id: 'zenlm/zen6-nano-4b-mlx' },
            { id: 'zen3-image' },
          ],
        }),
        { status: 200 }
      )
    ) as unknown as typeof fetch

    try {
      const catalog = await models()
      expect(catalog).toEqual(['hanzo/zen', 'zen3-image', 'zenlm/zen6-nano-4b-mlx'])
      expect(defaultModel(catalog)).toBe('hanzo/zen')
    } finally {
      globalThis.fetch = real
    }
  })
})

describe('canonical model IDs and transport security', () => {
  test('parses local, private remote, and cloud model identifiers accurately', () => {
    expect(parseModelRef('local:zen6-nano-4b-mlx')).toEqual({
      kind: 'local',
      raw: 'local:zen6-nano-4b-mlx',
      modelId: 'zen6-nano-4b-mlx',
    })
    expect(isPrivateModelId('local:zen6-nano-4b-mlx')).toBe(true)

    const formatted = formatDeviceModelId('dev_studio', 'zen6-nano-9b-mlx')
    expect(formatted).toBe('device:dev_studio:local:zen6-nano-9b-mlx')
    expect(parseModelRef(formatted)).toEqual({
      kind: 'remote_private',
      raw: 'device:dev_studio:local:zen6-nano-9b-mlx',
      deviceId: 'dev_studio',
      provider: 'local',
      modelId: 'zen6-nano-9b-mlx',
    })
    expect(isPrivateModelId(formatted)).toBe(true)

    // Preserves colons inside model tags (e.g. Ollama tags)
    expect(parseModelRef('device:dev_gpu:ollama:llama3.3:70b')).toEqual({
      kind: 'remote_private',
      raw: 'device:dev_gpu:ollama:llama3.3:70b',
      deviceId: 'dev_gpu',
      provider: 'ollama',
      modelId: 'llama3.3:70b',
    })

    expect(parseModelRef('hanzo/zen')).toEqual({
      kind: 'cloud',
      raw: 'hanzo/zen',
      modelId: 'hanzo/zen',
    })
    expect(isPrivateModelId('hanzo/zen')).toBe(false)
  })

  test('detects reasoning capability and formats device display labels', () => {
    expect(supportsReasoning('hanzo/zen')).toBe(true)
    expect(supportsReasoning('device:dev_1:local:zen6-nano-9b-mlx')).toBe(true)
    expect(supportsReasoning('zen-eco-4b-thinking')).toBe(true)
    expect(supportsReasoning('zen-vl')).toBe(false)
    expect(supportsReasoning('zen-image')).toBe(false)
    expect(supportsReasoning('zen6-nano-2b-mlx')).toBe(false)

    const display = formatModelDisplay('device:dev_1:local:zen6-nano-9b-mlx', [
      {
        id: 'dev_1',
        name: 'Mac Studio',
        availability: 'online',
        hardwareSummary: 'macOS · arm64 · 128 GB RAM',
        shareScope: 'devices',
        owned: true,
        models: [],
        runningModels: [],
      },
    ])
    expect(display).toEqual({
      title: 'Zen 6 Nano 9B',
      subtitle: 'Private · Mac Studio',
      location: 'remote_private',
    })
  })

  test('sanitizeEncryptedDeviceUrl allows only public HTTPS/WSS URLs and rejects loopback or plain HTTP', () => {
    expect(sanitizeEncryptedDeviceUrl('https://zap.hanzo.ai/v1/dev/zap/dev_1/')).toBe(
      'https://zap.hanzo.ai/v1/dev/zap/dev_1'
    )
    expect(sanitizeEncryptedDeviceUrl('wss://api.hanzo.ai/v1/devices/dev_1/zap')).toBe(
      'wss://api.hanzo.ai/v1/devices/dev_1/zap'
    )

    expect(sanitizeEncryptedDeviceUrl('http://zap.hanzo.ai/v1/dev/zap/dev_1')).toBeUndefined()
    expect(sanitizeEncryptedDeviceUrl('ws://zap.hanzo.ai/v1/dev/zap/dev_1')).toBeUndefined()
    expect(sanitizeEncryptedDeviceUrl('https://127.0.0.1:3690')).toBeUndefined()
    expect(sanitizeEncryptedDeviceUrl('https://localhost:3690')).toBeUndefined()
    expect(sanitizeEncryptedDeviceUrl('wss://[::1]:3690')).toBeUndefined()
    expect(sanitizeEncryptedDeviceUrl('https://studio.local:3690')).toBeUndefined()
    expect(sanitizeEncryptedDeviceUrl('http://0.0.0.0:3690')).toBeUndefined()
  })
})

describe('authenticated /v1/devices lifecycle', () => {
  test('fetchLinkedPrivateDevices fetches /v1/devices?scope=team and rejects insecure ZAP URLs', async () => {
    // Unauthenticated returns empty without hitting network
    const unauthFetch = jest.fn()
    await expect(fetchLinkedPrivateDevices({ fetcher: unauthFetch })).resolves.toEqual([])
    expect(unauthFetch).not.toHaveBeenCalled()

    await store.set({ kind: 'iam', token: 'jwt-valid' })
    const calls: string[] = []
    const fetcher = jest.fn(async (url: string, init?: RequestInit) => {
      calls.push(`${init?.method ?? 'GET'} ${url}`)
      return new Response(
        JSON.stringify({
          devices: [
            {
              id: 'dev_studio',
              name: 'Mac Studio',
              state: 'online',
              share_scope: 'team',
              os: 'darwin',
              arch: 'arm64',
              ram_gb: 128,
              zap: 'https://zap.hanzo.ai/v1/dev/zap/dev_studio',
              providers: [{ provider: 'hanzo-engine', state: 'online', models: ['zen6-nano-9b-mlx'] }],
            },
            {
              id: 'dev_insecure',
              name: 'Dev Box',
              state: 'sleeping',
              share_scope: 'private',
              os: 'linux',
              arch: 'x86_64',
              ram_gb: 64,
              zap: 'http://127.0.0.1:3690',
              models: ['zen5-coder-gguf'],
            },
          ],
        }),
        { status: 200 }
      )
    })

    const devices = await fetchLinkedPrivateDevices({ fetcher })
    expect(calls).toEqual(['GET https://api.hanzo.ai/v1/devices?scope=team'])
    expect(devices).toHaveLength(2)
    expect(devices[0]).toMatchObject({
      id: 'dev_studio',
      name: 'Mac Studio',
      availability: 'online',
      hardwareSummary: 'macOS · arm64 · 128 GB RAM',
      shareScope: 'team',
      runningModels: ['zen6-nano-9b-mlx'],
      zapUrl: 'https://zap.hanzo.ai/v1/dev/zap/dev_studio',
    })
    expect(devices[0]?.models[0]?.id).toBe('device:dev_studio:local:zen6-nano-9b-mlx')
    expect(devices[1]).toMatchObject({
      id: 'dev_insecure',
      availability: 'sleeping',
      shareScope: 'private',
      zapUrl: undefined, // loopback HTTP explicitly rejected
    })
  })

  test('updateDeviceShareScope PATCHes /v1/devices/:id/share and revokeDeviceAccess handles 404 idempotently', async () => {
    await store.set({ kind: 'iam', token: 'jwt-valid' })
    const calls: { method: string; url: string; body?: string }[] = []
    const fetcher = jest.fn(async (url: string, init?: RequestInit) => {
      calls.push({
        method: init?.method ?? 'GET',
        url,
        body: typeof init?.body === 'string' ? init.body : undefined,
      })
      if (init?.method === 'PATCH') return new Response(JSON.stringify({ ok: true }), { status: 200 })
      if (init?.method === 'DELETE') return new Response('not found', { status: 404 })
      return new Response('err', { status: 500 })
    })

    await updateDeviceShareScope('dev_studio', 'org', { fetcher })
    await revokeDeviceAccess('dev_gone', { fetcher })

    expect(calls).toEqual([
      {
        method: 'PATCH',
        url: 'https://api.hanzo.ai/v1/devices/dev_studio/share',
        body: JSON.stringify({ share_scope: 'org' }),
      },
      {
        method: 'DELETE',
        url: 'https://api.hanzo.ai/v1/devices/dev_gone',
        body: undefined,
      },
    ])
  })
})

describe('remote start/stop, device:* routing, and ZERO silent cloud fallback', () => {
  test('controlRemoteModel acquires lease, calls ZAP start/stop, and always releases lease in finally', async () => {
    await store.set({ kind: 'iam', token: 'jwt-valid' })
    const calls: string[] = []
    let failControl = false

    const fetcher = jest.fn(async (url: string, init?: RequestInit) => {
      calls.push(`${init?.method ?? 'GET'} ${url}`)
      if (url.endsWith('/v1/devices/dev_studio/dispatch')) {
        return new Response(
          JSON.stringify({ lease: 'lse_99', zap: 'wss://zap.hanzo.ai/v1/dev/zap/dev_studio' }),
          { status: 200 }
        )
      }
      if (url.endsWith('/v1/local-ai/stop')) {
        if (failControl) return new Response(JSON.stringify({ error: 'engine busy' }), { status: 500 })
        return new Response(JSON.stringify({ stopped: true }), { status: 200 })
      }
      if (url.endsWith('/v1/devices/dev_studio/dispatch/lse_99')) {
        return new Response(null, { status: 204 })
      }
      return new Response('not found', { status: 404 })
    })

    const res = await controlRemoteModel('dev_studio', 'stop', 'zen6-nano-9b-mlx', { fetcher })
    expect(res.ok).toBe(true)
    expect(calls).toEqual([
      'POST https://api.hanzo.ai/v1/devices/dev_studio/dispatch',
      'POST https://zap.hanzo.ai/v1/dev/zap/dev_studio/v1/local-ai/stop',
      'DELETE https://api.hanzo.ai/v1/devices/dev_studio/dispatch/lse_99',
    ])

    // Lease MUST still be released even when control endpoint fails
    calls.length = 0
    failControl = true
    await expect(controlRemoteModel('dev_studio', 'stop', 'zen6-nano-9b-mlx', { fetcher })).rejects.toThrow(Refused)
    expect(calls).toContain('DELETE https://api.hanzo.ai/v1/devices/dev_studio/dispatch/lse_99')
  })

  test('device:* chat routes through encrypted ZAP lease with reasoningEffort and releases lease in finally', async () => {
    await store.set({ kind: 'iam', token: 'jwt-valid' })
    const calls: string[] = []
    let sentBody: Record<string, unknown> | null = null
    let sentLeaseHeader: string | null = null

    const fetcher = jest.fn(async (url: string, init?: RequestInit) => {
      calls.push(`${init?.method ?? 'GET'} ${url}`)
      if (url.endsWith('/v1/devices/dev_studio/dispatch')) {
        return new Response(
          JSON.stringify({ lease: 'lse_chat_1', zap: 'https://zap.hanzo.ai/v1/dev/zap/dev_studio' }),
          { status: 200 }
        )
      }
      if (url.endsWith('/v1/local-ai/chat')) {
        sentBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
        const headers = (init?.headers ?? {}) as Record<string, string>
        sentLeaseHeader = headers['X-Hanzo-Lease'] ?? null
        return sseResponse([
          'data: {"choices":[{"delta":{"content":"Hello "}}]}\n\n',
          'data: {"choices":[{"delta":{"content":"private!"}}]}\n\n',
          'data: [DONE]\n\n',
        ])
      }
      if (url.endsWith('/v1/devices/dev_studio/dispatch/lse_chat_1')) {
        return new Response(null, { status: 204 })
      }
      return new Response('unexpected', { status: 500 })
    })

    let output = ''
    await turn({
      model: 'device:dev_studio:local:zen6-nano-9b-mlx',
      messages: [{ id: '1', role: 'user', text: 'hi', at: Date.now() }],
      reasoningEffort: 'high',
      deviceName: 'Mac Studio',
      fetcher,
      onDelta: (d) => {
        output += d
      },
    })

    expect(output).toBe('Hello private!')
    expect(sentLeaseHeader).toBe('lse_chat_1')
    expect(sentBody).toMatchObject({
      model: 'zen6-nano-9b-mlx',
      reasoning_effort: 'high',
      stream: true,
    })
    expect(calls).toEqual([
      'POST https://api.hanzo.ai/v1/devices/dev_studio/dispatch',
      'POST https://zap.hanzo.ai/v1/dev/zap/dev_studio/v1/local-ai/chat',
      'DELETE https://api.hanzo.ai/v1/devices/dev_studio/dispatch/lse_chat_1',
    ])
    expect(calls.some((c) => c.includes('/v1/chat/completions'))).toBe(false)
  })

  test('STRICT NO SILENT CLOUD FALLBACK: offline, sleeping, revoked, local:*, or 404 device throws Refused and never calls Cloud', async () => {
    await store.set({ kind: 'iam', token: 'jwt-valid' })
    const cloudSpy = jest.fn()
    const realFetch = globalThis.fetch
    globalThis.fetch = cloudSpy as unknown as typeof fetch

    try {
      const states: LinkedPrivateDevice['availability'][] = ['offline', 'sleeping', 'revoked']
      for (const availability of states) {
        const dev: LinkedPrivateDevice = {
          id: 'dev_off',
          name: 'Studio Box',
          availability,
          hardwareSummary: 'macOS · arm64 · 64 GB RAM',
          shareScope: 'devices',
          owned: true,
          models: [],
          runningModels: [],
        }
        await expect(
          dispatchRemotePrivateChat({
            model: 'device:dev_off:local:zen6-nano-9b-mlx',
            messages: [{ role: 'user', content: 'secret prompt' }],
            knownDevice: dev,
            fetcher: cloudSpy,
            onDelta: () => {},
          })
        ).rejects.toThrow(Refused)
      }

      // local:* never silently falls back to cloud
      await expect(
        turn({
          model: 'local:zen6-nano-4b-mlx',
          messages: [{ id: '1', role: 'user', text: 'local only', at: Date.now() }],
          fetcher: cloudSpy,
          onDelta: () => {},
        })
      ).rejects.toThrow(Refused)

      expect(cloudSpy).not.toHaveBeenCalled()

      // 404 / revoked during dispatch throws Refused (permission) and never calls /v1/chat/completions
      const seen: string[] = []
      const revokedFetcher = jest.fn(async (url: string) => {
        seen.push(url)
        return new Response(JSON.stringify({ error: 'device revoked' }), { status: 404 })
      })

      let caught: unknown
      try {
        await dispatchRemotePrivateChat({
          model: 'device:dev_revoked:local:zen6-nano-9b-mlx',
          messages: [{ role: 'user', content: 'test' }],
          fetcher: revokedFetcher,
          onDelta: () => {},
        })
      } catch (err) {
        caught = err
      }
      expect(caught).toBeInstanceOf(Refused)
      expect((caught as Refused).kind).toBe('permission')
      expect((caught as Refused).status).toBe(404)
      expect(seen).toEqual(['https://api.hanzo.ai/v1/devices/dev_revoked/dispatch'])
      expect(seen.some((u) => u.includes('/chat/completions'))).toBe(false)

      // Insecure loopback ZAP returned by dispatch is refused AND lease is still released
      const insecureSeen: string[] = []
      const insecureFetcher = jest.fn(async (url: string, init?: RequestInit) => {
        insecureSeen.push(`${init?.method ?? 'GET'} ${url}`)
        if (url.endsWith('/dispatch')) {
          return new Response(JSON.stringify({ lease: 'lse_bad', zap: 'http://127.0.0.1:3690' }), { status: 200 })
        }
        return new Response(null, { status: 204 })
      })
      await expect(
        dispatchRemotePrivateChat({
          model: 'device:dev_bad:local:zen6-nano-9b-mlx',
          messages: [{ role: 'user', content: 'test' }],
          fetcher: insecureFetcher,
          onDelta: () => {},
        })
      ).rejects.toThrow(Refused)
      expect(insecureSeen).toEqual([
        'POST https://api.hanzo.ai/v1/devices/dev_bad/dispatch',
        'DELETE https://api.hanzo.ai/v1/devices/dev_bad/dispatch/lse_bad',
      ])
    } finally {
      globalThis.fetch = realFetch
    }
  })

  test('favorites persist cleanly via prefs store', async () => {
    expect(getFavorites()).toEqual([])
    expect(isFavorite('hanzo/zen')).toBe(false)

    await toggleFavorite('hanzo/zen')
    await toggleFavorite('device:dev_1:local:zen6-nano-9b-mlx')
    expect(getFavorites()).toEqual(['hanzo/zen', 'device:dev_1:local:zen6-nano-9b-mlx'])
    expect(isFavorite('hanzo/zen')).toBe(true)

    await toggleFavorite('hanzo/zen')
    expect(getFavorites()).toEqual(['device:dev_1:local:zen6-nano-9b-mlx'])
    expect(isFavorite('hanzo/zen')).toBe(false)
  })
})
