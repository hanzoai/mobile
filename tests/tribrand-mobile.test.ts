import { BRANDS, normalizeBrandId, resolveBrand } from '@/lib/brand'

const appConfig = require('../app.config.js') as {
  resolveExpoConfig: (
    ctx?: { config?: Record<string, unknown> },
    env?: Record<string, string | undefined>
  ) => {
    name: string
    slug: string
    scheme: string
    icon: string
    ios: { bundleIdentifier: string }
    android: { package: string }
    extra: { brand: string; defaultChainId: number }
  }
}

describe('tri-brand mobile configuration', () => {
  it('resolves distinct branding and native default chains for Hanzo, Zoo, and Lux', () => {
    expect(resolveBrand('hanzo')).toMatchObject({
      id: 'hanzo',
      name: 'Hanzo',
      cloudApi: 'https://api.hanzo.ai',
      iamIssuer: 'https://hanzo.ai',
      chain: { chainId: 36963, token: '$AI' },
    })
    expect(resolveBrand('zoo')).toMatchObject({
      id: 'zoo',
      name: 'Zoo',
      cloudApi: 'https://api.zoo.cloud',
      iamIssuer: 'https://zoolabs.id',
      chain: { chainId: 200200, token: '$ZOO' },
    })
    expect(resolveBrand('lux')).toMatchObject({
      id: 'lux',
      name: 'Lux',
      cloudApi: 'https://api.lux.cloud',
      iamIssuer: 'https://lux.id',
      chain: { chainId: 96369, token: '$LUX' },
    })
    expect(normalizeBrandId('ZOO')).toBe('zoo')
    expect(normalizeBrandId('unknown')).toBe('hanzo')
    expect(Object.keys(BRANDS)).toEqual(['hanzo', 'zoo', 'lux'])
  })

  it('switches Expo name, icon, scheme, bundle ID, and defaultChainId via EXPO_PUBLIC_BRAND', () => {
    const zoo = appConfig.resolveExpoConfig({}, { EXPO_PUBLIC_BRAND: 'zoo' })
    expect(zoo.name).toBe('Zoo')
    expect(zoo.slug).toBe('zoo')
    expect(zoo.scheme).toBe('zoo')
    expect(zoo.icon).toBe('./assets/icon-zoo.png')
    expect(zoo.ios.bundleIdentifier).toBe('com.zoo.mobile')
    expect(zoo.android.package).toBe('com.zoo.mobile')
    expect(zoo.extra.brand).toBe('zoo')
    expect(zoo.extra.defaultChainId).toBe(200200)

    const lux = appConfig.resolveExpoConfig({}, { EXPO_PUBLIC_BRAND: 'lux' })
    expect(lux.name).toBe('Lux')
    expect(lux.slug).toBe('lux')
    expect(lux.scheme).toBe('lux')
    expect(lux.icon).toBe('./assets/icon-lux.png')
    expect(lux.ios.bundleIdentifier).toBe('com.lux.mobile')
    expect(lux.android.package).toBe('com.lux.mobile')
    expect(lux.extra.brand).toBe('lux')
    expect(lux.extra.defaultChainId).toBe(96369)
  })
})
