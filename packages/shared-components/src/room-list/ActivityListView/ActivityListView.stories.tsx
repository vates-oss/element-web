/*
 * Copyright 2026 Element Creations Ltd.
 *
 * SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
 * Please see LICENSE files in the repository root for full details.
 */

import React, { type JSX } from "react";
import { fn } from "storybook/test";

import type { Meta, StoryObj } from "@storybook/react-vite";
import {
    ActivityListView,
    type ActivityListItem,
    type ActivityListViewActions,
    type ActivityListViewSnapshot,
} from "./ActivityListView";
import { useMockedViewModel } from "../../core/viewmodel";
import { withViewDocs } from "../../../.storybook/withViewDocs";

type ActivityListProps = ActivityListViewSnapshot & ActivityListViewActions;

const renderAvatar = (item: ActivityListItem): JSX.Element => (
    <div
        style={{
            width: 32,
            height: 32,
            borderRadius: "50%",
            background: "var(--cpd-color-bg-decorative-1)",
            textAlign: "center",
            lineHeight: "32px",
        }}
    >
        {item.senderName[0]}
    </div>
);

const ActivityListViewWrapperImpl = ({
    onItemClick,
    loadMore,
    onSelectTab,
    onToggleFilter,
    ...rest
}: ActivityListProps): JSX.Element => {
    const vm = useMockedViewModel(rest, { onItemClick, loadMore, onSelectTab, onToggleFilter });
    return (
        <div style={{ height: "720px", width: "320px", display: "flex" }}>
            <ActivityListView vm={vm} renderAvatar={renderAvatar} />
        </div>
    );
};
const ActivityListViewWrapper = withViewDocs(ActivityListViewWrapperImpl, ActivityListView);

const meta = {
    title: "Room List/ActivityListView",
    component: ActivityListViewWrapper,
    tags: ["autodocs"],
    args: {
        isLoading: false,
        horizon: "3 Dec",
        canLoadMore: true,
        hasError: false,
        activeTabId: "all",
        items: [
            {
                id: "$1",
                roomId: "!design",
                roomName: "Design",
                isDirect: false,
                senderId: "@alice:example.org",
                senderName: "Alice",
                kind: "mention",
                preview: "@bob can you look at the Figma?",
                timestamp: "10:42",
                isUnread: true,
                count: 3,
            },
            {
                id: "$2",
                roomId: "!xo",
                roomName: "XO - General",
                isDirect: false,
                senderId: "@bob:example.org",
                senderName: "Bob",
                kind: "thread",
                preview: "Fixed in 6.9, closing.",
                timestamp: "10:30",
                isUnread: true,
                count: 1,
            },
            {
                id: "$3",
                roomId: "!carol",
                roomName: "Carol",
                isDirect: true,
                senderId: "@carol:example.org",
                senderName: "Carol",
                kind: "reaction",
                reaction: "👍",
                preview: "Release notes are up",
                timestamp: "09:12",
                isUnread: false,
                count: 1,
            },
            {
                id: "$4",
                roomId: "!xo",
                roomName: "XO - General",
                isDirect: false,
                senderId: "@dave:example.org",
                senderName: "Dave",
                kind: "reply",
                preview: "Yes, that works for me",
                timestamp: "Yesterday",
                isUnread: false,
                count: 1,
            },
            {
                id: "$6",
                roomId: "!ops",
                roomName: "Ops",
                isDirect: false,
                senderId: "@frank:example.org",
                senderName: "Frank",
                kind: "invite",
                preview: "",
                timestamp: "Yesterday",
                isUnread: true,
                count: 1,
            },
            {
                id: "$7",
                roomId: "!grace",
                roomName: "Grace",
                isDirect: true,
                senderId: "@grace:example.org",
                senderName: "Grace",
                kind: "call",
                preview: "Video call started",
                timestamp: "Yesterday",
                isUnread: false,
                count: 2,
            },
            {
                id: "$5",
                roomId: "!erin",
                roomName: "Erin",
                isDirect: true,
                senderId: "@erin:example.org",
                senderName: "Erin",
                kind: "message",
                preview: "See you tomorrow",
                timestamp: "Yesterday",
                isUnread: false,
                count: 1,
            },
        ],
        onItemClick: fn(),
        loadMore: fn(),
        onSelectTab: fn(),
        onToggleFilter: fn(),
    },
} satisfies Meta<typeof ActivityListViewWrapper>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};

/** The unread thread messages */
export const UnreadThreads: Story = {
    args: (() => ({
        activeTabId: "unread" as const,
        activeFilterId: "threads" as const,
        items: meta.args.items.slice(1, 2),
    }))(),
};

/** Nothing since the horizon: older activity can still be loaded */
export const Empty: Story = {
    args: { items: [] },
};

/** The whole history is loaded */
export const Complete: Story = {
    args: { items: [], horizon: undefined, canLoadMore: false },
};

export const Loading: Story = {
    args: { items: [], isLoading: true },
};

/** Loading older activity below the list */
export const LoadingMore: Story = {
    args: { isLoading: true },
};

export const LoadError: Story = {
    args: { hasError: true },
};
