'use strict'

const path = require('node:path')

// GOG uses two kinds of language names: offline installers say "en", "de"...
// and Galaxy depots say "en-US", "de-DE"... (older depots say "English").
const LANGUAGES = {
  en: 'English',
  'en-US': 'English',
  'en-GB': 'English (UK)',
  de: 'German',
  'de-DE': 'German',
  fr: 'French',
  'fr-FR': 'French',
  es: 'Spanish',
  'es-ES': 'Spanish',
  'es-MX': 'Spanish (Latin America)',
  it: 'Italian',
  'it-IT': 'Italian',
  pl: 'Polish',
  'pl-PL': 'Polish',
  ru: 'Russian',
  'ru-RU': 'Russian',
  br: 'Portuguese (Brazil)',
  'pt-BR': 'Portuguese (Brazil)',
  pt: 'Portuguese',
  'pt-PT': 'Portuguese',
  cn: 'Chinese (Simplified)',
  'zh-Hans': 'Chinese (Simplified)',
  'zh-CN': 'Chinese (Simplified)',
  'zh-Hant': 'Chinese (Traditional)',
  'zh-TW': 'Chinese (Traditional)',
  jp: 'Japanese',
  ja: 'Japanese',
  'ja-JP': 'Japanese',
  ko: 'Korean',
  'ko-KR': 'Korean',
  cz: 'Czech',
  cs: 'Czech',
  'cs-CZ': 'Czech',
  hu: 'Hungarian',
  'hu-HU': 'Hungarian',
  nl: 'Dutch',
  'nl-NL': 'Dutch',
  tr: 'Turkish',
  'tr-TR': 'Turkish',
  sv: 'Swedish',
  'sv-SE': 'Swedish',
  da: 'Danish',
  'da-DK': 'Danish',
  fi: 'Finnish',
  'fi-FI': 'Finnish',
  no: 'Norwegian',
  'nb-NO': 'Norwegian',
  uk: 'Ukrainian',
  'uk-UA': 'Ukrainian',
  ar: 'Arabic',
  'ar-SA': 'Arabic',
  ro: 'Romanian',
  'ro-RO': 'Romanian',
  th: 'Thai',
  'th-TH': 'Thai',
  '*': 'All languages'
}

function languageName(code) {
  if (!code) return 'Unknown'
  return LANGUAGES[code] || code
}

// Inno Setup (GOG's offline installers) wants a /LANG= name like "english".
function innoLanguage(code) {
  const name = languageName(code)
  if (!name || name === code) return null
  return name.split(' ')[0].toLowerCase()
}

// A name that is safe as one Windows folder or file name.
function safeName(name) {
  const cleaned = String(name || '')
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '')
    .replace(/[. ]+$/g, '')
    .trim()
  const reserved = /^(con|prn|aux|nul|com\d|lpt\d)$/i
  if (!cleaned) return '_'
  return reserved.test(cleaned) ? `_${cleaned}` : cleaned
}

// Joins a path from a GOG manifest ("bin\\game.exe") under root, refusing
// anything that would land outside root ("..\\..\\Windows\\...").
function joinInside(root, relative) {
  const parts = String(relative).split(/[\\/]+/).filter(Boolean)
  const target = path.resolve(root, ...parts)
  const base = path.resolve(root)
  if (target !== base && !target.startsWith(base + path.sep)) {
    throw new Error(`Refusing a path outside the install folder: ${relative}`)
  }
  return target
}

function formatBytes(bytes) {
  const n = Number(bytes) || 0
  if (n < 1024) return `${n} B`
  const units = ['KB', 'MB', 'GB', 'TB']
  let value = n / 1024
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit++
  }
  return `${value.toFixed(value < 10 ? 2 : 1)} ${units[unit]}`
}

module.exports = { LANGUAGES, languageName, innoLanguage, safeName, joinInside, formatBytes }
