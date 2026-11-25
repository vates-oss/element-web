/*
 * Copyright 2026 Element Creations Ltd.
 *
 * SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
 * Please see LICENSE files in the repository root for full details.
 */

import React, { useCallback, type JSX, type ReactNode } from "react";
import {
    type NotificationListItem,
    NotificationListView as SharedNotificationListView,
    useCreateAutoDisposedViewModel,
} from "@element-hq/web-shared-components";

import { useMatrixClientContext } from "../../../../contexts/MatrixClientContext";
import MemberAvatar from "../../avatars/MemberAvatar";
import { NotificationListViewModel } from "../../../../viewmodels/notifications/NotificationListViewModel";

/**
 * The notification list, displayed in the left panel instead of the room list.
 */
export function NotificationListView(): JSX.Element {
    const client = useMatrixClientContext();
    const vm = useCreateAutoDisposedViewModel(() => new NotificationListViewModel({ client }));

    // The sender, as in an activity inbox; the room is named in the title of the notification
    const renderAvatar = useCallback(
        (item: NotificationListItem): ReactNode => (
            <MemberAvatar
                member={client.getRoom(item.roomId)?.getMember(item.senderId) ?? null}
                fallbackUserId={item.senderId}
                size="32px"
            />
        ),
        [client],
    );

    return <SharedNotificationListView vm={vm} renderAvatar={renderAvatar} />;
}
