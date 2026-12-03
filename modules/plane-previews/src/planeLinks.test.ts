/*
Copyright 2026 Vates

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { describe, expect, it } from "vitest";

import { buildPlaneInstanceFinder, buildPlaneLinkRegex, parsePlaneLink } from "./planeLinks";

const INSTANCES = ["https://plane.example.com", "http://plane.vm.test"];
const PROJECT_ID = "072f4ec9-6f59-4fe9-83dd-bafb7986ffa6";
const WORK_ITEM_ID = "d2641062-7b7a-4409-93ec-faa4588407f1";
const CYCLE_ID = "d85a1ed2-82f8-4fc5-952f-d57cf1866d66";

const WORK_ITEM_LINKS = [
    "https://plane.example.com/acme/browse/TEST-3/",
    "https://plane.example.com/acme/browse/TEST-3",
    "https://plane.example.com/acme/browse/test-3/?tab=activity",
    "https://plane.example.com/acme/browse/TEST-3/#comment",
    "http://plane.vm.test/test/browse/TEST-3/",
    `https://plane.example.com/acme/projects/${PROJECT_ID}/issues/${WORK_ITEM_ID}`,
    `https://plane.example.com/acme/projects/${PROJECT_ID}/issues/${WORK_ITEM_ID}/`,
    // A page showing the work item in its side view.
    `http://plane.vm.test/test/projects/${PROJECT_ID}/issues/?workItem=TEST-7`,
    `https://plane.example.com/acme/projects/${PROJECT_ID}/issues/?layout=list&workItem=TEST-7`,
    `https://plane.example.com/acme/projects/${PROJECT_ID}/cycles/${CYCLE_ID}/?workItem=test-7#activity`,
];

const PROJECT_LINKS = [
    `https://plane.example.com/acme/projects/${PROJECT_ID}/`,
    `https://plane.example.com/acme/projects/${PROJECT_ID}`,
    `http://plane.vm.test/test/projects/${PROJECT_ID}/issues/`,
    `https://plane.example.com/acme/projects/${PROJECT_ID}/issues/?layout=list`,
    `https://plane.example.com/acme/projects/${PROJECT_ID}/cycles/`,
    `https://plane.example.com/acme/projects/${PROJECT_ID}/pages/#top`,
    // The side view parameter does not name a work item: the link is the project's work items page.
    `https://plane.example.com/acme/projects/${PROJECT_ID}/issues/?workItem=TEST`,
    `https://plane.example.com/acme/projects/${PROJECT_ID}/issues/?workItem=TEST-7x`,
    `https://plane.example.com/acme/projects/${PROJECT_ID}/issues/?peek=TEST-7`,
];

const CYCLE_LINKS = [
    `https://plane.example.com/acme/projects/${PROJECT_ID}/cycles/${CYCLE_ID}/`,
    `http://plane.vm.test/test/projects/${PROJECT_ID}/cycles/${CYCLE_ID.toUpperCase()}`,
    `https://plane.example.com/acme/projects/${PROJECT_ID}/cycles/${CYCLE_ID}/?layout=board#top`,
];

const ACTIVE_CYCLE_LINKS = [
    `https://plane.example.com/acme/projects/${PROJECT_ID}/cycles/active/`,
    `http://plane.vm.test/test/projects/${PROJECT_ID}/cycles/active`,
    `https://plane.example.com/acme/projects/${PROJECT_ID}/cycles/active/?layout=list#top`,
];

const PLANE_LINKS = [...WORK_ITEM_LINKS, ...PROJECT_LINKS, ...CYCLE_LINKS, ...ACTIVE_CYCLE_LINKS];

const OTHER_LINKS = [
    // Another site, or a look-alike host.
    "https://example.com/acme/browse/TEST-3/",
    "https://plane.example.com.evil.test/acme/browse/TEST-3/",
    "https://evil.test/https://plane.example.com/acme/browse/TEST-3/",
    // Same host, other scheme or port.
    "http://plane.example.com/acme/browse/TEST-3/",
    "https://plane.example.com:8443/acme/browse/TEST-3/",
    // Other Plane pages.
    "https://plane.example.com/",
    "https://plane.example.com/acme/",
    "https://plane.example.com/acme/browse/TEST/",
    "https://plane.example.com/acme/browse/TEST-3/extra/",
    `https://plane.example.com/acme/projects/not-a-uuid/issues/${WORK_ITEM_ID}`,
    `https://plane.example.com/acme/projects/not-a-uuid/`,
    `https://plane.example.com/acme/projects/${PROJECT_ID}/settings/`,
    `https://plane.example.com/acme/projects/${PROJECT_ID}/issues/extra/`,
    `https://plane.example.com/acme/projects/${PROJECT_ID}/cycles/not-a-uuid/`,
    `https://plane.example.com/acme/projects/${PROJECT_ID}/cycles/${CYCLE_ID}/extra/`,
    `https://plane.example.com/acme/projects/${PROJECT_ID}/cycles/actives/`,
    `https://plane.example.com/acme/projects/${PROJECT_ID}/cycles/active/extra/`,
    "https://plane.example.com/acme/?workItem=TEST-7",
    "not a url",
];

describe("parsePlaneLink", () => {
    it("reads a browse link and upper-cases the identifier", () => {
        expect(parsePlaneLink("https://plane.example.com/acme/browse/test-3/?tab=activity", INSTANCES)).toEqual({
            kind: "workItem",
            instance: "https://plane.example.com",
            workspace: "acme",
            identifier: "TEST-3",
        });
    });

    it("reads a project/issue link", () => {
        expect(
            parsePlaneLink(
                `https://plane.example.com/acme/projects/${PROJECT_ID.toUpperCase()}/issues/${WORK_ITEM_ID}/`,
                INSTANCES,
            ),
        ).toEqual({
            kind: "workItemIds",
            instance: "https://plane.example.com",
            workspace: "acme",
            projectId: PROJECT_ID,
            workItemId: WORK_ITEM_ID,
        });
    });

    it("reads the work item shown in the side view of a page", () => {
        expect(
            parsePlaneLink(`http://plane.vm.test/test/projects/${PROJECT_ID}/issues/?workItem=test-7`, INSTANCES),
        ).toEqual({
            kind: "workItem",
            instance: "http://plane.vm.test",
            workspace: "test",
            identifier: "TEST-7",
        });
    });

    it("reads a project link", () => {
        expect(
            parsePlaneLink(`http://plane.vm.test/test/projects/${PROJECT_ID.toUpperCase()}/issues/`, INSTANCES),
        ).toEqual({
            kind: "project",
            instance: "http://plane.vm.test",
            workspace: "test",
            projectId: PROJECT_ID,
        });
    });

    it("reads a cycle link", () => {
        expect(
            parsePlaneLink(
                `http://plane.vm.test/test/projects/${PROJECT_ID}/cycles/${CYCLE_ID.toUpperCase()}/`,
                INSTANCES,
            ),
        ).toEqual({
            kind: "cycle",
            instance: "http://plane.vm.test",
            workspace: "test",
            projectId: PROJECT_ID,
            cycleId: CYCLE_ID,
        });
    });

    it("reads an active cycle link", () => {
        expect(
            parsePlaneLink(`http://plane.vm.test/test/projects/${PROJECT_ID.toUpperCase()}/cycles/active/`, INSTANCES),
        ).toEqual({
            kind: "activeCycle",
            instance: "http://plane.vm.test",
            workspace: "test",
            projectId: PROJECT_ID,
        });
    });

    it.each(WORK_ITEM_LINKS)("finds a work item in %s", (link) => {
        expect(parsePlaneLink(link, INSTANCES)?.kind).toMatch(/^workItem/);
    });

    it.each(PROJECT_LINKS)("finds a project in %s", (link) => {
        expect(parsePlaneLink(link, INSTANCES)?.kind).toBe("project");
    });

    it.each(CYCLE_LINKS)("finds a cycle in %s", (link) => {
        expect(parsePlaneLink(link, INSTANCES)?.kind).toBe("cycle");
    });

    it.each(ACTIVE_CYCLE_LINKS)("finds an active cycle in %s", (link) => {
        expect(parsePlaneLink(link, INSTANCES)?.kind).toBe("activeCycle");
    });

    it.each(OTHER_LINKS)("ignores %s", (link) => {
        expect(parsePlaneLink(link, INSTANCES)).toBeNull();
    });
});

// The regex decides which links the module handles at all, so it must agree with the parser.
describe("buildPlaneLinkRegex", () => {
    const regex = buildPlaneLinkRegex(INSTANCES);

    it.each(PLANE_LINKS)("matches %s", (link) => {
        expect(regex.test(link)).toBe(true);
    });

    it.each(OTHER_LINKS)("does not match %s", (link) => {
        expect(regex.test(link)).toBe(false);
    });

    it("escapes regex characters in the origins", () => {
        const dotRegex = buildPlaneLinkRegex(["https://plane.example.com"]);
        expect(dotRegex.test("https://planeXexample.com/a/browse/A-1/")).toBe(false);
    });
});

describe("buildPlaneInstanceFinder", () => {
    const findInstances = buildPlaneInstanceFinder(INSTANCES);

    it.each(PLANE_LINKS)("finds the instance of %s in a text", (link) => {
        expect(findInstances(`See (${link}) please`)).toEqual([new URL(link).origin]);
    });

    it.each(OTHER_LINKS)("finds nothing in a text with %s", (link) => {
        expect(findInstances(`See ${link} please`)).toEqual([]);
    });

    it("lists each instance once", () => {
        const text = [
            "https://plane.example.com/acme/browse/TEST-3/",
            '<a href="https://plane.example.com/acme/browse/TEST-4/">TEST-4</a>',
            "[TEST-5](http://plane.vm.test/test/browse/TEST-5/)",
        ].join("\n");
        expect(findInstances(text)).toEqual(["https://plane.example.com", "http://plane.vm.test"]);
    });

    it("does not take a longer identifier for a shorter one", () => {
        expect(findInstances("https://plane.example.com/acme/browse/TEST-3x/")).toEqual([]);
    });

    it("finds a side view link at the end of a sentence", () => {
        const text = `Look at http://plane.vm.test/test/projects/${PROJECT_ID}/issues/?workItem=TEST-7.`;
        expect(findInstances(text)).toEqual(["http://plane.vm.test"]);
    });
});
