/*
Copyright 2026 Vates

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { type FormEvent, type JSX, useState } from "react";
import type { DialogProps, I18nApi } from "@element-hq/element-web-module-api";
import { Button, Form, Link, Text, TooltipProvider } from "@vector-im/compound-web";

import type { PersonalTokens } from "./PersonalTokens";
import type { PlaneApiClient } from "./PlaneApiClient";
import { PlaneApiError } from "./PlaneApiError";

/** Props of {@link PlaneTokenDialog}, besides those every dialog gets. */
export interface PlaneTokenDialogProps {
    /** Origin of the Plane instance to connect to. */
    instance: string;
    client: PlaneApiClient;
    tokens: PersonalTokens;
    i18n: I18nApi;
}

type Status = "idle" | "busy" | "rejected" | "failed";

/**
 * Dialog where the user pastes a personal API token for a Plane instance. The token is checked with Plane
 * before it is saved.
 */
export function PlaneTokenDialog({
    instance,
    client,
    tokens,
    i18n,
    onSubmit,
    onCancel,
}: PlaneTokenDialogProps & DialogProps<boolean>): JSX.Element {
    const [token, setToken] = useState("");
    const [status, setStatus] = useState<Status>("idle");
    const busy = status === "busy";

    async function submit(event: FormEvent): Promise<void> {
        event.preventDefault();
        const value = token.trim();
        if (!value) return;

        setStatus("busy");
        try {
            await client.getApiTokenUser(instance, value);
            await tokens.setToken(instance, value);
        } catch (error) {
            const rejected = error instanceof PlaneApiError && (error.status === 401 || error.status === 403);
            if (!rejected) console.warn("[PlanePreviews] Could not check the Plane token", error);
            setStatus(rejected ? "rejected" : "failed");
            return;
        }
        onSubmit(true);
    }

    let message: JSX.Element | undefined;
    if (status === "busy") {
        message = <Form.LoadingMessage>{i18n.translate("dialog_busy")}</Form.LoadingMessage>;
    } else if (status === "rejected") {
        message = <Form.ErrorMessage>{i18n.translate("dialog_rejected")}</Form.ErrorMessage>;
    } else if (status === "failed") {
        message = <Form.ErrorMessage>{i18n.translate("dialog_failed")}</Form.ErrorMessage>;
    }

    // Element renders dialogs in their own React root, without the tooltip provider that compound controls
    // need (the password field has a tooltip), and the module bundles its own compound copy anyway.
    return (
        <TooltipProvider>
            <Form.Root onSubmit={submit}>
                <Text size="md">{i18n.translate("dialog_help")}</Text>
                <Link href={instance} target="_blank">
                    {i18n.translate("dialog_open_plane", { host: new URL(instance).host })}
                </Link>
                <Form.Field name="token">
                    <Form.Label>{i18n.translate("dialog_token_label")}</Form.Label>
                    <Form.PasswordControl
                        autoComplete="off"
                        disabled={busy}
                        value={token}
                        onChange={(event) => {
                            setToken(event.currentTarget.value);
                            if (status !== "idle") setStatus("idle");
                        }}
                    />
                    {message}
                </Form.Field>
                <div style={{ display: "flex", justifyContent: "flex-end", gap: "var(--cpd-space-4x)" }}>
                    <Button type="button" kind="secondary" onClick={onCancel}>
                        {i18n.translate("dialog_cancel")}
                    </Button>
                    <Form.Submit disabled={busy || !token.trim()}>{i18n.translate("dialog_submit")}</Form.Submit>
                </div>
            </Form.Root>
        </TooltipProvider>
    );
}
