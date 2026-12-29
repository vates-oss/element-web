/*
Copyright 2026 Vates

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

// @vitest-environment happy-dom

import { vi, describe, it, expect, beforeEach, afterEach } from "vitest";
import { mockPlatformPeg, stubClient } from "test-utils";

import { MatrixClientPeg } from "../MatrixClientPeg";
import type MatrixChat from "../components/structures/MatrixChat";
import {
    handleMatrixUriAtStartup,
    leaveRelayTab,
    leaveRelayTabAfterMessage,
    listenForRelayedMatrixUris,
} from "./matrixUriRelay";

const ROOM_LINK = "#/matrix-uri?uri=" + encodeURIComponent("matrix:roomid/room:example.org?via=example.org");

describe("matrixUriRelay", () => {
    const showScreen = vi.fn();
    const notifications: Array<{ onclick?: () => void; close: () => void }> = [];
    const MockNotification = vi.fn(function (this: { close: () => void }) {
        this.close = vi.fn();
        notifications.push(this);
    });
    let stopListening: (() => void) | undefined;

    beforeEach(() => {
        stubClient();
        mockPlatformPeg({ supportsNotifications: () => true, maySendNotifications: () => true });
        vi.stubGlobal("Notification", MockNotification);
        vi.spyOn(document, "hasFocus").mockReturnValue(false);
        window.matrixChat = { showScreen } as unknown as MatrixChat;
        window.history.replaceState(null, "", "/" + ROOM_LINK);
    });

    afterEach(() => {
        stopListening?.();
        stopListening = undefined;
        notifications.length = 0;
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
        vi.clearAllMocks();
    });

    describe("handleMatrixUriAtStartup", () => {
        it("does nothing for other locations", async () => {
            window.history.replaceState(null, "", "/#/room/!room:example.org");
            await expect(handleMatrixUriAtStartup()).resolves.toBeUndefined();
            expect(window.location.hash).toBe("#/room/!room:example.org");
        });

        it("opens the link in the tab running the app and notifies the user", async () => {
            stopListening = listenForRelayedMatrixUris();

            await expect(handleMatrixUriAtStartup()).resolves.toEqual({ userInformed: true });

            expect(showScreen).toHaveBeenCalledExactlyOnceWith("room/!room:example.org", { via: "example.org" });
            expect(MockNotification).toHaveBeenCalledTimes(1);

            const focus = vi.spyOn(window, "focus").mockImplementation(() => {});
            notifications[0].onclick!();
            expect(focus).toHaveBeenCalled();
            expect(notifications[0].close).toHaveBeenCalled();
        });

        it("does not notify when the tab running the app already has the focus", async () => {
            vi.mocked(document.hasFocus).mockReturnValue(true);
            stopListening = listenForRelayedMatrixUris();

            await expect(handleMatrixUriAtStartup()).resolves.toEqual({ userInformed: true });
            expect(MockNotification).not.toHaveBeenCalled();
        });

        it("reports that the user was not informed when notifications are not allowed", async () => {
            mockPlatformPeg({ supportsNotifications: () => true, maySendNotifications: () => false });
            stopListening = listenForRelayedMatrixUris();

            await expect(handleMatrixUriAtStartup()).resolves.toEqual({ userInformed: false });
            expect(showScreen).toHaveBeenCalled();
            expect(MockNotification).not.toHaveBeenCalled();
        });

        it("still opens the link when the browser refuses to create the notification", async () => {
            MockNotification.mockImplementationOnce(function () {
                throw new TypeError("Illegal constructor");
            });
            stopListening = listenForRelayedMatrixUris();

            await expect(handleMatrixUriAtStartup()).resolves.toEqual({ userInformed: false });
            expect(showScreen).toHaveBeenCalled();
        });

        it("loads the screen for the link in this tab when no other tab runs the app", async () => {
            await expect(handleMatrixUriAtStartup()).resolves.toBeUndefined();
            expect(window.location.hash).toBe("#/room/!room:example.org?via=example.org");
        });

        it("loads the screen for the link in this tab when the other tab has no session", async () => {
            vi.spyOn(MatrixClientPeg, "get").mockReturnValue(null);
            stopListening = listenForRelayedMatrixUris();

            await expect(handleMatrixUriAtStartup()).resolves.toBeUndefined();
            expect(showScreen).not.toHaveBeenCalled();
        });

        it("stops opening links once told to", async () => {
            listenForRelayedMatrixUris()();
            await expect(handleMatrixUriAtStartup()).resolves.toBeUndefined();
        });

        it("goes home for a malformed link", async () => {
            window.history.replaceState(null, "", "/#/matrix-uri?uri=matrix%3Anope");
            stopListening = listenForRelayedMatrixUris();

            await expect(handleMatrixUriAtStartup()).resolves.toBeUndefined();
            expect(window.location.hash).toBe("#/home");
        });
    });

    describe("leaveRelayTab", () => {
        it.each([
            { length: 1, closes: 1, goesBack: 0 },
            { length: 2, closes: 0, goesBack: 1 },
        ])("with a history of length $length", async ({ length, closes, goesBack }) => {
            const close = vi.spyOn(window, "close").mockImplementation(() => {});
            const back = vi.spyOn(window.history, "back").mockImplementation(() => {});
            vi.spyOn(window.history, "length", "get").mockReturnValue(length);

            await leaveRelayTab();
            expect(close).toHaveBeenCalledTimes(closes);
            expect(back).toHaveBeenCalledTimes(goesBack);
        });

        it("leaves the user time to read the message", async () => {
            vi.useFakeTimers();
            try {
                const close = vi.spyOn(window, "close").mockImplementation(() => {});
                vi.spyOn(window.history, "length", "get").mockReturnValue(1);

                const left = leaveRelayTabAfterMessage();
                await vi.advanceTimersByTimeAsync(2000);
                expect(close).not.toHaveBeenCalled();
                await vi.runAllTimersAsync();
                await left;
                expect(close).toHaveBeenCalled();
            } finally {
                vi.useRealTimers();
            }
        });
    });
});
