export type BrandId = 'hanzo' | 'zoo' | 'lux'

export type BrandChainConfig = {
  name: string
  chainId: number
  token: string
  rpc: string
  localRpc: string
  explorer: string
}

export type MobileBrandConfig = {
  id: BrandId
  name: string
  slug: string
  scheme: string
  iosBundleId: string
  androidPackage: string
  cloudApi: string
  cloudHost: string
  iamIssuer: string
  iamClient: string
  iamLabel: string
  privacyUrl: string
  privacyLabel: string
  chain: BrandChainConfig
}

const HANZO: MobileBrandConfig = {
  id: 'hanzo',
  name: 'Hanzo',
  slug: 'hanzo',
  scheme: 'hanzo',
  iosBundleId: 'ai.hanzo.mobile',
  androidPackage: 'ai.hanzo.mobile',
  cloudApi: 'https://api.hanzo.ai',
  cloudHost: 'api.hanzo.ai',
  iamIssuer: 'https://hanzo.ai',
  iamClient: 'hanzo-mobile',
  iamLabel: 'Hanzo ID',
  privacyUrl: 'https://hanzo.ai/privacy',
  privacyLabel: 'hanzo.ai/privacy',
  chain: {
    name: 'Hanzo Mainnet',
    chainId: 36963,
    token: '$AI',
    rpc: 'https://rpc.hanzo.ai/ext/bc/C/rpc',
    localRpc: 'http://127.0.0.1:19630/v1/chain/hanzo/rpc',
    explorer: 'https://explorer.hanzo.ai',
  },
}

const ZOO: MobileBrandConfig = {
  id: 'zoo',
  name: 'Zoo',
  slug: 'zoo',
  scheme: 'zoo',
  iosBundleId: 'com.zoo.mobile',
  androidPackage: 'com.zoo.mobile',
  cloudApi: 'https://api.zoo.cloud',
  cloudHost: 'api.zoo.cloud',
  iamIssuer: 'https://zoolabs.id',
  iamClient: 'zoo-mobile',
  iamLabel: 'Zoo ID',
  privacyUrl: 'https://zoo.ngo/privacy',
  privacyLabel: 'zoo.ngo/privacy',
  chain: {
    name: 'Zoo Mainnet',
    chainId: 200200,
    token: '$ZOO',
    rpc: 'https://rpc.zoo.network/ext/bc/C/rpc',
    localRpc: 'http://127.0.0.1:19630/v1/chain/zoo/rpc',
    explorer: 'https://explorer.zoo.network',
  },
}

const LUX: MobileBrandConfig = {
  id: 'lux',
  name: 'Lux',
  slug: 'lux',
  scheme: 'lux',
  iosBundleId: 'com.lux.mobile',
  androidPackage: 'com.lux.mobile',
  cloudApi: 'https://api.lux.cloud',
  cloudHost: 'api.lux.cloud',
  iamIssuer: 'https://lux.id',
  iamClient: 'lux-mobile',
  iamLabel: 'Lux ID',
  privacyUrl: 'https://lux.network/privacy',
  privacyLabel: 'lux.network/privacy',
  chain: {
    name: 'Lux Mainnet',
    chainId: 96369,
    token: '$LUX',
    rpc: 'https://api.lux.network/ext/bc/C/rpc',
    localRpc: 'http://127.0.0.1:19630/v1/chain/c/rpc',
    explorer: 'https://explorer.lux.network',
  },
}

export const BRANDS: Record<BrandId, MobileBrandConfig> = {
  hanzo: HANZO,
  zoo: ZOO,
  lux: LUX,
}

export function normalizeBrandId(raw: unknown): BrandId {
  if (typeof raw !== 'string') return 'hanzo'
  const cleaned = raw.trim().toLowerCase()
  if (cleaned === 'zoo') return 'zoo'
  if (cleaned === 'lux') return 'lux'
  return 'hanzo'
}

function readExpoExtraBrand(): unknown {
  try {
    const mod = require('expo-constants') as { default?: { expoConfig?: { extra?: Record<string, unknown> } } }
    return mod?.default?.expoConfig?.extra?.brand
  } catch {
    return undefined
  }
}

export function resolveBrand(override?: string | null): MobileBrandConfig {
  if (override) return BRANDS[normalizeBrandId(override)]
  const extraBrand = readExpoExtraBrand()
  const envBrand =
    typeof process !== 'undefined'
      ? process.env.EXPO_PUBLIC_BRAND ?? process.env.HANZO_BRAND ?? process.env.BRAND
      : undefined
  return BRANDS[normalizeBrandId(envBrand ?? extraBrand)]
}

export const activeBrand: MobileBrandConfig = resolveBrand()
