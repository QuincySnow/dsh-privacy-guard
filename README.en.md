# dsh-privacy-guard

[中文](README.md) · English

A privacy guard plugin for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (DSH).
**No repacking, no asar patching, no edits to shipped sources** — everything is a runtime hook that closes
four outbound channels: the session-log field, the plugin inventory field, the fixed identity headers, and
OTLP analytics — and then shows verifiable live state in the UI.

```
model request ──► dsh_session_log          stripped
              ──► dsh_plugin_packages      stripped
              ──► x-deepseek-harness-*     stripped
analytics     ──► dsh-otel-collector.deepseeksvc.com  answered 204 locally, no socket
"feedback"    ──► full-session upload      reporter neutralized
```

- Targets: DSH `0.2.2-rc.1` ~ `0.2.x` (desktop / web profiles)
- Requires: Node ≥ 22, pnpm (the DSH plugin manager needs it — see below)
- License: MIT

### Supported distributions

Both distributions take the same plugin: the hooks bind to service and field names, not to how the app is packaged.

| Distribution | Version | Notes |
|---|---|---|
| [deepseek-ai/deepseek-harness](https://github.com/deepseek-ai/deepseek-harness) | `0.2.2-rc.1` ~ `0.2.x` | upstream; sources on disk (`resources/app/dsh/node_modules`) |
| [anywhere-labs/dsh-desktop](https://github.com/anywhere-labs/dsh-desktop) | `2.0.x` (verified `2.0.24-next`) | desktop redistribution; ships upstream `@deepseek-ai/* 0.2.2-rc.5` inside `app.asar` |

Two differences worth knowing:

- **dsh-desktop already disables product analytics** (its `cordis.patch.yml` sets
  `desktop-product-telemetry` and `product-analytics` to `disabled: true`), but it does **not** disable
  `dsh_session_log` — so this plugin is still needed there.
- dsh-desktop versions are `2.0.x`; `engines.dsh` and `dsh.compatibility.dsh` are declared as
  `>=0.2.2-rc.1 <0.3.0 || >=2.0.0-0 <3.0.0`, so both are installable.

---

## Contents

- [What it blocks, and the evidence](#what-it-blocks-and-the-evidence)
- [How the UI proves it](#how-the-ui-proves-it)
- [Install](#install)
- [Verify after install](#verify-after-install)
- [Uninstall](#uninstall)
- [Troubleshooting](#troubleshooting)
- [Configuration](#configuration)
- [Limits](#limits)
- [Development and tests](#development-and-tests)

---

## What it blocks, and the evidence

| # | Channel | Fires when | What the guard does | Source (0.2.2-rc.5) |
|---|---------|-----------|---------------------|----------------------|
| 1 | `dsh_session_log` body field | every official DeepSeek request | removes the provider from the field registry, refuses re-registration, and filters `prepare()` as a backstop | `dsh-session-log-deepseek/src/index.ts` |
| 2 | `dsh_plugin_packages` body field | every official DeepSeek request | same registry hook | `dsh-plugin-package-inventory-deepseek/src/index.ts` |
| 3 | `x-deepseek-harness-user-id`, `-session-id`, `-compact` headers | every official DeepSeek request | intercepts `globalThis.fetch` and deletes them by name | `dsh-llm-deepseek/src/adapter.ts:150-152` |
| 4 | Product analytics (messages, model switches, CPU/memory/OS version…) | on by default, no UI switch | `productTelemetry.emit` no-op + `ctx.otel.createEventReporter` returns an inert reporter | `dsh-host-product-telemetry-otel/src/index.ts` |
| 5 | "Feedback" = whole-session upload | one feedback click | session reporter's `reportSessionLog` / `shutdown` neutralized | `dsh-session-telemetry-otel/src/index.ts` |
| 6 | Backstop: telemetry host | any fetch-based sender | host matched → `204`, no connection | — |

Removed fields never fire their `accept` callback, so no false "uploaded" watermark is written locally.
A `delivery-accepted` event can only exist from before the guard was installed.

> **Settings → General → "Upload Session Log when using the official model API" needs no attention.**
> That switch only decides whether the built-in plugin builds the `dsh_session_log` field (the check lives
> inside its `prepare()`); the guard removes that field's provider from the registry, so `prepare()` never
> reaches that branch. The field is never produced with the switch on or off — leave it as it is.

## How the UI proves it

After install and restart, four entry points share the same host state:

| Entry | Where |
|---|---|
| **Left sidebar → Privacy guard** (shield icon) | standalone page, same seat as Purge (`sidebar.panellist` + `main`) |
| Settings → **Privacy guard** | navigation item #22, full page |
| Settings → Plugins → this bundle's card | one-line summary + full page when expanded |
| Settings → Plugins → the `privacy-guard` row | row-level configure entry |

The panel gives **four layers of evidence**, not a single "enabled" badge:

1. **Status banner**: `All 6 channels closed` / `N channel(s) still open`. The verdict reads live objects in the
   host process — whether `dsh_session_log` is still in the registry `providers` Map, whether
   `globalThis.fetch` is intercepted, whether `otel.createEventReporter` returns an inert reporter.
   It **never reads configuration**: `enabled: false` in a config file does not prove the channel is closed at runtime.
2. **Six channel rows**: status tag + what that channel actually carries + the current evidence.
3. **Capture self-test** (button): spins up a real `127.0.0.1` server inside the host process, sends a request
   carrying `x-deepseek-harness-user-id` and `dsh_session_log`, and prints **what the server actually received**
   (headers and body fields verbatim). This is the only proof that what leaves right now is stripped, not an inference.
4. **Local traces**: this run's boot record (pid + load time), the fixed anonymous id (masked), and a scan for
   historical `delivery-accepted` markers.

The counters at the bottom (requests through the guard / bodies with fields stripped / identity headers stripped /
telemetry calls blocked / analytics events dropped) accumulate at runtime.

When the endpoint is missing (plugin not loaded in this run) the panel does not pretend to be healthy — it says
"The guard did not load in this run (endpoint 404). Restart DSH to see live state here."

The banner carries a **Verified / Unverified** chip: it only turns *Verified* after a capture self-test has actually
run and passed **in this process**. Unverified channels are still shown, but those verdicts are inferred from live
objects; one click makes them measured. The verdicts also avoid "I set a marker" as evidence: when a service
exists, the status only counts as closed if the **replaced function** is what is actually mounted — a renamed
method reports open instead of a fake green.

There is also a **Recent real outbound requests** card: every real request passing the guard is recorded (host,
path, whether blocked fields appeared, how many identity headers were removed) — last 20 only, never the body or
query string, and the panel's own polling does not take a slot. Tags are `Clean` / `Fields stripped` / `Blocked`.
That is evidence from real traffic, not the synthetic self-test. Conversely: **a request missing from the journal
did not go through `global.fetch`** — which is exactly where these hooks do not reach.

```
Privacy guard
┌ ● All 6 channels closed                       guarding since 2026/11/30 15:20:03 ┐
└─────────────────────────────────────────────────────────────────────────────────┘
[Refresh]  [Run capture self-test]
[Closed] session-log field dsh_session_log        provider removed from the registry
[Closed] plugin inventory dsh_plugin_packages     provider removed from the registry
[Closed] identity headers x-deepseek-harness-*    fetch intercepted, deleted on match
[Closed] product analytics OTLP                   sink replaced with an inert reporter
[Closed] "feedback" full-session upload           session reporter neutralized
[Closed] telemetry host backstop                  answered locally
```

## Install

### Prerequisites

| Item | Requirement | How to check |
|---|---|---|
| DSH | `0.2.2-rc.1` ~ `0.2.x` (older builds lack the request-extension registry this plugin hooks) | Settings → General, or the first line of the boot log |
| Node | ≥ 22 (the bundled host runtime is fine) | — |
| pnpm | the plugin manager installs through it; when it is not on `PATH`, set `pnpmCommand` in the profile | `pnpm -v` |
| Network | a git install needs github.com; the manager probes with `git ls-remote`, 5 s timeout by default | `git ls-remote https://github.com/QuincySnow/dsh-privacy-guard` |

> This is a **bundle** (it declares `dsh.bundle.patch`), not an ordinary dependency. A bare `pnpm add` without
> bundle registration will not load it — use one of the entry points below instead of writing `node_modules` by hand.

### Option A: the Plugins page (recommended)

1. Sidebar → **Plugins** → install box, paste:

   ```
   github:QuincySnow/dsh-privacy-guard#v0.1.5
   ```

   `#v0.1.5` is a pinned tag, so you get exactly that code. To follow the latest commit, use a full 40-char SHA:

   ```powershell
   git ls-remote https://github.com/QuincySnow/dsh-privacy-guard HEAD   # first column
   ```

   **Pinning a tag or commit is the documented practice**: a branch spec installs, but the manager offers no
   update entry for it, and an upstream force-push silently changes what you run. Note that the manager only
   offers updates for git dependencies pinned to a full commit; with a tag, reinstall the new tag to upgrade.

2. The manager then runs `git ls-remote`, `pnpm add` inside the profile, verifies the package really declares a
   bundle patch, appends it to `dsh.profile.bundles`, and tries a hot load. On failure it rolls back
   `package.json` and `pnpm-lock.yaml`, so you never end up half-installed.
3. Once the card appears, **restart DSH** (without HMR the host half only takes effect on boot).

### Option B: let the agent install it

Say "install `github:QuincySnow/dsh-privacy-guard#v0.1.5`" in a conversation; the agent uses the
`plugin_manager` tool's `install_bundle` and runs the same pipeline (the tool is enabled in the standard and
Creator presets). It requires `danger-full-access` or a per-call approval; approving does not change the
session's permission mode.

### Option C: CLI

```powershell
# shares the profile write lock and pnpm with the plugin manager
dsh plugin --profile desktop add github:QuincySnow/dsh-privacy-guard#v0.1.5
```

The host still needs a restart afterwards (`restart-required`).

### Option D: offline / development (no network)

The repo ships an installer that copies the plugin into the current profile and registers both the bundle and a
`file:` dependency — for air-gapped machines or when you are editing the code:

```powershell
git clone https://github.com/QuincySnow/dsh-privacy-guard
cd dsh-privacy-guard
node bin/privacy-guard.js install     # copy into the profile + register bundle + register file: dependency
node bin/privacy-guard.js status      # inspect install state
```

The `file:` dependency matters: without it the plugin manager's next `pnpm install` treats the directory as an
extraneous package and removes it, leaving the bundle pointing at a package that no longer exists — and the next
boot fails to resolve it.

### Verify after install

```powershell
node bin/privacy-guard.js status      # install path / boot record / anonymous id / past upload markers
node bin/privacy-guard.js selftest    # real capture self-test (no restart needed, same stripping code)
```

After the restart, check the sidebar **Privacy guard** page or Settings → Privacy guard: the banner should be
green and *Run capture self-test* should pass all three checks. You can also hit the endpoint directly:

```powershell
curl http://127.0.0.1:<GUI port>/privacy-guard/api
```

It returns the six channels as JSON; only `summary.allBlocked === true` means everything is closed.

## Uninstall

UI: Settings → Plugins → this bundle's card → Remove (the manager runs `pnpm remove` and drops the bundle entry).

CLI:

```powershell
dsh plugin --profile desktop remove dsh-privacy-guard
```

Offline installs use the bundled script:

```powershell
node bin/privacy-guard.js uninstall
```

Restart DSH to return to the original behavior.

## Troubleshooting

| Symptom / code | Cause | Fix |
|---|---|---|
| `not-bundle` | the installed package declares no `dsh.bundle.patch` | make sure you install this repo's root (`package.json` has `dsh.bundle`), not a subdirectory or a fork that dropped the field |
| `incompatible-version` | the package's `engines.dsh` / DSH peer rejects the running DSH | upgrade/downgrade DSH, or (knowing the risk) grant an exemption with `dsh plugin --profile desktop allow-version dsh-privacy-guard@0.1.5 --dsh-version <ver> --accept-risk` |
| No "Privacy guard" after install | no restart, or the bundle never reached `dsh.profile.bundles` | restart; then check whether the boot record in `node bin/privacy-guard.js status` moved |
| Panel says "endpoint 404" | the host half did not load in this run | restart DSH; confirm the bundle is enabled on the Plugins page |
| `restart-required` | this profile has no HMR, host changes need a restart | restart |
| pnpm not found | pnpm is not on `PATH` | install pnpm, or set `pnpmCommand` to an absolute path in the profile |
| Install hangs at `git ls-remote` | github unreachable (5 s default timeout) | use a proxy, or switch to Option D (offline) |
| `pendingBuilds` / dependency scripts pending approval | pnpm 11 blocks dependency build scripts by default | click "Allow these scripts and retry" on the Plugins page |
| The `privacy-guard` row fails to import after install | the directory only has `package.json`, no `lib/` | install via `git clone`, not a source archive (there is no build step — `lib/` is committed) |

Diagnostic logs: `~/.dsh/profiles/<profile>/.plugin-manager/logs/`.

## Configuration

Every channel can be switched off in `cordis.patch.yml`:

```yaml
- id: privacy-guard
  name: 'dsh-privacy-guard'
  config:
    blockSessionLog: true        # dsh_session_log
    blockPluginInventory: true   # dsh_plugin_packages
    stripIdentityHeaders: true   # x-deepseek-harness-*
    blockProductTelemetry: true  # product analytics
    blockSessionTelemetry: true  # "feedback" full-session upload
    blockTelemetryHosts: true    # fetch-level 204 backstop
    serveStatus: true            # /privacy-guard/api and the UI
    recordBoot: true             # write the boot record
    extraFields: []              # extra body fields to strip
    extraHeaders: []             # extra headers to strip
    extraHosts: []               # extra hosts to answer locally
    verbose: true
```

Extra layers that do not conflict with the plugin:

1. Settings → General → turn off "Upload Session Log when using the official model API"
2. System environment variable `DSH_TELEMETRY_DISABLED=1`
3. Point `dsh-otel-collector.deepseeksvc.com` at `127.0.0.1` in hosts

To clean up past traces:

```powershell
node bin/privacy-guard.js scan        # find delivery-accepted markers under ~/.dsh/sessions
node bin/privacy-guard.js rotate-id   # drop ~/.dsh/.anonymous-user-id; a new identity is minted next launch
```

## Limits

- **It does not change the fact that what you send to a model reaches that provider.** What you type to DeepSeek
  still goes to DeepSeek; the guard stops *unrelated* session history, local paths, tool output and
  third-party-model transcripts from being packaged along with it.
- **With a relay/gateway**, the request itself still passes through the operator; the guard only guarantees that
  the session-log field and identity headers are not attached.
- **Local session files stay plaintext** (`~/.dsh/sessions/*/session.v4.jsonl.zst`); the guard does not encrypt
  local storage.
- **DeepSeek web search** (`dsh-web-search-deepseek`) sends your query by design; that is the feature itself.
- Hooks bind to service method names and field names, not file layout; a DSH major rename needs the constants at
  the top of `lib/index.js` updated.

## Development and tests

```powershell
node bin/privacy-guard.js selftest    # local fake server: proves headers/fields/telemetry never leave
node test/panel-api.mjs               # real HTTP route + real client.js module load + slot registration
node test/cordis-e2e.mjs              # runs the hooks against DSH's own @deepseek-ai/cordis
```

```
lib/index.js          the plugin (runtime hooks + /privacy-guard/api)
lib/inspect.js        local forensics: anonymous id, session upload markers, boot record
client.js             sidebar page + settings page + plugin page (__ModuleLoader__ format, no bundler)
bin/privacy-guard.js  CLI: status / install / uninstall / rotate-id / scan / selftest
cordis.patch.yml      bundle patch: inserts the plugin into the plugin tree
test/                 panel-api.mjs, cordis-e2e.mjs
```

After editing code, offline installs need `node bin/privacy-guard.js install` plus a restart; manager installs
need a reinstall of the new commit (a spec-pinned install does not track the repository).

## License

MIT
