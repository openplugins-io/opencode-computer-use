export const HELPER_BUNDLE_ID: string

export function pickSigningIdentity(
  securityOutput: string,
  env?: Record<string, string | undefined>,
): string

export function computeSourceBuildId(root: string): string

export function renderInfoPlist(input: { buildId: string }): string

export function buildHelper(input?: {
  root?: string
  env?: Record<string, string | undefined>
  log?: (message: string) => void
}): { buildId: string; appPath: string; identity: string }
