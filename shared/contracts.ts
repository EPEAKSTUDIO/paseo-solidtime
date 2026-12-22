import { defineRpc } from "@getpaseo/plugin";
import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

/** Workspace metadata key this plugin owns. Paseo never reads it. */
export const METADATA_KEY = "solidtime";

/**
 * What a workspace logs to, stored on the workspace (`metadata.solidtime`).
 * - `confirmed`: the person picked (or accepted) the project.
 * - `suggested`: the plugin guessed; time is logged there until someone confirms or changes it.
 * - `off`: this workspace is not tracked.
 */
export const WorkspaceMappingSchema = z.object({
  mode: z.enum(["confirmed", "suggested", "off"]),
  projectId: z.string().nullable(),
  projectName: z.string().nullable(),
  /** Why the plugin suggested it, for the picker ("repo default", "name match"). */
  reason: z.string().nullable().optional(),
  at: z.string(),
});
export type WorkspaceMapping = z.infer<typeof WorkspaceMappingSchema>;

/** Settings live on the daemon (`host`): one personal daemon is one person. */
export const settingsDefinition = defineSettings({
  id: "solidtime",
  scope: "host",
  version: 1,
  schema: z.object({
    /** Your Solidtime server: https://app.solidtime.io (cloud) or your own. Empty: not set up. */
    baseUrl: z.string().default(""),
    /** Personal access token (Solidtime → Profile → API tokens). */
    apiToken: z.string().default(""),
    /** Empty: the first organization the token's user belongs to. */
    organizationId: z.string().default(""),
    /** Stop counting after this long without keyboard / mouse / touch in Paseo. */
    idleMinutes: z.number().int().min(1).max(60).default(5),
    /** A stretch shorter than this on one workspace is not logged. */
    minEntrySeconds: z.number().int().min(0).max(900).default(60),
    /** The same on iOS and Android, where people flick through tabs quickly. */
    minEntrySecondsMobile: z.number().int().min(0).max(900).default(10),
    /** How often pending time is written to Solidtime, in one pass (minutes). */
    syncMinutes: z.number().int().min(1).max(60).default(1),
    /** Log the person's attention to Solidtime. Off: nothing is sent. */
    trackAttention: z.boolean().default(true),
    /**
     * Agent stats: turn time per provider, logged as Solidtime placeholder members ("Claude",
     * "Codex", "Antigravity"), never as the person's time. Needs `agentApiToken`.
     */
    trackAgents: z.boolean().default(true),
    /**
     * Token of a Solidtime service user with the Manager (or Admin) role: only those may log time
     * for placeholder members. Empty: agent turns are kept on the daemon only.
     */
    agentApiToken: z.string().default(""),
  }),
});
export type Settings = z.output<typeof settingsDefinition.schema>;

const ProjectSchema = z.object({
  id: z.string(),
  name: z.string(),
  clientName: z.string().nullable(),
  color: z.string().nullable(),
  billable: z.boolean(),
});
export type ProjectSummary = z.infer<typeof ProjectSchema>;

/** The client says "the person is looking at this agent's tab". One every BEAT_SECONDS. */
export const BEAT_SECONDS = 30;
export const beatRpc = defineRpc({
  name: "solidtime.beat",
  input: z.object({
    workspaceId: z.string(),
    agentId: z.string().nullable(),
    clientId: z.string(),
    platform: z.enum(["web", "ios", "android"]).default("web"),
  }),
  output: z.object({ ok: z.boolean() }),
});

/**
 * The client left the workspace's agent tab (tab closed, app in the background, page hidden): the
 * stretch ends now instead of a beat later. Matters on phones, where looks last seconds.
 */
export const leaveRpc = defineRpc({
  name: "solidtime.leave",
  input: z.object({
    workspaceId: z.string(),
    clientId: z.string(),
    /**
     * How long ago the person left, measured on the client (the app waits a moment before saying
     * so). A duration, not a time, so a client clock that is off does not matter.
     */
    agoMs: z.number().int().min(0).max(60_000).default(0),
  }),
  output: z.object({ ok: z.boolean() }),
});

/** The client's account state, for the settings screen. */
export const statusRpc = defineRpc({
  name: "solidtime.status",
  input: z.object({}),
  output: z.object({
    configured: z.boolean(),
    connected: z.boolean(),
    error: z.string().nullable(),
    userName: z.string().nullable(),
    organizationName: z.string().nullable(),
    organizationId: z.string().nullable(),
    /** Every organization the token's user belongs to, for the settings choice. */
    organizations: z.array(z.object({ id: z.string(), name: z.string() })),
    today: z.object({ seconds: z.number(), entries: z.number() }),
    current: z.object({ workspaceId: z.string(), projectName: z.string().nullable(), since: z.string() }).nullable(),
    pendingWrites: z.number(),
  }),
});

export const projectsRpc = defineRpc({
  name: "solidtime.projects",
  input: z.object({ query: z.string().default(""), refresh: z.boolean().default(false) }),
  output: z.object({
    projects: z.array(ProjectSchema),
    /** Every client of the organization, for the new-project form. */
    clients: z.array(z.object({ id: z.string(), name: z.string() })),
    /** The person's Solidtime role may create projects (Owner, Admin, Manager): else the picker hides it. */
    canCreateProjects: z.boolean(),
    /** The person's Solidtime role may create clients (Owner, Admin, Manager): else the form only offers existing ones. */
    canCreateClients: z.boolean(),
    error: z.string().nullable(),
  }),
});

/** Creates a project (and its client, when new) with the person's own token. */
export const createProjectRpc = defineRpc({
  name: "solidtime.project.create",
  input: z.object({
    name: z.string().trim().min(1).max(255),
    /** An existing client, or none. */
    clientId: z.string().nullable(),
    /** A client to create first; wins over `clientId`. */
    newClientName: z.string().trim().max(255).nullable(),
    billable: z.boolean(),
    /** Visible to every member: employees only see public projects and their own. */
    isPublic: z.boolean(),
  }),
  output: z.object({ project: ProjectSchema.nullable(), error: z.string().nullable() }),
});

/** The mapping of a workspace, computing (and storing) a suggestion when it has none. */
export const workspaceMappingRpc = defineRpc({
  name: "solidtime.workspace.get",
  input: z.object({ workspaceId: z.string() }),
  output: z.object({
    mapping: WorkspaceMappingSchema.nullable(),
    repoName: z.string().nullable(),
    repoDefault: z.object({ projectId: z.string(), projectName: z.string() }).nullable(),
    loggedSeconds: z.number(),
    loggedEntries: z.number(),
  }),
});

export const setWorkspaceMappingRpc = defineRpc({
  name: "solidtime.workspace.set",
  input: z.object({
    workspaceId: z.string(),
    mode: z.enum(["confirmed", "off"]),
    projectId: z.string().nullable(),
    /** Also make it the default for new workspaces of this repo. */
    makeRepoDefault: z.boolean().default(false),
    /** Move the time already logged from this workspace to the new project. */
    moveExisting: z.boolean().default(true),
  }),
  output: z.object({ mapping: WorkspaceMappingSchema, moved: z.number(), error: z.string().nullable() }),
});

/** Suggestion for the New workspace field, before the workspace exists. */
export const suggestForProjectRpc = defineRpc({
  name: "solidtime.suggest",
  input: z.object({ paseoProjectId: z.string(), paseoProjectName: z.string() }),
  output: z.object({
    project: ProjectSchema.nullable(),
    reason: z.string().nullable(),
  }),
});
