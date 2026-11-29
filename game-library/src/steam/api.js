'use strict'

// Steam Web API: the games you own. Needs a free Web API key
// (https://steamcommunity.com/dev/apikey) and your SteamID64 or profile name.

async function getJson(url, fetchImpl) {
  const res = await fetchImpl(url)
  if (!res.ok) throw new Error(`Steam request failed (${res.status})`)
  return res.json()
}

async function resolveSteamId(key, idOrName, fetchImpl = fetch) {
  const value = String(idOrName || '').trim()
  if (/^\d{17}$/.test(value)) return value
  const name = value.replace(/^https?:\/\/steamcommunity\.com\/(id|profiles)\//, '').replace(/\/$/, '')
  if (/^\d{17}$/.test(name)) return name
  const body = await getJson(
    `https://api.steampowered.com/ISteamUser/ResolveVanityURL/v1/?key=${encodeURIComponent(key)}&vanityurl=${encodeURIComponent(name)}`,
    fetchImpl
  )
  if (body.response?.success !== 1) throw new Error(`Steam profile "${name}" was not found`)
  return body.response.steamid
}

function coverUrl(appId) {
  return `https://cdn.cloudflare.steamstatic.com/steam/apps/${appId}/library_600x900.jpg`
}

async function ownedGames(key, steamId, fetchImpl = fetch) {
  const body = await getJson(
    'https://api.steampowered.com/IPlayerService/GetOwnedGames/v1/?' +
      new URLSearchParams({ key, steamid: steamId, include_appinfo: '1', include_played_free_games: '1' }),
    fetchImpl
  )
  const games = body.response?.games
  if (!games) throw new Error('Steam returned no games. Is your profile\'s "Game details" set to Public?')
  return games
    .map(g => ({
      store: 'steam',
      id: String(g.appid),
      title: g.name,
      image: coverUrl(g.appid),
      platforms: ['windows'],
      playtimeMinutes: g.playtime_forever || 0
    }))
    .sort((a, b) => a.title.localeCompare(b.title))
}

module.exports = { resolveSteamId, ownedGames, coverUrl }
