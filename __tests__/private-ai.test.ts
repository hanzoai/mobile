import { turn } from '@/components/chat/turn'
import { Refused } from '@/lib/api'
import { defaultModel, models } from '@/lib/models'
import * as prefs from '@/lib/prefs'
import {
  classifyPrivateModelStability,
  controlRemoteModel,
  dispatchRemotePrivateChat,
  fetchLinkedPrivateDevices,
  filterPublicCatalog,
  formatDeviceModelId,
  formatModelDisplay,
  formatPrivateModelTitle,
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
import {
  METHOD_LOCAL_AI_CHAT,
  buildZapRequest,
  buildZapResponse,
  encodeUtf8,
  parseZapRequest,
  parseZapResponse,
  type WebSocketLike,
} from '@/lib/zap-ws'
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
      'Zen7-35B-A3B-mlx-4bit-v6',
      'Zen7-Coder-35B-A3B-mlx-4bit-exp',
      'Zen7-Cyber-35B-A3B-mlx-4bit-exp',
      'Zen7-Mini-35B-A3B-mlx-exp',
      'zenlm/Zen7-Coder-35B-A3B-mlx-4bit-exp',
      'zenlm/Zen7-Cyber-35B-A3B-mlx-4bit-exp',
      'zenlm/Zen7-Mini-35B-A3B-mlx-exp',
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
            { id: 'Zen7-35B-A3B-mlx-4bit-v6' },
            { id: 'Zen7-Coder-35B-A3B-mlx-4bit-exp' },
            { id: 'Zen7-Cyber-35B-A3B-mlx-4bit-exp' },
            { id: 'Zen7-Mini-35B-A3B-mlx-exp' },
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

  test('detects reasoning capability (including Zen 7 on private devices) and formats device display labels', () => {
    expect(supportsReasoning('hanzo/zen')).toBe(true)
    expect(supportsReasoning('device:dev_1:local:zen6-nano-9b-mlx')).toBe(true)
    expect(supportsReasoning('device:src_isis:local:Zen7-35B-A3B-mlx-4bit-v5')).toBe(true)
    expect(supportsReasoning('Zen7-35B-A3B-mlx-4bit-v5')).toBe(true)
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

    const zen7Display = formatModelDisplay('device:src_isis:local:Zen7-35B-A3B-mlx-4bit-v5', [
      {
        id: 'src_isis',
        name: 'isis',
        availability: 'online',
        hardwareSummary: 'macOS · arm64',
        shareScope: 'private',
        owned: true,
        models: [],
        runningModels: ['Zen7-35B-A3B-mlx-4bit-v5'],
      },
    ])
    expect(zen7Display).toEqual({
      title: 'Zen 7 35B A3B v5',
      subtitle: 'Private · isis',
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

  test('fetchLinkedPrivateDevices preserves user private Zen 7 on isis and ignores CLI login providers', async () => {
    await store.set({ kind: 'iam', token: 'jwt-valid' })
    const fetcher = jest.fn(async () =>
      new Response(
        JSON.stringify({
          sources: [
            {
              id: 'src_isis',
              name: 'isis',
              os: 'darwin',
              arch: 'arm64',
              state: 'online',
              zap: 'wss://api.hanzo.ai/v1/devices/src_isis/zap',
              providers: [
                {
                  provider: 'hanzo-engine',
                  instance: 'Qwen4-35B-A3B-clean-4bit',
                  kind: 'local_ai',
                  state: 'ready',
                  plan: 'available',
                  models: ['Qwen4-35B-A3B-clean-4bit'],
                },
                {
                  provider: 'hanzo-engine',
                  instance: 'Zen7-35B-A3B-mlx-4bit-v5',
                  kind: 'local_ai',
                  state: 'ready',
                  plan: 'loaded',
                  models: ['Zen7-35B-A3B-mlx-4bit-v5'],
                },
                { provider: 'hanzo', instance: 'hanzo-gateway', kind: 'login', state: 'ready', plan: 'unified' },
                { provider: 'claude', instance: 'claude', kind: 'login', state: 'ready' },
              ],
            },
          ],
        }),
        { status: 200 }
      )
    )

    const devices = await fetchLinkedPrivateDevices({ fetcher })
    expect(devices).toHaveLength(1)
    const isis = devices[0]!
    // Running (loaded) Zen 7 sorts first; CLI login `hanzo-gateway` is NOT misclassified as a local model
    expect(isis.models.map((m) => m.modelId)).toEqual(['Zen7-35B-A3B-mlx-4bit-v5', 'Qwen4-35B-A3B-clean-4bit'])
    expect(isis.models[0]).toMatchObject({
      id: 'device:src_isis:local:Zen7-35B-A3B-mlx-4bit-v5',
      title: 'Zen 7 35B A3B v5',
      variantLabel: 'MLX 4-bit',
      running: true,
      supportsReasoning: true,
    })
    expect(isis.models[1]?.running).toBe(false)
    expect(isis.runningModels).toEqual(['Zen7-35B-A3B-mlx-4bit-v5'])
  })

  test('ZAP v2 binary codec matches Go reference golden hex and streams reasoning + content over WSS relay', async () => {
    const goReqHex =
      '5a415000020000c8100000003e000000070000000100000000000000100000000900000011000000090000006361702d746f6b656e68656c6c6f2d7a6170'
    const goRespHex = '5a415000020000c81000000029000000c800000001000000000000000800000005000000776f726c64'
    const builtReq = buildZapRequest({
      method: 7,
      promiseId: 1,
      target: 0,
      cap: encodeUtf8('cap-token'),
      payload: encodeUtf8('hello-zap'),
    })
    const builtResp = buildZapResponse(200, 1, encodeUtf8('world'))
    expect(Buffer.from(builtReq).toString('hex')).toBe(goReqHex)
    expect(Buffer.from(builtResp).toString('hex')).toBe(goRespHex)
    expect(parseZapRequest(builtReq).method).toBe(7)
    expect(parseZapResponse(builtResp).status).toBe(200)

    await store.set({ kind: 'iam', token: 'jwt-valid' })
    const httpCalls: string[] = []
    let capturedPayload: Record<string, unknown> | null = null

    const fetcher = jest.fn(async (url: string, init?: RequestInit) => {
      httpCalls.push(`${init?.method ?? 'GET'} ${url}`)
      if (url.endsWith('/v1/devices/src_isis/dispatch')) {
        return new Response(
          JSON.stringify({
            lease: 'lse_ws_1',
            zap: 'wss://api.hanzo.ai/v1/devices/src_isis/zap',
            provider: 'hanzo-engine',
            instance: 'Zen7-35B-A3B-mlx-4bit-v5',
          }),
          { status: 200 }
        )
      }
      if (url.endsWith('/v1/devices/src_isis/dispatch/lse_ws_1')) {
        return new Response(null, { status: 200 })
      }
      return new Response('unexpected', { status: 500 })
    })

    const wsFactory = (_url: string): WebSocketLike => {
      const sock: WebSocketLike = {
        binaryType: 'arraybuffer',
        onopen: null,
        onmessage: null,
        onerror: null,
        onclose: null,
        send(data) {
          const parsed = parseZapRequest(data)
          expect(parsed.method).toBe(METHOD_LOCAL_AI_CHAT)
          capturedPayload = JSON.parse(Buffer.from(parsed.payload).toString('utf8')) as Record<string, unknown>
          const sse1 = 'data: {"choices":[{"delta":{"reasoning_content":"Thinking..."}}]}\n\n'
          const sse2 = 'data: {"choices":[{"delta":{"content":"Hello from Zen 7!"}}]}\n\n'
          const sse3 = 'data: [DONE]\n\n'
          queueMicrotask(() => {
            sock.onmessage?.({ data: buildZapResponse(206, parsed.promiseId, encodeUtf8(sse1)).buffer })
            sock.onmessage?.({ data: buildZapResponse(206, parsed.promiseId, encodeUtf8(sse2 + sse3)).buffer })
            sock.onmessage?.({ data: buildZapResponse(200, parsed.promiseId).buffer })
          })
        },
        close() {},
      }
      queueMicrotask(() => sock.onopen?.({}))
      return sock
    }

    let gotReasoning = ''
    let gotContent = ''
    await turn({
      model: 'device:src_isis:local:Zen7-35B-A3B-mlx-4bit-v5',
      messages: [{ id: '1', role: 'user', text: 'hi', at: Date.now() }],
      reasoningEffort: 'high',
      deviceName: 'isis',
      fetcher,
      wsFactory,
      onReasoningDelta: (r) => {
        gotReasoning += r
      },
      onDelta: (d) => {
        gotContent += d
      },
    })

    expect(gotReasoning).toBe('Thinking...')
    expect(gotContent).toBe('Hello from Zen 7!')
    expect(capturedPayload).toMatchObject({
      model: 'Zen7-35B-A3B-mlx-4bit-v5',
      reasoning_effort: 'high',
      stream: true,
      lease: 'lse_ws_1',
    })
    expect(httpCalls).toEqual([
      'POST https://api.hanzo.ai/v1/devices/src_isis/dispatch',
      'DELETE https://api.hanzo.ai/v1/devices/src_isis/dispatch/lse_ws_1',
    ])
  })
})

describe('Zen 7 Local Private AI variants (Qualified vs Experimental & Private · Nio)', () => {
  const ZEN7_V6 = 'Zen7-35B-A3B-mlx-4bit-v6'
  const ZEN7_CODER = 'Zen7-Coder-35B-A3B-mlx-4bit-exp'
  const ZEN7_CYBER = 'Zen7-Cyber-35B-A3B-mlx-4bit-exp'
  const ZEN7_MINI = 'Zen7-Mini-35B-A3B-mlx-exp'

  test('classifies stability, Private · Nio scope, crisp titles, and reasoning support for all 4 Zen 7 variants', () => {
    expect(classifyPrivateModelStability(ZEN7_V6)).toEqual({
      stabilityTier: 'qualified',
      stabilityLabel: 'Qualified',
      isDefaultFallback: true,
    })
    expect(classifyPrivateModelStability(`device:src_isis:local:${ZEN7_V6}`)).toEqual({
      stabilityTier: 'qualified',
      stabilityLabel: 'Qualified',
      isDefaultFallback: true,
    })
    expect(classifyPrivateModelStability(ZEN7_CODER)).toEqual({
      stabilityTier: 'experimental',
      stabilityLabel: 'Experimental',
    })
    expect(classifyPrivateModelStability(ZEN7_CYBER)).toEqual({
      stabilityTier: 'experimental',
      stabilityLabel: 'Experimental',
      privateScopeLabel: 'Private · Nio',
    })
    expect(classifyPrivateModelStability(ZEN7_MINI)).toEqual({
      stabilityTier: 'experimental',
      stabilityLabel: 'Experimental',
    })
    expect(classifyPrivateModelStability('Zen7-Mini-35B-A3B-mlx')).toEqual({
      stabilityTier: 'experimental',
      stabilityLabel: 'Experimental',
    })
    expect(classifyPrivateModelStability('Qwen4-35B-A3B-mlx-exp')).toEqual({
      stabilityTier: 'experimental',
      stabilityLabel: 'Experimental',
    })
    expect(classifyPrivateModelStability('zen6-nano-9b-mlx')).toEqual({
      stabilityTier: null,
    })

    expect(formatPrivateModelTitle(ZEN7_V6)).toBe('Zen 7 35B A3B v6')
    expect(formatPrivateModelTitle(ZEN7_CODER)).toBe('Zen 7 Coder 35B A3B')
    expect(formatPrivateModelTitle(ZEN7_CYBER)).toBe('Zen 7 Cyber 35B A3B')
    expect(formatPrivateModelTitle(ZEN7_MINI)).toBe('Zen 7 Mini 35B A3B')

    for (const id of [ZEN7_V6, ZEN7_CODER, ZEN7_CYBER, ZEN7_MINI]) {
      expect(supportsReasoning(id)).toBe(true)
      expect(supportsReasoning(formatDeviceModelId('src_isis', id))).toBe(true)
      expect(isPublicCatalogAllowed(id)).toBe(false)
    }
  })

  test('fetchLinkedPrivateDevices exposes all 4 Zen 7 variants on isis with Qualified sorting before Experimental', async () => {
    await store.set({ kind: 'iam', token: 'jwt-valid' })
    const fetcher = jest.fn(async () =>
      new Response(
        JSON.stringify({
          sources: [
            {
              id: 'src_isis',
              name: 'isis',
              os: 'darwin',
              arch: 'arm64',
              state: 'online',
              zap: 'wss://api.hanzo.ai/v1/devices/src_isis/zap',
              providers: [
                {
                  provider: 'hanzo-engine',
                  kind: 'local_ai',
                  state: 'ready',
                  plan: 'available',
                  models: [ZEN7_MINI, ZEN7_CYBER, ZEN7_CODER, ZEN7_V6],
                },
              ],
            },
          ],
        }),
        { status: 200 }
      )
    )

    const devices = await fetchLinkedPrivateDevices({ fetcher })
    expect(devices).toHaveLength(1)
    const isis = devices[0]!

    // Qualified default fallback (v6) sorts first among non-running models, then Experimental alphabetically
    expect(isis.models.map((m) => m.modelId)).toEqual([ZEN7_V6, ZEN7_CODER, ZEN7_CYBER, ZEN7_MINI])
    expect(isis.models[0]).toMatchObject({
      id: `device:src_isis:local:${ZEN7_V6}`,
      title: 'Zen 7 35B A3B v6',
      variantLabel: 'MLX 4-bit',
      running: false,
      supportsReasoning: true,
      stabilityTier: 'qualified',
      stabilityLabel: 'Qualified',
      isDefaultFallback: true,
    })
    expect(isis.models[1]).toMatchObject({
      id: `device:src_isis:local:${ZEN7_CODER}`,
      title: 'Zen 7 Coder 35B A3B',
      variantLabel: 'MLX 4-bit',
      supportsReasoning: true,
      stabilityTier: 'experimental',
      stabilityLabel: 'Experimental',
    })
    expect(isis.models[1]?.privateScopeLabel).toBeUndefined()
    expect(isis.models[2]).toMatchObject({
      id: `device:src_isis:local:${ZEN7_CYBER}`,
      title: 'Zen 7 Cyber 35B A3B',
      variantLabel: 'MLX 4-bit',
      supportsReasoning: true,
      stabilityTier: 'experimental',
      stabilityLabel: 'Experimental',
      privateScopeLabel: 'Private · Nio',
    })
    expect(isis.models[3]).toMatchObject({
      id: `device:src_isis:local:${ZEN7_MINI}`,
      title: 'Zen 7 Mini 35B A3B',
      variantLabel: 'MLX 4-bit',
      supportsReasoning: true,
      stabilityTier: 'experimental',
      stabilityLabel: 'Experimental',
    })
  })

  test('running experimental Zen 7 sorts first while Qualified v6 sorts first among non-running models', async () => {
    await store.set({ kind: 'iam', token: 'jwt-valid' })
    const fetcher = jest.fn(async () =>
      new Response(
        JSON.stringify({
          sources: [
            {
              id: 'src_isis',
              name: 'isis',
              os: 'darwin',
              arch: 'arm64',
              state: 'online',
              zap: 'wss://api.hanzo.ai/v1/devices/src_isis/zap',
              providers: [
                {
                  provider: 'hanzo-engine',
                  kind: 'local_ai',
                  state: 'ready',
                  plan: 'available',
                  models: [ZEN7_MINI, ZEN7_CODER, ZEN7_V6],
                },
                {
                  provider: 'hanzo-engine',
                  kind: 'local_ai',
                  state: 'ready',
                  plan: 'loaded',
                  models: [ZEN7_CYBER],
                },
              ],
            },
          ],
        }),
        { status: 200 }
      )
    )

    const devices = await fetchLinkedPrivateDevices({ fetcher })
    const isis = devices[0]!
    expect(isis.models.map((m) => m.modelId)).toEqual([ZEN7_CYBER, ZEN7_V6, ZEN7_CODER, ZEN7_MINI])
    expect(isis.models[0]?.running).toBe(true)
    expect(isis.models[1]?.running).toBe(false)
    expect(isis.models[1]?.stabilityLabel).toBe('Qualified')
    expect(isis.runningModels).toEqual([ZEN7_CYBER])
  })
})
