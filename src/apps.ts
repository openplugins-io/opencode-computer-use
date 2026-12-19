import { execFile } from "node:child_process"
import { access } from "node:fs/promises"
import { basename, join } from "node:path"

function readPlistJson(infoPlist: string): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    execFile(
      "plutil",
      ["-convert", "json", "-o", "-", "--", infoPlist],
      { encoding: "utf8", maxBuffer: 1024 * 1024 },
      (error, stdout, stderr) => {
        if (error) {
          reject(new Error(`Could not read Info.plist: ${stderr.trim() || error.message}`))
          return
        }
        try {
          const parsed = JSON.parse(stdout)
          if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
            reject(new Error("Info.plist is not a dictionary."))
            return
          }
          resolve(parsed as Record<string, unknown>)
        } catch (parseError) {
          reject(
            new Error(
              `Could not parse Info.plist JSON: ${parseError instanceof Error ? parseError.message : String(parseError)}`,
            ),
          )
        }
      },
    )
  })
}

export async function resolveAppBundle(path: string): Promise<{ bundleId: string; name: string }> {
  const appPath = path.trim().replace(/\/+$/, "")
  if (!appPath.toLowerCase().endsWith(".app")) {
    throw new Error(`Not an .app bundle: ${path}`)
  }
  const infoPlist = join(appPath, "Contents", "Info.plist")
  try {
    await access(infoPlist)
  } catch {
    throw new Error(`Could not find Info.plist for app bundle: ${appPath}`)
  }
  const info = await readPlistJson(infoPlist)
  const bundleId = typeof info.CFBundleIdentifier === "string" ? info.CFBundleIdentifier.trim() : ""
  if (!bundleId) {
    throw new Error(`App bundle is missing CFBundleIdentifier (bundle ID): ${appPath}`)
  }
  const displayName =
    (typeof info.CFBundleDisplayName === "string" && info.CFBundleDisplayName.trim()) ||
    (typeof info.CFBundleName === "string" && info.CFBundleName.trim()) ||
    basename(appPath, ".app")
  return { bundleId, name: displayName }
}
