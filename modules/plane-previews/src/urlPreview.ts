/*
Copyright 2026 Vates

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import type { StringVariables, UrlPreviewHandler } from "@element-hq/element-web-module-api";

/** A URL preview, as returned by a preview handler. The module API does not export the type itself. */
export type UrlPreview = NonNullable<Awaited<ReturnType<UrlPreviewHandler>>>;

/** Translates one of the module's keys. */
export type Translate = (key: string, variables?: StringVariables) => string;

/** Longest description excerpt shown in a preview. */
const DESCRIPTION_MAX_LENGTH = 200;

/**
 * Shorten a description for a preview: whitespace collapsed, cut with an ellipsis when too long.
 * @returns the excerpt, or undefined when there is no text.
 */
export function excerpt(text: string | null | undefined): string | undefined {
    const flat = text?.replace(/\s+/g, " ").trim();
    if (!flat) return undefined;
    return flat.length > DESCRIPTION_MAX_LENGTH ? `${flat.slice(0, DESCRIPTION_MAX_LENGTH - 1).trimEnd()}…` : flat;
}
