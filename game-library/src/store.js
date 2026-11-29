'use strict'

const fs = require('node:fs')
const path = require('node:path')

// A small JSON file for settings, sign-ins and the list of installs.
class Store {
  constructor(file, defaults = {}) {
    this.file = file
    this.data = { ...defaults }
    try {
      Object.assign(this.data, JSON.parse(fs.readFileSync(file, 'utf8')))
    } catch {
      // first run, or an unreadable file: start from the defaults
    }
  }

  get(key) {
    return this.data[key]
  }

  set(key, value) {
    if (value === undefined) delete this.data[key]
    else this.data[key] = value
    this.save()
  }

  save() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true })
    const tmp = `${this.file}.tmp`
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2))
    fs.renameSync(tmp, this.file)
  }
}

module.exports = { Store }
