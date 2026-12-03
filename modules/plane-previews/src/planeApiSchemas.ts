/*
Copyright 2026 Vates

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { z } from "zod/mini";

// Only the fields the previews use. Objects are loose, so fields Plane adds later are kept and ignored.

const OptionalString = z.optional(z.nullable(z.string()));

/** A work item state, as returned with `?expand=state`. */
const PlaneStateSchema = z.looseObject({
    name: z.string(),
    color: OptionalString,
    group: OptionalString,
});

/** A workspace member, as returned with `?expand=assignees`. */
const PlaneMemberSchema = z.looseObject({
    display_name: OptionalString,
    first_name: OptionalString,
    last_name: OptionalString,
});

/** A work item from `/work-items/{id}/` or `/issues/{id}/`. */
export const PlaneWorkItemSchema = z.looseObject({
    id: z.string(),
    name: z.string(),
    sequence_id: z.number(),
    /** Project UUID. */
    project: z.string(),
    priority: OptionalString,
    /** The state UUID, or the state itself when expanded. */
    state: z.optional(z.nullable(z.union([z.string(), PlaneStateSchema]))),
    state_group: OptionalString,
    /** Member UUIDs, or the members themselves when expanded. */
    assignees: z.optional(z.array(z.union([z.string(), PlaneMemberSchema]))),
    description_stripped: OptionalString,
});

/** A project from `/projects/{id}/`. */
export const PlaneProjectSchema = z.looseObject({
    id: z.string(),
    name: z.string(),
    /** Prefix of the work item identifiers, e.g. `PROJ` in `PROJ-123`. */
    identifier: z.string(),
    /** Plain text description. */
    description: OptionalString,
    /** The project's cover image, from Plane's gallery or uploaded. */
    cover_image_url: OptionalString,
    /** IANA time zone the project's dates are set in. */
    timezone: OptionalString,
});

/** A cycle from `/projects/{projectId}/cycles/{id}/`. */
export const PlaneCycleSchema = z.looseObject({
    id: z.string(),
    name: z.string(),
    /** Start and end, as ISO date-times; both missing for a draft cycle. */
    start_date: OptionalString,
    end_date: OptionalString,
    total_issues: z.optional(z.nullable(z.number())),
    completed_issues: z.optional(z.nullable(z.number())),
});

/** Cycles from `/projects/{projectId}/cycles/`: a list, or a page of results depending on the query. */
export const PlaneCycleListSchema = z.union([
    z.array(PlaneCycleSchema),
    z.looseObject({ results: z.array(PlaneCycleSchema) }),
]);

/** The user a credential belongs to, from `/users/me/`. */
export const PlaneUserSchema = z.looseObject({
    id: z.string(),
    display_name: OptionalString,
});

/** A Plane work item. */
export type PlaneWorkItem = z.infer<typeof PlaneWorkItemSchema>;

/** A Plane workspace member. */
export type PlaneMember = z.infer<typeof PlaneMemberSchema>;

/** A Plane project. */
export type PlaneProject = z.infer<typeof PlaneProjectSchema>;

/** A Plane cycle. */
export type PlaneCycle = z.infer<typeof PlaneCycleSchema>;

/** A Plane user. */
export type PlaneUser = z.infer<typeof PlaneUserSchema>;
