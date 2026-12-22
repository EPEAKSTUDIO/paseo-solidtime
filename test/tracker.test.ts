import assert from "node:assert/strict";
import { test } from "node:test";
import { AttentionTracker, providerFamily, solidtimeTime } from "../server/tracker";
import { bestMatch, score } from "../server/suggest";

const S = 1000;
const options = { beatMs: 30 * S, gapMs: 75 * S };

test("beats on one workspace extend one stretch", () => {
  const t = new AttentionTracker(options);
  assert.equal(t.beat(0, "w1")[0]!.type, "started");
  assert.equal(t.beat(30 * S, "w1")[0]!.type, "extended");
  assert.equal(t.beat(60 * S, "w1")[0]!.type, "extended");
  assert.equal(t.open?.last, 60 * S);
});

test("switching workspace closes the stretch at the switch, not later", () => {
  const t = new AttentionTracker(options);
  t.beat(0, "w1");
  t.beat(30 * S, "w1");
  const events = t.beat(40 * S, "w2");
  assert.deepEqual(events.map((e) => e.type), ["closed", "started"]);
  const closed = events[0] as { type: "closed"; end: number };
  assert.equal(closed.end, 40 * S); // min(last + beat = 60s, now = 40s)
  assert.equal(t.open?.workspaceId, "w2");
});

test("no beats for longer than the gap closes at last beat + one beat", () => {
  const t = new AttentionTracker(options);
  t.beat(0, "w1");
  t.beat(30 * S, "w1");
  assert.deepEqual(t.tick(90 * S), []);
  const events = t.tick(200 * S);
  assert.equal(events.length, 1);
  assert.equal((events[0] as { end: number }).end, 60 * S);
  assert.equal(t.open, null);
});

test("coming back after the gap starts a new stretch on the same workspace", () => {
  const t = new AttentionTracker(options);
  t.beat(0, "w1");
  const events = t.beat(500 * S, "w1");
  assert.deepEqual(events.map((e) => e.type), ["closed", "started"]);
  assert.equal((events[0] as { end: number }).end, 30 * S);
});

test("a late beat from another device never moves the stretch backwards", () => {
  const t = new AttentionTracker(options);
  t.beat(0, "w1");
  t.beat(60 * S, "w1");
  t.beat(50 * S, "w1");
  assert.equal(t.open?.last, 60 * S);
});

test("a restored stretch that went stale is closed on the first tick", () => {
  const t = new AttentionTracker(options, { id: "x", workspaceId: "w1", start: 0, last: 100 * S });
  const events = t.tick(10_000 * S);
  assert.equal((events[0] as { end: number }).end, 130 * S);
});

test("Solidtime time format is UTC without milliseconds", () => {
  assert.equal(solidtimeTime(Date.UTC(2026, 11, 21, 9, 5, 7, 999)), "2026-12-21T09:05:07Z");
});

test("provider family", () => {
  assert.equal(providerFamily("claude/claude-opus-5-5"), "claude");
  assert.equal(providerFamily("Antigravity"), "antigravity");
});

test("repo names match project names loosely", () => {
  const projects = [
    { id: "1", name: "Scoreboard", clientName: "Acme" },
    { id: "2", name: "Showrunner AI", clientName: "Acme" },
    { id: "3", name: "Acme internal", clientName: null },
    { id: "4", name: "Birdy", clientName: "Birdynator Inc" },
  ];
  assert.equal(bestMatch("scoreboard.app", projects)?.id, "1");
  assert.equal(bestMatch("showrunner.ai", projects)?.id, "2");
  assert.equal(bestMatch("birdynator", projects)?.id, "4");
  assert.equal(bestMatch("amazon-expenses-acme", projects), null);
  assert.equal(bestMatch("unrelated-thing", projects), null);
  assert.ok(score("acme-solidtime", projects[2]!) < 0.6);
});

test("leaving ends the stretch at the moment of leaving, not a beat later", () => {
  const t = new AttentionTracker(options);
  t.beat(0, "w1", true);
  assert.deepEqual(t.leave(12 * S, "w2"), []); // another workspace: nothing to end
  const events = t.leave(12 * S, "w1");
  assert.equal((events[0] as { end: number }).end, 12 * S);
  assert.equal(t.open, null);
});

test("a stretch is mobile only while every beat comes from a phone", () => {
  const t = new AttentionTracker(options);
  t.beat(0, "w1", true);
  assert.equal(t.open?.mobile, true);
  t.beat(30 * S, "w1", false);
  assert.equal(t.open?.mobile, false);
  t.beat(60 * S, "w1", true);
  assert.equal(t.open?.mobile, false);
});

test("a late leave report ends the stretch when the person left, not when it arrived", () => {
  const t = new AttentionTracker(options);
  t.beat(0, "w1");
  const events = t.leave(5 * S, "w1", 3 * S); // left at 3 s, reported at 5 s
  assert.equal((events[0] as { end: number }).end, 3 * S);
});

test("a beat after the leave moment (another device) keeps its time", () => {
  const t = new AttentionTracker(options);
  t.beat(0, "w1");
  t.beat(4 * S, "w1");
  const events = t.leave(5 * S, "w1", 3 * S);
  assert.equal((events[0] as { end: number }).end, 4 * S);
});
