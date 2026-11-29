'use strict'

// Parser for Valve's text KeyValues format (libraryfolders.vdf,
// appmanifest_*.acf, SteamCMD's app_info_print output).
function parse(text, start = 0) {
  let i = start
  const n = text.length

  const skip = () => {
    while (i < n) {
      const c = text[i]
      if (c === ' ' || c === '\t' || c === '\r' || c === '\n') i++
      else if (c === '/' && text[i + 1] === '/') {
        while (i < n && text[i] !== '\n') i++
      } else break
    }
  }

  const token = () => {
    skip()
    if (i >= n) return null
    const c = text[i]
    if (c === '{' || c === '}') {
      i++
      return { brace: c }
    }
    if (c === '"') {
      i++
      let out = ''
      while (i < n && text[i] !== '"') {
        if (text[i] === '\\' && i + 1 < n) {
          const e = text[i + 1]
          out += e === 'n' ? '\n' : e === 't' ? '\t' : e
          i += 2
        } else out += text[i++]
      }
      i++
      return { str: out }
    }
    let out = ''
    while (i < n && !/[\s{}"]/.test(text[i])) out += text[i++]
    return { str: out }
  }

  const object = () => {
    const obj = {}
    for (;;) {
      const key = token()
      if (!key || key.brace === '}') return obj
      if (key.brace) throw new Error(`Unexpected "{" in VDF at ${i}`)
      const value = token()
      if (!value) return obj
      obj[key.str] = value.brace === '{' ? object() : value.str
    }
  }

  return { value: object(), end: i }
}

function parseVdf(text) {
  return parse(String(text)).value
}

// Pulls the "<appid>" { ... } block out of SteamCMD's app_info_print output,
// which is mixed with log lines.
function extractAppInfo(output, appId) {
  const text = String(output)
  const re = new RegExp(`"${appId}"\\s*\\{`)
  const m = re.exec(text)
  if (!m) return null
  // start just inside the "{": parse() reads up to its matching "}"
  return parse(text, m.index + m[0].length).value
}

module.exports = { parseVdf, extractAppInfo }
