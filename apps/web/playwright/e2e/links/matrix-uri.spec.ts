/*
Copyright 2026 Vates

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { test, expect } from "../../element-web-test";

test.describe("matrix: links opened by the browser", () => {
    test.use({ displayName: "Alice" });

    /** The URL the browser opens for a link to a room, once the app is registered as the handler for them. */
    const getHandlerUrl = (roomId: string): string =>
        `/#/matrix-uri?uri=${encodeURIComponent(`matrix:roomid/${roomId.slice(1)}`)}`;

    test("should open in the tab already running the app", async ({ page, context, user, app }) => {
        const roomId = await app.client.createRoom({ name: "Linked room" });
        await app.viewRoomByName("Linked room");
        await page.goto("/#/home");
        await expect(page.getByRole("heading", { name: "Welcome Alice" })).toBeVisible();

        const newTab = await context.newPage();
        // Playwright's new tabs have about:blank in their history, so go back to it like for a link in the same tab
        await newTab.goto(getHandlerUrl(roomId));

        await expect(page).toHaveURL(new RegExp(`#/room/${roomId}`));
        await expect(page.getByRole("banner").getByText("Linked room")).toBeVisible();
        await expect(newTab).toHaveURL("about:blank");
    });

    test("should load the app when it is not running", async ({ page, user, app }) => {
        const roomId = await app.client.createRoom({ name: "Linked room" });
        await page.goto("about:blank");
        await page.goto(getHandlerUrl(roomId));

        await expect(page).toHaveURL(new RegExp(`#/room/${roomId}`));
        await expect(page.getByRole("banner").getByText("Linked room")).toBeVisible();
    });
});
