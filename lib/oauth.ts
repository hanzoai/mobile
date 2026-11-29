// The one place the OIDC PKCE identity constants and the redirect URI live.
// app/auth.tsx starts the flow with these; app/oauth/mobile.tsx completes it
// when Android 11+ relaunches the app on the redirect deep link instead of
// returning the URL to the in-flight auth session. One copy so the route and
// the request can never disagree about where the provider sends the code.

import { makeRedirectUri } from 'expo-auth-session'

export const issuer = 'https://hanzo.ai'
export const client = 'hanzo-mobile'

// hanzo://oauth/mobile — matched by the file route app/oauth/mobile.tsx, so a
// cold relaunch on Android 11+ lands on a real screen, not the unmatched route.
export const redirectUri: string = makeRedirectUri({ scheme: 'hanzo', path: 'oauth/mobile' })

export const scopes = ['openid', 'profile', 'email', 'offline_access']
