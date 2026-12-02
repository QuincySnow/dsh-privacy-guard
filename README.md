# dsh-privacy-guard

中文 · [English](README.en.md)

给 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（DSH）用的隐私护栏插件。
**不改安装包、不改 asar、不碰源码文件**，全部在运行期挂钩，把「会话日志上报」「插件清单上报」
「固定标识头」「OTLP 埋点」四条外发通道关掉，并在设置里给出可验证的实时状态。

```
模型请求 ──► dsh_session_log          ✂ 已剥离
        ──► dsh_plugin_packages      ✂ 已剥离
        ──► x-deepseek-harness-*     ✂ 已剥离
埋点请求 ──► dsh-otel-collector.deepseeksvc.com  ✂ 本地 204，不发包
「反馈」 ──► 整段会话上传              ✂ reporter 已惰性化
```

- 依赖：Node ≥ 22，pnpm（DSH 插件管理器要求，见下文）
- 许可：MIT

### 支持的发行版

两个发行版都装同一份插件，运行期挂钩的是服务与字段名，不依赖打包方式：

| 发行版 | 版本 | 说明 |
|---|---|---|
| [deepseek-ai/deepseek-harness](https://github.com/deepseek-ai/deepseek-harness) | `0.2.2-rc.1` ~ `0.2.x` | 上游本体，源码在磁盘上（`resources/app/dsh/node_modules`） |
| [anywhere-labs/dsh-desktop](https://github.com/anywhere-labs/dsh-desktop) | `2.0.x`（实测 `2.0.24-next`） | 桌面重发行版，内部打包的就是上游 `@deepseek-ai/* 0.2.2-rc.5`，代码在 `app.asar` 里 |

两点差异值得知道：

- **dsh-desktop 自己已经关掉了产品埋点**（它的 `cordis.patch.yml` 把 `desktop-product-telemetry`、
  `product-analytics` 设成 `disabled: true`），但**没有关 `dsh_session_log`**，所以本插件在它上面依然有必要。
- dsh-desktop 的版本号是 `2.0.x`，`engines.dsh` 与 `dsh.compatibility.dsh` 已写成
  `>=0.2.2-rc.1 <0.3.0 || >=2.0.0-0 <3.0.0`，两个发行版都能装。

---

## 目录

- [拦截清单与依据](#拦截清单与依据)
- [界面里怎么确认「真的都关掉了」](#界面里怎么确认真的都关掉了)
- [安装](#安装)
- [安装后自检](#安装后自检)
- [卸载](#卸载)
- [故障排查](#故障排查)
- [配置](#配置)
- [边界](#边界说清楚才可信)
- [开发与测试](#开发与测试)

---

## 拦截清单与依据

| # | 通道 | 触发条件 | 护栏做法 | 依据（0.2.2-rc.5 源码） |
|---|------|----------|----------|--------------------------|
| 1 | `dsh_session_log` 请求体字段 | 每次官方 DeepSeek 请求 | 从字段注册表移除 provider，并拒绝重新登记；`prepare()` 再兜底过滤 | `dsh-session-log-deepseek/src/index.ts` |
| 2 | `dsh_plugin_packages` 请求体字段 | 每次官方 DeepSeek 请求 | 同上 | `dsh-plugin-package-inventory-deepseek/src/index.ts` |
| 3 | `x-deepseek-harness-user-id`、`-session-id`、`-compact` 请求头 | 每次官方 DeepSeek 请求 | 拦截 `globalThis.fetch`，按名删除 | `dsh-llm-deepseek/src/adapter.ts:150-152` |
| 4 | 产品埋点（发消息、切模型、CPU/内存/系统版本…） | 默认开启，界面无开关 | `productTelemetry.emit` 置空 + `ctx.otel.createEventReporter` 惰性化 | `dsh-host-product-telemetry-otel/src/index.ts` |
| 5 | 「反馈」上传整段会话 | 点一次反馈 | 会话遥测 reporter 的 `reportSessionLog` / `shutdown` 惰性化 | `dsh-session-telemetry-otel/src/index.ts` |
| 6 | 兜底：埋点域名 | 任何走 fetch 的发送方 | 命中主机直接返回 `204`，不建连接 | — |

被剥离的字段不会触发 `accept` 回调，所以本地不会写下「已上传」的假记录；`delivery-accepted`
事件只会在护栏装好之前产生。

> **设置 → 通用里的「在使用官方模型 API 时上传 Session Log」不用管。**
> 那个开关只决定内置插件要不要生成 `dsh_session_log` 字段（判断写在 `prepare()` 内部）；
> 护栏把该字段的 provider 从注册表里移除了，`prepare()` 根本走不到那段分支。
> 开关是开是关都不会产出这个字段——留着开就行，不需要专门进去关。

## 界面里怎么确认「真的都关掉了」

装好并重启后，四个入口共用同一份宿主状态：

| 入口 | 位置 |
|---|---|
| **左侧栏 → 隐私护栏**（盾牌图标） | 独立整页，和 Purge 一样的位置（`sidebar.panellist` + `main`） |
| 设置 → **隐私护栏** | 导航栏第 22 位，完整页 |
| 设置 → 插件 → 本插件卡片 | 一行摘要 + 展开后的完整页 |
| 设置 → 插件 → `privacy-guard` 行 | 行级「配置」入口 |

面板给的是**四层证据**，不是一句「已开启」：

1. **总状态横幅**：`全部 6 条通道已关闭` / `有 N 条通道仍在放行`。判定读宿主内存里的真实对象
   （注册表 `providers` Map 里还有没有 `dsh_session_log`、`globalThis.fetch` 有没有被接管、
   `otel.createEventReporter` 有没有被换成惰性实现），**不读配置**——配置写着 `enabled: false`
   不等于运行时真的关。
2. **六行通道明细**：每行给状态标签 + 这条通道具体传什么 + 当前证据。
3. **抓包自检**（按钮）：在宿主进程里真起一个 `127.0.0.1` 临时服务器，用带
   `x-deepseek-harness-user-id` 和 `dsh_session_log` 的请求打过去，把**服务端实际收到的请求头和字段**
   原样贴出来。这是唯一能证明「此刻发出去的东西被剥了」的证据，不是推断。
4. **本机痕迹**：本次启动记录（pid + 加载时间）、固定匿名 ID（打码）、历史 `delivery-accepted` 扫描结果。

底部计数（经过护栏的请求 / 剥离字段的请求体 / 剥离标识头 / 拦下埋点 / 丢弃埋点事件）是运行期累加值。

接口没挂上（本次启动没加载插件）时，面板不会假装正常，而是直接显示
「护栏没有在这次启动里加载（接口 404）。重启 DSH 后本页才会显示实时状态」。

横幅右侧还有一枚 **「已实测 / 未实测」** 标签：只有**本次启动之后真的跑过一次抓包自检并通过**才会变成
「已实测」。未实测时六条通道照样显示状态，但那是从运行期对象推断的；点一下自检就变成实测。
判定本身也刻意不用「我打过标记」当证据——服务存在时必须看到**被替换后的那个函数**才算关闭，
名字对不上就照实报未关闭，不给假绿。

再加一块**「最近的真实出站请求」**：每次真实请求经过护栏时记一条（主机、路径、是否出现被拦字段、
删了几个标识头），只留最近 20 条、不记正文、不记查询串，面板自身的轮询不占用名额。标签三态：
`干净` / `剥离字段` / `已拦`。这是真实流量的证据，不是自检的合成请求。
反过来说，**journal 里看不到某条请求，就说明它没经过 `global.fetch`**——那正是这套挂钩覆盖不到的地方。

```
隐私护栏
┌ ● 全部 6 条通道已关闭                      接管于 2026/11/30 15:20:03 ┐
└──────────────────────────────────────────────────────────────────────┘
[刷新]  [运行抓包自检]
[已关闭] 会话日志字段 dsh_session_log        provider 已从注册表移除
[已关闭] 插件清单字段 dsh_plugin_packages    provider 已从注册表移除
[已关闭] 固定标识请求头 x-deepseek-harness-* fetch 已接管，命中即删除
[已关闭] 产品埋点 OTLP                       上报出口已替换为惰性实现
[已关闭] 「反馈」整段会话上传                 会话 reporter 已惰性化
[已关闭] 埋点域名兜底                         命中即本地应答
```

## 安装

### 前置条件

| 项 | 要求 | 怎么确认 |
|---|---|---|
| DSH | `0.2.2-rc.1` ~ `0.2.x`（更老的版本没有本插件用的请求扩展注册表） | 设置 → 通用，或启动日志首行 |
| Node | ≥ 22（宿主自带运行时即可） | — |
| pnpm | 插件管理器用它装包；不在 `PATH` 时在 profile 里配 `pnpmCommand` | `pnpm -v` |
| 网络 | 走 git 安装时能访问 github.com；管理器安装前会 `git ls-remote` 探测，默认 5s 超时 | `git ls-remote https://github.com/QuincySnow/dsh-privacy-guard` |

> 本插件是 **bundle**（声明了 `dsh.bundle.patch`），不是普通依赖。只 `pnpm add` 而不登记 bundle，
> 它不会加载——所以请用下面任一「正规入口」，别手写 `node_modules`。

### 方式 A：插件页安装（推荐）

1. 侧边栏 → **插件** → 安装输入框，粘贴：

   ```
   github:QuincySnow/dsh-privacy-guard#v0.1.7
   ```

   `#v0.1.7` 是钉住的版本标签，装出来是确定的代码。想跟最新提交就换成 40 位 commit SHA：

   ```powershell
   git ls-remote https://github.com/QuincySnow/dsh-privacy-guard HEAD   # 取第一列
   ```

   **固定 tag 或 commit** 是官方推荐的写法：分支形式能装，但管理器不会给它「更新」入口，
   而且上游 force-push 后你装的东西会漂。注意管理器只对「固定到完整 commit」的 git 依赖提供更新，
   钉 tag 的想升级就重新安装新 tag。

2. 管理器会依次做：`git ls-remote` 探活 → 在 profile 目录 `pnpm add` → 校验包确实声明了 bundle patch →
   写进 `package.json` 的 `dsh.profile.bundles` → 尝试热加载。失败会回滚 `package.json` 与
   `pnpm-lock.yaml`，不会留下半装状态。
3. 看到插件卡片后，**重启 DSH**（没有开启 HMR 时，宿主侧挂钩要重启才生效）。

### 方式 B：让 agent 装

在对话里说「装 `github:QuincySnow/dsh-privacy-guard#v0.1.7` 这个插件」，agent 用 `plugin_manager`
工具的 `install_bundle` 完成同样的流程（标准/Creator 预设默认启用该工具）。
该操作要求 `danger-full-access` 权限或单次批准；批准不改变会话的权限模式。

### 方式 C：CLI

```powershell
# 与插件管理器共用 profile 写锁和 pnpm
dsh plugin --profile desktop add github:QuincySnow/dsh-privacy-guard#v0.1.7
```

装完仍需重启宿主（`restart-required`）。

### 方式 D：离线 / 开发（不联网）

仓库自带安装脚本，直接铺进当前 profile 并登记 bundle 与 `file:` 依赖，适合内网或改代码调试：

```powershell
git clone https://github.com/QuincySnow/dsh-privacy-guard
cd dsh-privacy-guard
node bin/privacy-guard.js install     # 复制到 profile + 登记 bundle + 登记 file: 依赖
node bin/privacy-guard.js status      # 看安装状态
```

`file:` 依赖登记很重要：否则插件管理器下次执行 `pnpm install` 会把这个目录当多余包清掉，
bundle 指向一个不存在的包，下次启动会解析失败。

### 安装后自检

```powershell
node bin/privacy-guard.js status      # 安装位置 / 启动记录 / 匿名 ID / 历史上传痕迹
node bin/privacy-guard.js selftest    # 真抓包自检（不需要重启，跑的是同一套剥离逻辑）
```

重启后在界面里确认：左侧栏「隐私护栏」页或设置 → 隐私护栏，横幅为绿色、点「运行抓包自检」三项全 ✓。
也可以直接打接口：

```powershell
curl http://127.0.0.1:<GUI 端口>/privacy-guard/api
```

返回 6 条通道的 JSON；`summary.allBlocked` 为 `true` 才算全关。

## 卸载

界面：设置 → 插件 → 本插件卡片 → 移除（管理器会 `pnpm remove` 并取消 bundle 登记）。

CLI：

```powershell
dsh plugin --profile desktop remove dsh-privacy-guard
```

离线安装的用自带脚本：

```powershell
node bin/privacy-guard.js uninstall
```

重启 DSH 后回到原始行为。

## 故障排查

| 现象 / 错误码 | 原因 | 处理 |
|---|---|---|
| `not-bundle` | 装的包没声明 `dsh.bundle.patch` | 确认装的是本仓库根目录（`package.json` 里有 `dsh.bundle`），别装成子目录或 fork 掉字段的副本 |
| `incompatible-version` | 包的 `engines.dsh` / DSH peer 拒绝当前 DSH 版本 | 升级/降级 DSH，或（明确知道风险时）用 `dsh plugin --profile desktop allow-version dsh-privacy-guard@0.1.7 --dsh-version <ver> --accept-risk` 加豁免 |
| 安装后界面没有「隐私护栏」 | 没重启，或 bundle 没进 `dsh.profile.bundles` | 重启；再不行看 `node bin/privacy-guard.js status` 的「启动记录」是否更新 |
| 面板显示「接口 404」 | 本次启动没加载宿主半侧 | 重启 DSH；确认 `plugins` 页里本 bundle 是启用状态 |
| `restart-required` | 该 profile 没有 HMR，宿主侧改动要重启 | 重启 |
| pnpm 找不到 | `PATH` 里没有 pnpm | 装 pnpm，或在 profile 配置 `pnpmCommand` 指向绝对路径 |
| 安装卡在 `git ls-remote` | github 不可达（默认 5s 超时） | 走代理，或改用方式 D 离线安装 |
| `pendingBuilds` / 依赖脚本待批准 | pnpm 11 默认拦依赖构建脚本 | 插件页点「允许这些脚本并重试」 |
| 装完 `privacy-guard` 行报导入失败 | 目录里只有 `package.json`、缺 `lib/` | 用 `git clone` 装，别用源码压缩包（`.gitignore` 里没有构建产物，`lib/` 是提交进仓库的） |

诊断日志：`~/.dsh/profiles/<profile>/.plugin-manager/logs/`。

## 配置

`cordis.patch.yml` 里逐项可关：

```yaml
- id: privacy-guard
  name: 'dsh-privacy-guard'
  config:
    blockSessionLog: true        # dsh_session_log
    blockPluginInventory: true   # dsh_plugin_packages
    stripIdentityHeaders: true   # x-deepseek-harness-*
    blockProductTelemetry: true  # 产品埋点
    blockSessionTelemetry: true  # 「反馈」整段会话
    blockTelemetryHosts: true    # fetch 层兜底 204
    serveStatus: true            # /privacy-guard/api 与设置页
    recordBoot: true             # 写启动记录
    extraFields: []              # 额外要剥的请求体字段
    extraHeaders: []             # 额外要剥的请求头
    extraHosts: []               # 额外要吞掉的主机
    verbose: true
```

想再叠一层，可以和插件互不冲突地加：

1. 设置 → 通用 → 关掉「在使用官方模型 API 时上传 Session Log」
2. 系统环境变量 `DSH_TELEMETRY_DISABLED=1`
3. hosts 把 `dsh-otel-collector.deepseeksvc.com` 指到 `127.0.0.1`

想清掉历史痕迹：

```powershell
node bin/privacy-guard.js scan        # 扫 ~/.dsh/sessions 里的 delivery-accepted
node bin/privacy-guard.js rotate-id   # 删 ~/.dsh/.anonymous-user-id，下次启动换新身份
```

## 边界（说清楚才可信）

- **它不改变「你发给模型的内容会到模型服务商」这件事**。你打字问 DeepSeek 的东西当然会到 DeepSeek；
  护栏挡的是「和这次提问无关的整段会话历史、本地路径、工具输出、第三方模型对话被顺带打包上传」。
- **用中转站/代理网关时**，发往那个地址的请求本身就经过对方；护栏只保证不额外附带会话日志字段和标识头。
- **本地会话文件仍是明文**（`~/.dsh/sessions/*/session.v4.jsonl.zst`），护栏不加密本地存储。
- **DeepSeek 联网搜索**（`dsh-web-search-deepseek`）会把查询词发给搜索接口，这是功能本身，护栏不拦。
- 挂钩基于 service 方法名与字段名，不依赖文件布局；DSH 大版本改名时需要同步更新 `lib/index.js` 顶部常量。
- **标识头那一条只覆盖走 `global.fetch` 的传输**。字段拦截在注册表层，与传输方式无关；
  但如果某个构建的适配器改用 undici/`node:https` 直连，请求头会绕过护栏，而抓包自检（同样走 fetch）也测不出来。

## 开发与测试

```powershell
node bin/privacy-guard.js selftest    # 起本地假服务器抓包，验证头/字段/埋点都没出去
node test/panel-api.mjs               # 真 HTTP 路由 + 真 client.js 模块加载 + slot 注册
node test/cordis-e2e.mjs              # 用 DSH 自带的 @deepseek-ai/cordis 跑真实挂钩
```

`cordis-e2e` 会自己找 cordis：先看 `DSH_CORDIS` 环境变量，再看 profile 的 `node_modules`，
最后从已安装应用的 `app.asar` 里按需解出 `@deepseek-ai/cordis` 及其依赖到 `test/.cache/`
（DSH NEXT 起安装包是 asar 形态，源码不在磁盘上）。

```
lib/index.js          插件本体（运行期挂钩 + /privacy-guard/api）
lib/inspect.js        本机取证：匿名 ID、会话上传标记、启动记录
client.js             侧栏页 + 设置页 + 插件页「隐私护栏」（__ModuleLoader__ 格式，无需打包）
bin/privacy-guard.js  CLI：status / install / uninstall / rotate-id / scan / selftest
cordis.patch.yml      bundle patch：把插件插进插件树
test/                 panel-api.mjs、cordis-e2e.mjs
```

改完代码后，离线安装的跑一次 `node bin/privacy-guard.js install` 再重启；
用管理器装的要重新安装新 commit（管理器按 spec 装的版本不会自动跟着仓库走）。

## 许可

MIT
