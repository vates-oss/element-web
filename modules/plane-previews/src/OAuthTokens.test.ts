/*
Copyright 2026 Vates

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Level, type SettingsApi, Watchable } from "@element-hq/element-web-module-api";

import { OAUTH_TOKENS_SETTING, OAuthTokens } from "./OAuthTokens";
import { PlaneApiError } from "./PlaneApiError";
import { type OAuthTokenSet, type PlaneOAuth, TokenExchangeError } from "./PlaneOAuth";

const INSTANCE = "https://plane.example.com";
const OTHER = "http://plane.vm.test";
const NOW = new Date("2026-12-04T12:00:00Z").getTime();
const HOUR = 3_600_000;

const tokenSet = (name: string, expiresAt = NOW + HOUR): OAuthTokenSet => ({
    accessToken: `access-${name}`,
    refreshToken: `refresh-${name}`,
    expiresAt,
});

/** Settings API keeping the setting in a watchable, as Element does. */
const createTokens = (stored: Record<string, unknown> | string | null = null) => {
    const setting = new Watchable<string | null>(
        typeof stored === "object" && stored ? JSON.stringify(stored) : stored,
    );
    const settings = {
        getValueWatchable: vi.fn(() => setting),
        setValue: vi.fn(async (_name: string, _roomId: string | null, _level: Level, value: string | null) => {
            setting.value = value;
        }),
    };
    const app = (instance: string) => ({
        instance,
        refresh: vi.fn<PlaneOAuth["refresh"]>(),
        authorize: vi.fn<PlaneOAuth["authorize"]>(),
    });
    const oauth = app(INSTANCE);
    const other = app(OTHER);
    const tokens = new OAuthTokens(settings as unknown as SettingsApi, [oauth, other] as unknown as PlaneOAuth[]);
    return { setting, settings, oauth, other, tokens };
};

const stored = (setting: Watchable<string | null>): Record<string, OAuthTokenSet> => JSON.parse(setting.value!);
const invalidGrant = (): TokenExchangeError => new TokenExchangeError(400, "invalid_grant");
const refused = (): Promise<never> => Promise.reject(new PlaneApiError(401, INSTANCE));

describe("OAuthTokens", () => {
    beforeEach(() => {
        vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it("gives the stored access token as a Bearer header", async () => {
        const { tokens, oauth } = createTokens({ [INSTANCE]: tokenSet("a") });

        await expect(tokens.getAuthHeaders(INSTANCE)).resolves.toEqual({ Authorization: "Bearer access-a" });
        await expect(tokens.getAuthHeaders(OTHER)).resolves.toBeNull();
        expect(tokens.has(INSTANCE)).toBe(true);
        expect(tokens.getState(INSTANCE)).toBe("connected");
        expect(tokens.getState(OTHER)).toBe("missing");
        expect(oauth.refresh).not.toHaveBeenCalled();
    });

    it.each([
        ["not json", "not json"],
        ["a list", "[1]"],
        ["an incomplete token set", { [INSTANCE]: { accessToken: "a", refreshToken: "r" } }],
    ])("ignores an unreadable setting: %s", async (_, value) => {
        const { tokens } = createTokens(value);
        await expect(tokens.getAuthHeaders(INSTANCE)).resolves.toBeNull();
        expect(tokens.has(INSTANCE)).toBe(false);
    });

    it("renews an access token that expires within a minute, once for requests at the same time", async () => {
        const { tokens, oauth, setting, settings } = createTokens({
            [INSTANCE]: tokenSet("a", NOW + 30_000),
            [OTHER]: tokenSet("other"),
        });
        oauth.refresh.mockResolvedValue(tokenSet("b", NOW + 10 * HOUR));
        const revision = tokens.revision;

        const headers = await Promise.all([tokens.getAuthHeaders(INSTANCE), tokens.getAuthHeaders(INSTANCE)]);

        expect(headers).toEqual([{ Authorization: "Bearer access-b" }, { Authorization: "Bearer access-b" }]);
        expect(oauth.refresh).toHaveBeenCalledTimes(1);
        expect(oauth.refresh).toHaveBeenCalledWith("refresh-a");
        expect(settings.setValue).toHaveBeenCalledWith(OAUTH_TOKENS_SETTING, null, Level.DEVICE, expect.any(String));
        expect(stored(setting)).toEqual({ [INSTANCE]: tokenSet("b", NOW + 10 * HOUR), [OTHER]: tokenSet("other") });
        // A renewal is not a new connection.
        expect(tokens.revision).toBe(revision);
        // The new token is used without renewing again.
        await tokens.getAuthHeaders(INSTANCE);
        expect(oauth.refresh).toHaveBeenCalledTimes(1);
    });

    it("turns the account to rejected when Plane no longer accepts the refresh token", async () => {
        const { tokens, oauth } = createTokens({ [INSTANCE]: tokenSet("a", NOW - 1) });
        oauth.refresh.mockRejectedValue(invalidGrant());
        const changes = tokens.changes.value;

        await expect(tokens.getAuthHeaders(INSTANCE)).resolves.toBeNull();

        expect(tokens.getState(INSTANCE)).toBe("rejected");
        expect(tokens.changes.value).toBeGreaterThan(changes);
        // No more renewals until the user connects again.
        await expect(tokens.getAuthHeaders(INSTANCE)).resolves.toBeNull();
        expect(oauth.refresh).toHaveBeenCalledTimes(1);
    });

    it("uses the tokens another tab renewed first with the same refresh token", async () => {
        const { tokens, oauth, setting } = createTokens({ [INSTANCE]: tokenSet("a", NOW - 1) });
        oauth.refresh.mockImplementation(async () => {
            // Another tab renews and stores its tokens while this renewal is under way.
            setting.value = JSON.stringify({ [INSTANCE]: tokenSet("other-tab", NOW + HOUR) });
            throw invalidGrant();
        });

        await expect(tokens.getAuthHeaders(INSTANCE)).resolves.toEqual({ Authorization: "Bearer access-other-tab" });
        expect(tokens.getState(INSTANCE)).toBe("connected");
    });

    it("fails the request, without rejecting the account, when the exchange endpoint cannot be reached", async () => {
        const { tokens, oauth } = createTokens({ [INSTANCE]: tokenSet("a", NOW - 1) });
        oauth.refresh.mockRejectedValue(new TypeError("Failed to fetch"));

        await expect(tokens.getAuthHeaders(INSTANCE)).rejects.toThrow("Failed to fetch");
        expect(tokens.getState(INSTANCE)).toBe("connected");
    });

    it("saves and removes tokens, as connections", async () => {
        const { tokens, setting } = createTokens({ [OTHER]: tokenSet("other") });
        const revision = tokens.revision;

        await tokens.setTokens(INSTANCE, tokenSet("a"));
        expect(stored(setting)).toEqual({ [OTHER]: tokenSet("other"), [INSTANCE]: tokenSet("a") });
        expect(tokens.revision).toBe(revision + 1);

        await tokens.setTokens(INSTANCE, null);
        expect(stored(setting)).toEqual({ [OTHER]: tokenSet("other") });
        expect(tokens.getState(INSTANCE)).toBe("missing");
        expect(tokens.revision).toBe(revision + 2);
    });

    it("connects to each instance through its own OAuth app", async () => {
        const { tokens, oauth, other, setting } = createTokens();
        other.authorize.mockResolvedValue(tokenSet("other"));
        const popup = {} as Window;

        await tokens.connect(OTHER, popup);

        expect(other.authorize).toHaveBeenCalledWith(popup, undefined);
        expect(oauth.authorize).not.toHaveBeenCalled();
        expect(stored(setting)).toEqual({ [OTHER]: tokenSet("other") });
    });

    it("supports only the instances with an OAuth app", async () => {
        const { tokens } = createTokens();
        expect(tokens.supports(INSTANCE)).toBe(true);
        expect(tokens.supports(OTHER)).toBe(true);
        expect(tokens.supports("https://third.example.com")).toBe(false);
        await expect(tokens.connect("https://third.example.com", {} as Window)).rejects.toThrow();
    });

    it("renews the tokens of an instance through its own OAuth app", async () => {
        const { tokens, oauth, other } = createTokens({ [OTHER]: tokenSet("a", NOW - 1) });
        other.refresh.mockResolvedValue(tokenSet("b"));

        await expect(tokens.getAuthHeaders(OTHER)).resolves.toEqual({ Authorization: "Bearer access-b" });
        expect(other.refresh).toHaveBeenCalledWith("refresh-a");
        expect(oauth.refresh).not.toHaveBeenCalled();
    });

    it("turns the account to rejected when its instance no longer has an OAuth app", async () => {
        const third = "https://third.example.com";
        const { tokens, oauth, other } = createTokens({ [third]: tokenSet("a", NOW - 1) });

        await expect(tokens.getAuthHeaders(third)).resolves.toBeNull();
        expect(tokens.getState(third)).toBe("rejected");
        expect(oauth.refresh).not.toHaveBeenCalled();
        expect(other.refresh).not.toHaveBeenCalled();
    });

    it("clears a rejection when the user connects again", async () => {
        const { tokens, oauth } = createTokens({ [INSTANCE]: tokenSet("a", NOW - 1) });
        oauth.refresh.mockRejectedValue(invalidGrant());
        await tokens.getAuthHeaders(INSTANCE);

        await tokens.setTokens(INSTANCE, tokenSet("b"));

        expect(tokens.getState(INSTANCE)).toBe("connected");
        await expect(tokens.getAuthHeaders(INSTANCE)).resolves.toEqual({ Authorization: "Bearer access-b" });
    });

    describe("checkRefusal", () => {
        it("keeps a connection whose access token Plane still accepts", async () => {
            const { tokens, oauth } = createTokens({ [INSTANCE]: tokenSet("a") });
            const getUser = vi.fn(async () => ({ id: "u" }));

            await tokens.checkRefusal(INSTANCE, getUser);

            expect(getUser).toHaveBeenCalledWith({ Authorization: "Bearer access-a" });
            expect(oauth.refresh).not.toHaveBeenCalled();
            expect(tokens.getState(INSTANCE)).toBe("connected");
        });

        it("renews an access token Plane refuses", async () => {
            const { tokens, oauth } = createTokens({ [INSTANCE]: tokenSet("a") });
            oauth.refresh.mockResolvedValue(tokenSet("b"));

            await tokens.checkRefusal(INSTANCE, refused);

            expect(tokens.getState(INSTANCE)).toBe("connected");
            await expect(tokens.getAuthHeaders(INSTANCE)).resolves.toEqual({ Authorization: "Bearer access-b" });
        });

        it("turns the account to rejected when the renewal is refused too", async () => {
            const { tokens, oauth } = createTokens({ [INSTANCE]: tokenSet("a") });
            oauth.refresh.mockRejectedValue(invalidGrant());

            await tokens.checkRefusal(INSTANCE, refused);

            expect(tokens.getState(INSTANCE)).toBe("rejected");
        });

        it("checks an access token at most every 15 minutes", async () => {
            const { tokens } = createTokens({ [INSTANCE]: tokenSet("a") });
            const getUser = vi.fn(async () => ({ id: "u" }));

            await tokens.checkRefusal(INSTANCE, getUser);
            await tokens.checkRefusal(INSTANCE, getUser);
            expect(getUser).toHaveBeenCalledTimes(1);

            vi.setSystemTime(NOW + 15 * 60_000);
            await tokens.checkRefusal(INSTANCE, getUser);
            expect(getUser).toHaveBeenCalledTimes(2);
        });

        it("checks again on the next refusal when Plane could not be reached", async () => {
            const { tokens, oauth } = createTokens({ [INSTANCE]: tokenSet("a") });
            const getUser = vi.fn(() => Promise.reject(new TypeError("Failed to fetch")));

            await tokens.checkRefusal(INSTANCE, getUser);
            await tokens.checkRefusal(INSTANCE, getUser);

            expect(getUser).toHaveBeenCalledTimes(2);
            expect(oauth.refresh).not.toHaveBeenCalled();
        });

        it("does nothing without tokens", async () => {
            const { tokens } = createTokens();
            const getUser = vi.fn(refused);

            await tokens.checkRefusal(INSTANCE, getUser);

            expect(getUser).not.toHaveBeenCalled();
        });
    });
});
