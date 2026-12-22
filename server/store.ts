/**
 * The plugin's state on the daemon: one JSON file under `$PASEO_HOME/plugin-data/solidtime/`.
 *
 * `records` is both the log of what was tracked and the outbox: a record with `dirty` set still has
 * to reach Solidtime (create when it has no `entryId`, update otherwise). The sync loop retries until
 * it does, so a daemon restart or Solidtime being down loses nothing.
 */
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Segment } from "./tracker";

export interface TimeRecord {
  /** Local id: the attention stretch's id, or `agent:<agentId>:<start>`. */
  id: string;
  kind: "person" | "agent";
  workspaceId: string;
  workspaceTitle: string;
  /** Repo (Paseo project) name, for the description. */
  repoName: string | null;
  projectId: string | null;
  start: number;
  end: number;
  /** Agent records: provider family ("claude") and the agent. */
  provider?: string;
  agentId?: string;
  turns?: number;
  /** Person records: tracked from a phone only (shorter minimum). */
  mobile?: boolean;
  entryId: string | null;
  dirty: boolean;
  /** Set when Solidtime refused the record for good (it is then left alone). */
  error: string | null;
  attempts: number;
}

export interface RepoDefault {
  projectId: string;
  projectName: string;
  at: string;
}

/** An agent turn in progress: its entry grows at each write, and it survives a restart. */
export interface RunningTurn {
  start: number;
  provider: string;
  workspaceId: string;
  /** Paseo's id for the turn, when known: tells a new turn from the one we saw. */
  turnId: string | null;
  /** The record this turn writes to, once it is long enough to log. */
  recordId: string | null;
  /** Last time the turn was known to be running. */
  seen: number;
}

export interface StoreData {
  version: 1;
  /** Keyed by lower-cased repo (Paseo project) name, which is the same on every daemon. */
  repoDefaults: Record<string, RepoDefault>;
  /** The attention stretch in progress, to survive a restart. */
  open: (Segment & { workspaceTitle: string; repoName: string | null; projectId: string | null }) | null;
  records: TimeRecord[];
  /** Agent turns in progress, by agent id. */
  turns: Record<string, RunningTurn>;
}

const EMPTY: StoreData = { version: 1, repoDefaults: {}, open: null, records: [], turns: {} };

/** Records older than this, once synced, are dropped from the file. */
const KEEP_MS = 21 * 24 * 3600 * 1000;

export function dataDir(): string {
  const home = process.env.PASEO_HOME || join(homedir(), ".paseo");
  return join(home, "plugin-data", "solidtime");
}

export class Store {
  data: StoreData = structuredClone(EMPTY);
  private writing: Promise<void> = Promise.resolve();
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly dir: string = dataDir()) {}

  private get file(): string {
    return join(this.dir, "state.json");
  }

  async load(): Promise<void> {
    try {
      const parsed = JSON.parse(await readFile(this.file, "utf8")) as Partial<StoreData>;
      this.data = { ...structuredClone(EMPTY), ...parsed, version: 1 };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        // A broken file must not stop tracking; keep it aside for a look.
        await rename(this.file, `${this.file}.broken-${Date.now()}`).catch(() => {});
      }
      this.data = structuredClone(EMPTY);
    }
  }

  /** Writes soon; several changes in a row make one write. */
  save(): void {
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.flush();
    }, 500);
  }

  async flush(): Promise<void> {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    const now = Date.now();
    this.data.records = this.data.records.filter((r) => r.dirty || now - r.end < KEEP_MS);
    const body = JSON.stringify(this.data, null, 1);
    this.writing = this.writing.then(async () => {
      await mkdir(this.dir, { recursive: true });
      const tmp = `${this.file}.tmp`;
      await writeFile(tmp, body, "utf8");
      await rename(tmp, this.file);
    });
    await this.writing;
  }
}
