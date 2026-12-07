/*
Copyright 2026 Vates

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

// Script of `plane-oauth-callback.html`, the page Plane redirects to once the user has answered the consent screen.

import { relayOAuthCallback } from "./oauthCallback";

relayOAuthCallback(window);
