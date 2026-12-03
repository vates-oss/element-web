/*
Copyright 2026 Vates

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import type { Api, I18nApi, MatrixEvent, Module, UrlPreviewHandler } from "@element-hq/element-web-module-api";
import { CONFIG_KEY, parsePlanePreviewsConfig, type PlanePreviewsConfig } from "./config";
import { PersonalTokens } from "./PersonalTokens";
import { PlaneApiClient } from "./PlaneApiClient";
import type { PlaneCredentialProvider } from "./PlaneCredentialProvider";
import { PlaneLinkMessage } from "./PlaneLinkMessage";
import { PlaneTokenDialog, type PlaneTokenDialogProps } from "./PlaneTokenDialog";
import { PlanePreviews } from "./PlanePreviews";
import { buildPlaneInstanceFinder, buildPlaneLinkRegex, parsePlaneLink } from "./planeLinks";
import { name as ModuleName } from "../package.json";
import Translations from "./translations.json";

type ModuleApi = Pick<Api, "config" | "urlPreviews" | "i18n" | "settings" | "customComponents" | "openDialog">;

// Used when personal tokens are disabled, until OAuth comes: every link keeps its usual preview.
const noCredentials: PlaneCredentialProvider = { getAuthHeaders: async () => null };

/**
 * Module that shows authenticated previews of links to Plane work items, projects and cycles: each viewer's client
 * fetches them with that viewer's own Plane credentials.
 */
export default class PlanePreviewsModule implements Module {
    // Also needs the settings API of the next module API release (registerSettings, setValue,
    // getValueWatchable): raise to ^2.7.0 once it is out.
    public static readonly moduleApiVersion = "^2.6.0";

    private config?: PlanePreviewsConfig;
    private previews?: PlanePreviews;

    public constructor(private readonly api: ModuleApi) {}

    public async load(): Promise<void> {
        const rawConfig = this.api.config.get(CONFIG_KEY);
        if (!rawConfig) {
            console.debug(`No configuration found for module "${ModuleName}", skipping initialization.`);
            return;
        }

        let config: PlanePreviewsConfig;
        try {
            config = parsePlanePreviewsConfig(rawConfig);
        } catch (error) {
            console.error("[PlanePreviews] Invalid configuration, module disabled", error);
            return;
        }
        this.config = config;

        const i18n = this.api.i18n.namespaced(CONFIG_KEY);
        for (const [language, translations] of Object.entries(Translations)) {
            i18n.registerLanguage(language, translations);
        }

        const tokens = config.pat ? new PersonalTokens(this.api.settings) : undefined;
        const client = new PlaneApiClient(tokens ?? noCredentials);
        const previews = new PlanePreviews(
            client,
            (key, variables) => i18n.translate(key, variables),
            () => i18n.language,
            isDesktop(),
            (instance) => void tokens?.checkRefusal(instance, (token) => client.getApiTokenUser(instance, token)),
        );
        this.previews = previews;
        this.api.urlPreviews.registerPreviewHandler(buildPlaneLinkRegex(config.instances), this.preview);

        if (tokens) {
            tokens.changes.watch(() => previews.clear());
            this.registerConnectInvitation(config, tokens, client, i18n);
        }
    }

    /**
     * Preview handler for Plane links. Returning null lets Element fall back to its usual preview.
     */
    private readonly preview: UrlPreviewHandler = async (url) => {
        const planeLink = this.config && parsePlaneLink(url, this.config.instances);
        if (!planeLink || !this.previews) return null;
        return await this.previews.getPreview(url, planeLink);
    };

    /**
     * Show an invitation to connect under messages with Plane links, for each linked instance the user
     * has no valid token for. The module API offers no way to add a settings tab, and this is where the user
     * misses the preview.
     */
    private registerConnectInvitation(
        config: PlanePreviewsConfig,
        tokens: PersonalTokens,
        client: PlaneApiClient,
        i18n: I18nApi,
    ): void {
        const findInstances = buildPlaneInstanceFinder(config.instances);
        const linkedInstances = (event: MatrixEvent): string[] =>
            event.type === "m.room.message" ? findInstances(messageText(event.content)) : [];

        const openTokenDialog = (instance: string): void => {
            this.api.openDialog<boolean, PlaneTokenDialogProps>(
                { title: i18n.translate("dialog_title") },
                PlaneTokenDialog,
                { instance, client, tokens, i18n },
            );
        };

        // The first renderer whose filter matches an event renders it, so match only messages with Plane links,
        // and always render the original message.
        this.api.customComponents.registerMessageRenderer(
            (event) => linkedInstances(event).length > 0,
            (props, originalComponent) => (
                <PlaneLinkMessage
                    original={originalComponent?.() ?? <></>}
                    instances={linkedInstances(props.mxEvent)}
                    tokens={tokens}
                    i18n={i18n}
                    onConnect={openTokenDialog}
                />
            ),
        );
    }
}

/** The text of a message, where its links are: the plain body and the HTML body. */
function messageText(content: Record<string, unknown>): string {
    return [content.body, content.formatted_body].filter((text) => typeof text === "string").join("\n");
}

/**
 * Whether the module runs in Element Desktop, which exposes `window.electron`. The module API has no
 * platform information.
 */
function isDesktop(): boolean {
    return typeof window !== "undefined" && "electron" in window;
}
