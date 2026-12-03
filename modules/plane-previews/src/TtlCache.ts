/*
Copyright 2026 Vates

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

interface Entry<T> {
    expiresAt: number;
    value: Promise<T>;
}

/**
 * In-memory cache of asynchronous values, which also shares a load that is still running between callers.
 * A load that fails is dropped, so the next call tries again.
 */
export class TtlCache<T> {
    private readonly entries = new Map<string, Entry<T>>();

    /**
     * @param ttlMs - how long a value is kept, counted from the start of its load; a function to choose it
     *   from the loaded value.
     * @param maxEntries - how many values are kept at most; the oldest go first.
     */
    public constructor(
        private readonly ttlMs: number | ((value: T) => number),
        private readonly maxEntries: number,
    ) {}

    /**
     * Get the value for a key, loading it if it is missing or expired.
     */
    public get(key: string, load: () => Promise<T>): Promise<T> {
        const now = Date.now();
        const cached = this.entries.get(key);
        if (cached && cached.expiresAt > now) return cached.value;

        // Delete before setting, so that the key moves to the end of the eviction order.
        this.entries.delete(key);
        // A running load does not expire: callers share it until it ends.
        const entry: Entry<T> = { expiresAt: Infinity, value: load() };
        this.entries.set(key, entry);
        entry.value.then(
            (value) => {
                entry.expiresAt = now + (typeof this.ttlMs === "number" ? this.ttlMs : this.ttlMs(value));
            },
            () => {
                if (this.entries.get(key) === entry) this.entries.delete(key);
            },
        );

        for (const oldestKey of this.entries.keys()) {
            if (this.entries.size <= this.maxEntries) break;
            this.entries.delete(oldestKey);
        }
        return entry.value;
    }

    /** Forget every value, e.g. when the user's credentials change. */
    public clear(): void {
        this.entries.clear();
    }
}
