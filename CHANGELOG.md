# Changelog

## 0.1.4 — 2026-12-31

### Security

- Updated transitive dependency overrides for newly disclosed advisories: `glob` 15.0.20, `minimatch` 11.0.31, and `tar` 8.2.3. `npm audit` reports 0 vulnerabilities.

## 0.1.3 — 2026-12-31

### Changed

- The Computer pane no longer auto-opens or becomes the active tab on every computer-use activity. It now opens/focuses only when the session needs the user (approval, handoff, or an error), deduplicated per pending prompt or error.
- The `Computer Use: Open Computer` command and session panel menu still open the pane manually at any time.

## 0.1.2 — 2026-12-28

### Fixed

- `open` now passes a resolved `.app` path to the helper only when it is an app bundle; running processes without a bundle (for example `qemu-system-aarch64` launched from a CLI path) are opened by bundle ID/pid instead of failing with `app_not_found`. The helper also resolves an executable path belonging to a running non-bundle process back to that process.
- The plugin's shared singleton now records its package root and resets when OpenCode reloads the plugin from a new cache directory after an app update, so helper builds and launches use the current package path.

## 0.1.1 — 2026-12-21

### Fixed

- Helper build under OpenCode Desktop 2.6.6+: server plugins run inside OpenCode's own CLI binary, so `process.execPath` is no longer Node. The build step now resolves a real Node executable via `COMPUTER_USE_NODE_BIN`, Node `process.execPath` when applicable, common Node install paths, or `node` on `PATH`.
- Overrode vulnerable transitive dependencies (`glob` 14.0.9, `minimatch` 11.0.19, `tar` 8.1.10) pulled in by the pinned `@opencode/plugin@2.6.4`, clearing all open Dependabot alerts while keeping `npm audit` clean.
- Added `engines.node >= 22` to match the helper build and dependency requirements.

### Changed

- Published under `openplugins-io/opencode-computer-use` with OpenPlugins Marketplace default-listing entry and install instructions.

## 0.1.0 — 2026-12-19

First release.

### Added

- Self-contained signed Swift helper (`bin/ComputerUseHelper.app`) with Accessibility observation, ScreenCaptureKit PNG screenshots and JPEG frames, live preflight matching, background-targeted input, foreground fallback, click-through agent-cursor overlay, and TCC permission helpers.
- OpenCode Desktop server plugin with the `computer` tool (`status`, `apps`, `open`, `observe`, `act`), strict input validation, authenticated JSON-RPC helper client, lazy source-hash helper build, and shared singleton lifecycle.
- Computer Use RPC contract (`computer-use`) for session state/frames, settings, app policies, permissions, approvals, handoffs, pause/takeover/focus/release controls, and changed/activity events.
- Safety layer: per-app access gate with session grants, saved app policies, restricted-app rules, live risk classification from preflights, single-use preflights, risk confirmation, secure-field/system/CAPTCHA handoff, separate Allow-once foreground approval, pause/takeover/stop controls, and redacted JSONL audit log with rotation.
- Desktop Computer pane with auto-open activity, live frame polling, virtual agent cursor animation, approval/risk/handoff/takeover cards, activity feed, and Pause/Take over/Bring to front/Return control/Settings controls.
- Settings → Computer Use page with setup & permissions, running/saved app policies, Add app picker, control & safety switches, activity/audit display, plus shared copy and pure state helpers.
- Test suites: TypeScript unit/integration tests (server, GUI logic), Swift package tests (44), and permission-gated live tests covering helper observe/actions and the full engine flow against FixtureApp.
- Installation, configuration, safety, development and limitation documentation, plus Desktop verification record.

### Hardened after review

- Approvals that outlive the 30 s preflight / 120 s snapshot TTL now re-preflight the live UI after approval and run the same approved target with a fresh preflight ID without re-asking; changed targets prompt again (or stop for foreground).
- `type` with a non-text `ref` is rejected instead of falling through to the focused control.
- Helper `observe`/`preflight`/`act`/`frame`/`app.activate`/`release` are serialized per target pid in FIFO order while different apps/leases remain concurrent; `type` refs must be text fields.
- Live frames stop when computer use is disabled or the session's app access is not allowed.
- Helper status refreshes after successful tool calls; pane phase labels let pending/handoff/paused/human/active/error states win over setup fallbacks.
- Fresh `observe` calls recover after a window is replaced; `open` launches apps by resolved `.app` path so unindexed bundles work.
- Additional fixes: non-resurrecting state reads, strict approval decision validation, server-boundary key-chord validation, stable `acting` phase across multi-action batches, duplicate app-access copy removal, serialized settings writes, and verified bring-to-front activation.
