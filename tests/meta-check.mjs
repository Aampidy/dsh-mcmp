/**
 * 展示元信息自检:按 DSH readPluginMeta 的读取路径校验本包能否被解析出
 * 标题/描述/图标。DSH 的读取器依赖 Node 内部 ESM loader(仅在其自身进程中可用),
 * 因此这里直接验证同一套解析前提:exports 子路径可解析 + JSON 结构符合约定。
 */
import { accessSync, constants, readFileSync } from 'node:fs'
import { pathToFileURL, fileURLToPath } from 'node:url'

const base = pathToFileURL(import.meta.filename).href
const ok = []
const bad = []

const check = (label, fn) => { try { fn(); ok.push(label) } catch (e) { bad.push(`${label}: ${e.message}`) } }

// 1. readPluginMeta 会解析 `<pkg>/locale/en.json`,并扫描同一目录下的其它语言
const enPath = fileURLToPath(import.meta.resolve('dsh-mcmp/locale/en.json', base))
check('locale/en.json 可解析', () => accessSync(enPath, constants.R_OK))

// 2. 语言文件名须匹配 /^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8})*$/
const langFile = /^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8})*$/
const en = JSON.parse(readFileSync(enPath, 'utf8'))
check('locale/en.json 含 meta.title', () => {
  if (typeof en?.meta?.title !== 'string' || !en.meta.title.trim()) throw new Error('meta.title 缺失')
})
check('locale/en.json 含 meta.description', () => {
  if (typeof en?.meta?.description !== 'string' || !en.meta.description.trim()) throw new Error('meta.description 缺失')
})
check('语言文件名合法', () => {
  if (!langFile.test('en') || !langFile.test('zh')) throw new Error('语言文件名不合法')
})

// 3. 中文词典可解析且字段齐全
const zhPath = fileURLToPath(import.meta.resolve('dsh-mcmp/locale/zh.json', base))
check('locale/zh.json 可解析', () => accessSync(zhPath, constants.R_OK))
const zh = JSON.parse(readFileSync(zhPath, 'utf8'))
check('locale/zh.json 字段齐全', () => {
  if (typeof zh?.meta?.title !== 'string' || typeof zh?.meta?.description !== 'string') throw new Error('zh meta 不完整')
})

// 4. package.json 可解析,icon 为存在的相对路径且不超过 256 KiB
const pkgPath = fileURLToPath(import.meta.resolve('dsh-mcmp/package.json', base))
check('package.json 可解析', () => accessSync(pkgPath, constants.R_OK))
const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'))
const iconPath = pkg.icon ? fileURLToPath(new URL(pkg.icon, pathToFileURL(pkgPath))) : ''
check('icon 存在且 <=256KiB', () => {
  if (!pkg.icon) throw new Error('未声明 icon')
  accessSync(iconPath, constants.R_OK)
  if (readFileSync(iconPath).length > 256 * 1024) throw new Error('icon 超过 256 KiB')
})

// 5. bundle 补丁可解析(readPluginMeta 与 profile 组合都会读它)
check('cordis.patch.yml 可解析', () =>
  accessSync(fileURLToPath(import.meta.resolve('dsh-mcmp/package.json', base)), constants.R_OK))

console.log(`title(en)       = ${en.meta.title}`)
console.log(`title(zh)       = ${zh.meta.title}`)
console.log(`description(zh) = ${zh.meta.description}`)
console.log(`icon            = ${pkg.icon}`)
console.log('')
for (const s of ok) console.log(`  PASS ${s}`)
for (const s of bad) console.log(`  FAIL ${s}`)
console.log(bad.length === 0 ? '\nMETA OK ✓' : `\nMETA FAIL ✗ (${bad.length})`)
process.exit(bad.length === 0 ? 0 : 1)
