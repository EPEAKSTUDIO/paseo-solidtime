/**
 * Attention tracking, pure: turns heartbeats into stretches of time on one workspace.
 *
 * The client sends a beat every BEAT_SECONDS while an agent tab of a workspace is on screen and the
 * person is active. A beat covers the BEAT_SECONDS that follow it. A stretch ends when beats move to
 * another workspace or stop for longer than `gapMs`; its end is the last beat plus one beat.
 *
 * No I/O here: the server feeds beats and ticks, and acts on the returned events.
 */

export interface Segment {
  /** Stable id of the stretch, for the store. */
  id: string;
  workspaceId: string;
  start: number;
  /** Time of the last beat. */
  last: number;
  /** Every beat came from a phone (iOS, Android): a shorter minimum applies. */
  mobile?: boolean;
}

export type TrackerEvent =
  | { type: "started"; segment: Segment }
  | { type: "extended"; segment: Segment }
  | { type: "closed"; segment: Segment; end: number };

export interface TrackerOptions {
  beatMs: number;
  /** No beat for longer than this closes the stretch. */
  gapMs: number;
}

export class AttentionTracker {
  private current: Segment | null;
  private counter = 0;

  constructor(
    private readonly options: TrackerOptions,
    restored: Segment | null = null,
  ) {
    this.current = restored;
  }

  get open(): Segment | null {
    return this.current;
  }

  /** End of a stretch whose last beat was at `last`, as seen at `now`. */
  private endOf(segment: Segment, now: number): number {
    return Math.max(segment.start, Math.min(segment.last + this.options.beatMs, now));
  }

  beat(now: number, workspaceId: string, mobile = false): TrackerEvent[] {
    const events: TrackerEvent[] = [];
    const open = this.current;
    if (open && open.workspaceId === workspaceId && now - open.last <= this.options.gapMs) {
      // Beats from two clients can arrive out of order; never move backwards.
      open.last = Math.max(open.last, now);
      open.mobile = Boolean(open.mobile) && mobile;
      events.push({ type: "extended", segment: { ...open } });
      return events;
    }
    if (open) {
      events.push({ type: "closed", segment: { ...open }, end: this.endOf(open, now) });
    }
    this.counter += 1;
    this.current = { id: `${now.toString(36)}-${this.counter}`, workspaceId, start: now, last: now, mobile };
    events.push({ type: "started", segment: { ...this.current } });
    return events;
  }

  /** Closes the stretch when beats stopped. Call it every few seconds. */
  tick(now: number): TrackerEvent[] {
    const open = this.current;
    if (!open || now - open.last <= this.options.gapMs) return [];
    this.current = null;
    return [{ type: "closed", segment: { ...open }, end: this.endOf(open, now) }];
  }

  /**
   * The person left this workspace's agent tab at `at` (now by default): its stretch ends then, not
   * a beat later. A beat received after `at` (another device still on it) keeps that time.
   */
  leave(now: number, workspaceId: string, at: number = now): TrackerEvent[] {
    const open = this.current;
    if (open?.workspaceId !== workspaceId) return [];
    this.current = null;
    const end = Math.max(open.start, Math.min(Math.max(at, open.last), now));
    return [{ type: "closed", segment: { ...open }, end }];
  }

  /** Closes the stretch now (plugin stopping, tracking switched off). */
  closeNow(now: number): TrackerEvent[] {
    const open = this.current;
    if (!open) return [];
    this.current = null;
    return [{ type: "closed", segment: { ...open }, end: this.endOf(open, now) }];
  }
}

/** Solidtime wants UTC, `Y-m-d\TH:i:s\Z`, no milliseconds. */
export function solidtimeTime(ms: number): string {
  return new Date(Math.floor(ms / 1000) * 1000).toISOString().replace(".000Z", "Z");
}

/** "claude/claude-opus-5-5" → "claude". */
export function providerFamily(provider: string): string {
  return provider.split("/")[0]!.trim().toLowerCase();
}
