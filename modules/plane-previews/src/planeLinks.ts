/*
Copyright 2026 Vates

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

/**
 * A work item referenced by its readable identifier, from a `/{workspace}/browse/{PROJ-123}/` link, or from a page
 * showing the work item in its side view (`?workItem=PROJ-123`).
 */
export interface WorkItemByIdentifier {
    kind: "workItem";
    /** Origin of the Plane instance. */
    instance: string;
    /** Workspace slug. */
    workspace: string;
    /** Project identifier and sequence number, e.g. `PROJ-123`, upper-cased. */
    identifier: string;
}

/** A work item referenced by ids, from an older `/{workspace}/projects/{projectId}/issues/{workItemId}` link. */
export interface WorkItemByIds {
    kind: "workItemIds";
    /** Origin of the Plane instance. */
    instance: string;
    /** Workspace slug. */
    workspace: string;
    /** Project UUID. */
    projectId: string;
    /** Work item UUID. */
    workItemId: string;
}

/** A Plane work item found in a link. */
export type WorkItemRef = WorkItemByIdentifier | WorkItemByIds;

/** A project, from a link to its page or to one of its tabs, e.g. `/{workspace}/projects/{projectId}/issues/`. */
export interface ProjectRef {
    kind: "project";
    /** Origin of the Plane instance. */
    instance: string;
    /** Workspace slug. */
    workspace: string;
    /** Project UUID. */
    projectId: string;
}

/** A cycle, from a `/{workspace}/projects/{projectId}/cycles/{cycleId}/` link. */
export interface CycleRef {
    kind: "cycle";
    /** Origin of the Plane instance. */
    instance: string;
    /** Workspace slug. */
    workspace: string;
    /** Project UUID. */
    projectId: string;
    /** Cycle UUID. */
    cycleId: string;
}

/** The cycle in progress in a project, from a `/{workspace}/projects/{projectId}/cycles/active/` link. */
export interface ActiveCycleRef {
    kind: "activeCycle";
    /** Origin of the Plane instance. */
    instance: string;
    /** Workspace slug. */
    workspace: string;
    /** Project UUID. */
    projectId: string;
}

/** A Plane object found in a link, which the module can preview. */
export type PlaneLink = WorkItemRef | ProjectRef | CycleRef | ActiveCycleRef;

const WORKSPACE = "[A-Za-z0-9_-]+";
const IDENTIFIER = "[A-Za-z0-9]+-[0-9]+";
const UUID = "[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}";

const WORKSPACE_RE = new RegExp(`^${WORKSPACE}$`);
const IDENTIFIER_RE = new RegExp(`^${IDENTIFIER}$`);
const UUID_RE = new RegExp(`^${UUID}$`);

/** Tabs of a project page. A link to one of them previews the project. */
const PROJECT_TABS = ["issues", "cycles", "modules", "views", "pages", "intake", "overview"];

/**
 * Paths, after the workspace, of the pages the module previews. A link to one of them may end with a slash, a
 * query or a hash; a longer path is another page.
 */
const PAGE_PATHS = [
    `browse/${IDENTIFIER}`,
    `projects/${UUID}/issues/${UUID}`,
    `projects/${UUID}/cycles/(?:${UUID}|active)`,
    `projects/${UUID}(?:/(?:${PROJECT_TABS.join("|")}))?`,
];

/** Where text may follow a link: a space, a quote, a bracket or a punctuation mark. */
const AFTER_LINK = `[\\s"'<>()[\\].,;:!]`;

function escapeRegExp(value: string): string {
    return value.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
}

/**
 * Build the regex given to the URL preview API. It only matches the links the module previews, on the
 * configured instances, so links to anything else (other Plane pages, other sites) keep their usual preview.
 * @param instances - origins from the module configuration.
 */
export function buildPlaneLinkRegex(instances: string[]): RegExp {
    const origins = instances.map(escapeRegExp).join("|");
    const page = `(?:${PAGE_PATHS.join("|")})/?(?:[?#].*)?`;
    const sideView = `[^?#]+\\?(?:[^#]*&)?workItem=${IDENTIFIER}(?:[&#].*)?`;
    return new RegExp(`^(?:${origins})/${WORKSPACE}/(?:${page}|${sideView})$`, "i");
}

/**
 * Build a function that finds the instances a text links to, e.g. a message body, counting only the links the
 * module previews. Each link found is checked with {@link parsePlaneLink}, so it agrees with the preview handler.
 * @param instances - origins from the module configuration.
 * @returns a function giving the origins of the linked instances, without duplicates.
 */
export function buildPlaneInstanceFinder(instances: string[]): (text: string) => string[] {
    const origins = instances.map(escapeRegExp).join("|");
    // A link starts after a space, quote or bracket (not inside another URL). A page link ends after its path,
    // maybe followed by a slash, a query or a hash. A side view link ends after the `workItem` parameter, maybe
    // followed by more parameters or a hash.
    const start = `(?<![\\w/.:@%+-])`;
    const page = `(?:${PAGE_PATHS.join("|")})(?=/?(?:[?#]|${AFTER_LINK}|$))`;
    const sideView = `[^\\s?#"'<>]+\\?(?:[^\\s#"'<>]*&)?workItem=${IDENTIFIER}(?=[&#]|${AFTER_LINK}|$)`;
    const pattern = `${start}(?:${origins})/${WORKSPACE}/(?:${page}|${sideView})`;
    return (text) => {
        const found = new Set<string>();
        for (const [link] of text.matchAll(new RegExp(pattern, "gi"))) {
            const planeLink = parsePlaneLink(link, instances);
            if (planeLink) found.add(planeLink.instance);
        }
        return [...found];
    };
}

/**
 * Find the Plane object a link points to.
 * @param link - the URL found in a message.
 * @param instances - origins from the module configuration. Links to any other origin are ignored, so
 *   credentials are only ever used against a configured instance.
 * @returns the object, or null if the link is not one the module previews on a configured instance.
 */
export function parsePlaneLink(link: string, instances: string[]): PlaneLink | null {
    let url: URL;
    try {
        url = new URL(link);
    } catch {
        return null;
    }
    if (!instances.includes(url.origin)) return null;

    const segments = url.pathname.split("/").filter((segment) => segment.length > 0);
    const [workspace] = segments;
    if (!workspace || !WORKSPACE_RE.test(workspace)) return null;

    if (segments.length === 3 && segments[1] === "browse" && IDENTIFIER_RE.test(segments[2])) {
        return { kind: "workItem", instance: url.origin, workspace, identifier: segments[2].toUpperCase() };
    }

    if (
        segments.length === 5 &&
        segments[1] === "projects" &&
        UUID_RE.test(segments[2]) &&
        segments[3] === "issues" &&
        UUID_RE.test(segments[4])
    ) {
        return {
            kind: "workItemIds",
            instance: url.origin,
            workspace,
            projectId: segments[2].toLowerCase(),
            workItemId: segments[4].toLowerCase(),
        };
    }

    // Any page of the workspace can show a work item in its side view, which is what the link shares.
    const sideViewItem = url.searchParams.get("workItem");
    if (segments.length >= 2 && sideViewItem && IDENTIFIER_RE.test(sideViewItem)) {
        return { kind: "workItem", instance: url.origin, workspace, identifier: sideViewItem.toUpperCase() };
    }

    if (
        segments.length === 5 &&
        segments[1] === "projects" &&
        UUID_RE.test(segments[2]) &&
        segments[3] === "cycles" &&
        UUID_RE.test(segments[4])
    ) {
        return {
            kind: "cycle",
            instance: url.origin,
            workspace,
            projectId: segments[2].toLowerCase(),
            cycleId: segments[4].toLowerCase(),
        };
    }

    if (
        segments.length === 5 &&
        segments[1] === "projects" &&
        UUID_RE.test(segments[2]) &&
        segments[3] === "cycles" &&
        segments[4] === "active"
    ) {
        return { kind: "activeCycle", instance: url.origin, workspace, projectId: segments[2].toLowerCase() };
    }

    if (
        (segments.length === 3 || (segments.length === 4 && PROJECT_TABS.includes(segments[3]))) &&
        segments[1] === "projects" &&
        UUID_RE.test(segments[2])
    ) {
        return { kind: "project", instance: url.origin, workspace, projectId: segments[2].toLowerCase() };
    }

    return null;
}
