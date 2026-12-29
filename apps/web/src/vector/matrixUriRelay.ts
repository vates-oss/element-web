/*
Copyright 2026 Vates

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { logger } from "matrix-js-sdk/src/logger";

import { MatrixClientPeg } from "../MatrixClientPeg";
import PlatformPeg from "../PlatformPeg";
import SdkConfig from "../SdkConfig";
import { _t } from "../languageHandler";
import { getMatrixUriFromLocation, matrixUriToHash } from "./matrixUri";
import { routeUrl } from "./routing";

const CHANNEL_NAME = "mx_matrix_uri";

/** How long to wait for a tab running the app to answer before loading the app in this one. */
const RELAY_TIMEOUT_MS = 500;

/** How long to wait for the browser to leave this tab before telling the user to close it. */
const CLOSE_TIMEOUT_MS = 300;

/** How long to tell the user that their link was opened in another tab before leaving this one. */
const MESSAGE_DURATION_MS = 3000;

type RelayMessage = { type: "open"; id: string; uri: string } | { type: "opened"; id: string; userInformed: boolean };

/** The outcome of opening a link in another tab. */
export interface RelayResult {
    /** Whether the other tab let the user know. If not, this tab should. */
    userInformed: boolean;
}

/**
 * Tell the user that a link was opened in this tab. The browser does not let us bring the tab to the front
 * ourselves, but it does when the user clicks on a notification.
 * @returns whether the user knows about it, either from the notification or because they are looking at this tab
 */
function notifyLinkOpened(): boolean {
    const platform = PlatformPeg.get();
    if (document.hasFocus()) return true;
    if (!platform?.supportsNotifications() || !platform.maySendNotifications()) return false;

    try {
        const { brand } = SdkConfig.get();
        const notification = new window.Notification(_t("matrix_uri|notification_title", { brand }), {
            body: _t("matrix_uri|notification_body"),
            silent: true,
        });
        notification.onclick = (): void => {
            window.focus();
            notification.close();
        };
        return true;
    } catch (e) {
        // Some mobile browsers only support notifications from service workers
        logger.warn("Unable to notify that a matrix: link was opened", e);
        return false;
    }
}

/**
 * Open the `matrix:` links relayed by other tabs in this one.
 * Only the tab holding the session lock should do this, so that a single tab answers.
 * @returns a function to stop listening
 */
export function listenForRelayedMatrixUris(): () => void {
    const channel = new BroadcastChannel(CHANNEL_NAME);
    channel.onmessage = ({ data }: MessageEvent<RelayMessage>): void => {
        if (data.type !== "open") return;
        // Without a session we have nothing to show the link in, so let the other tab handle it
        if (!window.matrixChat || !MatrixClientPeg.get()) return;
        const hash = matrixUriToHash(data.uri);
        if (!hash) return;

        const userInformed = notifyLinkOpened();
        channel.postMessage({ type: "opened", id: data.id, userInformed } satisfies RelayMessage);
        routeUrl(new URL(hash, window.location.href));
    };
    return () => channel.close();
}

/**
 * Ask the tab already running the app, if any, to open a `matrix:` link.
 * @param uri - the link to open
 * @returns the outcome if a tab opened the link, otherwise undefined
 */
async function relayMatrixUri(uri: string): Promise<RelayResult | undefined> {
    const channel = new BroadcastChannel(CHANNEL_NAME);
    const id = crypto.randomUUID();
    try {
        return await new Promise<RelayResult | undefined>((resolve) => {
            channel.onmessage = ({ data }: MessageEvent<RelayMessage>): void => {
                if (data.type === "opened" && data.id === id) resolve({ userInformed: data.userInformed });
            };
            setTimeout(() => resolve(undefined), RELAY_TIMEOUT_MS);
            channel.postMessage({ type: "open", id, uri } satisfies RelayMessage);
        });
    } finally {
        channel.close();
    }
}

/**
 * Handle the app being started by the browser to open a `matrix:` link.
 *
 * If the app is already running in another tab, the link is opened there, as only one tab can use the session.
 * Otherwise the location is changed to the screen for the link, for the app to load as usual.
 * @returns the outcome if the link was opened in another tab, in which case the app must not be loaded in this one
 */
export async function handleMatrixUriAtStartup(): Promise<RelayResult | undefined> {
    const uri = getMatrixUriFromLocation(window.location);
    if (uri === undefined) return undefined;

    const hash = matrixUriToHash(uri);
    const result = hash ? await relayMatrixUri(uri) : undefined;
    if (result) return result;

    if (!hash) logger.warn("Ignoring malformed matrix: link");
    window.history.replaceState(null, "", hash ?? "#/home");
    return undefined;
}

/**
 * Leave a tab whose link was opened in another one: go back to the page the link was on if it was opened in the same
 * tab, otherwise close the tab.
 * @returns once the browser had time to do so. It may refuse, in which case the tab is still there.
 */
export async function leaveRelayTab(): Promise<void> {
    if (window.history.length > 1) {
        window.history.back();
    } else {
        window.close();
    }
    await new Promise((resolve) => setTimeout(resolve, CLOSE_TIMEOUT_MS));
}

/**
 * Leave a tab whose link was opened in another one, once the user had time to read the message saying so.
 */
export async function leaveRelayTabAfterMessage(): Promise<void> {
    await new Promise((resolve) => setTimeout(resolve, MESSAGE_DURATION_MS));
    await leaveRelayTab();
}
