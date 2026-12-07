/*
Copyright 2026 Vates

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { afterEach, beforeEach, describe, expect, it, type Mock, vi } from "vitest";

import type { PlaneOAuthConfig } from "./config";
import { OAUTH_CALLBACK_CHANNEL, type OAuthCallbackResult } from "./oauthCallback";
import { PlaneOAuth, PlaneOAuthError, TokenExchangeError } from "./PlaneOAuth";

const CONFIG: PlaneOAuthConfig = {
    instance: "https://plane.example.com",
    clientId: "client",
    redirectUri: "https://element.example.com/modules/plane-previews/plane-oauth-callback.html",
    tokenExchangeUrl: "https://auth.example.com/plane/token",
    scope: "read",
};
const NOW = new Date("2026-12-04T12:00:00Z").getTime();

/** A broadcast channel the test answers on, as the callback page would. */
class FakeChannel {
    public onmessage: ((event: MessageEvent<OAuthCallbackResult>) => void) | null = null;
    public closed = false;
    public constructor(public readonly name: string) {}
    public answer(data: OAuthCallbackResult): void {
        this.onmessage?.({ data } as MessageEvent<OAuthCallbackResult>);
    }
    public close(): void {
        this.closed = true;
    }
}

const json = (status: number, body: unknown): Response =>
    new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

const TOKENS = { access_token: "access", refresh_token: "refresh", expires_in: 36000, token_type: "Bearer" };

describe("PlaneOAuth", () => {
    let fetchMock: Mock<(url: string, init?: RequestInit) => Promise<Response>>;
    let channels: FakeChannel[];
    let oauth: PlaneOAuth;
    let popup: { location: { href: string } };

    beforeEach(() => {
        vi.useFakeTimers({ now: NOW, toFake: ["Date", "setTimeout", "clearTimeout"] });
        fetchMock = vi.fn();
        vi.stubGlobal("fetch", fetchMock);
        channels = [];
        oauth = new PlaneOAuth(CONFIG, (name) => {
            const channel = new FakeChannel(name);
            channels.push(channel);
            return channel as unknown as BroadcastChannel;
        });
        popup = { location: { href: "" } };
    });

    afterEach(() => {
        vi.unstubAllGlobals();
        vi.useRealTimers();
    });

    /** Start an authorization and wait until the window is sent to Plane. */
    const start = async (signal?: AbortSignal) => {
        const tokens = oauth.authorize(popup as unknown as Window, signal);
        // Keep the promise from being reported as unhandled while the test answers.
        tokens.catch(() => {});
        await vi.waitFor(() => expect(popup.location.href).not.toBe(""));
        const url = new URL(popup.location.href);
        return { tokens, url, state: url.searchParams.get("state")!, channel: channels[0] };
    };

    const sentParams = (call = 0): URLSearchParams => fetchMock.mock.calls[call][1]!.body as URLSearchParams;

    it("sends the user to Plane's consent screen with the app's settings, a state and a PKCE challenge", async () => {
        const { url, state, channel } = await start();

        expect(`${url.origin}${url.pathname}`).toBe("https://plane.example.com/auth/o/authorize-app/");
        expect(Object.fromEntries(url.searchParams)).toMatchObject({
            response_type: "code",
            client_id: "client",
            redirect_uri: CONFIG.redirectUri,
            scope: "read",
            code_challenge_method: "S256",
        });
        expect(state).toMatch(/^[A-Za-z0-9_-]{43}$/);
        expect(url.searchParams.get("code_challenge")).toMatch(/^[A-Za-z0-9_-]{43}$/);
        // The callback page and the module use the same channel.
        expect(channel.name).toBe(OAUTH_CALLBACK_CHANNEL);
    });

    it("exchanges the code of its own answer for tokens, with the PKCE verifier", async () => {
        fetchMock.mockResolvedValue(json(200, TOKENS));
        const { tokens, url, state, channel } = await start();

        channel.answer({ state: "another request", code: "other" });
        channel.answer({ state, code: "the-code" });

        await expect(tokens).resolves.toEqual({
            accessToken: "access",
            refreshToken: "refresh",
            // Waiting for the window moved the fake clock on.
            expiresAt: Date.now() + 36_000_000,
        });
        expect(channel.closed).toBe(true);
        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(fetchMock.mock.calls[0][0]).toBe(CONFIG.tokenExchangeUrl);
        expect(fetchMock.mock.calls[0][1]).toMatchObject({ method: "POST", credentials: "omit" });
        const params = sentParams();
        expect(Object.fromEntries(params)).toMatchObject({
            grant_type: "authorization_code",
            code: "the-code",
            redirect_uri: CONFIG.redirectUri,
        });
        // The verifier matches the challenge sent to Plane.
        const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(params.get("code_verifier")!));
        const challenge = btoa(String.fromCharCode(...new Uint8Array(digest)))
            .replace(/\+/g, "-")
            .replace(/\//g, "_")
            .replace(/[=]+$/, "");
        expect(url.searchParams.get("code_challenge")).toBe(challenge);
    });

    it("reports a refusal on the consent screen", async () => {
        const { tokens, state, channel } = await start();

        channel.answer({ state, error: "access_denied" });

        await expect(tokens).rejects.toMatchObject({ name: "PlaneOAuthError", reason: "denied" });
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it("reports another error from Plane as a failure", async () => {
        const { tokens, state, channel } = await start();

        channel.answer({ state, error: "invalid_scope" });

        await expect(tokens).rejects.toMatchObject({ reason: "failed" });
    });

    it("reports a failed exchange", async () => {
        fetchMock.mockResolvedValue(json(401, { error: "invalid_client" }));
        const { tokens, state, channel } = await start();

        channel.answer({ state, code: "the-code" });

        await expect(tokens).rejects.toBeInstanceOf(PlaneOAuthError);
        await expect(tokens).rejects.toMatchObject({ reason: "failed" });
    });

    it("stops waiting when aborted", async () => {
        const controller = new AbortController();
        const { tokens, channel } = await start(controller.signal);

        controller.abort(new Error("cancelled"));

        await expect(tokens).rejects.toThrow("cancelled");
        expect(channel.closed).toBe(true);
    });

    it("gives up when the user does not answer in time", async () => {
        const { tokens, channel } = await start();

        vi.advanceTimersByTime(10 * 60_000);

        await expect(tokens).rejects.toMatchObject({ reason: "timeout" });
        expect(channel.closed).toBe(true);
    });

    describe("refresh", () => {
        it("gets new tokens with a refresh token", async () => {
            fetchMock.mockResolvedValue(json(200, { access_token: "new", refresh_token: "new-refresh" }));

            await expect(oauth.refresh("refresh")).resolves.toEqual({
                accessToken: "new",
                refreshToken: "new-refresh",
                // One hour when Plane does not say.
                expiresAt: NOW + 3_600_000,
            });
            expect(Object.fromEntries(sentParams())).toEqual({ grant_type: "refresh_token", refresh_token: "refresh" });
        });

        it("reports a refresh token Plane no longer accepts", async () => {
            fetchMock.mockResolvedValue(json(400, { error: "invalid_grant" }));

            const error = await oauth.refresh("refresh").catch((e: unknown) => e);

            expect(error).toBeInstanceOf(TokenExchangeError);
            expect((error as TokenExchangeError).isInvalidGrant).toBe(true);
        });

        it("reports an error answer without a body", async () => {
            fetchMock.mockResolvedValue(new Response("Bad gateway", { status: 502 }));

            const error = await oauth.refresh("refresh").catch((e: unknown) => e);

            expect(error).toMatchObject({ status: 502, error: undefined, isInvalidGrant: false });
        });

        it("rejects unexpected data", async () => {
            fetchMock.mockResolvedValue(json(200, { access_token: "new" }));

            await expect(oauth.refresh("refresh")).rejects.toThrow();
        });
    });
});
