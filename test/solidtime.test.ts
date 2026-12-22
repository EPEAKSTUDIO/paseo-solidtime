import assert from "node:assert/strict";
import { test } from "node:test";
import { pickMembership } from "../server/solidtime";

const memberships = [
  { memberId: "m1", organizationId: "o-beta", organizationName: "Beta Events", role: "owner" },
  { memberId: "m2", organizationId: "o-acme", organizationName: "Acme Studio", role: "owner" },
  { memberId: "m3", organizationId: "o-sandbox", organizationName: "Sandbox", role: "owner" },
];

test("no organization chosen: the first one", () => {
  assert.equal(pickMembership(memberships, "")?.organizationId, "o-beta");
});

test("a chosen organization wins", () => {
  assert.equal(pickMembership(memberships, "o-sandbox")?.memberId, "m3");
});

test("chosen but not a member: none, rather than logging somewhere else", () => {
  assert.equal(pickMembership(memberships, "o-gone"), null);
});

test("no organization at all: none", () => {
  assert.equal(pickMembership([], ""), null);
});
