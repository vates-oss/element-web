/*
Copyright 2026 Vates

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
    type Api,
    type CustomMessageRenderFunction,
    type MatrixEvent,
    type UrlPreviewHandler,
    Watchable,
} from "@element-hq/element-web-module-api";

import PlanePreviewsModule from "./PlanePreviewsModule";
import { PlaneTokenDialog } from "./PlaneTokenDialog";

const INSTANCE = "https://plane.example.com";
const LINK = `${INSTANCE}/acme/browse/TEST-3/`;
const OAUTH = {
    client_id: "client",
    redirect_uri: "https://element.example.com/modules/plane-previews/plane-oauth-callback.html",
    token_exchange_url: "https://auth.example.com/plane/token",
};

const createApi = (config: unknown, storedTokens: string | null = null) => {
    const registerPreviewHandler = vi.fn<(regex: RegExp, handler: UrlPreviewHandler) => void>();
    const registerMessageRenderer =
        vi.fn<(filter: (event: MatrixEvent) => boolean, renderer: CustomMessageRenderFunction) => void>();
    const registerLanguage = vi.fn();
    const openDialog = vi.fn();
    const registerSettings = vi.fn();
    const api = {
        config: { get: () => config },
        urlPreviews: { registerPreviewHandler },
        i18n: { namespaced: () => ({ registerLanguage, translate: (key: string) => key }) },
        settings: {
            registerSettings,
            getValueWatchable: () => new Watchable(storedTokens),
            setValue: vi.fn(),
        },
        customComponents: { registerMessageRenderer },
        openDialog,
    } as unknown as Api;
    return { api, registerPreviewHandler, registerMessageRenderer, registerLanguage, openDialog, registerSettings };
};

const message = (body: string, type = "m.room.message"): MatrixEvent =>
    ({ type, content: { msgtype: "m.text", body } }) as unknown as MatrixEvent;

describe("PlanePreviewsModule", () => {
    let fetchMock: ReturnType<typeof vi.fn>;

    beforeEach(() => {
        fetchMock = vi.fn();
        vi.stubGlobal("fetch", fetchMock);
    });

    afterEach(() => {
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
    });

    it("does nothing when no config is present", async () => {
        vi.spyOn(console, "debug").mockImplementation(() => {});
        const { api, registerPreviewHandler, registerMessageRenderer } = createApi(undefined);

        await new PlanePreviewsModule(api).load();

        expect(registerPreviewHandler).not.toHaveBeenCalled();
        expect(registerMessageRenderer).not.toHaveBeenCalled();
    });

    it("does not register a handler when the config is invalid", async () => {
        const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
        const { api, registerPreviewHandler } = createApi({ instances: [] });

        await new PlanePreviewsModule(api).load();

        expect(registerPreviewHandler).not.toHaveBeenCalled();
        expect(consoleError).toHaveBeenCalled();
    });

    it("registers its translations and a handler for work item links on the configured instances", async () => {
        vi.spyOn(console, "debug").mockImplementation(() => {});
        const { api, registerPreviewHandler, registerLanguage } = createApi({ instances: [INSTANCE] });

        await new PlanePreviewsModule(api).load();

        expect(registerLanguage).toHaveBeenCalledWith(
            "en",
            expect.objectContaining({ priority_high: "High priority" }),
        );
        expect(registerPreviewHandler).toHaveBeenCalledTimes(1);
        const [regex, handler] = registerPreviewHandler.mock.calls[0];
        expect(regex.test(LINK)).toBe(true);
        expect(regex.test("https://example.com/acme/browse/TEST-3/")).toBe(false);
        // Without a token, every link keeps its usual preview and Plane is not called.
        await expect(handler(LINK)).resolves.toBeNull();
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it("sends the stored token to Plane", async () => {
        vi.spyOn(console, "warn").mockImplementation(() => {});
        fetchMock.mockResolvedValue(new Response("{}", { status: 500 }));
        const { api, registerPreviewHandler } = createApi(
            { instances: [INSTANCE] },
            JSON.stringify({ [INSTANCE]: "plane_api_a" }),
        );

        await new PlanePreviewsModule(api).load();
        const [, handler] = registerPreviewHandler.mock.calls[0];
        await handler(LINK);

        expect(fetchMock).toHaveBeenCalledWith(
            expect.stringContaining(`${INSTANCE}/api/v1/`),
            expect.objectContaining({ headers: expect.objectContaining({ "X-API-Key": "plane_api_a" }) }),
        );
    });

    it("registers its settings on the device only", async () => {
        vi.spyOn(console, "debug").mockImplementation(() => {});
        const { api, registerSettings } = createApi({ instances: [INSTANCE] });

        await new PlanePreviewsModule(api).load();

        expect(registerSettings).toHaveBeenCalledTimes(1);
        const settings = registerSettings.mock.calls[0][0];
        expect(Object.keys(settings).sort()).toEqual([
            "module.planePreviews.apiTokens",
            "module.planePreviews.oauthTokens",
        ]);
        for (const setting of Object.values(settings)) {
            expect(setting).toEqual({ default: null, supportedLevels: ["device"] });
        }
    });

    describe("OAuth", () => {
        const oauthTokens = JSON.stringify({
            [INSTANCE]: { accessToken: "access", refreshToken: "refresh", expiresAt: Date.now() + 3_600_000 },
        });

        it("sends the stored OAuth access token to Plane", async () => {
            vi.spyOn(console, "warn").mockImplementation(() => {});
            fetchMock.mockResolvedValue(new Response("{}", { status: 500 }));
            const { api, registerPreviewHandler } = createApi(
                { instances: [INSTANCE], auth: { oauth: OAUTH } },
                oauthTokens,
            );

            await new PlanePreviewsModule(api).load();
            const [, handler] = registerPreviewHandler.mock.calls[0];
            await handler(LINK);

            expect(fetchMock).toHaveBeenCalledWith(
                expect.stringContaining(`${INSTANCE}/api/v1/`),
                expect.objectContaining({ headers: expect.objectContaining({ Authorization: "Bearer access" }) }),
            );
        });

        it("offers OAuth on each instance with an OAuth app", async () => {
            const other = "http://plane.vm.test";
            const { api, registerMessageRenderer, openDialog } = createApi({
                instances: [INSTANCE, other],
                auth: {
                    pat: false,
                    oauth: [
                        { ...OAUTH, instance: INSTANCE },
                        { ...OAUTH, instance: other },
                    ],
                },
            });
            await new PlanePreviewsModule(api).load();
            const [, renderer] = registerMessageRenderer.mock.calls[0];

            render(renderer({ mxEvent: message(`Look at ${other}/acme/browse/TEST-3/`) }, () => <p>Message</p>));
            await userEvent.click(screen.getByRole("button", { name: "connect_invitation" }));

            const [, , props] = openDialog.mock.calls[0];
            expect(props.instance).toBe(other);
            expect(props.accounts.canUseOAuth(other)).toBe(true);
            expect(props.accounts.canUseOAuth(INSTANCE)).toBe(true);
        });

        it("is not used in Element Desktop", async () => {
            vi.spyOn(console, "debug").mockImplementation(() => {});
            vi.stubGlobal("electron", {});
            const { api, registerPreviewHandler } = createApi(
                { instances: [INSTANCE], auth: { oauth: OAUTH } },
                oauthTokens,
            );

            await new PlanePreviewsModule(api).load();
            const [, handler] = registerPreviewHandler.mock.calls[0];

            await expect(handler(LINK)).resolves.toBeNull();
            expect(fetchMock).not.toHaveBeenCalled();
        });
    });

    describe("invitation to connect", () => {
        const load = async (config: unknown = { instances: [INSTANCE] }) => {
            const created = createApi(config);
            await new PlanePreviewsModule(created.api).load();
            return created;
        };

        it("is added to messages linking to work items only", async () => {
            const { registerMessageRenderer } = await load();
            const [filter] = registerMessageRenderer.mock.calls[0];

            expect(filter(message(`Look at ${LINK}`))).toBe(true);
            expect(filter(message("Look at https://example.com/acme/browse/TEST-3/"))).toBe(false);
            expect(filter(message(`Look at ${INSTANCE}/acme/`))).toBe(false);
            expect(filter(message(LINK, "m.room.topic"))).toBe(false);
            expect(
                filter({
                    type: "m.room.message",
                    content: { body: "TEST-3", formatted_body: `<a href="${LINK}">TEST-3</a>` },
                } as unknown as MatrixEvent),
            ).toBe(true);
        });

        it("renders the original message and opens the token dialog", async () => {
            const { registerMessageRenderer, openDialog } = await load();
            const [, renderer] = registerMessageRenderer.mock.calls[0];

            render(renderer({ mxEvent: message(`Look at ${LINK}`) }, () => <p>Original message</p>));
            expect(screen.getByText("Original message")).toBeInTheDocument();
            await userEvent.click(screen.getByRole("button", { name: "connect_invitation" }));

            expect(openDialog).toHaveBeenCalledWith(
                { title: "dialog_title" },
                PlaneTokenDialog,
                expect.objectContaining({ instance: INSTANCE }),
            );
        });

        it("opens the dialog as the user's account once connected", async () => {
            vi.spyOn(console, "debug").mockImplementation(() => {});
            const created = createApi({ instances: [INSTANCE] }, JSON.stringify({ [INSTANCE]: "plane_api_a" }));
            await new PlanePreviewsModule(created.api).load();
            const [, renderer] = created.registerMessageRenderer.mock.calls[0];

            render(renderer({ mxEvent: message(`Look at ${LINK}`) }, () => <p>Original message</p>));
            await userEvent.hover(screen.getByText("Original message"));
            await userEvent.click(screen.getByRole("button", { name: "account_button" }));

            expect(created.openDialog).toHaveBeenCalledWith(
                { title: "dialog_account_title" },
                PlaneTokenDialog,
                expect.objectContaining({ instance: INSTANCE }),
            );
        });

        it("is added with OAuth only", async () => {
            const { registerMessageRenderer } = await load({
                instances: [INSTANCE],
                auth: { pat: false, oauth: OAUTH },
            });

            expect(registerMessageRenderer).toHaveBeenCalled();
        });

        it("is not added in Element Desktop with OAuth only, which it cannot use", async () => {
            vi.stubGlobal("electron", {});
            const { registerMessageRenderer } = await load({
                instances: [INSTANCE],
                auth: { pat: false, oauth: OAUTH },
            });

            expect(registerMessageRenderer).not.toHaveBeenCalled();
        });
    });
});
