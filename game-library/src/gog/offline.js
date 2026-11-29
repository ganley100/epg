'use strict'

// GOG offline installers: download every file of one installer (or patch,
// language pack, extra), resuming where it left off, then optionally run the
// installer silently into its own folder.

const fs = require('node:fs')
const fsp = require('node:fs/promises')
const path = require('node:path')
const { spawn } = require('node:child_process')
const { Readable, Transform } = require('node:stream')
const { pipeline } = require('node:stream/promises')
const { innoLanguage } = require('../util')

function fileNameFromUrl(url, fallback) {
  try {
    const name = decodeURIComponent(new URL(url).pathname.split('/').pop() || '')
    return name || fallback
  } catch {
    return fallback
  }
}

// Downloads url to dir, resuming a .part file. Returns the final path.
async function downloadFile(url, dir, { fallbackName, fetchImpl = fetch, signal, onBytes = () => {} } = {}) {
  await fsp.mkdir(dir, { recursive: true })
  const name = fileNameFromUrl(url, fallbackName || 'download.bin')
  const target = path.join(dir, name)
  const part = `${target}.part`

  const have = (await fsp.stat(part).catch(() => null))?.size || 0
  const res = await fetchImpl(url, { signal, headers: have ? { Range: `bytes=${have}-` } : {} })
  if (!res.ok) throw new Error(`Download failed (${res.status}) for ${name}`)
  const resumed = have > 0 && res.status === 206
  if (resumed) onBytes(have)

  const counter = new Transform({
    transform(chunk, _enc, cb) {
      onBytes(chunk.length)
      cb(null, chunk)
    }
  })
  await pipeline(Readable.fromWeb(res.body), counter, fs.createWriteStream(part, { flags: resumed ? 'a' : 'w' }))
  await fsp.rename(part, target)
  return target
}

// Downloads all files of an offline download row (see offlineDownloads()).
async function downloadOffline(api, row, dir, { signal, onProgress = () => {} } = {}) {
  let done = 0
  const total = row.totalSize || row.files.reduce((n, f) => n + (f.size || 0), 0)
  const paths = []
  for (const file of row.files) {
    const { url } = await api.resolveDownlink(file.downlink)
    paths.push(
      await downloadFile(url, dir, {
        fallbackName: `${file.id}.bin`,
        fetchImpl: api.fetch,
        signal,
        onBytes: n => {
          done += n
          onProgress({ doneBytes: done, totalBytes: total })
        }
      })
    )
  }
  return paths
}

// Arguments for running a GOG (Inno Setup) installer silently into installDir.
function innoArgs(installDir, language) {
  const args = [`/DIR=${installDir}`, '/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART', '/NOICONS', '/SP-']
  const lang = innoLanguage(language)
  if (lang) args.push(`/LANG=${lang}`)
  return args
}

// Multi-part installers: setup_x.exe plus setup_x-1.bin, -2.bin...; run the .exe.
function pickSetupExe(paths) {
  return paths.find(p => /\.exe$/i.test(p)) || null
}

function runInstaller(exe, installDir, language) {
  return new Promise((resolve, reject) => {
    if (process.platform !== 'win32') return reject(new Error('Installers can only be run on Windows'))
    const child = spawn(exe, innoArgs(installDir, language), { windowsHide: false })
    child.on('error', reject)
    child.on('exit', code => (code === 0 ? resolve() : reject(new Error(`Installer exited with code ${code}`))))
  })
}

module.exports = { fileNameFromUrl, downloadFile, downloadOffline, innoArgs, pickSetupExe, runInstaller }
