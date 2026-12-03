import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Basic, Member1, startApp, type TestApp } from "../support/harness.js";

describe("requests at the same moment", () => {
  let t: TestApp;

  beforeEach(async () => {
    t = await startApp();
  });

  afterEach(async () => {
    await t.close();
  });

  const statuses = (responses: { status: number }[]) => responses.map((response) => response.status).sort();

  it("charge a renewal once", async () => {
    await t.api.start(Member1);
    await t.api.pay(Member1, 41);
    t.clock.set(new Date("2026-04-01T09:00:00Z"));
    const runs = await Promise.all([1, 2, 3].map(() => t.client.post("/api/daily-checks")));
    expect(runs.map((run) => run.body.charges).sort()).toEqual([0, 0, 1]);
    expect(await t.api.balance(Member1)).toBe(31);
  });

  it("give a member one membership", async () => {
    const start = () => t.client.post("/api/memberships", { memberId: Member1, planId: Basic });
    expect(statuses(await Promise.all([start(), start()]))).toEqual([201, 409]);
  });

  it("pay money back once", async () => {
    await t.api.pay(Member1, 30);
    const refund = () => t.client.post(`/api/members/${Member1}/refunds`, { amount: 30 });
    expect(statuses(await Promise.all([refund(), refund()]))).toEqual([201, 422]);
  });
});
