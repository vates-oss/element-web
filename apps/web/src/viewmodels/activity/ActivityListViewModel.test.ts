/*
 * Copyright 2026 Element Creations Ltd.
 *
 * SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
 * Please see LICENSE files in the repository root for full details.
 */

// @vitest-environment happy-dom

import { vi, describe, it, expect, beforeEach, afterEach, type Mock } from "vitest";
import {
    type EventTimeline,
    EventTimelineSet,
    EventType,
    type MatrixClient,
    type MatrixEvent,
    MsgType,
    ReceiptType,
    RelationType,
    type Room,
    RoomEvent,
    THREAD_RELATION_TYPE,
} from "matrix-js-sdk/src/matrix";
import { createTestClient, mkEvent } from "test-utils";

import { ActivityListViewModel } from "./ActivityListViewModel";
import defaultDispatcher from "../../dispatcher/dispatcher";
import { Action } from "../../dispatcher/actions";
import DMRoomMap from "../../utils/DMRoomMap";

const ME = "@me:server";

describe("ActivityListViewModel", () => {
    let client: MatrixClient;
    let timelineSet: EventTimelineSet;
    let vm: ActivityListViewModel;
    let authedRequest: Mock;
    /** Events of each fake room, by room id then event id */
    let roomEvents: Map<string, Map<string, MatrixEvent>>;
    /** Ids of the events the user has read */
    let read: Set<string>;
    /** When the user sent their read receipt, for the events which aren't loaded */
    let receiptTs: number | undefined;
    const highlights = new Set<string>();

    const fakeRoom = (roomId: string): Room =>
        ({
            roomId,
            name: `Room ${roomId}`,
            findEventById: (id: string) => roomEvents.get(roomId)?.get(id),
            hasUserReadEvent: (_userId: string, id: string) => read.has(id),
            getReadReceiptForUserId: () =>
                receiptTs === undefined ? null : { eventId: "$x", data: { ts: receiptTs } },
            getLiveTimeline: () => ({ getEvents: () => [...(roomEvents.get(roomId)?.values() ?? [])] }),
            getThreads: () => [],
            getMember: () => null,
        }) as unknown as Room;

    const mkMessage = (
        id: string,
        {
            user = "@alice:server",
            room = "!room:server",
            threadRoot = undefined as string | undefined,
            replyTo = undefined as string | undefined,
        } = {},
    ): MatrixEvent => {
        let relatesTo: object | undefined;
        // In a thread, replyTo is the fallback for clients without threads
        if (threadRoot && replyTo) {
            relatesTo = {
                "rel_type": THREAD_RELATION_TYPE.name,
                "event_id": threadRoot,
                "is_falling_back": true,
                "m.in_reply_to": { event_id: replyTo },
            };
        } else if (threadRoot) relatesTo = { rel_type: THREAD_RELATION_TYPE.name, event_id: threadRoot };
        else if (replyTo) relatesTo = { "m.in_reply_to": { event_id: replyTo } };
        const ev = mkEvent({
            event: true,
            id,
            type: EventType.RoomMessage,
            room,
            user,
            ts: Number(id.slice(1)),
            content: { msgtype: MsgType.Text, body: `hello ${id}`, ...(relatesTo && { "m.relates_to": relatesTo }) },
        });
        if (!roomEvents.has(room)) roomEvents.set(room, new Map());
        roomEvents.get(room)!.set(id, ev);
        return ev;
    };

    /** Add a notifying message to the notification timeline set */
    const addNotification = (
        id: string,
        { highlight = false, ...opts }: Parameters<typeof mkMessage>[1] & { highlight?: boolean } = {},
    ): void => {
        const ev = mkMessage(id, opts);
        if (highlight) highlights.add(id);
        timelineSet.addLiveEvent(ev, { addToState: false });
    };

    /** A notification as returned by /notifications, for an event which isn't loaded in its room */
    const serverNotification = (id: string, { ts = 1, room = "!room:server" } = {}): object => ({
        room_id: room,
        actions: ["notify"],
        ts,
        read: false,
        event: {
            event_id: id,
            type: "m.room.message",
            sender: "@alice:server",
            origin_server_ts: ts,
            content: { body: `hello ${id}` },
        },
    });

    /** A read receipt moving in a room, the user's own by default */
    const emitReceipt = (user = ME): void => {
        const ev = mkEvent({
            event: true,
            type: EventType.Receipt,
            room: "!room:server",
            user,
            content: { $x: { [ReceiptType.Read]: { [user]: { ts: 1 } } } },
        });
        client.emit(RoomEvent.Receipt, ev, fakeRoom("!room:server"));
    };

    /** A reaction arriving from sync in a room timeline */
    const addReaction = (
        id: string,
        target: string,
        { user = "@carol:server", room = "!room:server", threadRoot = undefined as string | undefined } = {},
    ): void => {
        const ev = mkEvent({
            event: true,
            id,
            type: EventType.Reaction,
            room,
            user,
            ts: Number(id.slice(1)),
            content: { "m.relates_to": { rel_type: RelationType.Annotation, event_id: target, key: "👍" } },
        });
        // The js-sdk puts reactions to thread messages in the thread
        if (threadRoot) ev.setThreadId(threadRoot);
        roomEvents.get(room)?.set(id, ev);
        client.emit(RoomEvent.Timeline, ev, undefined, false, false, {
            // A room timeline, not the notification one
            timeline: { getTimelineSet: () => null } as unknown as EventTimeline,
            liveEvent: true,
        });
    };

    beforeEach(() => {
        client = createTestClient();
        vi.mocked(client.getUserId).mockReturnValue(ME);
        vi.mocked(client.getSafeUserId).mockReturnValue(ME);
        roomEvents = new Map();
        read = new Set();
        receiptTs = undefined;
        vi.mocked(client.getRoom).mockImplementation((roomId) => (roomId ? fakeRoom(roomId) : null));
        vi.mocked(client.getRooms).mockImplementation(() => [...roomEvents.keys()].map(fakeRoom));
        timelineSet = new EventTimelineSet(undefined, { timelineSupport: true });
        client.getNotifTimelineSet = vi.fn().mockReturnValue(timelineSet);
        authedRequest = vi.fn().mockResolvedValue({ next_token: "", notifications: [] });
        // @ts-expect-error mocking the http api
        client.http = { authedRequest };
        client.getPushDetailsForEvent = vi.fn();
        highlights.clear();
        vi.mocked(client.getPushActionsForEvent).mockImplementation((e) => ({
            notify: true,
            tweaks: { highlight: highlights.has(e.getId()!) },
        }));
        DMRoomMap.setShared({
            getUserIdForRoomId: (roomId: string) => (roomId === "!dm:server" ? "@alice:server" : undefined),
        } as unknown as DMRoomMap);
        vm = new ActivityListViewModel({ client });
    });

    afterEach(() => {
        vm.dispose();
        vi.restoreAllMocks();
    });

    it("fetches every notification, not only highlights, on creation", async () => {
        vm.dispose();
        authedRequest.mockResolvedValue({
            next_token: "",
            notifications: [serverNotification("$old", { room: "!dm:server" })],
        });
        vm = new ActivityListViewModel({ client });
        expect(authedRequest).toHaveBeenLastCalledWith("GET", "/notifications", { limit: "20" });
        await vi.waitFor(() => expect(vm.getSnapshot().isLoading).toBe(false));
        expect(vm.getSnapshot().items).toEqual([
            expect.objectContaining({ id: "$old", roomId: "!dm:server", isDirect: true, kind: "message" }),
        ]);
    });

    it("adds live notifications, newest first, with their sender and read state", () => {
        addNotification("$1");
        addNotification("$2", { user: "@bob:server" });
        read.add("$1");
        // Other people's receipts don't change what the user has read
        emitReceipt("@bob:server");
        expect(vm.getSnapshot().items[1].isUnread).toBe(true);
        emitReceipt();

        const { items } = vm.getSnapshot();
        expect(items.map((i) => i.id)).toEqual(["$2", "$1"]);
        expect(items[0]).toMatchObject({ senderId: "@bob:server", roomName: "Room !room:server", isUnread: true });
        expect(items[0].preview).toContain("hello $2");
        expect(items[1].isUnread).toBe(false);
    });

    it("tells mentions, replies, thread messages and plain messages apart", () => {
        mkMessage("$1", { user: ME });
        addNotification("$2");
        addNotification("$3", { user: "@bob:server", highlight: true });
        addNotification("$4", { user: "@dave:server", replyTo: "$1" });
        addNotification("$5", { user: "@erin:server", threadRoot: "$root" });
        expect(vm.getSnapshot().items.map((i) => [i.id, i.kind])).toEqual([
            ["$5", "thread"],
            ["$4", "reply"],
            ["$3", "mention"],
            ["$2", "message"],
        ]);
    });

    it("lists reactions to the user's messages, from sync and from loaded timelines", () => {
        mkMessage("$1", { user: ME });
        mkMessage("$2");
        addReaction("$3", "$1");
        addReaction("$4", "$2", { user: "@dave:server" }); // not the user's message
        expect(vm.getSnapshot().items).toEqual([
            expect.objectContaining({
                id: "$3",
                kind: "reaction",
                reaction: "👍",
                preview: expect.stringContaining("$1"),
            }),
        ]);

        // Reactions already loaded when the list opens
        vm.dispose();
        vm = new ActivityListViewModel({ client });
        expect(vm.getSnapshot().items.map((i) => i.id)).toEqual(["$3"]);
    });

    it("filters notifications", () => {
        mkMessage("$1", { user: ME });
        addNotification("$2", { highlight: true, user: "@bob:server" });
        addNotification("$3", { threadRoot: "$root" });
        // Highlighted, as replies mention the author of the replied-to message
        addNotification("$4", { replyTo: "$1", user: "@dave:server", highlight: true });
        addReaction("$5", "$1");
        addNotification("$6", { room: "!dm:server" });
        mkMessage("$7", { user: ME, room: "!dm:server" });
        addReaction("$8", "$7", { room: "!dm:server" });
        mkMessage("$9", { user: ME, threadRoot: "$root" });
        addReaction("$10", "$9", { threadRoot: "$root" });
        // Its reply fallback points to the user's thread message, but it's not a reply
        addNotification("$11", { threadRoot: "$root", replyTo: "$9", user: "@bob:server" });
        read.add("$2");

        const ids = (): string[] => vm.getSnapshot().items.map((i) => i.id);
        vm.onToggleFilter("mentions");
        expect(ids()).toEqual(["$2"]);
        vm.onToggleFilter("direct");
        expect(ids()).toEqual(["$6"]);
        vm.onToggleFilter("threads");
        expect(ids()).toEqual(["$11", "$3"]);
        vm.onToggleFilter("replies");
        expect(ids()).toEqual(["$4"]);
        vm.onToggleFilter("reactions");
        expect(ids()).toEqual(["$10", "$8", "$5"]);
        expect(vm.getSnapshot().activeFilterId).toBe("reactions");

        // Clicking the active filter again clears it
        vm.onToggleFilter("reactions");
        expect(vm.getSnapshot().activeFilterId).toBeUndefined();
        expect(ids()).toHaveLength(8);
    });

    it("shows only unread activity in the unread tab, combined with the filter", () => {
        addNotification("$1", { highlight: true });
        addNotification("$2", { threadRoot: "$root", user: "@bob:server" });
        addNotification("$3", { threadRoot: "$root", user: "@dave:server" });
        read.add("$1");
        read.add("$2");
        emitReceipt();

        const ids = (): string[] => vm.getSnapshot().items.map((i) => i.id);
        expect(vm.getSnapshot().activeTabId).toBe("all");
        vm.onSelectTab("unread");
        expect(vm.getSnapshot().activeTabId).toBe("unread");
        expect(ids()).toEqual(["$3"]);

        // The unread thread messages
        vm.onToggleFilter("threads");
        expect(ids()).toEqual(["$3"]);
        vm.onToggleFilter("mentions");
        expect(ids()).toEqual([]);

        vm.onSelectTab("all");
        expect(ids()).toEqual(["$1"]);
    });

    it("groups consecutive notifications of the same kind from the same sender in the same room", () => {
        addNotification("$1");
        addNotification("$2");
        addNotification("$3", { highlight: true });
        addNotification("$4", { user: "@bob:server" });
        addNotification("$5", { room: "!other:server" });
        const { items } = vm.getSnapshot();
        expect(items.map((i) => [i.id, i.count])).toEqual([
            ["$5", 1],
            ["$4", 1],
            ["$3", 1],
            ["$1", 2],
        ]);
        // The group points at its oldest event and shows its newest one
        expect(items[3].preview).toContain("hello $2");
    });

    it("does not group notifications from different threads", () => {
        addNotification("$1", { threadRoot: "$rootA" });
        addNotification("$2", { threadRoot: "$rootB" });
        expect(vm.getSnapshot().items.map((i) => i.count)).toEqual([1, 1]);
    });

    it("tells whether older notifications, not loaded in their room, are read from the receipt time", async () => {
        vm.dispose();
        receiptTs = 5;
        authedRequest.mockResolvedValue({
            next_token: "",
            // In different rooms, not to be grouped
            notifications: [
                serverNotification("$1", { ts: 1 }),
                serverNotification("$10", { ts: 10, room: "!b:server" }),
            ],
        });
        vm = new ActivityListViewModel({ client });
        await vi.waitFor(() => expect(vm.getSnapshot().isLoading).toBe(false));
        expect(vm.getSnapshot().items.map((i) => [i.id, i.isUnread])).toEqual([
            ["$10", true],
            ["$1", false],
        ]);
    });

    it("fetches more pages while they have nothing for the active filter, up to a limit", async () => {
        vm.dispose();
        let page = 0;
        authedRequest.mockClear().mockImplementation(async () => {
            page++;
            return { next_token: `token${page}`, notifications: [serverNotification(`$${page}`, { ts: 100 - page })] };
        });
        vm = new ActivityListViewModel({ client });
        await vi.waitFor(() => expect(vm.getSnapshot().isLoading).toBe(false));
        expect(authedRequest).toHaveBeenCalledTimes(1);

        // Nothing to show: fetches 5 pages of plain messages, then gives up
        vm.onToggleFilter("mentions");
        await vi.waitFor(() => expect(vm.getSnapshot().isLoading).toBe(false));
        expect(authedRequest).toHaveBeenCalledTimes(6);
        expect(authedRequest).toHaveBeenLastCalledWith("GET", "/notifications", { limit: "20", from: "token5" });

        // Stops at the first page with something to show
        highlights.add("$7");
        await vm.loadMore();
        expect(authedRequest).toHaveBeenCalledTimes(7);
        expect(vm.getSnapshot().items.map((i) => i.id)).toEqual(["$7"]);
    });

    it("fetches the latest notifications again when the js-sdk resets the notification timeline", async () => {
        await vi.waitFor(() => expect(vm.getSnapshot().isLoading).toBe(false));
        authedRequest.mockResolvedValue({ next_token: "", notifications: [serverNotification("$1")] });
        timelineSet.resetLiveTimeline("end");
        await vi.waitFor(() => expect(vm.getSnapshot().items.map((i) => i.id)).toEqual(["$1"]));
        expect(authedRequest).toHaveBeenLastCalledWith("GET", "/notifications", { limit: "20" });
    });

    it("stops paginating once the server has no more notifications", async () => {
        await vi.waitFor(() => expect(vm.getSnapshot().isLoading).toBe(false));
        vm.loadMore();
        expect(authedRequest).toHaveBeenCalledTimes(1);
    });

    it("opens the room at the oldest event of the group and reads the group", () => {
        const spy = vi.spyOn(defaultDispatcher, "dispatch");
        addNotification("$1");
        addNotification("$2");
        vm.onItemClick(vm.getSnapshot().items[0].id);
        expect(spy).toHaveBeenCalledWith(
            expect.objectContaining({
                action: Action.ViewRoom,
                room_id: "!room:server",
                event_id: "$1",
                highlighted: true,
            }),
        );
        expect(client.sendReadReceipt).toHaveBeenCalledWith(expect.objectContaining({ event: expect.anything() }));
        expect(vi.mocked(client.sendReadReceipt).mock.calls[0][0]!.getId()).toBe("$2");
    });

    it("opens the message reacted to, and doesn't send a receipt when already read", () => {
        const spy = vi.spyOn(defaultDispatcher, "dispatch");
        mkMessage("$1", { user: ME });
        addReaction("$2", "$1");
        read.add("$2");
        emitReceipt();
        vm.onItemClick("$2");
        expect(spy).toHaveBeenCalledWith(expect.objectContaining({ event_id: "$1" }));
        expect(client.sendReadReceipt).not.toHaveBeenCalled();
    });
});
