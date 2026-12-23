/*
 * Copyright 2026 Element Creations Ltd.
 *
 * SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
 * Please see LICENSE files in the repository root for full details.
 */

// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
    EventType,
    type MatrixClient,
    type MatrixEvent,
    MsgType,
    RelationType,
    type Room,
    TypedEventEmitter,
} from "matrix-js-sdk/src/matrix";
import { type ActivityKind } from "@element-hq/web-shared-components";

import { createTestClient, mkEvent } from "../../test/test-utils";
import defaultDispatcher from "../../dispatcher/dispatcher";
import { Action } from "../../dispatcher/actions";
import { type ActivityIndex, ActivityIndexEvent } from "./ActivityIndex";
import { type ClassifiedActivity } from "./classifyActivity";
import { ActivityListViewModel, groupConsecutive } from "./ActivityListViewModel";

const ME = "@me:server";

/** An index with the activities set by the test */
class FakeIndex extends TypedEventEmitter<ActivityIndexEvent, { [ActivityIndexEvent.Change]: () => void }> {
    public activities: ClassifiedActivity[] = [];
    public read = new Set<string>();
    public horizon = 0;
    public isLoading = false;
    public hasError = false;
    public events = new Map<string, MatrixEvent>();
    public loadMore = vi.fn(async (): Promise<number> => 0);
    public get canLoadMore(): boolean {
        return this.horizon > -Infinity;
    }
    public getActivities = (): ClassifiedActivity[] => this.activities;
    public getHorizon = (): number => this.horizon;
    public isRead = (event: MatrixEvent): boolean => this.read.has(event.getId()!);
    public findEvent = (_roomId: string, eventId: string): MatrixEvent | undefined => this.events.get(eventId);
    public change(): void {
        this.emit(ActivityIndexEvent.Change);
    }
}

describe("ActivityListViewModel", () => {
    let client: MatrixClient;
    let index: FakeIndex;
    let vm: ActivityListViewModel;

    const activity = (
        id: string,
        kind: ActivityKind,
        {
            ts = 0,
            room = "!room:server",
            user = "@alice:server",
            isDirect = false,
            targetId,
        }: { ts?: number; room?: string; user?: string; isDirect?: boolean; targetId?: string } = {},
    ): ClassifiedActivity => {
        const event = mkEvent({
            event: true,
            id,
            ts,
            room,
            user,
            ...(kind === "reaction"
                ? {
                      type: EventType.Reaction,
                      content: { "m.relates_to": { rel_type: RelationType.Annotation, event_id: targetId, key: "👍" } },
                  }
                : kind === "invite"
                  ? { type: EventType.RoomMember, skey: ME, content: { membership: "invite" } }
                  : { type: EventType.RoomMessage, content: { msgtype: MsgType.Text, body: `hello ${id}` } }),
        });
        return {
            event,
            kind,
            isInvite: kind === "invite",
            isCall: kind === "call",
            isReaction: kind === "reaction",
            isReply: kind === "reply",
            isMention: kind === "mention",
            isThread: kind === "thread",
            isDirect,
            targetId,
        };
    };

    const ids = (): string[] => vm.getSnapshot().items.map((item) => item.id);

    beforeEach(() => {
        client = createTestClient();
        vi.mocked(client.getRoom).mockImplementation(
            (roomId) => ({ roomId, name: `Room ${roomId}`, getMember: () => null }) as unknown as Room,
        );
        index = new FakeIndex();
        index.events.set(
            "$mine",
            mkEvent({
                event: true,
                id: "$mine",
                type: EventType.RoomMessage,
                room: "!room:server",
                user: ME,
                content: { msgtype: MsgType.Text, body: "my message" },
            }),
        );
        index.activities = [
            activity("$5", "reaction", { ts: 5, room: "!other:server", user: "@carol:server", targetId: "$mine" }),
            activity("$4", "mention", { ts: 4 }),
            activity("$3", "mention", { ts: 3 }),
            activity("$2", "invite", { ts: 2, room: "!invite:server" }),
            activity("$1", "message", { ts: 1, room: "!dm:server", isDirect: true }),
        ];
        index.read.add("$1").add("$3");
    });

    afterEach(() => {
        vm.dispose();
    });

    it("shows the activities newest first, grouping consecutive ones of a sender", () => {
        vm = new ActivityListViewModel({ client, index: index as unknown as ActivityIndex });
        const { items } = vm.getSnapshot();
        expect(items.map((item) => [item.id, item.kind, item.count, item.isUnread])).toEqual([
            ["$5", "reaction", 1, true],
            // Clicking opens the oldest of the group
            ["$3", "mention", 2, true],
            ["$2", "invite", 1, true],
            ["$1", "message", 1, false],
        ]);
        // A reaction shows the message it is about, an invite nothing
        expect(items[0]).toMatchObject({ reaction: "👍", preview: "my message", roomName: "Room !other:server" });
        expect(items[2].preview).toBe("");
        expect(items[3]).toMatchObject({ isDirect: true, preview: "hello $1" });
    });

    it("filters by read state and kind, and follows the index", () => {
        vm = new ActivityListViewModel({ client, index: index as unknown as ActivityIndex });
        vm.onSelectTab("unread");
        expect(ids()).toEqual(["$5", "$4", "$2"]);
        vm.onToggleFilter("invites");
        expect(ids()).toEqual(["$2"]);
        vm.onToggleFilter("invites");
        vm.onToggleFilter("direct");
        // Read: not in the unread tab
        expect(ids()).toEqual([]);
        vm.onSelectTab("all");
        expect(ids()).toEqual(["$1"]);

        index.activities.push(activity("$0", "message", { room: "!dm:server", isDirect: true, user: "@bob:server" }));
        index.change();
        expect(ids()).toEqual(["$1", "$0"]);
    });

    it("states the horizon, and loads older activity until the list has a page more", async () => {
        index.activities = [];
        index.horizon = new Date(2026, 11, 3).getTime();
        let page = 0;
        index.loadMore.mockImplementation(async () => {
            page++;
            index.activities.push(activity(`$${page}`, "mention", { ts: -page, user: `@user${page}:server` }));
            return 3;
        });
        vm = new ActivityListViewModel({ client, index: index as unknown as ActivityIndex });
        expect(vm.getSnapshot()).toMatchObject({ canLoadMore: true, isLoading: true });
        expect(vm.getSnapshot().horizon).toMatch(/Dec/);
        // The list was empty: up to 12 pages, 4 calls to the index
        await vi.waitFor(() => expect(vm.getSnapshot().isLoading).toBe(false));
        expect(index.loadMore).toHaveBeenCalledTimes(4);
        expect(ids()).toHaveLength(4);

        index.loadMore.mockClear();
        index.horizon = -Infinity;
        index.change();
        expect(vm.getSnapshot()).toMatchObject({ canLoadMore: false, horizon: undefined });
        await vm.loadMore();
        expect(index.loadMore).not.toHaveBeenCalled();
    });

    it("stops loading when crawling fails, until loading again", async () => {
        index.activities = [];
        index.loadMore.mockImplementation(async () => {
            index.hasError = true;
            return 1;
        });
        vm = new ActivityListViewModel({ client, index: index as unknown as ActivityIndex });
        await vi.waitFor(() => expect(vm.getSnapshot().isLoading).toBe(false));
        expect(index.loadMore).toHaveBeenCalledTimes(1);
        expect(vm.getSnapshot().hasError).toBe(true);
    });

    it("opens the activity, the message reacted to or the invited room, and reads it", () => {
        vm = new ActivityListViewModel({ client, index: index as unknown as ActivityIndex });
        const dispatch = vi.spyOn(defaultDispatcher, "dispatch");

        vm.onItemClick("$3");
        expect(dispatch).toHaveBeenLastCalledWith(
            expect.objectContaining({ action: Action.ViewRoom, room_id: "!room:server", event_id: "$3" }),
        );
        // The newest of the group is unread: read up to it
        expect(client.sendReadReceipt).toHaveBeenLastCalledWith(index.activities[1].event);

        vm.onItemClick("$5");
        expect(dispatch).toHaveBeenLastCalledWith(expect.objectContaining({ event_id: "$mine", highlighted: true }));

        vi.mocked(client.sendReadReceipt).mockClear();
        vm.onItemClick("$2");
        expect(dispatch).toHaveBeenLastCalledWith(
            expect.objectContaining({ room_id: "!invite:server", event_id: undefined }),
        );
        expect(client.sendReadReceipt).not.toHaveBeenCalled();
    });
});

describe("groupConsecutive", () => {
    it("keeps threads and senders apart", () => {
        const mk = (id: string, user: string, threadRoot?: string): ClassifiedActivity =>
            ({
                kind: "thread",
                event: { getRoomId: () => "!r", getSender: () => user, threadRootId: threadRoot, getId: () => id },
            }) as unknown as ClassifiedActivity;
        const groups = groupConsecutive([
            mk("$1", "@a", "$t"),
            mk("$2", "@a", "$t"),
            mk("$3", "@a", "$u"),
            mk("$4", "@b"),
        ]);
        expect(groups.map((group) => group.length)).toEqual([2, 1, 1]);
    });
});
