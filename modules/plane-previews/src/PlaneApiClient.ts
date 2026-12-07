/*
Copyright 2026 Vates

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import type { z } from "zod/mini";

import { PlaneApiError } from "./PlaneApiError";
import type { PlaneCredentialProvider } from "./PlaneCredentialProvider";
import {
    type PlaneCycle,
    PlaneCycleListSchema,
    PlaneCycleSchema,
    type PlaneProject,
    PlaneProjectSchema,
    type PlaneUser,
    PlaneUserSchema,
    type PlaneWorkItem,
    PlaneWorkItemSchema,
} from "./planeApiSchemas";
import type { WorkItemRef } from "./planeLinks";

/** How long to wait for Plane before giving up on a request. */
const REQUEST_TIMEOUT_MS = 10_000;
/** How long to stop calling an instance after a 429 that does not say how long to wait. */
const DEFAULT_RETRY_AFTER_MS = 60_000;
/** Longest pause after a 429, whatever the instance asks. */
const MAX_RETRY_AFTER_MS = 10 * 60_000;

/** The API path work items live under: `work-items` on current Plane versions, `issues` on older ones. */
type WorkItemCollection = "work-items" | "issues";

/**
 * Reads work items, projects and cycles through the Plane REST API (v1), as the current user.
 */
export class PlaneApiClient {
    /** Work item endpoints that answered on each instance. */
    private readonly collections = new Map<string, WorkItemCollection>();
    /** Time until which each rate-limited instance is not called. */
    private readonly pausedUntil = new Map<string, number>();

    public constructor(private readonly credentials: PlaneCredentialProvider) {}

    /**
     * Fetch a work item, with its state and assignees when Plane expands them.
     * Uses the `/work-items/` endpoints, and the older `/issues/` ones when those answer 404, until one of
     * them has answered on the instance.
     * @returns the work item, or null if the user has no credential for its instance.
     * @throws PlaneApiError on an HTTP error, or while the instance is rate limited; another error if Plane is
     *   unreachable or answers unexpected data.
     */
    public async getWorkItem(ref: WorkItemRef): Promise<PlaneWorkItem | null> {
        const headers = await this.credentials.getAuthHeaders(ref.instance);
        if (!headers) return null;

        let base = workspaceUrl(ref.instance, ref.workspace);
        if (ref.kind === "workItemIds") base += `/projects/${encodeURIComponent(ref.projectId)}`;
        const id = encodeURIComponent(ref.kind === "workItem" ? ref.identifier : ref.workItemId);
        const get = (collection: WorkItemCollection): Promise<PlaneWorkItem> =>
            this.get(ref.instance, `${base}/${collection}/${id}/?expand=state,assignees`, headers, PlaneWorkItemSchema);

        const known = this.collections.get(ref.instance);
        if (known) return await get(known);

        let collection: WorkItemCollection = "work-items";
        let workItem: PlaneWorkItem;
        try {
            workItem = await get(collection);
        } catch (error) {
            if (!(error instanceof PlaneApiError) || error.status !== 404) throw error;
            collection = "issues";
            workItem = await get(collection);
        }
        // Only a success tells which endpoints the instance has: a 404 may be a work item the user cannot see.
        this.collections.set(ref.instance, collection);
        return workItem;
    }

    /**
     * Fetch a project.
     * @returns the project, or null if the user has no credential for the instance.
     * @throws PlaneApiError on an HTTP error, or while the instance is rate limited; another error if Plane is
     *   unreachable or answers unexpected data.
     */
    public async getProject(instance: string, workspace: string, projectId: string): Promise<PlaneProject | null> {
        const headers = await this.credentials.getAuthHeaders(instance);
        if (!headers) return null;

        const url = `${workspaceUrl(instance, workspace)}/projects/${encodeURIComponent(projectId)}/`;
        return await this.get(instance, url, headers, PlaneProjectSchema);
    }

    /**
     * Check a personal API token by fetching the user it belongs to. Uses the given token, not the stored
     * credentials, so a token can be checked before it is saved.
     * @throws PlaneApiError on an HTTP error (403 for an invalid token), or while the instance is rate limited;
     *   another error if Plane is unreachable or answers unexpected data.
     */
    public async getApiTokenUser(instance: string, apiToken: string): Promise<PlaneUser> {
        return await this.getUser(instance, { "X-API-Key": apiToken });
    }

    /**
     * Fetch the user some authentication headers belong to, e.g. to check an OAuth access token.
     * @throws PlaneApiError on an HTTP error (401 or 403 for a credential Plane refuses), or while the instance is
     *   rate limited; another error if Plane is unreachable or answers unexpected data.
     */
    public async getUser(instance: string, headers: Record<string, string>): Promise<PlaneUser> {
        return await this.get(instance, `${instance}/api/v1/users/me/`, headers, PlaneUserSchema);
    }

    /**
     * Fetch a cycle, with the counts of its work items.
     * @returns the cycle, or null if the user has no credential for the instance.
     * @throws PlaneApiError on an HTTP error, or while the instance is rate limited; another error if Plane is
     *   unreachable or answers unexpected data.
     */
    public async getCycle(
        instance: string,
        workspace: string,
        projectId: string,
        cycleId: string,
    ): Promise<PlaneCycle | null> {
        const headers = await this.credentials.getAuthHeaders(instance);
        if (!headers) return null;

        const project = `${workspaceUrl(instance, workspace)}/projects/${encodeURIComponent(projectId)}`;
        return await this.get(instance, `${project}/cycles/${encodeURIComponent(cycleId)}/`, headers, PlaneCycleSchema);
    }

    /**
     * Fetch the cycles in progress in a project. Plane does not let cycles of a project overlap, so there is at
     * most one.
     * @returns the cycles, or null if the user has no credential for the instance.
     * @throws PlaneApiError on an HTTP error, or while the instance is rate limited; another error if Plane is
     *   unreachable or answers unexpected data.
     */
    public async getCurrentCycles(
        instance: string,
        workspace: string,
        projectId: string,
    ): Promise<PlaneCycle[] | null> {
        const headers = await this.credentials.getAuthHeaders(instance);
        if (!headers) return null;

        const project = `${workspaceUrl(instance, workspace)}/projects/${encodeURIComponent(projectId)}`;
        const cycles = await this.get(instance, `${project}/cycles/?cycle_view=current`, headers, PlaneCycleListSchema);
        return Array.isArray(cycles) ? cycles : cycles.results;
    }

    private async get<T>(
        instance: string,
        url: string,
        headers: Record<string, string>,
        schema: z.ZodMiniType<T>,
    ): Promise<T> {
        const pausedUntil = this.pausedUntil.get(instance);
        if (pausedUntil !== undefined && Date.now() < pausedUntil) throw new PlaneApiError(429, url);

        const response = await fetch(url, {
            headers: { Accept: "application/json", ...headers },
            // Plane allows credentialed CORS requests: never send the user's Plane session cookies, only the
            // credential the user gave to Element.
            credentials: "omit",
            signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });
        if (response.status === 429) this.pausedUntil.set(instance, Date.now() + retryAfterMs(response));
        if (!response.ok) throw new PlaneApiError(response.status, url);
        return schema.parse(await response.json());
    }
}

function workspaceUrl(instance: string, workspace: string): string {
    return `${instance}/api/v1/workspaces/${encodeURIComponent(workspace)}`;
}

/**
 * How long a 429 asks to wait. Browsers hide `Retry-After` from cross-origin pages unless the instance lists it
 * in `Access-Control-Expose-Headers`, hence the default.
 */
function retryAfterMs(response: Response): number {
    const value = response.headers.get("Retry-After");
    if (!value) return DEFAULT_RETRY_AFTER_MS;
    const seconds = Number(value);
    const ms = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(value) - Date.now();
    return ms > 0 ? Math.min(ms, MAX_RETRY_AFTER_MS) : DEFAULT_RETRY_AFTER_MS;
}
