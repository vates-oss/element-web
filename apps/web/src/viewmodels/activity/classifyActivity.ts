/*
 * Copyright 2026 Element Creations Ltd.
 *
 * SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
 * Please see LICENSE files in the repository root for full details.
 */

import {
    EventType,
    KnownMembership,
    M_POLL_START,
    type MatrixClient,
    type MatrixEvent,
    RelationType,
} from "matrix-js-sdk/src/matrix";
import { type ActivityFilterId, type ActivityKind } from "@element-hq/web-shared-components";

import { shouldDisplayReply } from "../../utils/Reply";

/**
 * What classifying an event needs to know beyond the event itself.
 */
export interface ActivityLookups {
    /** The sender of an event of the room, or undefined if it isn't known */
    getSender(roomId: string, eventId: string): string | undefined;
    /** Whether the user sent the root of the thread or replied in it */
    hasParticipated(roomId: string, threadRootId: string): boolean;
    /** Whether the room is muted: only replies in the user's threads are shown then */
    isMuted(roomId: string): boolean;
    /** Whether the room is a direct message */
    isDirect(roomId: string): boolean;
}

/**
 * An event about the user, and what it is about.
 */
export interface ClassifiedActivity {
    event: MatrixEvent;
    /** The kind shown in the list: the most specific of the flags below */
    kind: ActivityKind;
    /** The user is invited to the room */
    isInvite: boolean;
    /** A call started, or a call to the user */
    isCall: boolean;
    /** A reaction to one of the user's messages */
    isReaction: boolean;
    /** A reply to one of the user's messages */
    isReply: boolean;
    /** A highlight other than a reply to the user: the user, @room or one of their keywords is mentioned */
    isMention: boolean;
    /** A reply in a thread the user participated in */
    isThread: boolean;
    /** In a direct message room */
    isDirect: boolean;
    /** For reactions, the id of the message reacted to */
    targetId?: string;
}

const CALL_TYPES: string[] = [EventType.CallInvite, EventType.RTCNotification, EventType.CallNotify];

/** Messages, stickers and polls: what can mention or reply to the user */
function isMessageLike(event: MatrixEvent): boolean {
    const type = event.getType();
    return type === EventType.RoomMessage || type === EventType.Sticker || M_POLL_START.matches(type);
}

/**
 * The thread an event replies in, if any: not the root of the thread.
 */
export function getThreadId(event: MatrixEvent): string | undefined {
    return event.threadRootId !== event.getId() ? event.threadRootId : undefined;
}

/**
 * The message a reaction annotates.
 * @returns undefined if the event isn't a reaction
 */
export function getReactionTargetId(event: MatrixEvent): string | undefined {
    if (event.getType() !== EventType.Reaction) return undefined;
    const relation = event.getRelation();
    return relation?.rel_type === RelationType.Annotation ? relation.event_id : undefined;
}

/**
 * Work out whether an event is about the user, and what it is about.
 * @returns null if the event isn't about the user, or can't be told yet: still encrypted, or its sender lookups are
 * missing (e.g. the message reacted to isn't loaded)
 */
export function classifyActivity(
    client: MatrixClient,
    event: MatrixEvent,
    lookups: ActivityLookups,
): ClassifiedActivity | null {
    const userId = client.getSafeUserId();
    const roomId = event.getRoomId();
    if (!roomId || !event.getId() || event.getSender() === userId || event.isRedacted()) return null;
    // Not decrypted yet, or failed to: classified again once decrypted
    if (event.getType() === EventType.RoomMessageEncrypted || event.isDecryptionFailure()) return null;
    // An edit is shown through the message it edits
    if (event.isRelation(RelationType.Replace)) return null;

    const isInvite =
        event.getType() === EventType.RoomMember &&
        event.getStateKey() === userId &&
        event.getContent().membership === KnownMembership.Invite;
    const isCall = CALL_TYPES.includes(event.getType());
    const targetId = getReactionTargetId(event);
    const isReaction = Boolean(targetId && lookups.getSender(roomId, targetId) === userId);

    let isReply = false;
    let isMention = false;
    let isThread = false;
    let notifies = false;
    if (isMessageLike(event)) {
        // shouldDisplayReply skips the fallback of a thread message, which points to the previous message of the thread
        if (shouldDisplayReply(event)) {
            // When the replied-to message isn't known, rely on the intentional mentions of the reply, which include
            // the author of the replied-to message
            const parentSender = lookups.getSender(roomId, event.replyEventId!);
            isReply = parentSender
                ? parentSender === userId
                : Boolean(event.getContent()["m.mentions"]?.user_ids?.includes(userId));
        }
        const actions = client.getPushActionsForEvent(event);
        notifies = Boolean(actions?.notify);
        // A reply mentions the author of the replied-to message, so a reply to the user is highlighted: not a mention
        isMention = !isReply && Boolean(actions?.tweaks.highlight);
        const threadId = getThreadId(event);
        isThread = Boolean(threadId && lookups.hasParticipated(roomId, threadId));
    }
    const isDirect = lookups.isDirect(roomId);

    if (lookups.isMuted(roomId)) {
        if (!isThread) return null;
    } else if (!isInvite && !isCall && !isReaction && !isReply && !isMention && !isThread && !(isDirect && notifies)) {
        // Ordinary messages of group rooms aren't activity, even when they notify
        return null;
    }

    let kind: ActivityKind = "message";
    if (isInvite) kind = "invite";
    else if (isCall) kind = "call";
    else if (isReaction) kind = "reaction";
    else if (isReply) kind = "reply";
    else if (isMention) kind = "mention";
    else if (isThread) kind = "thread";

    return {
        event,
        kind,
        isInvite,
        isCall,
        isReaction,
        isReply,
        isMention,
        isThread,
        isDirect,
        targetId: isReaction ? targetId : undefined,
    };
}

/**
 * Whether an activity is shown when the given filter is active.
 */
export function matchesFilter(activity: ClassifiedActivity, filterId?: ActivityFilterId): boolean {
    switch (filterId) {
        case undefined:
            return true;
        case "mentions":
            return activity.isMention;
        case "direct":
            // What the other person wrote, not their reactions, calls or invites
            return activity.isDirect && !activity.isReaction && !activity.isCall && !activity.isInvite;
        case "threads":
            return activity.isThread;
        case "replies":
            return activity.isReply;
        case "reactions":
            return activity.isReaction;
        case "invites":
            return activity.isInvite;
        case "calls":
            return activity.isCall;
    }
}
