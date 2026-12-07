/*
Copyright 2026 Vates

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { z } from "zod/mini";

import type { PlaneOAuthConfig } from "./config";
import type { OAuthCallbackResult } from "./oauthCallback";

/**
 * Channel the callback page answers on: `OAUTH_CALLBACK_CHANNEL` of `oauthCallback.ts`. It is copied rather than
 * imported, so that the module and the callback page share no code and each builds into a single file.
 */
const CALLBACK_CHANNEL = "io.element.element-web-modules.plane-previews.oauth";

/** How long the user has to log into Plane and answer the consent screen. */
const AUTHORIZATION_TIMEOUT_MS = 10 * 60_000;
/** How long to wait for the token exchange endpoint. */
const EXCHANGE_TIMEOUT_MS = 10_000;
/** Lifetime assumed when Plane does not give one. */
const DEFAULT_EXPIRES_IN_S = 3600;

/** Tokens Plane issued to the user through the OAuth app. */
export interface OAuthTokenSet {
    accessToken: string;
    refreshToken: string;
    /** When the access token expires, in milliseconds since the epoch. */
    expiresAt: number;
}

/** Why connecting with OAuth failed. */
export type PlaneOAuthFailure =
    /** The user refused on the consent screen. */
    | "denied"
    /** The user did not answer in time, e.g. they closed the window. */
    | "timeout"
    /** Plane or the token exchange endpoint answered an error, or could not be reached. */
    | "failed";

/** Connecting with OAuth failed. */
export class PlaneOAuthError extends Error {
    public constructor(
        public readonly reason: PlaneOAuthFailure,
        message: string,
    ) {
        super(message);
        this.name = "PlaneOAuthError";
    }
}

/** The token exchange endpoint answered an error status. */
export class TokenExchangeError extends Error {
    /**
     * @param error - the OAuth error code from the answer, e.g. `invalid_grant`, if any.
     */
    public constructor(
        public readonly status: number,
        public readonly error: string | undefined,
    ) {
        super(`The token exchange endpoint answered ${status}${error ? ` (${error})` : ""}`);
        this.name = "TokenExchangeError";
    }

    /** Whether Plane refused the code or the refresh token: it expired, was revoked or was already used. */
    public get isInvalidGrant(): boolean {
        return this.error === "invalid_grant";
    }
}

const TokenResponseSchema = z.looseObject({
    access_token: z.string().check(z.minLength(1)),
    refresh_token: z.string().check(z.minLength(1)),
    expires_in: z.optional(z.number()),
});

const ErrorResponseSchema = z.looseObject({ error: z.optional(z.string()) });

/**
 * Connects the user to a Plane instance through its OAuth app (authorization code flow with PKCE), and renews the
 * tokens. The client secret stays in the token exchange endpoint, which this calls instead of Plane's
 * `/auth/o/token/`.
 */
export class PlaneOAuth {
    /**
     * @param createChannel - opens the channel the callback page answers on.
     */
    public constructor(
        private readonly config: PlaneOAuthConfig,
        private readonly createChannel: (name: string) => BroadcastChannel = (name) => new BroadcastChannel(name),
    ) {}

    /** Origin of the Plane instance the OAuth app is registered on. */
    public get instance(): string {
        return this.config.instance;
    }

    /**
     * Open the window the authorization happens in. Call it right from the user's click, or the browser blocks
     * it, then pass it to {@link authorize}.
     * @returns the window, or null if the browser blocked it.
     */
    public static openWindow(): Window | null {
        return window.open("", "plane-oauth", "popup,width=600,height=750");
    }

    /**
     * Send the user to Plane in the given window, wait for their answer on the consent screen, then exchange the
     * code for tokens.
     * @param popup - the window from {@link openWindow}.
     * @param signal - aborts the wait, e.g. when the user cancels.
     * @throws PlaneOAuthError when the user refuses or does not answer, or when the exchange fails; the signal's
     *   reason when it aborts.
     */
    public async authorize(popup: Window, signal?: AbortSignal): Promise<OAuthTokenSet> {
        const state = randomString();
        const verifier = randomString();
        const challenge = await sha256(verifier);

        const url = new URL("/auth/o/authorize-app/", this.config.instance);
        url.search = new URLSearchParams({
            response_type: "code",
            client_id: this.config.clientId,
            redirect_uri: this.config.redirectUri,
            scope: this.config.scope,
            state,
            code_challenge: challenge,
            code_challenge_method: "S256",
        }).toString();

        // Listen before Plane can answer.
        const answer = this.waitForAnswer(state, signal);
        popup.location.href = url.toString();
        const result = await answer;

        if (!result.code) {
            const reason = result.error === "access_denied" ? "denied" : "failed";
            throw new PlaneOAuthError(reason, `Plane answered the authorization with ${result.error}`);
        }
        try {
            return await this.requestTokens({
                grant_type: "authorization_code",
                code: result.code,
                redirect_uri: this.config.redirectUri,
                code_verifier: verifier,
            });
        } catch (error) {
            throw new PlaneOAuthError("failed", `Could not exchange the code: ${error}`);
        }
    }

    /**
     * Get new tokens with a refresh token.
     * @throws TokenExchangeError when the endpoint answers an error, e.g. an invalid grant for a refresh token
     *   that expired or was revoked; another error if it cannot be reached or answers unexpected data.
     */
    public async refresh(refreshToken: string): Promise<OAuthTokenSet> {
        return await this.requestTokens({ grant_type: "refresh_token", refresh_token: refreshToken });
    }

    /** Wait for the callback page to pass on Plane's answer to the request with this state. */
    private waitForAnswer(state: string, signal?: AbortSignal): Promise<OAuthCallbackResult> {
        return new Promise((resolve, reject) => {
            const channel = this.createChannel(CALLBACK_CHANNEL);
            const done = (): void => {
                clearTimeout(timeout);
                signal?.removeEventListener("abort", onAbort);
                channel.close();
            };
            const onAbort = (): void => {
                done();
                reject(signal?.reason);
            };
            const timeout = setTimeout(() => {
                done();
                reject(new PlaneOAuthError("timeout", "The user did not answer the authorization in time"));
            }, AUTHORIZATION_TIMEOUT_MS);

            if (signal?.aborted) return onAbort();
            signal?.addEventListener("abort", onAbort);
            // Answers to other requests, e.g. from another tab, are left to their own listener.
            channel.onmessage = (event: MessageEvent<OAuthCallbackResult>): void => {
                if (event.data?.state !== state) return;
                done();
                resolve(event.data);
            };
        });
    }

    private async requestTokens(params: Record<string, string>): Promise<OAuthTokenSet> {
        const response = await fetch(this.config.tokenExchangeUrl, {
            method: "POST",
            body: new URLSearchParams(params),
            credentials: "omit",
            signal: AbortSignal.timeout(EXCHANGE_TIMEOUT_MS),
        });
        if (!response.ok) {
            const body = ErrorResponseSchema.safeParse(await response.json().catch(() => null));
            throw new TokenExchangeError(response.status, body.success ? body.data.error : undefined);
        }
        const tokens = TokenResponseSchema.parse(await response.json());
        return {
            accessToken: tokens.access_token,
            refreshToken: tokens.refresh_token,
            expiresAt: Date.now() + (tokens.expires_in ?? DEFAULT_EXPIRES_IN_S) * 1000,
        };
    }
}

/** 32 random bytes, base64url-encoded: a PKCE verifier or a state. */
function randomString(): string {
    return base64Url(crypto.getRandomValues(new Uint8Array(32)));
}

/** The PKCE S256 challenge of a verifier. */
async function sha256(value: string): Promise<string> {
    return base64Url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value))));
}

function base64Url(bytes: Uint8Array): string {
    return btoa(String.fromCharCode(...bytes))
        .replace(/\+/g, "-")
        .replace(/\//g, "_")
        .replace(/[=]+$/, "");
}
