'use strict'

const test = require('node:test')
const assert = require('node:assert')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const zlib = require('node:zlib')
const crypto = require('node:crypto')

const { safeName, joinInside, innoLanguage } = require('../src/util')
const auth = require('../src/gog/auth')
const { offlineDownloads, parseMaybeZlibJson } = require('../src/gog/api')
const galaxy = require('../src/gog/galaxy')
const { innoArgs, pickSetupExe } = require('../src/gog/offline')
const { parseVdf, extractAppInfo } = require('../src/steam/vdf')
const steamcmd = require('../src/steam/steamcmd')

const md5 = b => crypto.createHash('md5').update(b).digest('hex')

test('safe folder names and no escaping the install folder', () => {
  assert.strictEqual(safeName('Game: Deluxe? <Edition>'), 'Game Deluxe Edition')
  assert.strictEqual(safeName('CON'), '_CON')
  assert.throws(() => joinInside('/games/x', '..\\..\\evil.exe'))
  assert.ok(joinInside('/games/x', 'bin\\game.exe').endsWith(path.join('x', 'bin', 'game.exe')))
})

test('GOG login redirect gives the code', () => {
  assert.strictEqual(auth.codeFromRedirect('https://embed.gog.com/on_login_success?origin=client&code=abc'), 'abc')
  assert.strictEqual(auth.codeFromRedirect('https://evil.example/on_login_success?code=abc'), null)
})

test('each offline installer, patch and language pack is its own row', () => {
  const rows = offlineDownloads({
    id: 1,
    title: 'G',
    downloads: {
      installers: [
        { id: 'en1', name: 'G', os: 'windows', language: 'en', version: '1.2', total_size: 10, files: [{ id: 'a', size: 10, downlink: 'x' }] },
        { id: 'de1', name: 'G', os: 'windows', language: 'de', version: '1.2', total_size: 10, files: [] }
      ],
      patches: [{ id: 'p', name: 'Patch 1.1 to 1.2', os: 'windows', language: 'en', files: [] }],
      language_packs: [{ id: 'lp', name: 'Polish', language: 'pl', files: [] }]
    }
  })
  assert.deepStrictEqual(rows.map(r => `${r.kind}:${r.language}`), ['installer:en', 'installer:de', 'patch:en', 'language pack:pl'])
})

test('zlib or plain JSON', () => {
  assert.deepStrictEqual(parseMaybeZlibJson(zlib.deflateSync('{"a":1}')), { a: 1 })
  assert.deepStrictEqual(parseMaybeZlibJson(Buffer.from('{"a":1}')), { a: 1 })
})

const buildManifest = {
  version: 2,
  baseProductId: '1',
  products: [{ productId: '1', name: 'Game' }, { productId: '2', name: 'DLC' }],
  depots: [
    { productId: '1', languages: ['*'], manifest: 'common' },
    { productId: '1', languages: ['en-US'], manifest: 'english' },
    { productId: '1', languages: ['de-DE'], manifest: 'german' },
    { productId: '2', languages: ['*'], manifest: 'dlc' }
  ]
}

test('languages, products and depot choice for a build', () => {
  assert.deepStrictEqual(galaxy.buildLanguages(buildManifest), ['en-US', 'de-DE'])
  assert.deepStrictEqual(galaxy.buildProducts(buildManifest).map(p => p.isBase), [true, false])
  const pick = galaxy.selectDepots(buildManifest, { languages: ['de-DE'], productIds: ['1'] }).map(d => d.manifest)
  assert.deepStrictEqual(pick, ['common', 'german'])
  const withDlc = galaxy.selectDepots(buildManifest, { languages: ['en-US', 'de-DE'], productIds: ['1', '2'] })
  assert.strictEqual(withDlc.length, 4)
})

test('chunk URL from a secure link template', () => {
  const url = galaxy.chunkUrl(
    { url_format: '{base_url}/token=nva={expires_at}~{token}{path}', parameters: { base_url: 'https://cdn', path: '/content-system/v2/store/1', token: 't', expires_at: 9 } },
    'abcdef0123'
  )
  assert.strictEqual(url, 'https://cdn/token=nva=9~t/content-system/v2/store/1/ab/cd/abcdef0123')
})

test('installs a build from chunks, small-file container included, then resumes', async () => {
  const fileA = Buffer.from('hello '.repeat(1000))
  const partB1 = Buffer.from('part one,')
  const partB2 = Buffer.from('part two')
  const small = Buffer.from('tinyfile')
  const chunks = new Map()
  const chunk = raw => {
    const comp = zlib.deflateSync(raw)
    const c = { md5: md5(raw), size: raw.length, compressedMd5: md5(comp), compressedSize: comp.length }
    chunks.set(c.compressedMd5, comp)
    return c
  }
  const manifests = {
    common: {
      depot: {
        items: [
          { type: 'DepotDirectory', path: 'data' },
          { type: 'DepotFile', path: 'game.exe', chunks: [chunk(fileA)] },
          { type: 'DepotFile', path: 'data\\b.pak', chunks: [chunk(partB1), chunk(partB2)] },
          { type: 'DepotFile', path: 'data\\tiny.txt', chunks: [], sfcRef: { offset: 4, size: small.length } },
          { type: 'DepotFile', path: 'goggame-1.info', chunks: [chunk(Buffer.from(JSON.stringify({ playTasks: [{ isPrimary: true, path: 'game.exe' }] })))] }
        ],
        smallFilesContainer: { chunks: [chunk(Buffer.concat([Buffer.from('xxxx'), small]))] }
      }
    }
  }
  const plan = await galaxy.planInstall([{ productId: '1', manifest: 'common' }], async h => manifests[h])
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gl-'))
  let fetched = 0
  const deps = {
    getEndpoint: async () => ({ url_format: '{path}', parameters: { path: '' } }),
    fetchChunk: async url => {
      fetched++
      return chunks.get(url.split('/').pop())
    }
  }
  let last
  await galaxy.runInstall(plan, dir, deps, { onProgress: p => (last = p) })
  assert.deepStrictEqual(fs.readFileSync(path.join(dir, 'game.exe')), fileA)
  assert.strictEqual(fs.readFileSync(path.join(dir, 'data', 'b.pak'), 'utf8'), 'part one,part two')
  assert.strictEqual(fs.readFileSync(path.join(dir, 'data', 'tiny.txt'), 'utf8'), 'tinyfile')
  assert.ok(!fs.readdirSync(dir).some(f => f.startsWith('.gamelibrary-sfc')))
  assert.strictEqual(last.doneBytes, last.totalBytes)
  const task = await galaxy.findPlayTask(dir, '1')
  assert.strictEqual(task.exe, path.join(dir, 'game.exe'))

  const before = fetched
  await galaxy.runInstall(plan, dir, deps)
  assert.strictEqual(fetched - before, 1, 'only the small-file container is fetched again')
})

test('offline installer arguments', () => {
  assert.deepStrictEqual(innoArgs('D:\\G', 'de').slice(-1), ['/LANG=german'])
  assert.strictEqual(innoLanguage('xx'), null)
  assert.strictEqual(pickSetupExe(['a/setup-1.bin', 'a/setup.exe']), 'a/setup.exe')
})

test('VDF parsing and SteamCMD app info', () => {
  const lib = parseVdf('"libraryfolders" { "0" { "path" "C:\\\\Steam" } "1" { "path" "D:\\\\SteamLib" } }')
  assert.strictEqual(lib.libraryfolders['1'].path, 'D:\\SteamLib')
  const out = `Loading Steam API...OK
AppID : 440, change number : 1
"440"
{
  "common" { "name" "Some Game" }
  "depots"
  {
    "441" { "name" "Content" "config" { "oslist" "windows" } "manifests" { "public" { "gid" "123" "size" "999" } } }
    "442" { "name" "German" "config" { "oslist" "windows" "language" "german" } }
    "branches" { "public" { "buildid" "10" } "beta" { "buildid" "11" "description" "Next" "pwdrequired" "1" } }
  }
}
Unloading Steam API...OK`
  const info = steamcmd.summarizeAppInfo(extractAppInfo(out, 440))
  assert.strictEqual(info.name, 'Some Game')
  assert.deepStrictEqual(info.depots.map(d => [d.depotId, d.language, d.publicManifest]), [['441', null, '123'], ['442', 'german', null]])
  assert.deepStrictEqual(info.branches.map(b => [b.name, b.passwordRequired]), [['public', false], ['beta', true]])
})

test('SteamCMD command lines', () => {
  const a = steamcmd.branchArgs({ username: 'me', appId: 440, installDir: 'D:\\x', branch: 'beta', branchPassword: 'pw', language: 'german' })
  assert.ok(a.join(' ').includes('+app_update 440 -beta beta -betapassword pw validate'))
  assert.deepStrictEqual(steamcmd.depotArgs({ username: 'me', appId: 440, depotId: 442, manifestId: '777' }), ['+login', 'me', '+download_depot', '440', '442', '777', '+quit'])
  assert.deepStrictEqual(steamcmd.parseProgress('Update state (0x61) downloading, progress: 12.50 (125 / 1000)'), { percent: 12.5, doneBytes: 125, totalBytes: 1000 })
})
