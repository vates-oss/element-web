/*
Copyright 2026 Vates

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { PlaneApiError } from "./PlaneApiError";
import type { PlaneApiClient } from "./PlaneApiClient";
import type { PlaneProject } from "./planeApiSchemas";
import { cycleStatus, toCyclePreview } from "./cyclePreview";
import type { ActiveCycleRef, CycleRef, PlaneLink, ProjectRef, WorkItemRef } from "./planeLinks";
import { toProjectPreview } from "./projectPreview";
import { TtlCache } from "./TtlCache";
import type { Translate, UrlPreview } from "./urlPreview";
import { toWorkItemPreview } from "./workItemPreview";

/** What came of loading a preview: it decides how long the result is kept. */
type Outcome = "found" | "denied" | "unavailable";

/**
 * A project; null when the user has no credential; the error when Plane hides the project from the user. Plane may
 * hide a project while showing its work items and cycles, which are then previewed without it.
 */
type LoadedProject = PlaneProject | null | PlaneApiError;

interface LoadedPreview {
    preview: UrlPreview | null;
    outcome: Outcome;
}

/**
 * How long each outcome is kept. Element only asks again for a preview when it renders the event again (e.g.
 * when the user comes back to the room), so a longer time costs little freshness and saves requests to Plane.
 * - found: the preview.
 * - denied: Plane refused the user; access rarely changes.
 * - unavailable: no credential, Plane unreachable or rate limited; worth trying again soon.
 */
const PREVIEW_TTL_MS: Record<Outcome, number> = {
    found: 5 * 60_000,
    denied: 15 * 60_000,
    unavailable: 60_000,
};
/** How long a project is kept. Projects are rarely renamed. */
const PROJECT_TTL_MS = 10 * 60_000;
const MAX_CACHED = 500;

/**
 * Builds previews of Plane links, with a cache.
 * The cache is needed: Element does not cache module previews, and asks for them again each time an event
 * showing the link is rendered.
 */
export class PlanePreviews {
    private readonly previews = new TtlCache<LoadedPreview>(({ outcome }) => PREVIEW_TTL_MS[outcome], MAX_CACHED);
    private readonly projects = new TtlCache<LoadedProject>(PROJECT_TTL_MS, MAX_CACHED);

    /**
     * @param language - gives the user's current language, for dates.
     * @param showTooltipOnLink - whether the platform lacks a tooltip on links (see `UrlPreview`).
     * @param onCredentialRefused - called with the instance when Plane answers 401 or 403, which may mean that
     *   the user's credential is no longer valid, or only that the user cannot see the object.
     */
    public constructor(
        private readonly client: PlaneApiClient,
        private readonly translate: Translate,
        private readonly language: () => string,
        private readonly showTooltipOnLink: boolean,
        private readonly onCredentialRefused: (instance: string) => void = () => {},
    ) {}

    /**
     * Get the preview of a Plane link.
     * @param link - the previewed URL; links to the same object share one cached preview.
     * @returns the preview, or null when the user cannot see the object or Plane cannot be reached, so that
     *   Element falls back to its usual preview.
     */
    public async getPreview(link: string, ref: PlaneLink): Promise<UrlPreview | null> {
        const { preview } = await this.previews.get(linkKey(ref), () => this.loadPreview(link, ref));
        return preview && { ...preview, link };
    }

    /** Forget every cached preview and project, e.g. when the user's credentials change. */
    public clear(): void {
        this.previews.clear();
        this.projects.clear();
    }

    /** Load a preview and sort out what came of it. Building the preview returns null without a credential. */
    private async loadPreview(link: string, ref: PlaneLink): Promise<LoadedPreview> {
        try {
            const preview = await this.buildPreview(link, ref);
            if (!preview) {
                console.debug(`[PlanePreviews] No Plane credential for ${ref.instance}`);
                return { preview: null, outcome: "unavailable" };
            }
            return { preview, outcome: "found" };
        } catch (error) {
            if (error instanceof PlaneApiError && error.isAccessDenied) {
                console.debug("[PlanePreviews] Plane refused access", error);
                if (error.status !== 404) this.onCredentialRefused(ref.instance);
                return { preview: null, outcome: "denied" };
            }
            if (error instanceof PlaneApiError && error.isRateLimited) {
                console.debug("[PlanePreviews] Plane rate limit reached, waiting", error);
            } else {
                console.warn("[PlanePreviews] Could not load the Plane preview", error);
            }
            return { preview: null, outcome: "unavailable" };
        }
    }

    private async buildPreview(link: string, ref: PlaneLink): Promise<UrlPreview | null> {
        switch (ref.kind) {
            case "workItem":
            case "workItemIds":
                return await this.buildWorkItemPreview(link, ref);
            case "project":
                return await this.buildProjectPreview(link, ref);
            case "cycle":
                return await this.buildCyclePreview(link, ref);
            case "activeCycle":
                return await this.buildActiveCyclePreview(link, ref);
        }
    }

    private async buildWorkItemPreview(link: string, ref: WorkItemRef): Promise<UrlPreview | null> {
        const workItem = await this.client.getWorkItem(ref);
        if (!workItem) return null;
        const project = await this.getProject(ref.instance, ref.workspace, workItem.project);
        if (!project) return null;
        return toWorkItemPreview(
            link,
            workItem,
            visible(project),
            this.translate,
            this.showTooltipOnLink,
            ref.kind === "workItem" ? ref.identifier : undefined,
        );
    }

    private async buildProjectPreview(link: string, ref: ProjectRef): Promise<UrlPreview | null> {
        const project = await this.getProject(ref.instance, ref.workspace, ref.projectId);
        if (project instanceof PlaneApiError) throw project;
        return project && toProjectPreview(link, ref.instance, project, this.showTooltipOnLink);
    }

    private async buildCyclePreview(link: string, ref: CycleRef): Promise<UrlPreview | null> {
        const cycle = await this.client.getCycle(ref.instance, ref.workspace, ref.projectId, ref.cycleId);
        if (!cycle) return null;
        const project = await this.getProject(ref.instance, ref.workspace, ref.projectId);
        if (!project) return null;
        return toCyclePreview(link, cycle, visible(project), this.translate, this.language(), this.showTooltipOnLink);
    }

    /**
     * Preview the cycle in progress, named as the active cycle since the link follows whichever cycle is in
     * progress. Without one, preview the project instead.
     */
    private async buildActiveCyclePreview(link: string, ref: ActiveCycleRef): Promise<UrlPreview | null> {
        const cycles = await this.client.getCurrentCycles(ref.instance, ref.workspace, ref.projectId);
        if (!cycles) return null;
        const project = await this.getProject(ref.instance, ref.workspace, ref.projectId);
        if (!project) return null;

        // Check the dates too, in case the instance ignores the filter and lists every cycle.
        const now = new Date();
        const cycle = cycles.find((candidate) => cycleStatus(candidate, now) === "current");
        if (!cycle) {
            if (project instanceof PlaneApiError) throw project;
            return toProjectPreview(link, ref.instance, project, this.showTooltipOnLink);
        }

        const preview = toCyclePreview(
            link,
            cycle,
            visible(project),
            this.translate,
            this.language(),
            this.showTooltipOnLink,
            now,
        );
        return { ...preview, title: this.translate("active_cycle", { name: cycle.name }) };
    }

    private getProject(instance: string, workspace: string, projectId: string): Promise<LoadedProject> {
        return this.projects.get(`${instance}/${workspace}/${projectId}`, async () => {
            try {
                return await this.client.getProject(instance, workspace, projectId);
            } catch (error) {
                // Kept like a project, so that the work items of a hidden project do not ask for it each time.
                if (error instanceof PlaneApiError && error.isAccessDenied) return error;
                throw error;
            }
        });
    }
}

/** The project, or undefined when Plane hides it from the user. */
function visible(project: PlaneProject | PlaneApiError): PlaneProject | undefined {
    return project instanceof PlaneApiError ? undefined : project;
}

/** Cache key of a link: links to the same object share it, whatever their query or hash. */
function linkKey(ref: PlaneLink): string {
    const base = `${ref.kind}:${ref.instance}/${ref.workspace}`;
    switch (ref.kind) {
        case "workItem":
            return `${base}/${ref.identifier}`;
        case "workItemIds":
            return `${base}/${ref.projectId}/${ref.workItemId}`;
        case "project":
        case "activeCycle":
            return `${base}/${ref.projectId}`;
        case "cycle":
            return `${base}/${ref.projectId}/${ref.cycleId}`;
    }
}
