'use strict'

/* global api */

const $ = sel => document.querySelector(sel)
const esc = s =>
  String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])

const LANG = {
  en: 'English', 'en-US': 'English', de: 'German', 'de-DE': 'German', fr: 'French', 'fr-FR': 'French',
  es: 'Spanish', 'es-ES': 'Spanish', 'es-MX': 'Spanish (Latin America)', it: 'Italian', 'it-IT': 'Italian',
  pl: 'Polish', 'pl-PL': 'Polish', ru: 'Russian', 'ru-RU': 'Russian', br: 'Portuguese (Brazil)',
  'pt-BR': 'Portuguese (Brazil)', cn: 'Chinese (Simplified)', 'zh-Hans': 'Chinese (Simplified)',
  'zh-Hant': 'Chinese (Traditional)', jp: 'Japanese', 'ja-JP': 'Japanese', ko: 'Korean', 'ko-KR': 'Korean',
  cz: 'Czech', 'cs-CZ': 'Czech', hu: 'Hungarian', 'hu-HU': 'Hungarian', tr: 'Turkish', 'tr-TR': 'Turkish'
}
const langName = c => (c ? LANG[c] || c : 'Any language')

function bytes(n) {
  n = Number(n) || 0
  const u = ['B', 'KB', 'MB', 'GB', 'TB']
  let i = 0
  while (n >= 1024 && i < u.length - 1) {
    n /= 1024
    i++
  }
  return `${n.toFixed(i && n < 10 ? 2 : i ? 1 : 0)} ${u[i]}`
}
const date = d => (d ? new Date(d).toLocaleDateString() : '')

const state = {
  view: 'gog',
  gogSignedIn: false,
  gog: null,
  steam: null,
  installs: [],
  jobs: new Map(),
  settings: {},
  selected: null,
  tab: null,
  detail: null,
  steamInfo: null,
  openChooser: null
}

function toast(msg, error = false) {
  const el = document.createElement('div')
  el.className = `toast${error ? ' error' : ''}`
  el.textContent = msg
  document.body.append(el)
  setTimeout(() => el.remove(), 4500)
}

async function attempt(fn) {
  try {
    return await fn()
  } catch (err) {
    toast(err.message, true)
    return undefined
  }
}

// ---------- sidebar ----------

function renderAccount() {
  $('#account').innerHTML = `
    <div class="row"><span><span class="dot ${state.gogSignedIn ? 'on' : ''}"></span>GOG</span>
      <button class="small" id="gog-auth">${state.gogSignedIn ? 'Sign out' : 'Sign in'}</button></div>
    <div class="row"><span><span class="dot ${state.settings.steamKey ? 'on' : ''}"></span>Steam</span>
      <button class="small" id="steam-auth">Settings</button></div>`
  $('#gog-auth').onclick = () => (state.gogSignedIn ? gogLogout() : gogLogin())
  $('#steam-auth').onclick = () => show('settings')
}

function renderCounts() {
  $('#count-gog').textContent = state.gog ? state.gog.length : ''
  $('#count-steam').textContent = state.steam ? state.steam.length : ''
  $('#count-installed').textContent = state.installs.length || ''
  const running = [...state.jobs.values()].filter(j => j.state === 'running').length
  $('#count-downloads').textContent = running || ''
}

function show(view) {
  state.view = view
  document.querySelectorAll('nav button').forEach(b => b.classList.toggle('active', b.dataset.view === view))
  $('#view-title').textContent = { gog: 'GOG', steam: 'Steam', installed: 'Installed', downloads: 'Downloads', settings: 'Settings' }[view]
  $('#search').style.visibility = ['gog', 'steam', 'installed'].includes(view) ? 'visible' : 'hidden'
  render()
  if (view === 'gog' && state.gogSignedIn && !state.gog) loadGog()
  if (view === 'steam' && !state.steam && state.settings.steamKey) loadSteam()
}

// ---------- main views ----------

function installsFor(store, id) {
  return state.installs.filter(i => i.store === store && String(i.gameId) === String(id))
}

function grid(games) {
  const q = $('#search').value.trim().toLowerCase()
  const list = games.filter(g => !q || g.title.toLowerCase().includes(q))
  if (!list.length) return '<div class="empty">No games match.</div>'
  return `<div class="grid">${list
    .map(g => {
      const n = installsFor(g.store, g.id).length
      const sel = state.selected && state.selected.store === g.store && state.selected.id === g.id
      return `<div class="card${sel ? ' selected' : ''}" data-store="${g.store}" data-id="${esc(g.id)}">
        <div class="cover">${g.image ? `<img src="${esc(g.image)}" alt="">` : ''}<span>${esc(g.title)}</span></div>
        <div class="meta"><span class="name" title="${esc(g.title)}">${esc(g.title)}</span>
        ${n ? `<span class="tag ok">${n} installed</span>` : `<span class="tag ${g.store}">${g.store === 'gog' ? 'GOG' : 'Steam'}</span>`}</div>
      </div>`
    })
    .join('')}</div>`
}

function render() {
  const v = $('#view')
  renderCounts()
  if (state.view === 'gog') {
    if (!state.gogSignedIn) {
      v.innerHTML = '<div class="empty">Sign in to GOG to see your games.<br><button class="primary" id="go">Sign in to GOG</button></div>'
      $('#go').onclick = gogLogin
    } else v.innerHTML = state.gog ? grid(state.gog) : '<div class="empty">Loading your GOG library...</div>'
  } else if (state.view === 'steam') {
    if (!state.settings.steamKey) {
      v.innerHTML = '<div class="empty">Add your Steam Web API key and profile to see your Steam games.<br><button class="primary" id="go">Open Settings</button></div>'
      $('#go').onclick = () => show('settings')
    } else v.innerHTML = state.steam ? grid(state.steam) : '<div class="empty">Loading your Steam library...</div>'
  } else if (state.view === 'installed') {
    v.innerHTML = state.installs.length
      ? `<div class="list">${installRows(state.installs, true)}</div>`
      : '<div class="empty">Nothing installed yet. Pick a game and choose a version.</div>'
  } else if (state.view === 'downloads') {
    const jobs = [...state.jobs.values()].reverse()
    v.innerHTML = jobs.length ? `<div class="list">${jobs.map(jobRow).join('')}</div>` : '<div class="empty">No downloads.</div>'
  } else if (state.view === 'settings') renderSettings(v)

  v.querySelectorAll('.card').forEach(c => (c.onclick = () => openGame(c.dataset.store, c.dataset.id)))
  v.querySelectorAll('.cover img').forEach(img => img.addEventListener('error', () => img.remove()))
  v.querySelectorAll('[data-pct]').forEach(bar => (bar.style.width = `${bar.dataset.pct}%`))
  wireInstallButtons(v)
  v.querySelectorAll('[data-cancel]').forEach(b => (b.onclick = () => api['jobs:cancel'](b.dataset.cancel)))
}

function jobRow(j) {
  const pct = j.totalBytes ? Math.min(100, (j.doneBytes / j.totalBytes) * 100) : j.percent || (j.state === 'done' ? 100 : 0)
  return `<div class="item ${j.state}">
    <div class="title">${esc(j.title)}</div>
    <div class="actions">${j.state === 'running' ? `<button class="small" data-cancel="${j.id}">Cancel</button>` : `<span class="tag ${j.state === 'done' ? 'ok' : ''}">${j.state}</span>`}</div>
    <div class="info"><span>${esc(j.status)}</span>${j.totalBytes ? `<span>${bytes(j.doneBytes)} / ${bytes(j.totalBytes)}</span>` : ''}<span>${pct.toFixed(0)}%</span></div>
    <div class="progress"><div data-pct="${pct}"></div></div>
  </div>`
}

function installRows(list, showTitle) {
  return list
    .map(
      i => `<div class="item">
      <div class="title">${showTitle ? `${esc(i.title)} · ` : ''}${esc(i.version)}</div>
      <div class="actions">
        <button class="play small" data-play="${i.id}">Play</button>
        <button class="small" data-open="${i.id}">Folder</button>
        <button class="small" data-remove="${i.id}">Remove</button>
      </div>
      <div class="info"><span class="tag ${i.store}">${i.store === 'gog' ? 'GOG' : 'Steam'}</span>
        <span>${esc(i.kind)}</span>
        <span>${esc((i.languages || []).map(langName).join(', ') || 'Default language')}</span>
        ${i.dlcs && i.dlcs.length ? `<span>+${i.dlcs.length} DLC</span>` : ''}</div>
    </div>`
    )
    .join('')
}

function wireInstallButtons(root) {
  root.querySelectorAll('[data-play]').forEach(b => (b.onclick = () => attempt(() => api['installs:play'](b.dataset.play))))
  root.querySelectorAll('[data-open]').forEach(b => (b.onclick = () => api['installs:open'](b.dataset.open)))
  root.querySelectorAll('[data-remove]').forEach(
    b =>
      (b.onclick = async () => {
        const deleteFiles = confirm('Also delete this copy\'s files from disk?')
        state.installs = await api['installs:remove']({ id: b.dataset.remove, deleteFiles })
        render()
        renderDetail()
      })
  )
}

// ---------- game detail ----------

async function openGame(store, id) {
  const game = (store === 'gog' ? state.gog : state.steam).find(g => g.id === id)
  state.selected = game
  state.detail = null
  state.steamInfo = null
  state.openChooser = null
  state.tab = store === 'gog' ? 'builds' : 'branches'
  render()
  renderDetail()
  if (store === 'gog') {
    state.detail = await attempt(() => api['gog:details'](id))
  }
  renderDetail()
}

function renderDetail() {
  const d = $('#detail')
  const g = state.selected
  if (!g) return d.classList.add('hidden')
  d.classList.remove('hidden')
  const installed = installsFor(g.store, g.id)
  const tabs =
    g.store === 'gog'
      ? [['builds', 'Versions'], ['offline', 'Offline installers'], ['dlc', 'DLC']]
      : [['branches', 'Branches'], ['depots', 'Language depots'], ['client', 'Steam client']]
  d.innerHTML = `
    <button class="small close" id="close">Close</button>
    <h2>${esc(g.title)}</h2>
    <div class="sub">${g.store === 'gog' ? 'GOG' : 'Steam'} · ${esc((g.platforms || []).join(', '))}</div>
    ${installed.length ? `<div class="section-label">Installed copies</div><div class="list">${installRows(installed, false)}</div>` : ''}
    <div class="tabs">${tabs.map(([k, label]) => `<button data-tab="${k}" class="${state.tab === k ? 'active' : ''}">${label}</button>`).join('')}</div>
    <div id="tab"></div>`
  $('#close').onclick = () => {
    state.selected = null
    renderDetail()
    render()
  }
  d.querySelectorAll('[data-tab]').forEach(b => (b.onclick = () => ((state.tab = b.dataset.tab), renderDetail())))
  wireInstallButtons(d)
  const t = $('#tab')
  if (g.store === 'gog') renderGogTab(t, g)
  else renderSteamTab(t, g)
}

function renderGogTab(t, g) {
  const d = state.detail
  if (!d) return (t.innerHTML = '<div class="empty">Loading versions...</div>')

  if (state.tab === 'builds') {
    const builds = d.builds.filter(b => b.os === 'windows' || !b.os)
    if (!builds.length) return (t.innerHTML = '<div class="empty">GOG lists no Galaxy builds for this game. Use Offline installers.</div>')
    t.innerHTML = `<div class="list">${builds
      .map(b => {
        const open = state.openChooser && state.openChooser.buildId === b.buildId
        return `<div class="item${open ? ' open' : ''}">
          <div class="title">${esc(b.version)}</div>
          <div class="actions">${open ? '' : `<button class="small primary" data-build="${b.buildId}">Choose...</button>`}</div>
          <div class="info"><span>Build ${esc(b.buildId)}</span><span>${date(b.date)}</span>
            ${b.branch ? `<span class="tag">${esc(b.branch)} branch</span>` : '<span class="tag">public</span>'}
            ${b.generation === 1 ? '<span class="tag">old format</span>' : ''}</div>
          ${open ? chooserHtml(g, b) : ''}
        </div>`
      })
      .join('')}</div>`
    t.querySelectorAll('[data-build]').forEach(btn => (btn.onclick = () => openChooser(builds.find(b => b.buildId === btn.dataset.build))))
    wireChooser(t, g)
  } else if (state.tab === 'offline') {
    const rows = d.offline.filter(r => r.files.length)
    t.innerHTML = rows.length
      ? `<div class="list">${rows
          .map(
            (r, i) => `<div class="item">
          <div class="title">${esc(r.name)}${r.productTitle !== d.title ? ` <span class="tag">DLC</span>` : ''}</div>
          <div class="actions">
            <button class="small" data-dl="${i}">Download</button>
            ${r.kind === 'installer' && r.os === 'windows' ? `<button class="small primary" data-inst="${i}">Install</button>` : ''}
          </div>
          <div class="info"><span class="tag">${esc(r.kind)}</span><span>${esc(r.os || 'any OS')}</span>
            <span>${esc(r.languageFull || langName(r.language))}</span>${r.version ? `<span>v${esc(r.version)}</span>` : ''}
            <span>${bytes(r.totalSize)}</span>${r.files.length > 1 ? `<span>${r.files.length} files</span>` : ''}</div>
        </div>`
          )
          .join('')}</div>`
      : '<div class="empty">No offline installers.</div>'
    const go = (i, install) =>
      attempt(async () => {
        await api['gog:downloadOffline']({ gameId: d.id, title: d.title, row: rows[i], install })
        toast(`Added to Downloads: ${rows[i].name}`)
      })
    t.querySelectorAll('[data-dl]').forEach(b => (b.onclick = () => go(Number(b.dataset.dl), false)))
    t.querySelectorAll('[data-inst]').forEach(b => (b.onclick = () => go(Number(b.dataset.inst), true)))
  } else {
    t.innerHTML = d.dlcs.length
      ? `<div class="list">${d.dlcs
          .map(x => `<div class="item"><div class="title">${esc(x.title)}</div><div class="actions"><span class="tag ${x.owned ? 'ok' : ''}">${x.owned ? 'Owned' : 'Not owned'}</span></div><div class="info"><span>Pick owned DLC when installing a version</span></div></div>`)
          .join('')}</div>`
      : '<div class="empty">This game has no DLC.</div>'
  }
}

async function openChooser(build) {
  state.openChooser = { buildId: build.buildId, build, info: null, languages: [], products: [] }
  renderDetail()
  const info = await attempt(() => api['gog:buildInfo'](build.link))
  if (!info || !state.openChooser || state.openChooser.buildId !== build.buildId) return
  const owned = new Set(state.detail.dlcs.filter(x => x.owned).map(x => x.id))
  state.openChooser.info = info
  state.openChooser.languages = info.languages.some(l => /^en/.test(l.code)) ? [info.languages.find(l => /^en/.test(l.code)).code] : info.languages.slice(0, 1).map(l => l.code)
  state.openChooser.products = info.products.filter(p => p.isBase || owned.has(p.productId)).map(p => p.productId)
  renderDetail()
}

function previewFolder(title, version, langs) {
  const root = state.settings.libraryRoot || '...'
  const l = langs.map(langName).join(', ')
  return `${root}\\GOG\\${title}\\${version}${l ? ` [${l}]` : ''}`
}

function chooserHtml(g, b) {
  const c = state.openChooser
  if (!c.info) return '<div class="chooser">Reading this version\'s languages and DLC...</div>'
  if (c.info.generation === 1) return '<div class="chooser">This version uses GOG\'s old format. Install it from the Offline installers tab.</div>'
  const owned = new Set(state.detail.dlcs.filter(x => x.owned).map(x => x.id))
  return `<div class="chooser">
    <div><div class="section-label first">Languages</div><div class="checks">${c.info.languages
      .map(l => `<label><input type="checkbox" data-lang="${esc(l.code)}" ${c.languages.includes(l.code) ? 'checked' : ''}>${esc(l.name)}</label>`)
      .join('')}</div></div>
    <div><div class="section-label">Content</div><div class="checks">${c.info.products
      .map(p => {
        const can = p.isBase || owned.has(p.productId)
        return `<label class="${can ? '' : 'dim'}"><input type="checkbox" data-prod="${p.productId}" ${c.products.includes(p.productId) ? 'checked' : ''} ${p.isBase || !can ? 'disabled' : ''}>${esc(p.name)}${p.isBase ? ' (game)' : can ? '' : ' (not owned)'}</label>`
      })
      .join('')}</div></div>
    <div class="path">Installs to ${esc(previewFolder(state.detail.title, b.version, c.languages))}</div>
    <div class="buttons"><button class="primary" id="do-install" ${c.languages.length ? '' : 'disabled'}>Install this version</button><button id="cancel-chooser">Cancel</button></div>
  </div>`
}

function wireChooser(t) {
  const c = state.openChooser
  if (!c) return
  t.querySelectorAll('[data-lang]').forEach(
    i =>
      (i.onchange = () => {
        c.languages = i.checked ? [...c.languages, i.dataset.lang] : c.languages.filter(x => x !== i.dataset.lang)
        renderDetail()
      })
  )
  t.querySelectorAll('[data-prod]').forEach(
    i =>
      (i.onchange = () => {
        c.products = i.checked ? [...c.products, i.dataset.prod] : c.products.filter(x => x !== i.dataset.prod)
      })
  )
  const cancel = t.querySelector('#cancel-chooser')
  if (cancel) cancel.onclick = () => ((state.openChooser = null), renderDetail())
  const go = t.querySelector('#do-install')
  if (go)
    go.onclick = () =>
      attempt(async () => {
        await api['gog:installBuild']({
          gameId: state.detail.id,
          title: state.detail.title,
          build: c.build,
          languages: c.languages,
          productIds: c.products
        })
        toast(`Installing ${state.detail.title} ${c.build.version}`)
        state.openChooser = null
        renderDetail()
      })
}

function renderSteamTab(t, g) {
  if (state.tab === 'client') {
    t.innerHTML = `<div class="list"><div class="item"><div class="title">Use the Steam client</div>
      <div class="actions"><button class="small" id="sc-install">Install</button><button class="small play" id="sc-play">Play</button></div>
      <div class="info"><span>Installs or starts the Steam client's own copy</span></div></div></div>`
    $('#sc-install').onclick = () => api['steam:clientInstall'](g.id)
    $('#sc-play').onclick = () => api['steam:clientPlay'](g.id)
    return
  }
  if (!state.steamInfo) {
    t.innerHTML = `<div class="empty">Branches and language depots come from SteamCMD.<br>
      <button class="primary" id="load-info">Load from SteamCMD</button> <button id="sc-signin">Sign in to SteamCMD</button></div>`
    $('#load-info').onclick = async () => {
      t.innerHTML = '<div class="empty">Asking SteamCMD...</div>'
      state.steamInfo = (await attempt(() => api['steam:appInfo'](g.id))) || null
      renderDetail()
    }
    $('#sc-signin').onclick = () => attempt(() => api['steam:signin']())
    return
  }
  const info = state.steamInfo
  if (state.tab === 'branches') {
    t.innerHTML = `<div class="list">${info.branches
      .map(
        b => `<div class="item"><div class="title">${esc(b.name)}</div>
        <div class="actions"><button class="small primary" data-branch="${esc(b.name)}">Install</button></div>
        <div class="info"><span>Build ${esc(b.buildId)}</span><span>${date(b.updated)}</span>${b.description ? `<span>${esc(b.description)}</span>` : ''}${b.passwordRequired ? '<span class="tag">password</span>' : ''}</div></div>`
      )
      .join('')}</div>`
    t.querySelectorAll('[data-branch]').forEach(
      btn =>
        (btn.onclick = () => {
          const b = info.branches.find(x => x.name === btn.dataset.branch)
          const branchPassword = b.passwordRequired ? prompt(`Password for the ${b.name} branch`) : null
          const language = prompt('Game language (e.g. english, german, french). Leave empty for the default.') || null
          attempt(async () => {
            await api['steam:installBranch']({ appId: g.id, title: g.title, branch: b.name, branchPassword, language })
            toast(`Installing ${g.title} (${b.name})`)
          })
        })
    )
  } else {
    const depots = info.depots.filter(d => !d.os || d.os === 'any' || d.os.includes('windows'))
    t.innerHTML = `<div class="list">${depots
      .map(
        d => `<div class="item"><div class="title">${esc(d.name)}</div>
        <div class="actions"><button class="small" data-depot="${d.depotId}" data-old="1">Old version...</button><button class="small primary" data-depot="${d.depotId}">Download</button></div>
        <div class="info"><span>Depot ${d.depotId}</span><span>${esc(d.language ? langName(d.language) : 'All languages')}</span>${d.size ? `<span>${bytes(d.size)}</span>` : ''}${d.dlcAppId ? '<span class="tag">DLC</span>' : ''}</div></div>`
      )
      .join('')}</div>`
    t.querySelectorAll('[data-depot]').forEach(
      btn =>
        (btn.onclick = () => {
          const depot = depots.find(x => x.depotId === btn.dataset.depot)
          const manifestId = btn.dataset.old ? prompt('Manifest ID of the version you want (listed on SteamDB under this depot)') : null
          if (btn.dataset.old && !manifestId) return
          attempt(async () => {
            await api['steam:installDepot']({ appId: g.id, title: g.title, depot, manifestId })
            toast(`Downloading ${depot.name}`)
          })
        })
    )
  }
}

// ---------- settings ----------

function renderSettings(v) {
  const s = state.settings
  const field = (key, label, hint, type = 'text', pick) => `
    <label for="f-${key}">${label}</label>
    <div class="pick"><input id="f-${key}" data-key="${key}" type="${type}" value="${esc(s[key])}">${pick ? `<button data-pick="${pick}" data-for="${key}">Browse</button>` : ''}</div>
    ${hint ? `<div class="hint">${hint}</div>` : ''}`
  v.innerHTML = `<div class="form">
    <h3>Library</h3>
    ${field('libraryRoot', 'Install folder', 'Every version goes in its own folder: Store\\Game\\Version [Languages]', 'text', 'folder')}
    <h3>Steam library</h3>
    ${field('steamKey', 'Steam Web API key', 'Free from steamcommunity.com/dev/apikey', 'password')}
    ${field('steamUser', 'Steam profile', 'Your SteamID64, profile name or profile link. "Game details" must be Public.')}
    ${field('steamPath', 'Steam folder', 'Optional. Found automatically if empty.', 'text', 'folder')}
    <h3>SteamCMD (separate branches, languages, old versions)</h3>
    ${field('steamcmdPath', 'steamcmd.exe', 'Download from Valve: developer.valvesoftware.com/wiki/SteamCMD', 'text', 'file')}
    ${field('steamcmdUser', 'Steam user name', 'Sign in once with "Sign in to SteamCMD" on a Steam game; your password is only typed into SteamCMD.')}
    <div></div><div><button class="primary" id="save">Save</button></div>
  </div>`
  v.querySelectorAll('[data-pick]').forEach(
    b =>
      (b.onclick = async () => {
        const p = await api[b.dataset.pick === 'folder' ? 'settings:pickFolder' : 'settings:pickFile']()
        if (p) v.querySelector(`[data-key="${b.dataset.for}"]`).value = p
      })
  )
  $('#save').onclick = async () => {
    const patch = {}
    v.querySelectorAll('[data-key]').forEach(i => (patch[i.dataset.key] = i.value.trim()))
    const steamChanged = patch.steamKey !== s.steamKey || patch.steamUser !== s.steamUser
    state.settings = await api['settings:set'](patch)
    if (steamChanged) state.steam = null
    renderAccount()
    toast('Saved')
  }
}

// ---------- loading ----------

async function loadGog() {
  state.gog = (await attempt(() => api['gog:library']())) || []
  render()
}

async function loadSteam() {
  state.steam = (await attempt(() => api['steam:library']())) || []
  render()
}

async function gogLogin() {
  if (await attempt(() => api['gog:login']())) {
    state.gogSignedIn = true
    renderAccount()
    show('gog')
  }
}

async function gogLogout() {
  await api['gog:logout']()
  state.gogSignedIn = false
  state.gog = null
  state.selected = null
  renderAccount()
  renderDetail()
  render()
}

async function init() {
  document.querySelectorAll('nav button').forEach(b => (b.onclick = () => show(b.dataset.view)))
  $('#search').oninput = render
  api.on('job', job => {
    const was = state.jobs.get(job.id)
    state.jobs.set(job.id, job)
    if (job.state !== 'running' && was && was.state === 'running') {
      toast(job.state === 'done' ? `Finished: ${job.title}` : `Failed: ${job.title}: ${job.status}`, job.state !== 'done')
    }
    if (state.view === 'downloads' || !was || job.state !== 'running') render()
  })
  api.on('installs', list => {
    state.installs = list
    render()
    renderDetail()
  })
  ;[state.settings, state.gogSignedIn, state.installs] = await Promise.all([
    api['settings:get'](),
    api['gog:status'](),
    api['installs:list']()
  ])
  renderAccount()
  show('gog')
}

init()
