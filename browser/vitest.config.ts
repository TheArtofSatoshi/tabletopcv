// SPDX-License-Identifier: Apache-2.0
import { fileURLToPath } from "node:url";

import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: {
      "@tabletopcv/core/experimental": fileURLToPath(new URL("./src/core-experimental-entry.ts", import.meta.url)),
      "@tabletopcv/core": fileURLToPath(new URL("./src/core-entry.ts", import.meta.url)),
    },
  },
  test: {
    include: ["test/**/*.test.ts"],
    environment: "node",
    testTimeout: 60_000,
  },
});
