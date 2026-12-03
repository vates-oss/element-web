/*
Copyright 2026 Vates

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { I18nApi } from "@element-hq/element-web-module-api";

import type { PersonalTokens } from "./PersonalTokens";
import type { PlaneApiClient } from "./PlaneApiClient";
import { PlaneApiError } from "./PlaneApiError";
import { PlaneTokenDialog } from "./PlaneTokenDialog";

const INSTANCE = "https://plane.example.com";

const i18n = {
    translate: (key: string, variables?: { host?: string }) => `${key} ${variables?.host ?? ""}`.trim(),
} as unknown as I18nApi;

const renderDialog = () => {
    const client = { getApiTokenUser: vi.fn<PlaneApiClient["getApiTokenUser"]>() };
    const tokens = { setToken: vi.fn<PersonalTokens["setToken"]>().mockResolvedValue(undefined) };
    const onSubmit = vi.fn();
    const onCancel = vi.fn();
    render(
        <PlaneTokenDialog
            instance={INSTANCE}
            client={client as unknown as PlaneApiClient}
            tokens={tokens as unknown as PersonalTokens}
            i18n={i18n}
            onSubmit={onSubmit}
            onCancel={onCancel}
        />,
    );
    return { client, tokens, onSubmit, onCancel };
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
        const { client, tokens, onSubmit } = renderDialog();
        client.getApiTokenUser.mockResolvedValue({ id: "u" });

        await submitToken("  plane_api_a ");

        expect(client.getApiTokenUser).toHaveBeenCalledWith(INSTANCE, "plane_api_a");
        expect(tokens.setToken).toHaveBeenCalledWith(INSTANCE, "plane_api_a");
        expect(onSubmit).toHaveBeenCalledWith(true);
    });

    it("does not save a token Plane refuses", async () => {
        const { client, tokens, onSubmit } = renderDialog();
        client.getApiTokenUser.mockRejectedValue(new PlaneApiError(403, INSTANCE));

        await submitToken("plane_api_bad");

        expect(await screen.findByText("dialog_rejected")).toBeInTheDocument();
        expect(tokens.setToken).not.toHaveBeenCalled();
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
});
