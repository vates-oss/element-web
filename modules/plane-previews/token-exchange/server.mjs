#!/usr/bin/env node
/*
Copyright 2026 Vates

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

/**
 * Example token exchange endpoint for the Plane previews module: it holds the OAuth app's client secret, which must
 * not reach the browser, and forwards the module's token requests to Plane's `/auth/o/token/`.
 *
 * It needs Node.js 18 or later and no dependency. Configure it with environment variables:
 * - PLANE_URL: origin of the Plane instance, e.g. https://plane.example.com;
 * - CLIENT_ID and CLIENT_SECRET: the OAuth app registered in Plane;
 * - ALLOWED_ORIGINS: comma-separated origins of Element Web allowed to call it, e.g. https://element.example.com;
 * - PORT: port to listen on, 8787 by default.
 *
 * Serve it over HTTPS in production, e.g. behind your reverse proxy.
 */

import { createServer } from "node:http";
import { pathToFileURL } from "node:url";

/** Largest request body accepted: token requests are a few hundred bytes. */
const MAX_BODY_BYTES = 8 * 1024;
/** How long to wait for Plane. */
const PLANE_TIMEOUT_MS = 10_000;

/** The parameters forwarded to Plane for each grant; anything else in the request is dropped. */
const GRANTS = {
    authorization_code: ["code", "redirect_uri", "code_verifier"],
    refresh_token: ["refresh_token"],
};

/**
 * Create the request handler.
 * @param {object} options
 * @param {string} options.planeUrl - origin of the Plane instance.
 * @param {string} options.clientId - client id of the OAuth app.
 * @param {string} options.clientSecret - client secret of the OAuth app.
 * @param {string[]} options.allowedOrigins - origins of Element Web allowed to call the endpoint.
 * @returns {(request: import("node:http").IncomingMessage, response: import("node:http").ServerResponse) => Promise<void>}
 */
export function createTokenExchangeHandler({ planeUrl, clientId, clientSecret, allowedOrigins }) {
    const tokenUrl = new URL("/auth/o/token/", planeUrl);
    const authorization = `Basic ${Buffer.from(`${encodeURIComponent(clientId)}:${encodeURIComponent(clientSecret)}`).toString("base64")}`;

    return async (request, response) => {
        const origin = request.headers.origin;
        // Browsers send the origin: only Element Web is let through. Other clients can omit it, but they still
        // need a code or a refresh token Plane issued for this app.
        if (origin !== undefined && !allowedOrigins.includes(origin)) {
            return send(response, 403, { error: "origin_not_allowed" });
        }
        if (origin !== undefined) {
            response.setHeader("Access-Control-Allow-Origin", origin);
            response.setHeader("Vary", "Origin");
        }

        if (request.method === "OPTIONS") {
            response.setHeader("Access-Control-Allow-Methods", "POST");
            response.setHeader("Access-Control-Allow-Headers", "Content-Type");
            response.setHeader("Access-Control-Max-Age", "600");
            response.writeHead(204).end();
            return;
        }
        if (request.method !== "POST") return send(response, 405, { error: "method_not_allowed" });

        let params;
        try {
            params = new URLSearchParams(await readBody(request));
        } catch {
            return send(response, 413, { error: "request_too_large" });
        }
        const grantType = params.get("grant_type");
        const fields = Object.hasOwn(GRANTS, grantType ?? "") ? GRANTS[grantType] : undefined;
        if (!fields || fields.some((field) => !params.get(field))) {
            return send(response, 400, { error: "invalid_request" });
        }

        const body = new URLSearchParams({ grant_type: grantType });
        for (const field of fields) body.set(field, params.get(field));

        let plane;
        try {
            plane = await fetch(tokenUrl, {
                method: "POST",
                headers: {
                    "Authorization": authorization,
                    "Content-Type": "application/x-www-form-urlencoded",
                    "Accept": "application/json",
                },
                body,
                signal: AbortSignal.timeout(PLANE_TIMEOUT_MS),
            });
        } catch (error) {
            // Never log the request: it carries a code or a refresh token.
            console.error(`Could not reach Plane: ${error}`);
            return send(response, 502, { error: "plane_unreachable" });
        }

        // Pass Plane's answer on as is: the tokens, or an OAuth error such as invalid_grant.
        const text = await plane.text();
        response.writeHead(plane.status, {
            "Content-Type": plane.headers.get("Content-Type") ?? "application/json",
            "Cache-Control": "no-store",
        });
        response.end(text);
    };
}

/** @returns {Promise<string>} */
function readBody(request) {
    return new Promise((resolve, reject) => {
        const chunks = [];
        let size = 0;
        request.on("data", (chunk) => {
            size += chunk.length;
            // Past the limit, the rest is read and dropped, so that the answer can still be sent.
            if (size <= MAX_BODY_BYTES) chunks.push(chunk);
        });
        request.on("end", () => {
            if (size > MAX_BODY_BYTES) reject(new Error("Request too large"));
            else resolve(Buffer.concat(chunks).toString("utf8"));
        });
        request.on("error", reject);
    });
}

function send(response, status, body) {
    response.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
    response.end(JSON.stringify(body));
}

function requireEnv(name) {
    const value = process.env[name];
    if (!value) {
        console.error(`Missing environment variable ${name}`);
        process.exit(1);
    }
    return value;
}

// Run as a server when started directly, e.g. `node server.mjs`.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    const handler = createTokenExchangeHandler({
        planeUrl: requireEnv("PLANE_URL"),
        clientId: requireEnv("CLIENT_ID"),
        clientSecret: requireEnv("CLIENT_SECRET"),
        allowedOrigins: requireEnv("ALLOWED_ORIGINS")
            .split(",")
            .map((origin) => origin.trim())
            .filter(Boolean),
    });
    const port = Number(process.env.PORT ?? 8787);
    createServer((request, response) => void handler(request, response)).listen(port, () => {
        console.log(`Plane token exchange endpoint listening on port ${port}`);
    });
}
