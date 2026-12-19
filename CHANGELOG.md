# Changelog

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
