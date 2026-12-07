/*
Copyright 2026 Vates

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { describe, expect, it, vi } from "vitest";

import { OAUTH_CALLBACK_CHANNEL, readOAuthCallback, relayOAuthCallback } from "./oauthCallback";

describe("readOAuthCallback", () => {
    it("reads the code and the state", () => {
        expect(readOAuthCallback("?code=abc&state=xyz")).toEqual({ state: "xyz", code: "abc" });
    });

    it("reads an error", () => {
        expect(readOAuthCallback("?error=access_denied&state=xyz")).toEqual({ state: "xyz", error: "access_denied" });
    });

    it("reports an answer without a code or an error", () => {
        expect(readOAuthCallback("")).toEqual({ state: null, error: "missing_code" });
    });
});

describe("relayOAuthCallback", () => {
    it("sends the answer on the channel, removes the code from the address and closes the window", () => {
        const channels: { name: string; messages: unknown[]; closed: boolean }[] = [];
        class FakeChannel {
            private readonly record: (typeof channels)[number];
            public constructor(name: string) {
                this.record = { name, messages: [], closed: false };
                channels.push(this.record);
            }
            public postMessage(message: unknown): void {
                this.record.messages.push(message);
            }
            public close(): void {
                this.record.closed = true;
            }
        }
        const win = {
            location: { search: "?code=abc&state=xyz", pathname: "/modules/plane-previews/plane-oauth-callback.html" },
            history: { replaceState: vi.fn() },
            BroadcastChannel: FakeChannel,
            close: vi.fn(),
        };

        relayOAuthCallback(win as unknown as Window & typeof globalThis);

        expect(channels).toEqual([
            { name: OAUTH_CALLBACK_CHANNEL, messages: [{ state: "xyz", code: "abc" }], closed: true },
        ]);
        expect(win.history.replaceState).toHaveBeenCalledWith(
            null,
            "",
            "/modules/plane-previews/plane-oauth-callback.html",
        );
        expect(win.close).toHaveBeenCalled();
    });
});
