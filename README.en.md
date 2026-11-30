# dsh-privacy-guard

A runtime privacy guard for DeepSeek Harness (DSH). No repacking, no asar patching, no edits to shipped
sources: it hooks live services and closes four outbound channels.

```
model requests ──► dsh_session_log        stripped
               ──► dsh_plugin_packages    stripped
               ──► x-deepseek-harness-*   stripped
analytics      ──► dsh-otel-collector.deepseeksvc.com  answered 204 locally, no socket
"feedback"     ──► full-session upload     reporter neutralized
```

## What it blocks

| Channel | Where DSH does it (0.2.2-rc.5) | Guard |
|---|---|---|
| `dsh_session_log` body field on every official request | `dsh-session-log-deepseek/src/index.ts` | provider removed from the request-extension registry, re-registration refused, `prepare()` filtered |
| `dsh_plugin_packages` body field | `dsh-plugin-package-inventory-deepseek/src/index.ts` | same registry hook |
| `x-deepseek-harness-user-id`, `x-deepseek-harness-session-id`, `x-deepseek-harness-compact` | `dsh-llm-deepseek/src/adapter.ts:150-152` | `globalThis.fetch` interceptor deletes them |
| Product analytics events | `dsh-host-product-telemetry-otel`, `dsh-client-product-analytics` | `productTelemetry.emit` no-op, `otel.createEventReporter` returns an inert reporter |
| Feedback = whole-session upload | `dsh-session-telemetry-otel/src/index.ts` | session reporter `reportSessionLog` / `shutdown` no-op |
| Telemetry host, any fetch sender | — | host matched → `204`, request never leaves |

Removed fields never fire their `accept` callback, so no false `delivery-accepted` watermark is written locally.

## Install

It is a **bundle** (`dsh.bundle.patch`), so install it through the plugin manager rather than a bare `pnpm add`.

1. Sidebar → **Plugins** → install box → paste a pinned git spec:

   ```
   github:QuincySnow/dsh-privacy-guard#<commit-sha>
   ```

   The manager runs `git ls-remote`, `pnpm add`, verifies the bundle patch, appends the name to
   `dsh.profile.bundles`, and rolls `package.json` / `pnpm-lock.yaml` back if anything fails.
2. Restart DSH (the host half needs a boot unless HMR is enabled).
3. Settings → **Privacy guard**: the banner should be green, and *Run capture self-test* should pass all three checks.

Other entry points:

```powershell
# agent: plugin_manager install_bundle with the same spec
# CLI:
dsh plugin --profile desktop add github:QuincySnow/dsh-privacy-guard#<commit-sha>

# offline / development (no network, no pnpm):
node bin/privacy-guard.js install     # copy into the profile + register bundle and file: dependency
node bin/privacy-guard.js status      # install state, boot record, fixed id, past upload markers
node bin/privacy-guard.js selftest    # local HTTP capture: proves nothing leaks
node bin/privacy-guard.js uninstall
node bin/privacy-guard.js rotate-id   # drop ~/.dsh/.anonymous-user-id
node bin/privacy-guard.js scan        # find delivery-accepted markers in ~/.dsh/sessions
```

Restart DSH afterwards; the host log shows `privacy-guard: 已接管外发通道 …`.

`node test/cordis-e2e.mjs` runs the same hooks against DSH's own `@deepseek-ai/cordis`,
`node test/panel-api.mjs` exercises the HTTP route and the client bundle.

Uninstall: Plugins → this bundle → Remove, or `dsh plugin --profile desktop remove dsh-privacy-guard`,
or `node bin/privacy-guard.js uninstall` for the offline install.

## Limits

- Content you actually send to a model still reaches that provider. The guard stops *unrelated* session history,
  local paths, tool output and third-party-model transcripts from riding along.
- A relay/gateway still sees the request itself; only the extra fields and identity headers are gone.
- Local session files stay plaintext (`~/.dsh/sessions/*/session.v4.jsonl.zst`).
- DeepSeek web search sends your query by design; it is not blocked.
