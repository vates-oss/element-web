/*
Copyright 2026 Vates

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { describe, expect, it } from "vitest";

import { parsePlanePreviewsConfig } from "./config";

const OAUTH = {
    client_id: "client",
    redirect_uri: "https://element.example.com/plane-oauth-callback.html",
    token_exchange_url: "https://auth.example.com/plane/token",
};

describe("parsePlanePreviewsConfig", () => {
    it("enables personal tokens by default", () => {
        expect(parsePlanePreviewsConfig({ instances: ["https://plane.example.com"] })).toEqual({
            instances: ["https://plane.example.com"],
            pat: true,
            oauth: undefined,
        });
    });

    it("reads the OAuth settings and defaults the scope to read", () => {
        expect(
            parsePlanePreviewsConfig({ instances: ["https://plane.example.com"], auth: { oauth: OAUTH } }).oauth,
        ).toEqual({
            instance: "https://plane.example.com",
            clientId: "client",
            redirectUri: "https://element.example.com/plane-oauth-callback.html",
            tokenExchangeUrl: "https://auth.example.com/plane/token",
            scope: "read",
        });
    });

    it("keeps an explicit OAuth scope", () => {
        const config = parsePlanePreviewsConfig({
            instances: ["https://plane.example.com"],
            auth: { oauth: { ...OAUTH, scope: "projects:read projects.work_items:read" } },
        });
        expect(config.oauth?.scope).toBe("projects:read projects.work_items:read");
    });

    it("reads the instance of the OAuth app, as an origin", () => {
        const config = parsePlanePreviewsConfig({
            instances: ["https://plane.example.com", "http://plane.vm.test"],
            auth: { oauth: { ...OAUTH, instance: "HTTP://plane.vm.test/" } },
        });
        expect(config.oauth?.instance).toBe("http://plane.vm.test");
    });

    it("accepts OAuth only", () => {
        const config = parsePlanePreviewsConfig({
            instances: ["https://plane.example.com"],
            auth: { pat: false, oauth: OAUTH },
        });
        expect(config.pat).toBe(false);
        expect(config.oauth).toBeDefined();
    });

    // Links are matched against the origin, so different spellings of one instance are made equal.
    it("normalises instances to de-duplicated origins", () => {
        expect(
            parsePlanePreviewsConfig({
                instances: ["https://PLANE.example.com/", "https://plane.example.com:443", "http://plane.vm.test"],
            }).instances,
        ).toEqual(["https://plane.example.com", "http://plane.vm.test"]);
    });

    it("accepts additional properties", () => {
        expect(() =>
            parsePlanePreviewsConfig({ instances: ["https://plane.example.com"], future_option: 1 }),
        ).not.toThrow();
    });

    it.each([
        ["missing configuration", undefined],
        ["no instances", {}],
        ["empty instances", { instances: [] }],
        ["a non-string instance", { instances: [42] }],
        ["an instance that is not a URL", { instances: ["plane.example.com"] }],
        ["an instance with a path", { instances: ["https://example.com/plane"] }],
        ["an instance with a query", { instances: ["https://plane.example.com/?a=b"] }],
        ["an instance that is not http(s)", { instances: ["ftp://plane.example.com"] }],
        ["no way to authenticate", { instances: ["https://plane.example.com"], auth: { pat: false } }],
        [
            "OAuth without a client id",
            { instances: ["https://plane.example.com"], auth: { oauth: { ...OAUTH, client_id: "" } } },
        ],
        [
            "OAuth without its instance among several",
            { instances: ["https://plane.example.com", "http://plane.vm.test"], auth: { oauth: OAUTH } },
        ],
        [
            "OAuth on an instance that is not configured",
            {
                instances: ["https://plane.example.com"],
                auth: { oauth: { ...OAUTH, instance: "https://other.example.com" } },
            },
        ],
        [
            "OAuth on an instance with a path",
            {
                instances: ["https://plane.example.com"],
                auth: { oauth: { ...OAUTH, instance: "https://plane.example.com/acme" } },
            },
        ],
        [
            "OAuth with an invalid token exchange URL",
            { instances: ["https://plane.example.com"], auth: { oauth: { ...OAUTH, token_exchange_url: "nope" } } },
        ],
    ])("rejects %s", (_, value) => {
        expect(() => parsePlanePreviewsConfig(value)).toThrow();
    });
});
