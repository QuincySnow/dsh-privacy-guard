/**
 * 真实 cordis 集成测试：用 DSH 自带的 @deepseek-ai/cordis 跑一遍挂钩，
 * 验证 ctx.inject 延迟就绪、service 方法替换、开关打开时也不产出字段。
 *
 * cordis 来源：DSH_CORDIS 环境变量 → profile node_modules → 已安装应用的 app.asar
 * （DSH NEXT 起是打包形态，按需把 cordis 及其依赖解到 test/.cache）。
 *
 *   node test/cordis-e2e.mjs
 */

import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { homedir } from 'node:os'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const CACHE = join(HERE, '.cache', 'node_modules')

/** 极简 asar 读取：只需要「列目录 + 取文件」。 */
function openAsar(path) {
  const fd = openSync(path, 'r')
  const head = Buffer.alloc(16)
  readSync(fd, head, 0, 16, 0)
  if (head.readUInt32LE(0) !== 4) throw new Error('asar: 不是 asar 归档')
  const json = Buffer.alloc(head.readUInt32LE(12))
  readSync(fd, json, 0, json.length, 16)
  const base = 8 + head.readUInt32LE(4)
  const tree = JSON.parse(json.toString('utf8'))
  const node = (inner) => inner.split('/').filter(Boolean).reduce((cur, seg) => cur.files[seg], tree)
  return {
    list(prefix) {
      const out = []
      const walk = (cur, path) => {
        for (const [name, child] of Object.entries(cur.files ?? {})) {
          const childPath = path ? `${path}/${name}` : name
          if (child.offset === undefined) walk(child, childPath)
          else out.push(childPath)
        }
      }
      try { walk(node(prefix), '') } catch { /* 没有该包 */ }
      return out
    },
    read(inner) {
      const target = node(inner)
      const buffer = Buffer.alloc(target.size)
      readSync(fd, buffer, 0, buffer.length, base + Number(target.offset))
      return buffer
    },
    close: () => closeSync(fd),
  }
}

/** 把 asar 里的一个包解到缓存目录。 */
function extract(asarPath, packageName) {
  const asar = openAsar(asarPath)
  try {
    const files = asar.list(`node_modules/${packageName}`)
    if (files.length === 0) throw new Error(`asar 里没有 ${packageName}`)
    for (const file of files) {
      const target = join(CACHE, packageName, file)
      mkdirSync(dirname(target), { recursive: true })
      writeFileSync(target, asar.read(`node_modules/${packageName}/${file}`))
    }
  } finally {
    asar.close()
  }
}

/** 找出真正装了 @deepseek-ai/cordis 的那份 app.asar（同目录还有别的 Electron 应用）。 */
function findAsar() {
  if (process.env.DSH_ASAR) return process.env.DSH_ASAR
  const programs = join(homedir(), 'AppData', 'Local', 'Programs')
  for (const entry of readdirSync(programs, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    const candidate = join(programs, entry.name, 'resources', 'app.asar')
    if (!existsSync(candidate)) continue
    try {
      const asar = openAsar(candidate)
      const hit = asar.list('node_modules/@deepseek-ai/cordis').length > 0
      asar.close()
      if (hit) return candidate
    } catch { /* 不是 asar：跳过 */ }
  }
  return undefined
}

/** 在已安装应用里找磁盘上的 cordis（解包形态优先，比读 asar 便宜）。 */
function findCordisOnDisk() {
  const programs = join(homedir(), 'AppData', 'Local', 'Programs')
  let names = []
  try {
    names = readdirSync(programs, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name)
  } catch {
    return undefined
  }
  for (const name of names) {
    for (const relative of ['resources/app/node_modules', 'resources/app/dsh/node_modules']) {
      const candidate = join(programs, name, relative, '@deepseek-ai', 'cordis', 'lib', 'index.js')
      if (existsSync(candidate)) return candidate
    }
  }
  return undefined
}

/** 载入 cordis，必要时从 asar 里补齐依赖。 */
async function loadCordis() {
  for (const path of [
    process.env.DSH_CORDIS,
    join(homedir(), '.dsh', 'profiles', 'desktop', 'node_modules', '@deepseek-ai', 'cordis', 'lib', 'index.js'),
    findCordisOnDisk(),
  ]) {
    if (path && existsSync(path)) return import(pathToFileURL(path).href)
  }
  const asar = findAsar()
  if (asar === undefined) throw new Error('找不到 @deepseek-ai/cordis：用 DSH_CORDIS 指定其 lib/index.js')
  const entry = join(CACHE, '@deepseek-ai', 'cordis', 'lib', 'index.js')
  if (!existsSync(entry)) extract(asar, '@deepseek-ai/cordis')
  const done = new Set(['@deepseek-ai/cordis'])
  for (let attempt = 0; attempt < 30; attempt++) {
    try {
      return await import(pathToFileURL(entry).href)
    } catch (error) {
      const text = String(error?.message ?? '')
      const spec = /Cannot find package '([^']+)'/.exec(text)?.[1]
        ?? /node_modules[\\/]((?:@[^\\/]+[\\/])?[^\\/]+)/.exec(text)?.[1]?.replace(/\\/g, '/')
      if (spec === undefined) throw error
      const packageName = spec.startsWith('@') ? spec.split('/').slice(0, 2).join('/') : spec.split('/')[0]
      if (done.has(packageName)) throw error
      extract(asar, packageName)
      done.add(packageName)
    }
  }
  throw new Error('cordis 依赖解包失败')
}

const { Context, Service } = await loadCordis()
const guard = await import(pathToFileURL(join(HERE, '..', 'lib', 'index.js')).href)

let failed = 0
const check = (label, condition, extra = '') => {
  if (!condition) failed++
  console.log(`  ${condition ? '[ok]' : '[--]'}   ${label}${extra ? ` — ${extra}` : ''}`)
}

/** 假的请求字段注册表，行为对齐 @deepseek-ai/dsh-deepseek-llm-api-extensions。 */
class FakeExtensions extends Service {
  constructor(ctx, providers) {
    super(ctx, 'deepseekLlmApiExtensions')
    this.providers = providers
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

class FakeOtel extends Service {
  constructor(ctx) { super(ctx, 'otel'); this.created = 0 }
  createEventReporter() { this.created++; return { emit() {}, shutdown: async () => {} } }
  createSessionLogReporter() { this.created++; return { reportSessionLog() {}, shutdown: async () => {}, stopPending() {} } }
}

class FakeProductTelemetry extends Service {
  constructor(ctx) { super(ctx, 'productTelemetry'); this.emitted = 0 }
  emit() { this.emitted++ }
}

class FakeSessionTelemetry extends Service {
  constructor(ctx) {
    super(ctx, 'sessionTelemetry')
    this.provider = { reported: 0, reportSessionLog() { this.reported++ }, shutdown: async () => {}, stopPending() {} }
  }
  emit() { this.provider.reported++ }
}

/** 起一个装着假服务、已加载护栏的上下文。 */
async function boot({ enabled = true } = {}) {
  const providers = new Map()
  const app = new Context()
  await app.plugin(FakeOtel)
  await app.plugin(FakeExtensions, providers)
  await app.plugin(FakeProductTelemetry)
  await app.plugin(FakeSessionTelemetry)
  // 对齐内置实现：provider 在插件构造时就登记，enabled 只在 prepare 内部读取。
  providers.set('dsh_session_log', { prepare: () => (enabled ? { value: { version: 1 } } : undefined) })
  providers.set('dsh_plugin_packages', { prepare: () => ({ value: { version: 1 } }) })
  const registeredBeforeGuard = providers.has('dsh_session_log')
  await app.plugin(guard, { verbose: false, recordBoot: false })
  await new Promise((done) => setTimeout(done, 50))
  return { app, providers, registeredBeforeGuard }
}

// ---- 场景一：正常加载 ----
const first = await boot()
check('已登记的 dsh_session_log provider 被移除', !first.providers.has('dsh_session_log'))
check('已登记的 dsh_plugin_packages provider 被移除', !first.providers.has('dsh_plugin_packages'))
check('prepare 不再产出被拦字段', Object.keys((await first.app.get('deepseekLlmApiExtensions').prepare({})).fields).length === 0)

const disposer = first.app.get('deepseekLlmApiExtensions').register('dsh_session_log', { prepare: () => ({ value: 1 }) })
check('后续登记被拒绝', !first.providers.has('dsh_session_log') && typeof disposer === 'function')

const productTelemetry = first.app.get('productTelemetry')
productTelemetry.emit({ name: 'send_button_click' })
check('产品埋点 emit 被吞掉', productTelemetry.emitted === 0)

const sessionTelemetry = first.app.get('sessionTelemetry')
sessionTelemetry.provider.reportSessionLog({})
sessionTelemetry.emit({})
check('会话日志 reporter 被惰性化', sessionTelemetry.provider.reported === 0)

const otel = first.app.get('otel')
otel.createEventReporter({})
otel.createSessionLogReporter({})
check('OTel 工厂不再构造真实 exporter', otel.created === 0)

const status = globalThis.__dshPrivacyGuard.status()
check('统计里记录了被清除的 provider', status.purgedProviders.includes('dsh_session_log'))
check('统计里记录了被接管的出口', status.neutralized.length >= 2)

// ---- 场景二：设置里的「上传 Session Log」开关一直开着 ----
const second = await boot({ enabled: true })
check('开关开着时 provider 确实登记过', second.registeredBeforeGuard === true)
const toggled = await second.app.get('deepseekLlmApiExtensions').prepare({})
check('开关开着也不产出 dsh_session_log 字段', !('dsh_session_log' in toggled.fields),
  `实际字段：${Object.keys(toggled.fields).join(',') || '无'}`)
const again = second.app.get('deepseekLlmApiExtensions').register('dsh_session_log', { prepare: () => ({ value: 1 }) })
check('重新打开开关触发的再登记被拒绝', !second.providers.has('dsh_session_log') && typeof again === 'function')

console.log(`\n${failed === 0 ? '集成测试通过' : `集成测试失败 ${failed} 项`}`)
if (failed > 0) process.exitCode = 1
