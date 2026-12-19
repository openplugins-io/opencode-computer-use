// Settings -> Computer Use page controller and native UI renderer.
// The UI module is loaded lazily so controller logic can be unit tested
// without the Desktop @opencode/ui runtime.

const { errorText, memoVersion } = require("./state")
const { labels, text: sharedText } = require("./copy")
const {
  DEFAULT_SETTINGS,
  appRows,
  formatBytes,
  normalizeSettings,
  permissionsChecklist,
  policyOptions,
  settingsDirty,
  validatePickerPath,
} = require("./settings-state")

const SETTINGS_SESSION = "settings"

const SECTION_NOTE = Object.freeze({
  size: 12,
  lineHeight: 18,
  color: "text-muted",
  wrap: true,
})
const ERROR_TEXT = Object.freeze({
  size: 12,
  lineHeight: 18,
  color: "status-danger",
  role: "alert",
  wrap: true,
})
const WARNING_TEXT = Object.freeze({
  size: 12,
  lineHeight: 18,
  color: "status-warning",
  wrap: true,
})
const ROW_CONTROL = Object.freeze({ gap: 6, align: "center", wrap: true })

function redraw(env) {
  if (env && typeof env.redraw === "function") {
    try {
      env.redraw()
    } catch {
      // Rendering may already be tearing down.
    }
  }
}

function normalizeAudit(raw, settings) {
  const audit = raw && typeof raw === "object" ? raw : {}
  return {
    path: typeof audit.path === "string" ? audit.path : "",
    sizeBytes:
      typeof audit.sizeBytes === "number" && Number.isFinite(audit.sizeBytes)
        ? Math.max(0, audit.sizeBytes)
        : 0,
    enabled:
      typeof audit.enabled === "boolean" ? audit.enabled : settings.audit.enabled !== false,
  }
}

function normalizeHelper(raw) {
  const helper = raw && typeof raw === "object" ? raw : {}
  const permissions =
    helper.permissions && typeof helper.permissions === "object" ? helper.permissions : {}
  return {
    ready: helper.ready === true,
    version: typeof helper.version === "string" ? helper.version : undefined,
    error: typeof helper.error === "string" ? helper.error : undefined,
    permissions: {
      accessibility: permissions.accessibility === true,
      screenRecording: permissions.screenRecording === true,
    },
  }
}

function uiLib() {
  return require("@opencode/ui")
}

function create(env) {
  const state = {
    settings: normalizeSettings(DEFAULT_SETTINGS),
    running: [],
    policies: {},
    loadError: undefined,
    audit: { path: "", sizeBytes: 0, enabled: true },
    helper: {
      ready: false,
      version: undefined,
      error: undefined,
      permissions: { accessibility: false, screenRecording: false },
    },
    saving: false,
    loading: false,
    loaded: false,
    error: undefined,
    note: undefined,
    addOpen: false,
    adding: false,
    started: false,
    loadVersion: 0,
  }

  const rpc =
    env && typeof env.rpc === "function"
      ? env.rpc
      : async (method) => {
          throw new Error(`RPC unavailable: ${method}`)
        }

  let addPathEditor
  try {
    if (env && env.ctx && typeof env.ctx.CreateEditor === "function") {
      addPathEditor = env.ctx.CreateEditor("")
    }
  } catch {
    addPathEditor = undefined
  }

  function workspacePicker() {
    if (env && env.Workspace && typeof env.Workspace.PickFileAsync === "function") {
      return env.Workspace
    }
    if (env && env.ctx && typeof env.ctx.GetService === "function") {
      try {
        const service = env.ctx.GetService("Workspace")
        if (service && typeof service.PickFileAsync === "function") return service
      } catch {
        // Workspace service unavailable.
      }
    }
    return undefined
  }

  async function refresh() {
    const version = ++state.loadVersion
    state.loading = true
    state.error = undefined
    redraw(env)
    try {
      const [settingsResult, appsResult, sessionState] = await Promise.all([
        rpc("settings", {}),
        rpc("apps", {}),
        rpc("state", { sessionID: SETTINGS_SESSION }),
      ])
      if (version !== state.loadVersion) return state
      const settings = normalizeSettings(settingsResult && settingsResult.settings)
      state.settings = settings
      state.loadError =
        settingsResult && typeof settingsResult.loadError === "string"
          ? settingsResult.loadError
          : undefined
      state.audit = normalizeAudit(settingsResult && settingsResult.audit, settings)
      state.running =
        appsResult && Array.isArray(appsResult.running) ? appsResult.running.slice() : []
      state.policies =
        appsResult &&
        appsResult.policies &&
        typeof appsResult.policies === "object" &&
        !Array.isArray(appsResult.policies)
          ? { ...appsResult.policies }
          : { ...(settings.apps || {}) }
      state.helper = normalizeHelper(sessionState && sessionState.helper)
      state.loaded = true
      state.started = true
      return state
    } catch (cause) {
      if (version === state.loadVersion) {
        state.error = errorText(cause)
        redraw(env)
      }
      return state
    } finally {
      if (version === state.loadVersion) {
        state.loading = false
        redraw(env)
      }
    }
  }

  function ensure() {
    if (state.started) return
    state.started = true
    if (typeof task !== "undefined" && task && typeof task.spawn === "function") {
      task.spawn(async () => {
        if (env && env.disposed) return
        await refresh()
      })
    } else {
      state.started = false
    }
  }

  async function applyPatch(patch) {
    if (!settingsDirty(patch) || state.saving) return state
    if (!state.loaded) await refresh()
    const previous = state.settings
    const next = normalizeSettings({
      ...previous,
      ...patch,
      apps: previous.apps,
      audit: { ...previous.audit, ...(patch.audit && typeof patch.audit === "object" ? patch.audit : {}) },
    })
    state.settings = next
    state.saving = true
    state.error = undefined
    redraw(env)
    try {
      const result = await rpc("setSettings", patch)
      if (result && result.settings) {
        const hasApps =
          result.settings.apps &&
          typeof result.settings.apps === "object" &&
          !Array.isArray(result.settings.apps)
        state.settings = normalizeSettings({
          ...result.settings,
          apps: hasApps ? result.settings.apps : state.settings.apps,
        })
        if (hasApps) state.policies = { ...state.settings.apps }
      }
      state.error = undefined
    } catch (cause) {
      state.settings = previous
      state.error = errorText(cause)
    } finally {
      state.saving = false
      redraw(env)
    }
    return state
  }

  async function setSetting(field, value) {
    return await applyPatch({ [field]: value })
  }

  async function setAppPolicy(bundleId, name, policy) {
    if (typeof bundleId !== "string" || !bundleId || state.saving) return state
    if (!state.loaded) await refresh()
    const previousSettings = state.settings
    const previousPolicies = state.policies
    const entryName =
      name || (previousPolicies[bundleId] && previousPolicies[bundleId].name) || bundleId
    const optimisticPolicies = {
      ...previousPolicies,
      [bundleId]: {
        name: entryName,
        policy,
        updatedAt: new Date().toISOString(),
      },
    }
    state.policies = optimisticPolicies
    state.saving = true
    state.error = undefined
    redraw(env)
    try {
      const result = await rpc("setAppPolicy", { bundleId, name: entryName, policy })
      if (result && result.settings) {
        state.settings = normalizeSettings(result.settings)
        state.policies = { ...(state.settings.apps || optimisticPolicies) }
      } else {
        state.policies = optimisticPolicies
      }
      state.error = undefined
    } catch (cause) {
      state.settings = previousSettings
      state.policies = previousPolicies
      state.error = errorText(cause)
    } finally {
      state.saving = false
      redraw(env)
    }
    return state
  }

  async function removeAppPolicy(bundleId) {
    if (typeof bundleId !== "string" || !bundleId || state.saving) return state
    if (!state.loaded) await refresh()
    const previousSettings = state.settings
    const previousPolicies = state.policies
    const optimisticPolicies = { ...previousPolicies }
    delete optimisticPolicies[bundleId]
    state.policies = optimisticPolicies
    state.saving = true
    state.error = undefined
    redraw(env)
    try {
      const result = await rpc("removeAppPolicy", { bundleId })
      if (result && result.settings) {
        state.settings = normalizeSettings(result.settings)
        state.policies = { ...(state.settings.apps || optimisticPolicies) }
      } else {
        state.policies = optimisticPolicies
      }
      state.error = undefined
    } catch (cause) {
      state.settings = previousSettings
      state.policies = previousPolicies
      state.error = errorText(cause)
    } finally {
      state.saving = false
      redraw(env)
    }
    return state
  }

  async function requestPermissions() {
    if (state.saving) return state
    state.saving = true
    state.error = undefined
    state.note = undefined
    redraw(env)
    try {
      const result = await rpc("requestPermissions", {})
      if (result && typeof result === "object") {
        state.helper = {
          ...state.helper,
          permissions: {
            accessibility: result.accessibility === true,
            screenRecording: result.screenRecording === true,
          },
        }
      }
      state.note = sharedText.permissionRequestNote
      state.saving = false
      await refresh()
    } catch (cause) {
      state.error = errorText(cause)
    } finally {
      state.saving = false
      redraw(env)
    }
    return state
  }

  async function openPermissionSettings(which) {
    if (which !== "accessibility" && which !== "screenRecording") return state
    try {
      await rpc("openPermissionSettings", { which })
    } catch (cause) {
      state.error = errorText(cause)
      redraw(env)
    }
    return state
  }

  async function recheck() {
    if (state.loading) return state
    state.loading = true
    state.error = undefined
    redraw(env)
    try {
      await rpc("refresh", {})
      state.loading = false
      await refresh()
    } catch (cause) {
      state.loading = false
      state.error = errorText(cause)
      redraw(env)
    }
    return state
  }

  async function pickApp(path) {
    if (state.adding) return state
    let clean
    try {
      clean = validatePickerPath(path)
    } catch (cause) {
      state.error = errorText(cause)
      redraw(env)
      return state
    }
    state.adding = true
    state.error = undefined
    redraw(env)
    try {
      const app = await rpc("resolveApp", { path: clean })
      if (!app || typeof app.bundleId !== "string" || !app.bundleId) {
        throw new Error("Could not resolve that app bundle.")
      }
      const name = typeof app.name === "string" && app.name ? app.name : app.bundleId
      const result = await rpc("setAppPolicy", {
        bundleId: app.bundleId,
        name,
        policy: "ask",
      })
      if (result && result.settings) {
        state.settings = normalizeSettings(result.settings)
        state.policies = { ...(state.settings.apps || state.policies) }
      } else {
        state.policies = {
          ...state.policies,
          [app.bundleId]: {
            name,
            policy: "ask",
            updatedAt: new Date().toISOString(),
          },
        }
      }
      state.addOpen = false
      state.error = undefined
    } catch (cause) {
      state.error = errorText(cause)
    } finally {
      state.adding = false
      redraw(env)
    }
    return state
  }

  function openAddApp() {
    state.addOpen = true
    state.error = undefined
    try {
      if (addPathEditor && typeof addPathEditor.Focus === "function") addPathEditor.Focus()
    } catch {
      // Focus is best-effort.
    }
    redraw(env)
    return state
  }

  function closeAddApp() {
    state.addOpen = false
    redraw(env)
    return state
  }

  async function submitTypedApp() {
    if (!addPathEditor) return state
    return await pickApp(addPathEditor.Text())
  }

  async function addAppFromPicker() {
    if (state.adding) return state
    const picker = workspacePicker()
    if (!picker) {
      return openAddApp()
    }
    state.addOpen = false
    state.adding = true
    state.error = undefined
    redraw(env)
    try {
      const paths = await picker.PickFileAsync({ title: "Choose an app", multiple: false })
      if (!paths || paths.length === 0) return state
      state.adding = false
      return await pickApp(paths[0])
    } catch (cause) {
      state.error = errorText(cause)
    } finally {
      state.adding = false
      redraw(env)
    }
    return state
  }

  function onChanged() {
    if (env && env.disposed) return undefined
    if (!state.started || state.loading || state.saving) return undefined
    return refresh()
  }

  function version(view) {
    const editorVersion =
      state.addOpen && addPathEditor && typeof addPathEditor.Version === "function"
        ? addPathEditor.Version()
        : 0
    return memoVersion(
      env,
      view,
      `${state.loadVersion}:${state.loading ? 1 : 0}:${state.saving ? 1 : 0}:${state.adding ? 1 : 0}:${state.addOpen ? 1 : 0}:${state.loaded ? 1 : 0}:${editorVersion}`,
    )
  }

  function controlRow(key, children) {
    return require("@opencode/ui").row({ key, ...ROW_CONTROL }, children)
  }

  function build() {
    const ui = uiLib()
    const settings = state.settings
    const busy = state.loading || state.saving || state.adding || !state.loaded
    const helperReady = state.helper && state.helper.ready === true
    const permissions = permissionsChecklist(state.helper)
    const helperChecklistItem = permissions.find((item) => item.id === "helper")
    const permissionRows = permissions.filter((item) => item.id !== "helper")
    const rows = appRows(state.running, state.policies)

    const errorNode = (key) =>
      state.error ? ui.text(state.error, { ...ERROR_TEXT, key, w: "full" }) : null
    const noteNode = (key) =>
      state.note ? ui.text(state.note, { ...SECTION_NOTE, key, w: "full" }) : null
    const loadErrorNode = state.loadError
      ? ui.box(
          {
            key: "cu-load-error",
            w: "full",
            px: 10,
            py: 8,
            radius: 6,
            fill: "status-warning-bg",
            border: "status-warning",
            borderWidth: 0.5,
          },
          [
            ui.text(`Settings file issue: ${state.loadError}`, {
              ...WARNING_TEXT,
              key: "cu-load-error-text",
            }),
          ],
        )
      : null

    const setupRows = [
      ui.settingsRow(
        {
          id: "setup",
          title: "Enabled",
          description: "Allow the computer tool, approvals, and the Computer pane.",
        },
        ui.switch({
          key: "cu-enabled",
          label: "Computer use enabled",
          checked: settings.enabled !== false,
          disabled: busy,
          onChange: (event) => {
            if (!event || typeof event.checked !== "boolean" || event.checked === settings.enabled) {
              return
            }
            void applyPatch({ enabled: event.checked })
          },
        }),
      ),
      ui.settingsRow(
        {
          id: "setup-helper",
          title: "Helper",
          description: helperReady
            ? `Ready${state.helper.version ? ` · version ${state.helper.version}` : ""}`
            : (helperChecklistItem && helperChecklistItem.detail) ||
              "The OpenCode Computer Use helper is not built or running yet. It builds and launches on first use.",
        },
        controlRow("cu-helper-control", [
          ui.badge({
            key: "cu-helper-badge",
            text: helperReady ? "Ready" : "Unavailable",
            variant: helperReady ? "success" : "warning",
          }),
          ui.button({
            key: "cu-helper-recheck",
            text: labels.recheck,
            variant: "neutral",
            size: "small",
            loading: state.loading,
            disabled: state.loading || state.saving,
            onPress: () => {
              void recheck()
            },
          }),
        ]),
      ),
    ]

    for (const item of permissionRows) {
      const actions = []
      for (const action of item.actions || []) {
        actions.push(
          ui.button({
            key: `cu-perm-${item.id}-${action.id}`,
            text: action.label,
            variant: action.id === "request" ? "primary" : "neutral",
            size: "small",
            disabled: state.saving || state.adding,
            onPress: () => {
              if (action.id === "request") void requestPermissions()
              else if (action.id === "openSettings") {
                void openPermissionSettings(action.which || item.which || "accessibility")
              } else if (action.id === "refresh") void recheck()
            },
          }),
        )
      }
      setupRows.push(
        ui.settingsRow(
          {
            id: `perm-${item.id}`,
            title: item.title,
            description: item.detail,
          },
          controlRow(`cu-perm-${item.id}-control`, [
            ui.badge({
              key: `cu-perm-${item.id}-badge`,
              text: item.ok ? "Granted" : item.status === "error" ? "Error" : "Missing",
              variant: item.ok ? "success" : item.status === "error" ? "danger" : "warning",
            }),
            ...actions,
          ]),
        ),
      )
    }

    const appPermissionRows = []
    if (rows.length === 0) {
      appPermissionRows.push(
        ui.settingsRow(
          {
            id: "app-permissions-empty",
            title: "No apps yet",
            description: "Add an app to choose whether it asks, is allowed, or is denied.",
          },
          ui.text("", { key: "cu-apps-empty-spacer", size: 12 }),
        ),
      )
    }
    for (const row of rows) {
      const metaParts = [row.bundleId]
      if (row.running) {
        metaParts.push(
          row.pid !== undefined ? `running (pid ${row.pid}${row.active ? ", active" : ""})` : "running",
        )
      } else {
        metaParts.push("not running")
      }
      if (row.restricted) metaParts.push(row.restrictedNote || sharedText.restrictedNote)
      const appActions = [
        ui.select({
          key: `cu-app-policy-${row.bundleId}`,
          label: `${row.name} policy`,
          value: row.policy,
          options: policyOptions(row.restricted ? true : row.bundleId),
          disabled: busy,
          onChange: (event) => {
            if (!event || typeof event.value !== "string" || event.value === row.policy) return
            void setAppPolicy(row.bundleId, row.name, event.value)
          },
        }),
      ]
      if (row.saved) {
        appActions.push(
          ui.button({
            key: `cu-app-remove-${row.bundleId}`,
            text: labels.remove,
            variant: "ghost-muted",
            size: "small",
            disabled: busy,
            onPress: () => {
              void removeAppPolicy(row.bundleId)
            },
          }),
        )
      }
      appPermissionRows.push(
        ui.settingsRow(
          {
            id: `app-permissions-${row.bundleId}`,
            title: row.name,
            description: metaParts.join(" · "),
          },
          controlRow(`cu-app-control-${row.bundleId}`, appActions),
        ),
      )
    }

    appPermissionRows.push(
      ui.settingsRow(
        {
          id: "app-permissions",
          title: "Add app",
          description: "Choose an app bundle (.app) to save whether it asks, is allowed, or is denied.",
        },
        ui.button({
          key: "cu-add-app",
          text: labels.addApp,
          variant: "neutral",
          size: "small",
          loading: state.adding,
          disabled: state.loading || state.saving || state.adding,
          onPress: () => {
            void addAppFromPicker()
          },
        }),
      ),
    )

    const addAppInline =
      state.addOpen && addPathEditor
        ? ui.row(
            { key: "cu-add-app-inline", w: "full", gap: 6, align: "center", wrap: true },
            [
              ui.field({
                key: "cu-add-path",
                editor: addPathEditor,
                placeholder: "/Applications/App.app",
                w: "full",
                grow: 1,
                disabled: state.adding,
                onSubmit: () => {
                  void submitTypedApp()
                },
              }),
              ui.button({
                key: "cu-add-choose",
                text: "Choose…",
                variant: "neutral",
                size: "small",
                disabled: state.adding,
                onPress: () => {
                  void addAppFromPicker()
                },
              }),
              ui.button({
                key: "cu-add-submit",
                text: "Add",
                variant: "primary",
                size: "small",
                loading: state.adding,
                disabled: state.adding,
                onPress: () => {
                  void submitTypedApp()
                },
              }),
              ui.button({
                key: "cu-add-cancel",
                text: labels.cancel,
                variant: "ghost-muted",
                size: "small",
                disabled: state.adding,
                onPress: () => closeAddApp(),
              }),
            ],
          )
        : null

    const safetyRows = [
      ui.settingsRow(
        {
          id: "control-safety",
          title: "Allow foreground fallback",
          description:
            "Uses the real mouse and keyboard and brings the app to the front, only after a separate Allow once approval for each action. Off by default.",
        },
        ui.switch({
          key: "cu-allow-foreground",
          label: "Allow foreground fallback",
          checked: settings.allowForeground === true,
          disabled: busy,
          onChange: (event) => {
            if (
              !event ||
              typeof event.checked !== "boolean" ||
              event.checked === settings.allowForeground
            ) {
              return
            }
            void applyPatch({ allowForeground: event.checked })
          },
        }),
      ),
      ui.settingsRow(
        {
          id: "control-confirm-risky",
          title: "Confirm risky actions",
          description:
            "Ask before consequential clicks, typing into sensitive fields, and controls that cannot be identified.",
        },
        ui.switch({
          key: "cu-confirm-risky",
          label: "Confirm risky actions",
          checked: settings.confirmRisky !== false,
          disabled: busy,
          onChange: (event) => {
            if (
              !event ||
              typeof event.checked !== "boolean" ||
              event.checked === settings.confirmRisky
            ) {
              return
            }
            void applyPatch({ confirmRisky: event.checked })
          },
        }),
      ),
      ui.settingsRow(
        {
          id: "control-confirm-all",
          title: "Confirm every action",
          description: "Ask before every mutating action, including safe clicks and typing.",
        },
        ui.switch({
          key: "cu-confirm-all",
          label: "Confirm every action",
          checked: settings.confirmAllActions === true,
          disabled: busy,
          onChange: (event) => {
            if (
              !event ||
              typeof event.checked !== "boolean" ||
              event.checked === settings.confirmAllActions
            ) {
              return
            }
            void applyPatch({ confirmAllActions: event.checked })
          },
        }),
      ),
      ui.settingsRow(
        {
          id: "control-overlay",
          title: "Show agent cursor over apps",
          description: "Show the click-through overlay and agent cursor over the target window.",
        },
        ui.switch({
          key: "cu-show-overlay",
          label: "Show agent cursor over apps",
          checked: settings.showOverlay !== false,
          disabled: busy,
          onChange: (event) => {
            if (
              !event ||
              typeof event.checked !== "boolean" ||
              event.checked === settings.showOverlay
            ) {
              return
            }
            void applyPatch({ showOverlay: event.checked })
          },
        }),
      ),
    ]

    const activityRows = [
      ui.settingsRow(
        {
          id: "activity",
          title: "Audit log",
          description: state.audit.path || "Audit log path is not available yet.",
        },
        ui.badge({
          key: "cu-audit-enabled",
          text: state.audit.enabled ? "Enabled" : "Disabled",
          variant: state.audit.enabled ? "success" : "neutral",
        }),
      ),
      ui.settingsRow(
        {
          id: "activity-size",
          title: "Log size",
          description: "Rotates at 5 MB and keeps three rotated files.",
        },
        ui.text(formatBytes(state.audit.sizeBytes), {
          key: "cu-audit-size",
          size: 12,
          color: "text-muted",
        }),
      ),
      ui.settingsRow(
        {
          id: "activity-redaction",
          title: "Redaction",
          description: sharedText.auditRedaction,
        },
        ui.button({
          key: "cu-audit-refresh",
          text: labels.refresh,
          variant: "neutral",
          size: "small",
          loading: state.loading,
          disabled: state.loading || state.saving,
          onPress: () => {
            void refresh()
          },
        }),
      ),
    ]

    const sections = []
    if (state.loading && !state.loaded) {
      sections.push(
        ui.row({ key: "cu-loading", w: "full", gap: 8, align: "center" }, [
          ui.loader({ key: "cu-loading-spinner", size: 14 }),
          ui.text("Loading Computer Use settings…", { ...SECTION_NOTE, key: "cu-loading-text" }),
        ]),
      )
    }
    if (loadErrorNode) sections.push(loadErrorNode)
    if (state.error) sections.push(errorNode("cu-page-error"))
    if (state.note) sections.push(noteNode("cu-page-note"))

    sections.push(
      ui.col({ key: "cu-section-setup", w: "full", gap: 8 }, [
        ui.settingsList({ key: "cu-setup-list", title: "Setup & permissions" }, setupRows),
        ui.text(sharedText.permissionsHelperNote, {
          ...SECTION_NOTE,
          key: "cu-setup-note",
          w: "full",
        }),
      ]),
    )

    const addNote = state.adding
      ? ui.text("Resolving app bundle…", { ...SECTION_NOTE, key: "cu-add-note", w: "full" })
      : null

    sections.push(
      ui.col({ key: "cu-section-apps", w: "full", gap: 8 }, [
        ui.settingsList({ key: "cu-apps-list", title: "App permissions" }, appPermissionRows),
        addAppInline,
        addNote,
        ui.text(sharedText.appPolicyDefault, {
          ...SECTION_NOTE,
          key: "cu-apps-note",
          w: "full",
        }),
      ]),
    )

    sections.push(
      ui.col({ key: "cu-section-safety", w: "full", gap: 8 }, [
        ui.settingsList({ key: "cu-safety-list", title: "Control & safety" }, safetyRows),
        ui.text(
          "Every mutating action is still preflighted and risk-classified live; foreground fallback never bypasses app access or handoff rules.",
          { ...SECTION_NOTE, key: "cu-safety-note", w: "full" },
        ),
      ]),
    )

    sections.push(
      ui.col({ key: "cu-section-activity", w: "full", gap: 8 }, [
        ui.settingsList({ key: "cu-activity-list", title: "Activity" }, activityRows),
        ui.text(`${sharedText.auditRedaction} The audit log lives in the OpenCode state folder.`, {
          ...SECTION_NOTE,
          key: "cu-activity-note",
          w: "full",
        }),
      ]),
    )

    if (state.saving && state.loaded) {
      sections.push(
        ui.text("Saving…", { ...SECTION_NOTE, key: "cu-saving", w: "full" }),
      )
    }

    return ui.col({ key: "computer-settings-page", w: "full", gap: 16 }, sections)
  }

  function render(view) {
    ensure()
    return view.Memo("computer-settings-page", version(view), () => build())
  }

  function dispose() {
    state.loadVersion += 1
    state.started = false
  }

  return {
    state,
    render,
    refresh,
    load: refresh,
    dispose,
    ensure,
    version,
    onChanged,
    applyPatch,
    applySettings: applyPatch,
    setSetting,
    setAppPolicy,
    removeAppPolicy,
    requestPermissions,
    openPermissionSettings,
    recheck,
    refreshHelper: recheck,
    pickApp,
    addAppFromPicker,
    pickFromWorkspace: addAppFromPicker,
    openAddApp,
    closeAddApp,
    submitTypedApp,
  }
}

module.exports = { create, SETTINGS_SESSION }
