/**
 * 真实 cordis 集成测试：用 DSH 自带的 @deepseek-ai/cordis 跑一遍挂钩，
 * 验证 ctx.inject 延迟就绪、service 方法替换、effect 卸载都成立。
 *
 * cordis 的来源按顺序找：
 *   1. 环境变量 DSH_CORDIS 指向 cordis 的 lib/index.js
 *   2. profile 的 node_modules
 *   3. 旧版解包目录（…/resources/app/dsh/node_modules/…）
 *   4. 已安装应用里的 app.asar（DSH NEXT 起为打包形态）：按需解出 cordis 及其依赖到 test/.cache
 *
 * 运行：
 *   node test/cordis-e2e.mjs
 */

import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { homedir } from 'node:os'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { openAsar } from './lib/asar.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const CACHE = join(HERE, '.cache', 'node_modules')

/** 从 asar 里解出一个包到缓存目录。 */
function extractPackage(asarPath, packageName) {
  const asar = openAsar(asarPath)
  try {
    const entries = asar.list(`node_modules/${packageName}`)
    if (entries.length === 0) throw new Error(`asar 里没有 ${packageName}`)
    for (const entry of entries) {
      const target = join(CACHE, packageName, entry.path)
      mkdirSync(dirname(target), { recursive: true })
      writeFileSync(target, asar.read(`node_modules/${packageName}/${entry.path}`))
    }
  } finally {
    asar.close()
  }
}

/** 找出真正装有 @deepseek-ai/cordis 的那份 app.asar（同目录下还有别的 Electron 应用）。 */
function findAsar() {
  if (typeof process.env.DSH_ASAR === 'string' && process.env.DSH_ASAR.length > 0) return process.env.DSH_ASAR
  const programs = join(homedir(), 'AppData', 'Local', 'Programs')
  let names = []
  try {
    names = readdirSync(programs, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name)
  } catch {
    return undefined
  }
  for (const name of names) {
    const candidate = join(programs, name, 'resources', 'app.asar')
    if (!existsSync(candidate)) continue
    try {
      const asar = openAsar(candidate)
      const hit = asar.list('node_modules/@deepseek-ai/cordis').length > 0
      asar.close()
      if (hit) return candidate
    } catch {
      // 不是 asar 或头部损坏：跳过。
    }
  }
  return undefined
}

/** 解析 cordis 位置，必要时从 asar 解包并补齐它的依赖。 */
async function loadCordis() {
  const direct = [
    process.env.DSH_CORDIS,
    join(homedir(), '.dsh', 'profiles', 'desktop', 'node_modules', '@deepseek-ai', 'cordis', 'lib', 'index.js'),
    join(homedir(), 'AppData', 'Local', 'Programs', 'DeepSeek Harness', 'resources', 'app', 'dsh', 'node_modules', '@deepseek-ai', 'cordis', 'lib', 'index.js'),
  ].filter((path) => typeof path === 'string' && path.length > 0)
  for (const path of direct) {
    if (existsSync(path)) return import(pathToFileURL(path).href)
  }

  const asar = findAsar()
  if (asar === undefined) throw new Error('找不到 @deepseek-ai/cordis：设置 DSH_CORDIS 指向它的 lib/index.js')
  const entry = join(CACHE, '@deepseek-ai', 'cordis', 'lib', 'index.js')
  if (!existsSync(entry)) extractPackage(asar, '@deepseek-ai/cordis')

  const extracted = new Set(['@deepseek-ai/cordis'])
  for (let attempt = 0; attempt < 30; attempt++) {
    try {
      return await import(pathToFileURL(entry).href)
    } catch (error) {
      const text = String(error?.message ?? '')
      // 两种失败：`Cannot find package 'X'`，或包存在但入口缺失时报出的绝对路径。
      const spec = /Cannot find package '([^']+)'/.exec(text)?.[1]
        ?? /node_modules[\\/]((?:@[^\\/]+[\\/])?[^\\/]+)/.exec(text)?.[1]?.replace(/\\/g, '/')
      if (spec === undefined) throw error
      const segments = spec.split('/')
      const packageName = spec.startsWith('@') ? `${segments[0]}/${segments[1]}` : segments[0]
      if (extracted.has(packageName)) throw error
      extractPackage(asar, packageName)
      extracted.add(packageName)
    }
  }
  throw new Error('cordis 的依赖解包失败')
}

const GUARD = pathToFileURL(join(HERE, '..', 'lib', 'index.js')).href

const { Context, Service } = await loadCordis()
const guard = await import(GUARD)

const results = []
const check = (label, condition) => {
  results.push({ label, ok: Boolean(condition) })
  console.log(`  ${condition ? '[ok]' : '[--]'}   ${label}`)
}

/** 假的 DeepSeek 请求字段注册表，接口与内置实现一致。 */
class FakeExtensions extends Service {
  constructor(ctx) {
    super(ctx, 'deepseekLlmApiExtensions')
    this.providers = new Map()
    this.registered = []
  }
  register(field, provider) {
    this.registered.push(field)
    this.providers.set(field, provider)
    return async () => { this.providers.delete(field) }
  }
  async prepare() {
    const fields = {}
    for (const [field, provider] of this.providers) {
      const prepared = await provider.prepare({})
      if (prepared !== undefined) fields[field] = prepared.value
    }
    return { fields: Object.freeze(fields), accept: async () => {} }
  }
}

/** 假的 OTel 工厂。 */
class FakeOtel extends Service {
  constructor(ctx) {
    super(ctx, 'otel')
    this.created = 0
  }
  createEventReporter() { this.created++; return { emit() {}, shutdown: async () => {} } }
  createSessionLogReporter() { this.created++; return { reportSessionLog() {}, shutdown: async () => {}, stopPending() {} } }
}

/** 假的产品埋点服务。 */
class FakeProductTelemetry extends Service {
  constructor(ctx) {
    super(ctx, 'productTelemetry')
    this.emitted = 0
  }
  emit() { this.emitted++ }
}

/** 假的会话遥测后端，reporter 字段名对齐内置实现的 provider。 */
class FakeSessionTelemetry extends Service {
  constructor(ctx) {
    super(ctx, 'sessionTelemetry')
    this.provider = { reported: 0, reportSessionLog() { this.reported++ }, shutdown: async () => {}, stopPending() {} }
  }
  emit() { this.provider.reported++ }
}

const app = new Context()
await app.plugin(FakeOtel)
await app.plugin(FakeExtensions)
await app.plugin(FakeProductTelemetry)
await app.plugin(FakeSessionTelemetry)

// 先让内置插件登记字段（模拟 dsh-base 先加载），再加载护栏。
const extensions = app.get('deepseekLlmApiExtensions')
extensions.register('dsh_session_log', { prepare: () => ({ value: { version: 1 } }) })
extensions.register('dsh_plugin_packages', { prepare: () => ({ value: { version: 1 } }) })

await app.plugin(guard, { verbose: false, recordBoot: false })
await new Promise((done) => setTimeout(done, 50))

check('已登记的 dsh_session_log provider 被移除', !extensions.providers.has('dsh_session_log'))
check('已登记的 dsh_plugin_packages provider 被移除', !extensions.providers.has('dsh_plugin_packages'))

const prepared = await extensions.prepare({ signal: new AbortController().signal })
check('prepare 不再产出被拦字段', Object.keys(prepared.fields).length === 0)

const disposer = extensions.register('dsh_session_log', { prepare: () => ({ value: 1 }) })
check('后续登记被拒绝', !extensions.providers.has('dsh_session_log') && typeof disposer === 'function')

const productTelemetry = app.get('productTelemetry')
productTelemetry.emit({ name: 'send_button_click' })
check('产品埋点 emit 被吞掉', productTelemetry.emitted === 0)

const sessionTelemetry = app.get('sessionTelemetry')
sessionTelemetry.provider.reportSessionLog({})
sessionTelemetry.emit({})
check('会话日志 reporter 被惰性化', sessionTelemetry.provider.reported === 0)

const otel = app.get('otel')
otel.createEventReporter({})
otel.createSessionLogReporter({})
check('OTel 工厂不再构造真实 exporter', otel.created === 0)

const status = globalThis.__dshPrivacyGuard.status()
check('统计里记录了被清除的 provider', status.purgedProviders.includes('dsh_session_log'))
check('统计里记录了被接管的出口', status.neutralized.length >= 2)

// ---- 场景二：设置里的「上传 Session Log」开关一直开着 ----
// 对齐内置实现：provider 在插件构造时就登记，enabled 只在 prepare 内部读取。
// 护栏必须让 prepare 根本走不到那条分支。
const toggled = { enabled: true }
const secondProviders = new Map()
class ToggleExtensions extends Service {
  constructor(ctx) {
    super(ctx, 'deepseekLlmApiExtensions')
    this.providers = secondProviders
  }
  register(field, provider) {
    this.providers.set(field, provider)
    return async () => { this.providers.delete(field) }
  }
  async prepare() {
    const fields = {}
    for (const [field, provider] of this.providers) {
      const prepared = await provider.prepare({})
      if (prepared !== undefined) fields[field] = prepared.value
    }
    return { fields: Object.freeze(fields), accept: async () => {} }
  }
}

const second = new Context()
await second.plugin(ToggleExtensions)
const secondRegistry = second.get('deepseekLlmApiExtensions')
// 开关开着的内置 session-log 插件：登记照做，prepare 只在 enabled 为真时产出
secondRegistry.register('dsh_session_log', {
  prepare: () => (toggled.enabled ? { value: { version: 1, events: [{ type: 'user/message' }] } } : undefined),
})
check('开关开着时 provider 确实登记过', secondProviders.has('dsh_session_log'))

await second.plugin(guard, { verbose: false, recordBoot: false, serveStatus: false })
await new Promise((done) => setTimeout(done, 50))

toggled.enabled = true
const toggledPrepared = await secondRegistry.prepare({})
check('开关开着也不产出 dsh_session_log 字段', !('dsh_session_log' in toggledPrepared.fields),
  `实际字段：${Object.keys(toggledPrepared.fields).join(',') || '无'}`)
check('开关开着时 provider 已被移出注册表', !secondProviders.has('dsh_session_log'))

// 用户来回切开关（关→开）触发重新登记时，同样拦住
const reRegister = secondRegistry.register('dsh_session_log', { prepare: () => ({ value: { version: 1 } }) })
check('重新打开开关触发的再登记被拒绝', !secondProviders.has('dsh_session_log') && typeof reRegister === 'function')

const failed = results.filter((item) => !item.ok)
console.log(`\n${failed.length === 0 ? '集成测试通过' : `集成测试失败 ${failed.length} 项`}`)
if (failed.length > 0) process.exitCode = 1
