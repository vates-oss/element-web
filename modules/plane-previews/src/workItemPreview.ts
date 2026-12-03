/*
Copyright 2026 Vates

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import type { PlaneMember, PlaneProject, PlaneWorkItem } from "./planeApiSchemas";
import { excerpt, type Translate, type UrlPreview } from "./urlPreview";

const PRIORITIES = ["urgent", "high", "medium", "low"];
const STATE_GROUPS = ["backlog", "unstarted", "started", "completed", "cancelled", "triage"];

/**
 * Build the preview of a work item.
 * The preview depends on what the viewer may see in Plane, so it asks to bundle only its URL in sent messages:
 * each recipient builds their own preview.
 * @param link - the previewed URL.
 * @param project - the work item's project, or undefined when Plane does not show it to the user.
 * @param showTooltipOnLink - whether the platform lacks a tooltip on links (see `UrlPreview`).
 * @param linkIdentifier - the work item's identifier from the link, e.g. `PROJ-123`, for the title when the project
 *   is missing.
 */
export function toWorkItemPreview(
    link: string,
    workItem: PlaneWorkItem,
    project: PlaneProject | undefined,
    translate: Translate,
    showTooltipOnLink: boolean,
    linkIdentifier?: string,
): UrlPreview {
    const identifier = project ? `${project.identifier}-${workItem.sequence_id}` : linkIdentifier;
    return {
        link,
        showTooltipOnLink,
        title: identifier ? `${identifier} · ${workItem.name}` : workItem.name,
        siteName: project ? `Plane · ${project.name}` : "Plane",
        description: summary(workItem, translate) || excerpt(workItem.description_stripped),
        bundleMode: "url-only",
    };
}

/** State, priority and assignees, e.g. "In review · High priority · Assigned to Alice, Bob". */
function summary(workItem: PlaneWorkItem, translate: Translate): string {
    const parts: string[] = [];

    // The state's own name when Plane expanded it, otherwise the name of its group.
    if (workItem.state && typeof workItem.state === "object") {
        parts.push(workItem.state.name);
    } else if (workItem.state_group && STATE_GROUPS.includes(workItem.state_group)) {
        parts.push(translate(`state_group_${workItem.state_group}`));
    }

    if (workItem.priority && PRIORITIES.includes(workItem.priority)) {
        parts.push(translate(`priority_${workItem.priority}`));
    }

    // Assignees are only names when Plane expanded them; plain member ids are left out.
    const names = (workItem.assignees ?? [])
        .map((assignee) => (typeof assignee === "object" ? memberName(assignee) : ""))
        .filter((name) => name.length > 0);
    if (names.length > 0) {
        parts.push(translate("assigned_to", { names: names.join(", ") }));
    }

    return parts.join(" · ");
}

function memberName(member: PlaneMember): string {
    return member.display_name || [member.first_name, member.last_name].filter(Boolean).join(" ");
}
