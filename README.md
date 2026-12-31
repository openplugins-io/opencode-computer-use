# opencode-computer-use

Background-first macOS computer use for OpenCode Desktop. It gives the agent a `computer` tool that can observe and operate apps through a self-contained Swift helper, while Desktop shows a live Computer pane, approval and handoff cards, an agent-cursor overlay, and a Settings → Computer Use page.

The helper is built from source on first use and signed for your machine. It uses only system frameworks; there is no Peekaboo, `osascript`, AppleScript, or third-party Swift dependency.

## Requirements

- macOS 14 or later (verified on macOS 27.2.1, Apple Silicon). macOS only.
- OpenCode Desktop 2.6.4 or newer (GUI contract 1.22; verified on 2.6.4 and 2.6.6).
- Xcode Command Line Tools (`swift`, `xcrun`, `codesign`) available when the helper first builds.
- Node.js 22+ (used to build the helper on first use and for development/tests).
- Accessibility and Screen Recording permission granted to the helper app, **OpenCode Computer Use** (`bin/ComputerUseHelper.app`).

## Install from OpenPlugins

Install the OpenPlugins Marketplace plugin in OpenCode Desktop:

```sh
opencode plugin add github:openplugins-io/opencode-marketplace
```

Then open **Settings → Marketplace** and install **Computer Use** from the seeded `openplugins-io/marketplace` source. You can also install directly from GitHub or use a local checkout with the steps below.

## Install

Install directly from GitHub with OpenCode's plugin installer:

```sh
opencode plugin add github:openplugins-io/opencode-computer-use
```

Or add the absolute checkout path to the `plugins` array in `~/.config/opencode/opencode.jsonc`:

```jsonc
{
  "plugins": [
    // ...existing plugins...
    "/Users/you/Documents/Default Project/opencode-computer-use"
  ]
}
```

Reload OpenCode Desktop (reload the window or let the config watcher pick up the change).

On first use the server plugin lazily builds `bin/ComputerUseHelper.app` with `scripts/build-helper.mjs` and writes `bin/helper-build.json` (the build marker is compared against the Swift sources and rebuilt when they change). The `@opencode/plugin` `2.6.4` and `effect` `4.1.0` runtime dependencies are declared in `package.json`.

### Signing identity

The helper is signed by `codesign` during the build:

- `COMPUTER_USE_SIGN_IDENTITY` overrides the identity. Use an Apple Development identity (for example `COMPUTER_USE_SIGN_IDENTITY="Apple Development: You (TEAMID)"`) so TCC grants survive binary rebuilds.
- Otherwise the first `Apple Development` identity returned by `security find-identity -v -p codesigning` is used.
- If no identity exists, the helper is ad-hoc signed (`-`). macOS may reset Accessibility/Screen Recording grants whenever an ad-hoc-signed binary changes, so re-grant after a rebuild.

The helper bundle ID is `com.danishhakim.opencode-computer-use.helper`, display name `OpenCode Computer Use`, executable name `ComputerUseHelper`, with `LSUIElement=true` and minimum macOS `14.0`.

### First-run permissions (TCC)

The helper is launched in the background with `/usr/bin/open -g -n -a <helper app> --args --socket <socket> --token-file <token>`, so macOS attributes the permission prompts to the helper app rather than to OpenCode Desktop.

1. Open **Settings → Computer Use** (or run the `Computer Use Settings` command, or click **Settings** in the Computer pane).
2. Press **Recheck** in **Setup & permissions**. The first Recheck builds/launches the helper if needed and reports its version and permissions.
3. For a missing permission, click **Request** and/or **Open System Settings**, then:
   - **Accessibility**: System Settings → Privacy & Security → **Device Control and Data Access** (on earlier macOS releases: **Accessibility**). Enable `ComputerUseHelper` / OpenCode Computer Use for the helper and authenticate.
   - **Screen Recording**: System Settings → Privacy & Security → **Screen & System Audio Recording**. If the helper is not listed, click `+`, choose `bin/ComputerUseHelper.app`, then click **Quit & Reopen**.
4. Press **Recheck** again. TCC may list the helper as `ComputerUseHelper` even though its display name is `OpenCode Computer Use`.

The helper remains lazy: loading the plugin does not ping or build it. Until the first use, **Recheck**, or a status/tool call, the pane and Settings page may report it as unavailable.

Runtime files:

- Runtime directory: `/tmp/opencode-computer-use-<uid>/` (`0700`), socket `h.sock` (`0600`), auth token file `t` (`0600`, 32 random bytes hex).
- Settings: `~/.config/opencode/computer-use.json` (`0600`, atomic writes, fail-closed on load errors).
- Audit log: `~/.local/state/opencode/computer-use/audit.jsonl` (`0600`, rotates at 5 MB, keeps 3 rotated files).

## Desktop surfaces

- **Computer pane** (`Computer` session panel): live JPEG frames of the target window (polled only while the pane is active/visible), virtual agent cursor and action ring animated over the frame, attention cards, session controls, and a 12-item activity feed. It opens automatically only when the session needs your attention (an approval, handoff, or error) and can be opened manually from the session panel menu or the `Computer Use: Open Computer` command.
- **Attention cards**:
  - App access: **Allow this session**, **Always allow** (hidden for restricted apps), **Deny**. No target content is read or shown before approval.
  - Risky action / foreground: **Allow once**, **Deny**, with the risk label, reason and action summary.
  - Handoff: **Done — resume**, **Cancel**.
  - Takeover: **Bring <App> to front**, **Return control to agent**.
- **Overlay**: when **Show agent cursor over apps** is enabled, a click-through floating overlay draws the target window border and an agent cursor/“OpenCode” tag over the target window bounds for a couple of seconds on activity. It does not activate the target; background actions never move the real cursor or post global HID events.
- **Settings → Computer Use**:
  - **Setup & permissions**: Enabled switch, helper status/version/error, Recheck, Accessibility and Screen Recording badges with Request / Open System Settings.
  - **App permissions**: running apps and saved policies with Ask / Allow / Deny selectors, restricted-app note (“Always asks per action”), Remove, and **Add app…** with the native file picker (`.app` bundle; server resolves it and saves an `ask` policy). Session grants are not listed and clear when the session ends or its policy changes.
  - **Control & safety**: Allow foreground fallback (off by default), Confirm risky actions (on), Confirm every action (off), Show agent cursor over apps (on).
  - **Activity**: audit file path, formatted size, rotation size, redaction note and Refresh. No Reveal or Clear buttons in v0.1.3.

## Agent tool: `computer`

The tool schema is flat; `action` is required and unknown properties are rejected.

| Action | Input | Result |
| --- | --- | --- |
| `status` | – | Helper readiness, permissions, target, session state and last error. |
| `apps` | – | Running regular apps, saved policies, and the session target. |
| `open` | `app` (name, bundle ID, `pid:N`, or `.app` path); optional `window`, `tree`, `screenshot`, `maxElements` | Resolves the app, gates access, opens/activates in the background, observes and returns an observation with a fresh snapshot. |
| `observe` | optional `app`, `window`, `tree` (`compact` default, `full`, `none`), `screenshot` (`true` default), `maxElements` (`1..1000`) | Fresh Accessibility tree and optional PNG screenshot of the target or a different window/app. |
| `act` | `actions` (`1..20`), optional `capture` (`auto` default, `none`) | Preflights and runs each action live, stopping at approvals, handoffs, takeover, pause, errors or unverified results; captures a final observation when `capture` is not `none`. |

`act` action types:

- `click`: `ref` **or** `x`,`y`; optional `button` (`left`/`right`/`middle`), `count` (`1..3`, default `1`), `modifiers` (`cmd`, `shift`, `alt`, `ctrl`; unique).
- `set_value`: `ref`, `text` (sets a settable Accessibility value).
- `type`: `text`; optional `ref` (must reference a text field; non-text refs are rejected instead of typing into the focused control), `clear` (replace existing text).
- `keypress`: `keys` (`1..6` key names, e.g. `["cmd","k"]`, `["return"]`), optional `count` (`1..20`).
- `scroll`: `direction` (`up`/`down`/`left`/`right`), optional `amount` (`1..20`, default `1`), optional `ref` or `x`,`y`.
- `drag`: `from`, `to` (each `ref` or `x`,`y`), optional `durationMs` (`100..5000`).
- `move`: `ref` or `x`,`y`.
- `wait`: `ms` (`50..5000`); total wait in one batch is capped at `10000` ms.

Limits:

- Text: `1..16000` Unicode code points (non-empty).
- Coordinates: finite numbers in `-100000..100000`.
- Element tree caps: compact 400 nodes / 24k characters; full 1000 nodes / 72k characters.
- Agent screenshots: PNG at logical 1x, long edge ≤ 1600.
- Pane frames: JPEG quality ~0.65, width ≤ 960.
- Observation snapshots live 120 seconds; preflights are single-use and expire after 30 seconds.
- Approval timeout: default 180 seconds, settable `30..900`.

### Refs and coordinates

- `ref` values (`e1`, `e2`, …) come from the latest observation. They are invalidated when the tree changes or a new observation replaces the snapshot.
- `x`,`y` are **window-local logical points** relative to the target window (the same space as element frames and the preview). For coordinate actions the helper preflights the live UI at that point and resolves the control before dispatch.
- Every mutating action is preflighted on live UI immediately before it runs. If the target, focus, window geometry, or another interaction invalidates the preflight/snapshot, the helper returns `stale_preflight`, `stale_snapshot`, `target_changed`, or `ref_invalid`; the engine retries once when appropriate, then reports a truthful stop and advises observing again.
- `type`/`set_value` arguments are masked in UI summaries and audit records; secure fields are never auto-typed.

## Safety model

- **Per-app access gate**: the first use of an app waits for the user to allow this session, always allow (saved policy), or deny. Saved policies are `ask` (default), `allow`, or `deny`. Session grants are held in server memory, survive helper lease cleanup/restart, and are cleared when the session is deleted, the app's saved policy changes, or the shared service stops.
- **Restricted apps**: System Settings, Terminal, iTerm2, Passwords, Keychain Access, Installer, Script Editor, and Automator cannot be set to `allow` (settings coerce/limit them), always prompt per session without “Always allow”, and every mutation in them requires confirmation.
- **Live risk classification** (from the preflight result, not heuristics on the transcript):
  - **Handoff** for secure fields or secure focused targets, system dialogs/authentication apps, CAPTCHAs, and browser security warnings.
  - **Confirm** for destructive, sending/sharing, money/commerce, and access/security/installation actions; every mutation in restricted apps; `confirmAllActions`; unidentified coordinate targets; sensitive-field typing; `Cmd+Q`; `Return` on a consequential focused control.
  - Non-mutating `move` and `wait` are allowed once the app is allowed.
- **Foreground fallback**: off by default. When background input is unavailable (`background_unsupported` / `foreground_required`) and `allowForeground` is enabled, a **separate Allow once approval** explains that the real mouse/keyboard will be used and the app will come to the front for that one action. Denying leaves the app untouched.
- **Post-approval revalidation**: because snapshots live 120 s and preflights 30 s while approval waits can last longer, the engine re-preflights the live UI after an approval and compares the fresh descriptor/focus/window flags/title against what was approved. Matching targets execute with the fresh preflight ID without asking again; a changed target prompts again (or stops for foreground). Expired snapshots are refreshed once, pinned to the approved window.
- **Serialization and gating**: helper operations for the same target app pid are serialized in FIFO order (different apps/leases remain concurrent); `frame` refuses to capture when computer use is disabled or the session's app access is not allowed.
- **Handoff**: the action never runs automatically. **Done — resume** captures a fresh observation and stops the batch so the agent reviews it; **Cancel** stops the batch.
- **Pause / Take over / Stop**: Pause cancels pending waits, invalidates snapshots, and blocks tool calls with `paused_by_user` until resumed. Take over aborts the current batch, cancels prompts, and blocks tool calls with `human_control` until the user returns control. An aborted OpenCode request cancels approvals/handoffs and stops the batch; already-run actions are reported truthfully and remaining actions are marked not run.
- **Audit**: JSONL entries include timestamps, session/app/window, action type, masked summary, outcome, decision, and error code. Typed text is recorded only as a hidden summary with a character count; secure values and screenshots are never logged.

## Configuration (`~/.config/opencode/computer-use.json`)

Defaults:

```json
{
  "version": 1,
  "enabled": true,
  "defaultAppPolicy": "ask",
  "apps": {},
  "allowForeground": false,
  "confirmRisky": true,
  "confirmAllActions": false,
  "showOverlay": true,
  "approvalTimeoutSeconds": 180,
  "audit": { "enabled": true }
}
```

The file is written atomically with mode `0600`. Invalid JSON or invalid fields fall back safely (fail closed) and report a load error banner in Settings; the previous valid file is never partially overwritten. Changing `enabled` to `false` cancels pending prompts and rejects open/observe/act while still allowing status/apps/settings.

## Architecture

- `src/` — OpenCode server plugin (TypeScript, strict): `index.ts` registers RPC, the `computer` tool, a shared singleton (engine/store/audit/helper + event sinks) and session-deletion cleanup; `engine.ts` owns sessions, leases/targets, grants, preflight/risk/approval/handoff, controls, frame RPC methods and audit; `policy.ts`/`restricted.ts`/`risk.ts`/`approval.ts`/`settings.ts`/`audit.ts`/`apps.ts`; `helper-client.ts` (authenticated AF_UNIX JSON-RPC over newline-delimited messages with bounded timeouts), `helper-build.ts`/`scripts/build-helper.mjs` (source-hash build marker + codesign), `rpc.ts`/`rpc-handlers.ts` (Effect schemas, RPC id `computer-use`), `computer-tool.ts` (flat schema + validation).
- `native/ComputerUseHelper/` — Swift 6 package (macOS 14+) with `ComputerUseCore` (tree reduction, geometry, key chords, preflight matching, snapshot/preflight stores, socket server) and `ComputerUseHelper` executable (AppKit/Accessibility/ScreenCaptureKit/CoreGraphics): AX reader, preflight, actions, capture, frames, overlay, permissions, leases.
- `gui/` — plain CommonJS Psychoscript GUI half (`plugin.toml` capabilities `["server-write"]` only): `init.js` registers the panel, settings page, menu/commands and RPC events; `panel.js` renders the pane and drives frame polling/cursor animation; `settings-page.js`/`settings-state.js` implement the controller and Settings UI; `copy.js`, `state.js`, `cursor.js`, `rpc.js`. No Node APIs, JSX, DOM, or CSS strings.
- `native/FixtureApp/` and `native/TestProbe/` — development/test utilities (a controllable fixture app and a frontmost-app/cursor probe).
- `test/` — Vitest unit/integration tests; `test/live/` contains permission-gated live helper tests; Swift tests live under `native/ComputerUseHelper/Tests/`.

## Development

```bash
npm install
npm run check           # server typecheck + GUI typecheck + Vitest (live tests skipped)
npm run test:native     # Swift package tests
npm run build:helper    # build + sign bin/ComputerUseHelper.app
npm run build:fixture   # build bin/FixtureApp.app and bin/TestProbe
npm run test:live       # COMPUTER_USE_LIVE=1 vitest run test/live --testTimeout 60000
```

Live tests require Accessibility + Screen Recording grants for the helper, a built fixture app, and an idle desktop: they assert the real cursor and frontmost app do not change during background operations, so physical mouse/keyboard use during the run can make them flaky. Live tests are never part of default `npm test`.

See [docs/verification.md](docs/verification.md) for recorded automated and Desktop verification results.

## Known limitations (v0.1.3)

- macOS only; runtime requires OpenCode Desktop 2.6.4+ / GUI contract 1.22.
- Chromium/Electron and custom-drawn surfaces are best effort: Accessibility trees can be sparse or opaque, so coordinate actions, foreground fallback, or handoff may be required. Background drag returns `background_unsupported` and requires foreground fallback + approval.
- Apps that do not create a standard window on launch (for example Finder with no open window, or TextEdit with no document) return `window_not_found` from `open`; open a document/window first.
- Some background actions report `unverified` (for example foreground drag, and some key chords such as `cmd+a` in TextEdit); the engine tells the agent to observe before retrying.
- If a user takes longer than the 30-second preflight lifetime before approving a confirmation, the engine re-preflights after approval and runs the same approved target without re-asking; if the target actually changed (descriptor, focus, window flags/title, or window/app replacement), the confirmation reappears (or foreground stops) for safety.
- TUI-only clients cannot display approval or handoff cards; tool calls wait until the approval timeout or request abort. Use Desktop for interactive approvals.
- A single shared OpenCode service hosts one engine/helper connection across windows and plugin reloads; foreground actions change the real frontmost app/cursor for the session using them.
- The engine marks the helper ready after any successful helper call (not just status/Recheck). The Settings page itself still loads lazily and can show Unavailable until its Recheck button is pressed; an active session pane shows the refreshed status.
- Google Chrome smoke was not exercised against a live browser profile during the recorded verification; it remains best effort as above.

## License

MIT — see [LICENSE](LICENSE).
