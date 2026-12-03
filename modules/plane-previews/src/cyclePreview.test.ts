/*
Copyright 2026 Vates

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { describe, expect, it } from "vitest";

import { toCyclePreview } from "./cyclePreview";
import type { PlaneCycle, PlaneProject } from "./planeApiSchemas";
import type { Translate } from "./urlPreview";

const LINK = "https://plane.example.com/acme/projects/p/cycles/c/";
const PROJECT: PlaneProject = { id: "p", name: "Test project", identifier: "TEST", timezone: "Europe/Paris" };
// October 10 to 24, 2025 in Paris, as Plane stores them: in UTC.
const CYCLE: PlaneCycle = {
    id: "c",
    name: "Cycle 1",
    start_date: "2025-10-09T22:00:00Z",
    end_date: "2025-10-24T21:59:59Z",
    total_issues: 12,
    completed_issues: 8,
};
const DURING = new Date("2025-10-15T12:00:00Z");

const translate: Translate = (key, variables) =>
    variables ? `${key}(${variables.completed}/${variables.total})` : key;

const preview = (cycle: Partial<PlaneCycle> = {}, now = DURING, project: Partial<PlaneProject> = {}, language = "en") =>
    toCyclePreview(LINK, { ...CYCLE, ...cycle }, { ...PROJECT, ...project }, translate, language, false, now);

/**
 * The description with every space as a plain one. Date formats differ in their spaces around the dash between
 * languages and ICU versions, so the tests accept both.
 */
const description = (...args: Parameters<typeof preview>) => preview(...args).description?.replace(/\s/g, " ");

describe("toCyclePreview", () => {
    it("shows the cycle's name, its project, and its dates, status and progress", () => {
        expect(preview()).toMatchObject({
            link: LINK,
            showTooltipOnLink: false,
            title: "Cycle 1",
            siteName: "Plane · Test project",
            bundleMode: "url-only",
        });
        expect(description()).toMatch(/^Oct 10 ?– ?24, 2025 · cycle_status_current · cycle_progress\(8\/12\)$/);
    });

    it.each([
        ["upcoming", "2025-10-09T21:00:00Z"],
        ["current", "2025-10-09T22:00:00Z"],
        ["current", "2025-10-24T21:59:59Z"],
        ["completed", "2025-10-24T22:00:00Z"],
    ])("is %s at %s", (status, now) => {
        expect(description({}, new Date(now))).toContain(`cycle_status_${status}`);
    });

    it("is a draft, without dates, when it has none", () => {
        expect(description({ start_date: null, end_date: undefined })).toBe(
            "cycle_status_draft · cycle_progress(8/12)",
        );
    });

    it("leaves out the progress of a cycle without work items", () => {
        expect(description({ total_issues: 0, completed_issues: 0 })).not.toContain("cycle_progress");
        expect(description({ total_issues: null })).not.toContain("cycle_progress");
    });

    it("shows the days in the project's time zone, in UTC when it has none", () => {
        expect(description({}, DURING, { timezone: null })).toMatch(/^Oct 9 ?– ?24, 2025 /);
    });

    it("shows the dates in UTC, without a project name, when Plane hides the project", () => {
        const hidden = toCyclePreview(LINK, CYCLE, undefined, translate, "en", false, DURING);
        expect(hidden.siteName).toBe("Plane");
        expect(hidden.description?.replace(/\s/g, " ")).toMatch(/^Oct 9 ?– ?24, 2025 · cycle_status_current/);
    });

    it("writes the dates in the user's language", () => {
        expect(description({}, DURING, {}, "fr")).toMatch(/^10 ?– ?24 oct\. 2025 /);
    });

    it("falls back to UTC and the browser's language for an unknown time zone or language", () => {
        expect(() => preview({}, DURING, { timezone: "Not/AZone" })).not.toThrow();
        expect(() => preview({}, DURING, {}, "not a language")).not.toThrow();
    });

    it("ignores dates it cannot read", () => {
        expect(description({ start_date: "soon" })).toBe("cycle_status_draft · cycle_progress(8/12)");
    });
});
