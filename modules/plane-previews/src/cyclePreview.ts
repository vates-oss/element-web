/*
Copyright 2026 Vates

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import type { PlaneCycle, PlaneProject } from "./planeApiSchemas";
import type { Translate, UrlPreview } from "./urlPreview";

/** Where a cycle stands, as Plane works it out from its dates. */
type CycleStatus = "draft" | "upcoming" | "current" | "completed";

/**
 * Build the preview of a cycle: its name, then its dates, status and progress, e.g.
 * "Oct 10 – 24, 2025 · In progress · 8/12 work items done".
 * Like every Plane preview, it asks to bundle only its URL in sent messages: each recipient builds their own.
 * @param link - the previewed URL.
 * @param project - the cycle's project, for its name and the time zone of its dates; undefined when Plane does not
 *   show it to the user.
 * @param language - the user's language, for the dates.
 * @param showTooltipOnLink - whether the platform lacks a tooltip on links (see `UrlPreview`).
 * @param now - the current time, which the status depends on.
 */
export function toCyclePreview(
    link: string,
    cycle: PlaneCycle,
    project: PlaneProject | undefined,
    translate: Translate,
    language: string,
    showTooltipOnLink: boolean,
    now: Date = new Date(),
): UrlPreview {
    const start = parseDate(cycle.start_date);
    const end = parseDate(cycle.end_date);
    const parts: string[] = [];

    if (start && end) parts.push(dateRange(start, end, language, project?.timezone));
    parts.push(translate(`cycle_status_${cycleStatus(cycle, now)}`));

    if (cycle.total_issues) {
        parts.push(translate("cycle_progress", { completed: cycle.completed_issues ?? 0, total: cycle.total_issues }));
    }

    return {
        link,
        showTooltipOnLink,
        title: cycle.name,
        siteName: project ? `Plane · ${project.name}` : "Plane",
        description: parts.join(" · "),
        bundleMode: "url-only",
    };
}

/** Where a cycle stands at a given time, from its dates. */
export function cycleStatus(cycle: PlaneCycle, now: Date = new Date()): CycleStatus {
    const start = parseDate(cycle.start_date);
    const end = parseDate(cycle.end_date);
    if (!start || !end) return "draft";
    if (now < start) return "upcoming";
    if (now > end) return "completed";
    return "current";
}

function parseDate(value: string | null | undefined): Date | undefined {
    if (!value) return undefined;
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? undefined : date;
}

/**
 * The dates of a cycle, as days in the project's time zone (Plane stores them as date-times in UTC). Falls back to
 * the browser's language and UTC if the language or the time zone is not one the browser knows.
 */
function dateRange(start: Date, end: Date, language: string, timeZone: string | null | undefined): string {
    let format: Intl.DateTimeFormat;
    try {
        format = new Intl.DateTimeFormat(language, { dateStyle: "medium", timeZone: timeZone || "UTC" });
    } catch {
        format = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeZone: "UTC" });
    }
    return format.formatRange(start, end);
}
