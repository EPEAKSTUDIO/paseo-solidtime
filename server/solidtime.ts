/**
 * The few Solidtime API calls the plugin needs (Solidtime 0.25, `/api/v1`).
 *
 * Auth: a personal access token, `Authorization: Bearer`. Times: UTC `Y-m-d\TH:i:s\Z`.
 * Only finished entries are created (start and end set): Solidtime allows one running timer per
 * person, so a timer the person started by hand is never touched.
 */

export class SolidtimeError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly key: string | null = null,
  ) {
    super(message);
  }
  /** Worth retrying later: network, rate limit, server error. */
  get transient(): boolean {
    return this.status === 0 || this.status === 429 || this.status >= 500;
  }
}

export interface Membership {
  memberId: string;
  organizationId: string;
  organizationName: string;
  role: string;
}

/** The chosen organization, else the first one. Null: chosen but not a member. */
export function pickMembership(memberships: readonly Membership[], organizationId: string): Membership | null {
  if (organizationId) return memberships.find((m) => m.organizationId === organizationId) ?? null;
  return memberships[0] ?? null;
}

/** Solidtime accepts only these project colours (app/Service/ColorService.php). */
export const PROJECT_COLORS = [
  "#ef5350", "#ec407a", "#ab47bc", "#7e57c2", "#5c6bc0", "#42a5f5", "#29b6f6", "#26c6da", "#26a69a",
  "#66bb6a", "#9ccc65", "#d4e157", "#ffee58", "#ffca28", "#ffa726", "#ff7043", "#8d6e63", "#bdbdbd",
  "#78909c",
] as const;

/** A colour from the name, so the same name always gets the same colour. */
export function colorFor(name: string): string {
  let hash = 0;
  for (const ch of name) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  return PROJECT_COLORS[hash % PROJECT_COLORS.length]!;
}

export interface Project {
  id: string;
  name: string;
  clientId: string | null;
  color: string | null;
  isBillable: boolean;
  isArchived: boolean;
}

export interface Client {
  id: string;
  name: string;
}

export interface Member {
  id: string;
  name: string;
  isPlaceholder: boolean;
}

export interface TimeEntryInput {
  member_id: string;
  project_id: string | null;
  start: string;
  end: string;
  billable: boolean;
  description: string | null;
  tags: string[] | null;
}

type Fetch = typeof fetch;

export class SolidtimeClient {
  private readonly base: string;

  constructor(
    baseUrl: string,
    private readonly token: string,
    private readonly fetchImpl: Fetch = fetch,
  ) {
    this.base = baseUrl.replace(/\/+$/, "") + "/api/v1";
  }

  private async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    let response: Response;
    try {
      response = await this.fetchImpl(this.base + path, {
        method,
        headers: {
          Authorization: `Bearer ${this.token}`,
          Accept: "application/json",
          ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: (AbortSignal as unknown as { timeout(ms: number): AbortSignal }).timeout(20_000),
      });
    } catch (error) {
      throw new SolidtimeError(`Solidtime unreachable: ${(error as Error).message}`, 0);
    }
    const text = await response.text();
    let json: any = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }
    if (!response.ok) {
      const message =
        json?.message ?? (response.status === 401 ? "The API token was refused" : `HTTP ${response.status}`);
      throw new SolidtimeError(message, response.status, json?.key ?? null);
    }
    return json as T;
  }

  /** Every page of a paginated list (15 per page by default). */
  private async all<T>(path: string): Promise<T[]> {
    const items: T[] = [];
    const join = path.includes("?") ? "&" : "?";
    for (let page = 1; page <= 50; page += 1) {
      const result = await this.request<{ data: T[]; meta?: { last_page?: number } }>(
        "GET",
        `${path}${join}page=${page}`,
      );
      items.push(...result.data);
      if (!result.meta?.last_page || page >= result.meta.last_page) break;
    }
    return items;
  }

  async me(): Promise<{ id: string; name: string; email: string }> {
    const result = await this.request<{ data: { id: string; name: string; email: string } }>("GET", "/users/me");
    return result.data;
  }

  async memberships(): Promise<Membership[]> {
    const result = await this.request<{
      data: { id: string; role: string; organization: { id: string; name: string } }[];
    }>("GET", "/users/me/memberships");
    return result.data.map((m) => ({
      memberId: m.id,
      organizationId: m.organization.id,
      organizationName: m.organization.name,
      role: m.role,
    }));
  }

  async projects(org: string): Promise<Project[]> {
    const raw = await this.all<any>(`/organizations/${org}/projects?archived=false`);
    return raw.map((p) => ({
      id: p.id,
      name: p.name,
      clientId: p.client_id ?? null,
      color: p.color ?? null,
      isBillable: Boolean(p.is_billable),
      isArchived: Boolean(p.is_archived),
    }));
  }

  async clients(org: string): Promise<Client[]> {
    const raw = await this.all<any>(`/organizations/${org}/clients`);
    return raw.map((c) => ({ id: c.id, name: c.name }));
  }

  async tags(org: string): Promise<{ id: string; name: string }[]> {
    const raw = await this.all<any>(`/organizations/${org}/tags`);
    return raw.map((t) => ({ id: t.id, name: t.name }));
  }

  /** Needs `members:view` (Manager, Admin, Owner). */
  async members(org: string): Promise<Member[]> {
    const raw = await this.all<any>(`/organizations/${org}/members`);
    return raw.map((m) => ({ id: m.id, name: m.name, isPlaceholder: Boolean(m.is_placeholder) }));
  }

  /** Needs `clients:create` (Manager, Admin, Owner). Names are unique per organization. */
  async createClient(org: string, name: string): Promise<Client> {
    const result = await this.request<{ data: { id: string; name: string } }>("POST", `/organizations/${org}/clients`, { name });
    return { id: result.data.id, name: result.data.name };
  }

  /**
   * Needs `projects:create` (Manager, Admin, Owner). Names are unique per client; `color` must be
   * one of Solidtime's own (PROJECT_COLORS).
   */
  async createProject(
    org: string,
    input: { name: string; color: string; is_billable: boolean; client_id: string | null; is_public: boolean },
  ): Promise<Project> {
    const result = await this.request<{ data: any }>("POST", `/organizations/${org}/projects`, input);
    const p = result.data;
    return {
      id: p.id,
      name: p.name,
      clientId: p.client_id ?? null,
      color: p.color ?? null,
      isBillable: Boolean(p.is_billable),
      isArchived: Boolean(p.is_archived),
    };
  }

  async createTimeEntry(org: string, input: TimeEntryInput): Promise<{ id: string }> {
    const result = await this.request<{ data: { id: string } }>(
      "POST",
      `/organizations/${org}/time-entries`,
      input,
    );
    return { id: result.data.id };
  }

  async updateTimeEntry(org: string, id: string, patch: Partial<TimeEntryInput>): Promise<void> {
    await this.request("PUT", `/organizations/${org}/time-entries/${id}`, patch);
  }

  /** Bulk change, e.g. moving a workspace's entries to another project. */
  async updateTimeEntries(
    org: string,
    ids: string[],
    changes: Partial<Pick<TimeEntryInput, "project_id" | "billable" | "description">> & { task_id?: null },
  ): Promise<{ success: string[]; error: string[] }> {
    return this.request("PATCH", `/organizations/${org}/time-entries`, { ids, changes });
  }
}
