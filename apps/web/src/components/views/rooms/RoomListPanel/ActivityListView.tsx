/*
 * Copyright 2026 Element Creations Ltd.
 *
 * SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
 * Please see LICENSE files in the repository root for full details.
 */

import React, { useCallback, useContext, type JSX, type ReactNode } from "react";
import {
    type ActivityListItem,
    ActivityListView as SharedActivityListView,
    useCreateAutoDisposedViewModel,
} from "@element-hq/web-shared-components";

import { useMatrixClientContext } from "../../../../contexts/MatrixClientContext";
import { SDKContext } from "../../../../contexts/SDKContext";
import MemberAvatar from "../../avatars/MemberAvatar";
import { ActivityListViewModel } from "../../../../viewmodels/activity/ActivityListViewModel";

/**
 * The activity list, displayed in the left panel instead of the room list.
 */
export function ActivityListView(): JSX.Element {
    const client = useMatrixClientContext();
    const sdkContext = useContext(SDKContext);
    // The index outlives the list, so that showing the list again doesn't fetch the rooms' history again
    const vm = useCreateAutoDisposedViewModel(
        () => new ActivityListViewModel({ client, index: sdkContext.activityIndex }),
    );

    // The sender, as in an activity inbox; the room is named in the title of the notification
    const renderAvatar = useCallback(
        (item: ActivityListItem): ReactNode => (
            <MemberAvatar
                member={client.getRoom(item.roomId)?.getMember(item.senderId) ?? null}
                fallbackUserId={item.senderId}
                size="32px"
            />
        ),
        [client],
    );

    return <SharedActivityListView vm={vm} renderAvatar={renderAvatar} />;
}
