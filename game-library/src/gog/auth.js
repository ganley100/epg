'use strict'

// GOG sign-in, the same way GOG Galaxy and other launchers (Heroic, Lutris,
// lgogdownloader) do it: open GOG's own login page, wait for it to redirect to
// on_login_success with a code, and swap the code for tokens.
// These are GOG Galaxy's public client credentials, used by all of those apps.
const CLIENT_ID = '46899977096215655'
const CLIENT_SECRET = '9d85c43b1482497dbbce61f6e4aa173a433796eeae2ca8c5f6129f2dc4de46d9'
const REDIRECT_URI = 'https://embed.gog.com/on_login_success?origin=client'

const LOGIN_URL =
  'https://auth.gog.com/auth?' +
  new URLSearchParams({
    client_id: CLIENT_ID,
    redirect_uri: REDIRECT_URI,
    response_type: 'code',
    layout: 'client2'
  })

// Returns the code if url is GOG's "login worked" redirect, else null.
function codeFromRedirect(url) {
  try {
    const u = new URL(url)
    if (u.hostname !== 'embed.gog.com' || u.pathname !== '/on_login_success') return null
    return u.searchParams.get('code')
  } catch {
    return null
  }
}

async function tokenRequest(params, fetchImpl = fetch) {
  const url =
    'https://auth.gog.com/token?' +
    new URLSearchParams({ client_id: CLIENT_ID, client_secret: CLIENT_SECRET, ...params })
  const res = await fetchImpl(url)
  if (!res.ok) throw new Error(`GOG sign-in failed (${res.status})`)
  const body = await res.json()
  if (!body.access_token) throw new Error('GOG sign-in failed: no access token in reply')
  return {
    accessToken: body.access_token,
    refreshToken: body.refresh_token,
    userId: body.user_id,
    // refresh a minute early
    expiresAt: Date.now() + (Number(body.expires_in) || 3600) * 1000 - 60_000
  }
}

function exchangeCode(code, fetchImpl) {
  return tokenRequest(
    { grant_type: 'authorization_code', code, redirect_uri: REDIRECT_URI },
    fetchImpl
  )
}

function refresh(refreshToken, fetchImpl) {
  return tokenRequest({ grant_type: 'refresh_token', refresh_token: refreshToken }, fetchImpl)
}

module.exports = { LOGIN_URL, REDIRECT_URI, codeFromRedirect, exchangeCode, refresh }
