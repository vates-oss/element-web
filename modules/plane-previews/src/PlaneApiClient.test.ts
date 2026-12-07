/*
Copyright 2026 Vates

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { afterEach, beforeEach, describe, expect, it, type Mock, vi } from "vitest";

import { PlaneApiClient } from "./PlaneApiClient";
import { PlaneApiError } from "./PlaneApiError";
import type { WorkItemByIdentifier, WorkItemByIds } from "./planeLinks";

const INSTANCE = "https://plane.example.com";
const API = `${INSTANCE}/api/v1/workspaces/acme`;
const PROJECT_ID = "072f4ec9-6f59-4fe9-83dd-bafb7986ffa6";
const WORK_ITEM_ID = "d2641062-7b7a-4409-93ec-faa4588407f1";

const BY_IDENTIFIER: WorkItemByIdentifier = {
    kind: "workItem",
    instance: INSTANCE,
    workspace: "acme",
    identifier: "TEST-3",
};
const BY_IDS: WorkItemByIds = {
    kind: "workItemIds",
    instance: INSTANCE,
    workspace: "acme",
    projectId: PROJECT_ID,
    workItemId: WORK_ITEM_ID,
};

const WORK_ITEM = {
    id: WORK_ITEM_ID,
    name: "Invite your team",
    sequence_id: 3,
    project: PROJECT_ID,
    priority: "high",
    state: "2a71fd6e-bcb0-4cd6-a55d-891c83ab88a5",
    state_group: "backlog",
    assignees: [],
    description_stripped: "Some text",
    sort_order: 3000,
};
const PROJECT = { id: PROJECT_ID, name: "Test", identifier: "TEST", network: 2 };

const WORK_ITEMS_URL = `${API}/work-items/TEST-3/?expand=state,assignees`;
const ISSUES_URL = `${API}/issues/TEST-3/?expand=state,assignees`;

const json = (status: number, body: unknown, headers: Record<string, string> = {}): Response =>
    new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...headers } });
const notFound = (): Response => json(404, { detail: "Not found." });

describe("PlaneApiClient", () => {
    // The client always calls fetch with a URL string.
    let fetchMock: Mock<(url: string, init?: RequestInit) => Promise<Response>>;
    const credentials = { getAuthHeaders: vi.fn<(instance: string) => Promise<Record<string, string> | null>>() };
    let client: PlaneApiClient;

    beforeEach(() => {
        fetchMock = vi.fn();
        vi.stubGlobal("fetch", fetchMock);
        credentials.getAuthHeaders.mockResolvedValue({ "X-API-Key": "plane_api_token" });
        client = new PlaneApiClient(credentials);
    });

    afterEach(() => {
        vi.unstubAllGlobals();
        vi.resetAllMocks();
        vi.useRealTimers();
    });

    const requestedUrls = (): string[] => fetchMock.mock.calls.map(([url]) => url);

    it("does not call Plane without a credential", async () => {
        credentials.getAuthHeaders.mockResolvedValue(null);

        await expect(client.getWorkItem(BY_IDENTIFIER)).resolves.toBeNull();
        await expect(client.getProject(INSTANCE, "acme", PROJECT_ID)).resolves.toBeNull();
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it("gets a work item by identifier, with the user's credential and no cookies", async () => {
        fetchMock.mockResolvedValue(json(200, WORK_ITEM));

        await expect(client.getWorkItem(BY_IDENTIFIER)).resolves.toEqual(WORK_ITEM);
        expect(credentials.getAuthHeaders).toHaveBeenCalledWith(INSTANCE);
        expect(requestedUrls()).toEqual([WORK_ITEMS_URL]);
        expect(fetchMock.mock.calls[0][1]).toMatchObject({
            headers: { "X-API-Key": "plane_api_token" },
            credentials: "omit",
        });
    });

    it("gets a work item by ids", async () => {
        fetchMock.mockResolvedValue(json(200, WORK_ITEM));

        await client.getWorkItem(BY_IDS);
        expect(requestedUrls()).toEqual([
            `${API}/projects/${PROJECT_ID}/work-items/${WORK_ITEM_ID}/?expand=state,assignees`,
        ]);
    });

    it("falls back to the issues endpoint on 404, and then keeps using it", async () => {
        fetchMock
            .mockResolvedValueOnce(notFound())
            .mockResolvedValueOnce(json(200, WORK_ITEM))
            .mockResolvedValueOnce(json(200, WORK_ITEM));

        await expect(client.getWorkItem(BY_IDENTIFIER)).resolves.toEqual(WORK_ITEM);
        await client.getWorkItem(BY_IDENTIFIER);
        expect(requestedUrls()).toEqual([WORK_ITEMS_URL, ISSUES_URL, ISSUES_URL]);
    });

    it("stops falling back once the work items endpoint has answered", async () => {
        fetchMock.mockResolvedValueOnce(json(200, WORK_ITEM)).mockResolvedValueOnce(notFound());

        await client.getWorkItem(BY_IDENTIFIER);
        await expect(client.getWorkItem(BY_IDENTIFIER)).rejects.toMatchObject({ status: 404 });
        expect(requestedUrls()).toEqual([WORK_ITEMS_URL, WORK_ITEMS_URL]);
    });

    it("tries both endpoints again while neither has answered", async () => {
        fetchMock.mockImplementation(async () => notFound());

        await expect(client.getWorkItem(BY_IDS)).rejects.toMatchObject({ status: 404, isAccessDenied: true });
        await expect(client.getWorkItem(BY_IDS)).rejects.toMatchObject({ status: 404 });
        expect(fetchMock).toHaveBeenCalledTimes(4);
    });

    it("does not fall back on other errors", async () => {
        fetchMock.mockResolvedValue(json(403, { detail: "Given API token is not valid" }));

        const error = await client.getWorkItem(BY_IDENTIFIER).catch((e: unknown) => e);
        expect(error).toBeInstanceOf(PlaneApiError);
        expect(error).toMatchObject({ status: 403, isAccessDenied: true, isRateLimited: false });
        expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it("stops calling a rate-limited instance for the time it asks", async () => {
        vi.useFakeTimers({ toFake: ["Date"] });
        fetchMock
            .mockResolvedValueOnce(json(429, {}, { "Retry-After": "30" }))
            .mockResolvedValueOnce(json(200, PROJECT));

        await expect(client.getWorkItem(BY_IDENTIFIER)).rejects.toMatchObject({ isRateLimited: true });
        vi.advanceTimersByTime(29_000);
        await expect(client.getProject(INSTANCE, "acme", PROJECT_ID)).rejects.toMatchObject({ isRateLimited: true });
        expect(fetchMock).toHaveBeenCalledTimes(1);

        vi.advanceTimersByTime(1_000);
        await expect(client.getProject(INSTANCE, "acme", PROJECT_ID)).resolves.toEqual(PROJECT);
    });

    it("waits a minute after a 429 that does not say how long", async () => {
        vi.useFakeTimers({ toFake: ["Date"] });
        fetchMock.mockResolvedValueOnce(json(429, {})).mockResolvedValueOnce(json(200, PROJECT));

        await expect(client.getProject(INSTANCE, "acme", PROJECT_ID)).rejects.toMatchObject({ status: 429 });
        vi.advanceTimersByTime(59_000);
        await expect(client.getProject(INSTANCE, "acme", PROJECT_ID)).rejects.toMatchObject({ status: 429 });
        vi.advanceTimersByTime(1_000);
        await expect(client.getProject(INSTANCE, "acme", PROJECT_ID)).resolves.toEqual(PROJECT);
        expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it("rejects unexpected data", async () => {
        fetchMock.mockResolvedValue(json(200, { id: WORK_ITEM_ID }));

        await expect(client.getWorkItem(BY_IDENTIFIER)).rejects.toThrow();
    });

    it("gets a project", async () => {
        fetchMock.mockResolvedValue(json(200, PROJECT));

        await expect(client.getProject(INSTANCE, "acme", PROJECT_ID)).resolves.toEqual(PROJECT);
        expect(requestedUrls()).toEqual([`${API}/projects/${PROJECT_ID}/`]);
    });

    it("gets a cycle", async () => {
        const cycle = { id: "c", name: "Cycle 1", start_date: null, end_date: null, total_issues: 0 };
        fetchMock.mockResolvedValue(json(200, cycle));

        await expect(client.getCycle(INSTANCE, "acme", PROJECT_ID, "c")).resolves.toEqual(cycle);
        expect(requestedUrls()).toEqual([`${API}/projects/${PROJECT_ID}/cycles/c/`]);
    });

    it("gets no cycle without a credential", async () => {
        credentials.getAuthHeaders.mockResolvedValue(null);

        await expect(client.getCycle(INSTANCE, "acme", PROJECT_ID, "c")).resolves.toBeNull();
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it.each([
        ["a list", (cycles: unknown[]) => cycles],
        ["a page of results", (cycles: unknown[]) => ({ count: cycles.length, results: cycles })],
    ])("gets the cycles in progress, as %s", async (_, body) => {
        const cycle = { id: "c", name: "December", start_date: null, end_date: null };
        fetchMock.mockResolvedValue(json(200, body([cycle])));

        await expect(client.getCurrentCycles(INSTANCE, "acme", PROJECT_ID)).resolves.toEqual([cycle]);
        expect(requestedUrls()).toEqual([`${API}/projects/${PROJECT_ID}/cycles/?cycle_view=current`]);
    });

    it("gets no cycles in progress without a credential", async () => {
        credentials.getAuthHeaders.mockResolvedValue(null);

        await expect(client.getCurrentCycles(INSTANCE, "acme", PROJECT_ID)).resolves.toBeNull();
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it("gets the user some authentication headers belong to", async () => {
        fetchMock.mockResolvedValue(json(200, { id: "u", display_name: "Alice" }));

        await expect(client.getUser(INSTANCE, { Authorization: "Bearer access" })).resolves.toEqual({
            id: "u",
            display_name: "Alice",
        });
        expect(requestedUrls()).toEqual([`${INSTANCE}/api/v1/users/me/`]);
        expect(fetchMock.mock.calls[0][1]?.headers).toMatchObject({ Authorization: "Bearer access" });
        expect(credentials.getAuthHeaders).not.toHaveBeenCalled();
    });

    it("accepts a project with its description and cover, or with none", async () => {
        const project = {
            ...PROJECT,
            description: "Welcome",
            cover_image_url: "https://images.unsplash.com/photo-1?w=870",
        };
        fetchMock
            .mockResolvedValueOnce(json(200, project))
            .mockResolvedValueOnce(json(200, { ...PROJECT, description: null, cover_image_url: null }));

        await expect(client.getProject(INSTANCE, "acme", PROJECT_ID)).resolves.toEqual(project);
        await expect(client.getProject(INSTANCE, "acme", PROJECT_ID)).resolves.toMatchObject({ cover_image_url: null });
    });

    it("checks a personal API token with the given token, not the stored credential", async () => {
        const user = { id: "u", display_name: "alice" };
        fetchMock.mockResolvedValue(json(200, user));

        await expect(client.getApiTokenUser(INSTANCE, "candidate")).resolves.toEqual(user);
        expect(requestedUrls()).toEqual([`${INSTANCE}/api/v1/users/me/`]);
        expect(fetchMock.mock.calls[0][1]).toMatchObject({ headers: { "X-API-Key": "candidate" } });
        expect(credentials.getAuthHeaders).not.toHaveBeenCalled();
    });

    it("reports server errors as neither an access refusal nor a rate limit", () => {
        expect(new PlaneApiError(502, API)).toMatchObject({ isAccessDenied: false, isRateLimited: false });
    });
});
