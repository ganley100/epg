'use strict'

const { contextBridge, ipcRenderer } = require('electron')

const call = async (channel, ...args) => {
  const r = await ipcRenderer.invoke(channel, ...args)
  if (!r.ok) throw new Error(r.error)
  return r.value
}

const channels = [
  'settings:get', 'settings:set', 'settings:pickFolder', 'settings:pickFile',
  'gog:status', 'gog:login', 'gog:logout', 'gog:library', 'gog:details', 'gog:buildInfo',
  'gog:installBuild', 'gog:downloadOffline',
  'steam:library', 'steam:installed', 'steam:appInfo', 'steam:signin', 'steam:installBranch',
  'steam:installDepot', 'steam:clientInstall', 'steam:clientPlay',
  'installs:list', 'installs:play', 'installs:open', 'installs:remove',
  'jobs:cancel'
]

const api = {}
for (const ch of channels) api[ch] = (...args) => call(ch, ...args)
api.on = (event, fn) => ipcRenderer.on(event, (_e, payload) => fn(payload))

contextBridge.exposeInMainWorld('api', api)
