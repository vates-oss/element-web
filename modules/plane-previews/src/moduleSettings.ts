/*
Copyright 2026 Vates

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { Level, type SettingsApi } from "@element-hq/element-web-module-api";

import { OAUTH_TOKENS_SETTING } from "./OAuthTokens";
import { API_TOKENS_SETTING } from "./PersonalTokens";

/**
 * Register the module's settings, which the settings API takes all in one call. They hold credentials, so they
 * stay on the device: never in account data, which the homeserver keeps unencrypted.
 */
export function registerModuleSettings(settings: SettingsApi): void {
    settings.registerSettings({
        [API_TOKENS_SETTING]: { default: null, supportedLevels: [Level.DEVICE] },
        [OAUTH_TOKENS_SETTING]: { default: null, supportedLevels: [Level.DEVICE] },
    });
}
