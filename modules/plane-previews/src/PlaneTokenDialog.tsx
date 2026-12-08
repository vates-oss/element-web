/*
Copyright 2026 Vates

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { type FormEvent, type JSX, useEffect, useRef, useState } from "react";
import type { DialogProps, I18nApi } from "@element-hq/element-web-module-api";
import { Button, Form, Link, Text, TooltipProvider } from "@vector-im/compound-web";

import type { PlaneAccounts } from "./PlaneAccounts";
import type { PlaneApiClient } from "./PlaneApiClient";
import { PlaneApiError } from "./PlaneApiError";
import { PlaneOAuth, PlaneOAuthError } from "./PlaneOAuth";
import { useWatched } from "./useWatched";

/** Props of {@link PlaneTokenDialog}, besides those every dialog gets. */
export interface PlaneTokenDialogProps {
    /** Origin of the Plane instance to connect to. */
    instance: string;
    client: PlaneApiClient;
    accounts: PlaneAccounts;
    i18n: I18nApi;
}

type TokenStatus = "idle" | "busy" | "rejected" | "failed";
type OAuthStatus = "idle" | "waiting" | "blocked" | "denied" | "failed";

const BUTTONS_STYLE = { display: "flex", justifyContent: "flex-end", gap: "var(--cpd-space-4x)" };

/**
 * Dialog where the user connects to a Plane instance: through OAuth when the instance has an OAuth app, or by
 * pasting a personal API token, which is checked with Plane before it is saved. While the user is connected, it only
 * tells how, and offers to disconnect: the ways to connect show again once they did, and the dialog stays open.
 * When Plane refused the user's credential, it offers to connect again, which replaces it.
 */
export function PlaneTokenDialog({
    instance,
    client,
    accounts,
    i18n,
    onSubmit,
    onCancel,
}: PlaneTokenDialogProps & DialogProps<boolean>): JSX.Element {
    useWatched(accounts.changes);
    const oauth = accounts.canUseOAuth(instance);
    const personalToken = accounts.canUsePersonalToken;
    const mode = accounts.getState(instance) === "connected" ? accounts.getMode(instance) : undefined;
    const host = new URL(instance).host;
    const cancelButton = (
        <Button type="button" kind="secondary" onClick={onCancel}>
            {i18n.translate("dialog_cancel")}
        </Button>
    );

    if (mode) {
        return (
            <div style={{ display: "flex", flexDirection: "column", gap: "var(--cpd-space-6x)" }}>
                <Text size="md">
                    {i18n.translate(mode === "oauth" ? "dialog_connected_oauth" : "dialog_connected_token", { host })}
                </Text>
                <div style={BUTTONS_STYLE}>
                    <Button type="button" kind="secondary" onClick={onCancel}>
                        {i18n.translate("dialog_close")}
                    </Button>
                    {/* The dialog then shows the ways to connect, as the accounts change. */}
                    <Button type="button" kind="primary" destructive onClick={() => void accounts.disconnect(instance)}>
                        {i18n.translate("dialog_disconnect")}
                    </Button>
                </div>
            </div>
        );
    }

    // Element renders dialogs in their own React root, without the tooltip provider that compound controls
    // need (the password field has a tooltip), and the module bundles its own compound copy anyway.
    return (
        <TooltipProvider>
            <div style={{ display: "flex", flexDirection: "column", gap: "var(--cpd-space-6x)" }}>
                {oauth && (
                    <OAuthConnection
                        instance={instance}
                        accounts={accounts}
                        i18n={i18n}
                        onConnected={() => onSubmit(true)}
                    />
                )}
                {oauth && personalToken && (
                    <Text size="md" weight="semibold">
                        {i18n.translate("dialog_token_separator")}
                    </Text>
                )}
                {personalToken ? (
                    <TokenForm
                        instance={instance}
                        client={client}
                        accounts={accounts}
                        i18n={i18n}
                        onConnected={() => onSubmit(true)}
                        cancelButton={cancelButton}
                    />
                ) : (
                    <div style={BUTTONS_STYLE}>{cancelButton}</div>
                )}
            </div>
        </TooltipProvider>
    );
}

interface ConnectionProps {
    instance: string;
    accounts: PlaneAccounts;
    i18n: I18nApi;
    onConnected: () => void;
}

/** Connect through OAuth, in a window showing Plane's login and consent screens. */
function OAuthConnection({ instance, accounts, i18n, onConnected }: ConnectionProps): JSX.Element {
    const [status, setStatus] = useState<OAuthStatus>("idle");
    const attempt = useRef<{ controller: AbortController; popup: Window } | undefined>(undefined);

    // Stop waiting when the dialog closes.
    useEffect(() => () => stop(), []);

    function stop(): void {
        attempt.current?.controller.abort(new DOMException("Cancelled", "AbortError"));
        attempt.current?.popup.close();
        attempt.current = undefined;
    }

    async function connect(): Promise<void> {
        stop();
        // Opened right from the click, or the browser blocks it.
        const popup = PlaneOAuth.openWindow();
        if (!popup) {
            setStatus("blocked");
            return;
        }
        const controller = new AbortController();
        attempt.current = { controller, popup };
        setStatus("waiting");
        try {
            await accounts.connectWithOAuth(instance, popup, controller.signal);
        } catch (error) {
            if (controller.signal.aborted) return;
            attempt.current = undefined;
            popup.close();
            const denied = error instanceof PlaneOAuthError && error.reason === "denied";
            if (!denied) console.warn("[PlanePreviews] Could not connect to Plane with OAuth", error);
            setStatus(denied ? "denied" : "failed");
            return;
        }
        attempt.current = undefined;
        onConnected();
    }

    const messages: Partial<Record<OAuthStatus, string>> = {
        waiting: "dialog_oauth_waiting",
        blocked: "dialog_oauth_blocked",
        denied: "dialog_oauth_denied",
        failed: "dialog_oauth_failed",
    };
    const message = messages[status];

    return (
        <div style={{ display: "flex", flexDirection: "column", gap: "var(--cpd-space-3x)" }}>
            <Text size="md">{i18n.translate("dialog_oauth_help")}</Text>
            {message && (
                <Text size="sm" role={status === "waiting" ? "status" : "alert"}>
                    {i18n.translate(message)}
                </Text>
            )}
            <div style={BUTTONS_STYLE}>
                {status === "waiting" && (
                    <Button
                        type="button"
                        kind="tertiary"
                        onClick={() => {
                            stop();
                            setStatus("idle");
                        }}
                    >
                        {i18n.translate("dialog_oauth_stop")}
                    </Button>
                )}
                <Button type="button" kind="primary" disabled={status === "waiting"} onClick={() => void connect()}>
                    {i18n.translate("dialog_oauth_connect")}
                </Button>
            </div>
        </div>
    );
}

/** Connect by pasting a personal API token, checked with Plane before it is saved. */
function TokenForm({
    instance,
    client,
    accounts,
    i18n,
    onConnected,
    cancelButton,
}: ConnectionProps & { client: PlaneApiClient; cancelButton: JSX.Element }): JSX.Element {
    const [token, setToken] = useState("");
    const [status, setStatus] = useState<TokenStatus>("idle");
    const busy = status === "busy";

    async function submit(event: FormEvent): Promise<void> {
        event.preventDefault();
        const value = token.trim();
        if (!value) return;

        setStatus("busy");
        try {
            await client.getApiTokenUser(instance, value);
            await accounts.connectWithToken(instance, value);
        } catch (error) {
            const rejected = error instanceof PlaneApiError && (error.status === 401 || error.status === 403);
            if (!rejected) console.warn("[PlanePreviews] Could not check the Plane token", error);
            setStatus(rejected ? "rejected" : "failed");
            return;
        }
        onConnected();
    }

    let message: JSX.Element | undefined;
    if (status === "busy") {
        message = <Form.LoadingMessage>{i18n.translate("dialog_busy")}</Form.LoadingMessage>;
    } else if (status === "rejected") {
        message = <Form.ErrorMessage>{i18n.translate("dialog_rejected")}</Form.ErrorMessage>;
    } else if (status === "failed") {
        message = <Form.ErrorMessage>{i18n.translate("dialog_failed")}</Form.ErrorMessage>;
    }

    return (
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
            <div style={BUTTONS_STYLE}>
                {cancelButton}
                <Form.Submit disabled={busy || !token.trim()}>{i18n.translate("dialog_submit")}</Form.Submit>
            </div>
        </Form.Root>
    );
}
