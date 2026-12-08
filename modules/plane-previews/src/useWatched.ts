/*
Copyright 2026 Vates

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { useCallback, useSyncExternalStore } from "react";
import type { Watchable } from "@element-hq/element-web-module-api";

/**
 * Re-render when a watchable changes. The module API has `useWatchable`, but its build takes React from the
 * host page (`window.React`), which tests do not have.
 */
export function useWatched<T>(watchable: Watchable<T>): T {
    const subscribe = useCallback(
        (onChange: () => void) => {
            watchable.watch(onChange);
            return () => watchable.unwatch(onChange);
        },
        [watchable],
    );
    return useSyncExternalStore(subscribe, () => watchable.value);
}
