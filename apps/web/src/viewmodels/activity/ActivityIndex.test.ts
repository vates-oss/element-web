/*
 * Copyright 2026 Element Creations Ltd.
 *
 * SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
 * Please see LICENSE files in the repository root for full details.
 */

// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, type Mock, vi } from "vitest";
import {
    ClientEvent,
    Direction,
    type EventTimelineSet,
    EventType,
    type IEvent,
    KnownMembership,
    type MatrixClient,
    MatrixEvent,
    MsgType,
    RelationType,
    type Room,
    RoomEvent,
    THREAD_RELATION_TYPE,
} from "matrix-js-sdk/src/matrix";
import { decryptExistingEvent } from "matrix-js-sdk/src/testing";

import { createTestClient } from "../../test/test-utils";
import DMRoomMap from "../../utils/DMRoomMap";
import { getRoomNotifsState, RoomNotifState } from "../../RoomNotifs";
import { ActivityIndex } from "./ActivityIndex";

vi.mock("../../RoomNotifs", async (importOriginal) => ({
    ...(await importOriginal<typeof import("../../RoomNotifs")>()),
    getRoomNotifsState: vi.fn(),
}));

const ME = "@me:server";
/** Events returned by one /messages request of the fake server */
const SERVER_PAGE_SIZE = 3;

describe("ActivityIndex", () => {
    let client: MatrixClient;
    let index: ActivityIndex;
    /** History of each room on the fake server, newest first */
    let server: Map<string, Partial<IEvent>[]>;
    let rooms: Map<string, Room>;
    /** Events the js-sdk has loaded in their room */
    let loaded: Map<string, MatrixEvent>;
    /** Events mapped from /messages, by id */
    let mapped: Map<string, MatrixEvent>;
    let highlights: Set<string>;
    let read: Set<string>;
    let muted: Set<string>;
    let receiptTs: number | undefined;
    let createMessagesRequest: Mock;
    let fetchRoomEvent: Mock;
    const unfilteredSet = {} as EventTimelineSet;

    const raw = (
        id: string,
        ts: number,
        {
            room = "!a",
            sender = "@alice:server",
            type = EventType.RoomMessage as string,
            content = { msgtype: MsgType.Text, body: id } as object,
        } = {},
    ): Partial<IEvent> => ({ event_id: id, room_id: room, sender, type, origin_server_ts: ts, content });

    const inThread = (root: string): object => ({
        "msgtype": MsgType.Text,
        "body": "in thread",
        "m.relates_to": { rel_type: THREAD_RELATION_TYPE.name, event_id: root, is_falling_back: true },
    });

    const addRoom = (roomId: string, history: Partial<IEvent>[]): Room => {
        server.set(roomId, history);
        const room = {
            roomId,
            name: roomId,
            getMyMembership: () => KnownMembership.Join,
            isSpaceRoom: () => false,
            getLastLiveEvent: () => (history[0] ? new MatrixEvent(history[0]) : undefined),
            findEventById: (id: string) => loaded.get(id),
            hasUserReadEvent: (_userId: string, id: string) => read.has(id),
            getReadReceiptForUserId: () =>
                receiptTs === undefined ? null : { eventId: "$unknown", data: { ts: receiptTs } },
            getThread: () => null,
            getUnfilteredTimelineSet: () => unfilteredSet,
            getLiveTimeline: () => ({ getPaginationToken: () => `before:${server.get(roomId)![0].event_id}` }),
            currentState: { getStateEvents: () => null },
        } as unknown as Room;
        rooms.set(roomId, room);
        return room;
    };

    const ids = (): string[] => index.getActivities().map((activity) => activity.event.getId()!);
    const kinds = (): string[] => index.getActivities().map((activity) => activity.kind);

    /** Crawl every room down to its start */
    const loadAll = async (): Promise<void> => {
        while (index.canLoadMore) await index.loadMore();
    };

    const emitLive = (event: Partial<IEvent>): void => {
        const room = rooms.get(event.room_id!)!;
        const history = server.get(room.roomId)!;
        if (!history.some((ev) => ev.event_id === event.event_id)) history.unshift(event);
        const ev = new MatrixEvent(event);
        loaded.set(ev.getId()!, ev);
        client.emit(RoomEvent.Timeline, ev, room, false, false, {
            timeline: { getTimelineSet: () => ({ threadListType: null }) },
            liveEvent: true,
        } as never);
    };

    beforeEach(() => {
        server = new Map();
        rooms = new Map();
        loaded = new Map();
        mapped = new Map();
        highlights = new Set();
        read = new Set();
        muted = new Set();
        receiptTs = undefined;

        createMessagesRequest = vi.fn(async (roomId: string, from: string | null) => {
            const history = server.get(roomId)!;
            const start = from ? history.findIndex((ev) => `before:${ev.event_id}` === from) + 1 : 0;
            const chunk = history.slice(start, start + SERVER_PAGE_SIZE);
            const more = start + SERVER_PAGE_SIZE < history.length;
            return { chunk, start: from, end: more ? `before:${chunk.at(-1)!.event_id}` : undefined };
        });
        fetchRoomEvent = vi.fn().mockRejectedValue(new Error("not found"));
        client = createTestClient();
        Object.assign(client, {
            getUserId: () => ME,
            getSafeUserId: () => ME,
            getRooms: () => [...rooms.values()],
            getRoom: (roomId: string) => rooms.get(roomId) ?? null,
            getNotifTimelineSet: () => null,
            getPushActionsForEvent: (ev: MatrixEvent) => ({
                notify: highlights.has(ev.getId()!),
                tweaks: { highlight: highlights.has(ev.getId()!) },
            }),
            getEventMapper: () => (event: Partial<IEvent>) => {
                const ev = loaded.get(event.event_id!) ?? new MatrixEvent(event);
                mapped.set(ev.getId()!, ev);
                return ev;
            },
            createMessagesRequest,
            fetchRoomEvent,
        });
        vi.spyOn(DMRoomMap, "shared").mockReturnValue({
            getUserIdForRoomId: () => undefined,
        } as unknown as DMRoomMap);
        vi.mocked(getRoomNotifsState).mockImplementation((_client, roomId) =>
            muted.has(roomId) ? RoomNotifState.Mute : RoomNotifState.AllMessages,
        );
    });

    afterEach(() => {
        index.dispose();
    });

    it("is complete down to each room's last event until crawled, and crawls the most recent rooms first", async () => {
        highlights.add("$a2").add("$b1");
        addRoom("!a", [raw("$a4", 40), raw("$a3", 30), raw("$a2", 20), raw("$a1", 10)]);
        addRoom("!b", [raw("$b1", 25, { room: "!b" })]);
        index = new ActivityIndex(client);
        expect(index.getHorizon()).toBe(40);
        expect(ids()).toEqual([]);

        await index.loadMore(1);
        expect(createMessagesRequest).toHaveBeenLastCalledWith("!a", null, 50, Direction.Backward);
        // !a is seen down to $a2, but !b only down to its last event
        expect(index.getHorizon()).toBe(25);
        expect(ids()).toEqual([]);

        await index.loadMore(1);
        expect(createMessagesRequest).toHaveBeenLastCalledWith("!b", null, 50, Direction.Backward);
        expect(index.getHorizon()).toBe(20);
        expect(ids()).toEqual(["$b1"]);

        await index.loadMore(1);
        expect(createMessagesRequest).toHaveBeenLastCalledWith("!a", "before:$a2", 50, Direction.Backward);
        expect(index.getHorizon()).toBe(-Infinity);
        expect(index.canLoadMore).toBe(false);
        expect(ids()).toEqual(["$b1", "$a2"]);
    });

    it("finds the thread replies and reactions which the js-sdk's pagination drops", async () => {
        // Shown before the next page has them
        fetchRoomEvent.mockImplementation(async (_roomId: string, eventId: string) => ({
            event_id: eventId,
            sender: eventId === "$mine" ? ME : "@bob:server",
        }));
        addRoom("!a", [
            raw("$reaction", 50, {
                type: EventType.Reaction,
                content: { "m.relates_to": { rel_type: RelationType.Annotation, event_id: "$mine", key: "👍" } },
            }),
            raw("$reply", 40, { content: inThread("$root") }),
            raw("$myReply", 30, { sender: ME, content: inThread("$root") }),
            raw("$otherThread", 25, { content: inThread("$other") }),
            raw("$root", 20, { sender: "@bob:server" }),
            raw("$mine", 10, { sender: ME }),
        ]);
        index = new ActivityIndex(client);
        await loadAll();
        expect(kinds()).toEqual(["reaction", "thread"]);
        expect(ids()).toEqual(["$reaction", "$reply"]);
        // The message reacted to is kept for its preview
        expect(index.findEvent("!a", "$mine")?.getId()).toBe("$mine");
    });

    it("fetches the messages reacted to and thread roots older than the history", async () => {
        fetchRoomEvent.mockImplementation(async (_roomId: string, eventId: string) =>
            eventId === "$old"
                ? { event_id: "$old", sender: ME }
                : {
                      event_id: eventId,
                      sender: "@bob:server",
                      unsigned: { "m.relations": { [THREAD_RELATION_TYPE.name]: { current_user_participated: true } } },
                  },
        );
        addRoom("!a", [
            raw("$reaction", 50, {
                type: EventType.Reaction,
                content: { "m.relates_to": { rel_type: RelationType.Annotation, event_id: "$old", key: "👍" } },
            }),
            raw("$reply", 40, { content: inThread("$oldRoot") }),
            raw("$x", 30),
            raw("$y", 20),
        ]);
        index = new ActivityIndex(client);
        await index.loadMore(1);
        await vi.waitFor(() => expect(ids()).toEqual(["$reaction", "$reply"]));
        expect(fetchRoomEvent).toHaveBeenCalledWith("!a", "$old");
        expect(index.findEvent("!a", "$old")?.getSender()).toBe(ME);
        expect(fetchRoomEvent).toHaveBeenCalledWith("!a", "$oldRoot");
    });

    it("adds live events, and crawls a gap in the sync until it overlaps the history seen", async () => {
        highlights.add("$a1").add("$a5").add("$a6");
        addRoom("!a", [raw("$a4", 40), raw("$a3", 30), raw("$a2", 20), raw("$a1", 10), raw("$a0", 5)]);
        index = new ActivityIndex(client);
        await index.loadMore(1);
        expect(index.getHorizon()).toBe(20);

        // A live event, without a gap: the history stays complete down to $a2
        emitLive(raw("$a5", 50));
        expect(ids()).toEqual(["$a5"]);

        // A gap: the sync only has the latest event, and skipped the ones before
        const latest = raw("$a6", 70);
        server.get("!a")!.unshift(latest, raw("$skipped2", 60), raw("$skipped1", 55));
        client.emit(RoomEvent.TimelineReset, rooms.get("!a"), unfilteredSet, true);
        emitLive(latest);
        expect(index.getHorizon()).toBe(70);
        expect(ids()).toEqual([]);

        // The gap is crawled back to the lowest horizon reached, and joins the history seen once it overlaps
        await vi.waitFor(() => expect(index.getHorizon()).toBe(20));
        expect(createMessagesRequest).toHaveBeenCalledWith("!a", "before:$a6", 50, Direction.Backward);
        expect(ids()).toEqual(["$a6", "$a5"]);
        // ...without going over what was already seen
        expect(createMessagesRequest).toHaveBeenCalledTimes(2);
    });

    it("tells read state from the js-sdk for loaded events, and from the receipts' time otherwise", async () => {
        highlights.add("$loaded").add("$new").add("$old");
        addRoom("!a", [raw("$loaded", 30), raw("$new", 20), raw("$old", 10)]);
        loaded.set("$loaded", new MatrixEvent(raw("$loaded", 30)));
        index = new ActivityIndex(client);
        await loadAll();
        receiptTs = 15;
        const unread = (): string[] =>
            index
                .getActivities()
                .filter((activity) => !index.isRead(activity.event))
                .map((activity) => activity.event.getId()!);
        expect(unread()).toEqual(["$loaded", "$new"]);
        read.add("$loaded");
        expect(unread()).toEqual(["$new"]);
    });

    it("classifies encrypted events once decrypted", async () => {
        highlights.add("$e");
        addRoom("!a", [raw("$e", 10, { type: EventType.RoomMessageEncrypted, content: { algorithm: "m.megolm" } })]);
        index = new ActivityIndex(client);
        await loadAll();
        expect(ids()).toEqual([]);
        await decryptExistingEvent(mapped.get("$e")!, {
            plainType: EventType.RoomMessage,
            plainContent: { msgtype: MsgType.Text, body: "hi @me" },
        });
        expect(ids()).toEqual(["$e"]);
    });

    it("forgets the rooms the user leaves, and crawls again a room muted or unmuted", async () => {
        highlights.add("$a1");
        const room = addRoom("!a", [raw("$a1", 10)]);
        index = new ActivityIndex(client);
        await loadAll();
        expect(ids()).toEqual(["$a1"]);

        muted.add("!a");
        client.emit(ClientEvent.AccountData, new MatrixEvent({ type: EventType.PushRules, content: {} }));
        await vi.waitFor(() => expect(createMessagesRequest).toHaveBeenCalledTimes(2));
        // A mention in a muted room isn't activity
        expect(ids()).toEqual([]);

        muted.delete("!a");
        client.emit(ClientEvent.AccountData, new MatrixEvent({ type: EventType.PushRules, content: {} }));
        await vi.waitFor(() => expect(ids()).toEqual(["$a1"]));

        client.emit(RoomEvent.MyMembership, room, KnownMembership.Leave);
        expect(ids()).toEqual([]);
    });
});
