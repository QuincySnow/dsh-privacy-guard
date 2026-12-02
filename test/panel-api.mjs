/**
 * 面板端到端测试：不起 DSH，用真 HTTP 服务器 + mock 服务，验证
 *   1. 宿主侧 /privacy-guard/api 的状态与自检接口
 *   2. 浏览器侧 client.js 的模块加载格式与 settings.section 注册
 *
 * 运行：node test/panel-api.mjs
 */

import { createServer } from 'node:http'
import { pathToFileURL } from 'node:url'

const results = []
const check = (label, condition, extra = '') => {
  results.push({ label, ok: Boolean(condition) })
  console.log(`  ${condition ? '[ok]' : '[--]'}   ${label}${extra ? ` — ${extra}` : ''}`)
}

const guard = await import(new URL('../lib/index.js', import.meta.url))

// ---- 宿主侧 ----------------------------------------------------------------
const providers = new Map()
const registry = {
  providers,
  register(field, provider) { providers.set(field, provider); return async () => { providers.delete(field) } },
  async prepare() { return { fields: Object.freeze({}), accept: async () => {} } },
}
providers.set('dsh_session_log', { prepare: () => ({ value: { version: 1 } }) })
providers.set('dsh_plugin_packages', { prepare: () => ({ value: { version: 1 } }) })

const otel = { created: 0, createEventReporter() { this.created++; return {} }, createSessionLogReporter() { this.created++; return {} } }
const productTelemetry = { emitted: 0, emit() { this.emitted++ } }
const sessionTelemetry = { provider: { reported: 0, reportSessionLog() { this.reported++ }, shutdown: async () => {}, stopPending() {} }, emit() { this.provider.reported++ } }

const server = createServer()
const services = {
  deepseekLlmApiExtensions: registry,
  otel,
  productTelemetry,
  sessionTelemetry,
  webServer: {
    register(route) {
      server.on('request', (req, res) => {
        const path = new URL(req.url, 'http://127.0.0.1').pathname
        if (path !== route.path) { res.writeHead(404).end(); return }
        route.handler(req, res)
      })
      return () => {}
    },
  },
}

const ctx = {
  logger: { info() {}, warn() {} },
  effect(fn) { try { fn() } catch { /* ignore */ } },
  get: (name) => services[name],
  inject: (deps, callback) => {
    if (deps.every((dep) => services[dep] !== undefined)) callback({ ...services })
  },
}

guard.apply(ctx, { verbose: false, recordBoot: false })
await new Promise((done) => server.listen(0, '127.0.0.1', done))
const origin = `http://127.0.0.1:${server.address().port}`

const statusResponse = await fetch(`${origin}/privacy-guard/api`)
const statusPayload = await statusResponse.json()
check('GET /privacy-guard/api 返回 200', statusResponse.status === 200)
check('状态包含 6 条通道', statusPayload.status?.channels?.length === 6, `实际 ${statusPayload.status?.channels?.length}`)
check('全部通道判定为已关闭', statusPayload.status?.summary?.allBlocked === true,
  statusPayload.status?.channels?.filter((channel) => !channel.blocked).map((channel) => channel.id).join(',') || '无遗漏')
check('会话日志 provider 被清除', statusPayload.status?.channels?.find((c) => c.id === 'session-log')?.blocked === true)
const sessionLogHint = statusPayload.status?.channels?.find((c) => c.id === 'session-log')?.hint
check('会话日志通道带上「开关不用管」说明', typeof sessionLogHint === 'string' && sessionLogHint.includes('不用管'),
  sessionLogHint ? `${sessionLogHint.slice(0, 24)}…` : '缺失')
check('标识头通道已接管', statusPayload.status?.channels?.find((c) => c.id === 'identity-headers')?.blocked === true)
check('埋点出口已惰性化', statusPayload.status?.channels?.find((c) => c.id === 'product-telemetry')?.blocked === true)
check('本次启动还没自检时 verified 为 false', statusPayload.status?.verified === false)

// 假阳性回归：状态必须来自被替换后的真实对象，不能只看「我打过标记」
const renamed = {
  get: (name) => ({
    otel: { [Symbol.for('dsh.privacy-guard.otel')]: true },
    productTelemetry: { emit() {} },
    sessionTelemetry: { provider: { report() {} }, emit() {} },
  }[name]),
}
const renamedStatus = guard.collectStatus(renamed)
check('emit 没被替换时不算已关闭',
  renamedStatus.channels.find((c) => c.id === 'product-telemetry')?.blocked === false)
check('reporter 方法改名时不算已关闭',
  renamedStatus.channels.find((c) => c.id === 'session-telemetry')?.blocked === false)

const selftestResponse = await fetch(`${origin}/privacy-guard/api`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ action: 'selftest' }),
})
const selftestPayload = await selftestResponse.json()
check('POST selftest 返回通过', selftestPayload.result?.passed === true,
  selftestPayload.result?.checks?.filter((c) => !c.passed).map((c) => c.id).join(',') || '全部通过')
check('自检结果附带服务端实见内容', typeof selftestPayload.result?.seen?.fields?.length === 'number')

const verifiedPayload = await (await fetch(`${origin}/privacy-guard/api`)).json()
check('自检通过后 verified 变 true', verifiedPayload.status?.verified === true)

// 真实出站请求日志：自检探针不进 journal，只有真实调用才记；且只认顶层键
const keyed = await fetch('http://127.0.0.1:9/v1/keytest', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ model: 'x', dsh_session_log: { version: 1 } }),
  signal: AbortSignal.timeout(2000),
}).catch(() => undefined)
const afterKeyed = await (await fetch(`${origin}/privacy-guard/api`)).json()
const journal = afterKeyed.status?.journal ?? []
const stripped = journal.filter((entry) => entry.strippedFields > 0)
check('真实请求被记入 journal', journal.length > 0, `${journal.length} 条`)
check('journal 记录真的被删掉的字段数', stripped.length === 1 && stripped[0].path === '/v1/keytest',
  JSON.stringify(stripped[0]))
check('面板轮询不进 journal', journal.every((entry) => entry.path !== '/privacy-guard/api'))
check('自检探针不进 journal（合成流量不冒充真实流量）',
  journal.every((entry) => entry.path !== '/v1/logs' && entry.path !== '/v1/messages'))

// 回归：正文里提到字段名（不是顶层键）不算剥离
await fetch('http://127.0.0.1:9/v1/prose', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ messages: [{ role: 'user', content: '帮我把 dsh_session_log 关掉' }] }),
  signal: AbortSignal.timeout(2000),
}).catch(() => undefined)
const afterProse = await (await fetch(`${origin}/privacy-guard/api`)).json()
const prose = (afterProse.status?.journal ?? []).find((entry) => entry.path === '/v1/prose')
check('只在正文提到字段名不算剥离', prose !== undefined && prose.strippedFields === 0, JSON.stringify(prose))

const scanResponse = await fetch(`${origin}/privacy-guard/api`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ action: 'scan' }),
})
const scanPayload = await scanResponse.json()
check('POST scan 返回扫描结果', typeof scanPayload.result?.scanned === 'number', `扫描 ${scanPayload.result?.scanned} 个会话文件`)

const badResponse = await fetch(`${origin}/privacy-guard/api`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ action: 'nope' }),
})
check('未知动作返回 400', badResponse.status === 400)

server.close()

// ---- 浏览器侧 --------------------------------------------------------------
const registered = []
let localeRegistered = undefined
const reactMock = {
  createElement: (type, props, ...children) => ({ type, props, children }),
  useState: (initial) => [initial, () => {}],
  useEffect: () => {},
  useCallback: (fn) => fn,
  Fragment: Symbol('Fragment'),
}

globalThis.window = {
  __ModuleLoader__: {
    load({ id, factory }) {
      globalThis.__loadedId = id
      globalThis.__loadedExports = factory((name) => {
        if (name === 'react') return reactMock
        throw new Error(`unexpected module ${name}`)
      })
    },
  },
}

await import(pathToFileURL(new URL('../client.js', import.meta.url).pathname.replace(/^\//, '')).href)

check('client.js 使用 __ModuleLoader__ 注册', globalThis.__loadedId === 'dsh-privacy-guard', globalThis.__loadedId)
const clientExports = globalThis.__loadedExports
check('client 导出 apply 与 inject', typeof clientExports.apply === 'function' && Array.isArray(clientExports.inject),
  (clientExports.inject || []).join(','))

const clientCtx = {
  effect(fn) { fn() },
  locale: {
    register(namespace, dictionaries) { localeRegistered = { namespace, dictionaries } },
    bind: () => (key) => key,
  },
  slots: {
    inject(name, callback) { callback() },
    register(options, component) { registered.push({ options, component }) },
  },
}
clientExports.apply(clientCtx)

check('注册了 zh/en 词典', localeRegistered?.namespace === 'privacy-guard' && Boolean(localeRegistered.dictionaries.zh))
const section = registered.find((entry) => entry.options.name === 'settings.section')
check('注册 settings.section', Boolean(section), section?.options.id)
check('分区 id 为 privacy-guard 且 order 为 22', section?.options.id === 'privacy-guard' && section?.options.order === 22)
check('分区 label 走 locale', typeof section?.options.label === 'function' && section.options.label() === 'nav')
check('面板组件是函数', typeof section?.component === 'function')

const bundleSlot = registered.find((entry) => entry.options.name === 'plugins.bundle.config')
const rowSlot = registered.find((entry) => entry.options.name === 'plugins.row.config')
check('插件页挂了 bundle.config', bundleSlot?.options.key === 'dsh-privacy-guard')
check('插件行挂了 row.config', rowSlot?.options.key === 'dsh-privacy-guard#privacy-guard')

const sidebarSlot = registered.find((entry) => entry.options.name === 'sidebar.panellist')
const mainSlot = registered.find((entry) => entry.options.name === 'main')
check('侧栏入口已注册', sidebarSlot?.options.id === 'privacy-guard', `id=${sidebarSlot?.options.id}`)
check('侧栏入口有顺序与本地化标签', sidebarSlot?.options.order === 32 && sidebarSlot?.options.label?.() === 'nav')
check('侧栏入口组件是图标函数', typeof sidebarSlot?.component === 'function')
check('主区域页面已注册', mainSlot?.options.key === 'privacy-guard')
const page = mainSlot?.component({ t: (key) => key })
check('主区域页面渲染整页容器', page?.props?.className === 'pg-page', page?.props?.className)

// 摘要视图：无状态时给 loading，有状态时给总览
const summaryText = section?.component({ t: (key) => key, view: 'summary' })
check('摘要视图返回总览文本', summaryText?.children?.[0] === 'loading', JSON.stringify(summaryText))

const failed = results.filter((item) => !item.ok)
console.log(`\n${failed.length === 0 ? '面板测试通过' : `面板测试失败 ${failed.length} 项`}`)
if (failed.length > 0) process.exitCode = 1
