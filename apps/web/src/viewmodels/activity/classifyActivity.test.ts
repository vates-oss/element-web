/*
 * Copyright 2026 Element Creations Ltd.
 *
 * SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
 * Please see LICENSE files in the repository root for full details.
 */

// @vitest-environment happy-dom

import { beforeEach, describe, expect, it } from "vitest";
import {
    EventType,
    type IEvent,
    KnownMembership,
    type MatrixClient,
    type MatrixEvent,
    MsgType,
    RelationType,
    THREAD_RELATION_TYPE,
} from "matrix-js-sdk/src/matrix";

import { mkEvent } from "../../test/test-utils";
import { type ActivityLookups, classifyActivity, matchesFilter } from "./classifyActivity";

const ME = "@me:server";
const ROOM = "!room:server";
const DM = "!dm:server";

describe("classifyActivity", () => {
    /** Ids of the events whose push actions notify, and highlight */
    let notify: Set<string>;
    let highlight: Set<string>;
    let senders: Map<string, string>;
    let participated: Set<string>;
    let muted: Set<string>;
    let client: MatrixClient;
    let lookups: ActivityLookups;

    beforeEach(() => {
        notify = new Set();
        highlight = new Set();
        senders = new Map([["$mine", ME]]);
        participated = new Set();
        muted = new Set();
        client = {
            getSafeUserId: () => ME,
            getPushActionsForEvent: (ev: MatrixEvent) => ({
                notify: notify.has(ev.getId()!) || highlight.has(ev.getId()!),
                tweaks: { highlight: highlight.has(ev.getId()!) },
            }),
        } as unknown as MatrixClient;
        lookups = {
            getSender: (_roomId, eventId) => senders.get(eventId),
            hasParticipated: (_roomId, threadRootId) => participated.has(threadRootId),
            isMuted: (roomId) => muted.has(roomId),
            isDirect: (roomId) => roomId === DM,
        };
    });

    const message = (
        id: string,
        {
            room = ROOM,
            user = "@alice:server",
            threadRoot,
            replyTo,
            mentions,
        }: { room?: string; user?: string; threadRoot?: string; replyTo?: string; mentions?: string[] } = {},
    ): MatrixEvent => {
        const content: Record<string, unknown> = { msgtype: MsgType.Text, body: id };
        if (threadRoot) {
            content["m.relates_to"] = {
                "rel_type": THREAD_RELATION_TYPE.name,
                "event_id": threadRoot,
                // In a thread, the reply is a fallback to the previous message unless is_falling_back is false
                "is_falling_back": !replyTo,
                "m.in_reply_to": { event_id: replyTo ?? "$previous" },
            };
        } else if (replyTo) {
            content["m.relates_to"] = { "m.in_reply_to": { event_id: replyTo } };
        }
        if (mentions) content["m.mentions"] = { user_ids: mentions };
        return mkEvent({ event: true, id, type: EventType.RoomMessage, room, user, content });
    };

    const classify = (ev: MatrixEvent): string | undefined => classifyActivity(client, ev, lookups)?.kind;

    it("ignores the user's own events and ordinary group messages, even when they notify", () => {
        notify.add("$1");
        expect(classify(message("$1"))).toBeUndefined();
        highlight.add("$2");
        expect(classify(message("$2", { user: ME }))).toBeUndefined();
    });

    it("tells mentions from replies to the user, which mention them too", () => {
        highlight.add("$1");
        expect(classify(message("$1"))).toBe("mention");

        highlight.add("$2");
        senders.set("$parent", ME);
        expect(classify(message("$2", { replyTo: "$parent" }))).toBe("reply");
        // A reply to someone else which mentions the user is a mention
        highlight.add("$3");
        senders.set("$other", "@bob:server");
        expect(classify(message("$3", { replyTo: "$other" }))).toBe("mention");
        // The replied-to message isn't loaded: its author is in the intentional mentions
        expect(classify(message("$4", { replyTo: "$unknown", mentions: [ME] }))).toBe("reply");
    });

    it("lists the replies in threads the user participated in, even when they don't notify", () => {
        expect(classify(message("$1", { threadRoot: "$root" }))).toBeUndefined();
        participated.add("$root");
        expect(classify(message("$1", { threadRoot: "$root" }))).toBe("thread");
        // The thread fallback isn't a reply to the user, even if the previous message is theirs
        senders.set("$previous", ME);
        expect(classify(message("$2", { threadRoot: "$root" }))).toBe("thread");
        // ...but an explicit reply in the thread is
        expect(classify(message("$3", { threadRoot: "$root", replyTo: "$mine" }))).toBe("reply");
    });

    it("lists the messages of direct message rooms which notify", () => {
        notify.add("$1");
        expect(classify(message("$1", { room: DM }))).toBe("message");
        expect(classify(message("$2", { room: DM }))).toBeUndefined();
    });

    it("lists reactions to the user's messages, once the message reacted to is known", () => {
        const reaction = (id: string, target: string): MatrixEvent =>
            mkEvent({
                event: true,
                id,
                type: EventType.Reaction,
                room: ROOM,
                user: "@carol:server",
                content: { "m.relates_to": { rel_type: RelationType.Annotation, event_id: target, key: "👍" } },
            });
        expect(classifyActivity(client, reaction("$1", "$mine"), lookups)).toMatchObject({
            kind: "reaction",
            targetId: "$mine",
        });
        senders.set("$theirs", "@bob:server");
        expect(classify(reaction("$2", "$theirs"))).toBeUndefined();
        expect(classify(reaction("$3", "$unknown"))).toBeUndefined();
    });

    it("lists invites of the user and calls", () => {
        const invite = mkEvent({
            event: true,
            type: EventType.RoomMember,
            room: ROOM,
            user: "@alice:server",
            skey: ME,
            content: { membership: KnownMembership.Invite },
        });
        expect(classify(invite)).toBe("invite");
        const otherInvite = mkEvent({
            event: true,
            type: EventType.RoomMember,
            room: ROOM,
            user: "@alice:server",
            skey: "@bob:server",
            content: { membership: KnownMembership.Invite },
        });
        expect(classify(otherInvite)).toBeUndefined();

        for (const type of [EventType.CallInvite, EventType.RTCNotification]) {
            expect(classify(mkEvent({ event: true, type, room: DM, user: "@alice:server", content: {} }))).toBe("call");
        }
    });

    it("only lists the replies in the user's threads in muted rooms", () => {
        muted.add(ROOM);
        highlight.add("$1");
        expect(classify(message("$1"))).toBeUndefined();
        participated.add("$root");
        expect(classify(message("$2", { threadRoot: "$root" }))).toBe("thread");
        expect(
            classify(mkEvent({ event: true, type: EventType.CallInvite, room: ROOM, user: "@a:server", content: {} })),
        ).toBeUndefined();
    });

    it("waits for encrypted events to be decrypted, and ignores edits and redacted events", () => {
        highlight.add("$1");
        const encrypted = mkEvent({
            event: true,
            id: "$1",
            type: EventType.RoomMessageEncrypted,
            room: ROOM,
            user: "@alice:server",
            content: {},
        });
        expect(classify(encrypted)).toBeUndefined();

        highlight.add("$2");
        const edit = message("$2");
        edit.getContent()["m.relates_to"] = { rel_type: RelationType.Replace, event_id: "$x" };
        expect(classify(edit)).toBeUndefined();

        highlight.add("$3");
        const redacted = message("$3");
        redacted.setUnsigned({ redacted_because: { type: EventType.RoomRedaction } as IEvent });
        expect(classify(redacted)).toBeUndefined();
    });
});

describe("matchesFilter", () => {
    it("keeps what the other person wrote in direct messages, not their reactions, calls or invites", () => {
        const base = {
            event: {} as MatrixEvent,
            kind: "message" as const,
            isInvite: false,
            isCall: false,
            isReaction: false,
            isReply: false,
            isMention: false,
            isThread: false,
            isDirect: true,
        };
        expect(matchesFilter(base, "direct")).toBe(true);
        expect(matchesFilter({ ...base, isReaction: true }, "direct")).toBe(false);
        expect(matchesFilter({ ...base, isCall: true }, "direct")).toBe(false);
        expect(matchesFilter({ ...base, isCall: true }, "calls")).toBe(true);
        expect(matchesFilter(base, "mentions")).toBe(false);
        expect(matchesFilter(base)).toBe(true);
    });
});
