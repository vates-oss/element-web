/*
 * Copyright 2026 Element Creations Ltd.
 *
 * SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
 * Please see LICENSE files in the repository root for full details.
 */

import {
    EventType,
    type MatrixClient,
    type MatrixEvent,
    ReceiptType,
    RelationType,
    type Room,
} from "matrix-js-sdk/src/matrix";
import { type ActivityFilterId, type ActivityKind, type ActivityTabId } from "@element-hq/web-shared-components";

import DMRoomMap from "../../utils/DMRoomMap";
import { shouldDisplayReply } from "../../utils/Reply";

/**
 * An activity, a notification or a reaction to one of the user's messages, and what it is about.
 */
export interface ClassifiedActivity {
    /** The notifying event, or the reaction */
    event: MatrixEvent;
    /** The kind shown in the list: the most specific of the flags below */
    kind: ActivityKind;
    /** A reaction to one of the user's messages */
    isReaction: boolean;
    /** A reply to one of the user's messages */
    isReply: boolean;
    /** A highlight other than a reply to the user: the user, @room or one of their keywords is mentioned */
    isMention: boolean;
    /** A message in a thread, other than its root, and not a reaction */
    isThread: boolean;
    /** In a direct message room */
    isDirect: boolean;
    /** After the user's read receipt */
    isUnread: boolean;
    /** For reactions, the message reacted to */
    target?: MatrixEvent;
}

/**
 * The message of the user that a reaction from someone else is about.
 * @returns null if the event isn't such a reaction, or the message isn't loaded
 */
export function getReactionTarget(client: MatrixClient, event: MatrixEvent): MatrixEvent | null {
    if (event.getType() !== EventType.Reaction || event.getSender() === client.getUserId()) return null;
    const relation = event.getRelation();
    if (relation?.rel_type !== RelationType.Annotation || !relation.event_id) return null;
    const target = client.getRoom(event.getRoomId())?.findEventById(relation.event_id);
    return target?.getSender() === client.getUserId() ? target : null;
}

/**
 * Whether the event replies to one of the user's messages. When the replied-to message isn't loaded, rely on the
 * intentional mentions of the reply, which include the author of the replied-to message.
 */
function isReplyToUser(client: MatrixClient, event: MatrixEvent): boolean {
    // Not the fallback of a thread message, which points to the previous message of the thread
    if (!shouldDisplayReply(event)) return false;
    const replyEventId = event.replyEventId!;
    const userId = client.getUserId();
    const parent = client.getRoom(event.getRoomId())?.findEventById(replyEventId);
    if (parent) return parent.getSender() === userId;
    return Boolean(userId && event.getContent()["m.mentions"]?.user_ids?.includes(userId));
}

/**
 * Whether the user has read the event.
 * ponytail: an event which isn't loaded in its room, like an older notification, can't be placed relative to the read
 * receipt, so it counts as read when it is older than the receipt; it is wrong for an event sent between the event
 * the receipt points to and the receipt itself
 */
function hasUserRead(client: MatrixClient, room: Room, event: MatrixEvent): boolean {
    const userId = client.getSafeUserId();
    if (room.findEventById(event.getId()!)) return room.hasUserReadEvent(userId, event.getId()!);
    return [ReceiptType.Read, ReceiptType.ReadPrivate].some(
        (type) => (room.getReadReceiptForUserId(userId, false, type)?.data.ts ?? 0) >= event.getTs(),
    );
}

/**
 * Work out what an activity is about.
 * @param event - a notifying event, or a reaction to one of the user's messages
 */
export function classifyActivity(client: MatrixClient, event: MatrixEvent): ClassifiedActivity {
    const target = getReactionTarget(client, event) ?? undefined;
    const isReaction = Boolean(target);
    const isReply = !isReaction && isReplyToUser(client, event);
    // A reply mentions the author of the replied-to message, so a reply to the user is highlighted: not a mention
    const isMention = !isReaction && !isReply && Boolean(client.getPushActionsForEvent(event)?.tweaks.highlight);
    const isThread = !isReaction && Boolean(event.threadRootId && event.threadRootId !== event.getId());
    const isDirect = Boolean(DMRoomMap.shared().getUserIdForRoomId(event.getRoomId()!));
    const room = client.getRoom(event.getRoomId());
    const isUnread = Boolean(room && !hasUserRead(client, room, event));

    let kind: ActivityKind = "message";
    if (isReaction) kind = "reaction";
    else if (isReply) kind = "reply";
    else if (isMention) kind = "mention";
    else if (isThread) kind = "thread";

    return { event, kind, isReaction, isReply, isMention, isThread, isDirect, isUnread, target };
}

/**
 * Whether an activity is shown in the given tab when the given filter is active.
 */
export function matchesFilter(
    notification: ClassifiedActivity,
    tabId: ActivityTabId,
    filterId?: ActivityFilterId,
): boolean {
    if (tabId === "unread" && !notification.isUnread) return false;
    switch (filterId) {
        case undefined:
            return true;
        case "mentions":
            return notification.isMention;
        case "direct":
            // Messages from the other person, not their reactions to the user's messages
            return notification.isDirect && !notification.isReaction;
        case "threads":
            return notification.isThread;
        case "replies":
            return notification.isReply;
        case "reactions":
            return notification.isReaction;
    }
}
