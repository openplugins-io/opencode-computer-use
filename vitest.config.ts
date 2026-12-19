import { defineConfig } from "vitest/config"

export default defineConfig({
  test: {
    environment: "node",
    // Live suites drive the same FixtureApp/helper socket on the machine, so files must not overlap.
    fileParallelism: false,
  },
})
