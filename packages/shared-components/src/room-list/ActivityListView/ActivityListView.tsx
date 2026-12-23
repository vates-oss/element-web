/*
 * Copyright 2026 Element Creations Ltd.
 *
 * SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
 * Please see LICENSE files in the repository root for full details.
 */

import React, { type JSX, type ReactNode, useCallback, useEffect, useId, useRef } from "react";
import { Button, ChatFilter, InlineSpinner, NavBar, NavItem, Text } from "@vector-im/compound-web";
import {
    MentionIcon,
    ReplyIcon,
    ThreadsSolidIcon,
    UserAddSolidIcon,
    VoiceCallSolidIcon,
} from "@vector-im/compound-design-tokens/assets/web/icons";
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
import styles from "./ActivityListView.module.css";

/**
 * What an activity is about, from the most to the least specific: it decides the title and badge of the row.
 * A message is one sent in a direct message room.
 */
export type ActivityKind = "invite" | "call" | "reaction" | "mention" | "reply" | "thread" | "message";

/**
 * The tabs of the activity list: every activity, or only the unread ones.
 */
export type ActivityTabId = "all" | "unread";

/**
 * The filters of the activity list, by kind. Without an active filter, every kind is shown. A filter applies within
 * the active tab, e.g. the unread thread messages.
 */
export type ActivityFilterId = "mentions" | "direct" | "threads" | "replies" | "reactions" | "invites" | "calls";

/**
 * A row of the activity list: an event, or consecutive events of the same kind from one sender in a room.
 */
export interface ActivityListItem {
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
    kind: ActivityKind;
    /** For reactions, the reaction key, usually an emoji */
    reaction?: string;
    /** Text preview of the newest event; for reactions, of the message reacted to. Hidden when empty */
    preview: string;
    /** Formatted timestamp of the newest event */
    timestamp: string;
    /** Whether one of the events is after the user's read receipt */
    isUnread: boolean;
    /** Number of events grouped in this item, stated in the title */
    count: number;
}

export interface ActivityListViewSnapshot {
    /** Activities matching the active tab and filter, newest first */
    items: ActivityListItem[];
    /** Whether older activity is being fetched from the server */
    isLoading: boolean;
    /**
     * Formatted date down to which the list is complete: every activity since then is shown.
     * Undefined once the whole history is loaded.
     */
    horizon?: string;
    /** Whether older activity can be fetched */
    canLoadMore: boolean;
    /** Whether fetching older activity failed, in which case loading more retries */
    hasError: boolean;
    /** The active tab */
    activeTabId: ActivityTabId;
    /** The active filter, if any */
    activeFilterId?: ActivityFilterId;
}

export interface ActivityListViewActions {
    /** Called when a notification is clicked */
    onItemClick: (id: string) => void;
    /** Called when the end of the list is reached or the user asks for more, to fetch older activity */
    loadMore: () => void;
    /** Called when a tab is clicked */
    onSelectTab: (tabId: ActivityTabId) => void;
    /** Called when a filter is clicked: selects it, or clears it if it was already selected */
    onToggleFilter: (filterId: ActivityFilterId) => void;
}

/**
 * The view model for {@link ActivityListView}.
 */
export type ActivityListViewModel = ViewModel<ActivityListViewSnapshot, ActivityListViewActions>;

export interface ActivityListViewProps {
    /** The view model */
    vm: ActivityListViewModel;
    /** Render function for the avatar of the sender of a notification */
    renderAvatar: (item: ActivityListItem) => ReactNode;
    /** Optional callback for keyboard events on the list */
    onKeyDown?: (e: React.KeyboardEvent<HTMLDivElement>) => void;
}

const FILTER_IDS: ActivityFilterId[] = ["mentions", "direct", "threads", "replies", "reactions", "invites", "calls"];

const filterLabel = (filterId: ActivityFilterId): string => {
    switch (filterId) {
        case "mentions":
            return _t("room_list|filters|mentions");
        case "direct":
            return _t("room_list|activity_view|filters|direct");
        case "threads":
            return _t("room_list|activity_view|filters|threads");
        case "replies":
            return _t("room_list|activity_view|filters|replies");
        case "reactions":
            return _t("room_list|activity_view|filters|reactions");
        case "invites":
            return _t("room_list|activity_view|filters|invites");
        case "calls":
            return _t("room_list|activity_view|filters|calls");
    }
};

const TITLES: Record<ActivityKind, TranslationKey> = {
    invite: _td("room_list|activity_view|title|invite"),
    call: _td("room_list|activity_view|title|call"),
    reaction: _td("room_list|activity_view|title|reaction"),
    mention: _td("room_list|activity_view|title|mention"),
    reply: _td("room_list|activity_view|title|reply"),
    thread: _td("room_list|activity_view|title|thread"),
    message: _td("room_list|activity_view|title|message"),
};

/** In direct messages, the room is named after the sender: don't repeat it. */
const DIRECT_TITLES: Record<ActivityKind, TranslationKey> = {
    invite: _td("room_list|activity_view|title|invite_direct"),
    call: _td("room_list|activity_view|title|call_direct"),
    reaction: _td("room_list|activity_view|title|reaction_direct"),
    mention: _td("room_list|activity_view|title|mention_direct"),
    reply: _td("room_list|activity_view|title|reply_direct"),
    thread: _td("room_list|activity_view|title|thread_direct"),
    message: _td("room_list|activity_view|title|message_direct"),
};

/**
 * The title of a row, e.g. "**Alice** mentioned you in **Design**", or "**Alice** mentioned you 3 times in
 * **Design**" for a group of notifications.
 */
const getTitle = (item: ActivityListItem): ReactNode =>
    _t((item.isDirect ? DIRECT_TITLES : TITLES)[item.kind], {
        count: item.count,
        sender: <strong>{item.senderName}</strong>,
        room: <strong>{item.roomName}</strong>,
        reaction: item.reaction ?? "",
    });

/**
 * The small badge on the avatar telling the kind of notification at a glance.
 */
const KindBadge = ({ item }: { item: ActivityListItem }): JSX.Element | null => {
    switch (item.kind) {
        case "invite":
            return <UserAddSolidIcon className={styles.badge} aria-hidden />;
        case "call":
            return <VoiceCallSolidIcon className={styles.badge} aria-hidden />;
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

const getItemKey = (item: ActivityListItem): string => item.id;
const isItemFocusable = (): boolean => true;

/**
 * Below the list: down to when the list is complete, and a button to load older activity.
 */
function ActivityListFooter({ vm }: { vm: ActivityListViewModel }): JSX.Element | null {
    const { isLoading, horizon, canLoadMore, hasError } = useViewModel(vm);
    if (isLoading) {
        return (
            <Flex className={styles.footer} align="center" gap="var(--cpd-space-2x)">
                <InlineSpinner />
                <Text as="span" size="sm">
                    {_t("room_list|activity_view|loading")}
                </Text>
            </Flex>
        );
    }
    if (!hasError && !canLoadMore) return null;
    return (
        <Flex className={styles.footer} align="center" justify="space-between" gap="var(--cpd-space-2x)">
            <Text as="span" size="sm">
                {hasError
                    ? _t("room_list|activity_view|load_error")
                    : horizon && _t("room_list|activity_view|horizon", { date: horizon })}
            </Text>
            <Button size="md" kind="tertiary" onClick={vm.loadMore}>
                {hasError ? _t("action|retry") : _t("room_list|activity_view|load_more")}
            </Button>
        </Flex>
    );
}

/**
 * An activity inbox: what is about the user, newest first, which can be filtered by kind or by read state.
 */
export function ActivityListView({ vm, renderAvatar, onKeyDown }: ActivityListViewProps): JSX.Element {
    const { items, isLoading, activeTabId, activeFilterId, horizon } = useViewModel(vm);
    const panelId = useId();

    const getItemComponent = useCallback(
        (
            index: number,
            item: ActivityListItem,
            context: VirtualizedListContext<undefined>,
            onFocus: (item: ActivityListItem, e: React.FocusEvent) => void,
        ): JSX.Element => {
            const isRovingItem = item.id === context.tabIndexKey;
            return (
                <ActivityListItemView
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
                title={_t("room_list|activity_view|empty_heading")}
                description={
                    horizon
                        ? _t("room_list|activity_view|empty_description_since", { date: horizon })
                        : _t("room_list|activity_view|empty_description")
                }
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
                aria-label={_t("room_list|activity_view|list_title")}
                data-testid="activity-list"
                className={virtualizedListStyles.roomList}
            />
        );
    }

    return (
        <Flex direction="column" align="stretch" className={styles.root}>
            <NavBar className={styles.tabs} role="tablist" aria-label={_t("room_list|activity_view|tabs_label")}>
                <NavItem aria-controls={panelId} active={activeTabId === "all"} onClick={() => vm.onSelectTab("all")}>
                    {_t("room_list|activity_view|tabs|all")}
                </NavItem>
                <NavItem
                    aria-controls={panelId}
                    active={activeTabId === "unread"}
                    onClick={() => vm.onSelectTab("unread")}
                >
                    {_t("room_list|activity_view|tabs|unread")}
                </NavItem>
            </NavBar>
            <Flex
                role="listbox"
                aria-label={_t("room_list|activity_view|filters_label")}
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
            <Flex id={panelId} role="tabpanel" direction="column" align="stretch" className={listStyles.list}>
                {body}
            </Flex>
            {/* The skeleton already tells that the empty list is loading */}
            {(items.length > 0 || !isLoading) && <ActivityListFooter vm={vm} />}
        </Flex>
    );
}

interface ActivityListItemViewProps {
    item: ActivityListItem;
    isFocused: boolean;
    tabIndex: number;
    isFirstItem: boolean;
    isLastItem: boolean;
    renderAvatar: (item: ActivityListItem) => ReactNode;
    onClick: () => void;
    onFocus: (e: React.FocusEvent) => void;
}

function ActivityListItemView({
    item,
    isFocused,
    tabIndex,
    isFirstItem,
    isLastItem,
    renderAvatar,
    onClick,
    onFocus,
}: ActivityListItemViewProps): JSX.Element {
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
                                    aria-label={_t("room_list|activity_view|unread")}
                                />
                            )}
                        </Flex>
                    </Flex>
                    {item.preview && (
                        <Text as="div" size="sm" className={classNames(styles.preview, itemStyles.ellipsis)}>
                            {item.preview}
                        </Text>
                    )}
                </Flex>
            </Flex>
        </Flex>
    );
}
