/*
Copyright 2026 Vates

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { PlaneApiClient } from "./PlaneApiClient";
import { PlaneApiError } from "./PlaneApiError";
import type { PlaneCycle, PlaneProject, PlaneWorkItem } from "./planeApiSchemas";
import { PlanePreviews } from "./PlanePreviews";
import type { ActiveCycleRef, CycleRef, ProjectRef, WorkItemByIdentifier } from "./planeLinks";

const INSTANCE = "https://plane.example.com";
const LINK = `${INSTANCE}/acme/browse/TEST-3/`;
const ref = (identifier: string): WorkItemByIdentifier => ({
    kind: "workItem",
    instance: INSTANCE,
    workspace: "acme",
    identifier,
});

const PROJECT_LINK = `${INSTANCE}/acme/projects/p/issues/`;
const PROJECT_REF: ProjectRef = { kind: "project", instance: INSTANCE, workspace: "acme", projectId: "p" };

const CYCLE_LINK = `${INSTANCE}/acme/projects/p/cycles/c/`;
const CYCLE_REF: CycleRef = { kind: "cycle", instance: INSTANCE, workspace: "acme", projectId: "p", cycleId: "c" };

const ACTIVE_CYCLE_LINK = `${INSTANCE}/acme/projects/p/cycles/active/`;
const ACTIVE_CYCLE_REF: ActiveCycleRef = { kind: "activeCycle", instance: INSTANCE, workspace: "acme", projectId: "p" };

const PROJECT: PlaneProject = { id: "p", name: "Test project", identifier: "TEST" };
const workItem = (sequenceId: number): PlaneWorkItem => ({
    id: `w${sequenceId}`,
    name: `Work item ${sequenceId}`,
    sequence_id: sequenceId,
    project: "p",
});

describe("PlanePreviews", () => {
    const client = {
        getWorkItem: vi.fn<PlaneApiClient["getWorkItem"]>(),
        getProject: vi.fn<PlaneApiClient["getProject"]>(),
        getCycle: vi.fn<PlaneApiClient["getCycle"]>(),
        getCurrentCycles: vi.fn<PlaneApiClient["getCurrentCycles"]>(),
    };
    const onCredentialRefused = vi.fn<(instance: string) => void>();
    let previews: PlanePreviews;

    beforeEach(() => {
        client.getWorkItem.mockImplementation(async (r) =>
            workItem(Number((r as WorkItemByIdentifier).identifier.split("-")[1])),
        );
        client.getProject.mockResolvedValue(PROJECT);
        previews = new PlanePreviews(
            client as unknown as PlaneApiClient,
            (key) => key,
            () => "en",
            false,
            onCredentialRefused,
        );
    });

    afterEach(() => {
        vi.restoreAllMocks();
        vi.resetAllMocks();
        vi.useRealTimers();
    });

    it("builds the preview from the work item and its project", async () => {
        await expect(previews.getPreview(LINK, ref("TEST-3"))).resolves.toMatchObject({
            link: LINK,
            title: "TEST-3 · Work item 3",
            siteName: "Plane · Test project",
            bundleMode: "url-only",
        });
        expect(client.getProject).toHaveBeenCalledWith(INSTANCE, "acme", "p");
    });

    it("caches previews, and keeps each caller's link", async () => {
        await previews.getPreview(LINK, ref("TEST-3"));
        const other = await previews.getPreview(`${LINK}?tab=activity`, ref("TEST-3"));

        expect(other?.link).toBe(`${LINK}?tab=activity`);
        expect(client.getWorkItem).toHaveBeenCalledTimes(1);
    });

    it("fetches a project once for its work items", async () => {
        await previews.getPreview(LINK, ref("TEST-3"));
        await previews.getPreview(`${INSTANCE}/acme/browse/TEST-4/`, ref("TEST-4"));

        expect(client.getWorkItem).toHaveBeenCalledTimes(2);
        expect(client.getProject).toHaveBeenCalledTimes(1);
    });

    it("builds the preview of a project", async () => {
        await expect(previews.getPreview(PROJECT_LINK, PROJECT_REF)).resolves.toMatchObject({
            link: PROJECT_LINK,
            title: "Test project",
            siteName: "Plane · TEST",
            bundleMode: "url-only",
        });
        expect(client.getProject).toHaveBeenCalledWith(INSTANCE, "acme", "p");
        expect(client.getWorkItem).not.toHaveBeenCalled();
    });

    it("fetches a project once for its work items and its own preview", async () => {
        await previews.getPreview(LINK, ref("TEST-3"));
        await previews.getPreview(PROJECT_LINK, PROJECT_REF);
        await previews.getPreview(`${PROJECT_LINK}?layout=list`, PROJECT_REF);

        expect(client.getProject).toHaveBeenCalledTimes(1);
    });

    it("returns null when Plane refuses access to a project", async () => {
        vi.spyOn(console, "debug").mockImplementation(() => {});
        client.getProject.mockRejectedValue(new PlaneApiError(404, PROJECT_LINK));

        await expect(previews.getPreview(PROJECT_LINK, PROJECT_REF)).resolves.toBeNull();
        expect(onCredentialRefused).not.toHaveBeenCalled();
    });

    it("previews the work items of a project Plane hides, without the project, and asks for it once", async () => {
        client.getProject.mockRejectedValue(new PlaneApiError(404, PROJECT_LINK));

        await expect(previews.getPreview(LINK, ref("TEST-3"))).resolves.toMatchObject({
            title: "TEST-3 · Work item 3",
            siteName: "Plane",
        });
        await previews.getPreview(LINK, ref("TEST-4"));
        expect(client.getProject).toHaveBeenCalledTimes(1);
        expect(onCredentialRefused).not.toHaveBeenCalled();
    });

    it("still refuses the preview of a project Plane hides, after previewing one of its work items", async () => {
        vi.spyOn(console, "debug").mockImplementation(() => {});
        client.getProject.mockRejectedValue(new PlaneApiError(403, PROJECT_LINK));

        await previews.getPreview(LINK, ref("TEST-3"));
        await expect(previews.getPreview(PROJECT_LINK, PROJECT_REF)).resolves.toBeNull();
        expect(onCredentialRefused).toHaveBeenCalledWith(INSTANCE);
    });

    it("returns null for a project without a credential", async () => {
        vi.spyOn(console, "debug").mockImplementation(() => {});
        client.getProject.mockResolvedValue(null);

        await expect(previews.getPreview(PROJECT_LINK, PROJECT_REF)).resolves.toBeNull();
    });

    it("builds the preview of a cycle, in the project's name", async () => {
        client.getCycle.mockResolvedValue({ id: "c", name: "Cycle 1", total_issues: 0 });

        await expect(previews.getPreview(CYCLE_LINK, CYCLE_REF)).resolves.toMatchObject({
            link: CYCLE_LINK,
            title: "Cycle 1",
            siteName: "Plane · Test project",
            description: "cycle_status_draft",
            bundleMode: "url-only",
        });
        expect(client.getCycle).toHaveBeenCalledWith(INSTANCE, "acme", "p", "c");
        expect(client.getProject).toHaveBeenCalledWith(INSTANCE, "acme", "p");
    });

    it("previews a cycle of a project Plane hides, without the project", async () => {
        client.getCycle.mockResolvedValue({ id: "c", name: "Cycle 1", total_issues: 0 });
        client.getProject.mockRejectedValue(new PlaneApiError(404, PROJECT_LINK));

        await expect(previews.getPreview(CYCLE_LINK, CYCLE_REF)).resolves.toMatchObject({
            title: "Cycle 1",
            siteName: "Plane",
        });
    });

    it("returns null for a cycle without a credential, or that Plane hides", async () => {
        vi.spyOn(console, "debug").mockImplementation(() => {});
        client.getCycle.mockResolvedValueOnce(null).mockRejectedValueOnce(new PlaneApiError(404, CYCLE_LINK));

        await expect(previews.getPreview(CYCLE_LINK, CYCLE_REF)).resolves.toBeNull();
        previews.clear();
        await expect(previews.getPreview(CYCLE_LINK, CYCLE_REF)).resolves.toBeNull();
        expect(client.getProject).not.toHaveBeenCalled();
    });

    describe("active cycle", () => {
        const cycle = (name: string, start: string, end: string): PlaneCycle => ({
            id: name,
            name,
            start_date: start,
            end_date: end,
        });

        beforeEach(() => {
            vi.useFakeTimers({ now: new Date("2026-12-03T12:00:00Z"), toFake: ["Date"] });
        });

        it("previews the cycle in progress, named as the active cycle", async () => {
            client.getCurrentCycles.mockResolvedValue([
                cycle("December", "2026-11-30T23:00:01Z", "2026-12-31T22:59:00Z"),
            ]);

            await expect(previews.getPreview(ACTIVE_CYCLE_LINK, ACTIVE_CYCLE_REF)).resolves.toMatchObject({
                link: ACTIVE_CYCLE_LINK,
                title: "active_cycle",
                siteName: "Plane · Test project",
                description: expect.stringContaining("cycle_status_current"),
            });
            expect(client.getCurrentCycles).toHaveBeenCalledWith(INSTANCE, "acme", "p");
        });

        it("picks the cycle in progress when Plane lists other cycles", async () => {
            const translate = vi.fn((key: string, variables?: Record<string, unknown>) => `${key} ${variables?.name}`);
            previews = new PlanePreviews(client as unknown as PlaneApiClient, translate, () => "en", false);
            client.getCurrentCycles.mockResolvedValue([
                cycle("November", "2026-10-31T23:00:01Z", "2026-11-30T22:59:00Z"),
                cycle("December", "2026-11-30T23:00:01Z", "2026-12-31T22:59:00Z"),
            ]);

            await expect(previews.getPreview(ACTIVE_CYCLE_LINK, ACTIVE_CYCLE_REF)).resolves.toMatchObject({
                title: "active_cycle December",
            });
        });

        it("previews the project when no cycle is in progress", async () => {
            client.getCurrentCycles.mockResolvedValue([]);

            await expect(previews.getPreview(ACTIVE_CYCLE_LINK, ACTIVE_CYCLE_REF)).resolves.toMatchObject({
                link: ACTIVE_CYCLE_LINK,
                title: "Test project",
                siteName: "Plane · TEST",
            });
        });

        it("previews the cycle in progress of a project Plane hides, but not the project", async () => {
            vi.spyOn(console, "debug").mockImplementation(() => {});
            client.getProject.mockRejectedValue(new PlaneApiError(404, PROJECT_LINK));
            client.getCurrentCycles.mockResolvedValue([
                cycle("December", "2026-11-30T23:00:01Z", "2026-12-31T22:59:00Z"),
            ]);

            await expect(previews.getPreview(ACTIVE_CYCLE_LINK, ACTIVE_CYCLE_REF)).resolves.toMatchObject({
                title: "active_cycle",
                siteName: "Plane",
            });
            previews.clear();
            client.getCurrentCycles.mockResolvedValue([]);
            await expect(previews.getPreview(ACTIVE_CYCLE_LINK, ACTIVE_CYCLE_REF)).resolves.toBeNull();
        });

        it("returns null without a credential", async () => {
            vi.spyOn(console, "debug").mockImplementation(() => {});
            client.getCurrentCycles.mockResolvedValue(null);

            await expect(previews.getPreview(ACTIVE_CYCLE_LINK, ACTIVE_CYCLE_REF)).resolves.toBeNull();
            expect(client.getProject).not.toHaveBeenCalled();
        });
    });

    it("fetches again after clear", async () => {
        await previews.getPreview(LINK, ref("TEST-3"));
        previews.clear();
        await previews.getPreview(LINK, ref("TEST-3"));

        expect(client.getWorkItem).toHaveBeenCalledTimes(2);
        expect(client.getProject).toHaveBeenCalledTimes(2);
    });

    it("returns null without a credential", async () => {
        vi.spyOn(console, "debug").mockImplementation(() => {});
        client.getWorkItem.mockResolvedValue(null);

        await expect(previews.getPreview(LINK, ref("TEST-3"))).resolves.toBeNull();
    });

    it("returns null, and logs at debug level, when Plane refuses access", async () => {
        const debug = vi.spyOn(console, "debug").mockImplementation(() => {});
        client.getWorkItem.mockRejectedValue(new PlaneApiError(403, LINK));

        await expect(previews.getPreview(LINK, ref("TEST-3"))).resolves.toBeNull();
        expect(debug).toHaveBeenCalled();
        expect(onCredentialRefused).toHaveBeenCalledWith(INSTANCE);
    });

    // A 404 is about the work item, never about the credential.
    it("does not report a 404 as a refused credential", async () => {
        vi.spyOn(console, "debug").mockImplementation(() => {});
        client.getWorkItem.mockRejectedValue(new PlaneApiError(404, LINK));

        await previews.getPreview(LINK, ref("TEST-3"));
        expect(onCredentialRefused).not.toHaveBeenCalled();
    });

    it("returns null, and warns, when Plane fails", async () => {
        const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
        client.getProject.mockRejectedValue(new TypeError("Failed to fetch"));

        await expect(previews.getPreview(LINK, ref("TEST-3"))).resolves.toBeNull();
        expect(warn).toHaveBeenCalled();

        // The failure is cached too, so Plane is not asked again on the next render.
        await previews.getPreview(LINK, ref("TEST-3"));
        expect(client.getWorkItem).toHaveBeenCalledTimes(1);
    });

    // Element asks again on each render, so each outcome is kept for a while: longer when retrying is pointless.
    it.each([
        ["a preview", 5, () => {}],
        ["an access refusal", 15, () => client.getWorkItem.mockRejectedValue(new PlaneApiError(404, LINK))],
        ["a rate limit", 1, () => client.getWorkItem.mockRejectedValue(new PlaneApiError(429, LINK))],
        ["a missing credential", 1, () => client.getWorkItem.mockResolvedValue(null)],
    ])("keeps %s for %i minute(s)", async (_, minutes, setUp) => {
        vi.useFakeTimers({ toFake: ["Date"] });
        vi.spyOn(console, "debug").mockImplementation(() => {});
        setUp();

        await previews.getPreview(LINK, ref("TEST-3"));
        vi.advanceTimersByTime(minutes * 60_000 - 1);
        await previews.getPreview(LINK, ref("TEST-3"));
        expect(client.getWorkItem).toHaveBeenCalledTimes(1);

        vi.advanceTimersByTime(1);
        await previews.getPreview(LINK, ref("TEST-3"));
        expect(client.getWorkItem).toHaveBeenCalledTimes(2);
    });
});
