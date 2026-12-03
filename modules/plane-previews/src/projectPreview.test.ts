/*
Copyright 2026 Vates

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { describe, expect, it } from "vitest";

import type { PlaneProject } from "./planeApiSchemas";
import { toProjectPreview } from "./projectPreview";

const INSTANCE = "https://plane.example.com";
const LINK = `${INSTANCE}/acme/projects/072f4ec9-6f59-4fe9-83dd-bafb7986ffa6/issues/`;
const COVER_URL = "https://images.unsplash.com/photo-1691230995681-480d86cbc135?auto=format&fit=crop&w=870&q=80";
const PROJECT: PlaneProject = {
    id: "p",
    name: "Test",
    identifier: "TEST",
    description: "Welcome to the Plane Demo Project!",
    cover_image_url: COVER_URL,
};

const preview = (project: Partial<PlaneProject>, instance = INSTANCE) =>
    toProjectPreview(LINK, instance, { ...PROJECT, ...project }, false);

describe("toProjectPreview", () => {
    it("shows the project's name, identifier, description and cover", () => {
        expect(preview({})).toEqual({
            link: LINK,
            showTooltipOnLink: false,
            title: "Test",
            siteName: "Plane · TEST",
            description: "Welcome to the Plane Demo Project!",
            image: { imageFull: COVER_URL, imageThumb: COVER_URL, playable: false },
            bundleMode: "url-only",
        });
    });

    it("shortens a long description", () => {
        const { description } = preview({ description: `${"word ".repeat(100)}end` });
        expect(description).toHaveLength(200);
        expect(description?.endsWith("…")).toBe(true);
    });

    it("has no description when the project has none", () => {
        expect(preview({ description: null }).description).toBeUndefined();
    });

    it.each([
        ["no cover", null],
        ["an empty cover", ""],
        ["a cover that is not HTTPS", "http://cdn.example.com/cover.jpg"],
        ["a cover that is not a URL", "cover.jpg"],
        ["a cover on another host, written without scheme", "//evil.test/cover.jpg"],
    ])("has no image for %s", (_, cover) => {
        expect(preview({ cover_image_url: cover }).image).toBeUndefined();
    });

    it.each([
        ["https://plane.example.com", "https://plane.example.com/api/assets/v2/static/a48c173f/"],
        ["http://plane.vm.test", "http://plane.vm.test/api/assets/v2/static/a48c173f/"],
    ])("loads an uploaded cover from the instance %s", (instance, expected) => {
        expect(preview({ cover_image_url: "/api/assets/v2/static/a48c173f/" }, instance).image).toEqual({
            imageFull: expected,
            imageThumb: expected,
            playable: false,
        });
    });

    it("passes on whether links lack a tooltip", () => {
        expect(toProjectPreview(LINK, INSTANCE, PROJECT, true).showTooltipOnLink).toBe(true);
    });
});
