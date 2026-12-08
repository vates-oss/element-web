/*
Copyright 2026 Vates

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { type JSX, useEffect } from "react";
import { describe, expect, it, vi } from "vitest";
import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { type I18nApi, Watchable } from "@element-hq/element-web-module-api";

import type { AccountState } from "./PersonalTokens";
import type { PlaneAccounts } from "./PlaneAccounts";
import { PlaneLinkMessage } from "./PlaneLinkMessage";

const INSTANCE = "https://plane.example.com";
const OTHER = "http://plane.vm.test";

const i18n = {
    translate: (key: string, variables?: { host?: string }) => `${key} ${variables?.host ?? ""}`.trim(),
} as unknown as I18nApi;

/** Accounts whose states and revision the test sets. */
class FakeTokens {
    public readonly changes = new Watchable(0);
    public revision = 0;
    public states: Record<string, AccountState> = {};
    /** Instances the user has no way to connect to. */
    public unconnectable = new Set<string>();

    public canConnect(instance: string): boolean {
        return !this.unconnectable.has(instance);
    }

    public getState(instance: string): AccountState {
        return this.states[instance] ?? "missing";
    }

    public update(states: Record<string, AccountState>, tokensChanged: boolean): void {
        this.states = states;
        if (tokensChanged) this.revision += 1;
        this.changes.value += 1;
    }
}

/** Stands for the message Element renders; counts how many times it is mounted. */
function Original({ onMount }: { onMount: () => void }): JSX.Element {
    useEffect(onMount, [onMount]);
    return <p>Original message</p>;
}

const renderMessage = (tokens: FakeTokens, instances = [INSTANCE]) => {
    const onConnect = vi.fn();
    const onMount = vi.fn();
    render(
        <PlaneLinkMessage
            original={<Original onMount={onMount} />}
            instances={instances}
            accounts={tokens as unknown as PlaneAccounts}
            i18n={i18n}
            onConnect={onConnect}
        />,
    );
    return { onConnect, onMount };
};

describe("PlaneLinkMessage", () => {
    it("invites to connect when there is no token, and opens the dialog for that instance", async () => {
        const { onConnect } = renderMessage(new FakeTokens());

        expect(screen.getByText("Original message")).toBeInTheDocument();
        await userEvent.click(screen.getByRole("button", { name: "connect_invitation plane.example.com" }));
        expect(onConnect).toHaveBeenCalledWith(INSTANCE);
    });

    it("invites to reconnect when Plane refused the token", () => {
        const tokens = new FakeTokens();
        tokens.states = { [INSTANCE]: "rejected" };
        renderMessage(tokens);

        expect(screen.getByRole("button", { name: "reconnect_invitation plane.example.com" })).toBeInTheDocument();
    });

    it("offers the Plane account only while the pointer is on the message, when connected", async () => {
        const tokens = new FakeTokens();
        tokens.states = { [INSTANCE]: "connected" };
        const { onConnect } = renderMessage(tokens);

        expect(screen.queryByRole("button", { name: /invitation/ })).not.toBeInTheDocument();
        // An icon, labelled by its tooltip.
        const account = screen.getByRole("button", { name: "account_button plane.example.com" });
        expect(account).toHaveTextContent("");
        // Laid over the message and invisible until then, so that it takes no room.
        const overlay = account.parentElement!;
        expect(overlay).toHaveStyle({ opacity: "0", position: "absolute" });

        await userEvent.hover(screen.getByText("Original message"));
        expect(overlay).toHaveStyle({ opacity: "1" });
        await userEvent.click(account);
        expect(onConnect).toHaveBeenCalledWith(INSTANCE);

        await userEvent.unhover(screen.getByText("Original message"));
        expect(overlay).toHaveStyle({ opacity: "0" });
    });

    it("shows the Plane account when the focus is on it", () => {
        const tokens = new FakeTokens();
        tokens.states = { [INSTANCE]: "connected" };
        renderMessage(tokens);

        const account = screen.getByRole("button", { name: "account_button plane.example.com" });
        act(() => account.focus());

        expect(account.parentElement).toHaveStyle({ opacity: "1" });
    });

    it("does not invite to an instance the user has no way to connect to", () => {
        const tokens = new FakeTokens();
        tokens.unconnectable.add(OTHER);
        renderMessage(tokens, [INSTANCE, OTHER]);

        expect(screen.getAllByRole("button").map((button) => button.textContent)).toEqual([
            "connect_invitation plane.example.com",
        ]);
    });

    it("invites once per instance that needs a token", () => {
        const tokens = new FakeTokens();
        tokens.states = { [INSTANCE]: "connected" };
        renderMessage(tokens, [INSTANCE, OTHER]);

        expect(screen.getAllByRole("button")).toEqual([
            screen.getByRole("button", { name: "connect_invitation plane.vm.test" }),
            screen.getByRole("button", { name: "account_button plane.example.com" }),
        ]);
    });

    // Element only asks for the previews of a message when it mounts it.
    it("mounts the message again when a token changes, but not when one is rejected", () => {
        const tokens = new FakeTokens();
        const { onMount } = renderMessage(tokens);
        expect(onMount).toHaveBeenCalledTimes(1);

        act(() => tokens.update({ [INSTANCE]: "connected" }, true));
        expect(onMount).toHaveBeenCalledTimes(2);
        expect(screen.queryByRole("button", { name: /invitation/ })).not.toBeInTheDocument();

        act(() => tokens.update({ [INSTANCE]: "rejected" }, false));
        expect(onMount).toHaveBeenCalledTimes(2);
        expect(screen.getByRole("button", { name: /reconnect_invitation/ })).toBeInTheDocument();
    });
});
