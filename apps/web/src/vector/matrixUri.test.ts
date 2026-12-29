/*
Copyright 2026 Vates

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

// @vitest-environment happy-dom

import { describe, it, expect, vi } from "vitest";

import { getMatrixUriFromLocation, getMatrixUriHandlerUrl, matrixUriToHash } from "./matrixUri";

describe("matrixUri", () => {
    it.each([
        "matrix:r/room:example.org",
        "matrix:roomid/room:example.org/e/event?via=one.example.org&via=two.example.org",
        "matrix:u/user:example.org?action=chat",
    ])("reads %s back from the URL the browser opens for it", (uri) => {
        const handlerUrl = getMatrixUriHandlerUrl(new URL("https://example.org/app/?foo=bar#/home"));
        expect(handlerUrl).toBe("https://example.org/app/#/matrix-uri?uri=%s");

        const opened = new URL(handlerUrl.replace("%s", encodeURIComponent(uri)));
        expect(getMatrixUriFromLocation(opened)).toBe(uri);
    });

    it("does not read a link from other screens", () => {
        expect(getMatrixUriFromLocation(new URL("https://example.org/#/room/!a:b?uri=matrix:r/a:b"))).toBeUndefined();
        expect(getMatrixUriFromLocation(new URL("https://example.org/"))).toBeUndefined();
    });

    it("reads an empty link when it is missing", () => {
        expect(getMatrixUriFromLocation(new URL("https://example.org/#/matrix-uri"))).toBe("");
    });

    it.each([
        ["matrix:r/room:example.org", "#/room/#room:example.org"],
        ["matrix:roomid/room:example.org?via=one.org&via=two.org", "#/room/!room:example.org?via=one.org&via=two.org"],
        ["matrix:roomid/room:example.org/e/event", "#/room/!room:example.org/$event"],
        ["matrix:u/user:example.org", "#/user/@user:example.org"],
    ])("converts %s to %s", (uri, hash) => {
        expect(matrixUriToHash(uri)).toBe(hash);
    });

    it("converts links before the config is loaded, as when the app starts", async () => {
        vi.resetModules();
        const { matrixUriToHash } = await import("./matrixUri");
        expect(matrixUriToHash("matrix:r/room:example.org")).toBe("#/room/#room:example.org");
    });

    it.each([
        "",
        "matrix:",
        "matrix:u",
        "matrix:u/",
        "matrix:r/room:example.org/x/y",
        "matrix:x/room:example.org",
        "https://matrix.to/#/#room:example.org",
        "javascript:alert(1)",
    ])("rejects '%s'", (uri) => {
        expect(matrixUriToHash(uri)).toBeUndefined();
    });
});
