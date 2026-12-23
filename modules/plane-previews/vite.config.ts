/*
Copyright 2026 Vates

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { fileURLToPath } from "node:url";
import { defineConfig, mergeConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import baseConfig from "@element-hq/element-web-module-api/vite.base.ts";

// The base config builds a single file, so the script of public/plane-oauth-callback.html, the page Plane
// redirects to after OAuth consent, has a build of its own: `vite build --mode callback`, after the module's.
export default defineConfig(({ mode }) =>
    mergeConfig(baseConfig, {
        build: {
            lib:
                mode === "callback"
                    ? {
                          entry: fileURLToPath(import.meta.resolve("./src/oauthCallbackPage.ts")),
                          fileName: "plane-oauth-callback",
                          formats: ["es"],
                      }
                    : {
                          entry: fileURLToPath(import.meta.resolve("./src/index.ts")),
                          name: "element-web-module-plane-previews",
                          fileName: "index",
                          formats: ["es"],
                      },
            // Keep the module's build in lib/.
            emptyOutDir: mode !== "callback",
        },
        plugins: [react()],
    }),
);
