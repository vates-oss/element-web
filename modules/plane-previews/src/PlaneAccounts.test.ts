/*
Copyright 2026 Vates

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { describe, expect, it, vi } from "vitest";
import { Watchable } from "@element-hq/element-web-module-api";

import type { OAuthTokens } from "./OAuthTokens";
import type { AccountState, PersonalTokens } from "./PersonalTokens";
import { PlaneAccounts } from "./PlaneAccounts";
import type { PlaneApiClient } from "./PlaneApiClient";

const INSTANCE = "https://plane.example.com";

const fakePersonal = (state: AccountState = "connected") => ({
    changes: new Watchable(0),
    revision: 1,
    getAuthHeaders: vi.fn(async () => (state === "missing" ? null : { "X-API-Key": "plane_api_a" })),
    getState: vi.fn(() => state),
    getToken: vi.fn(() => (state === "missing" ? undefined : "plane_api_a")),
    setToken: vi.fn(async () => {}),
    checkRefusal: vi.fn(async (_instance: string, getUser: (token: string) => Promise<unknown>) => {
        await getUser("plane_api_a");
    }),
});

const fakeOAuth = (connected: boolean, state: AccountState = "connected") => ({
    changes: new Watchable(0),
    revision: 2,
    has: vi.fn(() => connected),
    supports: vi.fn((instance: string) => instance === INSTANCE),
    connect: vi.fn(async () => {}),
    setTokens: vi.fn(async () => {}),
    getAuthHeaders: vi.fn(async () => ({ Authorization: "Bearer access" })),
    getState: vi.fn(() => state),
    checkRefusal: vi.fn(async (_instance: string, getUser: (headers: Record<string, string>) => Promise<unknown>) => {
        await getUser({ Authorization: "Bearer access" });
    }),
});

const accountsOf = (personal?: ReturnType<typeof fakePersonal>, oauth?: ReturnType<typeof fakeOAuth>) =>
    new PlaneAccounts(personal as unknown as PersonalTokens, oauth as unknown as OAuthTokens);

const client = () => ({
    getUser: vi.fn(async () => ({ id: "u" })),
    getApiTokenUser: vi.fn(async () => ({ id: "u" })),
});

describe("PlaneAccounts", () => {
    it("uses the OAuth connection of an instance when there is one", async () => {
        const accounts = accountsOf(fakePersonal(), fakeOAuth(true, "rejected"));

        await expect(accounts.getAuthHeaders(INSTANCE)).resolves.toEqual({ Authorization: "Bearer access" });
        expect(accounts.getState(INSTANCE)).toBe("rejected");
    });

    it("uses the personal token otherwise", async () => {
        const accounts = accountsOf(fakePersonal(), fakeOAuth(false));

        await expect(accounts.getAuthHeaders(INSTANCE)).resolves.toEqual({ "X-API-Key": "plane_api_a" });
        expect(accounts.getState(INSTANCE)).toBe("connected");
    });

    it("has no credential when the configuration enables neither", async () => {
        const accounts = accountsOf();

        await expect(accounts.getAuthHeaders(INSTANCE)).resolves.toBeNull();
        expect(accounts.getState(INSTANCE)).toBe("missing");
        expect(accounts.revision).toBe(0);
    });

    it("checks a refused credential with the matching request", async () => {
        const api = client();
        const oauthAccounts = accountsOf(fakePersonal(), fakeOAuth(true));
        await oauthAccounts.checkRefusal(INSTANCE, api as unknown as PlaneApiClient);
        expect(api.getUser).toHaveBeenCalledWith(INSTANCE, { Authorization: "Bearer access" });

        const personalAccounts = accountsOf(fakePersonal(), fakeOAuth(false));
        await personalAccounts.checkRefusal(INSTANCE, api as unknown as PlaneApiClient);
        expect(api.getApiTokenUser).toHaveBeenCalledWith(INSTANCE, "plane_api_a");
    });

    it("follows the changes and the revisions of both", () => {
        const personal = fakePersonal();
        const oauth = fakeOAuth(true);
        const accounts = accountsOf(personal, oauth);
        const onChange = vi.fn();
        accounts.changes.watch(onChange);

        personal.changes.value += 1;
        oauth.changes.value += 1;

        expect(onChange).toHaveBeenCalledTimes(2);
        expect(accounts.revision).toBe(3);
    });

    it("tells which ways to connect an instance has", () => {
        const both = accountsOf(fakePersonal(), fakeOAuth(false));
        expect(both.canUsePersonalToken).toBe(true);
        expect(both.canUseOAuth(INSTANCE)).toBe(true);
        expect(both.canUseOAuth("http://plane.vm.test")).toBe(false);
        expect(both.canConnect("http://plane.vm.test")).toBe(true);

        const oauthOnly = accountsOf(undefined, fakeOAuth(false));
        expect(oauthOnly.canUsePersonalToken).toBe(false);
        expect(oauthOnly.canConnect(INSTANCE)).toBe(true);
        expect(oauthOnly.canConnect("http://plane.vm.test")).toBe(false);
    });

    it("drops the OAuth connection when the user connects with a personal token", async () => {
        const personal = fakePersonal("missing");
        const oauth = fakeOAuth(true);

        await accountsOf(personal, oauth).connectWithToken(INSTANCE, "plane_api_b");

        expect(personal.setToken).toHaveBeenCalledWith(INSTANCE, "plane_api_b");
        expect(oauth.setTokens).toHaveBeenCalledWith(INSTANCE, null);
    });

    it("drops the personal token when the user connects with OAuth", async () => {
        const personal = fakePersonal();
        const oauth = fakeOAuth(false);
        const popup = {} as Window;
        const signal = new AbortController().signal;

        await accountsOf(personal, oauth).connectWithOAuth(INSTANCE, popup, signal);

        expect(oauth.connect).toHaveBeenCalledWith(INSTANCE, popup, signal);
        expect(personal.setToken).toHaveBeenCalledWith(INSTANCE, null);
    });

    it("keeps the personal token when connecting with OAuth fails", async () => {
        const personal = fakePersonal();
        const oauth = fakeOAuth(false);
        oauth.connect.mockRejectedValue(new Error("denied"));

        await expect(accountsOf(personal, oauth).connectWithOAuth(INSTANCE, {} as Window)).rejects.toThrow("denied");
        expect(personal.setToken).not.toHaveBeenCalled();
    });

    it("refuses a way to connect the configuration does not allow", async () => {
        await expect(accountsOf(undefined, fakeOAuth(false)).connectWithToken(INSTANCE, "t")).rejects.toThrow();
        await expect(
            accountsOf(fakePersonal(), fakeOAuth(false)).connectWithOAuth("http://plane.vm.test", {} as Window),
        ).rejects.toThrow();
    });

    it("tells how the user is connected", () => {
        expect(accountsOf(fakePersonal(), fakeOAuth(true)).getMode(INSTANCE)).toBe("oauth");
        expect(accountsOf(fakePersonal(), fakeOAuth(false)).getMode(INSTANCE)).toBe("token");
        expect(accountsOf(fakePersonal("missing"), fakeOAuth(false)).getMode(INSTANCE)).toBeUndefined();
        expect(accountsOf().getMode(INSTANCE)).toBeUndefined();
    });

    it("forgets the credential on disconnection", async () => {
        const personal = fakePersonal("missing");
        const oauth = fakeOAuth(true);
        await accountsOf(personal, oauth).disconnect(INSTANCE);
        expect(oauth.setTokens).toHaveBeenCalledWith(INSTANCE, null);
        expect(personal.setToken).not.toHaveBeenCalled();

        const tokenOnly = fakePersonal();
        await accountsOf(tokenOnly, fakeOAuth(false)).disconnect(INSTANCE);
        expect(tokenOnly.setToken).toHaveBeenCalledWith(INSTANCE, null);
    });
});
