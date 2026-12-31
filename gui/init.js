// opencode-computer-use GUI window half (OpenCode Desktop 2.6 Psychoscript
// GUI plugin API, contract 1.22). The server plugin in src/ owns RPC, tools,
// policy, approvals, and the helper connection.

const plugin = require("@opencode/plugin")
const panel = require("./panel")
const settingsPage = require("./settings-page")
const { makeRpc, sessionRpc } = require("./rpc")
const { attentionKey, lookupSession, unwrapEventPayload } = require("./state")

module.exports = plugin.defineWindow((ctx) => {
  const I18n = ctx.GetService("I18n")
  const Server = ctx.GetService("Server")
  const Sessions = ctx.GetService("Sessions")
  const Layout = ctx.GetService("Layout")
  const Dialog = ctx.GetService("Dialog")
  const Toast = ctx.GetService("Toast")
  const System = ctx.GetService("System")
  const Workspace = ctx.GetService("Workspace")
  const Images = ctx.GetService("Images")

  const env = {
    ctx,
    I18n,
    Server,
    Sessions,
    Layout,
    Dialog,
    Toast,
    System,
    Workspace,
    Images,
    changed: ctx.CreateSignal(),
    disposed: false,
    panels: new Map(),
    attentionSeen: new Map(),
    redraw() {
      if (!env.disposed) env.changed.Fire()
    },
  }

  env.rpc = makeRpc(Server)
  env.rpcFor = (sessionID) => {
    let directory
    try {
      const session = Sessions.Get(sessionID)
      if (session && typeof session.directory === "string" && session.directory) {
        directory = session.directory
      }
    } catch {
      // A session lookup may fail before the session list has hydrated.
    }
    return sessionRpc(env.rpc, sessionID, directory ? { directory } : undefined)
  }

  env.settings = settingsPage.create(env)

  ctx.Disposing.Connect(() => {
    env.disposed = true
    env.attentionSeen.clear()
    env.settings.dispose()
    panel.disposeAll(env)
  })

  ctx.AddPanel({
    id: "computer",
    title: "Computer",
    description: "Watch and control apps the agent is using",
    icon: "monitor",
    width: 520,
    mobile: {
      title: "Computer",
      order: 43,
      kind: "menu",
      icon: "monitor",
      cached: true,
    },
    render(view, props) {
      return panel.renderPanel(env, view, props)
    },
    onClose(props) {
      panel.onClose(env, props)
    },
  })

  ctx.AddSettingsPage({
    id: "computer-use",
    title: "Computer Use",
    description: "Permissions, app policies, safety options, and activity for computer use.",
    icon: "monitor",
    entries: [
      {
        id: "setup",
        title: "Setup & permissions",
        description: "Enable computer use, check the helper, and grant macOS permissions",
        keywords: "helper accessibility screen recording build enabled permissions",
      },
      {
        id: "app-permissions",
        title: "App permissions",
        description: "Choose whether each app asks, is allowed, or is denied",
        keywords: "apps allow deny ask restricted policy",
      },
      {
        id: "control-safety",
        title: "Control & safety",
        description: "Foreground fallback, confirmation prompts, and the agent cursor overlay",
        keywords: "foreground confirm risky every action overlay cursor",
      },
      {
        id: "activity",
        title: "Activity",
        description: "Audit log path, size, redaction, and refresh",
        keywords: "audit log size redaction refresh",
      },
    ],
    render(view) {
      return env.settings.render(view)
    },
  })

  function openRouted() {
    const session = Sessions.Routed()
    if (!session) {
      Toast.Show({
        title: "Open a session",
        description: "The Computer pane lives beside a session.",
      })
      return
    }
    Layout.OpenPanel("computer", { sessionId: session.id })
  }

  function openSession(sessionId) {
    const session = lookupSession(Sessions, sessionId)
    if (!session) {
      Toast.Show({
        title: "Open a session",
        description: "The Computer pane lives beside a session.",
      })
      return
    }
    Layout.OpenPanel("computer", { sessionId: session.id })
  }

  ctx.AddCommand({
    id: "open",
    title: "Open Computer",
    description: "Show the Computer pane beside this session",
    group: "View",
    keywords: "computer use mac apps control watch pane",
    run: openRouted,
  })

  ctx.AddCommand({
    id: "settings",
    title: "Computer Use Settings",
    description: "Permissions, app policies, safety options, and activity",
    group: "View",
    keywords: "computer use settings permissions apps foreground overlay audit",
    run: () => {
      Layout.OpenSettings("computer-use")
    },
  })

  ctx.AddMenuItem({
    menu: "session.panel",
    id: "computer",
    title: "Computer",
    description: "Watch and control apps the agent is using",
    icon: "monitor",
    order: 31,
    run: (sessionId) => {
      if (typeof sessionId === "string" && sessionId) openSession(sessionId)
      else openRouted()
    },
  })

  Server.OnEvent("rpc.computer-use.changed").Connect((event) => {
    const data = unwrapEventPayload(event && event.data)
    if (!data || typeof data !== "object") return
    env.settings.onChanged(data)
    const sessionID = data.sessionID
    const state = data.state
    if (typeof sessionID !== "string" || !state || typeof state !== "object") return
    panel.onStateChanged(env, sessionID, state)
    const key = attentionKey(state)
    if (!key) {
      env.attentionSeen.delete(sessionID)
      return
    }
    if (env.attentionSeen.get(sessionID) === key) return
    env.attentionSeen.set(sessionID, key)
    const session = lookupSession(Sessions, sessionID)
    if (!session) return
    // Only bring the Computer tab forward when the session needs the user
    // (approval, handoff, or an error) instead of on every agent activity.
    Layout.OpenPanel("computer", { sessionId: session.id })
  })
})
