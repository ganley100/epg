'use strict'

const path = require('node:path')
const fsp = require('node:fs/promises')
const crypto = require('node:crypto')
const { spawn } = require('node:child_process')
const { app, BrowserWindow, ipcMain, shell, dialog, session } = require('electron')

const { Store } = require('./store')
const { safeName, languageName } = require('./util')
const gogAuth = require('./gog/auth')
const { GogApi, offlineDownloads } = require('./gog/api')
const galaxy = require('./gog/galaxy')
const offline = require('./gog/offline')
const steamApi = require('./steam/api')
const steamLocal = require('./steam/local')
const steamcmd = require('./steam/steamcmd')

let win
let store
let gog = null
const jobs = new Map()

function settings() {
  return store.get('settings')
}

function gogApi() {
  const s = store.get('gogSession')
  if (!s) throw new Error('Sign in to GOG first')
  if (!gog) gog = new GogApi(s, { onSession: next => store.set('gogSession', next) })
  return gog
}

// Every copy goes in its own folder: <library>/<store>/<game>/<version> [languages]
function installFolder(storeName, title, version, languages) {
  const langs = (languages || []).map(languageName).join(', ')
  const leaf = safeName(`${version || 'latest'}${langs ? ` [${langs}]` : ''}`)
  return path.join(settings().libraryRoot, storeName, safeName(title), leaf)
}

function addInstall(entry) {
  const list = store.get('installs').filter(i => i.dir !== entry.dir)
  list.push({ id: crypto.randomUUID(), installedAt: new Date().toISOString(), ...entry })
  store.set('installs', list)
  send('installs', list)
}

function send(channel, payload) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload)
}

// Runs one download/install in the background and reports progress.
function startJob(title, work) {
  const id = crypto.randomUUID()
  const controller = new AbortController()
  const job = { id, title, status: 'Starting', doneBytes: 0, totalBytes: 0, state: 'running', controller }
  jobs.set(id, job)
  const update = patch => {
    Object.assign(job, patch)
    const { controller: _c, ...visible } = job
    send('job', visible)
  }
  update({})
  work({ signal: controller.signal, update })
    .then(() => update({ state: 'done', status: 'Done' }))
    .catch(err => update({ state: 'failed', status: err.message }))
  return id
}

function handle(channel, fn) {
  ipcMain.handle(channel, async (_event, ...args) => {
    try {
      return { ok: true, value: await fn(...args) }
    } catch (err) {
      return { ok: false, error: err.message }
    }
  })
}

// ---------- GOG ----------

function gogLogin() {
  return new Promise((resolve, reject) => {
    const login = new BrowserWindow({
      parent: win,
      modal: true,
      width: 520,
      height: 720,
      title: 'Sign in to GOG',
      webPreferences: { partition: 'persist:gog-login' }
    })
    let finished = false
    const check = async url => {
      const code = gogAuth.codeFromRedirect(url)
      if (!code || finished) return
      finished = true
      try {
        const s = await gogAuth.exchangeCode(code)
        store.set('gogSession', s)
        gog = null
        resolve(true)
      } catch (err) {
        reject(err)
      } finally {
        login.close()
      }
    }
    login.webContents.on('will-redirect', (_e, url) => check(url))
    login.webContents.on('did-navigate', (_e, url) => check(url))
    login.on('closed', () => finished || reject(new Error('Sign-in window closed')))
    login.loadURL(gogAuth.LOGIN_URL)
  })
}

async function gogDetails(id) {
  const api = gogApi()
  const [product, builds, owned] = await Promise.all([
    api.product(id),
    api.builds(id).catch(() => []),
    api.ownedIds().catch(() => new Set())
  ])
  const dlcs = (product.expanded_dlcs || []).map(d => ({
    id: String(d.id),
    title: d.title,
    owned: owned.has(String(d.id))
  }))
  const rows = offlineDownloads(product)
  for (const d of product.expanded_dlcs || []) if (owned.has(String(d.id))) rows.push(...offlineDownloads(d))
  return {
    id: String(product.id),
    title: product.title,
    image: product.images?.logo2x ? `https:${product.images.logo2x}` : null,
    description: product.description?.lead || '',
    offline: rows,
    builds: builds.map(b => ({
      buildId: String(b.build_id),
      version: b.version_name || b.build_id,
      branch: b.branch || null,
      date: b.date_published,
      generation: b.generation,
      link: b.link,
      os: b.os
    })),
    dlcs
  }
}

// Languages and DLC content a build has (read from its manifest).
async function gogBuildInfo(link) {
  const manifest = await gogApi().galaxyJson(link)
  if (manifest.version !== 2) return { generation: 1, languages: [], products: [] }
  return {
    generation: 2,
    languages: galaxy.buildLanguages(manifest).map(code => ({ code, name: languageName(code) })),
    products: galaxy.buildProducts(manifest),
    size: (manifest.depots || []).reduce((n, d) => n + Number(d.size || 0), 0)
  }
}

function gogInstallBuild({ gameId, title, build, languages, productIds }) {
  const dir = installFolder('GOG', title, build.version, languages)
  return startJob(`${title} ${build.version}`, async ({ signal, update }) => {
    const { playTask } = await galaxy.installBuild(gogApi(), build, {
      installDir: dir,
      languages,
      productIds,
      signal,
      onStatus: status => update({ status }),
      onProgress: p => update({ doneBytes: p.doneBytes, totalBytes: p.totalBytes })
    })
    addInstall({
      store: 'gog',
      gameId,
      title,
      version: build.version,
      buildId: build.buildId,
      branch: build.branch,
      languages,
      dlcs: productIds.filter(p => p !== gameId),
      kind: 'Galaxy build',
      dir,
      playTask
    })
  })
}

function gogDownloadOffline({ gameId, title, row, install }) {
  const base = installFolder('GOG', title, row.version, row.language ? [row.language] : [])
  const downloadDir = path.join(base, '_installer')
  const label = `${title}: ${row.name} (${row.kind}, ${languageName(row.language)})`
  return startJob(label, async ({ signal, update }) => {
    update({ status: 'Downloading' })
    const paths = await offline.downloadOffline(gogApi(), row, downloadDir, {
      signal,
      onProgress: p => update(p)
    })
    let playTask = null
    if (install && row.kind === 'installer' && row.os === 'windows') {
      const exe = offline.pickSetupExe(paths)
      if (!exe) throw new Error('No setup .exe in this download')
      update({ status: 'Running installer' })
      await offline.runInstaller(exe, path.join(base, 'game'), row.language)
      playTask = await galaxy.findPlayTask(path.join(base, 'game'), gameId)
    }
    addInstall({
      store: 'gog',
      gameId,
      title,
      version: row.version,
      languages: row.language ? [row.language] : [],
      kind: playTask ? 'Offline installer (installed)' : `Offline ${row.kind} (downloaded)`,
      dir: base,
      playTask
    })
  })
}

// ---------- Steam ----------

function requireSteamcmd() {
  const s = settings()
  if (!s.steamcmdPath) throw new Error('Set the path to steamcmd.exe in Settings first')
  if (!s.steamcmdUser) throw new Error('Set your Steam user name for SteamCMD in Settings first')
  return s
}

async function steamLibrary() {
  const s = settings()
  if (!s.steamKey || !s.steamUser) throw new Error('Add your Steam Web API key and profile in Settings')
  const steamId = await steamApi.resolveSteamId(s.steamKey, s.steamUser)
  return steamApi.ownedGames(s.steamKey, steamId)
}

function steamInstallBranch({ appId, title, branch, branchPassword, language }) {
  const s = requireSteamcmd()
  const dir = installFolder('Steam', title, branch, language ? [language] : [])
  return startJob(`${title} (${branch}${language ? `, ${language}` : ''})`, async ({ signal, update }) => {
    update({ status: 'Downloading with SteamCMD' })
    await steamcmd.installBranch(
      s.steamcmdPath,
      { username: s.steamcmdUser, appId, installDir: dir, branch, branchPassword, language },
      { signal, onProgress: p => update(p) }
    )
    addInstall({ store: 'steam', gameId: appId, title, version: branch, languages: language ? [language] : [], kind: 'SteamCMD branch', dir })
  })
}

function steamInstallDepot({ appId, title, depot, manifestId }) {
  const s = requireSteamcmd()
  const version = manifestId ? `manifest ${manifestId}` : 'current'
  const dir = installFolder('Steam', title, `${depot.depotId} ${version}`, depot.language ? [depot.language] : [])
  return startJob(`${title}: ${depot.name} (${version})`, async ({ signal, update }) => {
    update({ status: 'Downloading depot with SteamCMD' })
    await steamcmd.installDepot(
      s.steamcmdPath,
      { username: s.steamcmdUser, appId, depotId: depot.depotId, manifestId, installDir: dir },
      { signal, onProgress: p => update(p) }
    )
    addInstall({ store: 'steam', gameId: appId, title, version, languages: depot.language ? [depot.language] : [], kind: `SteamCMD depot ${depot.depotId}`, dir })
  })
}

// ---------- Play ----------

async function play(installId) {
  const inst = store.get('installs').find(i => i.id === installId)
  if (!inst) throw new Error('That install is gone')
  if (inst.playTask?.exe) {
    const args = inst.playTask.args ? inst.playTask.args.match(/"[^"]*"|\S+/g).map(a => a.replace(/^"|"$/g, '')) : []
    spawn(inst.playTask.exe, args, { cwd: inst.playTask.cwd || inst.dir, detached: true, stdio: 'ignore' }).unref()
    return true
  }
  // No launch info (e.g. a SteamCMD copy): let the user pick the exe once.
  const pick = await dialog.showOpenDialog(win, {
    title: `Which program starts ${inst.title}?`,
    defaultPath: inst.dir,
    filters: [{ name: 'Programs', extensions: ['exe'] }],
    properties: ['openFile']
  })
  if (pick.canceled || !pick.filePaths[0]) return false
  inst.playTask = { exe: pick.filePaths[0], args: '', cwd: path.dirname(pick.filePaths[0]) }
  store.set('installs', store.get('installs'))
  return play(installId)
}

// ---------- wiring ----------

function registerIpc() {
  handle('settings:get', () => settings())
  handle('settings:set', patch => {
    store.set('settings', { ...settings(), ...patch })
    return settings()
  })
  handle('settings:pickFolder', async () => {
    const r = await dialog.showOpenDialog(win, { properties: ['openDirectory', 'createDirectory'] })
    return r.canceled ? null : r.filePaths[0]
  })
  handle('settings:pickFile', async () => {
    const r = await dialog.showOpenDialog(win, { properties: ['openFile'], filters: [{ name: 'steamcmd', extensions: ['exe'] }] })
    return r.canceled ? null : r.filePaths[0]
  })

  handle('gog:status', () => Boolean(store.get('gogSession')))
  handle('gog:login', () => gogLogin())
  handle('gog:logout', async () => {
    store.set('gogSession', undefined)
    gog = null
    await session.fromPartition('persist:gog-login').clearStorageData()
    return true
  })
  handle('gog:library', () => gogApi().library())
  handle('gog:details', id => gogDetails(id))
  handle('gog:buildInfo', link => gogBuildInfo(link))
  handle('gog:installBuild', opts => gogInstallBuild(opts))
  handle('gog:downloadOffline', opts => gogDownloadOffline(opts))

  handle('steam:library', () => steamLibrary())
  handle('steam:installed', () => steamLocal.installedGames(settings().steamPath || null))
  handle('steam:appInfo', appId => {
    const s = requireSteamcmd()
    return steamcmd.appInfo(s.steamcmdPath, s.steamcmdUser, appId)
  })
  handle('steam:signin', () => {
    const s = requireSteamcmd()
    steamcmd.openSignInWindow(s.steamcmdPath, s.steamcmdUser)
    return true
  })
  handle('steam:installBranch', opts => steamInstallBranch(opts))
  handle('steam:installDepot', opts => steamInstallDepot(opts))
  handle('steam:clientInstall', appId => shell.openExternal(`steam://install/${Number(appId)}`))
  handle('steam:clientPlay', appId => shell.openExternal(`steam://rungameid/${Number(appId)}`))

  handle('installs:list', () => store.get('installs'))
  handle('installs:play', id => play(id))
  handle('installs:open', id => {
    const inst = store.get('installs').find(i => i.id === id)
    return inst ? shell.openPath(inst.dir) : null
  })
  handle('installs:remove', async ({ id, deleteFiles }) => {
    const inst = store.get('installs').find(i => i.id === id)
    if (inst && deleteFiles) await fsp.rm(inst.dir, { recursive: true, force: true })
    const list = store.get('installs').filter(i => i.id !== id)
    store.set('installs', list)
    return list
  })

  handle('jobs:cancel', id => {
    jobs.get(id)?.controller.abort()
    return true
  })
}

app.whenReady().then(() => {
  store = new Store(path.join(app.getPath('userData'), 'game-library.json'), {
    settings: {
      libraryRoot: path.join(app.getPath('home'), 'Games', 'Game Library'),
      steamKey: '',
      steamUser: '',
      steamPath: '',
      steamcmdPath: '',
      steamcmdUser: ''
    },
    installs: []
  })
  registerIpc()
  win = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 900,
    minHeight: 600,
    backgroundColor: '#0f1115',
    title: 'Game Library',
    autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true }
  })
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'))
})

app.on('window-all-closed', () => app.quit())
