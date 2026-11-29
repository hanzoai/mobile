import { exchangeCodeAsync, useAuthRequest, useAutoDiscovery } from 'expo-auth-session'
import { useRouter } from 'expo-router'
import * as WebBrowser from 'expo-web-browser'
import { useEffect } from 'react'

import * as oauth from '@/lib/oauth'
import * as prefs from '@/lib/prefs'
import * as store from '@/lib/store'

// Closes the auth browser tab when the redirect lands back on the deep link.
WebBrowser.maybeCompleteAuthSession()

// The OIDC redirect lands here: on iOS the in-flight AuthSession returns the
// URL to the hook; on Android 11+ the OS relaunches the app at
// hanzo://oauth/mobile, and Expo Router matches this file route instead of
// rendering the unmatched-route screen. The hook parses the URL either way,
// and this component completes the PKCE exchange and navigates on.
export default function OAuthCallback() {
  const router = useRouter()
  const discovery = useAutoDiscovery(oauth.issuer)

  const [request, response] = useAuthRequest(
    {
      clientId: oauth.client,
      redirectUri: oauth.redirectUri,
      scopes: oauth.scopes,
    },
    discovery
  )

  useEffect(() => {
    if (!response) return
    if (response.type === 'error') {
      const error = response.error
      const said = [error?.code, error?.description ?? error?.message].filter(Boolean).join(': ')
      router.replace({ pathname: '/auth', params: { error: said || 'Hanzo ID refused the sign-in.' } })
      return
    }
    if (response.type !== 'success' || !discovery) return
    exchangeCodeAsync(
      {
        clientId: oauth.client,
        code: response.params.code ?? '',
        redirectUri: oauth.redirectUri,
        extraParams: request?.codeVerifier ? { code_verifier: request.codeVerifier } : {},
      },
      discovery
    )
      .then(async (granted) => {
        await store.set({
          kind: 'iam',
          token: granted.accessToken,
          refresh: granted.refreshToken,
          exp: granted.expiresIn ? (granted.issuedAt + granted.expiresIn) * 1000 : undefined,
        })
        await prefs.update({ guestMode: false })
        router.replace('/')
      })
      .catch((error: unknown) => {
        const said = error instanceof Error ? error.message : String(error)
        router.replace({ pathname: '/auth', params: { error: said } })
      })
  }, [response]) // eslint-disable-line react-hooks/exhaustive-deps

  return null
}
