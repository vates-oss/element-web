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
            oauth: [],
        });
    });

    it("reads the OAuth settings and defaults the scope to read", () => {
        expect(
            parsePlanePreviewsConfig({ instances: ["https://plane.example.com"], auth: { oauth: OAUTH } }).oauth,
        ).toEqual([
            {
                instance: "https://plane.example.com",
                clientId: "client",
                redirectUri: "https://element.example.com/plane-oauth-callback.html",
                tokenExchangeUrl: "https://auth.example.com/plane/token",
                scope: "read",
            },
        ]);
    });

    it("reads one OAuth app per instance", () => {
        const config = parsePlanePreviewsConfig({
            instances: ["https://plane.example.com", "http://plane.vm.test", "https://tokens-only.example.com"],
            auth: {
                oauth: [
                    { ...OAUTH, instance: "https://plane.example.com" },
                    {
                        ...OAUTH,
                        instance: "http://plane.vm.test",
                        client_id: "vm-client",
                        token_exchange_url: "https://auth.example.com/vm/token",
                    },
                ],
            },
        });
        expect(
            config.oauth.map(({ instance, clientId, tokenExchangeUrl }) => [instance, clientId, tokenExchangeUrl]),
        ).toEqual([
            ["https://plane.example.com", "client", "https://auth.example.com/plane/token"],
            ["http://plane.vm.test", "vm-client", "https://auth.example.com/vm/token"],
        ]);
    });

    // Lets Element deployments on several hosts share one configuration.
    it("takes OAuth URLs given as paths on Element's origin", () => {
        const config = parsePlanePreviewsConfig(
            {
                instances: ["https://plane.example.com"],
                auth: {
                    oauth: {
                        ...OAUTH,
                        redirect_uri: "/modules/plane-previews/plane-oauth-callback.html",
                        token_exchange_url: "/plane-oauth/token",
                    },
                },
            },
            "https://chat-beta.example.com",
        );
        expect(config.oauth[0].redirectUri).toBe(
            "https://chat-beta.example.com/modules/plane-previews/plane-oauth-callback.html",
        );
        expect(config.oauth[0].tokenExchangeUrl).toBe("https://chat-beta.example.com/plane-oauth/token");
    });

    it("takes OAuth paths on the page's origin by default", () => {
        const config = parsePlanePreviewsConfig({
            instances: ["https://plane.example.com"],
            auth: { oauth: { ...OAUTH, token_exchange_url: "/plane-oauth/token" } },
        });
        expect(config.oauth[0].tokenExchangeUrl).toBe(`${window.location.origin}/plane-oauth/token`);
        // Absolute URLs are kept.
        expect(config.oauth[0].redirectUri).toBe(OAUTH.redirect_uri);
    });

    // Element Desktop serves Element from vector://vector, and only offers personal tokens, which this must not stop.
    it("accepts OAuth paths on Element Desktop's origin", () => {
        expect(() =>
            parsePlanePreviewsConfig(
                {
                    instances: ["https://plane.example.com"],
                    auth: { oauth: { ...OAUTH, redirect_uri: "/modules/plane-previews/plane-oauth-callback.html" } },
                },
                "vector://vector",
            ),
        ).not.toThrow();
    });

    it("takes the only instance for a list of one OAuth app", () => {
        const config = parsePlanePreviewsConfig({ instances: ["https://plane.example.com"], auth: { oauth: [OAUTH] } });
        expect(config.oauth[0].instance).toBe("https://plane.example.com");
    });

    it("keeps an explicit OAuth scope", () => {
        const config = parsePlanePreviewsConfig({
            instances: ["https://plane.example.com"],
            auth: { oauth: { ...OAUTH, scope: "projects:read projects.work_items:read" } },
        });
        expect(config.oauth[0].scope).toBe("projects:read projects.work_items:read");
    });

    it("reads the instance of the OAuth app, as an origin", () => {
        const config = parsePlanePreviewsConfig({
            instances: ["https://plane.example.com", "http://plane.vm.test"],
            auth: { oauth: { ...OAUTH, instance: "HTTP://plane.vm.test/" } },
        });
        expect(config.oauth[0].instance).toBe("http://plane.vm.test");
    });

    it("accepts OAuth only", () => {
        const config = parsePlanePreviewsConfig({
            instances: ["https://plane.example.com"],
            auth: { pat: false, oauth: OAUTH },
        });
        expect(config.pat).toBe(false);
        expect(config.oauth).toHaveLength(1);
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
            "no way to authenticate, with an empty list of OAuth apps",
            { instances: ["https://plane.example.com"], auth: { pat: false, oauth: [] } },
        ],
        [
            "an OAuth app without its instance among several, in a list",
            { instances: ["https://plane.example.com", "http://plane.vm.test"], auth: { oauth: [OAUTH] } },
        ],
        [
            "two OAuth apps on one instance",
            {
                instances: ["https://plane.example.com", "http://plane.vm.test"],
                auth: {
                    oauth: [
                        { ...OAUTH, instance: "https://plane.example.com" },
                        { ...OAUTH, instance: "https://PLANE.example.com/" },
                    ],
                },
            },
        ],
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
            "OAuth with a relative path",
            { instances: ["https://plane.example.com"], auth: { oauth: { ...OAUTH, redirect_uri: "callback.html" } } },
        ],
        [
            "OAuth with a URL without its scheme",
            {
                instances: ["https://plane.example.com"],
                auth: { oauth: { ...OAUTH, token_exchange_url: "//auth.example.com/token" } },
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
