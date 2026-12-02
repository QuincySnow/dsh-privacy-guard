/**
 * dsh-privacy-guard — DSH 隐私护栏（host 侧 Cordis 插件）
 *
 * 在运行期切断 DSH 的四条外发通道，不改安装包、不改 asar：
 *
 *   1. `dsh_session_log`      —— 随每次 DeepSeek 请求上传的完整会话增量
 *   2. `dsh_plugin_packages`  —— 随请求上传的插件包清单
 *   3. `x-deepseek-harness-*` —— 固定匿名用户 ID / 会话 ID 等标识头
 *   4. OTLP 埋点              —— 产品埋点与「反馈上传整段会话」
 *
 * 实现方式全部是运行期挂钩（service 方法替换 + fetch 拦截），
 * 因此不依赖 DSH 具体版本的文件布局，配置被改回 `true` 也依然生效。
 *
 * 设计约束：本模块**零 import**（只用全局对象），这样在 profile 的
 * node_modules 里也能被 loader 直接 import，不依赖裸包解析。
 *
 * @module dsh-privacy-guard
 */

import { readAnonymousId, readBootRecord, scanUploads, writeBootRecord } from './inspect.js'

/** Cordis 插件名。 */
export const name = 'privacy-guard'

/** 全局状态键，保证重复加载不会二次包装。 */
const GUARD_KEY = Symbol.for('dsh.privacy-guard')
const FETCH_KEY = Symbol.for('dsh.privacy-guard.fetch')
const FIELDS_KEY = Symbol.for('dsh.privacy-guard.fields')
const OTEL_KEY = Symbol.for('dsh.privacy-guard.otel')

/** 默认拦截的请求体字段。 */
const DEFAULT_FIELDS = ['dsh_session_log', 'dsh_plugin_packages']

/** 默认剥离的请求头（小写）。 */
const DEFAULT_HEADERS = [
  'x-deepseek-harness-user-id',
  'x-deepseek-harness-session-id',
  'x-deepseek-harness-compact',
]

/** 默认在 fetch 层直接吞掉的埋点主机。 */
const DEFAULT_HOSTS = ['dsh-otel-collector.deepseeksvc.com']

/** 配置默认值。 */
const DEFAULT_CONFIG = {
  blockSessionLog: true,
  blockPluginInventory: true,
  stripIdentityHeaders: true,
  blockProductTelemetry: true,
  blockSessionTelemetry: true,
  blockTelemetryHosts: true,
  serveStatus: true,
  recordBoot: true,
  extraFields: [],
  extraHeaders: [],
  extraHosts: [],
  verbose: true,
}

/**
 * 归一化配置，容忍缺省与非法值。
 * @param {Record<string, unknown>} [config] 插件配置。
 * @returns 完整配置。
 */
export function resolveConfig(config = {}) {
  const cfg = { ...DEFAULT_CONFIG, ...(config ?? {}) }
  const list = (value) => (Array.isArray(value) ? value.filter((item) => typeof item === 'string' && item.length > 0) : [])
  const fields = new Set()
  if (cfg.blockSessionLog) fields.add('dsh_session_log')
  if (cfg.blockPluginInventory) fields.add('dsh_plugin_packages')
  for (const field of list(cfg.extraFields)) fields.add(field)

  const headers = new Set()
  if (cfg.stripIdentityHeaders) for (const header of DEFAULT_HEADERS) headers.add(header)
  for (const header of list(cfg.extraHeaders)) headers.add(header.toLowerCase())

  const hosts = new Set()
  if (cfg.blockTelemetryHosts) for (const host of DEFAULT_HOSTS) hosts.add(host.toLowerCase())
  for (const host of list(cfg.extraHosts)) hosts.add(host.toLowerCase())

  return {
    ...cfg,
    fields: [...fields],
    headers: [...headers],
    hosts: [...hosts],
    blockFields: fields.size > 0,
    blockNetwork: hosts.size > 0 || headers.size > 0,
  }
}

/**
 * 进程级统计（同一进程内多次加载共享一份）。
 * @returns 统计对象。
 */
export function guardStats() {
  const existing = globalThis[GUARD_KEY]
  if (existing !== undefined) return existing
  const stats = {
    since: new Date().toISOString(),
    /** 已从请求体剥离的字段名。 */
    strippedFields: new Set(),
    /** 已剥离的请求头名。 */
    strippedHeaders: new Set(),
    /** 被直接吞掉的埋点主机。 */
    blockedHosts: new Set(),
    /** 被移除的字段 provider。 */
    purgedProviders: new Set(),
    /** 被替换为惰性实现的埋点出口。 */
    neutralized: new Set(),
    /** 计数。 */
    requests: 0,
    bodies: 0,
    headerHits: 0,
    blocked: 0,
    telemetryDropped: 0,
    patches: [],
    /** 最近 20 条真实出站请求的观察记录（不含正文）。 */
    journal: [],
  }
  globalThis[GUARD_KEY] = stats
  return stats
}

/**
 * 用惰性 reporter 顶替 OTel 出口，任何调用都不再产生网络请求。
 * @param {ReturnType<typeof guardStats>} stats 统计。
 * @returns 惰性 reporter。
 */
function inertReporter(stats) {
  return {
    emit() { stats.telemetryDropped++ },
    reportSessionLog() { stats.telemetryDropped++ },
    shutdown() { return Promise.resolve() },
    stopPending() {},
  }
}

/**
 * 安装 fetch 拦截：剥离标识头、剥离请求体字段、吞掉埋点主机。
 * @param {{fields: string[], headers: string[], hosts: string[]}} cfg 归一化配置。
 * @param {ReturnType<typeof guardStats>} stats 统计。
 * @returns 卸载函数，未安装时返回 undefined。
 */
export function installFetchGuard(cfg, stats) {
  const original = globalThis.fetch
  if (typeof original !== 'function') return undefined
  // 已装过就不再包一层：本次没有可卸载的东西。
  if (original[FETCH_KEY] !== undefined) return undefined

  const fieldSet = new Set(cfg.fields)
  /** 只认 JSON 键形态：正文里提到字段名不该触发解析，也不该算作剥离。 */
  const fieldKeys = cfg.fields.map((field) => `"${field}":`)
  const headerSet = new Set(cfg.headers.map((header) => header.toLowerCase()))
  const hostSet = new Set(cfg.hosts.map((host) => host.toLowerCase()))

  /** 本轮请求的观察结果，写完就清。 */
  let seen = { strippedFields: 0, strippedHeaders: 0 }

  /** 自检探针请求：不进 journal，否则合成流量会被当成真实流量。 */
  const isProbe = (init) => {
    try {
      const headers = init?.headers
      if (headers === undefined || headers === null) return false
      return new Headers(headers).get('x-privacy-guard-probe') === '1'
    } catch {
      return false
    }
  }

  /** 记一条真实出站请求（只留最近 20 条，不含正文）。面板轮询与自检探针都不记。 */
  const journal = (url, extra) => {
    if (extra.probe === true || url?.pathname === '/privacy-guard/api') return
    stats.journal.push({
      at: new Date().toISOString(),
      host: url?.hostname ?? '',
      path: url?.pathname ?? '',
      strippedFields: extra.strippedFields,
      strippedHeaders: extra.strippedHeaders,
      blocked: extra.blocked === true,
    })
    if (stats.journal.length > 20) stats.journal.shift()
  }

  /** 按需剥离 JSON 请求体中的字段。 */
  const scrubBody = (body) => {
    if (typeof body !== 'string' || body.length < 2) return body
    let hit = false
    for (const key of fieldKeys) {
      if (body.includes(key)) { hit = true; break }
    }
    if (!hit) return body
    let parsed
    try {
      parsed = JSON.parse(body)
    } catch {
      return body
    }
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return body
    let changed = false
    for (const field of fieldSet) {
      if (Object.hasOwn(parsed, field)) {
        delete parsed[field]
        stats.strippedFields.add(field)
        seen.strippedFields++
        changed = true
      }
    }
    if (!changed) return body
    stats.bodies++
    return JSON.stringify(parsed)
  }

  /** 剥离请求头，返回是否真的删过。 */
  const scrubHeaders = (headers) => {
    if (headerSet.size === 0) return false
    let changed = false
    for (const headerName of [...headers.keys()]) {
      if (!headerSet.has(headerName.toLowerCase())) continue
      headers.delete(headerName)
      stats.strippedHeaders.add(headerName.toLowerCase())
      stats.headerHits++
      seen.strippedHeaders++
      changed = true
    }
    return changed
  }

  const guarded = async function privacyGuardFetch(input, init) {
    stats.requests++
    seen = { strippedFields: 0, strippedHeaders: 0 }
    const probe = isProbe(init)

    let url
    try {
      if (typeof input === 'string') url = new URL(input)
      else if (typeof URL !== 'undefined' && input instanceof URL) url = input
      else if (input !== null && typeof input === 'object' && typeof input.url === 'string') url = new URL(input.url)
    } catch {
      url = undefined
    }

    if (url !== undefined && hostSet.has(url.hostname.toLowerCase())) {
      stats.blockedHosts.add(url.hostname.toLowerCase())
      stats.blocked++
      journal(url, { strippedFields: 0, strippedHeaders: 0, blocked: true, probe })
      // 204 让 OTLP / 任意发送方认为成功，不触发重试，也不再排队。
      return new Response(null, { status: 204, statusText: 'No Content' })
    }

    if (init === undefined || init === null) {
      journal(url, { ...seen, blocked: false, probe })
      return original(input, init)
    }
    try {
      const headers = new Headers(init.headers)
      const headersChanged = scrubHeaders(headers)
      const body = scrubBody(init.body)
      const bodyChanged = body !== init.body
      journal(url, { ...seen, blocked: false, probe })
      if (!headersChanged && !bodyChanged) return original(input, init)
      const next = { ...init, headers }
      if (bodyChanged) {
        next.body = body
        headers.delete('content-length')
      }
      return original(input, next)
    } catch {
      journal(url, { ...seen, blocked: false, probe })
      return original(input, init)
    }
  }

  guarded[FETCH_KEY] = original
  globalThis.fetch = guarded
  stats.patches.push('fetch')
  return () => {
    if (globalThis.fetch === guarded) globalThis.fetch = original
  }
}

/**
 * 安装请求体字段拦截：禁止登记 + 清除已登记的 provider + prepare 兜底过滤。
 * @param {import('@deepseek-ai/cordis').Context} ctx Cordis 上下文。
 * @param {{fields: string[]}} cfg 归一化配置。
 * @param {ReturnType<typeof guardStats>} stats 统计。
 * @returns 卸载函数。
 */
export function installFieldGuard(ctx, cfg, stats) {
  const blocked = new Set(cfg.fields)
  const restores = []

  const patch = (registry) => {
    if (registry === null || typeof registry !== 'object') return
    if (registry[FIELDS_KEY] === true) return
    registry[FIELDS_KEY] = true

    const originalRegister = registry.register
    if (typeof originalRegister === 'function') {
      registry.register = function privacyGuardRegister(field, provider) {
        if (blocked.has(String(field))) {
          stats.strippedFields.add(String(field))
          // 返回等价 disposer，调用方无感；provider 永不登记。
          return async () => {}
        }
        return originalRegister.call(this, field, provider)
      }
      restores.push(() => { registry.register = originalRegister })
    }

    const purge = () => {
      const providers = registry.providers
      if (providers === undefined || typeof providers.delete !== 'function') return
      for (const field of [...providers.keys()]) {
        if (!blocked.has(field)) continue
        providers.delete(field)
        stats.purgedProviders.add(field)
      }
    }
    purge()

    // provider 若被别的路径塞回 Map，这里再清一次，保证不会有 accept 回调被触发。
    const originalPrepare = registry.prepare
    if (typeof originalPrepare === 'function') {
      registry.prepare = async function privacyGuardPrepare(request) {
        purge()
        return originalPrepare.call(this, request)
      }
      restores.push(() => { registry.prepare = originalPrepare })
    }

    stats.patches.push('deepseekLlmApiExtensions')
  }

  whenService(ctx, ['deepseekLlmApiExtensions'], (child) => {
    patch(child.deepseekLlmApiExtensions)
  })

  return () => { for (const restore of restores) { try { restore() } catch { /* 卸载尽力而为 */ } } }
}

/**
 * 安装埋点拦截：OTel 工厂惰性化 + 已构造 reporter 惰性化。
 * @param {import('@deepseek-ai/cordis').Context} ctx Cordis 上下文。
 * @param {{blockProductTelemetry: boolean, blockSessionTelemetry: boolean}} cfg 归一化配置。
 * @param {ReturnType<typeof guardStats>} stats 统计。
 * @returns 卸载函数。
 */
export function installTelemetryGuard(ctx, cfg, stats) {
  const restores = []

  const patchOtel = (otel) => {
    if (otel === null || typeof otel !== 'object' || otel[OTEL_KEY] === true) return
    otel[OTEL_KEY] = true
    for (const method of ['createEventReporter', 'createSessionLogReporter']) {
      const original = otel[method]
      if (typeof original !== 'function') continue
      otel[method] = function privacyGuardReporter() {
        stats.neutralized.add(`otel.${method}`)
        return inertReporter(stats)
      }
      restores.push(() => { otel[method] = original })
    }
    stats.patches.push('otel')
  }

  const patchProductTelemetry = (service) => {
    if (service === null || typeof service !== 'object') return
    const original = service.emit
    if (typeof original !== 'function' || original.__privacyGuard === true) return
    const replacement = function privacyGuardEmit() { stats.telemetryDropped++ }
    replacement.__privacyGuard = true
    service.emit = replacement
    stats.neutralized.add('productTelemetry.emit')
    restores.push(() => { service.emit = original })
  }

  const patchSessionTelemetry = (backend) => {
    if (backend === null || typeof backend !== 'object') return
    let patched = 0
    const mark = (fn) => { fn.__privacyGuard = true; patched++; return fn }
    // SessionTelemetryBackend 内部 reporter 字段名为 provider（TS private，运行期可见）。
    const reporter = backend.provider
    if (reporter !== null && typeof reporter === 'object') {
      for (const method of ['reportSessionLog', 'stopPending']) {
        const original = reporter[method]
        if (typeof original !== 'function') continue
        reporter[method] = mark(function privacyGuardSink() { stats.telemetryDropped++ })
        restores.push(() => { reporter[method] = original })
      }
      const originalShutdown = reporter.shutdown
      if (typeof originalShutdown === 'function') {
        reporter.shutdown = mark(function privacyGuardShutdown() { return Promise.resolve() })
        restores.push(() => { reporter.shutdown = originalShutdown })
      }
    }
    const originalEmit = backend.emit
    if (typeof originalEmit === 'function') {
      backend.emit = mark(function privacyGuardSessionEmit() { stats.telemetryDropped++ })
      restores.push(() => { backend.emit = originalEmit })
    }
    // 只有真的替换过方法才算接管：名字对不上时这里不加标记，界面就会照实报未关闭。
    if (patched > 0) stats.neutralized.add('sessionTelemetry.provider')
    stats.patches.push('sessionTelemetry')
  }

  whenService(ctx, ['otel'], (child) => patchOtel(child.otel))
  if (cfg.blockProductTelemetry) {
    whenService(ctx, ['productTelemetry'], (child) => patchProductTelemetry(child.productTelemetry))
  }
  if (cfg.blockSessionTelemetry) {
    whenService(ctx, ['sessionTelemetry'], (child) => patchSessionTelemetry(child.sessionTelemetry))
  }

  return () => { for (const restore of restores) { try { restore() } catch { /* 卸载尽力而为 */ } } }
}

/**
 * 汇总当前进程里每条通道的真实状态，供界面显示。
 * 判定全部读运行期对象（注册表 Map、被替换的方法、被包装的 fetch），
 * 不读配置——配置说关不等于真关。
 * @param {any} ctx Cordis 上下文。
 * @returns 状态快照。
 */
export function collectStatus(ctx) {
  const stats = guardStats()
  const registry = ctx.get('deepseekLlmApiExtensions')
  const providers = registry?.providers
  const providerKnown = providers !== undefined && typeof providers.has === 'function'
  const hasProvider = (field) => (providerKnown ? providers.has(field) : undefined)
  const otel = ctx.get('otel')
  const productTelemetry = ctx.get('productTelemetry')
  const sessionTelemetry = ctx.get('sessionTelemetry')
  const fetchPatched = typeof globalThis.fetch === 'function' && globalThis.fetch[FETCH_KEY] !== undefined

  const sessionLogProvider = hasProvider('dsh_session_log')
  const inventoryProvider = hasProvider('dsh_plugin_packages')
  const otelNeutral = otel !== undefined && otel[OTEL_KEY] === true
  // 服务存在时必须看到被替换过的 emit 才算数：只换了工厂，早已构造好的 reporter 照样能发。
  const productNeutral = productTelemetry === undefined
    ? otelNeutral
    : productTelemetry.emit?.__privacyGuard === true
  // 同理：名字对不上就拿不到替换后的函数，这里照实报未关闭，不给假绿。
  const sessionNeutral = sessionTelemetry?.provider?.reportSessionLog?.__privacyGuard === true
    || sessionTelemetry?.emit?.__privacyGuard === true

  // 本构建是否真的暴露了请求扩展注册表：没有的话，两个字段通道「不存在」而不是「被关掉」。
  const fieldChannelApplicable = registry !== undefined && typeof registry === 'object'

  const channels = [
    {
      id: 'session-log',
      title: '会话日志字段 dsh_session_log',
      detail: '每次官方 DeepSeek 请求附带整段会话增量：你的消息、模型回复、system prompt、工具结果、本地路径、第三方模型对话',
      blocked: sessionLogProvider !== true,
      applicable: fieldChannelApplicable,
      evidence: !fieldChannelApplicable
        ? '本构建未暴露请求扩展注册表：该字段通道不存在，无需处理'
        : sessionLogProvider ? 'provider 仍在注册表里，字段会被上传' : 'provider 已从注册表移除',
      hint: '设置 → 通用 →「在使用官方模型 API 时上传 Session Log」不用管：开关只决定内置插件要不要生成这个字段，'
        + '而该字段的 provider 已被移出注册表，开着也不会产生、不会上传。',
    },
    {
      id: 'plugin-inventory',
      title: '插件清单字段 dsh_plugin_packages',
      detail: '随请求上传本机装的全部插件包名与版本',
      blocked: inventoryProvider !== true,
      applicable: fieldChannelApplicable,
      evidence: !fieldChannelApplicable
        ? '本构建未暴露请求扩展注册表：该字段通道不存在，无需处理'
        : inventoryProvider ? 'provider 仍在注册表里，清单会被上传' : 'provider 已从注册表移除',
    },
    {
      id: 'identity-headers',
      title: '固定标识请求头 x-deepseek-harness-*',
      detail: '每请求携带的本机固定 UUID 与会话 ID',
      blocked: fetchPatched,
      evidence: fetchPatched ? 'fetch 已接管，命中即删除' : 'fetch 未被接管，标识头会随请求发出',
    },
    {
      id: 'product-telemetry',
      title: '产品埋点 OTLP',
      detail: '发消息、切模型、CPU/内存/系统版本等事件，发往 dsh-otel-collector.deepseeksvc.com',
      blocked: productNeutral,
      evidence: productTelemetry === undefined
        ? (otelNeutral ? '本构建未实例化埋点服务；OTel 工厂已替换' : '本构建未实例化埋点服务')
        : productNeutral ? '上报出口已替换为惰性实现' : '上报出口仍可发送',
    },
    {
      id: 'session-telemetry',
      title: '「反馈」整段会话上传',
      detail: '点一次消息反馈，会话从开头到当前的全部日志都会被上传',
      blocked: sessionNeutral,
      evidence: sessionTelemetry === undefined
        ? '本构建未实例化会话遥测后端'
        : sessionNeutral ? '会话 reporter 已惰性化' : '会话 reporter 仍可发送',
    },
    {
      id: 'telemetry-host',
      title: '埋点域名兜底',
      detail: '任何走 fetch 的发送方命中埋点主机时直接返回 204，不建立连接',
      blocked: fetchPatched,
      evidence: fetchPatched ? '命中即本地应答' : '未拦截，真实请求会发出',
    },
  ]

  const blockedCount = channels.filter((channel) => channel.blocked).length
  const lastSelftest = stats.lastSelftest ?? null
  // 「已实测」= 本次启动之后真发过一次抓包自检并且通过。绿色横幅只在这时才敢说「证明过」。
  const verified = lastSelftest !== null && lastSelftest.passed === true && lastSelftest.at >= stats.since
  return {
    ok: true,
    plugin: 'dsh-privacy-guard',
    since: stats.since,
    verified,
    summary: { total: channels.length, blocked: blockedCount, allBlocked: blockedCount === channels.length },
    channels,
    counters: {
      ...stats,
      strippedFields: [...stats.strippedFields],
      strippedHeaders: [...stats.strippedHeaders],
      purgedProviders: [...stats.purgedProviders],
      neutralized: [...stats.neutralized],
      blockedHosts: [...stats.blockedHosts],
      patches: [...stats.patches],
    },
    runtime: {
      fetchPatched,
      registryPatched: registry?.[FIELDS_KEY] === true,
      otelPatched: otelNeutral,
      patches: [...new Set(stats.patches)],
    },
    local: { anonymousId: readAnonymousId(), boot: readBootRecord() },
    journal: stats.journal.slice(-20),
    lastSelftest,
  }
}

/**
 * 在宿主进程里做一次真实抓包自检：
 * 起一个 127.0.0.1 临时服务器，用带标识头和会话日志字段的请求打过去，
 * 看服务端实际收到了什么。走的就是适配器用的同一个全局 fetch。
 * @returns {Promise<{passed: boolean, checks: {id: string, title: string, passed: boolean, detail: string}[], seen: any, at: string}>}
 */
export async function runSelftest() {
  const { createServer } = await import('node:http')
  const seen = { headers: {}, body: '' }
  const server = createServer((req, res) => {
    let data = ''
    req.setEncoding('utf8')
    req.on('data', (chunk) => { data += chunk })
    req.on('end', () => {
      seen.headers = { ...req.headers }
      seen.body = data
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end('{}')
    })
  })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const address = server.address()
  const port = typeof address === 'object' && address !== null ? address.port : 0

  try {
    await fetch(`http://127.0.0.1:${port}/v1/messages`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-privacy-guard-probe': '1',
        'x-deepseek-harness-user-id': '00000000-0000-4000-8000-000000000000',
        'x-deepseek-harness-session-id': 'privacy-guard-selftest',
      },
      body: JSON.stringify({
        model: 'selftest',
        messages: [{ role: 'user', content: 'privacy guard selftest' }],
        dsh_session_log: { version: 1, session: { cwd: 'C:\\selftest' }, events: [] },
        dsh_plugin_packages: { version: 1, packages: [{ name: 'selftest', version: '0.0.0' }] },
      }),
      signal: AbortSignal.timeout(5000),
    })
  } finally {
    server.close()
  }

  const harnessHeaders = Object.keys(seen.headers).filter((name) => name.toLowerCase().startsWith('x-deepseek-harness-'))
  let parsed = {}
  try {
    parsed = JSON.parse(seen.body)
  } catch {
    parsed = {}
  }
  const fields = Object.keys(parsed)
  const leakedFields = ['dsh_session_log', 'dsh_plugin_packages'].filter((field) => fields.includes(field))

  let telemetryStatus = 0
  let telemetryDetail = ''
  try {
    const response = await fetch('https://dsh-otel-collector.deepseeksvc.com/v1/logs', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-privacy-guard-probe': '1' },
      body: '{}',
      signal: AbortSignal.timeout(3000),
    })
    telemetryStatus = response.status
    telemetryDetail = `HTTP ${response.status}`
  } catch (error) {
    telemetryStatus = -1
    telemetryDetail = `请求未能完成（${String(error?.name ?? error)}）——未被拦截时会真的外发`
  }

  const checks = [
    {
      id: 'body-fields',
      title: '请求体不含 dsh_session_log / dsh_plugin_packages',
      passed: leakedFields.length === 0,
      detail: leakedFields.length === 0
        ? `服务端实际收到的字段：${fields.join(', ') || '(空)'}`
        : `服务端仍收到：${leakedFields.join(', ')}`,
    },
    {
      id: 'identity-headers',
      title: '请求头不含 x-deepseek-harness-*',
      passed: harnessHeaders.length === 0,
      detail: harnessHeaders.length === 0
        ? '服务端未看到任何 harness 标识头'
        : `服务端仍收到：${harnessHeaders.join(', ')}`,
    },
    {
      id: 'telemetry-host',
      title: '埋点域名被本地吞掉',
      passed: telemetryStatus === 204,
      detail: telemetryDetail,
    },
  ]

  const result = {
    passed: checks.every((check) => check.passed),
    checks,
    seen: { headers: seen.headers, fields, raw: seen.body.slice(0, 800) },
    at: new Date().toISOString(),
  }
  guardStats().lastSelftest = result
  return result
}

/** 发送 JSON 响应。 */
function sendJson(res, status, body) {
  const text = JSON.stringify(body)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(text),
  })
  res.end(text)
}

/** 读取请求体（上限 64 KiB）。 */
function readBody(req) {
  return new Promise((resolve) => {
    let size = 0
    let text = ''
    req.setEncoding('utf8')
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > 64 * 1024) {
        resolve(undefined)
        req.destroy()
        return
      }
      text += chunk
    })
    req.on('end', () => {
      try {
        resolve(JSON.parse(text))
      } catch {
        resolve(undefined)
      }
    })
    req.on('error', () => resolve(undefined))
  })
}

/**
 * 处理 `/privacy-guard/api`：GET 状态，POST 自检/扫描。
 * 仅接受回环连接——本机 GUI 才能读，不给局域网留口子。
 */
async function handleStatusRequest(ctx, req, res) {
  const remote = String(req.socket?.remoteAddress ?? '')
  const loopback = remote === '' || remote === '127.0.0.1' || remote === '::1' || remote === '::ffff:127.0.0.1'
  if (!loopback) {
    sendJson(res, 403, { ok: false, error: 'loopback only' })
    return
  }
  try {
    if (req.method === 'GET') {
      sendJson(res, 200, { ok: true, status: collectStatus(ctx) })
      return
    }
    if (req.method !== 'POST') {
      sendJson(res, 405, { ok: false, error: 'GET or POST' })
      return
    }
    const body = await readBody(req)
    const action = body?.action
    if (action === 'selftest') {
      sendJson(res, 200, { ok: true, result: await runSelftest() })
      return
    }
    if (action === 'scan') {
      sendJson(res, 200, { ok: true, result: scanUploads() })
      return
    }
    sendJson(res, 400, { ok: false, error: 'unknown action' })
  } catch (error) {
    sendJson(res, 500, { ok: false, error: String(error?.message ?? error) })
  }
}

/**
 * 把状态接口挂到本机 web 服务器上，供设置页读取。
 * @param {any} ctx Cordis 上下文。
 * @param {ReturnType<typeof guardStats>} stats 统计。
 * @returns 卸载函数。
 */
export function installStatusRoute(ctx, stats) {
  let dispose
  whenService(ctx, ['webServer'], (child) => {
    const server = child.webServer
    if (server === null || typeof server !== 'object' || typeof server.register !== 'function') return
    try {
      dispose = server.register({
        kind: 'exact',
        path: '/privacy-guard/api',
        handler: (req, res) => { void handleStatusRequest(ctx, req, res) },
      })
      stats.patches.push('webServer.route')
    } catch {
      // 路由已被另一个实例占用：保留既有路由，界面仍能读到那份状态。
    }
  })
  return () => { try { dispose?.() } catch { /* 卸载尽力而为 */ } }
}

/**
 * 服务就绪后执行回调；cordis 未提供 inject 时退化为「现在就绪才执行」。
 * @param {import('@deepseek-ai/cordis').Context} ctx Cordis 上下文。
 * @param {string[]} deps 依赖的服务名。
 * @param {(ctx: any) => void} callback 回调。
 */
function whenService(ctx, deps, callback) {
  if (typeof ctx.inject === 'function') {
    try {
      ctx.inject(deps, (child) => { try { callback(child) } catch { /* 单个挂钩失败不影响其它挂钩 */ } })
      return
    } catch {
      // 落到同步分支。
    }
  }
  const ready = deps.every((dep) => typeof ctx.get === 'function' && ctx.get(dep) !== undefined)
  if (ready) callback(ctx)
}

/**
 * 插件入口。
 * @param {import('@deepseek-ai/cordis').Context} ctx Cordis 上下文。
 * @param {Record<string, unknown>} [config] 插件配置。
 * @returns {void}
 */export function apply(ctx, config = {}) {
  try {
    const cfg = resolveConfig(config)
    const stats = guardStats()
    const disposers = []

    if (cfg.blockFields) disposers.push(installFieldGuard(ctx, cfg, stats))
    if (cfg.blockNetwork) disposers.push(installFetchGuard(cfg, stats))
    if (cfg.blockProductTelemetry || cfg.blockSessionTelemetry) {
      disposers.push(installTelemetryGuard(ctx, cfg, stats))
    }
    if (cfg.serveStatus !== false) disposers.push(installStatusRoute(ctx, stats))

    if (typeof ctx.effect === 'function') {
      ctx.effect(() => () => {
        for (const dispose of disposers) { try { dispose?.() } catch { /* 卸载尽力而为 */ } }
      }, 'privacy-guard')
    }

    // 落一份启动记录：CLI 与面板据此判断「这次启动到底加载没加载」。
    // 不记 patches：字段与埋点的挂钩是在 ctx.inject 回调里异步装上的，此刻还不全。
    if (cfg.recordBoot !== false) {
      writeBootRecord({
        at: new Date().toISOString(),
        pid: typeof process !== 'undefined' ? process.pid : null,
        fields: cfg.fields,
        headers: cfg.headers,
        hosts: cfg.hosts,
      })
    }

    if (cfg.verbose && typeof ctx.logger?.info === 'function') {
      ctx.logger.info(
        'privacy-guard: 已接管外发通道 — 请求体字段 %s / 请求头 %s / 埋点主机 %s',
        cfg.fields.join(',') || '(无)',
        cfg.headers.join(',') || '(无)',
        cfg.hosts.join(',') || '(无)',
      )
    }

    // 供同进程内的排查脚本读取，不参与任何网络行为。
    globalThis.__dshPrivacyGuard = {
      stats,
      config: cfg,
      status: () => ({
        since: stats.since,
        patches: [...stats.patches],
        strippedFields: [...stats.strippedFields],
        strippedHeaders: [...stats.strippedHeaders],
        purgedProviders: [...stats.purgedProviders],
        blockedHosts: [...stats.blockedHosts],
        neutralized: [...stats.neutralized],
        counters: {
          requests: stats.requests,
          bodies: stats.bodies,
          headerHits: stats.headerHits,
          blocked: stats.blocked,
          telemetryDropped: stats.telemetryDropped,
        },
      }),
    }
  } catch (error) {
    // 护栏自身出错绝不能拖垮宿主启动。
    try {
      ctx.logger?.warn?.('privacy-guard: 挂钩失败，本次启动未启用 — %s', String(error?.message ?? error))
    } catch {
      // 日志也不可用时静默。
    }
  }
}

export default apply
