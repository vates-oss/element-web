/*
Copyright 2026 Vates

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { describe, expect, it } from "vitest";

import type { PlaneProject, PlaneWorkItem } from "./planeApiSchemas";
import type { Translate } from "./urlPreview";
import { toWorkItemPreview } from "./workItemPreview";

const LINK = "https://plane.example.com/acme/browse/TEST-3/";
const PROJECT: PlaneProject = { id: "p", name: "Test project", identifier: "TEST" };
const WORK_ITEM: PlaneWorkItem = {
    id: "w",
    name: "Invite your team",
    sequence_id: 3,
    project: "p",
    priority: "none",
    state: "s",
    state_group: null,
    assignees: [],
    description_stripped: null,
};

const translate: Translate = (key, variables) => (variables ? `${key}(${variables.names})` : key);

const preview = (workItem: Partial<PlaneWorkItem>) =>
    toWorkItemPreview(LINK, { ...WORK_ITEM, ...workItem }, PROJECT, translate, false);

describe("toWorkItemPreview", () => {
    it("asks to bundle only the URL and carries no image or extra bundle content", () => {
        expect(preview({})).toEqual({
            link: LINK,
            showTooltipOnLink: false,
            title: "TEST-3 · Invite your team",
            siteName: "Plane · Test project",
            description: undefined,
            bundleMode: "url-only",
        });
    });

    it("names the work item after the link's identifier, without its project, when Plane hides the project", () => {
        expect(toWorkItemPreview(LINK, WORK_ITEM, undefined, translate, false, "TEST-3")).toMatchObject({
            title: "TEST-3 · Invite your team",
            siteName: "Plane",
        });
        expect(toWorkItemPreview(LINK, WORK_ITEM, undefined, translate, false).title).toBe("Invite your team");
    });

    it("prefers the project's identifier to the link's", () => {
        expect(toWorkItemPreview(LINK, WORK_ITEM, PROJECT, translate, false, "OLD-3").title).toBe(
            "TEST-3 · Invite your team",
        );
    });

    it("passes the tooltip setting through", () => {
        expect(toWorkItemPreview(LINK, WORK_ITEM, PROJECT, translate, true).showTooltipOnLink).toBe(true);
    });

    it("summarises the expanded state, the priority and the assignees", () => {
        expect(
            preview({
                state: { name: "In review", color: "#ff0000", group: "started" },
                state_group: "started",
                priority: "high",
                assignees: [{ display_name: "alice" }, { first_name: "Bob", last_name: "Martin" }, "member-id"],
                description_stripped: "Not shown",
            }).description,
        ).toBe("In review · priority_high · assigned_to(alice, Bob Martin)");
    });

    it("names the state group when the state is not expanded", () => {
        expect(preview({ state_group: "completed" }).description).toBe("state_group_completed");
    });

    it("leaves out unknown values", () => {
        expect(preview({ state_group: "custom", priority: "unknown" }).description).toBeUndefined();
    });

    it("falls back to a shortened plain-text description", () => {
        expect(preview({ description_stripped: "  First line\n\n second   line " }).description).toBe(
            "First line second line",
        );

        const long = preview({ description_stripped: "word ".repeat(100) }).description!;
        expect(long.length).toBeLessThanOrEqual(200);
        expect(long.endsWith("word…")).toBe(true);
    });
});
