/*
Copyright 2026 Vates

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { Watchable } from "@element-hq/element-web-module-api";

import type { OAuthTokens } from "./OAuthTokens";
import type { AccountState, PersonalTokens } from "./PersonalTokens";
import type { PlaneApiClient } from "./PlaneApiClient";
import type { PlaneCredentialProvider } from "./PlaneCredentialProvider";

/**
 * The user's connection to each Plane instance, with a personal API token or through OAuth. The user has one or
 * the other on an instance; OAuth wins if both were stored.
 */
export class PlaneAccounts implements PlaneCredentialProvider {
    /** Increases on any change of credentials or of their state, for the UI and the previews to update. */
    public readonly changes = new Watchable(0);

    /**
     * @param personal - personal tokens, unless the configuration disables them.
     * @param oauth - OAuth tokens, when the configuration has an OAuth app and the platform can use it.
     */
    public constructor(
        private readonly personal: PersonalTokens | undefined,
        private readonly oauth: OAuthTokens | undefined,
    ) {
        const onChange = (): void => {
            this.changes.value += 1;
        };
        personal?.changes.watch(onChange);
        oauth?.changes.watch(onChange);
    }

    /** Increases each time the user connects or disconnects. */
    public get revision(): number {
        return (this.personal?.revision ?? 0) + (this.oauth?.revision ?? 0);
    }

    public async getAuthHeaders(instance: string): Promise<Record<string, string> | null> {
        if (this.oauth?.has(instance)) return await this.oauth.getAuthHeaders(instance);
        return (await this.personal?.getAuthHeaders(instance)) ?? null;
    }

    /** Whether the user may connect with a personal API token. */
    public get canUsePersonalToken(): boolean {
        return this.personal !== undefined;
    }

    /** Whether the user may connect to an instance with OAuth. */
    public canUseOAuth(instance: string): boolean {
        return this.oauth?.supports(instance) ?? false;
    }

    /** Whether the user has a way to connect to an instance. */
    public canConnect(instance: string): boolean {
        return this.canUsePersonalToken || this.canUseOAuth(instance);
    }

    /** Connect to an instance with a personal API token, which replaces an OAuth connection. */
    public async connectWithToken(instance: string, token: string): Promise<void> {
        if (!this.personal) throw new Error("Personal tokens are disabled");
        await this.personal.setToken(instance, token);
        if (this.oauth?.has(instance)) await this.oauth.setTokens(instance, null);
    }

    /**
     * Connect to an instance with OAuth, which replaces a personal token.
     * @param popup - the window from `PlaneOAuth.openWindow`, opened right from the user's click.
     * @throws as `PlaneOAuth.authorize`.
     */
    public async connectWithOAuth(instance: string, popup: Window, signal?: AbortSignal): Promise<void> {
        if (!this.oauth?.supports(instance)) throw new Error(`OAuth is not configured for ${instance}`);
        await this.oauth.connect(instance, popup, signal);
        if (this.personal?.getToken(instance)) await this.personal.setToken(instance, null);
    }

    /** How the user is connected to an instance, if they are. */
    public getMode(instance: string): "oauth" | "token" | undefined {
        if (this.oauth?.has(instance)) return "oauth";
        return this.personal?.getToken(instance) ? "token" : undefined;
    }

    /** Forget the user's credential for an instance, whichever it is. The previews of the instance stop. */
    public async disconnect(instance: string): Promise<void> {
        if (this.oauth?.has(instance)) await this.oauth.setTokens(instance, null);
        if (this.personal?.getToken(instance)) await this.personal.setToken(instance, null);
    }

    public getState(instance: string): AccountState {
        if (this.oauth?.has(instance)) return this.oauth.getState(instance);
        return this.personal?.getState(instance) ?? "missing";
    }

    /**
     * After Plane answered 401 or 403, find out whether it refused the user's credential itself, which then needs
     * renewing or replacing.
     */
    public async checkRefusal(instance: string, client: PlaneApiClient): Promise<void> {
        if (this.oauth?.has(instance)) {
            await this.oauth.checkRefusal(instance, (headers) => client.getUser(instance, headers));
        } else {
            await this.personal?.checkRefusal(instance, (token) => client.getApiTokenUser(instance, token));
        }
    }
}
