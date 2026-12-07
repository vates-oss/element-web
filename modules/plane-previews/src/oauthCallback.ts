/*
Copyright 2026 Vates

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

/** Channel the callback page sends Plane's answer on. Element tabs of the same origin listen to it. */
export const OAUTH_CALLBACK_CHANNEL = "io.element.element-web-modules.plane-previews.oauth";

/** What Plane answered to the authorization request, as the callback page passes it on. */
export interface OAuthCallbackResult {
    /** The `state` sent with the request, which the module checks. */
    state: string | null;
    /** The authorization code, when the user consented. */
    code?: string;
    /** The OAuth error code, e.g. `access_denied`, when the user refused or the request was invalid. */
    error?: string;
}

/** Read Plane's answer from the query string of the callback page. */
export function readOAuthCallback(search: string): OAuthCallbackResult {
    const params = new URLSearchParams(search);
    const state = params.get("state");
    const code = params.get("code");
    if (code) return { state, code };
    return { state, error: params.get("error") || "missing_code" };
}

/**
 * Run the callback page: pass Plane's answer on to Element, then close the window.
 * A broadcast channel is used rather than `window.opener`: Plane's pages may cut the link to the opener while the
 * window is on them (Cross-Origin-Opener-Policy), and the channel reaches Element whatever the window went through.
 */
export function relayOAuthCallback(win: Window & typeof globalThis): void {
    const result = readOAuthCallback(win.location.search);
    // Keep the code out of the browser history.
    win.history.replaceState(null, "", win.location.pathname);

    const channel = new win.BroadcastChannel(OAUTH_CALLBACK_CHANNEL);
    channel.postMessage(result);
    channel.close();
    win.close();
}
