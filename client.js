// dsh-privacy-guard — 浏览器半侧：设置页「隐私护栏」
// 手写模块加载格式，无需打包：window.__ModuleLoader__.load({ id, factory })
window.__ModuleLoader__.load({id:"dsh-privacy-guard",factory:(require)=>{
var module={exports:{}};var exports=module.exports;
const React = require("react");
const h = React.createElement;
const MODULE_URL = typeof document !== "undefined" && document.currentScript ? document.currentScript.src : undefined;

/** 把相对路径解析到宿主 HTTP 根（插件 bundle 位于 /plugins/<pkg>/client.js）。 */
function apiUrl(path) {
  try {
    const page = new URL(window.location.href || window.location.origin + "/");
    const moduleUrl = new URL(MODULE_URL || page.href, page);
    let base;
    const marker = moduleUrl.pathname.indexOf("/plugins/");
    if (moduleUrl.origin === page.origin && marker >= 0) {
      base = new URL(moduleUrl.pathname.slice(0, marker + 1), page);
    } else {
      base = new URL(page.href);
      if (!base.pathname.endsWith("/")) base.pathname += "/";
    }
    base.search = "";
    base.hash = "";
    return new URL(path.replace(/^\//, ""), base).toString();
  } catch {
    return path;
  }
}

const NS = "privacy-guard";

const zh = {
  nav: "隐私护栏",
  title: "隐私护栏",
  subtitle: "四条外发通道的运行期状态，直接读宿主内存里的真实对象，不看配置写了什么。",
  allBlocked: "全部 {n} 条通道已关闭",
  someOpen: "有 {n} 条通道仍在放行",
  loading: "正在读取宿主状态…",
  unreachable: "读不到宿主状态：{reason}。插件需要重启 DSH 后才会挂上接口。",
  notLoaded: "护栏没有在这次启动里加载（接口 404）。重启 DSH 后本页才会显示实时状态。",
  retry: "重试",
  refresh: "刷新",
  selftest: "运行抓包自检",
  scanning: "扫描中…",
  scan: "扫描历史上传痕迹",
  channels: "通道",
  verified: "已实测",
  notVerified: "未实测 · 点自检",
  journalTitle: "最近的真实出站请求（{n} 条）",
  journalClean: "干净",
  journalScrubbed: "剥离字段",
  journalBlocked: "已拦",
  journalDetail: "剥离字段 {fields} 个 · 标识头 {headers} 个",
  journalNote: "只记主机、路径、是否出现被拦字段、删了几个请求头——不记正文。这是真实流量，不是自检。",
  notApplicable: "不适用",
  switchNote: "设置 → 通用 →「在使用官方模型 API 时上传 Session Log」不用管：开关只决定内置插件要不要生成这个字段，而该字段的 provider 已被移出注册表——开着也不会产生、不会上传。",
  blocked: "已关闭",
  open: "未关闭",
  counters: "本次启动的拦截计数",
  requests: "经过护栏的请求",
  bodies: "剥离字段的请求体",
  headers: "剥离的标识头",
  blockedHosts: "拦下的埋点请求",
  telemetry: "丢弃的埋点事件",
  lastSelftest: "最近一次自检",
  selftestPassed: "自检通过：宿主发出的一切都已被剥离",
  selftestFailed: "自检未通过，见下方明细",
  runSelftest: "运行",
  seenTitle: "服务端实际收到的内容",
  seenHeaders: "请求头",
  seenFields: "请求体字段",
  localTitle: "本机痕迹",
  boot: "本次启动",
  anonymousId: "固定匿名 ID",
  idPresent: "仍在（{masked}）—— 请求头已剥离，值不会外发",
  idAbsent: "无",
  idHint: "要换新身份：node bin/privacy-guard.js rotate-id",
  sessionsTitle: "本地会话上传标记",
  sessionsNone: "未发现 delivery-accepted 标记",
  sessionsFound: "{n} 个会话带上传成功标记（扫描了 {scanned} 个文件）",
  scanHint: "标记只在护栏装好之前产生；新会话不会再写。",
  never: "还没运行过",
  note: "被剥离的字段不会触发上传回执，本地不会留下假的「已上传」记录。",
  since: "接管于 {time}",
  bootLine: "宿主进程 {pid} · 加载于 {time}",
  bootMissing: "没有启动记录：本次启动未加载护栏",
  summaryError: "状态未知（护栏未在本次启动加载）",
};

const en = {
  nav: "Privacy guard",
  title: "Privacy guard",
  subtitle: "Live state of four outbound channels, read from the host's real objects rather than from configuration.",
  allBlocked: "All {n} channels closed",
  someOpen: "{n} channel(s) still open",
  loading: "Reading host state…",
  unreachable: "Cannot read host state: {reason}. The plugin serves this endpoint after DSH restarts.",
  notLoaded: "The guard did not load in this run (endpoint 404). Restart DSH to see live state here.",
  retry: "Retry",
  refresh: "Refresh",
  selftest: "Run capture self-test",
  scanning: "Scanning…",
  scan: "Scan past uploads",
  channels: "Channels",
  verified: "Verified",
  notVerified: "Unverified · run self-test",
  journalTitle: "Recent real outbound requests ({n})",
  journalClean: "Clean",
  journalScrubbed: "Fields stripped",
  journalBlocked: "Blocked",
  journalDetail: "{fields} field(s) stripped · {headers} header(s) stripped",
  journalNote: "Records host, path, whether blocked fields appeared, and how many headers were removed — never the body. Real traffic, not the self-test.",
  notApplicable: "N/A",
  switchNote: "No need to touch Settings → General → \"Upload Session Log when using the official model API\": the switch only decides whether the built-in plugin builds that field, and its provider is already out of the registry — nothing is produced or uploaded either way.",
  blocked: "Closed",
  open: "Open",
  counters: "Interceptions since this launch",
  requests: "Requests through the guard",
  bodies: "Bodies with fields stripped",
  headers: "Identity headers stripped",
  blockedHosts: "Telemetry calls blocked",
  telemetry: "Analytics events dropped",
  lastSelftest: "Last self-test",
  selftestPassed: "Self-test passed: everything the host sent was stripped",
  selftestFailed: "Self-test failed — see details",
  runSelftest: "Run",
  seenTitle: "What the server actually received",
  seenHeaders: "Headers",
  seenFields: "Body fields",
  localTitle: "Local traces",
  boot: "This run",
  anonymousId: "Fixed anonymous id",
  idPresent: "Still present ({masked}) — stripped from request headers, never sent",
  idAbsent: "None",
  idHint: "To rotate: node bin/privacy-guard.js rotate-id",
  sessionsTitle: "Local upload markers",
  sessionsNone: "No delivery-accepted marker found",
  sessionsFound: "{n} session(s) carry an upload marker ({scanned} files scanned)",
  scanHint: "Markers predate the guard; new sessions stop writing them.",
  never: "Not run yet",
  note: "Stripped fields never fire their upload receipt, so no false \"uploaded\" record is written locally.",
  since: "Guarding since {time}",
  bootLine: "Host process {pid} · loaded {time}",
  bootMissing: "No boot record: the guard did not load in this run",
  summaryError: "State unknown (guard not loaded in this run)",
};

const css = `
.pg-root{display:flex;flex-direction:column;gap:20px;font-size:13px;line-height:1.55;color:var(--dsw-alias-label-primary)}
.pg-head{display:flex;flex-direction:column;gap:6px}
.pg-title{margin:0;font-size:15px;font-weight:600;line-height:22px}
.pg-sub{margin:0;color:var(--dsw-alias-label-secondary);font-size:12px}
.pg-banner{display:flex;align-items:center;gap:10px;border-radius:10px;padding:12px 14px;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-module-platform)}
.pg-banner.ok{border-color:color-mix(in srgb,var(--dsw-alias-state-success-primary,#2e9e5b) 45%,transparent)}
.pg-banner.bad{border-color:color-mix(in srgb,var(--dsw-alias-state-error-primary,#d64545) 55%,transparent)}
.pg-dot{width:9px;height:9px;border-radius:50%;flex:none}
.pg-dot.ok{background:var(--dsw-alias-state-success-primary,#2e9e5b)}
.pg-dot.bad{background:var(--dsw-alias-state-error-primary,#d64545)}
.pg-banner-text{font-weight:600}
.pg-banner-time{margin-left:auto;color:var(--dsw-alias-label-tertiary);font-size:11px}
.pg-actions{display:flex;flex-wrap:wrap;gap:8px}
.pg-btn{appearance:none;border:1px solid var(--dsw-alias-border-l4);background:var(--dsw-alias-bg-layer-3);color:var(--dsw-alias-label-primary);border-radius:8px;padding:6px 12px;font:inherit;font-size:12px;cursor:pointer}
.pg-btn:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}
.pg-btn:disabled{opacity:.55;cursor:default}
.pg-btn.primary{border-color:var(--dsw-alias-state-business-primary);color:var(--dsw-alias-state-business-primary)}
.pg-card{border:1px solid var(--dsw-alias-border-l2);border-radius:10px;background:var(--dsw-alias-bg-module-platform);overflow:hidden}
.pg-card-head{padding:10px 14px;border-bottom:1px solid var(--dsw-alias-border-l2);font-weight:600;font-size:12px;color:var(--dsw-alias-label-secondary)}
.pg-row{display:flex;gap:10px;padding:10px 14px;align-items:flex-start}
.pg-row+.pg-row{border-top:1px solid var(--dsw-alias-border-l2)}
.pg-row-main{flex:1;min-width:0}
.pg-row-title{display:flex;align-items:center;gap:8px;font-weight:500}
.pg-row-detail{color:var(--dsw-alias-label-tertiary);font-size:12px;margin-top:2px}
.pg-row-evidence{font-size:12px;margin-top:4px;color:var(--dsw-alias-label-secondary)}
.pg-tag{flex:none;border-radius:999px;padding:1px 8px;font-size:11px;border:1px solid transparent}
.pg-tag.ok{color:var(--dsw-alias-state-success-primary,#2e9e5b);border-color:color-mix(in srgb,var(--dsw-alias-state-success-primary,#2e9e5b) 40%,transparent)}
.pg-tag.bad{color:var(--dsw-alias-state-error-primary,#d64545);border-color:color-mix(in srgb,var(--dsw-alias-state-error-primary,#d64545) 45%,transparent)}
.pg-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(132px,1fr));gap:1px;background:var(--dsw-alias-border-l2)}
.pg-cell{background:var(--dsw-alias-bg-module-platform);padding:10px 14px}
.pg-cell-v{font-size:16px;font-weight:600;font-variant-numeric:tabular-nums}
.pg-cell-k{color:var(--dsw-alias-label-tertiary);font-size:11px;margin-top:2px}
.pg-check{display:flex;gap:8px;padding:8px 14px;align-items:flex-start}
.pg-check+.pg-check{border-top:1px solid var(--dsw-alias-border-l2)}
.pg-mark{flex:none;font-weight:700}
.pg-mark.ok{color:var(--dsw-alias-state-success-primary,#2e9e5b)}
.pg-mark.bad{color:var(--dsw-alias-state-error-primary,#d64545)}
.pg-pre{margin:0;padding:10px 14px;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11px;line-height:1.5;white-space:pre-wrap;word-break:break-all;color:var(--dsw-alias-label-secondary);background:var(--dsw-alias-bg-layer-3);border-top:1px solid var(--dsw-alias-border-l2)}
.pg-note{color:var(--dsw-alias-label-tertiary);font-size:11px}
.pg-err{color:var(--dsw-alias-state-error-primary,#d64545);font-size:12px}
.pg-switch-note{padding:9px 14px;border-bottom:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-3);color:var(--dsw-alias-label-secondary);font-size:12px;line-height:1.5}
.pg-page{box-sizing:border-box;width:100%;min-width:0;height:100%;min-height:0;overflow:auto;padding:20px clamp(12px,3%,32px) 32px;color:var(--dsw-alias-label-primary);font:inherit;font-size:var(--dsh-content-font-size,14px);line-height:1.55}
.pg-page *,.pg-page *::before,.pg-page *::after{box-sizing:border-box}
.pg-page-head{display:flex;align-items:center;gap:12px;min-width:0;margin-bottom:18px}
.pg-page-glyph{display:inline-flex;align-items:center;justify-content:center;width:34px;height:34px;border-radius:10px;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-3);color:var(--dsw-alias-state-business-primary,#4d6bfe);flex:none}
.pg-page-title{min-width:0}
.pg-page-title h1{margin:0;font-size:1.3em;font-weight:600;letter-spacing:.01em}
.pg-page-title p{margin:2px 0 0;color:var(--dsw-alias-label-secondary);font-size:12px}
.pg-page-ver{margin-left:8px;padding:1px 7px;border-radius:999px;border:1px solid var(--dsw-alias-border-l2);color:var(--dsw-alias-label-tertiary);font-size:11px;white-space:nowrap}
.pg-page-grid{display:grid;grid-template-columns:minmax(0,1.15fr) minmax(0,1fr);gap:16px;align-items:start}
@media (max-width:900px){.pg-page-grid{grid-template-columns:minmax(0,1fr)}}
.pg-col{display:flex;flex-direction:column;gap:16px;min-width:0}
`;

if (typeof document !== "undefined" && document.querySelector('style[data-plugin-css="dsh-privacy-guard/panel"]') === null) {
  const tag = document.createElement("style");
  tag.dataset.plugin = "dsh-privacy-guard";
  tag.dataset.pluginCss = "dsh-privacy-guard/panel";
  tag.textContent = css;
  document.head.appendChild(tag);
}

/** 读一次宿主状态。 */
async function readStatus() {
  const response = await fetch(apiUrl("/privacy-guard/api"), { headers: { accept: "application/json" }, cache: "no-store" });
  if (!response.ok) {
    const error = new Error(`HTTP ${response.status}`);
    error.status = response.status;
    throw error;
  }
  const payload = await response.json();
  if (!payload || payload.ok !== true) throw new Error((payload && payload.error) || "bad payload");
  return payload.status;
}

/** 触发一次动作（selftest / scan）。 */
async function postAction(action) {
  const response = await fetch(apiUrl("/privacy-guard/api"), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ action }),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const payload = await response.json();
  if (!payload || payload.ok !== true) throw new Error((payload && payload.error) || "bad payload");
  return payload.result;
}

function Banner({ status, t }) {
  const summary = status.summary || { blocked: 0, total: 0, allBlocked: false };
  const ok = summary.allBlocked === true;
  return h("div", { className: `pg-banner ${ok ? "ok" : "bad"}` },
    h("span", { className: `pg-dot ${ok ? "ok" : "bad"}` }),
    h("span", { className: "pg-banner-text" }, ok ? t("allBlocked", { n: summary.total }) : t("someOpen", { n: summary.total - summary.blocked })),
    h("span", { className: `pg-tag ${status.verified ? "ok" : "warn"}` }, status.verified ? t("verified") : t("notVerified")),
    status.since ? h("span", { className: "pg-banner-time" }, t("since", { time: new Date(status.since).toLocaleString() })) : null,
  );
}

function ChannelRow({ channel, t }) {
  const notApplicable = channel.applicable === false;
  const tagClass = notApplicable ? "warn" : (channel.blocked ? "ok" : "bad");
  const tagText = notApplicable ? t("notApplicable") : (channel.blocked ? t("blocked") : t("open"));
  return h("div", { className: "pg-row" },
    h("span", { className: `pg-tag ${tagClass}` }, tagText),
    h("div", { className: "pg-row-main" },
      h("div", { className: "pg-row-title" }, channel.title),
      h("div", { className: "pg-row-detail" }, channel.detail),
      h("div", { className: "pg-row-evidence" }, channel.evidence),
      channel.hint ? h("div", { className: "pg-note" }, channel.hint) : null,
    ),
  );
}

/** 通道卡：会话日志那条被关掉时，顶部直说「设置里那个开关不用管」。 */
function ChannelsCard({ status, t }) {
  const switchHandled = status.channels.some((channel) => channel.id === "session-log" && channel.blocked && channel.applicable !== false);
  return h("div", { className: "pg-card" },
    h("div", { className: "pg-card-head" }, t("channels")),
    switchHandled
      ? h("div", { className: "pg-switch-note" }, t("switchNote"))
      : null,
    status.channels.map((channel) => h(ChannelRow, { key: channel.id, channel, t })),
  );
}

function Counters({ counters, t }) {
  const cells = [
    [counters.requests, t("requests")],
    [counters.bodies, t("bodies")],
    [counters.headerHits, t("headers")],
    [counters.blocked, t("blockedHosts")],
    [counters.telemetryDropped, t("telemetry")],
  ];
  return h("div", { className: "pg-card" },
    h("div", { className: "pg-card-head" }, t("counters")),
    h("div", { className: "pg-grid" }, cells.map(([value, label], index) =>
      h("div", { className: "pg-cell", key: index },
        h("div", { className: "pg-cell-v" }, String(value ?? 0)),
        h("div", { className: "pg-cell-k" }, label),
      ))),
  );
}

function SelftestCard({ result, t, busy, onRun }) {
  return h("div", { className: "pg-card" },
    h("div", { className: "pg-card-head" }, t("lastSelftest")),
    h("div", { className: "pg-row" },
      h("div", { className: "pg-row-main" },
        h("div", { className: "pg-row-title" }, result === null || result === undefined
          ? t("never")
          : (result.passed ? t("selftestPassed") : t("selftestFailed"))),
        result ? h("div", { className: "pg-row-detail" }, new Date(result.at).toLocaleString()) : null,
      ),
      h("button", { className: "pg-btn primary", type: "button", disabled: busy, onClick: onRun }, t("runSelftest")),
    ),
    result ? result.checks.map((check) => h("div", { className: "pg-check", key: check.id },
      h("span", { className: `pg-mark ${check.passed ? "ok" : "bad"}` }, check.passed ? "✓" : "✗"),
      h("div", { className: "pg-row-main" },
        h("div", null, check.title),
        h("div", { className: "pg-row-detail" }, check.detail),
      ),
    )) : null,
    result ? h("div", { className: "pg-card-head" }, t("seenTitle")) : null,
    result ? h("pre", { className: "pg-pre" }, `${t("seenHeaders")}: ${JSON.stringify(result.seen.headers, null, 1)}\n\n${t("seenFields")}: ${result.seen.fields.join(", ") || "(empty)"}`) : null,
  );
}

function LocalCard({ status, scan, t, busy, onScan }) {
  const id = (status.local && status.local.anonymousId) || { present: false };
  const boot = status.local && status.local.boot;
  const hits = scan ? scan.hits || [] : null;
  return h("div", { className: "pg-card" },
    h("div", { className: "pg-card-head" }, t("localTitle")),
    h("div", { className: "pg-row" },
      h("div", { className: "pg-row-main" },
        h("div", { className: "pg-row-title" }, t("boot")),
        h("div", { className: "pg-row-detail" }, boot
          ? t("bootLine", { pid: boot.pid ?? "?", time: new Date(boot.at).toLocaleString() })
          : t("bootMissing")),
      ),
    ),
    h("div", { className: "pg-row" },
      h("div", { className: "pg-row-main" },
        h("div", { className: "pg-row-title" }, t("anonymousId")),
        h("div", { className: "pg-row-detail" }, id.present ? t("idPresent", { masked: id.masked || "?" }) : t("idAbsent")),
        h("div", { className: "pg-note" }, t("idHint")),
      ),
    ),
    h("div", { className: "pg-row" },
      h("div", { className: "pg-row-main" },
        h("div", { className: "pg-row-title" }, t("sessionsTitle")),
        h("div", { className: "pg-row-detail" },
          hits === null ? t("scanHint")
            : hits.length === 0 ? t("sessionsNone")
              : t("sessionsFound", { n: hits.length, scanned: scan.scanned })),
        hits !== null && hits.length > 0
          ? h("pre", { className: "pg-pre" }, hits.map((hit) => `${hit.count} × ${hit.file}`).join("\n"))
          : null,
      ),
      h("button", { className: "pg-btn", type: "button", disabled: busy, onClick: onScan }, busy ? t("scanning") : t("scan")),
    ),
  );
}

/** 宿主状态订阅：面板页、设置页、插件页共用一份。 */
function useGuard() {
  const [status, setStatus] = React.useState(null);
  const [error, setError] = React.useState(null);
  const [busy, setBusy] = React.useState(false);
  const [scan, setScan] = React.useState(null);

  const fail = (reason) => setError({
    message: String(reason && reason.message || reason),
    status: reason && reason.status,
  });

  const load = React.useCallback(() => {
    readStatus()
      .then((next) => { setStatus(next); setError(null); })
      .catch(fail);
  }, []);

  React.useEffect(() => {
    load();
    const timer = setInterval(load, 5000);
    return () => clearInterval(timer);
  }, [load]);

  const runSelftest = React.useCallback(() => {
    setBusy(true);
    postAction("selftest")
      .then((result) => { setStatus((prev) => (prev ? { ...prev, lastSelftest: result } : prev)); setError(null); })
      .catch(fail)
      .finally(() => setBusy(false));
  }, []);

  const runScan = React.useCallback(() => {
    setBusy(true);
    postAction("scan")
      .then((result) => { setScan(result); setError(null); })
      .catch(fail)
      .finally(() => setBusy(false));
  }, []);

  return { status, error, busy, scan, load, runSelftest, runScan };
}

/** 侧栏图标：盾牌 + 对勾。 */
function GuardGlyph({ size = 16 } = {}) {
  return h("svg", {
    width: size, height: size, viewBox: "0 0 24 24", fill: "none",
    stroke: "currentColor", strokeWidth: 1.8, strokeLinecap: "round", strokeLinejoin: "round",
    "aria-hidden": true, focusable: "false", style: { display: "block" },
  },
  h("path", { d: "M12 3l7 3v5.5c0 4.3-2.9 7.7-7 9.2-4.1-1.5-7-4.9-7-9.2V6l7-3z" }),
  h("path", { d: "M9 11.8l2.1 2.1L15.2 9.8" }));
}

/** 错误横幅：区分「本次启动没加载」与一般失败。 */
function ErrorBanner({ error, t, onRetry }) {
  if (error === null) return null;
  return h("div", { className: "pg-banner bad" },
    h("span", { className: "pg-dot bad" }),
    h("span", { className: "pg-banner-text" }, error.status === 404 ? t("notLoaded") : t("unreachable", { reason: error.message })),
    h("button", { className: "pg-btn", type: "button", onClick: onRetry }, t("retry")),
  );
}

/** 通道 + 计数两卡片（宽窄布局共用）。 */
function Actions({ busy, onRefresh, onSelftest, onScan, t, style }) {
  return h("div", { className: "pg-actions", style },
    h("button", { className: "pg-btn", type: "button", onClick: onRefresh }, t("refresh")),
    h("button", { className: "pg-btn primary", type: "button", disabled: busy, onClick: onSelftest }, busy ? "…" : t("selftest")),
    onScan
      ? h("button", { className: "pg-btn", type: "button", disabled: busy, onClick: onScan }, busy ? t("scanning") : t("scan"))
      : null,
  );
}

/** 真实出站请求日志：证明不是只有自检干净。 */
function JournalCard({ journal, t }) {
  if (!Array.isArray(journal) || journal.length === 0) return null;
  const rows = journal.slice(-8).reverse();
  return h("div", { className: "pg-card" },
    h("div", { className: "pg-card-head" }, t("journalTitle", { n: journal.length })),
    rows.map((entry, index) => h("div", { className: "pg-row", key: `${entry.at}-${index}` },
      h("span", { className: `pg-tag ${entry.blocked ? "ok" : entry.strippedFields > 0 ? "warn" : "ok"}` },
        entry.blocked ? t("journalBlocked") : entry.strippedFields > 0 ? t("journalScrubbed") : t("journalClean")),
      h("div", { className: "pg-row-main" },
        h("div", { className: "pg-row-title" }, `${entry.host}${entry.path}`),
        h("div", { className: "pg-row-detail" },
          `${new Date(entry.at).toLocaleTimeString()} · ${t("journalDetail", { fields: entry.strippedFields, headers: entry.strippedHeaders })}`),
      ),
    )),
    h("div", { className: "pg-note", style: { padding: "8px 14px 12px" } }, t("journalNote")),
  );
}

function Panel(props) {
  const t = typeof props.t === "function" ? props.t : (key) => key;
  const { status, error, busy, scan, load, runSelftest, runScan } = useGuard();

  // 插件管理页的卡片一行摘要。
  if (props.view === "summary") {
    if (error !== null) return h("span", null, t("summaryError"));
    if (status === null) return h("span", null, t("loading"));
    const summary = status.summary || { total: 0, blocked: 0, allBlocked: false };
    return h("span", null, summary.allBlocked
      ? t("allBlocked", { n: summary.total })
      : t("someOpen", { n: summary.total - summary.blocked }));
  }

  return h("div", { className: "pg-root" },
    h("div", { className: "pg-head" },
      h("h3", { className: "pg-title" }, t("title")),
      h("p", { className: "pg-sub" }, t("subtitle")),
    ),
    h(ErrorBanner, { error, t, onRetry: load }),
    status === null
      ? h("div", { className: "pg-note" }, t("loading"))
      : h(React.Fragment, null,
        h(Banner, { status, t }),
        h(Actions, { busy, onRefresh: load, onSelftest: runSelftest, t }),
        h(ChannelsCard, { status, t }),
        h(Counters, { counters: status.counters, t }),
        h(SelftestCard, { result: status.lastSelftest, t, busy, onRun: runSelftest }),
        h(JournalCard, { journal: status.journal, t }),
        h(LocalCard, { status, scan, t, busy, onScan: runScan }),
        h("p", { className: "pg-note" }, t("note")),
      ),
  );
}

/** 侧栏独立页（sidebar.panellist + main 槽位）。 */
function Page(props) {
  const t = typeof props.t === "function" ? props.t : (key) => key;
  const { status, error, busy, scan, load, runSelftest, runScan } = useGuard();
  return h("div", { className: "pg-page" },
    h("header", { className: "pg-page-head" },
      h("span", { className: "pg-page-glyph" }, h(GuardGlyph, { size: 20 })),
      h("div", { className: "pg-page-title" },
        h("h1", null, t("title"), h("span", { className: "pg-page-ver" }, "dsh-privacy-guard")),
        h("p", null, t("subtitle")),
      ),
    ),
    h(ErrorBanner, { error, t, onRetry: load }),
    status === null
      ? h("div", { className: "pg-note" }, t("loading"))
      : h(React.Fragment, null,
        h(Banner, { status, t }),
        h(Actions, { busy, onRefresh: load, onSelftest: runSelftest, onScan: runScan, t, style: { margin: "14px 0 16px" } }),
        h("div", { className: "pg-page-grid" },
          h("div", { className: "pg-col" },
            h(ChannelsCard, { status, t }),
            h(Counters, { counters: status.counters, t }),
            h("p", { className: "pg-note" }, t("note")),
          ),
          h("div", { className: "pg-col" },
            h(SelftestCard, { result: status.lastSelftest, t, busy, onRun: runSelftest }),
            h(JournalCard, { journal: status.journal, t }),
            h(LocalCard, { status, scan, t, busy, onScan: runScan }),
          ),
        ),
      ),
  );
}

const inject = ["slots", "locale"];

function apply(ctx) {
  ctx.effect(() => ctx.locale.register(NS, { zh, en }));
  const t = ctx.locale.bind(NS);
  const face = () => ({ t });

  // 左侧栏独立页：图标入口 + 主区域页面（key 与 panellist 的 id 相同）
  ctx.slots.inject("sidebar.panellist", () => ctx.slots.register({
    name: "sidebar.panellist",
    id: "privacy-guard",
    order: 32,
    label: () => t("nav"),
    locale: NS,
    inject: face,
  }, GuardGlyph));
  ctx.slots.inject("main", () => ctx.slots.register({
    name: "main",
    key: "privacy-guard",
    locale: NS,
    inject: face,
  }, Page));

  // 设置 → 隐私护栏（完整页）
  ctx.slots.inject("settings.section", () => ctx.slots.register({
    name: "settings.section",
    id: "privacy-guard",
    order: 22,
    label: () => t("nav"),
    locale: NS,
    inject: face,
  }, Panel));
  // 设置 → 插件 → 本 bundle 页（摘要 + 完整状态）
  ctx.slots.inject("plugins.bundle.config", () => ctx.slots.register({
    name: "plugins.bundle.config",
    key: "dsh-privacy-guard",
    locale: NS,
    inject: face,
  }, Panel));
  // 设置 → 插件 → 本 bundle 的 privacy-guard 行
  ctx.slots.inject("plugins.row.config", () => ctx.slots.register({
    name: "plugins.row.config",
    key: "dsh-privacy-guard#privacy-guard",
    locale: NS,
    inject: face,
  }, Panel));
}

exports.apply = apply;
exports.inject = inject;
return module.exports;
}});
