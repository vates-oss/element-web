/*
Copyright 2026 Vates

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import type { PlaneProject } from "./planeApiSchemas";
import { excerpt, type UrlPreview } from "./urlPreview";

/**
 * Build the preview of a project: its name, description and cover image.
 * Like every Plane preview, it asks to bundle only its URL in sent messages: each recipient builds their own.
 * @param link - the previewed URL.
 * @param instance - origin of the project's Plane instance, which uploaded covers are served from.
 * @param showTooltipOnLink - whether the platform lacks a tooltip on links (see `UrlPreview`).
 */
export function toProjectPreview(
    link: string,
    instance: string,
    project: PlaneProject,
    showTooltipOnLink: boolean,
): UrlPreview {
    const cover = coverUrl(project.cover_image_url, instance);
    return {
        link,
        showTooltipOnLink,
        title: project.name,
        siteName: `Plane · ${project.identifier}`,
        description: excerpt(project.description),
        image: cover ? { imageFull: cover, imageThumb: cover, playable: false } : undefined,
        bundleMode: "url-only",
    };
}

/**
 * The URL Element can load the cover from, as it is and without credentials.
 * - A cover from Plane's gallery is an absolute URL: only HTTPS ones are used.
 * - An uploaded cover is a path on the instance (`/api/assets/v2/static/{id}/`), which redirects to a signed URL
 *   of the file without asking for credentials: it is completed with the instance's origin, whatever its scheme.
 */
function coverUrl(cover: string | null | undefined, instance: string): string | undefined {
    if (!cover) return undefined;
    try {
        if (cover.startsWith("/") && !cover.startsWith("//")) {
            const url = new URL(cover, instance);
            return url.origin === instance ? url.href : undefined;
        }
        return new URL(cover).protocol === "https:" ? cover : undefined;
    } catch {
        return undefined;
    }
}
