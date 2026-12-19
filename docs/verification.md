# Verification record — v0.1.0

Environment: macOS 27.2.1 (build 26B131), arm64; OpenCode Desktop 2.6.4 (GUI contract 1.22); Node.js 26.15.1; helper built with Apple Development signing identity and granted Accessibility + Screen Recording.

## Automated checks

Run from the repository checkout. All commands below were executed after the final source changes except where noted; the re-run after the Task 11 fix is repeated in "Final checks" below.

| Command | Result |
| --- | --- |
| `npm run test:native` | Pass — 47 Swift tests, 0 failures (includes new `PidSerializerTests`). |
| `npm run check` | Pass — server `tsc --noEmit`, GUI `tsc --noEmit -p gui/tsconfig.json`, Vitest 213 passed / 26 skipped (3 live files skipped without `COMPUTER_USE_LIVE`). |
| `node scripts/build-helper.mjs` | Pass — rebuilt `bin/ComputerUseHelper.app` (`787480ec4968…`, helper service + core review fixes) signed with Apple Development identity; `codesign --verify --strict` valid. |
| `node scripts/build-fixture.mjs` | Pass — built `bin/FixtureApp.app` and `bin/TestProbe`. |
| `COMPUTER_USE_LIVE=1 npx vitest run test/live --testTimeout 60000` | Pass — 3 live files, 26 tests (observe 7, actions 12, full 7), ~10 s. |
| Runtime constraint grep (`peekaboo`, `osascript`, `apple-?script`) in `src`, `gui`, `native`, `scripts`, `package.json` (excluding SwiftPM `.build`) | No matches. |
| `gui/plugin.toml` capabilities | `["server-write"]` only. |
| `gui/*.js` Node API check | No Node built-in imports or `process` usage. |

### Task 11 live end-to-end test (`test/live/full.live.test.ts`)

Uses temporary settings/audit paths, real `HelperClient` + `ensureHelperBuilt`, real `ComputerEngine`, and the real `FixtureApp`/`TestProbe`:

1. App-access approval prompt appears before any target read; `FixtureApp` is not running and no target exists until `approvalReply("allow-session")`. Then `open` observes FixtureApp (760×672 window, screenshot present) in the background.
2. `observe` + `act` click Increment by ref updates the count 0→1 while real cursor/frontmost unchanged; pane cursor coordinates match the element center.
3. `act` types Unicode text (`Unicode ✓ 世界 🌍 مرحبا`) into the fixture text field; observed value matches exactly.
4. Delete click waits for an action confirmation. Deny leaves `deleted: no`; a fresh observe and a second attempt with `allow-once` sets `deleted: yes`.
5. Typing into the secure field triggers handoff; detail masks the secret; Done triggers a fresh observation with a new snapshot ID, secure field remains empty, secret never appears in the tree.
6. Take over during a pending approval stops the batch, blocks further `observe`/`act` with `human_control`, and `releaseControl` resumes normal observations.
7. Audit file exists with mode `0600` and records the app-access, approval deny/allow-once, handoff completed, and hidden typed-text entries (character count only, no typed text/secret).

Background invariants were sampled with `TestProbe` around `app.open`, `observe`, `act`, and `overlay.configure` using a guard wrapper. Because a physical mouse can move the real pointer during a CI-style live run, the guard distinguishes external ongoing motion (pointer keeps moving) from a helper-caused move (pointer lands and stays at a new location); frontmost app changes are always failures.

Foreground fallback is not part of this live engine test: it requires real cursor/HID input and activation. It is covered by the live helper foreground drag test in `test/live/actions.live.test.ts`, fake-engine foreground tests, and the Desktop manual check below.

The live engine test uses default settings (`showOverlay: true`), so the helper overlay can briefly draw its accent window border and “OpenCode” cursor tag above FixtureApp while the suite runs. This is a separate click-through floating panel (`OverlayPanel`, non-activating, `ignoresMouseEvents`), not transparency in the FixtureApp window.

## Post-review fix pass

A fresh-context whole-branch review found one critical and six important issues; all were fixed and covered by automated tests before finishing:

- **Approval wait past preflight/snapshot TTL (critical):** after an action or foreground approval, the engine re-runs helper `preflight` on the live UI and compares descriptor/focus/window flags/title (ignoring ref/valueSummary, 2 px frame tolerance) against the approved preflight. Matching targets execute with the fresh preflight ID without re-asking; expired snapshots (>120 s) refresh once via a pinned capture observation. A changed target re-prompts (action flow) or stops (foreground flow). Integration tests simulate expired preflights (>30 s), expired snapshots (>120 s), target change, and foreground expiry.
- **`type` with a non-text `ref`:** helper preflight and dispatch now reject non-text refs with `invalid_request` instead of typing into the focused control; covered in `actions.live.test.ts`.
- **Per-pid FIFO serialization:** new `ComputerUseCore.PidSerializer` actor serializes `observe`/`preflight`/`act`/`frame`/`app.activate`/`release` per pid in FIFO order while different pids run concurrently; `PidSerializerTests` (3 tests) and a live two-lease overlapping-action test cover it. `ping` remains unblocked.
- **Frame gating:** `engine.frame` refuses to call the helper when computer use is disabled or the app's access/grant is not `allow`; covered by engine tests (disabled, denied, revoked, re-allowed).
- **Helper readiness and phase labels:** any successful helper call refreshes helper status via a direct ping; GUI `phaseLabel`/`phaseTone` let pending/handoff/paused/human/observing/acting/error phases win over the setup fallback, and error shows “Error” rather than “Needs setup”; covered in engine and GUI-state tests.
- **Window replacement recovery:** user `observe` without an explicit window no longer pins the previous window ID (only internal final captures stay pinned), so a replaced window recovers; covered by an engine test that rejects `window: "501"` and returns a new window 502.
- **Path-based open:** `engine.open` passes the resolved `.app` path to helper `app.open` so unindexed bundles launch; helper `.app` suffix detection is case-insensitive. Covered by an engine test and the live full-flow test.
- **Additional small fixes:** non-inserting `state()` (deleted sessions are not resurrected), strict approval-decision validation against the pending request's offered decisions (restricted `allow-always` downgrades to `allow-session`), server-boundary key-chord validation shared by tool and engine, phase stays `acting` between batch actions, duplicate app-access card copy removed, `SettingsStore` mutations serialized, `focusTarget` activation verified, and dead code removed.

Deferred minor items (documented, not changed): activity-feed cleanup of resolved waiting/running rows, header overflow menu/quick overlay toggle UI affordances, per-element AX messaging timeout and a truly hung-app test, `helper.log` file output (stderr is used), remaining Desktop smoke gaps (Stop, Chrome, Finder, restricted action, two-session smoke), and background drag remaining `background_unsupported` (documented limitation).

## Desktop manual verification (OpenCode Desktop 2.6.4)

Installation performed as the only edit to global OpenCode config:

1. Backed up `~/.config/opencode/opencode.jsonc` to `~/.config/opencode/opencode.jsonc.bak-computer-use`.
2. Added `"/Users/danishhakim/Documents/Default Project/opencode-computer-use"` to the `plugins` array, preserving all existing entries/formatting.
3. Reloaded the Desktop window (`Cmd+R`). Server log showed `loading plugin` for the checkout path with `role=server` and no plugin load errors. Settings navigation showed **Computer Use**. A new session `Click Increment in FixtureApp` was created for verification.

### Desktop checks

| Check | Result | Notes |
| --- | --- | --- |
| Pane auto-opens on first tool use | Pass | After prompting the agent to use the `computer` tool, the Computer pane opened on the right with empty state and **Waiting for you** badge. |
| App-access card and pre-approval privacy | Pass after fix | Initial render clipped the card buttons off the right edge because `buildPendingCard` passed multiple children directly to `ui.box` (horizontal layout). Fixed in `gui/panel.js` by wrapping children in `ui.col`; after reload the card shows **Allow this session / Always allow / Deny**. Before approval the pane said “No app yet” and FixtureApp was not running. Note: the app-access card repeats the same sentence in its detail and body copy. |
| Allow this session opens/observes FixtureApp | Pass | Clicking **Allow this session** produced audit `app-access allowed-session`, `open ok`, then the agent’s click on Increment (count 0→1) and final observe in the activity feed. |
| Live frame updates | Pass | Pane frame updated across actions (count 1, `deleted: yes`, TextEdit text, Notes, drag `drag: 184`). Frame polling path is active/visibility gated and tested in code; stop-on-close was not instrumented with packet capture. |
| Virtual cursor over preview | Pass | Pane preview showed the cursor ring/dot at the clicked Increment button; cursor coordinate projection/animation covered by unit tests. |
| On-screen overlay | Pass | Full-screen captures taken during an observe showed the accent rounded border and “OpenCode” cursor tag over the FixtureApp window bounds; `TestProbe` confirmed OpenCode Desktop remained frontmost. Overlay is click-through (`ignoresMouseEvents` + `hitTest nil`) and fades after ~2 s. Toggling **Show agent cursor over apps** off wrote `showOverlay:false` to `~/.config/opencode/computer-use.json` (0600), and toggling it on restored `true`. |
| Risk confirmation by ref | Pass | Delete click showed **Consequential action (destructive)** with masked action summary and **Allow once / Deny**. Deny left `deleted: no` (activity “Denied”); repeat with **Allow once** set `deleted: yes`; audit recorded both decisions. |
| Risk confirmation by coordinate | Pass | Coordinate click at window-local `(48, 116)` resolved to Delete and showed the destructive-action confirmation (“Allow click (48, 116)?”); Deny recorded `click (48, 116)` denied. |
| Foreground fallback off | Pass | Background drag attempt ended with the red banner/guidance “Background input is unavailable for this action. Enable foreground fallback in Settings or take over.” Audit: `foreground unavailable / foreground-disabled / background_unsupported`; drag remained `none`. |
| Foreground fallback on | Pass | Toggling **Allow foreground fallback** wrote `allowForeground:true`. A drag attempt showed an unidentified-target risk confirmation, then background `background_unsupported`, then the separate foreground approval card (“Use foreground input in Computer Use Fixture?” with real mouse/keyboard warning). Deny did not move the cursor or activate the app. Allow once brought FixtureApp to the front (TestProbe frontmost `com.danishhakim.computer-use-fixture`), moved the real cursor to the drag end, and FixtureApp showed `drag: 184`. Audit recorded foreground allow-once + drag outcome `unverified` (engine warns to observe before retrying). Setting restored to off afterwards. |
| Handoff card (Cancel and Done) | Pass | Typing into the secure field showed the blue **OpenCode needs you in Computer Use Fixture** card, summary “Secure field”, detail with secret masked (`(hidden) (7 characters, hidden)`), **Done — resume / Cancel**. Cancel stopped the batch (audit `handoff cancelled/stopped`); second attempt with Done captured a fresh observation, secure field stayed empty (`secure: empty`), audit `handoff done/completed`. |
| Take over / Bring to front / Return control | Pass | Clicking **Take over** during a pending Delete approval cancelled the prompt (`cancelled:taken-over`), stopped the batch, agent reported it stopped, header badge switched to **You have control**, and the human-control card appeared. **Bring Computer Use Fixture to front** activated FixtureApp (TestProbe + screenshot). **Return control to agent** restored Idle/Pause/Take over controls and the agent continued with later prompts. |
| Pause / Resume | Pass | Footer **Pause** changed header to **Paused**, footer to **Resume**, activity “Paused computer use”; Resume returned to Idle. |
| OpenCode Stop | Not separately exercised | Abort/cancellation paths are covered by engine tests (`AbortSignal`, pending prompts, batch abort); the Desktop Stop button was not used against a live computer call during verification. |
| Settings page sections | Pass | Setup & permissions, App permissions, Control & safety, Activity all rendered natively with semantic badges/switches/selects/buttons. On opening before Recheck, helper showed **Unavailable** (lazy status by design; app list still loaded from the running helper); pressing **Recheck** showed **Ready · version 0.1.0**, Accessibility **Granted**, Screen Recording **Granted**. |
| Settings toggles and persistence | Pass | Enabled, Confirm risky, Confirm every action, Show agent cursor and Allow foreground fallback toggles wrote expected patches to `~/.config/opencode/computer-use.json` (0600) via `setSettings`; restored to defaults. |
| App permissions / restricted apps | Pass | Running apps listed with Ask selectors; **System Settings** and **Terminal** showed “Always asks per action” and their selector only offered Ask/Deny (screenshot captured). |
| Add app picker and policy persistence | Pass | **Add app…** opened the native file picker; `Cmd+Shift+G` navigated to `opencode-computer-use/bin/FixtureApp.app` and Open saved `{policy:"ask", name:"Computer Use Fixture"}` to config. Changing the selector Ask→Allow→Ask persisted each time. After `Cmd+R` GUI reload, the row still showed Ask + Remove. Policy entry was removed after verification. |
| Activity panel | Pass | Showed audit path `/Users/danishhakim/.local/state/opencode/computer-use/audit.jsonl`, Enabled badge, size updating from 0 B to 11 KB, redaction copy and Refresh. No Reveal/Clear button. |

### Real-app smoke results

| App | Result | Notes |
| --- | --- | --- |
| TextEdit | Pass with limitation | `open` before a document existed returned `window_not_found` (“TextEdit has no visible window”); after opening `textedit-smoke.txt` via system `open -a TextEdit`, the tool observed the document and background-typed `hello from opencode` (pane preview and agent confirmed the edit; audit hidden 19 characters). Background `keypress cmd+a` returned `unverified` with no visible selection highlight, so selection/save were not completed; save was not exercised. |
| Notes | Pass | App-access approval, `open` observed “All iCloud – 323 notes”; background `keypress cmd+n` created a new note (324 notes; one automatic retry after `stale_preflight`), then background type entered `OpenCode smoke test` (audit hidden 19 characters) and the fresh observation showed the new note selected. |
| Finder | Limitation | Finder was running without a standard window; `open` returned `window_not_found` (“Finder is running but no normal window appeared within 10s”). A Finder window was then opened externally and the prompt retried, but the audit still recorded `window_not_found` for Finder; Finder select/scroll smoke was therefore not verified in Desktop. The helper waits 10 s for a normal on-screen window and does not create Finder/TextEdit windows itself. |
| Google Chrome | Not exercised manually | Skipped to avoid interacting with the user's live Chrome profile/tabs; treated as best-effort by design (sparse AX / coordinate scroll / handoff if background fails). |
| System Settings restricted flow | Partial | Settings UI verified the restricted row note and Ask/Deny-only selector; policy/risk/restricted-app behavior is covered by unit and engine tests. An actual System Settings action/handoff was not driven in Desktop during this pass. |
| Two sessions concurrently | Not exercised manually | Shared helper multi-lease and per-session engine records/grants are covered by unit tests and live sequential suites; two-session Desktop smoke remains to be exercised interactively. |

### Real-Desktop issue fixed during verification

- `gui/panel.js`: pending/risk/handoff cards were vertically stacked only after wrapping card children in `ui.col` (`ui.box` lays out multiple children horizontally). Without it, the first app-access card's buttons were clipped off the right edge of the pane. Fixed, reloaded, and re-verified on the app-access, risk, foreground and handoff cards.

### Desktop state left after verification

- `~/.config/opencode/opencode.jsonc` keeps the checkout path in `plugins`; backup remains at `~/.config/opencode/opencode.jsonc.bak-computer-use`.
- `~/.config/opencode/computer-use.json` is left at defaults (`enabled:true`, `allowForeground:false`, `confirmRisky:true`, `confirmAllActions:false`, `showOverlay:true`, `audit.enabled:true`, `apps:{}`).
- Test artifacts (TextEdit smoke file, screenshots, logs) remain under the session temp directory and are not part of the repository.
