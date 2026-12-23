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

import * as stories from "./ActivityListView.stories";

const { Default, UnreadThreads, Empty } = composeStories(stories);

describe("ActivityListView", () => {
    it("calls onItemClick with the id of the notification", async () => {
        render(<Default />);
        (await screen.findByRole("option", { name: /See you tomorrow/ })).click();
        expect(Default.args?.onItemClick).toHaveBeenCalledWith("$5");
    });

    it("says what happened and where, and shows read state and grouping", async () => {
        render(<Default />);
        const mention = await screen.findByRole("option", { name: /Alice mentioned you 3 times in Design/ });
        expect(within(mention).getByRole("img", { name: "Unread" })).toBeInTheDocument();

        expect(screen.getByRole("option", { name: /Bob replied in a thread in XO - General/ })).toBeInTheDocument();
        expect(screen.getByRole("option", { name: /Dave replied to you in XO - General/ })).toBeInTheDocument();
        // Direct messages don't repeat the room, named after the sender
        const reaction = screen.getByRole("option", { name: /Carol reacted 👍 to your message/ });
        expect(within(reaction).queryByRole("img", { name: "Unread" })).toBeNull();
        const message = screen.getByRole("option", { name: /See you tomorrow/ });
        expect(within(message).getByText("Erin")).toBeInTheDocument();
        expect(message.textContent).not.toMatch(/ in Erin/);
    });

    it("selects a tab", () => {
        render(<Default />);
        const tabs = screen.getByRole("tablist", { name: "Read status" });
        expect(within(tabs).getByRole("tab", { name: "All" })).toHaveAttribute("aria-selected", "true");
        within(tabs).getByRole("tab", { name: "Unread" }).click();
        expect(Default.args?.onSelectTab).toHaveBeenCalledWith("unread");
    });

    it("toggles a filter within the active tab", () => {
        render(<UnreadThreads />);
        expect(screen.getByRole("tab", { name: "Unread" })).toHaveAttribute("aria-selected", "true");
        const filters = screen.getByRole("listbox", { name: "Activity filters" });
        expect(within(filters).getByRole("option", { name: "Threads" })).toHaveAttribute("aria-selected", "true");
        expect(within(filters).getByRole("option", { name: "Direct messages" })).toBeInTheDocument();
        // Read state is a tab, not a filter
        expect(within(filters).queryByRole("option", { name: "Unread" })).toBeNull();
        within(filters).getByRole("option", { name: "Reactions" }).click();
        expect(UnreadThreads.args?.onToggleFilter).toHaveBeenCalledWith("reactions");
    });

    it("renders the empty state", () => {
        render(<Empty />);
        expect(screen.getByText("You're all caught up")).toBeInTheDocument();
    });
});
