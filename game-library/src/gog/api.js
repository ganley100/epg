'use strict'

const zlib = require('node:zlib')
const auth = require('./auth')

// Talks to GOG for one signed-in account. `session` is { accessToken,
// refreshToken, expiresAt, userId }; onSession is called whenever it is refreshed.
class GogApi {
  constructor(session, { onSession = () => {}, fetchImpl = fetch } = {}) {
    this.session = session
    this.onSession = onSession
    this.fetch = fetchImpl
  }

  async token() {
    if (!this.session) throw new Error('Not signed in to GOG')
    if (Date.now() >= this.session.expiresAt) {
      this.session = await auth.refresh(this.session.refreshToken, this.fetch)
      this.onSession(this.session)
    }
    return this.session.accessToken
  }

  async request(url, { raw = false } = {}) {
    const res = await this.fetch(url, { headers: { Authorization: `Bearer ${await this.token()}` } })
    if (!res.ok) throw new Error(`GOG request failed (${res.status}): ${url}`)
    return raw ? Buffer.from(await res.arrayBuffer()) : res.json()
  }

  // Every game you own, with title, cover and platforms (DLCs are not listed
  // here; they show up under their game).
  async library() {
    const games = []
    let page = 1
    let totalPages = 1
    do {
      const body = await this.request(
        `https://embed.gog.com/account/getFilteredProducts?mediaType=1&sortBy=title&page=${page}`
      )
      totalPages = body.totalPages || 1
      for (const p of body.products || []) {
        games.push({
          store: 'gog',
          id: String(p.id),
          title: p.title,
          image: p.image ? `https:${p.image}_392.jpg` : null,
          platforms: Object.entries(p.worksOn || {})
            .filter(([, yes]) => yes)
            .map(([os]) => os.toLowerCase()),
          dlcCount: p.dlcCount || 0
        })
      }
      page++
    } while (page <= totalPages)
    return games
  }

  // IDs of everything owned, DLCs included.
  async ownedIds() {
    const body = await this.request('https://embed.gog.com/user/data/games')
    return new Set((body.owned || []).map(String))
  }

  async product(id) {
    return this.request(
      `https://api.gog.com/products/${id}?expand=downloads,expanded_dlcs,description&locale=en-US`
    )
  }

  // Galaxy builds: every published version of the game, newest first.
  async builds(id, os = 'windows') {
    const body = await this.request(
      `https://content-system.gog.com/products/${id}/os/${os}/builds?generation=2`
    )
    return body.items || []
  }

  // Turns an installer file's "downlink" into the real (signed) CDN URL.
  async resolveDownlink(downlink) {
    const body = await this.request(downlink)
    return { url: body.downlink, checksum: body.checksum || null }
  }

  // A CDN link for Galaxy content (chunks) of one product.
  async secureLink(productId) {
    const body = await this.request(
      `https://content-system.gog.com/products/${productId}/secure_link?generation=2&path=/&_version=2`
    )
    const urls = (body.urls || [])
      .filter(u => !u.supports_generation || u.supports_generation.includes(2))
      .sort((a, b) => (b.priority || 0) - (a.priority || 0))
    if (!urls.length) throw new Error(`GOG gave no download server for product ${productId}`)
    return urls
  }

  // Galaxy JSON that may or may not be zlib-compressed.
  async galaxyJson(url, { signed = true } = {}) {
    const buf = signed
      ? await this.request(url, { raw: true })
      : Buffer.from(await (await this.fetch(url)).arrayBuffer())
    return parseMaybeZlibJson(buf)
  }
}

function parseMaybeZlibJson(buf) {
  // zlib streams start with 0x78
  const text = buf[0] === 0x78 ? zlib.inflateSync(buf).toString('utf8') : buf.toString('utf8')
  return JSON.parse(text)
}

// Splits a product's offline downloads into separate entries, one per file
// GOG offers: each installer (per OS, language and version), patch, language
// pack and extra is its own row.
function offlineDownloads(product) {
  const d = product.downloads || {}
  const rows = []
  const add = (kind, list) => {
    for (const item of list || []) {
      rows.push({
        kind,
        id: String(item.id),
        productId: String(product.id),
        productTitle: product.title,
        name: item.name,
        os: item.os || null,
        language: item.language || null,
        languageFull: item.language_full || null,
        version: item.version || null,
        totalSize: item.total_size || 0,
        files: (item.files || []).map(f => ({ id: f.id, size: f.size, downlink: f.downlink }))
      })
    }
  }
  add('installer', d.installers)
  add('patch', d.patches)
  add('language pack', d.language_packs)
  add('extra', d.bonus_content)
  return rows
}

module.exports = { GogApi, offlineDownloads, parseMaybeZlibJson }
