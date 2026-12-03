/*
Copyright 2026 Vates

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

/** A Plane API request that got an HTTP error status. */
export class PlaneApiError extends Error {
    public constructor(
        public readonly status: number,
        url: string,
    ) {
        super(`Plane answered ${status} for ${url}`);
        this.name = "PlaneApiError";
    }

    /**
     * Whether Plane refused the user: a missing or invalid credential (Plane answers 403 to an invalid API
     * token), or a work item the user cannot see.
     */
    public get isAccessDenied(): boolean {
        return this.status === 401 || this.status === 403 || this.status === 404;
    }

    /** Whether the user sent too many requests to the instance and must wait. */
    public get isRateLimited(): boolean {
        return this.status === 429;
    }
}
