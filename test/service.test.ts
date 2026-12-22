/**
 * The service end to end, against a fake Solidtime (global fetch) and a fake Paseo API.
 */
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { TimeService } from "../server/service";
import { Store } from "../server/store";
import type { Settings } from "../shared/contracts";

const ORG = "org-1";
const ME = "member-me";

interface Entry {
  id: string;
  member_id: string;
  project_id: string | null;
  start: string;
  end: string;
  billable: boolean;
  description: string | null;
  tags: string[] | null;
  token: string;
}

function fakeSolidtime(role = "employee") {
  const entries = new Map<string, Entry>();
  const created: { clients: { id: string; name: string }[]; projects: any[] } = { clients: [], projects: [] };
  const calls: string[] = [];
  let down = false;
  const page = (data: unknown[]) => ({ data, meta: { current_page: 1, last_page: 1 } });
  const fetchImpl = async (url: string, init: { method: string; headers: Record<string, string>; body?: string }) => {
    const path = new URL(url).pathname.replace("/api/v1", "");
    calls.push(`${init.method} ${path}`);
    if (down) throw new Error("ECONNREFUSED");
    const token = init.headers.Authorization!.replace("Bearer ", "");
    const ok = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
    if (token === "bad") return ok({ message: "Unauthenticated." }, 401);
    if (path === "/users/me") return ok({ data: { id: "u1", name: "Alex", email: "t@x" } });
    if (path === "/users/me/memberships")
      return ok({ data: [{ id: ME, role, organization: { id: ORG, name: "Acme" } }] });
    if (path === `/organizations/${ORG}/projects` && init.method === "POST") {
      const body = JSON.parse(init.body!);
      if (created.projects.some((p) => p.name === body.name && p.client_id === body.client_id))
        return ok({ message: "A project with the same name and client already exists in the organization." }, 422);
      const project = { id: `p-new-${created.projects.length + 1}`, is_archived: false, ...body };
      created.projects.push(project);
      return ok({ data: project }, 201);
    }
    if (path === `/organizations/${ORG}/clients` && init.method === "POST") {
      const client = { id: `c-new-${created.clients.length + 1}`, name: JSON.parse(init.body!).name };
      created.clients.push(client);
      return ok({ data: client }, 201);
    }
    if (path === `/organizations/${ORG}/projects`)
      return ok(
        page([
          { id: "p-show", name: "Scoreboard", client_id: "c1", color: "#f00", is_billable: true, is_archived: false },
          { id: "p-int", name: "Acme internal", client_id: null, color: null, is_billable: false, is_archived: false },
          ...created.projects,
        ]),
      );
    if (path === `/organizations/${ORG}/clients`) return ok(page([{ id: "c1", name: "Acme" }, ...created.clients]));
    if (path === `/organizations/${ORG}/tags`) return ok(page([{ id: "tag-paseo", name: "paseo" }]));
    if (path === `/organizations/${ORG}/members`) {
      if (token !== "agent-token") return ok({ message: "Forbidden" }, 403);
      return ok(page([{ id: "m-claude", name: "Ai - Claude", is_placeholder: true }, { id: ME, name: "Alex", is_placeholder: false }]));
    }
    if (path === `/organizations/${ORG}/time-entries` && init.method === "POST") {
      const body = JSON.parse(init.body!);
      const id = `e${entries.size + 1}`;
      entries.set(id, { id, token, ...body });
      return ok({ data: { id } }, 201);
    }
    const m = path.match(/time-entries\/(.+)$/);
    if (m && init.method === "PUT") {
      const entry = entries.get(m[1]!);
      if (!entry) return ok({ message: "Not found" }, 404);
      Object.assign(entry, JSON.parse(init.body!));
      return ok({ data: entry });
    }
    return ok({ message: `unexpected ${init.method} ${path}` }, 500);
  };
  return {
    entries,
    created,
    calls,
    setDown(v: boolean) {
      down = v;
    },
    fetchImpl,
  };
}

/** Agents Paseo reports as running, for the turn checks after a restart. */
const runningAgents: { id: string; provider: string; workspaceId: string; background?: boolean; activeTurn: { turnId: string; startedAt: string } }[] = [];

function fakePaseo(workspaces: Record<string, { title: string; repo: string; metadata?: Record<string, unknown> }>) {
  const api = {
    agents: {
      async list() {
        return { entries: runningAgents.map((agent) => ({ agent: { status: "running", background: false, ...agent } })) };
      },
    },
    workspaces: {
      ref(id: string) {
        const w = workspaces[id];
        return {
          async refresh() {
            return w ? { id, title: w.title, name: w.title, projectDisplayName: w.repo, metadata: w.metadata ?? {} } : null;
          },
          async setMetadata(patch: Record<string, unknown>) {
            w!.metadata = { ...(w!.metadata ?? {}), ...patch };
          },
        };
      },
    },
  };
  return api as never;
}

const settings: Settings = {
  baseUrl: "https://time.example.com",
  apiToken: "my-token",
  organizationId: "",
  idleMinutes: 5,
  minEntrySeconds: 60,
  minEntrySecondsMobile: 10,
  syncMinutes: 1,
  trackAttention: true,
  trackAgents: true,
  agentApiToken: "",
};

async function setup(overrides: Partial<Settings> = {}, role = "employee") {
  const solidtime = fakeSolidtime(role);
  (globalThis as { fetch: unknown }).fetch = solidtime.fetchImpl;
  let clock = Date.UTC(2026, 11, 21, 9, 0, 0);
  const store = new Store(await mkdtemp(join(tmpdir(), "solidtime-test-")));
  const service = new TimeService({ info() {}, warn() {} }, store, () => clock);
  await service.start();
  service.setSettings({ ...settings, ...overrides });
  const workspaces = {
    w1: { title: "Fix the scoreboard", repo: "scoreboard.app" },
    w2: { title: "Plan Q1", repo: "acme-ops" },
  };
  const paseo = fakePaseo(workspaces);
  return {
    solidtime,
    service,
    store,
    paseo,
    workspaces,
    advance(seconds: number) {
      clock += seconds * 1000;
    },
    get clock() {
      return clock;
    },
  };
}

test("attention on a workspace becomes one finished entry on the suggested project", async (t) => {
  const s = await setup();
  t.after(() => s.service.stop());
  for (let i = 0; i < 10; i += 1) {
    assert.equal(await s.service.beat(s.paseo, "w1"), true);
    s.advance(30);
  }
  // Suggested by name and stored on the workspace.
  assert.equal((s.workspaces.w1 as any).metadata.solidtime.projectId, "p-show");
  assert.equal((s.workspaces.w1 as any).metadata.solidtime.mode, "suggested");
  await s.service.sync();
  assert.equal(s.solidtime.entries.size, 1);
  const entry = [...s.solidtime.entries.values()][0]!;
  assert.equal(entry.member_id, ME);
  assert.equal(entry.project_id, "p-show");
  assert.equal(entry.billable, true);
  assert.equal(entry.start, "2026-12-21T09:00:00Z");
  assert.equal(entry.end, "2026-12-21T09:05:00Z"); // last beat 09:04:30 + 30 s
  assert.deepEqual(entry.tags, ["tag-paseo"]);
  assert.match(entry.description!, /scoreboard\.app · Fix the scoreboard/);

  // Switching closes it at the switch; the new workspace has no match and logs without a project.
  s.advance(-15);
  await s.service.beat(s.paseo, "w2");
  for (let i = 0; i < 4; i += 1) {
    s.advance(30);
    await s.service.beat(s.paseo, "w2");
  }
  await s.service.sync();
  assert.equal(entry.end, "2026-12-21T09:04:45Z");
  assert.equal(s.solidtime.entries.size, 2);
  const second = s.solidtime.entries.get("e2")!;
  assert.equal(second.project_id, null);
  assert.equal(second.billable, false);
});

test("a quick look shorter than the minimum is not logged", async (t) => {
  const s = await setup();
  t.after(() => s.service.stop());
  await s.service.beat(s.paseo, "w1");
  s.advance(20);
  await s.service.beat(s.paseo, "w2");
  for (let i = 0; i < 4; i += 1) {
    s.advance(30);
    await s.service.beat(s.paseo, "w2");
  }
  await s.service.sync();
  assert.equal(s.solidtime.entries.size, 1);
  assert.equal([...s.solidtime.entries.values()][0]!.description, "acme-ops · Plan Q1");
});

test("picking a project moves the time already logged and sets the repo default", async (t) => {
  const s = await setup();
  t.after(() => s.service.stop());
  for (let i = 0; i < 5; i += 1) {
    await s.service.beat(s.paseo, "w2");
    s.advance(30);
  }
  await s.service.sync();
  assert.equal(s.solidtime.entries.get("e1")!.project_id, null);
  const result = await s.service.setMapping(s.paseo, {
    workspaceId: "w2",
    mode: "confirmed",
    projectId: "p-int",
    makeRepoDefault: true,
    moveExisting: true,
  });
  assert.equal(result.error, null);
  assert.equal(result.moved, 1);
  await s.service.sync();
  assert.equal(s.solidtime.entries.get("e1")!.project_id, "p-int");
  assert.equal(s.store.data.repoDefaults["acme-ops"]?.projectId, "p-int");
  assert.deepEqual(await s.service.suggest("acme-ops"), {
    project: { id: "p-int", name: "Acme internal", clientName: null, color: null, billable: false },
    reason: "default for acme-ops",
  });
});

test("an untracked workspace logs nothing and ends the previous stretch", async (t) => {
  const s = await setup();
  t.after(() => s.service.stop());
  await s.service.setMapping(s.paseo, { workspaceId: "w2", mode: "off", projectId: null, makeRepoDefault: false, moveExisting: false });
  for (let i = 0; i < 4; i += 1) {
    await s.service.beat(s.paseo, "w1");
    s.advance(30);
  }
  assert.equal(await s.service.beat(s.paseo, "w2"), false);
  s.advance(600);
  await s.service.beat(s.paseo, "w2");
  await s.service.sync();
  assert.equal(s.solidtime.entries.size, 1);
  assert.equal(s.solidtime.entries.get("e1")!.end, "2026-12-21T09:02:00Z");
});

test("Solidtime down: records wait and go out once it is back", async (t) => {
  const s = await setup();
  t.after(() => s.service.stop());
  await s.service.listProjects("", false); // connect first
  s.solidtime.setDown(true);
  for (let i = 0; i < 5; i += 1) {
    await s.service.beat(s.paseo, "w1");
    s.advance(30);
  }
  await s.service.sync();
  assert.equal(s.solidtime.entries.size, 0);
  assert.equal((await s.service.status()).pendingWrites, 1);
  s.solidtime.setDown(false);
  await s.service.sync();
  assert.equal(s.solidtime.entries.size, 1);
});

test("an entry deleted in Solidtime is left alone", async (t) => {
  const s = await setup();
  t.after(() => s.service.stop());
  for (let i = 0; i < 5; i += 1) {
    await s.service.beat(s.paseo, "w1");
    s.advance(30);
  }
  await s.service.sync();
  s.solidtime.entries.clear();
  await s.service.beat(s.paseo, "w1");
  await s.service.sync();
  assert.equal(s.solidtime.entries.size, 0);
  assert.equal(s.store.data.records[0]!.error, "Deleted in Solidtime");
});

test("a refused token is reported, nothing is sent", async (t) => {
  const s = await setup({ apiToken: "bad" });
  t.after(() => s.service.stop());
  const status = await s.service.status();
  assert.equal(status.connected, false);
  assert.equal(status.error, "Unauthenticated.");
});

test("agent turns go to the provider's placeholder member with the service token", async (t) => {
  const s = await setup({ agentApiToken: "agent-token" });
  t.after(() => s.service.stop());
  await s.service.listProjects("", false);
  const agent = { id: "a1", provider: "claude/claude-opus-5-5", workspaceId: "w1", background: false };
  s.service.turnStarted(agent);
  s.advance(120);
  await s.service.turnEnded(s.paseo, agent);
  s.advance(60);
  s.service.turnStarted(agent);
  s.advance(300);
  await s.service.turnEnded(s.paseo, agent);
  // Background helpers are skipped.
  s.service.turnStarted({ ...agent, id: "helper", background: true });
  s.advance(60);
  await s.service.turnEnded(s.paseo, { id: "helper" });
  await s.service.sync();
  assert.equal(s.solidtime.entries.size, 1);
  const entry = [...s.solidtime.entries.values()][0]!;
  assert.equal(entry.token, "agent-token");
  assert.equal(entry.member_id, "m-claude");
  assert.equal(entry.project_id, "p-show");
  assert.equal(entry.billable, false);
  assert.equal(entry.start, "2026-12-21T09:00:00Z");
  assert.equal(entry.end, "2026-12-21T09:08:00Z");
  assert.match(entry.description!, /^Claude · scoreboard\.app · Fix the scoreboard \(for Alex, 2 turns\)$/);
});

test("without a service token agent time stays on the daemon", async (t) => {
  const s = await setup();
  t.after(() => s.service.stop());
  const agent = { id: "a1", provider: "codex/gpt", workspaceId: "w1", background: false };
  s.service.turnStarted(agent);
  s.advance(100);
  await s.service.turnEnded(s.paseo, agent);
  await s.service.sync();
  assert.equal(s.solidtime.entries.size, 0);
  const record = s.store.data.records.find((r) => r.kind === "agent")!;
  assert.equal(record.provider, "codex");
  assert.equal(record.dirty, false);
});

test("state survives a restart: the open stretch is closed and synced", async () => {
  const s = await setup();
  for (let i = 0; i < 5; i += 1) {
    await s.service.beat(s.paseo, "w1");
    s.advance(30);
  }
  await s.store.flush();
  // Crash: no stop(). A new service on the same store, an hour later.
  const store = new Store((s.store as unknown as { dir: string }).dir);
  const later = s.clock + 3600 * 1000;
  const service = new TimeService({ info() {}, warn() {} }, store, () => later);
  await service.start();
  service.setSettings(settings);
  await service.sync();
  await service.stop();
  await s.service.stop();
  assert.equal(store.data.open, null);
  const entry = [...s.solidtime.entries.values()].at(-1)!;
  assert.equal(entry.end, "2026-12-21T09:02:30Z");
});

test("on a phone a 15 s look is logged, exactly, and a 5 s one is not", async (t) => {
  const s = await setup();
  t.after(() => s.service.stop());
  await s.service.beat(s.paseo, "w2", "ios");
  s.advance(5);
  s.service.leave("w2");
  s.advance(10);
  await s.service.beat(s.paseo, "w1", "ios");
  s.advance(15);
  s.service.leave("w1");
  await s.service.sync();
  assert.equal(s.solidtime.entries.size, 1);
  const entry = [...s.solidtime.entries.values()][0]!;
  assert.equal(entry.project_id, "p-show");
  assert.equal(entry.start, "2026-12-21T09:00:15Z");
  assert.equal(entry.end, "2026-12-21T09:00:30Z");
});

test("on desktop the same 15 s look is below the 1 min minimum", async (t) => {
  const s = await setup();
  t.after(() => s.service.stop());
  await s.service.beat(s.paseo, "w1", "web");
  s.advance(15);
  s.service.leave("w1");
  await s.service.sync();
  assert.equal(s.solidtime.entries.size, 0);
});

test("with a 3 s minimum, a 3 s look reported 2 s late is logged as 3 s", async (t) => {
  const s = await setup({ minEntrySeconds: 3 });
  t.after(() => s.service.stop());
  await s.service.beat(s.paseo, "w1", "web");
  s.advance(5);
  s.service.leave("w1", 2000);
  await s.service.sync();
  assert.equal(s.solidtime.entries.size, 1);
  const entry = [...s.solidtime.entries.values()][0]!;
  assert.equal(entry.start, "2026-12-21T09:00:00Z");
  assert.equal(entry.end, "2026-12-21T09:00:03Z");
});

test("an employee can't create projects or clients; the picker hides both", async (t) => {
  const s = await setup();
  t.after(() => s.service.stop());
  const listed = await s.service.listProjects("", false);
  assert.equal(listed.canCreateProjects, false);
  assert.equal(listed.canCreateClients, false);
  const result = await s.service.createProject({ name: "New", clientId: null, newClientName: null, billable: true, isPublic: true });
  assert.match(result.error!, /role can't create projects/);
  assert.equal(s.solidtime.created.projects.length, 0);
});

test("an owner creates a project with a new client, then logs to it", async (t) => {
  const s = await setup({}, "owner");
  t.after(() => s.service.stop());
  const listed = await s.service.listProjects("", false);
  assert.equal(listed.canCreateProjects, true);
  assert.equal(listed.canCreateClients, true);
  assert.deepEqual(listed.clients.map((c) => c.name), ["Acme"]);
  const result = await s.service.createProject({
    name: "Ops Q1",
    clientId: null,
    newClientName: "Globex",
    billable: true,
    isPublic: true,
  });
  assert.equal(result.error, null);
  assert.deepEqual(result.project && { name: result.project.name, client: result.project.clientName }, { name: "Ops Q1", client: "Globex" });
  const sent = s.solidtime.created.projects[0];
  assert.equal(sent.client_id, "c-new-1");
  assert.equal(sent.is_public, true);
  assert.match(sent.color, /^#[0-9a-f]{6}$/);
  // An existing client typed again is reused, not created twice.
  await s.service.createProject({ name: "Ops Q2", clientId: null, newClientName: "acme", billable: false, isPublic: false });
  assert.equal(s.solidtime.created.clients.length, 1);
  // Solidtime's refusal comes back as the error.
  const dup = await s.service.createProject({ name: "Ops Q1", clientId: "c-new-1", newClientName: null, billable: true, isPublic: true });
  assert.match(dup.error!, /already exists/);
  // The new project is usable at once.
  const mapped = await s.service.setMapping(s.paseo, {
    workspaceId: "w2",
    mode: "confirmed",
    projectId: result.project!.id,
    makeRepoDefault: false,
    moveExisting: false,
  });
  assert.equal(mapped.error, null);
  for (let i = 0; i < 4; i += 1) {
    await s.service.beat(s.paseo, "w2");
    s.advance(30);
  }
  await s.service.sync();
  assert.equal([...s.solidtime.entries.values()][0]!.project_id, result.project!.id);
});

test("pending time is written every `syncMinutes`, rescheduled when the setting changes", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const s = await setup({ syncMinutes: 5 });
  t.after(() => s.service.stop());
  let writes = 0;
  s.service.sync = async () => {
    writes += 1;
    return undefined as never;
  };
  t.mock.timers.tick(4 * 60_000);
  assert.equal(writes, 0, "nothing before 5 minutes");
  t.mock.timers.tick(60_000);
  assert.equal(writes, 1);
  writes = 0;
  s.service.setSettings({ ...settings, syncMinutes: 1 });
  t.mock.timers.tick(3 * 60_000);
  assert.equal(writes, 4, "one when the setting changes, then one a minute");
});

test("a long agent turn's entry grows at each write while it runs", async (t) => {
  const s = await setup({ agentApiToken: "agent-token" });
  t.after(() => s.service.stop());
  await s.service.listProjects("", false);
  const agent = { id: "a1", provider: "claude/claude-opus-5-5", workspaceId: "w1", background: false };
  s.service.turnStarted(agent, "turn-1", s.paseo);
  s.advance(10 * 60);
  await s.service.sync();
  assert.equal(s.solidtime.entries.size, 1, "already in Solidtime mid-turn");
  assert.equal([...s.solidtime.entries.values()][0]!.end, "2026-12-21T09:10:00Z");
  s.advance(20 * 60);
  await s.service.sync();
  assert.equal([...s.solidtime.entries.values()][0]!.end, "2026-12-21T09:30:00Z");
  // Steering mid-turn: the turn ends and a new one starts at once; same entry.
  await s.service.turnEnded(s.paseo, agent);
  s.service.turnStarted(agent, "turn-2", s.paseo);
  s.advance(5 * 60);
  await s.service.turnEnded(s.paseo, agent);
  await s.service.sync();
  assert.equal(s.solidtime.entries.size, 1);
  const entry = [...s.solidtime.entries.values()][0]!;
  assert.equal(entry.end, "2026-12-21T09:35:00Z");
  assert.match(entry.description!, /2 turns/);
});

test("after a restart: a turn still running goes on, one that ended stops where last seen, one started meanwhile is picked up", async () => {
  const s = await setup({ agentApiToken: "agent-token" });
  await s.service.listProjects("", false);
  const a1 = { id: "a1", provider: "claude", workspaceId: "w1", background: false };
  const a2 = { id: "a2", provider: "codex", workspaceId: "w2", background: false };
  s.service.turnStarted(a1, "t1", s.paseo);
  s.service.turnStarted(a2, "t2", s.paseo);
  s.advance(5 * 60);
  await s.service.stop(); // e.g. a plugin update at 09:05
  // While it was down (10 minutes): a1 kept working, a2 finished, a3 started at 09:08.
  runningAgents.length = 0;
  runningAgents.push(
    { id: "a1", provider: "claude", workspaceId: "w1", activeTurn: { turnId: "t1", startedAt: "2026-12-21T09:00:00Z" } },
    { id: "a3", provider: "claude", workspaceId: "w2", activeTurn: { turnId: "t3", startedAt: "2026-12-21T09:08:00Z" } },
  );
  const store = new Store((s.store as unknown as { dir: string }).dir);
  const later = s.clock + 10 * 60 * 1000;
  const service = new TimeService({ info() {}, warn() {} }, store, () => later);
  await service.start();
  service.setSettings({ ...settings, agentApiToken: "agent-token" });
  await service.listProjects("", false);
  service.usePaseo(s.paseo);
  await service.sync();
  await service.stop();
  runningAgents.length = 0;
  const byAgent = new Map(store.data.records.filter((r) => r.kind === "agent").map((r) => [r.agentId, r]));
  const iso = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");
  assert.equal(iso(byAgent.get("a1")!.end), "2026-12-21T09:15:00Z", "still running: up to now");
  assert.equal(iso(byAgent.get("a2")!.end), "2026-12-21T09:05:00Z", "ended unseen: where last seen");
  assert.equal(iso(byAgent.get("a3")!.start), "2026-12-21T09:08:00Z", "started while down: real start");
  assert.equal(iso(byAgent.get("a3")!.end), "2026-12-21T09:15:00Z");
});
