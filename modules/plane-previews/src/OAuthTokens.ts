/*
Copyright 2026 Vates

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { Level, type SettingsApi, Watchable } from "@element-hq/element-web-module-api";

import { PlaneApiError } from "./PlaneApiError";
import type { PlaneCredentialProvider } from "./PlaneCredentialProvider";
import { type OAuthTokenSet, type PlaneOAuth, TokenExchangeError } from "./PlaneOAuth";
import type { AccountState } from "./PersonalTokens";

/** Renew the access token this long before it expires, so that a request never goes out with an expired one. */
const REFRESH_MARGIN_MS = 60_000;
/** How long an access token Plane accepted is trusted before a refusal leads to checking it again. */
const RECHECK_AFTER_MS = 15 * 60_000;

/** Setting holding the OAuth tokens, as JSON mapping each instance origin to its {@link OAuthTokenSet}. */
export const OAUTH_TOKENS_SETTING = "module.planePreviews.oauthTokens";

declare module "@element-hq/element-web-module-api" {
    interface ModuleSettingValues {
        "module.planePreviews.oauthTokens": string | null;
    }
}

/**
 * The tokens the user got by connecting with OAuth, one set per Plane instance, renewed silently through the token
 * exchange endpoint of the instance's OAuth app. They are stored at device level, like personal tokens.
 */
export class OAuthTokens implements PlaneCredentialProvider {
    /** Increases on any change of tokens or of their state, for the UI and the previews to update. */
    public readonly changes = new Watchable(0);

    private readonly setting: Watchable<string | null>;
    private tokens: Record<string, OAuthTokenSet>;
    private readonly rejected = new Set<string>();
    /** Renewals under way, shared by the requests that wait for them. */
    private readonly refreshing = new Map<string, Promise<OAuthTokenSet | null>>();
    /** Last check of each instance's access token: which token, and when. */
    private readonly checked = new Map<string, { token: string; at: number }>();
    private tokensRevision = 0;
    /** The OAuth app of each instance that has one. */
    private readonly apps: Map<string, PlaneOAuth>;

    /**
     * @param settings - the settings API, with the module's settings registered.
     * @param apps - the OAuth apps, each registered on a different instance.
     */
    public constructor(
        private readonly settings: SettingsApi,
        apps: PlaneOAuth[],
    ) {
        this.apps = new Map(apps.map((app) => [app.instance, app]));
        this.setting = settings.getValueWatchable(OAUTH_TOKENS_SETTING);
        this.tokens = parseTokens(this.setting.value);
        // Also catches changes made in another tab, renewals included.
        this.setting.watch((value) => this.update(parseTokens(value)));
    }

    /** Increases each time the user connects or disconnects, but not on a renewal or a rejection. */
    public get revision(): number {
        return this.tokensRevision;
    }

    /** Whether the user can connect to an instance with OAuth: the OAuth app is registered on it. */
    public supports(instance: string): boolean {
        return this.apps.has(instance);
    }

    /**
     * Connect to an instance with OAuth: send the user to Plane's consent screen in the given window, then save the
     * tokens.
     * @param popup - the window from `PlaneOAuth.openWindow`.
     * @throws as `PlaneOAuth.authorize`, or if the instance has no OAuth app.
     */
    public async connect(instance: string, popup: Window, signal?: AbortSignal): Promise<void> {
        const app = this.apps.get(instance);
        if (!app) throw new Error(`OAuth is not configured for ${instance}`);
        const tokens = await app.authorize(popup, signal);
        await this.setTokens(instance, tokens);
    }

    /** Whether the user connected to an instance with OAuth, whatever the state of the connection. */
    public has(instance: string): boolean {
        return instance in this.tokens;
    }

    public getState(instance: string): AccountState {
        if (!this.tokens[instance]) return "missing";
        return this.rejected.has(instance) ? "rejected" : "connected";
    }

    /**
     * The Bearer header of the access token, renewed first if it expires soon.
     * @returns null without tokens, or when Plane no longer accepts the refresh token.
     * @throws if the renewal is needed but the token exchange endpoint cannot be reached.
     */
    public async getAuthHeaders(instance: string): Promise<Record<string, string> | null> {
        let tokens: OAuthTokenSet | null | undefined = this.tokens[instance];
        if (!tokens || this.rejected.has(instance)) return null;
        if (tokens.expiresAt - REFRESH_MARGIN_MS <= Date.now()) tokens = await this.refresh(instance);
        return tokens && bearer(tokens);
    }

    /** Save the tokens for an instance, or remove them with null. */
    public async setTokens(instance: string, tokens: OAuthTokenSet | null): Promise<void> {
        const all = { ...this.tokens };
        if (tokens) all[instance] = tokens;
        else delete all[instance];
        await this.save(all);
    }

    /**
     * After Plane answered 401 or 403, find out whether it refused the access token itself, and renew it then.
     * When Plane no longer accepts the refresh token either, the account state turns to "rejected".
     * An access token is checked at most once every 15 minutes.
     * @param getUser - asks Plane for the user the headers authenticate; throws a {@link PlaneApiError} on refusal.
     */
    public async checkRefusal(
        instance: string,
        getUser: (headers: Record<string, string>) => Promise<unknown>,
    ): Promise<void> {
        const tokens = this.tokens[instance];
        if (!tokens || this.rejected.has(instance)) return;
        const last = this.checked.get(instance);
        if (last?.token === tokens.accessToken && Date.now() - last.at < RECHECK_AFTER_MS) return;

        this.checked.set(instance, { token: tokens.accessToken, at: Date.now() });
        try {
            await getUser(bearer(tokens));
        } catch (error) {
            if (error instanceof PlaneApiError && (error.status === 401 || error.status === 403)) {
                // E.g. revoked: a renewal tells whether the connection itself still holds.
                await this.refresh(instance).catch(() => {});
            } else {
                // No answer about the token: check again on the next refusal.
                this.checked.delete(instance);
            }
        }
    }

    /** Renew the tokens of an instance; requests at the same time share one renewal. */
    private refresh(instance: string): Promise<OAuthTokenSet | null> {
        let renewal = this.refreshing.get(instance);
        if (!renewal) {
            renewal = this.renew(instance).finally(() => this.refreshing.delete(instance));
            this.refreshing.set(instance, renewal);
        }
        return renewal;
    }

    private async renew(instance: string): Promise<OAuthTokenSet | null> {
        const used = this.tokens[instance];
        if (!used) return null;
        const app = this.apps.get(instance);
        if (!app) {
            // Its OAuth app left the configuration: nothing can renew these tokens any more.
            this.reject(instance);
            return null;
        }
        try {
            const tokens = await app.refresh(used.refreshToken);
            // The user may have disconnected or connected again meanwhile.
            if (this.tokens[instance] === used) await this.save({ ...this.tokens, [instance]: tokens });
            return tokens;
        } catch (error) {
            if (!(error instanceof TokenExchangeError) || !error.isInvalidGrant) throw error;
            // Another tab may have renewed the tokens with this refresh token first, which used it up.
            const current = this.tokens[instance];
            if (current && current !== used) return current;
            if (current) this.reject(instance);
            return null;
        }
    }

    /** Turn the account of an instance to "rejected", until the user connects again. */
    private reject(instance: string): void {
        this.rejected.add(instance);
        this.changes.value += 1;
    }

    private async save(tokens: Record<string, OAuthTokenSet>): Promise<void> {
        await this.settings.setValue(OAUTH_TOKENS_SETTING, null, Level.DEVICE, JSON.stringify(tokens));
        // The setting watcher may run later: apply the change now, so the next request uses it.
        this.update(tokens);
    }

    private update(tokens: Record<string, OAuthTokenSet>): void {
        const instances = new Set([...Object.keys(tokens), ...Object.keys(this.tokens)]);
        let connected = false;
        let renewed = false;
        for (const instance of instances) {
            const before = this.tokens[instance];
            const after = tokens[instance];
            if (!before !== !after) connected = true;
            else if (before && after && before.accessToken !== after.accessToken) renewed = true;
            if (!before !== !after || (before && after && before.refreshToken !== after.refreshToken)) {
                // New tokens, from this tab or another one: the earlier rejection no longer holds.
                if (this.rejected.delete(instance)) renewed = true;
            }
        }
        // Keep the objects of unchanged instances, which renewals compare to see whether another tab renewed.
        this.tokens = Object.fromEntries(
            Object.entries(tokens).map(([instance, set]) => [
                instance,
                sameTokens(set, this.tokens[instance]) ? this.tokens[instance] : set,
            ]),
        );
        if (connected) this.tokensRevision += 1;
        if (connected || renewed) this.changes.value += 1;
    }
}

function bearer(tokens: OAuthTokenSet): Record<string, string> {
    return { Authorization: `Bearer ${tokens.accessToken}` };
}

function sameTokens(a: OAuthTokenSet, b: OAuthTokenSet | undefined): boolean {
    return !!b && a.accessToken === b.accessToken && a.refreshToken === b.refreshToken && a.expiresAt === b.expiresAt;
}

/** Read the setting, ignoring anything that is not a well-formed token set. */
function parseTokens(value: string | null): Record<string, OAuthTokenSet> {
    if (!value) return {};
    try {
        const parsed: unknown = JSON.parse(value);
        if (!parsed || typeof parsed !== "object") return {};
        return Object.fromEntries(Object.entries(parsed).filter((entry) => isTokenSet(entry[1])));
    } catch {
        return {};
    }
}

function isTokenSet(value: unknown): value is OAuthTokenSet {
    if (!value || typeof value !== "object") return false;
    const set = value as Record<string, unknown>;
    return (
        typeof set.accessToken === "string" && typeof set.refreshToken === "string" && typeof set.expiresAt === "number"
    );
}
