/*
Copyright 2026 Vates

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { Level, type SettingsApi, Watchable } from "@element-hq/element-web-module-api";

import { PlaneApiError } from "./PlaneApiError";
import type { PlaneCredentialProvider } from "./PlaneCredentialProvider";

/** How long a token Plane accepted is trusted before a refusal leads to checking it again. */
const RECHECK_AFTER_MS = 15 * 60_000;

/** Setting holding the personal API tokens, as JSON mapping each instance origin to its token. */
export const API_TOKENS_SETTING = "module.planePreviews.apiTokens";

declare module "@element-hq/element-web-module-api" {
    interface ModuleSettingValues {
        "module.planePreviews.apiTokens": string | null;
    }
}

/**
 * Whether the user can use an instance:
 * - missing: no token for it;
 * - connected: a token Plane has not refused;
 * - rejected: Plane refused the token, e.g. it expired or was revoked.
 */
export type AccountState = "missing" | "connected" | "rejected";

/**
 * The user's personal API tokens, one per Plane instance.
 * They are stored at device level: never in account data, which the homeserver keeps unencrypted.
 */
export class PersonalTokens implements PlaneCredentialProvider {
    /** Increases on any change of tokens or of their state, for the UI to update. */
    public readonly changes = new Watchable(0);

    private readonly setting: Watchable<string | null>;
    private tokens: Record<string, string>;
    private readonly rejected = new Set<string>();
    /** Last check of each instance's token: which token, and when. */
    private readonly checked = new Map<string, { token: string; at: number }>();
    private tokensRevision = 0;

    public constructor(private readonly settings: SettingsApi) {
        settings.registerSettings({ [API_TOKENS_SETTING]: { default: null, supportedLevels: [Level.DEVICE] } });
        this.setting = settings.getValueWatchable(API_TOKENS_SETTING);
        this.tokens = parseTokens(this.setting.value);
        // Also catches changes made in another tab.
        this.setting.watch((value) => this.update(parseTokens(value)));
    }

    /**
     * Increases each time a token is added, replaced or removed, but not when a token is rejected.
     */
    public get revision(): number {
        return this.tokensRevision;
    }

    public async getAuthHeaders(instance: string): Promise<Record<string, string> | null> {
        const token = this.tokens[instance];
        return token ? { "X-API-Key": token } : null;
    }

    /** The token for an instance, if any. */
    public getToken(instance: string): string | undefined {
        return this.tokens[instance];
    }

    public getState(instance: string): AccountState {
        if (!this.tokens[instance]) return "missing";
        return this.rejected.has(instance) ? "rejected" : "connected";
    }

    /**
     * Save the token for an instance, or remove it with null.
     */
    public async setToken(instance: string, token: string | null): Promise<void> {
        const tokens = { ...this.tokens };
        if (token) tokens[instance] = token;
        else delete tokens[instance];

        await this.settings.setValue(API_TOKENS_SETTING, null, Level.DEVICE, JSON.stringify(tokens));
        // The setting watcher may run later: apply the change now, so the next request uses it.
        this.update(tokens);
    }

    /**
     * After Plane answered 401 or 403, find out whether it refused the token itself (expired or revoked) or
     * only the work item, which the user cannot see. A refused token turns the account state to "rejected".
     * A token is checked at most once every 15 minutes.
     * @param getUser - asks Plane for the user a token belongs to; throws a {@link PlaneApiError} on refusal.
     */
    public async checkRefusal(instance: string, getUser: (token: string) => Promise<unknown>): Promise<void> {
        const token = this.tokens[instance];
        if (!token || this.rejected.has(instance)) return;
        const last = this.checked.get(instance);
        if (last?.token === token && Date.now() - last.at < RECHECK_AFTER_MS) return;

        this.checked.set(instance, { token, at: Date.now() });
        try {
            await getUser(token);
        } catch (error) {
            if (error instanceof PlaneApiError && (error.status === 401 || error.status === 403)) {
                // The token may have been replaced while Plane answered.
                if (this.tokens[instance] === token) {
                    this.rejected.add(instance);
                    this.changes.value += 1;
                }
            } else {
                // No answer about the token: check again on the next refusal.
                this.checked.delete(instance);
            }
        }
    }

    private update(tokens: Record<string, string>): void {
        if (sameTokens(tokens, this.tokens)) return;
        for (const instance of this.rejected) {
            if (tokens[instance] !== this.tokens[instance]) this.rejected.delete(instance);
        }
        this.tokens = tokens;
        this.tokensRevision += 1;
        this.changes.value += 1;
    }
}

/** Read the setting, ignoring anything that is not a map of strings. */
function parseTokens(value: string | null): Record<string, string> {
    if (!value) return {};
    try {
        const parsed: unknown = JSON.parse(value);
        if (!parsed || typeof parsed !== "object") return {};
        return Object.fromEntries(
            Object.entries(parsed).filter((entry): entry is [string, string] => typeof entry[1] === "string"),
        );
    } catch {
        return {};
    }
}

function sameTokens(a: Record<string, string>, b: Record<string, string>): boolean {
    const keys = Object.keys(a);
    return keys.length === Object.keys(b).length && keys.every((key) => a[key] === b[key]);
}
