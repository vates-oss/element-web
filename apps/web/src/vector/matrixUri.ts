/*
Copyright 2026 Vates

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { logger } from "matrix-js-sdk/src/logger";

import MatrixSchemePermalinkConstructor from "../utils/permalinks/MatrixSchemePermalinkConstructor";
import { parseQsFromFragment } from "./url_utils";

/** The screen the browser opens for a `matrix:` link, with the link in its `uri` parameter. */
const MATRIX_URI_SCREEN = "/matrix-uri";

/**
 * Get the URL to register with the browser as the handler for `matrix:` links.
 * The browser replaces `%s` with the encoded link.
 * @param location - the location of the app
 */
export function getMatrixUriHandlerUrl(location: Location | URL): string {
    return `${location.origin}${location.pathname}#${MATRIX_URI_SCREEN}?uri=%s`;
}

/**
 * Get the `matrix:` link which the browser asked us to open.
 * @param location - the location to read the link from
 * @returns the link, which may be malformed, or undefined if the location is not for a `matrix:` link
 */
export function getMatrixUriFromLocation(location: Location | URL): string | undefined {
    const { location: screen, params } = parseQsFromFragment(location);
    if (screen !== MATRIX_URI_SCREEN) return undefined;
    return params?.get("uri") ?? "";
}

/**
 * Convert a `matrix:` link to the hash of the screen showing its room, event or user.
 * @param uri - the link to convert
 * @returns the hash, or undefined if the link is not a valid `matrix:` link
 */
export function matrixUriToHash(uri: string): string | undefined {
    // The parser does not check that there is an identifier
    if (!/^matrix:(u|r|roomid)\/[^/?#]/.test(uri)) return undefined;

    try {
        // Use the parser directly rather than the helpers in Permalinks, as they need the config, which is not loaded
        // yet when the app starts.
        const constructor = new MatrixSchemePermalinkConstructor();
        const { userId, roomIdOrAlias, eventId, viaServers } = constructor.parsePermalink(uri);
        if (userId) return `#/user/${userId}`;
        const eventIdPart = eventId ? `/${eventId}` : "";
        return `#/room/${roomIdOrAlias}${eventIdPart}${constructor.encodeServerCandidates(viaServers ?? [])}`;
    } catch (e) {
        logger.warn("Failed to parse matrix: link", e);
        return undefined;
    }
}
