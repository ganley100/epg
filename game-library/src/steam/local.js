'use strict'

// Games the Steam client already has installed on this PC.
const fsp = require('node:fs/promises')
const path = require('node:path')
const { execFile } = require('node:child_process')
const { parseVdf } = require('./vdf')

function steamPathFromRegistry() {
  return new Promise(resolve => {
    if (process.platform !== 'win32') return resolve(null)
    execFile('reg', ['query', 'HKCU\\Software\\Valve\\Steam', '/v', 'SteamPath'], (err, out) => {
      const m = !err && /SteamPath\s+REG_SZ\s+(.+)/.exec(out)
      resolve(m ? path.normalize(m[1].trim()) : null)
    })
  })
}

async function libraryFolders(steamPath) {
  const folders = [steamPath]
  try {
    const vdf = parseVdf(await fsp.readFile(path.join(steamPath, 'steamapps', 'libraryfolders.vdf'), 'utf8'))
    for (const entry of Object.values(vdf.libraryfolders || {})) {
      const p = typeof entry === 'string' ? entry : entry.path
      if (p) folders.push(path.normalize(p))
    }
  } catch {
    // no extra libraries
  }
  return [...new Set(folders)]
}

function fromManifest(acf, library) {
  const s = acf.AppState || {}
  return {
    appId: String(s.appid),
    name: s.name,
    buildId: s.buildid || null,
    branch: s.UserConfig?.BetaKey || s.MountedConfig?.BetaKey || 'public',
    language: s.UserConfig?.language || s.MountedConfig?.language || null,
    sizeOnDisk: Number(s.SizeOnDisk || 0),
    dir: path.join(library, 'steamapps', 'common', s.installdir || '')
  }
}

async function installedGames(steamPath) {
  const root = steamPath || (await steamPathFromRegistry())
  if (!root) return []
  const games = []
  for (const lib of await libraryFolders(root)) {
    const apps = path.join(lib, 'steamapps')
    const names = await fsp.readdir(apps).catch(() => [])
    for (const name of names.filter(n => /^appmanifest_\d+\.acf$/.test(n))) {
      try {
        games.push(fromManifest(parseVdf(await fsp.readFile(path.join(apps, name), 'utf8')), lib))
      } catch {
        // skip a damaged manifest
      }
    }
  }
  return games
}

module.exports = { installedGames, libraryFolders, fromManifest, steamPathFromRegistry }
