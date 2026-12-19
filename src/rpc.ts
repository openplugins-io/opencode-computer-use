// RPC contract shared with the GUI (Tasks 9-10). RPC id: "computer-use".
// Method names, input fields, output fields, and event payloads here must stay in
// lockstep with src/rpc-handlers.ts and gui/rpc.js.
import { Schema } from "effect"
import { Rpc } from "@opencode/plugin/rpc"

const optionalSession = <T extends Schema.Struct.Fields>(fields: T) =>
  Schema.Struct({ sessionID: Schema.optional(Schema.String), ...fields })

const sessionInput = <T extends Schema.Struct.Fields>(fields: T) =>
  Schema.Struct({ sessionID: Schema.String, ...fields })

export const HelperPermissionsSchema = Schema.Struct({
  accessibility: Schema.Boolean,
  screenRecording: Schema.Boolean,
})

export const HelperStatusSchema = Schema.Struct({
  ready: Schema.Boolean,
  version: Schema.optional(Schema.String),
  build: Schema.optional(Schema.String),
  error: Schema.optional(Schema.String),
  permissions: HelperPermissionsSchema,
})

export const HelperAppSchema = Schema.Struct({
  bundleId: Schema.String,
  name: Schema.String,
  pid: Schema.Number,
  processStartIdentity: Schema.String,
  active: Schema.Boolean,
  hidden: Schema.Boolean,
  windowIds: Schema.Array(Schema.Number),
})

export const AppPolicySchema = Schema.Union([
  Schema.Literal("ask"),
  Schema.Literal("allow"),
  Schema.Literal("deny"),
])

export const AppPolicyEntrySchema = Schema.Struct({
  name: Schema.String,
  policy: AppPolicySchema,
  updatedAt: Schema.String,
})

export const ComputerSettingsSchema = Schema.Struct({
  version: Schema.Literal(1),
  enabled: Schema.Boolean,
  defaultAppPolicy: Schema.Literal("ask"),
  apps: Schema.Record(Schema.String, AppPolicyEntrySchema),
  allowForeground: Schema.Boolean,
  confirmRisky: Schema.Boolean,
  confirmAllActions: Schema.Boolean,
  showOverlay: Schema.Boolean,
  approvalTimeoutSeconds: Schema.Number,
  audit: Schema.Struct({ enabled: Schema.Boolean }),
})

export const SessionSettingsSchema = Schema.Struct({
  allowForeground: Schema.Boolean,
  showOverlay: Schema.Boolean,
  confirmRisky: Schema.Boolean,
  confirmAllActions: Schema.Boolean,
  approvalTimeoutSeconds: Schema.Number,
})

export const SessionPhaseSchema = Schema.Union([
  Schema.Literal("idle"),
  Schema.Literal("observing"),
  Schema.Literal("acting"),
  Schema.Literal("waiting-approval"),
  Schema.Literal("handoff"),
  Schema.Literal("paused"),
  Schema.Literal("human"),
  Schema.Literal("error"),
])

export const SessionTargetSchema = Schema.Struct({
  bundleId: Schema.String,
  name: Schema.String,
  pid: Schema.Number,
  windowId: Schema.Number,
  title: Schema.String,
  logicalWidth: Schema.Number,
  logicalHeight: Schema.Number,
})

export const PendingSchema = Schema.Struct({
  id: Schema.String,
  sessionID: Schema.String,
  kind: Schema.Union([
    Schema.Literal("app-access"),
    Schema.Literal("action"),
    Schema.Literal("foreground"),
    Schema.Literal("handoff"),
  ]),
  app: Schema.Struct({
    bundleId: Schema.String,
    name: Schema.String,
  }),
  title: Schema.String,
  summary: Schema.String,
  detail: Schema.optional(Schema.String),
  risk: Schema.optional(
    Schema.Struct({
      label: Schema.String,
      reason: Schema.String,
    }),
  ),
  canAlwaysAllow: Schema.optional(Schema.Boolean),
  decisions: Schema.optional(Schema.Array(Schema.String)),
  requestedAt: Schema.String,
  expiresAt: Schema.String,
})

export const CursorSchema = Schema.Struct({
  x: Schema.Number,
  y: Schema.Number,
  seq: Schema.Number,
  action: Schema.optional(Schema.String),
})

export const ActivityEntrySchema = Schema.Struct({
  id: Schema.Number,
  at: Schema.String,
  kind: Schema.String,
  summary: Schema.String,
  appName: Schema.String,
  status: Schema.String,
})

export const StateSchema = Schema.Struct({
  enabled: Schema.Boolean,
  paused: Schema.Boolean,
  helper: HelperStatusSchema,
  settings: SessionSettingsSchema,
  target: Schema.optional(SessionTargetSchema),
  phase: SessionPhaseSchema,
  pending: Schema.optional(PendingSchema),
  cursor: Schema.optional(CursorSchema),
  activity: Schema.Array(ActivityEntrySchema),
  error: Schema.optional(Schema.String),
})

export const FrameSchema = Schema.Struct({
  jpeg: Schema.optional(Schema.String),
  token: Schema.optional(Schema.String),
  unchanged: Schema.optional(Schema.Boolean),
  width: Schema.optional(Schema.Number),
  height: Schema.optional(Schema.Number),
  logicalWidth: Schema.optional(Schema.Number),
  logicalHeight: Schema.optional(Schema.Number),
  cursor: Schema.optional(CursorSchema),
  target: Schema.optional(SessionTargetSchema),
  error: Schema.optional(Schema.String),
})

export const AppsResponseSchema = Schema.Struct({
  running: Schema.Array(HelperAppSchema),
  policies: Schema.Record(Schema.String, AppPolicyEntrySchema),
})

export const SettingsResponseSchema = Schema.Struct({
  settings: ComputerSettingsSchema,
  loadError: Schema.optional(Schema.String),
  audit: Schema.Struct({
    path: Schema.String,
    sizeBytes: Schema.Number,
    enabled: Schema.Boolean,
  }),
})

export const SettingsMutationResponseSchema = Schema.Struct({
  settings: ComputerSettingsSchema,
})

export const ResolveAppOutputSchema = Schema.Struct({
  bundleId: Schema.String,
  name: Schema.String,
})

export const ApprovalDecisionSchema = Schema.Union([
  Schema.Literal("allow-session"),
  Schema.Literal("allow-always"),
  Schema.Literal("allow-once"),
  Schema.Literal("deny"),
])

export const HandoffOutcomeSchema = Schema.Union([
  Schema.Literal("done"),
  Schema.Literal("cancelled"),
])

export const OkSchema = Schema.Struct({
  ok: Schema.Boolean,
})

export const PermissionWhichSchema = Schema.Union([
  Schema.Literal("accessibility"),
  Schema.Literal("screenRecording"),
])

export const SessionInputSchema = sessionInput({})
export const OptionalSessionInputSchema = optionalSession({})

export const FrameInputSchema = sessionInput({
  maxWidth: Schema.optional(Schema.Number),
})

export const ResolveAppInputSchema = optionalSession({
  path: Schema.String,
})

export const ApprovalReplyInputSchema = sessionInput({
  approvalID: Schema.String,
  decision: ApprovalDecisionSchema,
})

export const HandoffReplyInputSchema = sessionInput({
  handoffID: Schema.String,
  outcome: HandoffOutcomeSchema,
})

export const SetPausedInputSchema = sessionInput({
  paused: Schema.Boolean,
})

export const SettingsPatchSchema = Schema.Struct({
  enabled: Schema.optional(Schema.Boolean),
  allowForeground: Schema.optional(Schema.Boolean),
  confirmRisky: Schema.optional(Schema.Boolean),
  confirmAllActions: Schema.optional(Schema.Boolean),
  showOverlay: Schema.optional(Schema.Boolean),
  approvalTimeoutSeconds: Schema.optional(Schema.Number),
  audit: Schema.optional(
    Schema.Struct({
      enabled: Schema.optional(Schema.Boolean),
    }),
  ),
})

export const SetSettingsInputSchema = optionalSession({
  enabled: Schema.optional(Schema.Boolean),
  allowForeground: Schema.optional(Schema.Boolean),
  confirmRisky: Schema.optional(Schema.Boolean),
  confirmAllActions: Schema.optional(Schema.Boolean),
  showOverlay: Schema.optional(Schema.Boolean),
  approvalTimeoutSeconds: Schema.optional(Schema.Number),
  audit: Schema.optional(
    Schema.Struct({
      enabled: Schema.optional(Schema.Boolean),
    }),
  ),
})

export const SetAppPolicyInputSchema = optionalSession({
  bundleId: Schema.String,
  name: Schema.String,
  policy: AppPolicySchema,
})

export const RemoveAppPolicyInputSchema = optionalSession({
  bundleId: Schema.String,
})

export const OpenPermissionSettingsInputSchema = optionalSession({
  which: PermissionWhichSchema,
})

export const ChangedEventSchema = Schema.Struct({
  sessionID: Schema.String,
  state: StateSchema,
})

export const ActivityEventSchema = Schema.Struct({
  sessionID: Schema.String,
  active: Schema.Boolean,
  action: Schema.String,
})

export const ComputerUseRpc = Rpc.define({
  id: "computer-use",
  methods: {
    state: {
      input: Schema.toStandardSchemaV1(SessionInputSchema),
      output: Schema.toStandardSchemaV1(StateSchema),
    },
    frame: {
      input: Schema.toStandardSchemaV1(FrameInputSchema),
      output: Schema.toStandardSchemaV1(FrameSchema),
    },
    apps: {
      input: Schema.toStandardSchemaV1(optionalSession({})),
      output: Schema.toStandardSchemaV1(AppsResponseSchema),
    },
    settings: {
      input: Schema.toStandardSchemaV1(optionalSession({})),
      output: Schema.toStandardSchemaV1(SettingsResponseSchema),
    },
    resolveApp: {
      input: Schema.toStandardSchemaV1(ResolveAppInputSchema),
      output: Schema.toStandardSchemaV1(ResolveAppOutputSchema),
    },
    approvalReply: {
      input: Schema.toStandardSchemaV1(ApprovalReplyInputSchema),
      output: Schema.toStandardSchemaV1(StateSchema),
    },
    handoffReply: {
      input: Schema.toStandardSchemaV1(HandoffReplyInputSchema),
      output: Schema.toStandardSchemaV1(StateSchema),
    },
    setPaused: {
      input: Schema.toStandardSchemaV1(SetPausedInputSchema),
      output: Schema.toStandardSchemaV1(StateSchema),
    },
    takeOver: {
      input: Schema.toStandardSchemaV1(SessionInputSchema),
      output: Schema.toStandardSchemaV1(StateSchema),
    },
    releaseControl: {
      input: Schema.toStandardSchemaV1(SessionInputSchema),
      output: Schema.toStandardSchemaV1(StateSchema),
    },
    focusTarget: {
      input: Schema.toStandardSchemaV1(SessionInputSchema),
      output: Schema.toStandardSchemaV1(StateSchema),
    },
    setSettings: {
      input: Schema.toStandardSchemaV1(SetSettingsInputSchema),
      output: Schema.toStandardSchemaV1(SettingsMutationResponseSchema),
    },
    setAppPolicy: {
      input: Schema.toStandardSchemaV1(SetAppPolicyInputSchema),
      output: Schema.toStandardSchemaV1(SettingsMutationResponseSchema),
    },
    removeAppPolicy: {
      input: Schema.toStandardSchemaV1(RemoveAppPolicyInputSchema),
      output: Schema.toStandardSchemaV1(SettingsMutationResponseSchema),
    },
    permissionsStatus: {
      input: Schema.toStandardSchemaV1(optionalSession({})),
      output: Schema.toStandardSchemaV1(HelperPermissionsSchema),
    },
    requestPermissions: {
      input: Schema.toStandardSchemaV1(optionalSession({})),
      output: Schema.toStandardSchemaV1(HelperPermissionsSchema),
    },
    openPermissionSettings: {
      input: Schema.toStandardSchemaV1(OpenPermissionSettingsInputSchema),
      output: Schema.toStandardSchemaV1(OkSchema),
    },
    refresh: {
      input: Schema.toStandardSchemaV1(optionalSession({})),
      output: Schema.toStandardSchemaV1(HelperStatusSchema),
    },
  },
  events: {
    changed: {
      schema: Schema.toStandardSchemaV1(ChangedEventSchema),
    },
    activity: {
      schema: Schema.toStandardSchemaV1(ActivityEventSchema),
    },
  },
})

export type ComputerState = Schema.Schema.Type<typeof StateSchema>
export type ComputerFrame = Schema.Schema.Type<typeof FrameSchema>
export type ComputerSettings = Schema.Schema.Type<typeof ComputerSettingsSchema>
export type ComputerAppsResponse = Schema.Schema.Type<typeof AppsResponseSchema>
export type ComputerSettingsResponse = Schema.Schema.Type<typeof SettingsResponseSchema>
export type ComputerHelperStatus = Schema.Schema.Type<typeof HelperStatusSchema>
export type ComputerPermissions = Schema.Schema.Type<typeof HelperPermissionsSchema>
export type ApprovalDecision = Schema.Schema.Type<typeof ApprovalDecisionSchema>
export type HandoffOutcome = Schema.Schema.Type<typeof HandoffOutcomeSchema>
