/**
 * 真实 cordis 集成测试：用 DSH 自带的 @deepseek-ai/cordis 跑一遍挂钩，
 * 验证 ctx.inject 延迟就绪、service 方法替换、effect 卸载都成立。
 *
 * 运行：
 *   node test/cordis-e2e.mjs
 */

import { pathToFileURL } from 'node:url'

const CORDIS = pathToFileURL('C:/Users/asus/AppData/Local/Programs/DeepSeek Harness/resources/app/dsh/node_modules/@deepseek-ai/cordis/lib/index.js').href
const GUARD = pathToFileURL(new URL('../lib/index.js', import.meta.url).pathname.replace(/^\//, '')).href

const { Context, Service } = await import(CORDIS)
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

const failed = results.filter((item) => !item.ok)
console.log(`\n${failed.length === 0 ? '集成测试通过' : `集成测试失败 ${failed.length} 项`}`)
if (failed.length > 0) process.exitCode = 1
