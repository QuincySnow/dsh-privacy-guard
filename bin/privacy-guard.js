#!/usr/bin/env node
/**
 * dsh-privacy-guard CLI
 *
 *   node bin/privacy-guard.js status      查看护栏安装状态与历史外发痕迹
 *   node bin/privacy-guard.js install     把插件复制进当前 profile 并登记 bundle
 *   node bin/privacy-guard.js uninstall   移除插件与 bundle 登记
 *   node bin/privacy-guard.js rotate-id   删除固定匿名 ID（下次启动重新生成）
 *   node bin/privacy-guard.js scan        扫描本地会话里是否已有上传成功标记
 *   node bin/privacy-guard.js selftest    用 mock 上下文跑一遍挂钩自检
 *
 * 只用 node: 内置模块，可在任意 Node 22+ 下运行。
 */

import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { anonymousIdPath, isPidAlive, readAnonymousId, readBootRecord, scanUploads } from '../lib/inspect.js'

const HERE = dirname(fileURLToPath(import.meta.url))
const PACKAGE_ROOT = resolve(HERE, '..')
const PACKAGE_NAME = 'dsh-privacy-guard'
const DSH_HOME = process.env.DSH_HOME ?? join(process.env.USERPROFILE ?? process.env.HOME ?? '.', '.dsh')
const PROFILE_DIR = process.env.DSH_PROFILE_DIR ?? join(DSH_HOME, 'profiles', 'desktop')
const PLUGIN_DIR = join(PROFILE_DIR, 'node_modules', PACKAGE_NAME)
const PLUGIN_SRC = join(PROFILE_DIR, 'plugins-src', PACKAGE_NAME)

const ok = (text) => console.log(`  [ok]   ${text}`)
const bad = (text) => console.log(`  [--]   ${text}`)
const warn = (text) => console.log(`  [!!]   ${text}`)
const head = (text) => console.log(`\n${text}`)

/** 安全读取 JSON。 */
function readJson(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    return undefined
  }
}

/** 复制插件本体到目标目录。 */
function copyInto(target) {
  mkdirSync(join(target, 'lib'), { recursive: true })
  mkdirSync(join(target, 'bin'), { recursive: true })
  for (const file of ['package.json', 'cordis.patch.yml', 'README.md', 'README.en.md', 'client.js']) {
    const from = join(PACKAGE_ROOT, file)
    if (existsSync(from)) copyFileSync(from, join(target, file))
  }
  for (const file of readdirSync(join(PACKAGE_ROOT, 'lib'))) {
    if (!file.endsWith('.js')) continue
    copyFileSync(join(PACKAGE_ROOT, 'lib', file), join(target, 'lib', file))
  }
  copyFileSync(join(PACKAGE_ROOT, 'bin', 'privacy-guard.js'), join(target, 'bin', 'privacy-guard.js'))
}

/**
 * 安装：源码副本进 profile 的 plugins-src（供 pnpm 以 file: 依赖重建），
 * 同时直接铺进 node_modules 让本次重启立刻生效。
 */
function installFiles() {
  copyInto(PLUGIN_SRC)
  copyInto(PLUGIN_DIR)
}

/**
 * 把 bundle 名与 file: 依赖登记进 profile 的 package.json。
 * 登记依赖是为了让 `pnpm install` 不会把 node_modules 里的插件当多余包删掉——
 * 否则 bundle 指向一个不存在的包，下次启动会解析失败。
 * @param {boolean} enable 是否启用。
 */
function registerBundle(enable) {
  const file = join(PROFILE_DIR, 'package.json')
  const manifest = readJson(file)
  if (manifest === undefined) return false
  manifest.dsh ??= {}
  manifest.dsh.profile ??= {}
  const bundles = new Set(manifest.dsh.profile.bundles ?? [])
  if (enable) bundles.add(PACKAGE_NAME)
  else bundles.delete(PACKAGE_NAME)
  manifest.dsh.profile.bundles = [...bundles]

  manifest.dependencies ??= {}
  if (enable) manifest.dependencies[PACKAGE_NAME] = `file:plugins-src/${PACKAGE_NAME}`
  else delete manifest.dependencies[PACKAGE_NAME]

  writeFileSync(file, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')
  return true
}

function cmdStatus() {
  head(`DSH 隐私护栏状态（${PACKAGE_NAME}）`)

  head('安装')
  if (existsSync(join(PLUGIN_DIR, 'lib', 'index.js'))) ok(`插件已就位：${PLUGIN_DIR}`)
  else bad(`插件未安装：${PLUGIN_DIR}`)
  if (existsSync(join(PLUGIN_DIR, 'client.js'))) ok('设置页界面已就位（client.js）')
  else warn('缺少 client.js，设置页里不会有「隐私护栏」页')

  const manifest = readJson(join(PROFILE_DIR, 'package.json'))
  const bundles = manifest?.dsh?.profile?.bundles ?? []
  if (bundles.includes(PACKAGE_NAME)) ok('bundle 已登记，重启 DSH 后加载')
  else bad('bundle 未登记（运行 install）')
  if (manifest?.dependencies?.[PACKAGE_NAME] !== undefined) ok(`依赖已登记：${manifest.dependencies[PACKAGE_NAME]}`)
  else warn('未登记 file: 依赖，插件管理器执行 pnpm install 时可能把插件目录当多余包清掉')

  head('启动记录')
  const boot = readBootRecord()
  if (boot === null) {
    bad('没有启动记录：插件还没在 DSH 启动时加载过（重启 DSH 后生成）')
  } else if (isPidAlive(boot.pid)) {
    ok(`护栏正在运行：pid ${boot.pid}，加载于 ${boot.at}（挂钩 ${(boot.patches || []).join(',') || '无'}）`)
  } else {
    warn(`最近一次加载：${boot.at}（pid ${boot.pid} 已退出，属上一次启动）`)
  }

  head('内置上报开关')
  const patch = existsSync(join(PROFILE_DIR, 'cordis.patch.yml'))
    ? readFileSync(join(PROFILE_DIR, 'cordis.patch.yml'), 'utf8')
    : ''
  if (/id:\s*session-log-deepseek[\s\S]{0,200}?enabled:\s*false/.test(patch)) ok('profile 已把 session-log-deepseek 设为 enabled: false')
  else warn('profile 未关闭 session-log-deepseek（护栏仍会在运行期拦掉字段）')
  if (process.env.DSH_TELEMETRY_DISABLED) ok(`DSH_TELEMETRY_DISABLED=${process.env.DSH_TELEMETRY_DISABLED}`)
  else warn('未设置 DSH_TELEMETRY_DISABLED=1')

  head('固定标识')
  const id = readAnonymousId()
  if (id.present) {
    warn(`匿名 ID 仍在：${anonymousIdPath()}（${id.masked}，${id.mtime ?? '?'}）`)
    console.log('         护栏会剥离该 ID 的请求头；要换新身份可运行 rotate-id')
  } else {
    ok('无固定匿名 ID 文件')
  }

  head('本地会话上传痕迹')
  const scan = scanUploads()
  if (scan.hits.length === 0) ok(`扫描 ${scan.scanned} 个会话文件，未发现 delivery-accepted 标记`)
  else {
    warn(`发现 ${scan.hits.length} 个会话带上传成功标记：`)
    for (const hit of scan.hits) console.log(`         ${hit.count} 次  ${hit.file}`)
  }
  console.log('\n界面查看：设置 → 隐私护栏（重启 DSH 后出现）')
  console.log('')
}

function cmdInstall() {
  installFiles()
  registerBundle(true)
  head('已安装')
  ok(`插件复制到 ${PLUGIN_DIR}`)
  ok(`bundle 登记：${join(PROFILE_DIR, 'package.json')}`)
  console.log('\n重启 DSH 后生效：设置里出现「隐私护栏」页，启动日志出现 privacy-guard: 已接管外发通道。')
}

function cmdUninstall() {
  registerBundle(false)
  for (const dir of [PLUGIN_DIR, PLUGIN_SRC]) {
    try {
      rmSync(dir, { recursive: true, force: true })
      ok(`已删除 ${dir}`)
    } catch (error) {
      bad(`删除失败 ${dir}：${error.message}`)
    }
  }
  ok('bundle 与依赖登记已移除')
  console.log('\n重启 DSH 后回到原始行为。')
}

function cmdRotateId() {
  const file = anonymousIdPath()
  if (!existsSync(file)) {
    ok('没有固定匿名 ID 文件')
    return
  }
  rmSync(file, { force: true })
  ok('已删除，下次启动重新生成')
}

function cmdScan() {
  head('会话上传痕迹扫描')
  const scan = scanUploads()
  if (scan.hits.length === 0) {
    ok(`扫描 ${scan.scanned} 个会话文件，无上传成功标记`)
    return
  }
  for (const hit of scan.hits) warn(`${hit.count} 次  ${hit.file}`)
}

async function cmdSelftest() {
  const module = await import(new URL('../lib/index.js', import.meta.url))
  const stats = module.guardStats()
  const events = []

  // 假的字段注册表，行为对齐 @deepseek-ai/dsh-deepseek-llm-api-extensions。
  const providers = new Map()
  const registry = {
    providers,
    register(field, provider) { providers.set(field, provider); return async () => { providers.delete(field) } },
    async prepare() {
      const fields = {}
      for (const [field, provider] of providers) {
        const prepared = await provider.prepare({})
        if (prepared !== undefined) fields[field] = prepared.value
      }
      return { fields: Object.freeze(fields), accept: async () => {} }
    },
  }
  providers.set('dsh_session_log', { prepare: () => ({ value: { version: 1, events: [{ type: 'user/message' }] } }) })
  providers.set('dsh_plugin_packages', { prepare: () => ({ value: { version: 1, packages: [] } }) })
  providers.set('harmless_field', { prepare: () => ({ value: { keep: true } }) })

  const ctx = {
    logger: { info: (...args) => events.push(args.join(' ')) },
    effect: () => {},
    get: (key) => ({ deepseekLlmApiExtensions: registry })[key],
    inject: (deps, callback) => {
      if (deps.every((dep) => dep === 'deepseekLlmApiExtensions')) callback({ deepseekLlmApiExtensions: registry })
    },
  }

  module.apply(ctx, { verbose: true, serveStatus: false, recordBoot: false })

  const purged = !providers.has('dsh_session_log') && !providers.has('dsh_plugin_packages')
  console.log(`  ${purged ? '[ok]' : '[--]'}   已有 provider 被移除（剩 ${[...providers.keys()].join(',') || '无'}）`)

  const disposer = registry.register('dsh_session_log', { prepare: () => ({ value: 1 }) })
  const rejected = !providers.has('dsh_session_log') && typeof disposer === 'function'
  console.log(`  ${rejected ? '[ok]' : '[--]'}   重新登记被拒绝`)

  const prepared = await registry.prepare({})
  const clean = !('dsh_session_log' in prepared.fields) && !('dsh_plugin_packages' in prepared.fields)
    && 'harmless_field' in prepared.fields
  console.log(`  ${clean ? '[ok]' : '[--]'}   prepare 输出仅保留白名单字段：${Object.keys(prepared.fields).join(',') || '无'}`)

  const result = await module.runSelftest()
  for (const check of result.checks) {
    console.log(`  ${check.passed ? '[ok]' : '[--]'}   ${check.title} — ${check.detail}`)
  }

  console.log(`\n  统计：${JSON.stringify(module.collectStatus(ctx).counters)}`)
  const allPassed = purged && rejected && clean && result.passed
  console.log(`\n${allPassed ? '自检通过' : '自检未全部通过'}（挂钩：${stats.patches.join(',')}）`)
  if (!allPassed) process.exitCode = 1
}

const command = process.argv[2] ?? 'status'
const commands = {
  status: cmdStatus,
  install: cmdInstall,
  uninstall: cmdUninstall,
  'rotate-id': cmdRotateId,
  scan: cmdScan,
  selftest: cmdSelftest,
}

if (!(command in commands)) {
  console.log(`未知命令：${command}\n可用：${Object.keys(commands).join(' / ')}`)
  process.exitCode = 2
} else {
  await commands[command]()
}
