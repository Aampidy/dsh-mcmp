/**
 * 展示与打包元信息自检:校验 locale 展示字段、图标、bundle 补丁与 npm 发布文件。
 * 运行:node tests/meta-check.mjs
 */
import { readFileSync, statSync } from 'node:fs'

const root = new URL('../', import.meta.url)
const pkg = JSON.parse(readFileSync(new URL('package.json', root), 'utf8'))
const readJson = (name) => JSON.parse(readFileSync(new URL(name, root), 'utf8'))
const ok = []
const bad = []
const check = (label, fn) => {
  try { fn(); ok.push(label) } catch (err) { bad.push(label + ': ' + err.message) }
}

const en = readJson('locale/en.json')
const zh = readJson('locale/zh.json')

check('locale/en.json 含 meta.title/description', () => {
  if (typeof en.meta?.title !== 'string' || !en.meta.title.trim()) throw new Error('meta.title 缺失')
  if (typeof en.meta?.description !== 'string' || !en.meta.description.trim()) throw new Error('meta.description 缺失')
})
check('locale/zh.json 含 meta.title/description', () => {
  if (typeof zh.meta?.title !== 'string' || !zh.meta.title.trim()) throw new Error('meta.title 缺失')
  if (typeof zh.meta?.description !== 'string' || !zh.meta.description.trim()) throw new Error('meta.description 缺失')
})
check('包名与版本有效', () => {
  if (pkg.name !== 'dsh-mcmp') throw new Error('包名应为 dsh-mcmp')
  if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(pkg.version)) throw new Error('版本号无效')
})
check('声明 DSH 版本要求', () => {
  if (typeof pkg.engines?.dsh !== 'string' || !pkg.engines.dsh.trim()) throw new Error('缺少 engines.dsh')
})
check('bundle 补丁存在', () => {
  if (!pkg.dsh?.bundle?.patch) throw new Error('缺少 dsh.bundle.patch')
  statSync(new URL(pkg.dsh.bundle.patch, root))
})
check('Web 客户端声明完整', () => {
  if (pkg.dsh?.client?.platform !== 'web') throw new Error('dsh.client.platform 应为 web')
  if (pkg.dsh.client.immediately !== true) throw new Error('浮窗需要 immediately: true')
  if (!Array.isArray(pkg.dsh.client.inject) || !pkg.dsh.client.inject.includes('@deepseek-ai/dsh-client-ui-layout')) {
    throw new Error('需要注入 @deepseek-ai/dsh-client-ui-layout(shell.overlay 的声明方)')
  }
  if (!pkg.dsh.client.inject.includes('@deepseek-ai/dsh-client-ui-plugin-manager')) {
    throw new Error('需要注入 @deepseek-ai/dsh-client-ui-plugin-manager(插件页配置槽的声明方)')
  }
})
check('exports 暴露入口、客户端、locale 与 package.json', () => {
  for (const key of ['.', './client', './package.json', './locale/*.json']) {
    if (typeof pkg.exports?.[key] !== 'string') throw new Error('缺少 exports["' + key + '"]')
  }
  for (const key of ['.', './client']) statSync(new URL(pkg.exports[key], root))
})
check('发布文件清单齐全', () => {
  for (const entry of ['lib', 'locale', 'cordis.patch.yml', 'icon.svg']) {
    if (!Array.isArray(pkg.files) || !pkg.files.includes(entry)) throw new Error('files 缺少 ' + entry)
  }
})
check('图标存在且不超过 256 KiB', () => {
  if (!pkg.icon) throw new Error('未声明 icon')
  const icon = new URL(pkg.icon, root)
  const size = statSync(icon).size
  if (size > 256 * 1024) throw new Error('icon 超过 256 KiB')
  if (!readFileSync(icon, 'utf8').trimStart().startsWith('<svg')) throw new Error('icon 不是 SVG')
})

console.log(`title(en)       = ${en.meta.title}`)
console.log(`title(zh)       = ${zh.meta.title}`)
console.log(`version         = ${pkg.version}`)
console.log(`engines.dsh     = ${pkg.engines.dsh}`)
console.log('')
for (const line of ok) console.log('  PASS ' + line)
for (const line of bad) console.log('  FAIL ' + line)
console.log(bad.length === 0 ? '\nMETA OK ✓' : '\nMETA FAIL ✗ (' + bad.length + ')')
process.exit(bad.length === 0 ? 0 : 1)
