import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(__dirname, '..')

test('app/oauth/mobile.tsx is a matched route for hanzo://oauth/mobile, not the unmatched screen', () => {
  const route = path.join(ROOT, 'app/oauth/mobile.tsx')
  expect(fs.existsSync(route)).toBe(true)

  const source = fs.readFileSync(route, 'utf8')
  expect(source).toContain('oauth.redirectUri')
  expect(source).toContain('useAuthRequest')
  expect(source).toContain('exchangeCodeAsync')
  // A matched route renders nothing while the exchange completes, so it
  // cannot fall through to Expo Router's unmatched-route screen.
  expect(source).toContain('return null')
})

test('auth.tsx and app/oauth/mobile.tsx share one redirect URI so they cannot disagree', () => {
  const auth = fs.readFileSync(path.join(ROOT, 'app/auth.tsx'), 'utf8')
  const callback = fs.readFileSync(path.join(ROOT, 'app/oauth/mobile.tsx'), 'utf8')
  const oauth = fs.readFileSync(path.join(ROOT, 'lib/oauth.ts'), 'utf8')

  expect(oauth).toContain("makeRedirectUri({ scheme: 'hanzo', path: 'oauth/mobile' })")
  expect(oauth).toContain('export const redirectUri')
  expect(auth).toContain("import * as oauth from '@/lib/oauth'")
  expect(auth).toContain('const redirect = oauth.redirectUri')
expect(callback).toContain('redirectUri: oauth.redirectUri')
})

test('auth.tsx keeps every sign-in entry and the API-key path untouched', () => {
  const auth = fs.readFileSync(path.join(ROOT, 'app/auth.tsx'), 'utf8')
  expect(auth).toContain('Continue with Google')
  expect(auth).toContain('Continue with GitHub')
  expect(auth).toContain('Continue with Hanzo ID')
  expect(auth).toContain('Use API key')
  expect(auth).toContain('Continue without signing in')
  expect(auth).toContain("v1('/models')")
  expect(auth).not.toContain('store.issuer')
  expect(auth).not.toContain('makeRedirectUri')
})
