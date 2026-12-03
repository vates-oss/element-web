/*
Copyright 2026 Vates

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

/**
 * Gives the headers that authenticate the current user against a Plane instance, so the API client does not
 * depend on how the user connected (personal API token or OAuth).
 */
export interface PlaneCredentialProvider {
    /**
     * @param instance - origin of the Plane instance the request goes to.
     * @returns the headers to add to the request, or null if the user has no credential for that instance.
     */
    getAuthHeaders(instance: string): Promise<Record<string, string> | null>;
}
