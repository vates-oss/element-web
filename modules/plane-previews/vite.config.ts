/*
Copyright 2026 Vates

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { fileURLToPath } from "node:url";
import { mergeConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import baseConfig from "@element-hq/element-web-module-api/vite.base.ts";

export default mergeConfig(baseConfig, {
    build: {
        lib: {
            entry: {
                "index": fileURLToPath(import.meta.resolve("./src/index.ts")),
                // Script of public/plane-oauth-callback.html, the page Plane redirects to after OAuth consent.
                "plane-oauth-callback": fileURLToPath(import.meta.resolve("./src/oauthCallbackPage.ts")),
            },
            name: "element-web-module-plane-previews",
            fileName: (_format: string, entryName: string) => `${entryName}.js`,
            formats: ["es"],
        },
    },
    plugins: [react()],
});
