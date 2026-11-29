'use strict'

// Installs one exact Galaxy build of a GOG game, with only the languages and
// DLCs you pick, straight from GOG's content servers (the same "generation 2"
// depot format GOG Galaxy uses). No installer is run: files are written
// directly into the install folder.

const fs = require('node:fs')
const fsp = require('node:fs/promises')
const path = require('node:path')
const crypto = require('node:crypto')
const zlib = require('node:zlib')
const { joinInside, languageName } = require('../util')

const META_BASE = 'https://gog-cdn-fastly.gog.com/content-system/v2/meta'

function galaxyPath(hash) {
  return `${hash.slice(0, 2)}/${hash.slice(2, 4)}/${hash}`
}

function manifestUrl(hash) {
  return `${META_BASE}/${galaxyPath(hash)}`
}

// Fills in one of GOG's url_format templates for a chunk.
function chunkUrl(endpoint, compressedMd5) {
  const params = { ...endpoint.parameters }
  params.path = `${params.path || ''}/${galaxyPath(compressedMd5)}`
  let url = endpoint.url_format
  for (const [key, value] of Object.entries(params)) {
    url = url.split(`{${key}}`).join(String(value))
  }
  return url
}

// Languages a build offers, from its depots ("*" means "every language").
function buildLanguages(buildManifest) {
  const set = new Set()
  for (const depot of buildManifest.depots || []) {
    for (const lang of depot.languages || []) if (lang !== '*') set.add(lang)
  }
  return [...set].sort((a, b) => languageName(a).localeCompare(languageName(b)))
}

// Products (base game + DLCs) a build has content for.
function buildProducts(buildManifest) {
  const names = new Map((buildManifest.products || []).map(p => [String(p.productId), p.name]))
  const ids = new Set((buildManifest.depots || []).map(d => String(d.productId)))
  return [...ids].map(id => ({
    productId: id,
    name: names.get(id) || id,
    isBase: id === String(buildManifest.baseProductId)
  }))
}

function sameLanguage(a, b) {
  return a === b || languageName(a) === languageName(b)
}

// Which depots to download for the chosen languages and products.
function selectDepots(buildManifest, { languages, productIds }) {
  const wanted = new Set(productIds.map(String))
  const depots = (buildManifest.depots || []).filter(depot => {
    if (!wanted.has(String(depot.productId))) return false
    const langs = depot.languages || ['*']
    return langs.includes('*') || langs.some(l => languages.some(w => sameLanguage(l, w)))
  })
  const offline = buildManifest.offlineDepot
  if (offline && offline.manifest && wanted.has(String(offline.productId))) {
    depots.push({ ...offline, isOfflineDepot: true })
  }
  return depots
}

function md5(buf) {
  return crypto.createHash('md5').update(buf).digest('hex')
}

async function fileMd5(file) {
  const hash = crypto.createHash('md5')
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk)
  return hash.digest('hex')
}

// Builds the full list of folders and files to write, from depot manifests.
// `loadManifest(hash)` returns a parsed depot manifest.
async function planInstall(depots, loadManifest) {
  const dirs = new Set()
  const files = new Map() // later depots win, like Galaxy
  const containers = []
  for (const depot of depots) {
    const manifest = await loadManifest(depot.manifest)
    const body = manifest.depot || {}
    let containerIndex = null
    if (body.smallFilesContainer && (body.smallFilesContainer.chunks || []).length) {
      containerIndex = containers.length
      containers.push({ productId: String(depot.productId), chunks: body.smallFilesContainer.chunks })
    }
    for (const item of body.items || []) {
      if (item.type === 'DepotDirectory') {
        dirs.add(item.path)
      } else if (item.type === 'DepotFile') {
        const chunks = item.chunks || []
        files.set(item.path.toLowerCase(), {
          path: item.path,
          productId: String(depot.productId),
          chunks,
          size: chunks.reduce((n, c) => n + Number(c.size), 0) || Number(item.sfcRef?.size || 0),
          md5: item.md5 || (chunks.length === 1 ? chunks[0].md5 : null),
          sfcRef: item.sfcRef && containerIndex !== null ? { ...item.sfcRef, container: containerIndex } : null
        })
      }
      // DepotLink (symlinks) only appears in Mac builds; skipped on Windows.
    }
  }
  const list = [...files.values()]
  return {
    dirs: [...dirs],
    files: list,
    containers,
    totalBytes: list.reduce((n, f) => n + f.size, 0)
  }
}

// Downloads and writes a planned install. Resumable: files already on disk
// with the right size (and md5, where GOG gives one) are skipped.
async function runInstall(plan, installDir, deps, { onProgress = () => {}, signal, workers = 4 } = {}) {
  const { getEndpoint, fetchChunk } = deps
  let doneBytes = 0
  const report = file => onProgress({ doneBytes, totalBytes: plan.totalBytes, file })
  const throwIfAborted = () => {
    if (signal && signal.aborted) throw new Error('Cancelled')
  }

  await fsp.mkdir(installDir, { recursive: true })
  for (const dir of plan.dirs) await fsp.mkdir(joinInside(installDir, dir), { recursive: true })

  const download = async (productId, chunk) => {
    throwIfAborted()
    let data
    for (let attempt = 0; ; attempt++) {
      try {
        const endpoint = await getEndpoint(productId, attempt > 0)
        data = await fetchChunk(chunkUrl(endpoint, chunk.compressedMd5), signal)
        break
      } catch (err) {
        if (attempt >= 3 || (signal && signal.aborted)) throw err
      }
    }
    const raw = zlib.inflateSync(data)
    if (chunk.md5 && md5(raw) !== chunk.md5) throw new Error('A downloaded chunk was damaged (md5 mismatch)')
    return raw
  }

  // Small files are packed into one container per depot: fetch it once.
  const containerFiles = []
  for (let i = 0; i < plan.containers.length; i++) {
    const container = plan.containers[i]
    const file = path.join(installDir, `.gamelibrary-sfc-${i}`)
    const out = await fsp.open(file, 'w')
    try {
      for (const chunk of container.chunks) await out.write(await download(container.productId, chunk))
    } finally {
      await out.close()
    }
    containerFiles.push(file)
  }

  const queue = [...plan.files]
  const writeOne = async file => {
    const target = joinInside(installDir, file.path)
    await fsp.mkdir(path.dirname(target), { recursive: true })

    const existing = await fsp.stat(target).catch(() => null)
    if (existing && existing.size === file.size && (!file.md5 || (await fileMd5(target)) === file.md5)) {
      doneBytes += file.size
      return report(file.path)
    }

    if (file.sfcRef && !file.chunks.length) {
      const src = await fsp.open(containerFiles[file.sfcRef.container], 'r')
      try {
        const buf = Buffer.alloc(Number(file.sfcRef.size))
        await src.read(buf, 0, buf.length, Number(file.sfcRef.offset))
        await fsp.writeFile(target, buf)
      } finally {
        await src.close()
      }
      doneBytes += file.size
      return report(file.path)
    }

    const tmp = `${target}.part`
    const out = await fsp.open(tmp, 'w')
    try {
      for (const chunk of file.chunks) {
        const raw = await download(file.productId, chunk)
        await out.write(raw)
        doneBytes += raw.length
        report(file.path)
      }
    } finally {
      await out.close()
    }
    await fsp.rename(tmp, target)
  }

  await Promise.all(
    Array.from({ length: Math.max(1, workers) }, async () => {
      while (queue.length) {
        throwIfAborted()
        await writeOne(queue.shift())
      }
    })
  )

  for (const file of containerFiles) await fsp.rm(file, { force: true })
  report(null)
}

// The game's own launch info (goggame-<id>.info), written by every GOG build.
async function findPlayTask(installDir, productId) {
  try {
    const info = JSON.parse(await fsp.readFile(path.join(installDir, `goggame-${productId}.info`), 'utf8'))
    const tasks = info.playTasks || []
    const task = tasks.find(t => t.isPrimary && t.path) || tasks.find(t => t.path)
    if (!task) return null
    return {
      exe: joinInside(installDir, task.path),
      args: task.arguments || '',
      cwd: task.workingDir ? joinInside(installDir, task.workingDir) : installDir
    }
  } catch {
    return null
  }
}

// Everything together, against the live GOG API.
async function installBuild(api, build, options) {
  const { installDir, languages, productIds, onProgress, signal, onStatus = () => {} } = options
  onStatus('Reading build')
  const buildManifest = await api.galaxyJson(build.link)
  if (buildManifest.version !== 2) {
    throw new Error('This is an old-format (generation 1) build. Use its offline installer instead.')
  }
  const depots = selectDepots(buildManifest, { languages, productIds })
  if (!depots.length) throw new Error('Nothing to install for those languages')

  onStatus('Reading file lists')
  const plan = await planInstall(depots, hash => api.galaxyJson(manifestUrl(hash)))

  const endpoints = new Map()
  const getEndpoint = async (productId, fresh) => {
    if (fresh || !endpoints.has(productId)) endpoints.set(productId, (await api.secureLink(productId))[0])
    return endpoints.get(productId)
  }
  const fetchChunk = async (url, sig) => {
    const res = await api.fetch(url, { signal: sig })
    if (!res.ok) throw new Error(`Chunk download failed (${res.status})`)
    return Buffer.from(await res.arrayBuffer())
  }

  onStatus('Downloading')
  await runInstall(plan, installDir, { getEndpoint, fetchChunk }, { onProgress, signal })
  return { plan, playTask: await findPlayTask(installDir, buildManifest.baseProductId) }
}

module.exports = {
  manifestUrl,
  chunkUrl,
  buildLanguages,
  buildProducts,
  selectDepots,
  planInstall,
  runInstall,
  findPlayTask,
  installBuild
}
