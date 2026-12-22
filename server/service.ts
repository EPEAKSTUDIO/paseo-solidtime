/**
 * Everything the server side does, wired to Paseo in index.server.ts:
 * - attention beats → stretches per workspace → the person's Solidtime entries;
 * - agent turns → runs per agent → entries of the provider's placeholder member (stats);
 * - the workspace → Solidtime project mapping (workspace metadata) and repo defaults (store).
 */
import type { PluginHookContext } from "@getpaseo/plugin/server";
import { BEAT_SECONDS, METADATA_KEY, WorkspaceMappingSchema } from "../shared/contracts";
import type { ProjectSummary, Settings, WorkspaceMapping } from "../shared/contracts";
import { SolidtimeClient, SolidtimeError, colorFor, pickMembership } from "./solidtime";
import type { Project } from "./solidtime";
import { Store } from "./store";
import type { TimeRecord } from "./store";
import { bestMatch } from "./suggest";
import { AttentionTracker, providerFamily, solidtimeTime } from "./tracker";
import type { TrackerEvent } from "./tracker";

/**
 * Paseo's API as the plugin SDK hands it to hooks and handlers. Read off the SDK: the plugin's
 * build resolves only what the SDK provides, not `@getpaseo/client` itself.
 */
type PaseoApi = PluginHookContext["paseo"];

const BEAT_MS = BEAT_SECONDS * 1000;
/** Two missed beats and a bit: the person left, or the tab is gone. */
const GAP_MS = BEAT_MS * 2 + 15_000;
/** Used until settings load; then the `syncMinutes` setting. */
const DEFAULT_SYNC_MINUTES = 1;
const PROJECTS_TTL_MS = 10 * 60 * 1000;
const WORKSPACE_TTL_MS = 60 * 1000;
/** Turns of one agent closer than this make one run. */
const AGENT_GAP_MS = 5 * 60 * 1000;
const TAG_NAME = "paseo";

interface Account {
  client: SolidtimeClient;
  orgId: string;
  orgName: string;
  memberId: string;
  /** The person's role in the organization: only Owner, Admin and Manager may create projects. */
  role: string;
  userName: string;
  tagId: string | null;
  projects: (Project & { clientName: string | null })[];
  clients: { id: string; name: string }[];
  projectsAt: number;
}

/** Solidtime roles with `projects:create` and `clients:create` (employees and placeholders have neither). */
const PROJECT_CREATOR_ROLES = new Set(["owner", "admin", "manager"]);
const CLIENT_CREATOR_ROLES = new Set(["owner", "admin", "manager"]);

interface WorkspaceInfo {
  id: string;
  title: string;
  repoName: string | null;
  mapping: WorkspaceMapping | null;
  at: number;
}

export interface Logger {
  info(message: string): void;
  warn(message: string): void;
}

function parseMapping(metadata: unknown): WorkspaceMapping | null {
  const raw = (metadata as Record<string, unknown> | null | undefined)?.[METADATA_KEY];
  const parsed = WorkspaceMappingSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

export class TimeService {
  readonly store: Store;
  private settings: Settings | null = null;
  private account: Account | null = null;
  private accountError: string | null = null;
  private organizations: { id: string; name: string }[] = [];
  private accountLoading: Promise<Account | null> | null = null;
  private agentClient: { client: SolidtimeClient; members: Map<string, string> } | null = null;
  private tracker: AttentionTracker;
  private workspaces = new Map<string, WorkspaceInfo>();
  private syncing: Promise<void> | null = null;
  private timers: ReturnType<typeof setInterval>[] = [];
  private syncTimer: ReturnType<typeof setInterval> | null = null;
  private syncMinutes = 0;

  constructor(
    private readonly log: Logger,
    store?: Store,
    private readonly now: () => number = Date.now,
  ) {
    this.store = store ?? new Store();
    this.tracker = new AttentionTracker({ beatMs: BEAT_MS, gapMs: GAP_MS });
  }

  async start(): Promise<void> {
    await this.store.load();
    const open = this.store.data.open;
    this.tracker = new AttentionTracker({ beatMs: BEAT_MS, gapMs: GAP_MS }, open);
    this.apply(this.tracker.tick(this.now()));
    this.timers.push(setInterval(() => this.apply(this.tracker.tick(this.now())), 10_000));
    this.scheduleSync(this.settings?.syncMinutes ?? DEFAULT_SYNC_MINUTES);
  }

  /** Writes pending time every `minutes`, in one pass (one request per new or grown entry). */
  private scheduleSync(minutes: number): void {
    if (this.syncTimer && minutes === this.syncMinutes) return;
    if (this.syncTimer) clearInterval(this.syncTimer);
    this.syncMinutes = minutes;
    this.syncTimer = setInterval(() => void this.sync(), minutes * 60_000);
  }

  async stop(): Promise<void> {
    for (const t of this.timers) clearInterval(t);
    this.timers = [];
    if (this.syncTimer) clearInterval(this.syncTimer);
    this.syncTimer = null;
    this.apply(this.tracker.closeNow(this.now()));
    await this.sync().catch(() => {});
    await this.store.flush();
  }

  setSettings(settings: Settings | null): void {
    const before = this.settings;
    this.settings = settings;
    if (
      !before ||
      !settings ||
      before.baseUrl !== settings.baseUrl ||
      before.apiToken !== settings.apiToken ||
      before.organizationId !== settings.organizationId
    ) {
      this.account = null;
      this.accountError = null;
    }
    if (
      !before ||
      !settings ||
      before.agentApiToken !== settings.agentApiToken ||
      before.baseUrl !== settings.baseUrl
    ) {
      this.agentClient = null;
    }
    if (settings && !settings.trackAttention) this.apply(this.tracker.closeNow(this.now()));
    if (this.syncTimer && settings) this.scheduleSync(settings.syncMinutes);
    void this.sync();
  }

  // ---------------------------------------------------------------- account

  get configured(): boolean {
    return Boolean(this.settings?.apiToken.trim() && this.settings.baseUrl.trim());
  }

  async getAccount(force = false): Promise<Account | null> {
    const settings = this.settings;
    if (!settings?.apiToken.trim() || !settings.baseUrl.trim()) return null;
    if (this.account && !force) {
      if (this.now() - this.account.projectsAt > PROJECTS_TTL_MS) void this.refreshProjects(this.account);
      return this.account;
    }
    if (this.accountLoading) return this.accountLoading;
    this.accountLoading = (async () => {
      try {
        const client = new SolidtimeClient(settings.baseUrl, settings.apiToken.trim());
        const [me, memberships] = await Promise.all([client.me(), client.memberships()]);
        this.organizations = memberships.map((m) => ({ id: m.organizationId, name: m.organizationName }));
        const membership = pickMembership(memberships, settings.organizationId);
        if (!membership) throw new SolidtimeError("You are not a member of the chosen organization", 403);
        const tags = await client.tags(membership.organizationId).catch(() => []);
        const account: Account = {
          client,
          orgId: membership.organizationId,
          orgName: membership.organizationName,
          memberId: membership.memberId,
          role: membership.role,
          userName: me.name,
          tagId: tags.find((t) => t.name.toLowerCase() === TAG_NAME)?.id ?? null,
          projects: [],
          clients: [],
          projectsAt: 0,
        };
        await this.refreshProjects(account);
        this.account = account;
        this.accountError = null;
        return account;
      } catch (error) {
        this.accountError = (error as Error).message;
        this.log.warn(`solidtime account: ${this.accountError}`);
        return null;
      } finally {
        this.accountLoading = null;
      }
    })();
    return this.accountLoading;
  }

  private async refreshProjects(account: Account): Promise<void> {
    account.projectsAt = this.now();
    const [projects, clients] = await Promise.all([
      account.client.projects(account.orgId),
      account.client.clients(account.orgId).catch(() => []),
    ]);
    account.clients = [...clients].sort((a, b) => a.name.localeCompare(b.name));
    const clientNames = new Map(clients.map((c) => [c.id, c.name]));
    account.projects = projects
      .filter((p) => !p.isArchived)
      .map((p) => ({ ...p, clientName: p.clientId ? (clientNames.get(p.clientId) ?? null) : null }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  async listProjects(query: string, refresh: boolean) {
    const account = await this.getAccount();
    if (!account) {
      return {
        projects: [] as ProjectSummary[],
        clients: [],
        canCreateProjects: false,
        canCreateClients: false,
        error: this.accountError ?? "Add your Solidtime API token in Settings",
      };
    }
    if (refresh) await this.refreshProjects(account).catch(() => {});
    const q = query.trim().toLowerCase();
    const projects = account.projects
      .filter((p) => !q || `${p.name} ${p.clientName ?? ""}`.toLowerCase().includes(q))
      .map((p) => this.summary(p));
    return {
      projects,
      clients: account.clients,
      canCreateProjects: PROJECT_CREATOR_ROLES.has(account.role),
      canCreateClients: CLIENT_CREATOR_ROLES.has(account.role),
      error: null,
    };
  }

  /** A new project (and its client, when new), with the person's own token. */
  async createProject(input: {
    name: string;
    clientId: string | null;
    newClientName: string | null;
    billable: boolean;
    isPublic: boolean;
  }): Promise<{ project: ProjectSummary | null; error: string | null }> {
    const account = await this.getAccount();
    if (!account) return { project: null, error: this.accountError ?? "Solidtime not connected" };
    if (!PROJECT_CREATOR_ROLES.has(account.role)) {
      return { project: null, error: "Your Solidtime role can't create projects: ask an admin" };
    }
    const newClient = input.newClientName?.trim();
    const existingClient = newClient
      ? account.clients.find((c) => c.name.toLowerCase() === newClient.toLowerCase())
      : undefined;
    if (newClient && !existingClient && !CLIENT_CREATOR_ROLES.has(account.role)) {
      return { project: null, error: "Your Solidtime role can't create clients: ask an admin" };
    }
    try {
      let clientId = input.clientId;
      if (newClient) {
        clientId = existingClient
          ? existingClient.id
          : (await account.client.createClient(account.orgId, newClient)).id;
        if (!clientId) throw new Error("Solidtime did not return the new client");
      }
      const created = await account.client.createProject(account.orgId, {
        name: input.name.trim(),
        color: colorFor(input.name.trim()),
        is_billable: input.billable,
        client_id: clientId,
        is_public: input.isPublic,
      });
      if (!created?.id) throw new Error("Solidtime did not return the new project");
      await this.refreshProjects(account).catch(() => {});
      const project = this.project(created.id) ?? { ...created, clientName: null };
      return { project: this.summary(project), error: null };
    } catch (error) {
      return { project: null, error: (error as Error).message };
    }
  }

  private summary(p: Project & { clientName: string | null }): ProjectSummary {
    return { id: p.id, name: p.name, clientName: p.clientName, color: p.color, billable: p.isBillable };
  }

  private project(id: string | null): (Project & { clientName: string | null }) | null {
    if (!id) return null;
    return this.account?.projects.find((p) => p.id === id) ?? null;
  }

  // ---------------------------------------------------------------- mapping

  /** The workspace's title, repo and mapping; suggests and stores a mapping when it has none. */
  async workspace(paseo: PaseoApi, workspaceId: string, fresh = false): Promise<WorkspaceInfo | null> {
    const cached = this.workspaces.get(workspaceId);
    if (cached && !fresh && this.now() - cached.at < WORKSPACE_TTL_MS) return cached;
    const descriptor = await paseo.workspaces
      .ref(workspaceId)
      .refresh()
      .catch(() => null);
    if (!descriptor) return cached ?? null;
    const info: WorkspaceInfo = {
      id: workspaceId,
      title: descriptor.title || descriptor.name || "Paseo workspace",
      repoName: descriptor.projectDisplayName || null,
      mapping: parseMapping(descriptor.metadata),
      at: this.now(),
    };
    if (!info.mapping) {
      const suggestion = await this.suggest(info.repoName);
      if (suggestion.project || this.account) {
        // Only store once Solidtime answered: a suggestion made without the project list is no guess.
        info.mapping = {
          mode: "suggested",
          projectId: suggestion.project?.id ?? null,
          projectName: suggestion.project?.name ?? null,
          reason: suggestion.reason,
          at: new Date(this.now()).toISOString(),
        };
        await paseo.workspaces
          .ref(workspaceId)
          .setMetadata({ [METADATA_KEY]: info.mapping })
          .catch((error) => this.log.warn(`setMetadata ${workspaceId}: ${(error as Error).message}`));
      }
    }
    this.workspaces.set(workspaceId, info);
    return info;
  }

  async suggest(repoName: string | null): Promise<{ project: ProjectSummary | null; reason: string | null }> {
    const account = await this.getAccount();
    if (!account || !repoName) return { project: null, reason: null };
    const repoDefault = this.store.data.repoDefaults[repoName.toLowerCase()];
    if (repoDefault) {
      const p = this.project(repoDefault.projectId);
      if (p) return { project: this.summary(p), reason: `default for ${repoName}` };
    }
    const match = bestMatch(repoName, account.projects);
    const p = match ? this.project(match.id) : null;
    return p ? { project: this.summary(p), reason: "name match" } : { project: null, reason: null };
  }

  /**
   * A new workspace: suggest a project when the New workspace form set none (agents and the CLI
   * create workspaces too), and make the first project picked for a repo that repo's default.
   */
  async workspaceCreated(paseo: PaseoApi, workspaceId: string): Promise<void> {
    const info = await this.workspace(paseo, workspaceId, true);
    const mapping = info?.mapping;
    if (!info?.repoName || mapping?.mode !== "confirmed" || !mapping.projectId || !mapping.projectName) return;
    const key = info.repoName.toLowerCase();
    if (this.store.data.repoDefaults[key]) return;
    this.store.data.repoDefaults[key] = {
      projectId: mapping.projectId,
      projectName: mapping.projectName,
      at: new Date(this.now()).toISOString(),
    };
    this.store.save();
  }

  repoDefault(repoName: string | null): { projectId: string; projectName: string } | null {
    if (!repoName) return null;
    const d = this.store.data.repoDefaults[repoName.toLowerCase()];
    return d ? { projectId: d.projectId, projectName: d.projectName } : null;
  }

  logged(workspaceId: string): { seconds: number; entries: number } {
    const records = this.store.data.records.filter((r) => r.kind === "person" && r.workspaceId === workspaceId);
    return {
      seconds: Math.round(records.reduce((sum, r) => sum + (r.end - r.start), 0) / 1000),
      entries: records.length,
    };
  }

  async setMapping(
    paseo: PaseoApi,
    input: {
      workspaceId: string;
      mode: "confirmed" | "off";
      projectId: string | null;
      makeRepoDefault: boolean;
      moveExisting: boolean;
    },
  ): Promise<{ mapping: WorkspaceMapping; moved: number; error: string | null }> {
    const account = await this.getAccount();
    const project = this.project(input.projectId);
    if (input.mode === "confirmed" && input.projectId && !project) {
      return {
        mapping: { mode: "suggested", projectId: null, projectName: null, at: new Date(this.now()).toISOString() },
        moved: 0,
        error: account ? "Unknown Solidtime project" : (this.accountError ?? "Solidtime not connected"),
      };
    }
    const mapping: WorkspaceMapping = {
      mode: input.mode,
      projectId: input.mode === "off" ? null : (project?.id ?? null),
      projectName: input.mode === "off" ? null : (project?.name ?? null),
      reason: null,
      at: new Date(this.now()).toISOString(),
    };
    await paseo.workspaces.ref(input.workspaceId).setMetadata({ [METADATA_KEY]: mapping });
    const info = await this.workspace(paseo, input.workspaceId, true);
    if (info) info.mapping = mapping;

    if (input.makeRepoDefault && info?.repoName && project) {
      this.store.data.repoDefaults[info.repoName.toLowerCase()] = {
        projectId: project.id,
        projectName: project.name,
        at: mapping.at,
      };
    }

    let moved = 0;
    const open = this.store.data.open;
    if (open && open.workspaceId === input.workspaceId) {
      if (input.mode === "off") this.apply(this.tracker.closeNow(this.now()));
      else open.projectId = mapping.projectId;
    }
    if (input.moveExisting && input.mode === "confirmed") {
      for (const r of this.store.data.records) {
        if (r.workspaceId !== input.workspaceId || r.projectId === mapping.projectId || r.error) continue;
        r.projectId = mapping.projectId;
        r.dirty = true;
        moved += 1;
      }
    }
    this.store.save();
    void this.sync();
    return { mapping, moved, error: null };
  }

  // ---------------------------------------------------------------- attention

  /** Shortest stretch worth an entry: shorter on phones, where looks last seconds. */
  private minMs(record: { mobile?: boolean }): number {
    const seconds = record.mobile
      ? (this.settings?.minEntrySecondsMobile ?? 10)
      : (this.settings?.minEntrySeconds ?? 60);
    return seconds * 1000;
  }

  leave(workspaceId: string, agoMs = 0): boolean {
    const now = this.now();
    const events = this.tracker.leave(now, workspaceId, now - agoMs);
    this.apply(events);
    return events.length > 0;
  }

  async beat(paseo: PaseoApi, workspaceId: string, platform: "web" | "ios" | "android" = "web"): Promise<boolean> {
    if (!this.settings?.trackAttention || !this.configured) return false;
    const info = await this.workspace(paseo, workspaceId);
    if (!info) return false;
    if (info.mapping?.mode === "off") {
      // Looking at an untracked workspace still ends the stretch on the previous one.
      this.apply(this.tracker.closeNow(this.now()));
      return false;
    }
    this.apply(this.tracker.beat(this.now(), workspaceId, platform !== "web"), info);
    return true;
  }

  private apply(events: TrackerEvent[], info?: WorkspaceInfo): void {
    if (events.length === 0) return;
    let closed = false;
    for (const event of events) {
      if (event.type === "started") {
        const projectId = info?.mapping?.projectId ?? null;
        this.store.data.open = {
          ...event.segment,
          workspaceTitle: info?.title ?? "Paseo workspace",
          repoName: info?.repoName ?? null,
          projectId,
        };
        this.store.data.records.push({
          id: event.segment.id,
          kind: "person",
          mobile: Boolean(event.segment.mobile),
          workspaceId: event.segment.workspaceId,
          workspaceTitle: info?.title ?? "Paseo workspace",
          repoName: info?.repoName ?? null,
          projectId,
          start: event.segment.start,
          end: event.segment.start + BEAT_MS,
          entryId: null,
          dirty: true,
          error: null,
          attempts: 0,
        });
      } else if (event.type === "extended") {
        const open = this.store.data.open;
        if (open) {
          open.last = event.segment.last;
          if (info) {
            // The mapping may have changed on another client since the stretch started.
            open.workspaceTitle = info.title;
            open.projectId = info.mapping?.projectId ?? null;
          }
        }
        const record = this.record(event.segment.id);
        if (record) {
          record.end = event.segment.last + BEAT_MS;
          record.mobile = Boolean(event.segment.mobile);
          if (info) record.workspaceTitle = info.title;
          if (open) record.projectId = open.projectId;
          record.dirty = true;
        }
      } else {
        closed = true;
        if (this.store.data.open?.id === event.segment.id) this.store.data.open = null;
        const record = this.record(event.segment.id);
        if (record) {
          record.end = event.end;
          record.dirty = true;
          if (record.end - record.start < this.minMs(record) && !record.entryId) {
            this.store.data.records = this.store.data.records.filter((r) => r !== record);
          }
        }
      }
    }
    this.store.save();
    if (closed) void this.sync();
  }

  private record(id: string): TimeRecord | undefined {
    return this.store.data.records.find((r) => r.id === id);
  }

  // ---------------------------------------------------------------- agents

  /** The Paseo API from the latest hook or request: the plugin gets none at start. */
  private paseo: PaseoApi | null = null;
  private turnsReconciled = false;
  /** Turns this process saw start: only turns saved before a restart need checking with Paseo. */
  private turnsSeenStarting = new Set<string>();

  usePaseo(paseo: PaseoApi): void {
    this.paseo = paseo;
  }

  turnStarted(
    agent: { id: string; provider: string; workspaceId: string | null; background: boolean },
    turnId: string | null = null,
    paseo?: PaseoApi,
  ): void {
    if (paseo) this.paseo = paseo;
    if (!this.settings?.trackAgents || agent.background || !agent.workspaceId) return;
    const now = this.now();
    this.turnsSeenStarting.add(agent.id);
    this.store.data.turns[agent.id] = {
      start: now,
      provider: agent.provider,
      workspaceId: agent.workspaceId,
      turnId,
      recordId: null,
      seen: now,
    };
    this.store.save();
  }

  async turnEnded(paseo: PaseoApi, agent: { id: string }): Promise<void> {
    this.paseo = paseo;
    await this.extendTurn(paseo, agent.id, this.now(), true);
  }

  /**
   * Writes a running (or finished) turn into its agent record: the record's end moves to `end`.
   * Turns of one agent less than AGENT_GAP_MS apart share a record.
   */
  private async extendTurn(paseo: PaseoApi, agentId: string, end: number, finished: boolean): Promise<void> {
    const turn = this.store.data.turns[agentId];
    if (!turn) return;
    if (finished) delete this.store.data.turns[agentId];
    else turn.seen = end;
    this.store.save();
    if (!this.settings?.trackAgents) return;
    if (!turn.recordId && end - turn.start < 5_000) return;
    const info = await this.workspace(paseo, turn.workspaceId);
    if (!info || info.mapping?.mode === "off") return;
    const hasToken = Boolean(this.settings.agentApiToken.trim());
    let record = turn.recordId ? this.record(turn.recordId) : undefined;
    if (!record) {
      const previous = [...this.store.data.records]
        .reverse()
        .find((r) => r.kind === "agent" && r.agentId === agentId && r.workspaceId === turn.workspaceId);
      if (previous && !previous.error && turn.start - previous.end <= AGENT_GAP_MS) {
        record = previous;
        record.turns = (record.turns ?? 1) + 1;
      } else {
        record = {
          id: `agent:${agentId}:${turn.start}`,
          kind: "agent",
          workspaceId: turn.workspaceId,
          workspaceTitle: info.title,
          repoName: info.repoName,
          projectId: info.mapping?.projectId ?? null,
          start: turn.start,
          end,
          provider: providerFamily(turn.provider),
          agentId,
          turns: 1,
          entryId: null,
          dirty: hasToken,
          error: null,
          attempts: 0,
        };
        this.store.data.records.push(record);
      }
      const live = this.store.data.turns[agentId];
      if (live) live.recordId = record.id;
    }
    record.end = Math.max(record.end, end);
    record.projectId = info.mapping?.projectId ?? record.projectId;
    record.dirty = hasToken;
    this.store.save();
  }

  /**
   * Before each write: running turns' entries grow to now. The first time (after a start or
   * restart), also checks Paseo's running agents: a turn that ended while the plugin was down
   * ends where it was last seen, and a turn that started while it was down is picked up from
   * its real start.
   */
  async touchTurns(): Promise<void> {
    const paseo = this.paseo;
    if (!paseo) return;
    if (!this.turnsReconciled) {
      this.turnsReconciled = true;
      await this.reconcileTurns(paseo).catch((error) =>
        this.log.warn(`solidtime agent turns: ${(error as Error).message}`),
      );
    }
    const now = this.now();
    for (const agentId of Object.keys(this.store.data.turns)) {
      await this.extendTurn(paseo, agentId, now, false);
    }
  }

  private async reconcileTurns(paseo: PaseoApi): Promise<void> {
    const result = await paseo.agents.list({ filter: { statuses: ["running"] } });
    const running = new Map(
      result.entries.filter((e) => e.agent.status === "running").map((e) => [e.agent.id, e.agent]),
    );
    for (const [agentId, turn] of Object.entries(this.store.data.turns)) {
      if (this.turnsSeenStarting.has(agentId)) continue;
      const agent = running.get(agentId);
      const turnId = agent?.activeTurn?.turnId ?? null;
      const sameTurn = agent && (!turn.turnId || !turnId || turn.turnId === turnId);
      if (!sameTurn) await this.extendTurn(paseo, agentId, turn.seen, true);
    }
    if (!this.settings?.trackAgents) return;
    for (const agent of running.values()) {
      if (this.store.data.turns[agent.id] || agent.background || !agent.workspaceId) continue;
      const startedAt = agent.activeTurn?.startedAt ? Date.parse(agent.activeTurn.startedAt) : NaN;
      if (!Number.isFinite(startedAt)) continue;
      this.store.data.turns[agent.id] = {
        start: Math.min(startedAt, this.now()),
        provider: agent.provider,
        workspaceId: agent.workspaceId,
        turnId: agent.activeTurn?.turnId ?? null,
        recordId: null,
        seen: this.now(),
      };
    }
    this.store.save();
  }

  private async agentMember(provider: string): Promise<{ client: SolidtimeClient; memberId: string } | null> {
    const settings = this.settings;
    const account = this.account;
    if (!settings?.agentApiToken.trim() || !account) return null;
    if (!this.agentClient) {
      const client = new SolidtimeClient(settings.baseUrl, settings.agentApiToken.trim());
      const members = await client.members(account.orgId);
      this.agentClient = {
        client,
        // "Ai - Claude" → "claude": an optional "Ai - " prefix keeps placeholders apart from people.
        members: new Map(
          members
            .filter((m) => m.isPlaceholder)
            .map((m) => [
              m.name
                .trim()
                .toLowerCase()
                .replace(/^ai\s*-\s*/, ""),
              m.id,
            ]),
        ),
      };
    }
    const memberId =
      this.agentClient.members.get(provider) ??
      [...this.agentClient.members.entries()].find(([name]) => name.startsWith(provider))?.[1];
    return memberId ? { client: this.agentClient.client, memberId } : null;
  }

  // ---------------------------------------------------------------- sync

  /** Writes now; a request during a write runs once more after it, so nothing is skipped. */
  sync(): Promise<void> {
    if (this.syncing) {
      this.syncAgain ??= this.syncing.then(() => {
        this.syncAgain = null;
        return this.sync();
      });
      return this.syncAgain;
    }
    this.syncing = this.syncOnce().finally(() => {
      this.syncing = null;
    });
    return this.syncing;
  }
  private syncAgain: Promise<void> | null = null;

  private description(record: TimeRecord, account: Account): string {
    const title = record.workspaceTitle.trim();
    const where =
      record.repoName && !title.toLowerCase().includes(record.repoName.toLowerCase())
        ? `${record.repoName} · ${title}`
        : title;
    if (record.kind === "agent") {
      const label = record.provider ? record.provider[0]!.toUpperCase() + record.provider.slice(1) : "Agent";
      return `${label} · ${where} (for ${account.userName}, ${record.turns ?? 1} turns)`.slice(0, 5000);
    }
    return (account.tagId ? where : `Paseo · ${where}`).slice(0, 5000);
  }

  private async syncOnce(): Promise<void> {
    await this.touchTurns().catch((error) => this.log.warn(`solidtime agent turns: ${(error as Error).message}`));
    const account = await this.getAccount();
    if (!account) return;
    const openId = this.store.data.open?.id;
    for (const record of this.store.data.records) {
      if (!record.dirty || record.error) continue;
      // An open stretch is created once it is long enough to be kept.
      if (!record.entryId && record.kind === "person" && record.end - record.start < this.minMs(record)) {
        if (record.id !== openId) record.dirty = false;
        continue;
      }
      try {
        let client = account.client;
        let memberId = account.memberId;
        if (record.kind === "agent") {
          const member = await this.agentMember(record.provider ?? "");
          if (!member) {
            record.dirty = false;
            record.error = this.settings?.agentApiToken.trim()
              ? `No placeholder member named "${record.provider}" in Solidtime`
              : null;
            continue;
          }
          client = member.client;
          memberId = member.memberId;
        }
        const project = this.project(record.projectId);
        const fields = {
          project_id: project?.id ?? null,
          start: solidtimeTime(record.start),
          end: solidtimeTime(Math.max(record.end, record.start + 1000)),
          billable: record.kind === "person" ? (project?.isBillable ?? false) : false,
          description: this.description(record, account),
        };
        if (record.entryId) {
          await client.updateTimeEntry(account.orgId, record.entryId, fields);
        } else {
          const created = await client.createTimeEntry(account.orgId, {
            member_id: memberId,
            ...fields,
            tags: account.tagId ? [account.tagId] : null,
          });
          record.entryId = created.id;
        }
        record.dirty = false;
        record.attempts = 0;
      } catch (error) {
        const e = error as SolidtimeError;
        record.attempts += 1;
        if (e instanceof SolidtimeError && e.transient) {
          this.log.warn(`solidtime sync ${record.id}: ${e.message} (will retry)`);
          if (e.status === 429) break;
          continue;
        }
        // Deleted or refused in Solidtime: the person's edit wins, never fight it.
        record.error = e.status === 404 ? "Deleted in Solidtime" : e.message;
        record.dirty = false;
        this.log.warn(`solidtime sync ${record.id}: ${record.error}`);
      }
    }
    this.store.save();
  }

  // ---------------------------------------------------------------- status

  async status() {
    const account = await this.getAccount();
    const midnight = new Date(this.now());
    midnight.setHours(0, 0, 0, 0);
    const today = this.store.data.records.filter((r) => r.kind === "person" && r.end > midnight.getTime());
    const open = this.store.data.open;
    return {
      configured: this.configured,
      connected: Boolean(account),
      error: this.configured ? this.accountError : null,
      userName: account?.userName ?? null,
      organizationName: account?.orgName ?? null,
      organizationId: account?.orgId ?? null,
      organizations: this.organizations,
      today: {
        seconds: Math.round(today.reduce((s, r) => s + (r.end - Math.max(r.start, midnight.getTime())), 0) / 1000),
        entries: today.length,
      },
      current: open
        ? {
            workspaceId: open.workspaceId,
            projectName: this.project(open.projectId)?.name ?? null,
            since: new Date(open.start).toISOString(),
          }
        : null,
      pendingWrites: this.store.data.records.filter((r) => r.dirty && !r.error).length,
    };
  }
}
