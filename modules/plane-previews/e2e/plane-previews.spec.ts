/*
Copyright 2026 Vates

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import type { BrowserContext, Page, Route } from "@playwright/test";
import type {
    StartedHomeserverContainer,
    SynapseContainer,
} from "@element-hq/element-web-playwright-common/lib/testcontainers/index.js";

import { test as base, expect } from "../../playwright/element-web-test.ts";
import { CONFIG_KEY } from "../src/config.ts";

const PLANE = "https://plane.example.test";
const EXCHANGE = "https://auth.example.test/plane/token";
const CALLBACK = "http://localhost:8080/modules/plane-previews/plane-oauth-callback.html";
const LINK = `${PLANE}/acme/browse/TEST-3/`;
const PROJECT_ID = "072f4ec9-6f59-4fe9-83dd-bafb7986ffa6";
const API_TOKEN = "plane_api_valid";
const ACCESS_TOKEN = "oauth_access";
const TITLE = "TEST-3 · Fix the login page";

const WORK_ITEM = {
    id: "d2641062-7b7a-4409-93ec-faa4588407f1",
    name: "Fix the login page",
    sequence_id: 3,
    project: PROJECT_ID,
    priority: "high",
    state: { name: "In review", color: "#f59e0b", group: "started" },
    assignees: [{ display_name: "Alice" }],
};
const PROJECT = { id: PROJECT_ID, name: "Test project", identifier: "TEST" };

/** What a test changes in how Element starts: device settings, e.g. a stored token. */
interface DeviceSettings {
    deviceSettings: Record<string, unknown>;
}

const test = base.extend<DeviceSettings>({
    deviceSettings: [{}, { option: true }],
    config: {
        [CONFIG_KEY]: { instances: [PLANE] },
    },
    labsFlags: ["feature_msc4095_url_preview_bundle"],
    // Element turns every link preview off, the module's too, when the homeserver does not offer previews.
    synapseConfig: async ({ synapseConfig, _homeserver: homeserver }, use) => {
        (homeserver as SynapseContainer)
            .withConfigField("url_preview_enabled", true)
            .withConfigField("url_preview_ip_range_blacklist", ["10.0.0.0/8"]);
        await use(synapseConfig);
    },
    page: async ({ page, context, deviceSettings, moduleDir }, use) => {
        await mockPlane(context);
        await serveCallbackPage(context, moduleDir);
        // The homeserver cannot reach Plane: its own preview of the link is never what the test looks for.
        await context.route(/\/_matrix\/(client\/v1\/media|media\/v3)\/preview_url/, (route) =>
            route.fulfill({ status: 404, json: { errcode: "M_NOT_FOUND" } }),
        );
        // Set the device settings once, before Element starts, and leave later changes alone.
        await page.addInitScript(
            (settings) => {
                if (window.sessionStorage.getItem("planeTestSettings")) return;
                window.sessionStorage.setItem("planeTestSettings", "1");
                window.localStorage.setItem("mx_local_settings", JSON.stringify(settings));
            },
            { composerUrlPreviewCollapsed: false, ...deviceSettings },
        );
        await use(page);
    },
});

/** The answer headers Plane gives Element's origin, as with `CORS_ALLOWED_ORIGINS`. */
const CORS = {
    "Access-Control-Allow-Origin": "http://localhost:8080",
    "Access-Control-Allow-Headers": "X-API-Key, Authorization, Content-Type",
    "Access-Control-Allow-Methods": "GET, POST",
};

/** A Plane instance with one work item, which accepts the personal token and the OAuth access token. */
async function mockPlane(context: BrowserContext): Promise<void> {
    await context.route(`${PLANE}/api/v1/**`, async (route: Route) => {
        const request = route.request();
        if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers: CORS });

        const headers = await request.allHeaders();
        const authorised = headers["x-api-key"] === API_TOKEN || headers["authorization"] === `Bearer ${ACCESS_TOKEN}`;
        if (!authorised) return route.fulfill({ status: 403, headers: CORS, json: { error: "Invalid token" } });

        const path = new URL(request.url()).pathname;
        if (path === "/api/v1/users/me/")
            return route.fulfill({ headers: CORS, json: { id: "u", display_name: "Alice" } });
        if (path === "/api/v1/workspaces/acme/work-items/TEST-3/")
            return route.fulfill({ headers: CORS, json: WORK_ITEM });
        if (path === `/api/v1/workspaces/acme/projects/${PROJECT_ID}/`) {
            return route.fulfill({ headers: CORS, json: PROJECT });
        }
        return route.fulfill({ status: 404, headers: CORS, json: { error: "Not found" } });
    });

    // The consent screen: the user consents at once, and Plane sends the window on to the callback page. A script
    // does it rather than a redirect, because the routes do not see where a redirect they fulfilled leads.
    await context.route(`${PLANE}/auth/o/authorize-app/**`, async (route) => {
        const params = new URL(route.request().url()).searchParams;
        const callback = new URL(params.get("redirect_uri")!);
        callback.search = new URLSearchParams({ code: "the-code", state: params.get("state")! }).toString();
        await route.fulfill({
            contentType: "text/html",
            body: `<script>location.replace(${JSON.stringify(callback.toString())})</script>`,
        });
    });

    // The token exchange endpoint, standing for the example one.
    await context.route(EXCHANGE, async (route) => {
        const request = route.request();
        const cors = { "Access-Control-Allow-Origin": "http://localhost:8080" };
        if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers: cors });
        const params = new URLSearchParams(request.postData() ?? "");
        if (params.get("grant_type") !== "authorization_code" || params.get("code") !== "the-code") {
            return route.fulfill({ status: 400, headers: cors, json: { error: "invalid_grant" } });
        }
        await route.fulfill({
            headers: cors,
            json: { access_token: ACCESS_TOKEN, refresh_token: "oauth_refresh", expires_in: 36000 },
        });
    });
}

/** Serve the module's OAuth callback page where the configuration says, as a deployment would. */
async function serveCallbackPage(context: BrowserContext, moduleDir: string): Promise<void> {
    await context.route(`${CALLBACK}*`, (route) =>
        route.fulfill({ path: `${moduleDir}/lib/plane-oauth-callback.html`, contentType: "text/html" }),
    );
    await context.route(CALLBACK.replace(/\.html$/, ".js"), (route) =>
        route.fulfill({ path: `${moduleDir}/lib/plane-oauth-callback.js`, contentType: "text/javascript" }),
    );
}

/** Create an unencrypted room, open it, and send the link to the work item from the composer. */
async function sendLink(
    page: Page,
    homeserver: StartedHomeserverContainer,
    user: { accessToken: string },
): Promise<string> {
    const { room_id: roomId } = await homeserver.csApi.request<{ room_id: string }>(
        "POST",
        "/v3/createRoom",
        user.accessToken,
        { name: "Plane room", preset: "private_chat" },
    );
    await page.goto(`/#/room/${roomId}`);
    const composer = page.getByRole("textbox", { name: "Send an unencrypted message…" });
    await composer.pressSequentially(`Look at ${LINK}`);
    return roomId;
}

/**
 * Create an unencrypted room, open it, and post the link to the work item through the API, without a bundled
 * preview, as another client would.
 */
async function postLink(
    page: Page,
    homeserver: StartedHomeserverContainer,
    user: { accessToken: string },
): Promise<void> {
    const { room_id: roomId } = await homeserver.csApi.request<{ room_id: string }>(
        "POST",
        "/v3/createRoom",
        user.accessToken,
        { name: "Plane room", preset: "private_chat" },
    );
    await homeserver.csApi.request(
        "PUT",
        `/v3/rooms/${encodeURIComponent(roomId)}/send/m.room.message/${Date.now()}`,
        user.accessToken,
        { msgtype: "m.text", body: `Look at ${LINK}` },
    );
    await page.goto(`/#/room/${roomId}`);
}

/** The room's timeline. */
const lastMessage = (page: Page) => page.getByRole("main");

test.describe("Plane previews with a personal token", () => {
    test.use({
        displayName: "Alice",
        deviceSettings: { "module.planePreviews.apiTokens": JSON.stringify({ [PLANE]: API_TOKEN }) },
    });

    test("previews the work item in the composer and the timeline, and sends only its URL", async ({
        page,
        homeserver,
        user,
    }) => {
        const roomId = await sendLink(page, homeserver, user);

        const composer = page.getByRole("region", { name: "Message composer" });
        await expect(composer.getByText(TITLE)).toBeVisible();
        await page.getByRole("textbox", { name: "Send an unencrypted message…" }).press("Enter");

        await expect(lastMessage(page).getByText(TITLE)).toBeVisible();
        await expect(lastMessage(page).getByText("In review · High priority · Assigned to Alice")).toBeVisible();
        await expect(lastMessage(page).getByRole("button", { name: /Connect your Plane account/ })).toBeHidden();

        // The event carries the link only: every viewer builds the preview with their own access.
        const { chunk } = await homeserver.csApi.request<{
            chunk: { type: string; content: Record<string, unknown> }[];
        }>("GET", `/v3/rooms/${encodeURIComponent(roomId)}/messages?dir=b&limit=10`, user.accessToken);
        const message = chunk.find((event) => event.type === "m.room.message");
        expect(message?.content["m.url_previews"]).toEqual([{ "matrix:matched_url": LINK }]);
    });
});

test.describe("Plane previews without a credential", () => {
    test.use({ displayName: "Alice" });

    test("shows no Plane data, and connects with a personal token from the invitation", async ({
        page,
        homeserver,
        user,
    }) => {
        await postLink(page, homeserver, user);

        const invitation = lastMessage(page).getByRole("button", {
            name: "Connect your Plane account on plane.example.test to preview this link",
        });
        await expect(invitation).toBeVisible();
        await expect(lastMessage(page).getByText(TITLE)).toBeHidden();

        await invitation.click();
        const dialog = page.getByRole("dialog", { name: "Connect your Plane account" });
        // Without an OAuth app, only the personal token is offered.
        await expect(dialog.getByRole("button", { name: "Connect with Plane" })).toBeHidden();

        await dialog.getByLabel("Personal access token").fill("plane_api_wrong");
        await dialog.getByRole("button", { name: "Connect", exact: true }).click();
        await expect(dialog.getByText("Plane refused this token.")).toBeVisible();

        await dialog.getByLabel("Personal access token").fill(API_TOKEN);
        await dialog.getByRole("button", { name: "Connect", exact: true }).click();
        await expect(dialog).toBeHidden();

        await expect(lastMessage(page).getByText(TITLE)).toBeVisible();
        await expect(invitation).toBeHidden();
    });
});

test.describe("Plane previews with OAuth", () => {
    test.use({
        displayName: "Alice",
        config: {
            [CONFIG_KEY]: {
                instances: [PLANE],
                auth: {
                    pat: true,
                    // A path, taken on Element's origin: CALLBACK.
                    oauth: {
                        client_id: "client",
                        redirect_uri: new URL(CALLBACK).pathname,
                        token_exchange_url: EXCHANGE,
                    },
                },
            },
        },
    });

    test("connects through Plane's consent screen in a window", async ({ page, context, homeserver, user }) => {
        await postLink(page, homeserver, user);

        await lastMessage(page)
            .getByRole("button", { name: "Connect your Plane account on plane.example.test to preview this link" })
            .click();
        const dialog = page.getByRole("dialog", { name: "Connect your Plane account" });
        await expect(dialog.getByText("Or use a personal access token")).toBeVisible();

        const popupOpened = context.waitForEvent("page");
        await dialog.getByRole("button", { name: "Connect with Plane" }).click();
        const popup = await popupOpened;
        // The callback page passes Plane's answer on to Element, then closes the window.
        await popup.waitForEvent("close");
        await expect(dialog).toBeHidden();

        await expect(lastMessage(page).getByText(TITLE)).toBeVisible();
        const stored = await page.evaluate(() => JSON.parse(window.localStorage.getItem("mx_local_settings") ?? "{}"));
        expect(JSON.parse(stored["module.planePreviews.oauthTokens"])).toEqual({
            [PLANE]: { accessToken: ACCESS_TOKEN, refreshToken: "oauth_refresh", expiresAt: expect.any(Number) },
        });

        // The account, from the message, tells how the user is connected and lets them disconnect. The ways to
        // connect only show again once they did.
        await lastMessage(page).getByText("Look at").hover();
        await lastMessage(page).getByRole("button", { name: "Plane account (plane.example.test)" }).click();
        const account = page.getByRole("dialog", { name: "Your Plane account" });
        await expect(account.getByText("Connected to plane.example.test through Plane's authorization.")).toBeVisible();
        await expect(account.getByRole("button", { name: "Connect with Plane" })).toBeHidden();
        await account.getByRole("button", { name: "Disconnect" }).click();
        await expect(account.getByRole("button", { name: "Connect with Plane" })).toBeVisible();
        await account.getByRole("button", { name: "Cancel" }).click();
        await expect(account).toBeHidden();

        await expect(lastMessage(page).getByText(TITLE)).toBeHidden();
        await expect(
            lastMessage(page).getByRole("button", {
                name: "Connect your Plane account on plane.example.test to preview this link",
            }),
        ).toBeVisible();
    });
});
