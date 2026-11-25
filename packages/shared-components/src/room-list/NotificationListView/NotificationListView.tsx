/*
 * Copyright 2026 Element Creations Ltd.
 *
 * SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
 * Please see LICENSE files in the repository root for full details.
 */

import React, { type JSX, type ReactNode, useCallback, useEffect, useRef } from "react";
import { ChatFilter, Text, UnreadCounter } from "@vector-im/compound-web";
import { MentionIcon, ReplyIcon, ThreadsSolidIcon } from "@vector-im/compound-design-tokens/assets/web/icons";
import classNames from "classnames";

import { useViewModel, type ViewModel } from "../../core/viewmodel";
import { Flex } from "../../core/utils/Flex";
import { _t, _td } from "../../core/i18n/i18n";
import { FlatVirtualizedList, type VirtualizedListContext } from "../../core/VirtualizedList";
import { RoomListLoadingSkeleton } from "../RoomListView/RoomListLoadingSkeleton";
import { GenericPlaceholder } from "../RoomListView/RoomListEmptyStateView";
import listStyles from "../RoomListView/RoomListView.module.css";
import virtualizedListStyles from "../VirtualizedRoomListView/VirtualizedRoomListView.module.css";
import itemStyles from "../VirtualizedRoomListView/RoomListItemWrapper/RoomListItemView/RoomListItemView.module.css";
import styles from "./NotificationListView.module.css";

/**
 * What a notification is about, from the most to the least specific: it decides the title and badge of the row.
 */
export type NotificationKind = "reaction" | "mention" | "reply" | "thread" | "message";

/**
 * The filters of the notification list. Without an active filter, every notification is shown.
 */
export type NotificationFilterId = "unread" | "mentions" | "threads" | "replies" | "reactions";

/**
 * A row of the notification list: an event, or consecutive events of the same kind from one sender in a room.
 */
export interface NotificationListItem {
    /** Unique id of the notification, the id of the oldest event of the group */
    id: string;
    /** The room the events belong to */
    roomId: string;
    /** The display name of the room */
    roomName: string;
    /** Whether the room is a direct message, in which case the title doesn't repeat the room name */
    isDirect: boolean;
    /** The user who sent the events */
    senderId: string;
    /** The display name of the sender */
    senderName: string;
    /** What the notification is about */
    kind: NotificationKind;
    /** For reactions, the reaction key, usually an emoji */
    reaction?: string;
    /** Text preview of the newest event; for reactions, of the message reacted to */
    preview: string;
    /** Formatted timestamp of the newest event */
    timestamp: string;
    /** Whether one of the events is after the user's read receipt */
    isUnread: boolean;
    /** Number of events grouped in this item */
    count: number;
}

export interface NotificationListViewSnapshot {
    /** Notifications matching the active filter, newest first */
    items: NotificationListItem[];
    /** Whether notifications are being fetched from the server */
    isLoading: boolean;
    /** The active filter, if any */
    activeFilterId?: NotificationFilterId;
}

export interface NotificationListViewActions {
    /** Called when a notification is clicked */
    onItemClick: (id: string) => void;
    /** Called when the end of the list is reached, to fetch older notifications */
    loadMore: () => void;
    /** Called when a filter is clicked: selects it, or clears it if it was already selected */
    onToggleFilter: (filterId: NotificationFilterId) => void;
}

/**
 * The view model for {@link NotificationListView}.
 */
export type NotificationListViewModel = ViewModel<NotificationListViewSnapshot, NotificationListViewActions>;

export interface NotificationListViewProps {
    /** The view model */
    vm: NotificationListViewModel;
    /** Render function for the avatar of the sender of a notification */
    renderAvatar: (item: NotificationListItem) => ReactNode;
    /** Optional callback for keyboard events on the list */
    onKeyDown?: (e: React.KeyboardEvent<HTMLDivElement>) => void;
}

const FILTER_IDS: NotificationFilterId[] = ["unread", "mentions", "threads", "replies", "reactions"];

const filterLabel = (filterId: NotificationFilterId): string => {
    switch (filterId) {
        case "unread":
            return _t("room_list|filters|unread");
        case "mentions":
            return _t("room_list|filters|mentions");
        case "threads":
            return _t("room_list|notifications_view|filters|threads");
        case "replies":
            return _t("room_list|notifications_view|filters|replies");
        case "reactions":
            return _t("room_list|notifications_view|filters|reactions");
    }
};

const TITLES: Record<NotificationKind, TranslationKey> = {
    reaction: _td("room_list|notifications_view|title|reaction"),
    mention: _td("room_list|notifications_view|title|mention"),
    reply: _td("room_list|notifications_view|title|reply"),
    thread: _td("room_list|notifications_view|title|thread"),
    message: _td("room_list|notifications_view|title|message"),
};

/** In direct messages, the room is named after the sender: don't repeat it. */
const DIRECT_TITLES: Record<NotificationKind, TranslationKey> = {
    reaction: _td("room_list|notifications_view|title|reaction_direct"),
    mention: _td("room_list|notifications_view|title|mention_direct"),
    reply: _td("room_list|notifications_view|title|reply_direct"),
    thread: _td("room_list|notifications_view|title|thread_direct"),
    message: _td("room_list|notifications_view|title|message_direct"),
};

/**
 * The title of a row, e.g. "**Alice** mentioned you in **Design**".
 */
const getTitle = (item: NotificationListItem): ReactNode =>
    _t((item.isDirect ? DIRECT_TITLES : TITLES)[item.kind], {
        sender: <strong>{item.senderName}</strong>,
        room: <strong>{item.roomName}</strong>,
        reaction: item.reaction ?? "",
    });

/**
 * The small badge on the avatar telling the kind of notification at a glance.
 */
const KindBadge = ({ item }: { item: NotificationListItem }): JSX.Element | null => {
    switch (item.kind) {
        case "reaction":
            return <span className={classNames(styles.badge, styles.reactionBadge)}>{item.reaction}</span>;
        case "mention":
            return <MentionIcon className={styles.badge} aria-hidden />;
        case "reply":
            return <ReplyIcon className={styles.badge} aria-hidden />;
        case "thread":
            return <ThreadsSolidIcon className={styles.badge} aria-hidden />;
        case "message":
            return null;
    }
};

const getItemKey = (item: NotificationListItem): string => item.id;
const isItemFocusable = (): boolean => true;

/**
 * An activity inbox: notifications, newest first, which can be filtered by kind or by read state.
 */
export function NotificationListView({ vm, renderAvatar, onKeyDown }: NotificationListViewProps): JSX.Element {
    const { items, isLoading, activeFilterId } = useViewModel(vm);

    const getItemComponent = useCallback(
        (
            index: number,
            item: NotificationListItem,
            context: VirtualizedListContext<undefined>,
            onFocus: (item: NotificationListItem, e: React.FocusEvent) => void,
        ): JSX.Element => {
            const isRovingItem = item.id === context.tabIndexKey;
            return (
                <NotificationListItemView
                    item={item}
                    isFocused={isRovingItem && context.focused}
                    tabIndex={isRovingItem ? 0 : -1}
                    isFirstItem={index === 0}
                    isLastItem={index === items.length - 1}
                    renderAvatar={renderAvatar}
                    onClick={() => vm.onItemClick(item.id)}
                    onFocus={(e) => onFocus(item, e)}
                />
            );
        },
        [vm, renderAvatar, items.length],
    );

    let body: ReactNode;
    if (items.length === 0 && isLoading) {
        body = <RoomListLoadingSkeleton />;
    } else if (items.length === 0) {
        body = (
            <GenericPlaceholder
                title={_t("room_list|notifications_view|empty_heading")}
                description={_t("room_list|notifications_view|empty_description")}
            />
        );
    } else {
        body = (
            <FlatVirtualizedList
                items={items}
                getItemKey={getItemKey}
                isItemFocusable={isItemFocusable}
                getItemComponent={getItemComponent}
                endReached={vm.loadMore}
                onKeyDown={onKeyDown}
                role="listbox"
                aria-label={_t("room_list|notifications_view|list_title")}
                data-testid="notification-list"
                className={virtualizedListStyles.roomList}
            />
        );
    }

    return (
        <Flex direction="column" align="stretch" className={styles.root}>
            <Flex
                role="listbox"
                aria-label={_t("room_list|notifications_view|filters_label")}
                className={styles.filters}
                align="center"
                gap="var(--cpd-space-2x)"
                wrap="wrap"
            >
                {FILTER_IDS.map((filterId) => (
                    <ChatFilter
                        key={filterId}
                        role="option"
                        aria-selected={filterId === activeFilterId}
                        selected={filterId === activeFilterId}
                        onClick={() => vm.onToggleFilter(filterId)}
                    >
                        {filterLabel(filterId)}
                    </ChatFilter>
                ))}
            </Flex>
            <Flex direction="column" className={listStyles.list}>
                {body}
            </Flex>
        </Flex>
    );
}

interface NotificationListItemViewProps {
    item: NotificationListItem;
    isFocused: boolean;
    tabIndex: number;
    isFirstItem: boolean;
    isLastItem: boolean;
    renderAvatar: (item: NotificationListItem) => ReactNode;
    onClick: () => void;
    onFocus: (e: React.FocusEvent) => void;
}

function NotificationListItemView({
    item,
    isFocused,
    tabIndex,
    isFirstItem,
    isLastItem,
    renderAvatar,
    onClick,
    onFocus,
}: NotificationListItemViewProps): JSX.Element {
    const ref = useRef<HTMLButtonElement>(null);
    useEffect(() => {
        if (isFocused) ref.current?.focus({ preventScroll: true });
    }, [isFocused]);

    return (
        <Flex
            as="button"
            ref={ref}
            type="button"
            role="option"
            aria-selected={false}
            className={classNames(itemStyles.roomListItem, styles.item, {
                [styles.unread]: item.isUnread,
                [itemStyles.firstItem]: isFirstItem,
                [itemStyles.lastItem]: isLastItem,
            })}
            align="stretch"
            tabIndex={tabIndex}
            onClick={onClick}
            onFocus={onFocus}
        >
            <Flex className={itemStyles.container} gap="var(--cpd-space-3x)" align="start">
                <div className={styles.avatar}>
                    {renderAvatar(item)}
                    <KindBadge item={item} />
                </div>
                <Flex className={itemStyles.content} direction="column" align="stretch" gap="var(--cpd-space-1x)">
                    <Flex gap="var(--cpd-space-2x)" align="start" justify="space-between">
                        <Text as="div" size="sm" className={styles.title}>
                            {getTitle(item)}
                        </Text>
                        <Flex className={styles.meta} align="center" gap="var(--cpd-space-1x)">
                            <Text as="span" size="xs">
                                {item.timestamp}
                            </Text>
                            {item.isUnread && (
                                <span
                                    className={styles.unreadDot}
                                    role="img"
                                    aria-label={_t("room_list|notifications_view|unread")}
                                />
                            )}
                        </Flex>
                    </Flex>
                    <Flex gap="var(--cpd-space-2x)" align="center" justify="space-between">
                        <Text as="div" size="sm" className={classNames(styles.preview, itemStyles.ellipsis)}>
                            {item.preview}
                        </Text>
                        {item.count > 1 && <UnreadCounter count={item.count} />}
                    </Flex>
                </Flex>
            </Flex>
        </Flex>
    );
}
