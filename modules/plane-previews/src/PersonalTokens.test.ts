/*
Copyright 2026 Vates

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { afterEach, describe, expect, it, vi } from "vitest";
import { Level, type SettingsApi, Watchable } from "@element-hq/element-web-module-api";

import { API_TOKENS_SETTING, PersonalTokens } from "./PersonalTokens";
import { PlaneApiError } from "./PlaneApiError";

const INSTANCE = "https://plane.example.com";
const OTHER = "http://plane.vm.test";

/** Settings API keeping the setting in a watchable, as Element does. */
const createSettings = (stored: string | null = null) => {
    const setting = new Watchable<string | null>(stored);
    const settings = {
        registerSettings: vi.fn(),
        getValueWatchable: vi.fn(() => setting),
        setValue: vi.fn(async (_name: string, _roomId: string | null, _level: Level, value: string | null) => {
            setting.value = value;
        }),
    };
    return { setting, settings, tokens: new PersonalTokens(settings as unknown as SettingsApi) };
};

const refused = (): Promise<never> => Promise.reject(new PlaneApiError(403, INSTANCE));

describe("PersonalTokens", () => {
    afterEach(() => {
        vi.useRealTimers();
    });

    it("registers a device-level setting", () => {
        const { settings } = createSettings();
        expect(settings.registerSettings).toHaveBeenCalledWith({
            [API_TOKENS_SETTING]: { default: null, supportedLevels: [Level.DEVICE] },
        });
    });

    it("gives the stored token as an API key header", async () => {
        const { tokens } = createSettings(JSON.stringify({ [INSTANCE]: "plane_api_a" }));

        await expect(tokens.getAuthHeaders(INSTANCE)).resolves.toEqual({ "X-API-Key": "plane_api_a" });
        await expect(tokens.getAuthHeaders(OTHER)).resolves.toBeNull();
        expect(tokens.getState(INSTANCE)).toBe("connected");
        expect(tokens.getState(OTHER)).toBe("missing");
    });

    it.each([["not json"], ["[1]"], ['"text"'], [JSON.stringify({ [INSTANCE]: 42 })]])(
        "ignores an unreadable setting: %s",
        async (stored) => {
            const { tokens } = createSettings(stored);
            await expect(tokens.getAuthHeaders(INSTANCE)).resolves.toBeNull();
        },
    );

    it("saves a token on the device, and removes it", async () => {
        const { settings, tokens } = createSettings(JSON.stringify({ [OTHER]: "plane_api_other" }));

        await tokens.setToken(INSTANCE, "plane_api_a");
        expect(settings.setValue).toHaveBeenLastCalledWith(
            API_TOKENS_SETTING,
            null,
            Level.DEVICE,
            JSON.stringify({ [OTHER]: "plane_api_other", [INSTANCE]: "plane_api_a" }),
        );
        expect(tokens.getToken(INSTANCE)).toBe("plane_api_a");

        await tokens.setToken(INSTANCE, null);
        expect(tokens.getState(INSTANCE)).toBe("missing");
        expect(tokens.getToken(OTHER)).toBe("plane_api_other");
    });

    it("signals token changes, and follows changes made elsewhere", () => {
        const { setting, tokens } = createSettings();
        const revision = tokens.revision;
        const listener = vi.fn();
        tokens.changes.watch(listener);

        setting.value = JSON.stringify({ [INSTANCE]: "plane_api_b" });

        expect(tokens.getToken(INSTANCE)).toBe("plane_api_b");
        expect(tokens.revision).toBe(revision + 1);
        expect(listener).toHaveBeenCalledTimes(1);
    });

    describe("checkRefusal", () => {
        it("marks a token Plane refuses as rejected, until it is replaced", async () => {
            const { tokens } = createSettings(JSON.stringify({ [INSTANCE]: "plane_api_a" }));
            const revision = tokens.revision;
            const getUser = vi.fn(refused);

            await tokens.checkRefusal(INSTANCE, getUser);
            expect(getUser).toHaveBeenCalledWith("plane_api_a");
            expect(tokens.getState(INSTANCE)).toBe("rejected");
            // Only the state changed, so messages need not be mounted again.
            expect(tokens.revision).toBe(revision);

            await tokens.setToken(INSTANCE, "plane_api_b");
            expect(tokens.getState(INSTANCE)).toBe("connected");
        });

        it("keeps a token Plane accepts, and does not check it again for 15 minutes", async () => {
            vi.useFakeTimers({ toFake: ["Date"] });
            const { tokens } = createSettings(JSON.stringify({ [INSTANCE]: "plane_api_a" }));
            const getUser = vi.fn().mockResolvedValueOnce({ id: "u" }).mockImplementation(refused);

            await tokens.checkRefusal(INSTANCE, getUser);
            vi.advanceTimersByTime(15 * 60_000 - 1);
            await tokens.checkRefusal(INSTANCE, getUser);
            expect(tokens.getState(INSTANCE)).toBe("connected");
            expect(getUser).toHaveBeenCalledTimes(1);

            vi.advanceTimersByTime(1);
            await tokens.checkRefusal(INSTANCE, getUser);
            expect(tokens.getState(INSTANCE)).toBe("rejected");
        });

        it("checks again on the next refusal when Plane gave no answer", async () => {
            const { tokens } = createSettings(JSON.stringify({ [INSTANCE]: "plane_api_a" }));
            const getUser = vi.fn().mockRejectedValueOnce(new TypeError("Failed to fetch")).mockImplementation(refused);

            await tokens.checkRefusal(INSTANCE, getUser);
            expect(tokens.getState(INSTANCE)).toBe("connected");
            await tokens.checkRefusal(INSTANCE, getUser);
            expect(tokens.getState(INSTANCE)).toBe("rejected");
        });

        it("does nothing without a token", async () => {
            const { tokens } = createSettings();
            const getUser = vi.fn(refused);

            await tokens.checkRefusal(INSTANCE, getUser);
            expect(getUser).not.toHaveBeenCalled();
            expect(tokens.getState(INSTANCE)).toBe("missing");
        });
    });
});
