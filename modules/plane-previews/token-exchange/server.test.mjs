/*
Copyright 2026 Vates

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

// @vitest-environment node

import { createServer } from "node:http";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createTokenExchangeHandler } from "./server.mjs";

const ELEMENT = "https://element.example.com";
const TOKENS = { access_token: "access", refresh_token: "refresh", expires_in: 36000, token_type: "Bearer" };

/** Start a server on a free port. */
async function listen(handler) {
    const server = createServer((request, response) => void handler(request, response));
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    return { server, url: `http://127.0.0.1:${server.address().port}` };
}

describe("token exchange endpoint", () => {
    let plane;
    let endpoint;
    /** What the fake Plane received. */
    let received;
    let planeAnswer;

    beforeEach(async () => {
        received = [];
        planeAnswer = { status: 200, body: TOKENS };
        plane = await listen(async (request, response) => {
            const chunks = [];
            for await (const chunk of request) chunks.push(chunk);
            received.push({
                method: request.method,
                path: request.url,
                authorization: request.headers.authorization,
                body: Object.fromEntries(new URLSearchParams(Buffer.concat(chunks).toString())),
            });
            response.writeHead(planeAnswer.status, { "Content-Type": "application/json" });
            response.end(JSON.stringify(planeAnswer.body));
        });
        endpoint = await listen(
            createTokenExchangeHandler({
                planeUrl: plane.url,
                clientId: "client",
                clientSecret: "s3cret",
                allowedOrigins: [ELEMENT],
            }),
        );
    });

    afterEach(async () => {
        vi.restoreAllMocks();
        await Promise.all([plane, endpoint].map(({ server }) => new Promise((resolve) => server.close(resolve))));
    });

    const post = (params, origin = ELEMENT) =>
        fetch(endpoint.url, {
            method: "POST",
            headers: { "Content-Type": "application/x-www-form-urlencoded", ...(origin ? { Origin: origin } : {}) },
            body: typeof params === "string" ? params : new URLSearchParams(params),
        });

    it("exchanges a code with the client secret, keeping only the grant's parameters", async () => {
        const response = await post({
            grant_type: "authorization_code",
            code: "the-code",
            redirect_uri: `${ELEMENT}/modules/plane-previews/plane-oauth-callback.html`,
            code_verifier: "verifier",
            client_secret: "forged",
        });

        expect(response.status).toBe(200);
        await expect(response.json()).resolves.toEqual(TOKENS);
        expect(response.headers.get("access-control-allow-origin")).toBe(ELEMENT);
        expect(response.headers.get("cache-control")).toBe("no-store");
        expect(received).toEqual([
            {
                method: "POST",
                path: "/auth/o/token/",
                authorization: `Basic ${Buffer.from("client:s3cret").toString("base64")}`,
                body: {
                    grant_type: "authorization_code",
                    code: "the-code",
                    redirect_uri: `${ELEMENT}/modules/plane-previews/plane-oauth-callback.html`,
                    code_verifier: "verifier",
                },
            },
        ]);
    });

    it("renews tokens with a refresh token", async () => {
        await post({ grant_type: "refresh_token", refresh_token: "refresh" });

        expect(received[0].body).toEqual({ grant_type: "refresh_token", refresh_token: "refresh" });
    });

    it("passes Plane's errors on", async () => {
        planeAnswer = { status: 400, body: { error: "invalid_grant" } };

        const response = await post({ grant_type: "refresh_token", refresh_token: "used" });

        expect(response.status).toBe(400);
        await expect(response.json()).resolves.toEqual({ error: "invalid_grant" });
    });

    it.each([
        ["another grant", { grant_type: "client_credentials" }],
        ["no grant", { code: "the-code" }],
        ["a missing parameter", { grant_type: "authorization_code", code: "the-code", redirect_uri: ELEMENT }],
        ["an inherited name", { grant_type: "toString" }],
    ])("refuses %s without calling Plane", async (_, params) => {
        const response = await post(params);

        expect(response.status).toBe(400);
        expect(received).toEqual([]);
    });

    it("refuses another site", async () => {
        const response = await post({ grant_type: "refresh_token", refresh_token: "refresh" }, "https://evil.test");

        expect(response.status).toBe(403);
        expect(response.headers.get("access-control-allow-origin")).toBeNull();
        expect(received).toEqual([]);
    });

    it("answers the CORS preflight of Element", async () => {
        const response = await fetch(endpoint.url, {
            method: "OPTIONS",
            headers: { "Origin": ELEMENT, "Access-Control-Request-Method": "POST" },
        });

        expect(response.status).toBe(204);
        expect(response.headers.get("access-control-allow-origin")).toBe(ELEMENT);
        expect(response.headers.get("access-control-allow-methods")).toBe("POST");
    });

    it("refuses other methods and large requests", async () => {
        expect((await fetch(endpoint.url, { headers: { Origin: ELEMENT } })).status).toBe(405);
        expect((await post(`grant_type=refresh_token&refresh_token=${"a".repeat(10_000)}`)).status).toBe(413);
        expect(received).toEqual([]);
    });

    it("reports a Plane it cannot reach", async () => {
        vi.spyOn(console, "error").mockImplementation(() => {});
        await new Promise((resolve) => plane.server.close(resolve));

        const response = await post({ grant_type: "refresh_token", refresh_token: "refresh" });

        expect(response.status).toBe(502);
        await expect(response.json()).resolves.toEqual({ error: "plane_unreachable" });
    });
});
