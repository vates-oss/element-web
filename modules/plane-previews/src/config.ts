/*
Copyright 2026 Vates

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { z } from "zod/mini";

z.config(z.locales.en());

/** The config.json key under which the Plane previews module configuration is stored. */
export const CONFIG_KEY = "io.element.element-web-modules.plane-previews";

/** The OAuth scope requested when the configuration does not set one. */
export const DEFAULT_OAUTH_SCOPE = "read";

const NonEmptyString = z.string().check(z.minLength(1));

const OAuthConfigSchema = z.looseObject({
    instance: z.optional(NonEmptyString),
    client_id: NonEmptyString,
    redirect_uri: NonEmptyString,
    token_exchange_url: NonEmptyString,
    scope: z.optional(NonEmptyString),
});

const ModuleConfigSchema = z.looseObject({
    instances: z.array(NonEmptyString).check(z.minLength(1)),
    auth: z.optional(
        z.looseObject({
            pat: z.optional(z.boolean()),
            oauth: z.optional(OAuthConfigSchema),
        }),
    ),
});

declare module "@element-hq/element-web-module-api" {
    export interface Config {
        [CONFIG_KEY]?: z.input<typeof ModuleConfigSchema>;
    }
}

/** OAuth settings, used by Element Web only. */
export interface PlaneOAuthConfig {
    /** Origin of the Plane instance the OAuth app is registered on: one of the configured instances. */
    instance: string;
    /** Client id of the OAuth app registered in Plane. */
    clientId: string;
    /** Callback page Plane redirects to after consent. */
    redirectUri: string;
    /** Endpoint that holds the client secret and exchanges codes and refresh tokens with Plane. */
    tokenExchangeUrl: string;
    /** Space-separated OAuth scopes. */
    scope: string;
}

/** Validated module configuration. */
export interface PlanePreviewsConfig {
    /** Origins of the Plane instances whose links get a preview, e.g. `https://plane.example.com`. */
    instances: string[];
    /** Whether users may connect with a personal API token. */
    pat: boolean;
    /** OAuth settings, if OAuth is enabled. */
    oauth?: PlaneOAuthConfig;
}

/** Parse a `http(s)` URL, or throw with a message naming the config field. */
function parseHttpUrl(value: string, field: string): URL {
    let url: URL;
    try {
        url = new URL(value);
    } catch {
        throw new Error(`"${field}" is not a valid URL: ${value}`);
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") {
        throw new Error(`"${field}" must be an http or https URL: ${value}`);
    }
    return url;
}

/**
 * Normalise an instance URL to its origin. Plane must be served at the root of its origin, since its
 * links and API paths start right after the host.
 */
function parseInstance(value: string, field = "instances"): string {
    const url = parseHttpUrl(value, field);
    if (url.pathname !== "/" || url.search || url.hash || url.username || url.password) {
        throw new Error(`"${field}" must hold bare origins, like https://plane.example.com: ${value}`);
    }
    return url.origin;
}

/**
 * Parse and validate the Plane previews module configuration.
 * Throws on schema violations, invalid URLs, or when no way to authenticate is enabled.
 */
export function parsePlanePreviewsConfig(value: unknown): PlanePreviewsConfig {
    const result = ModuleConfigSchema.safeParse(value);
    if (!result.success) {
        throw new Error(`Errors in the module configuration for "${CONFIG_KEY}": ${result.error.message}`);
    }

    const { auth } = result.data;
    const instances = [...new Set(result.data.instances.map((value) => parseInstance(value)))];
    const pat = auth?.pat ?? true;

    let oauth: PlaneOAuthConfig | undefined;
    if (auth?.oauth) {
        oauth = {
            instance: parseOAuthInstance(auth.oauth.instance, instances),
            clientId: auth.oauth.client_id,
            redirectUri: parseHttpUrl(auth.oauth.redirect_uri, "auth.oauth.redirect_uri").toString(),
            tokenExchangeUrl: parseHttpUrl(auth.oauth.token_exchange_url, "auth.oauth.token_exchange_url").toString(),
            scope: auth.oauth.scope ?? DEFAULT_OAUTH_SCOPE,
        };
    }

    if (!pat && !oauth) {
        throw new Error(`"${CONFIG_KEY}": enable at least one of "auth.pat" or "auth.oauth"`);
    }

    return { instances, pat, oauth };
}

/**
 * The instance an OAuth app is registered on: an OAuth app only exists on one instance. It may be left out when
 * only one instance is configured.
 */
function parseOAuthInstance(value: string | undefined, instances: string[]): string {
    if (value === undefined) {
        if (instances.length === 1) return instances[0];
        throw new Error(`"auth.oauth.instance" is required when several instances are configured`);
    }
    const instance = parseInstance(value, "auth.oauth.instance");
    if (!instances.includes(instance)) {
        throw new Error(`"auth.oauth.instance" must be one of "instances": ${value}`);
    }
    return instance;
}
