/*
 * Copyright 2026 Element Creations Ltd.
 *
 * SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
 * Please see LICENSE files in the repository root for full details.
 */

import {
    ClientEvent,
    Direction,
    EventType,
    type IRoomTimelineData,
    KnownMembership,
    type MatrixClient,
    type MatrixEvent,
    MatrixEventEvent,
    ReceiptType,
    type Room,
    RoomEvent,
    THREAD_RELATION_TYPE,
    TypedEventEmitter,
} from "matrix-js-sdk/src/matrix";
import { logger } from "matrix-js-sdk/src/logger";
import { throttle } from "lodash";

import DMRoomMap from "../../utils/DMRoomMap";
import { getRoomNotifsState, RoomNotifState } from "../../RoomNotifs";
import { readReceiptChangeIsFor } from "../../utils/read-receipts";
import {
    type ActivityLookups,
    type ClassifiedActivity,
    classifyActivity,
    getReactionTargetId,
    getThreadId,
} from "./classifyActivity";

/** Events fetched by one /messages request */
const PAGE_SIZE = 50;
/** Rooms crawled at the same time */
const CONCURRENCY = 3;

/** An event of a room seen by the index, whether it is activity or not */
interface Seen {
    ts: number;
    sender: string;
    threadId?: string;
}

/**
 * Part of a room's history the index has seen without gaps, from its newest event down to `oldestTs`.
 */
interface Segment {
    /**
     * Where to fetch older events from: a /messages token, null once the start of the room is reached, or undefined
     * for a room never fetched, whose crawl starts from its newest event.
     */
    token: string | null | undefined;
    /** Every event of the room since then is seen */
    oldestTs: number;
}

/** What the index knows about a joined room */
interface RoomHistory {
    seen: Map<string, Seen>;
    /** The newest part of the history, which reaches the present */
    head: Segment;
    /** An older part, left behind by a gap in the sync: crawling the head merges with it once they overlap */
    older?: Segment;
    /** Latest timestamp of the user's events, by thread id ("" for the main timeline): they have read what precedes */
    ownLatestTs: Map<string, number>;
    isMuted: boolean;
    isCrawling: boolean;
    hasError: boolean;
}

export enum ActivityIndexEvent {
    /** The activities, the horizon or the loading state changed */
    Change = "change",
}

type EventHandlerMap = { [ActivityIndexEvent.Change]: () => void };

/**
 * Every activity of the user (see {@link classifyActivity}) across their rooms, complete down to a horizon shared
 * by all rooms.
 *
 * The server's /notifications can't do it: it forgets non-highlight notifications once read or after a day, sees no
 * encrypted content and has no reactions. The room timelines of the js-sdk can't either: their back-pagination drops
 * thread replies. So the index reads each room's history itself with /messages, which returns the main timeline,
 * threads and reactions in one stream, and classifies the events client-side, after decryption. Live events come from
 * the sync; a gap in the sync is filled by crawling again until the history overlaps.
 *
 * ponytail: the seen events are kept in memory for the session, release the old ones if long histories prove heavy
 */
export class ActivityIndex extends TypedEventEmitter<ActivityIndexEvent, EventHandlerMap> {
    private readonly rooms = new Map<string, RoomHistory>();
    /** The events which are, or may become, activity: by room, then event id */
    private readonly candidates = new Map<string, Map<string, MatrixEvent>>();
    /**
     * Events kept for their content, by id: the user's messages, which reactions are about, and the events fetched one
     * by one, i.e. reacted-to messages and thread roots older than the history
     */
    private readonly events = new Map<string, MatrixEvent>();
    private readonly fetching = new Set<string>();
    /** Threads the server says the user participated in, from the bundled aggregations of their root */
    private readonly participatedThreads = new Set<string>();
    /** Listeners of the events waiting to be decrypted */
    private readonly decryptionListeners = new Map<MatrixEvent, () => void>();
    /** The lowest horizon reached: rooms which fall above it, after a gap or a join, are crawled back to it */
    private target = Infinity;
    private running = 0;
    private disposed = false;

    private readonly emitChange = throttle(() => this.emit(ActivityIndexEvent.Change), 200, { leading: true });

    public readonly lookups: ActivityLookups = {
        getSender: (roomId, eventId) =>
            this.rooms.get(roomId)?.seen.get(eventId)?.sender ?? this.findEvent(roomId, eventId)?.getSender(),
        hasParticipated: (roomId, threadRootId) => this.hasParticipated(roomId, threadRootId),
        isMuted: (roomId) => this.rooms.get(roomId)?.isMuted ?? false,
        isDirect: (roomId) => Boolean(DMRoomMap.shared().getUserIdForRoomId(roomId)),
    };

    public constructor(private readonly client: MatrixClient) {
        super();
        for (const room of client.getRooms()) this.addRoom(room);
        this.target = this.getHorizon();
        client.on(RoomEvent.Timeline, this.onTimeline);
        client.on(RoomEvent.TimelineReset, this.onTimelineReset);
        client.on(RoomEvent.Redaction, this.onRedaction);
        client.on(RoomEvent.Receipt, this.onReceipt);
        client.on(RoomEvent.MyMembership, this.onMyMembership);
        client.on(ClientEvent.Room, this.onRoom);
        client.on(ClientEvent.AccountData, this.onAccountData);
    }

    public dispose(): void {
        this.disposed = true;
        this.emitChange.cancel();
        this.client.off(RoomEvent.Timeline, this.onTimeline);
        this.client.off(RoomEvent.TimelineReset, this.onTimelineReset);
        this.client.off(RoomEvent.Redaction, this.onRedaction);
        this.client.off(RoomEvent.Receipt, this.onReceipt);
        this.client.off(RoomEvent.MyMembership, this.onMyMembership);
        this.client.off(ClientEvent.Room, this.onRoom);
        this.client.off(ClientEvent.AccountData, this.onAccountData);
        for (const [event, listener] of this.decryptionListeners) event.off(MatrixEventEvent.Decrypted, listener);
        this.decryptionListeners.clear();
        this.removeAllListeners();
    }

    /**
     * The time down to which every activity is known: the most recent point down to which all rooms are complete.
     * -Infinity once the whole history of every room is seen.
     */
    public getHorizon(): number {
        let horizon = -Infinity;
        for (const history of this.rooms.values()) {
            horizon = Math.max(horizon, coverage(history));
        }
        return horizon;
    }

    /** Whether rooms are being crawled */
    public get isLoading(): boolean {
        return this.running > 0;
    }

    /** Whether crawling a room failed: loading more retries it */
    public get hasError(): boolean {
        return [...this.rooms.values()].some((history) => history.hasError);
    }

    /** Whether the history of some room isn't complete yet */
    public get canLoadMore(): boolean {
        return this.getHorizon() > -Infinity;
    }

    /**
     * The activities newer than the horizon, newest first, and the pending invites.
     */
    public getActivities(): ClassifiedActivity[] {
        const horizon = this.getHorizon();
        const activities: ClassifiedActivity[] = [];
        for (const events of this.candidates.values()) {
            for (const event of events.values()) {
                if (event.getTs() <= horizon) continue;
                const activity = classifyActivity(this.client, event, this.lookups);
                if (activity) activities.push(activity);
            }
        }
        // Pending invites come as stripped state, not as part of a history
        for (const room of this.client.getRooms()) {
            if (room.getMyMembership() !== KnownMembership.Invite) continue;
            const member = room.currentState.getStateEvents(EventType.RoomMember, this.client.getSafeUserId());
            const activity = member && classifyActivity(this.client, member, this.lookups);
            if (activity) activities.push(activity);
        }
        return activities.sort((a, b) => b.event.getTs() - a.event.getTs());
    }

    /**
     * An event of a room, loaded by the js-sdk or kept by the index: e.g. the message a reaction is about.
     */
    public findEvent(roomId: string, eventId: string): MatrixEvent | undefined {
        return this.client.getRoom(roomId)?.findEventById(eventId) ?? this.events.get(eventId);
    }

    /**
     * Whether the user has read the event: as the room's badges tell for the events loaded in the room, from the
     * receipts' timestamps for older events only the index has seen.
     */
    public isRead(event: MatrixEvent): boolean {
        const room = this.client.getRoom(event.getRoomId());
        if (!room) return true;
        if (room.getMyMembership() === KnownMembership.Invite) return false;
        const userId = this.client.getSafeUserId();
        if (room.findEventById(event.getId()!)) return room.hasUserReadEvent(userId, event.getId()!);

        // ponytail: compares timestamps, wrong for events sent within the same instant as the one read or with a
        // skewed server clock; positions in the history would fix it
        const history = this.rooms.get(room.roomId);
        const threadId = getThreadId(event) ?? "";
        const readTs = Math.max(
            history?.ownLatestTs.get(threadId) ?? -Infinity,
            ...[ReceiptType.Read, ReceiptType.ReadPrivate].flatMap((type) => {
                const receipts = [room.getReadReceiptForUserId(userId, false, type)];
                // A receipt in the main timeline only reads the main timeline; an unthreaded one reads threads too
                if (threadId) {
                    if (receipts[0]?.data.thread_id) receipts.pop();
                    receipts.push(room.getThread(threadId)?.getReadReceiptForUserId(userId, false, type) ?? null);
                }
                return receipts.map((receipt) =>
                    receipt ? (history?.seen.get(receipt.eventId)?.ts ?? receipt.data.ts) : -Infinity,
                );
            }),
        );
        return event.getTs() <= readTs;
    }

    /**
     * Crawl the rooms whose history ends the most recently, one page each, so that the horizon moves back.
     * @param maxPages - pages fetched at most
     * @returns the number of pages fetched
     */
    public async loadMore(maxPages = CONCURRENCY): Promise<number> {
        for (const history of this.rooms.values()) history.hasError = false;
        const before = this.getHorizon();
        let pages = 0;
        while (pages < maxPages && !this.disposed) {
            const frontier = this.getFrontier().slice(0, Math.min(CONCURRENCY, maxPages - pages));
            if (frontier.length === 0) break;
            pages += frontier.length;
            await Promise.all(frontier.map(([roomId]) => this.crawl(roomId)));
            if (this.getHorizon() < before) break;
        }
        this.target = Math.min(this.target, this.getHorizon());
        return pages;
    }

    /** Rooms which aren't complete, the most recent end of history first */
    private getFrontier(): [string, RoomHistory][] {
        return [...this.rooms.entries()]
            .filter(([, history]) => coverage(history) > -Infinity && !history.isCrawling && !history.hasError)
            .sort(([, a], [, b]) => coverage(b) - coverage(a));
    }

    /** Crawl back to the lowest horizon reached the rooms which fell above it, after a gap in the sync or a join */
    private repair = (): void => {
        if (this.disposed || this.running >= CONCURRENCY) return;
        const entry = this.getFrontier().find(([, history]) => coverage(history) > this.target);
        if (!entry) return;
        void this.crawl(entry[0]).then(this.repair);
        this.repair();
    };

    /**
     * Fetch the page of history which precedes the head of a room.
     */
    private async crawl(roomId: string): Promise<void> {
        const history = this.rooms.get(roomId);
        if (!history || history.isCrawling) return;
        history.isCrawling = true;
        this.running++;
        this.emitChange();
        try {
            const { token } = history.head;
            const res = await this.client.createMessagesRequest(roomId, token ?? null, PAGE_SIZE, Direction.Backward);
            if (this.disposed || this.rooms.get(roomId) !== history) return;
            const mapper = this.client.getEventMapper({ preventReEmit: true, decrypt: true });
            let overlapped = false;
            for (const raw of res.chunk) {
                // An event already seen, older than the gap, joins the head to the part of history left behind
                if (history.older && token !== undefined && raw.event_id && history.seen.has(raw.event_id)) {
                    overlapped = true;
                    break;
                }
                this.ingest(history, mapper({ ...raw, room_id: roomId }));
            }
            const oldestTs = res.chunk.at(-1)?.origin_server_ts;
            if (overlapped && history.older) {
                // A part of history never fetched has no token: keep crawling from here, going over what is seen
                history.head = {
                    token: history.older.token === undefined ? (res.end ?? null) : history.older.token,
                    oldestTs: history.older.oldestTs,
                };
                history.older = undefined;
            } else {
                history.head = {
                    // No end token, or an empty page, at the start of the room
                    token: res.end && res.chunk.length > 0 ? res.end : null,
                    oldestTs: Math.min(history.head.oldestTs, oldestTs ?? Infinity),
                };
            }
            this.fetchMissing();
        } catch (e) {
            logger.warn(`Failed to fetch the history of ${roomId} for the activity list`, e);
            history.hasError = true;
        } finally {
            history.isCrawling = false;
            this.running--;
            this.emitChange();
        }
    }

    private addRoom(room: Room): void {
        if (room.getMyMembership() !== KnownMembership.Join || room.isSpaceRoom() || this.rooms.has(room.roomId)) {
            return;
        }
        this.rooms.set(room.roomId, {
            seen: new Map(),
            // Nothing happened after the last event: the room is complete since then, until it is crawled
            head: { token: undefined, oldestTs: room.getLastLiveEvent()?.getTs() ?? -Infinity },
            ownLatestTs: new Map(),
            isMuted: getRoomNotifsState(this.client, room.roomId) === RoomNotifState.Mute,
            isCrawling: false,
            hasError: false,
        });
    }

    private removeRoom(roomId: string): void {
        this.rooms.delete(roomId);
        this.candidates.delete(roomId);
    }

    /**
     * Note an event of a room's history, and keep it if it is, or may become, activity.
     */
    private ingest(history: RoomHistory, event: MatrixEvent): void {
        const id = event.getId();
        const roomId = event.getRoomId();
        const sender = event.getSender();
        // The same live event comes from each timeline set showing it, and a crawl from the end of the room goes
        // over the live events
        if (!id || !roomId || !sender || history.seen.has(id)) return;
        const threadId = getThreadId(event);
        history.seen.set(id, { ts: event.getTs(), sender, threadId });

        const userId = this.client.getSafeUserId();
        if (sender === userId) {
            if (!event.isState() && event.getType() !== EventType.Reaction) this.events.set(id, event);
            const key = threadId ?? "";
            history.ownLatestTs.set(key, Math.max(history.ownLatestTs.get(key) ?? -Infinity, event.getTs()));
            return;
        }
        if (
            event.getServerAggregatedRelation<{ current_user_participated?: boolean }>(THREAD_RELATION_TYPE.name)
                ?.current_user_participated
        ) {
            this.participatedThreads.add(id);
        }

        if (
            event.isEncrypted() &&
            (event.isBeingDecrypted() || event.isDecryptionFailure() || !event.getClearContent())
        ) {
            // Classified once decrypted, which may be later, when its keys arrive
            const onDecrypted = (): void => {
                if (event.isDecryptionFailure()) return;
                event.off(MatrixEventEvent.Decrypted, onDecrypted);
                this.decryptionListeners.delete(event);
                if (this.rooms.get(roomId) === history) this.keepIfCandidate(event);
            };
            // Kept in decryptionListeners, which dispose uses to remove them
            // oxlint-disable-next-line element-web/no-leaked-emitter-listener
            event.on(MatrixEventEvent.Decrypted, onDecrypted);
            this.decryptionListeners.set(event, onDecrypted);
            return;
        }
        this.keepIfCandidate(event);
    }

    private keepIfCandidate(event: MatrixEvent): void {
        const roomId = event.getRoomId()!;
        const targetId = getReactionTargetId(event);
        const threadId = getThreadId(event);
        // Replies in threads may become activity once the user participates; a reaction is kept until the sender of
        // the message reacted to is known
        const isCandidate = Boolean(classifyActivity(this.client, event, this.lookups) || threadId || targetId);
        if (!isCandidate) return;
        let events = this.candidates.get(roomId);
        if (!events) this.candidates.set(roomId, (events = new Map()));
        events.set(event.getId()!, event);
        this.emitChange();
    }

    /**
     * Fetch what the shown candidates need and the history doesn't have: the messages reacted to and the thread
     * roots older than it. Not before they are shown, as the next page of history may have them.
     */
    private fetchMissing(): void {
        const horizon = this.getHorizon();
        for (const events of this.candidates.values()) {
            for (const event of events.values()) {
                if (event.getTs() > horizon) this.fetchMissingFor(event);
            }
        }
    }

    private fetchMissingFor(event: MatrixEvent): void {
        const roomId = event.getRoomId()!;
        const targetId = getReactionTargetId(event);
        const threadId = getThreadId(event);
        if (targetId) this.fetchSender(roomId, targetId, false);
        if (threadId) this.fetchSender(roomId, threadId, true);
    }

    /**
     * Fetch an event older than the history, to know its sender and, for a thread root, whether the user participated.
     */
    private fetchSender(roomId: string, eventId: string, isThreadRoot: boolean): void {
        if (this.lookups.getSender(roomId, eventId) || this.fetching.has(eventId)) return;
        if (isThreadRoot) {
            // The js-sdk knows whether the user participated in the threads it has
            if (this.client.getRoom(roomId)?.getThread(eventId)) return;
        } else if (this.rooms.get(roomId)?.isMuted) {
            // Reactions aren't activity in muted rooms
            return;
        }
        this.fetching.add(eventId);
        this.client
            .fetchRoomEvent(roomId, eventId)
            .then((raw) => {
                if (raw.sender) {
                    this.events.set(
                        eventId,
                        this.client.getEventMapper({ preventReEmit: true })({ ...raw, room_id: roomId }),
                    );
                }
                const thread = raw.unsigned?.["m.relations"]?.[THREAD_RELATION_TYPE.name] as
                    | { current_user_participated?: boolean }
                    | undefined;
                if (thread?.current_user_participated) this.participatedThreads.add(eventId);
                this.emitChange();
            })
            .catch((e) => logger.warn(`Failed to fetch ${eventId} for the activity list`, e))
            .finally(() => this.fetching.delete(eventId));
    }

    private hasParticipated(roomId: string, threadRootId: string): boolean {
        if (this.participatedThreads.has(threadRootId)) return true;
        if (this.client.getRoom(roomId)?.getThread(threadRootId)?.hasCurrentUserParticipated) return true;
        if (this.lookups.getSender(roomId, threadRootId) === this.client.getSafeUserId()) return true;
        return this.rooms.get(roomId)?.ownLatestTs.has(threadRootId) ?? false;
    }

    private readonly onTimeline = (
        event: MatrixEvent,
        room: Room | undefined,
        toStartOfTimeline: boolean | undefined,
        removed: boolean,
        data: IRoomTimelineData,
    ): void => {
        // Only live events: the history is crawled by the index itself
        if (!room || removed || toStartOfTimeline || !data.liveEvent) return;
        const timelineSet = data.timeline.getTimelineSet();
        if (timelineSet.threadListType !== null || timelineSet === this.client.getNotifTimelineSet()) return;
        const history = this.rooms.get(room.roomId);
        if (!history) return;
        // After a gap, the head starts with the new live events
        if (history.older) history.head.oldestTs = Math.min(history.head.oldestTs, event.getTs());
        this.ingest(history, event);
        this.fetchMissingFor(event);
    };

    /**
     * After a gap in the sync, the js-sdk starts the room's timeline again: what precedes the new live events must be
     * crawled until it overlaps the history seen.
     */
    private readonly onTimelineReset = (room: Room | undefined, timelineSet: unknown): void => {
        if (!room || timelineSet !== room.getUnfilteredTimelineSet()) return;
        const history = this.rooms.get(room.roomId);
        if (!history) return;
        history.older = history.head;
        history.head = {
            token: room.getLiveTimeline().getPaginationToken(Direction.Backward),
            oldestTs: Infinity,
        };
        this.emitChange();
        // The new live events are added once the reset is done
        setTimeout(this.repair);
    };

    private readonly onRedaction = (redaction: MatrixEvent, room: Room): void => {
        const redacts = redaction.event.redacts ?? redaction.getContent().redacts;
        if (redacts && this.candidates.get(room.roomId)?.delete(redacts)) this.emitChange();
    };

    private readonly onReceipt = (event: MatrixEvent): void => {
        if (readReceiptChangeIsFor(event, this.client)) this.emitChange();
    };

    private readonly onMyMembership = (room: Room, membership: string): void => {
        if (membership === KnownMembership.Join) {
            this.addRoom(room);
            this.repair();
        } else if (membership !== KnownMembership.Invite) {
            this.removeRoom(room.roomId);
        }
        this.emitChange();
    };

    private readonly onRoom = (room: Room): void => {
        this.addRoom(room);
        this.emitChange();
    };

    private readonly onAccountData = (event: MatrixEvent): void => {
        if (event.getType() === EventType.PushRules) {
            // Muting or unmuting a room changes which of its events are kept: see them again
            for (const [roomId, history] of this.rooms) {
                const isMuted = getRoomNotifsState(this.client, roomId) === RoomNotifState.Mute;
                if (isMuted === history.isMuted) continue;
                const room = this.client.getRoom(roomId);
                this.removeRoom(roomId);
                if (room) this.addRoom(room);
            }
            this.repair();
        }
        // Push rules and direct message rooms change what is activity
        if (event.getType() === EventType.PushRules || event.getType() === EventType.Direct) this.emitChange();
    };
}

/** The time down to which a room's history is complete */
function coverage(history: RoomHistory): number {
    return history.head.token === null ? -Infinity : history.head.oldestTs;
}
