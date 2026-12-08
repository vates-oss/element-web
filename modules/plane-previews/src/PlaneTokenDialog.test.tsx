/*
Copyright 2026 Vates

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { type I18nApi, Watchable } from "@element-hq/element-web-module-api";

import type { AccountState } from "./PersonalTokens";
import type { PlaneAccounts } from "./PlaneAccounts";
import type { PlaneApiClient } from "./PlaneApiClient";
import { PlaneApiError } from "./PlaneApiError";
import { PlaneOAuth, PlaneOAuthError } from "./PlaneOAuth";
import { PlaneTokenDialog } from "./PlaneTokenDialog";

const INSTANCE = "https://plane.example.com";

const i18n = {
    translate: (key: string, variables?: { host?: string }) => `${key} ${variables?.host ?? ""}`.trim(),
} as unknown as I18nApi;

const renderDialog = ({
    personalToken = true,
    oauth = false,
    mode = undefined,
    state = mode ? "connected" : "missing",
}: { personalToken?: boolean; oauth?: boolean; mode?: "oauth" | "token"; state?: AccountState } = {}) => {
    const client = { getApiTokenUser: vi.fn<PlaneApiClient["getApiTokenUser"]>() };
    const accounts = {
        changes: new Watchable(0),
        canUsePersonalToken: personalToken,
        canUseOAuth: vi.fn(() => oauth),
        connectWithToken: vi.fn<PlaneAccounts["connectWithToken"]>().mockResolvedValue(undefined),
        connectWithOAuth: vi.fn<PlaneAccounts["connectWithOAuth"]>(),
        getMode: vi.fn(() => mode),
        getState: vi.fn(() => state),
        disconnect: vi.fn<PlaneAccounts["disconnect"]>(async () => {
            mode = undefined;
            state = "missing";
            accounts.changes.value += 1;
        }),
    };
    const onSubmit = vi.fn();
    const onCancel = vi.fn();
    render(
        <PlaneTokenDialog
            instance={INSTANCE}
            client={client as unknown as PlaneApiClient}
            accounts={accounts as unknown as PlaneAccounts}
            i18n={i18n}
            onSubmit={onSubmit}
            onCancel={onCancel}
        />,
    );
    return { client, accounts, onSubmit, onCancel };
};

const submitToken = async (token: string): Promise<void> => {
    await userEvent.type(screen.getByLabelText("dialog_token_label"), token);
    await userEvent.click(screen.getByRole("button", { name: "dialog_submit" }));
};

describe("PlaneTokenDialog", () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it("links to the Plane instance", () => {
        renderDialog();
        expect(screen.getByRole("link", { name: "dialog_open_plane plane.example.com" })).toHaveAttribute(
            "href",
            INSTANCE,
        );
    });

    it("cannot be submitted empty", async () => {
        const { client } = renderDialog();
        // Compound disables buttons with aria-disabled, so that they stay focusable.
        const submit = screen.getByRole("button", { name: "dialog_submit" });
        expect(submit).toHaveAttribute("aria-disabled", "true");

        await userEvent.click(submit);
        expect(client.getApiTokenUser).not.toHaveBeenCalled();
    });

    it("checks the token with Plane, then saves it", async () => {
        const { client, accounts, onSubmit } = renderDialog();
        client.getApiTokenUser.mockResolvedValue({ id: "u" });

        await submitToken("  plane_api_a ");

        expect(client.getApiTokenUser).toHaveBeenCalledWith(INSTANCE, "plane_api_a");
        expect(accounts.connectWithToken).toHaveBeenCalledWith(INSTANCE, "plane_api_a");
        expect(onSubmit).toHaveBeenCalledWith(true);
    });

    it("does not save a token Plane refuses", async () => {
        const { client, accounts, onSubmit } = renderDialog();
        client.getApiTokenUser.mockRejectedValue(new PlaneApiError(403, INSTANCE));

        await submitToken("plane_api_bad");

        expect(await screen.findByText("dialog_rejected")).toBeInTheDocument();
        expect(accounts.connectWithToken).not.toHaveBeenCalled();
        expect(onSubmit).not.toHaveBeenCalled();
    });

    it("tells when Plane cannot be reached", async () => {
        vi.spyOn(console, "warn").mockImplementation(() => {});
        const { client, onSubmit } = renderDialog();
        client.getApiTokenUser.mockRejectedValue(new TypeError("Failed to fetch"));

        await submitToken("plane_api_a");

        expect(await screen.findByText("dialog_failed")).toBeInTheDocument();
        expect(onSubmit).not.toHaveBeenCalled();
    });

    it("can be cancelled", async () => {
        const { onCancel } = renderDialog();
        await userEvent.click(screen.getByRole("button", { name: "dialog_cancel" }));
        expect(onCancel).toHaveBeenCalled();
    });

    it("offers only the personal token without an OAuth app for the instance", () => {
        renderDialog();
        expect(screen.queryByRole("button", { name: "dialog_oauth_connect" })).not.toBeInTheDocument();
        expect(screen.queryByText("dialog_token_separator")).not.toBeInTheDocument();
    });

    it("tells how the user is connected, without offering to connect", () => {
        renderDialog({ oauth: true, mode: "token" });
        expect(screen.getByText("dialog_connected_token plane.example.com")).toBeInTheDocument();
        expect(screen.queryByRole("button", { name: "dialog_oauth_connect" })).not.toBeInTheDocument();
        expect(screen.queryByLabelText("dialog_token_label")).not.toBeInTheDocument();
    });

    it("disconnects, then offers to connect again without closing", async () => {
        const { accounts, onSubmit, onCancel } = renderDialog({ oauth: true, mode: "token" });

        await userEvent.click(screen.getByRole("button", { name: "dialog_disconnect" }));

        expect(accounts.disconnect).toHaveBeenCalledWith(INSTANCE);
        expect(onSubmit).not.toHaveBeenCalled();
        expect(onCancel).not.toHaveBeenCalled();
        expect(screen.queryByText(/dialog_connected/)).not.toBeInTheDocument();
        expect(screen.getByRole("button", { name: "dialog_oauth_connect" })).toBeInTheDocument();
        expect(screen.getByLabelText("dialog_token_label")).toBeInTheDocument();
    });

    it("can be closed while connected", async () => {
        const { onCancel } = renderDialog({ mode: "oauth" });
        await userEvent.click(screen.getByRole("button", { name: "dialog_close" }));
        expect(onCancel).toHaveBeenCalled();
    });

    it("offers to connect again when Plane refused the credential", () => {
        renderDialog({ mode: "token", state: "rejected" });
        expect(screen.queryByRole("button", { name: "dialog_disconnect" })).not.toBeInTheDocument();
        expect(screen.getByLabelText("dialog_token_label")).toBeInTheDocument();
    });

    it("tells about an OAuth connection", () => {
        renderDialog({ oauth: true, mode: "oauth" });
        expect(screen.getByText("dialog_connected_oauth plane.example.com")).toBeInTheDocument();
    });

    it("offers no disconnection when not connected", () => {
        renderDialog();
        expect(screen.queryByRole("button", { name: "dialog_disconnect" })).not.toBeInTheDocument();
    });

    describe("OAuth", () => {
        const popup = { close: vi.fn() };

        const connect = async () => {
            vi.spyOn(PlaneOAuth, "openWindow").mockReturnValue(popup as unknown as Window);
            await userEvent.click(screen.getByRole("button", { name: "dialog_oauth_connect" }));
        };

        it("offers both ways to connect", () => {
            renderDialog({ oauth: true });
            expect(screen.getByRole("button", { name: "dialog_oauth_connect" })).toBeInTheDocument();
            expect(screen.getByText("dialog_token_separator")).toBeInTheDocument();
            expect(screen.getByLabelText("dialog_token_label")).toBeInTheDocument();
        });

        it("offers only OAuth when personal tokens are disabled", async () => {
            const { onCancel } = renderDialog({ oauth: true, personalToken: false });
            expect(screen.queryByLabelText("dialog_token_label")).not.toBeInTheDocument();
            await userEvent.click(screen.getByRole("button", { name: "dialog_cancel" }));
            expect(onCancel).toHaveBeenCalled();
        });

        it("connects in the Plane window and closes", async () => {
            const { accounts, onSubmit } = renderDialog({ oauth: true });
            accounts.connectWithOAuth.mockResolvedValue(undefined);

            await connect();

            expect(accounts.connectWithOAuth).toHaveBeenCalledWith(INSTANCE, popup, expect.any(AbortSignal));
            expect(onSubmit).toHaveBeenCalledWith(true);
        });

        it("waits for the user's answer, and can stop waiting", async () => {
            const { accounts, onSubmit } = renderDialog({ oauth: true });
            accounts.connectWithOAuth.mockImplementation(
                (_instance, _popup, signal) =>
                    new Promise((_resolve, reject) => signal?.addEventListener("abort", () => reject(signal.reason))),
            );

            await connect();
            expect(screen.getByRole("status")).toHaveTextContent("dialog_oauth_waiting");
            expect(screen.getByRole("button", { name: "dialog_oauth_connect" })).toHaveAttribute(
                "aria-disabled",
                "true",
            );

            await userEvent.click(screen.getByRole("button", { name: "dialog_oauth_stop" }));

            const signal = accounts.connectWithOAuth.mock.calls[0][2]!;
            expect(signal.aborted).toBe(true);
            expect(popup.close).toHaveBeenCalled();
            expect(screen.queryByRole("status")).not.toBeInTheDocument();
            expect(onSubmit).not.toHaveBeenCalled();
        });

        it("tells when the browser blocks the window", async () => {
            const { accounts } = renderDialog({ oauth: true });
            vi.spyOn(PlaneOAuth, "openWindow").mockReturnValue(null);

            await userEvent.click(screen.getByRole("button", { name: "dialog_oauth_connect" }));

            expect(screen.getByRole("alert")).toHaveTextContent("dialog_oauth_blocked");
            expect(accounts.connectWithOAuth).not.toHaveBeenCalled();
        });

        it.each([
            ["a refusal", new PlaneOAuthError("denied", "refused"), "dialog_oauth_denied"],
            ["a failure", new PlaneOAuthError("failed", "exchange failed"), "dialog_oauth_failed"],
        ])("tells about %s and closes the window", async (_, error, message) => {
            vi.spyOn(console, "warn").mockImplementation(() => {});
            const { accounts, onSubmit } = renderDialog({ oauth: true });
            accounts.connectWithOAuth.mockRejectedValue(error);

            await connect();

            expect(await screen.findByRole("alert")).toHaveTextContent(message);
            expect(popup.close).toHaveBeenCalled();
            expect(onSubmit).not.toHaveBeenCalled();
        });
    });
});
