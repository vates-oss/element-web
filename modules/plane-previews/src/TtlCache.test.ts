/*
Copyright 2026 Vates

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { TtlCache } from "./TtlCache";

describe("TtlCache", () => {
    beforeEach(() => {
        vi.useFakeTimers();
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it("keeps a value until it expires", async () => {
        const cache = new TtlCache<number>(1000, 10);
        const load = vi.fn().mockResolvedValueOnce(1).mockResolvedValueOnce(2);

        await expect(cache.get("a", load)).resolves.toBe(1);
        vi.advanceTimersByTime(999);
        await expect(cache.get("a", load)).resolves.toBe(1);
        vi.advanceTimersByTime(1);
        await expect(cache.get("a", load)).resolves.toBe(2);
        expect(load).toHaveBeenCalledTimes(2);
    });

    it("can keep each value for its own time", async () => {
        const cache = new TtlCache<number>((value) => value * 1000, 10);
        const load = vi.fn(async () => 2);

        await cache.get("a", load);
        vi.advanceTimersByTime(1999);
        await cache.get("a", load);
        expect(load).toHaveBeenCalledTimes(1);
        vi.advanceTimersByTime(1);
        await cache.get("a", load);
        expect(load).toHaveBeenCalledTimes(2);
    });

    it("shares a load that is still running", async () => {
        const cache = new TtlCache<number>(1000, 10);
        let resolve!: (value: number) => void;
        const load = vi.fn(() => new Promise<number>((r) => (resolve = r)));

        const first = cache.get("a", load);
        const second = cache.get("a", load);
        resolve(1);

        await expect(first).resolves.toBe(1);
        await expect(second).resolves.toBe(1);
        expect(load).toHaveBeenCalledTimes(1);
    });

    it("loads again after a failed load", async () => {
        const cache = new TtlCache<number>(1000, 10);
        const load = vi.fn().mockRejectedValueOnce(new Error("down")).mockResolvedValueOnce(2);

        await expect(cache.get("a", load)).rejects.toThrow("down");
        await expect(cache.get("a", load)).resolves.toBe(2);
    });

    it("drops the oldest values beyond its size", async () => {
        const cache = new TtlCache<string>(1000, 2);
        const load = vi.fn(async () => "value");

        await cache.get("a", load);
        await cache.get("b", load);
        await cache.get("c", load);
        expect(load).toHaveBeenCalledTimes(3);

        await cache.get("b", load);
        await cache.get("c", load);
        expect(load).toHaveBeenCalledTimes(3);
        await cache.get("a", load);
        expect(load).toHaveBeenCalledTimes(4);
    });

    it("forgets everything on clear", async () => {
        const cache = new TtlCache<number>(1000, 10);
        const load = vi.fn(async () => 1);

        await cache.get("a", load);
        cache.clear();
        await cache.get("a", load);
        expect(load).toHaveBeenCalledTimes(2);
    });
});
