/*
 * Copyright 2026 Element Creations Ltd.
 *
 * SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
 * Please see LICENSE files in the repository root for full details.
 */

import { composeStories } from "@storybook/react-vite";
import { render, screen, within } from "@test-utils";
import { describe, it, expect } from "vitest";
import React from "react";

import * as stories from "./NotificationListView.stories";

const { Default, Filtered, Empty } = composeStories(stories);

describe("NotificationListView", () => {
    it("calls onItemClick with the id of the notification", async () => {
        render(<Default />);
        (await screen.findByRole("option", { name: /See you tomorrow/ })).click();
        expect(Default.args?.onItemClick).toHaveBeenCalledWith("$5");
    });

    it("says what happened and where, and shows read state and grouping", async () => {
        render(<Default />);
        const mention = await screen.findByRole("option", { name: /Alice mentioned you in Design/ });
        expect(within(mention).getByRole("img", { name: "Unread" })).toBeInTheDocument();
        expect(within(mention).getByText("3")).toBeInTheDocument();

        expect(screen.getByRole("option", { name: /Bob replied in a thread in XO - General/ })).toBeInTheDocument();
        expect(screen.getByRole("option", { name: /Dave replied to you in XO - General/ })).toBeInTheDocument();
        // Direct messages don't repeat the room, named after the sender
        const reaction = screen.getByRole("option", { name: /Carol reacted 👍 to your message/ });
        expect(within(reaction).queryByRole("img", { name: "Unread" })).toBeNull();
        const message = screen.getByRole("option", { name: /See you tomorrow/ });
        expect(within(message).getByText("Erin")).toBeInTheDocument();
        expect(message.textContent).not.toMatch(/ in Erin/);
    });

    it("toggles a filter", () => {
        render(<Filtered />);
        const filters = screen.getByRole("listbox", { name: "Notification filters" });
        expect(within(filters).getByRole("option", { name: "Mentions" })).toHaveAttribute("aria-selected", "true");
        within(filters).getByRole("option", { name: "Reactions" }).click();
        expect(Filtered.args?.onToggleFilter).toHaveBeenCalledWith("reactions");
    });

    it("renders the empty state", () => {
        render(<Empty />);
        expect(screen.getByText("You're all caught up")).toBeInTheDocument();
    });
});
