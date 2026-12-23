/*
 * Copyright 2026 Element Creations Ltd.
 *
 * SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
 * Please see LICENSE files in the repository root for full details.
 */

import {
    ClientEvent,
    Direction,
    type EventTimelineSet,
    type INotificationsResponse,
    type MatrixClient,
    type MatrixEvent,
    MatrixEventEvent,
    Method,
    type Room,
    RoomEvent,
} from "matrix-js-sdk/src/matrix";
import { logger } from "matrix-js-sdk/src/logger";
import { noUnsafeEventProps } from "matrix-js-sdk/src/utils";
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
import { readReceiptChangeIsFor } from "../../utils/read-receipts";
import { type ClassifiedActivity, classifyActivity, getReactionTarget, matchesFilter } from "./classifyActivity";

const PAGE_SIZE = 20;
/** Pages fetched at most by one call to loadMore(), when they have nothing for the active tab and filter */
const MAX_PAGES_PER_LOAD = 5;

export interface Props {
    /** The Matrix client, which owns the notification timeline set */
    client: MatrixClient;
}

/**
 * View model for the activity list, an activity inbox. It shows:
 * - the events of the client's notification timeline set, fed live by the Notifier and back-paginated from
 *   /notifications;
 * - reactions to the user's messages, which never notify (`.m.rule.reaction`): they are collected from the loaded
 *   room timelines and from sync.
 */
export class ActivityListViewModel
    extends BaseViewModel<ActivityListViewSnapshot, Props>
    implements ActivityListViewModelInterface
{
    private readonly timelineSet: EventTimelineSet | null;
    private canLoadMore = true;
    /** Reactions to the user's messages, by event id */
    private readonly reactions = new Map<string, MatrixEvent>();
    /** The events of each listed item, newest first, by item id */
    private groups = new Map<string, ClassifiedActivity[]>();

    public constructor(props: Props) {
        super(props, { items: [], isLoading: false, activeTabId: "all", activeFilterId: undefined });
        const { client } = props;
        const timelineSet = client.getNotifTimelineSet();
        this.timelineSet = timelineSet;
        // The notification timeline set has no room, so the client doesn't re-emit its events
        timelineSet?.on(RoomEvent.Timeline, this.onNotification);
        timelineSet?.on(RoomEvent.TimelineReset, this.onTimelineReset);
        client.on(RoomEvent.Timeline, this.onRoomTimeline);
        client.on(MatrixEventEvent.Decrypted, this.onDecrypted);
        client.on(ClientEvent.Room, this.update);
        client.on(RoomEvent.Receipt, this.onReceipt);
        this.disposables.track(() => {
            timelineSet?.off(RoomEvent.Timeline, this.onNotification);
            timelineSet?.off(RoomEvent.TimelineReset, this.onTimelineReset);
            client.off(RoomEvent.Timeline, this.onRoomTimeline);
            client.off(MatrixEventEvent.Decrypted, this.onDecrypted);
            client.off(ClientEvent.Room, this.update);
            client.off(RoomEvent.Receipt, this.onReceipt);
        });
        this.collectLoadedReactions();
        this.update();
        this.loadIfEmpty();
    }

    private readonly onNotification = (_ev: MatrixEvent, _room: Room | undefined, toStart?: boolean): void => {
        // The pages fetched by loadMore() are shown once complete
        if (!toStart) this.update();
    };

    private readonly onRoomTimeline = (
        ev: MatrixEvent,
        _room: Room | undefined,
        _toStart: boolean | undefined,
        removed: boolean,
    ): void => {
        if (!removed && getReactionTarget(this.props.client, ev)) {
            this.reactions.set(ev.getId()!, ev);
            this.update();
        }
    };

    private readonly onReceipt = (event: MatrixEvent): void => {
        // Only the user's own receipts change what is unread
        if (readReceiptChangeIsFor(event, this.props.client)) this.update();
    };

    /**
     * Collect the reactions to the user's messages already in the loaded room and thread timelines.
     * ponytail: only what is loaded, so older reactions are missing after a reload; a server-side source would fix it
     */
    private collectLoadedReactions(): void {
        for (const room of this.props.client.getRooms()) {
            const timelines = [room.getLiveTimeline(), ...room.getThreads().map((thread) => thread.liveTimeline)];
            for (const ev of timelines.flatMap((timeline) => timeline.getEvents())) {
                if (getReactionTarget(this.props.client, ev)) this.reactions.set(ev.getId()!, ev);
            }
        }
    }

    /** The js-sdk empties the notification timeline set after a gap in the sync: fetch the latest notifications again */
    private readonly onTimelineReset = (): void => {
        this.canLoadMore = true;
        this.update();
        void this.loadMore();
    };

    private readonly onDecrypted = (ev: MatrixEvent): void => {
        if (this.timelineSet?.findEventById(ev.getId()!)) this.update();
    };

    private readonly update = (): void => {
        const { client } = this.props;
        const { activeTabId, activeFilterId } = this.snapshot.current;
        const events = [...(this.timelineSet?.getLiveTimeline().getEvents() ?? []), ...this.reactions.values()]
            .filter((ev) => ev.getId() && ev.getRoomId() && !ev.isRedacted())
            .sort((a, b) => b.getTs() - a.getTs());
        const notifications = events
            .map((ev) => classifyActivity(client, ev))
            .filter((notification) => matchesFilter(notification, activeTabId, activeFilterId));

        const showTwelveHour = SettingsStore.getValue("showTwelveHourTimestamps");
        const groups = groupConsecutive(notifications);
        this.groups = new Map(groups.map((group) => [group[group.length - 1].event.getId()!, group]));
        this.snapshot.merge({ items: groups.map((group) => this.toItem(group, showTwelveHour)) });
    };

    /**
     * @param group - consecutive notifications of the same kind from a sender in a room, newest first
     */
    private toItem(group: ClassifiedActivity[], showTwelveHour: boolean): ActivityListItem {
        const newest = group[0];
        const roomId = newest.event.getRoomId()!;
        // A reaction is shown with the message it is about
        const previewEvent = newest.target ?? newest.event;
        return {
            // Clicking opens the room at the oldest event, to read the group in order
            id: group[group.length - 1].event.getId()!,
            roomId,
            roomName: this.props.client.getRoom(roomId)?.name ?? roomId,
            isDirect: newest.isDirect,
            senderId: newest.event.getSender()!,
            senderName: getSenderName(newest.event),
            kind: newest.kind,
            reaction: newest.isReaction ? newest.event.getRelation()?.key : undefined,
            preview: MessagePreviewStore.instance.generatePreviewForEvent(previewEvent),
            timestamp: formatRelativeTime(new Date(newest.event.getTs()), showTwelveHour),
            isUnread: group.some((notification) => notification.isUnread),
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

    /** An empty list shows its empty state, whose end is never reached: fetch older notifications right away */
    private loadIfEmpty(): void {
        if (this.snapshot.current.items.length === 0) void this.loadMore();
    }

    public loadMore = async (): Promise<void> => {
        if (!this.timelineSet || !this.canLoadMore || this.snapshot.current.isLoading) return;
        this.snapshot.merge({ isLoading: true });
        const itemCount = this.snapshot.current.items.length;
        try {
            // A page with nothing for the active tab and filter doesn't grow the list, so the list doesn't call
            // loadMore() again: fetch the next page.
            // ponytail: gives up after MAX_PAGES_PER_LOAD pages, e.g. for reactions, which /notifications never
            // returns; a "load more" button would let the user go further
            for (let page = 0; page < MAX_PAGES_PER_LOAD && this.canLoadMore; page++) {
                this.canLoadMore = await fetchAllNotifications(this.props.client, this.timelineSet, PAGE_SIZE);
                if (this.isDisposed) return;
                this.update();
                if (this.snapshot.current.items.length > itemCount) break;
            }
        } catch (e) {
            logger.error("Failed to paginate notifications", e);
        } finally {
            if (!this.isDisposed) this.snapshot.merge({ isLoading: false });
        }
    };

    public onItemClick = (id: string): void => {
        const group = this.groups.get(id);
        if (!group) return;
        const oldest = group[group.length - 1];
        defaultDispatcher.dispatch<ViewRoomPayload>({
            action: Action.ViewRoom,
            room_id: oldest.event.getRoomId()!,
            // A reaction opens the message reacted to
            event_id: (oldest.target ?? oldest.event).getId(),
            highlighted: true,
            metricsTrigger: undefined,
        });
        // Like an activity inbox, opening a notification reads it: move the read receipt to the newest event
        if (group[0].isUnread) {
            this.props.client
                .sendReadReceipt(group[0].event)
                .catch((e) => logger.warn("Failed to send read receipt for a notification", e));
        }
    };
}

/**
 * Group notifications of the same kind which directly follow each other in the same room (and thread) from the same
 * sender.
 * @param notifications - notifications, newest first
 * @returns the groups, newest first, each with its notifications newest first
 */
export function groupConsecutive(notifications: ClassifiedActivity[]): ClassifiedActivity[][] {
    const groups: ClassifiedActivity[][] = [];
    for (const notification of notifications) {
        const head = groups.at(-1)?.[0];
        if (
            head &&
            head.kind === notification.kind &&
            head.event.getRoomId() === notification.event.getRoomId() &&
            head.event.getSender() === notification.event.getSender() &&
            head.event.threadRootId === notification.event.threadRootId
        ) {
            groups.at(-1)!.push(notification);
        } else {
            groups.push([notification]);
        }
    }
    return groups;
}

/**
 * Back-paginate the notification timeline set with every notification, not only highlights.
 * Mirrors the notification branch of `MatrixClient.paginateEventTimeline`, which hard-codes `only=highlight`.
 * ponytail: copy of js-sdk code, drop it for `paginateEventTimeline` once the js-sdk can include all notifications
 * @returns whether there are more notifications to fetch
 */
async function fetchAllNotifications(
    client: MatrixClient,
    timelineSet: EventTimelineSet,
    limit: number,
): Promise<boolean> {
    const timeline = timelineSet.getLiveTimeline();
    const from = timeline.getPaginationToken(Direction.Backward);
    const res = await client.http.authedRequest<INotificationsResponse>(Method.Get, "/notifications", {
        limit: limit.toString(),
        ...(from && from !== "end" && { from }),
    });
    const mapper = client.getEventMapper();
    const events = res.notifications.filter(noUnsafeEventProps).map((notification) => {
        const event = mapper(notification.event);
        client.getPushDetailsForEvent(event, true);
        event.event.room_id = notification.room_id;
        return event;
    });
    timelineSet.addEventsToTimeline(events, true, false, timeline, res.next_token);
    if (!res.next_token) timeline.setPaginationToken(null, Direction.Backward);
    return Boolean(res.next_token);
}
