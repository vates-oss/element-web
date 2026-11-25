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
    NotificationListView,
    type NotificationListItem,
    type NotificationListViewActions,
    type NotificationListViewSnapshot,
} from "./NotificationListView";
import { useMockedViewModel } from "../../core/viewmodel";
import { withViewDocs } from "../../../.storybook/withViewDocs";

type NotificationListProps = NotificationListViewSnapshot & NotificationListViewActions;

const renderAvatar = (item: NotificationListItem): JSX.Element => (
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

const NotificationListViewWrapperImpl = ({
    onItemClick,
    loadMore,
    onToggleFilter,
    ...rest
}: NotificationListProps): JSX.Element => {
    const vm = useMockedViewModel(rest, { onItemClick, loadMore, onToggleFilter });
    return (
        <div style={{ height: "400px", width: "320px", display: "flex" }}>
            <NotificationListView vm={vm} renderAvatar={renderAvatar} />
        </div>
    );
};
const NotificationListViewWrapper = withViewDocs(NotificationListViewWrapperImpl, NotificationListView);

const meta = {
    title: "Room List/NotificationListView",
    component: NotificationListViewWrapper,
    tags: ["autodocs"],
    args: {
        isLoading: false,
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
        onToggleFilter: fn(),
    },
} satisfies Meta<typeof NotificationListViewWrapper>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};

export const Filtered: Story = {
    args: (() => ({ activeFilterId: "mentions" as const, items: meta.args.items.slice(0, 1) }))(),
};

export const Empty: Story = {
    args: { items: [] },
};

export const Loading: Story = {
    args: { items: [], isLoading: true },
};
