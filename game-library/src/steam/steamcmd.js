'use strict'

// SteamCMD (Valve's command-line Steam): lets each branch (public, beta...),
// each language depot, or an exact old version (manifest ID) be downloaded
// into its own folder, separate from the Steam client's copy.
// Sign-in is done once in SteamCMD's own window (password + Steam Guard
// typed there, never into this app); later runs reuse its saved login.

const fs = require('node:fs')
const fsp = require('node:fs/promises')
const path = require('node:path')
const { spawn } = require('node:child_process')
const { extractAppInfo } = require('./vdf')

function run(steamcmd, args, { onLine = () => {}, signal } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(steamcmd, args, { windowsHide: true })
    let out = ''
    let buf = ''
    const take = data => {
      const s = data.toString()
      out += s
      buf += s
      const lines = buf.split(/\r?\n|\r/)
      buf = lines.pop()
      lines.forEach(onLine)
    }
    child.stdout.on('data', take)
    child.stderr.on('data', take)
    if (signal) signal.addEventListener('abort', () => child.kill(), { once: true })
    child.on('error', reject)
    child.on('exit', code => {
      if (signal && signal.aborted) return reject(new Error('Cancelled'))
      if (/FAILED|ERROR!/.test(out) && code !== 0) return reject(new Error(lastError(out)))
      resolve(out)
    })
  })
}

function lastError(out) {
  const lines = out.split(/\r?\n/).filter(l => /error|failed/i.test(l))
  return lines.pop() || 'SteamCMD failed'
}

// "Update state (0x61) downloading, progress: 12.34 (123 / 456)"
// "Downloading depot 123 (45 MB / 900 MB)" style lines.
function parseProgress(line) {
  let m = /progress:\s*([\d.]+)\s*\((\d+)\s*\/\s*(\d+)\)/.exec(line)
  if (m) return { percent: Number(m[1]), doneBytes: Number(m[2]), totalBytes: Number(m[3]) }
  m = /(\d+(?:\.\d+)?)%/.exec(line)
  if (m) return { percent: Number(m[1]) }
  return null
}

// Branches and depots of an app. Each language depot is listed separately.
function summarizeAppInfo(info) {
  const depots = info.depots || {}
  const branches = Object.entries(depots.branches || {}).map(([name, b]) => ({
    name,
    buildId: b.buildid || null,
    description: b.description || '',
    passwordRequired: b.pwdrequired === '1',
    updated: b.timeupdated ? new Date(Number(b.timeupdated) * 1000).toISOString() : null
  }))
  const depotList = Object.entries(depots)
    .filter(([id, d]) => /^\d+$/.test(id) && d && typeof d === 'object')
    .map(([id, d]) => ({
      depotId: id,
      name: d.name || `Depot ${id}`,
      os: d.config?.oslist || 'any',
      language: d.config?.language || null,
      dlcAppId: d.dlcappid || null,
      sharedFrom: d.depotfromapp || null,
      publicManifest: d.manifests?.public?.gid || d.manifests?.public || null,
      size: Number(d.manifests?.public?.size || d.maxsize || 0)
    }))
  return { name: info.common?.name || null, branches, depots: depotList }
}

async function appInfo(steamcmd, username, appId) {
  const out = await run(steamcmd, [
    '+login', username || 'anonymous',
    '+app_info_update', '1',
    '+app_info_print', String(appId),
    '+quit'
  ])
  const info = extractAppInfo(out, appId)
  if (!info) throw new Error('SteamCMD printed no info for this game. Sign in to SteamCMD first.')
  return summarizeAppInfo(info)
}

// A whole branch, as the Steam client would install it, in its own folder.
function branchArgs({ username, appId, installDir, branch, branchPassword, language }) {
  const args = ['+@sSteamCmdForcePlatformType', 'windows', '+force_install_dir', installDir, '+login', username]
  if (language) args.push('+app_set_config', String(appId), 'language', language)
  args.push('+app_update', String(appId))
  if (branch && branch !== 'public') {
    args.push('-beta', branch)
    if (branchPassword) args.push('-betapassword', branchPassword)
  }
  args.push('validate', '+quit')
  return args
}

// One depot (e.g. the German language depot), optionally at an exact old
// manifest ID (manifest IDs for old versions are listed on SteamDB).
function depotArgs({ username, appId, depotId, manifestId }) {
  const args = ['+login', username, '+download_depot', String(appId), String(depotId)]
  if (manifestId) args.push(String(manifestId))
  return args.concat('+quit')
}

async function installBranch(steamcmd, opts, { onProgress, signal } = {}) {
  await fsp.mkdir(opts.installDir, { recursive: true })
  return run(steamcmd, branchArgs(opts), {
    signal,
    onLine: line => {
      const p = parseProgress(line)
      if (p && onProgress) onProgress(p)
    }
  })
}

// download_depot writes to <steamcmd dir>/steamapps/content/app_X/depot_Y;
// the result is moved into installDir.
async function installDepot(steamcmd, opts, { onProgress, signal } = {}) {
  const out = await run(steamcmd, depotArgs(opts), {
    signal,
    onLine: line => {
      const p = parseProgress(line)
      if (p && onProgress) onProgress(p)
    }
  })
  const m = /Depot download complete\s*:\s*"([^"]+)"/.exec(out)
  const src =
    (m && m[1]) ||
    path.join(path.dirname(steamcmd), 'steamapps', 'content', `app_${opts.appId}`, `depot_${opts.depotId}`)
  if (!fs.existsSync(src)) throw new Error(lastError(out))
  await fsp.mkdir(path.dirname(opts.installDir), { recursive: true })
  await fsp.cp(src, opts.installDir, { recursive: true })
  await fsp.rm(src, { recursive: true, force: true })
  return out
}

// Opens SteamCMD in a console window so the password and Steam Guard code
// are typed there.
function openSignInWindow(steamcmd, username) {
  if (process.platform !== 'win32') throw new Error('SteamCMD sign-in window needs Windows')
  spawn('cmd.exe', ['/c', 'start', 'SteamCMD sign-in', 'cmd', '/k', steamcmd, '+login', username], {
    detached: true,
    stdio: 'ignore'
  }).unref()
}

module.exports = {
  parseProgress,
  summarizeAppInfo,
  appInfo,
  branchArgs,
  depotArgs,
  installBranch,
  installDepot,
  openSignInWindow
}
