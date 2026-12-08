const { spawnSync } = require('node:child_process')
const { readdirSync, readFileSync } = require('node:fs')
const path = require('node:path')
const { mini } = require('./helpers.cjs')

const bin = process.env.WCC_BIN
if (!bin) throw new Error('将 WCC_BIN 设置为微信开发者工具内含 wcc.exe 和 wcsc.exe 的目录。')
const { pages } = JSON.parse(readFileSync(path.join(mini, 'app.json'), 'utf8'))

function check(name, exe, args) {
  const result = spawnSync(exe, args, {
    cwd: mini, encoding: 'utf8', windowsHide: true, maxBuffer: 10 * 1024 * 1024,
  })
  if (result.error || result.status !== 0) {
    throw new Error(`${name}: ${result.error?.message || result.stderr}`)
  }
  console.log(`PASS ${name}`)
}

check(`WCC 编译 ${pages.length} 个 WXML`, path.join(bin, 'wcc.exe'), pages.map(page => `${page}.wxml`))
check(`WCSC 编译 ${pages.length + 1} 个 WXSS`, path.join(bin, 'wcsc.exe'), ['app.wxss', ...pages.map(page => `${page}.wxss`)])
const utils = readdirSync(path.join(mini, 'utils')).filter(file => file.endsWith('.js')).map(file => `utils/${file}`)
for (const file of ['app.js', ...utils, ...pages.map(page => `${page}.js`)]) {
  check(`JS 语法 ${file}`, process.execPath, ['--check', file])
}
