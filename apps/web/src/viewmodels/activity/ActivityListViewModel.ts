/*
 * Copyright 2026 Element Creations Ltd.
 *
 * SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
 * Please see LICENSE files in the repository root for full details.
 */

import { type MatrixClient } from "matrix-js-sdk/src/matrix";
import { logger } from "matrix-js-sdk/src/logger";
import {
    BaseViewModel,
    type ActivityFilterId,
    type ActivityTabId,
    type ActivityListItem,
    type ActivityListViewModel as ActivityListViewModelInterface,
    type ActivityListViewSnapshot,
} from "@element-hq/web-shared-components";

import defaultDispatcher from "../../dispatcher/dispatcher";
import { Action } from "../../dispatcher/actions";
import type { ViewRoomPayload } from "../../dispatcher/payloads/ViewRoomPayload";
import { MessagePreviewStore } from "../../stores/message-preview/MessagePreviewStore";
import { getSenderName } from "../../stores/message-preview/previews/utils";
import { formatRelativeTime } from "../../DateUtils";
import SettingsStore from "../../settings/SettingsStore";
import { type ActivityIndex, ActivityIndexEvent } from "./ActivityIndex";
import { type ClassifiedActivity, matchesFilter } from "./classifyActivity";

/** Rows added to the list by one call to loadMore(), at least, when there are that many */
const PAGE_SIZE = 20;
/** Pages of history fetched at most by one call to loadMore(), when they have nothing for the active tab and filter */
const MAX_PAGES_PER_LOAD = 12;

export interface Props {
    client: MatrixClient;
    /** Where the activities come from */
    index: ActivityIndex;
}

/** An activity, and whether the user read it */
interface ShownActivity extends ClassifiedActivity {
    isUnread: boolean;
}

/**
 * View model for the activity list, an activity inbox of what is about the user across their rooms, newest first.
 * The list is complete down to the horizon of the {@link ActivityIndex}, which loading more moves back.
 */
export class ActivityListViewModel
    extends BaseViewModel<ActivityListViewSnapshot, Props>
    implements ActivityListViewModelInterface
{
    /** The activities of each row, newest first, by row id */
    private groups = new Map<string, ShownActivity[]>();
    private isLoadingMore = false;

    public constructor(props: Props) {
        super(props, {
            items: [],
            isLoading: false,
            canLoadMore: false,
            hasError: false,
            activeTabId: "all",
        });
        const { index } = props;
        index.on(ActivityIndexEvent.Change, this.update);
        this.disposables.track(() => index.off(ActivityIndexEvent.Change, this.update));
        this.update();
        this.loadIfEmpty();
    }

    private readonly update = (): void => {
        const { index } = this.props;
        const { activeTabId, activeFilterId } = this.snapshot.current;
        const activities = index
            .getActivities()
            .map((activity) => ({ ...activity, isUnread: !index.isRead(activity.event) }))
            .filter(
                (activity) =>
                    (activeTabId !== "unread" || activity.isUnread) && matchesFilter(activity, activeFilterId),
            );

        const showTwelveHour = SettingsStore.getValue("showTwelveHourTimestamps");
        const groups = groupConsecutive(activities);
        this.groups = new Map(groups.map((group) => [group[group.length - 1].event.getId()!, group]));
        const horizon = index.getHorizon();
        this.snapshot.merge({
            items: groups.map((group) => this.toItem(group, showTwelveHour)),
            isLoading: this.isLoadingMore || index.isLoading,
            horizon: Number.isFinite(horizon) ? formatRelativeTime(new Date(horizon), showTwelveHour) : undefined,
            canLoadMore: index.canLoadMore,
            hasError: index.hasError,
        });
    };

    /**
     * @param group - consecutive activities of the same kind from a sender in a room, newest first
     */
    private toItem(group: ShownActivity[], showTwelveHour: boolean): ActivityListItem {
        const { client, index } = this.props;
        const newest = group[0];
        const roomId = newest.event.getRoomId()!;
        const senderId = newest.event.getSender()!;
        // A reaction is shown with the message it is about; an invite has nothing to preview
        const previewEvent = newest.targetId ? index.findEvent(roomId, newest.targetId) : newest.event;
        const preview =
            newest.isInvite || !previewEvent ? "" : MessagePreviewStore.instance.generatePreviewForEvent(previewEvent);
        const room = client.getRoom(roomId);
        return {
            // Clicking opens the room at the oldest event, to read the group in order
            id: group[group.length - 1].event.getId()!,
            roomId,
            roomName: room?.name ?? roomId,
            isDirect: newest.isDirect,
            senderId,
            // Events read from /messages have no sender member: look it up in the room
            senderName: room?.getMember(senderId)?.name ?? getSenderName(newest.event),
            kind: newest.kind,
            reaction: newest.isReaction ? newest.event.getRelation()?.key : undefined,
            preview,
            timestamp: formatRelativeTime(new Date(newest.event.getTs()), showTwelveHour),
            isUnread: group.some((activity) => activity.isUnread),
            count: group.length,
        };
    }

    public onSelectTab = (tabId: ActivityTabId): void => {
        this.snapshot.merge({ activeTabId: tabId });
        this.update();
        this.loadIfEmpty();
    };

    public onToggleFilter = (filterId: ActivityFilterId): void => {
        const { activeFilterId } = this.snapshot.current;
        this.snapshot.merge({ activeFilterId: activeFilterId === filterId ? undefined : filterId });
        this.update();
        this.loadIfEmpty();
    };

    /** An empty list shows its empty state, whose end is never reached: fetch older activity right away */
    private loadIfEmpty(): void {
        if (this.snapshot.current.items.length === 0) void this.loadMore();
    }

    /**
     * Move the horizon back until the list has a page more, or enough history was fetched for this time: a filter
     * may have nothing in it.
     */
    public loadMore = async (): Promise<void> => {
        const { index } = this.props;
        if (this.isLoadingMore || !index.canLoadMore) return;
        this.isLoadingMore = true;
        this.update();
        const goal = this.snapshot.current.items.length + PAGE_SIZE;
        try {
            let pages = 0;
            while (pages < MAX_PAGES_PER_LOAD && index.canLoadMore && !this.isDisposed && !index.hasError) {
                const fetched = await index.loadMore();
                if (fetched === 0) break;
                pages += fetched;
                this.update();
                if (this.snapshot.current.items.length >= goal) break;
            }
        } catch (e) {
            logger.error("Failed to load older activity", e);
        } finally {
            this.isLoadingMore = false;
            if (!this.isDisposed) this.update();
        }
    };

    public onItemClick = (id: string): void => {
        const group = this.groups.get(id);
        if (!group) return;
        const oldest = group[group.length - 1];
        defaultDispatcher.dispatch<ViewRoomPayload>({
            action: Action.ViewRoom,
            room_id: oldest.event.getRoomId()!,
            // A reaction opens the message reacted to; an invite opens the room, to accept or decline it
            event_id: oldest.isInvite ? undefined : (oldest.targetId ?? oldest.event.getId()),
            highlighted: !oldest.isInvite,
            metricsTrigger: undefined,
        });
        // Like an activity inbox, opening an activity reads it: move the read receipt to the newest event
        if (group[0].isUnread && !group[0].isInvite) {
            this.props.client
                .sendReadReceipt(group[0].event)
                .catch((e) => logger.warn("Failed to send read receipt for an activity", e));
        }
    };
}

/**
 * Group activities of the same kind which directly follow each other in the same room (and thread) from the same
 * sender.
 * @param activities - activities, newest first
 * @returns the groups, newest first, each with its activities newest first
 */
export function groupConsecutive<T extends ClassifiedActivity>(activities: T[]): T[][] {
    const groups: T[][] = [];
    for (const activity of activities) {
        const head = groups.at(-1)?.[0];
        if (
            head &&
            head.kind === activity.kind &&
            head.event.getRoomId() === activity.event.getRoomId() &&
            head.event.getSender() === activity.event.getSender() &&
            head.event.threadRootId === activity.event.threadRootId
        ) {
            groups.at(-1)!.push(activity);
        } else {
            groups.push([activity]);
        }
    }
    return groups;
}
