import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fieldErrors, problem } from "../support/client.js";
import { Member1, startApp, type TestApp } from "../support/harness.js";

describe("problem responses", () => {
  let t: TestApp;

  beforeAll(async () => {
    t = await startApp();
  });

  afterAll(async () => {
    await t.close();
  });

  it.each([
    "/api/plans/99999",
    "/api/members/99999",
    "/api/members/abc",
    "/api/members/99999/statement",
    "/api/memberships/99999",
    "/api/memberships/99999/plan-change?planId=1",
    "/api/payments/99999",
  ])("say %s was not found", async (url) => {
    expect(problem(await t.client.get(url), 404).detail).toMatch(/was not found\.$/);
  });

  it("say no endpoint answers an unknown route", async () => {
    expect(problem(await t.client.get("/api/nothing-here"), 404).detail).toBe("No endpoint answers GET /api/nothing-here.");
  });

  it.each([
    ["/api/plans", '{"code":'],
    ["/api/memberships", "[1,2]"],
  ])("call an unreadable body sent to %s a bad request", async (url, payload) => {
    problem(await t.client.raw("POST", url, payload), 400);
  });

  it("refuse a body that is not JSON", async () => {
    problem(await t.client.raw("POST", "/api/plans", "code=BASIC", "application/x-www-form-urlencoded"), 415);
  });

  it.each([
    ["/api/plans?isActive=maybe", "isActive"],
    ["/api/memberships?status=Lost", "status"],
    ["/api/memberships?renewsBy=2026-02-30", "renewsBy"],
    ["/api/charges?kind=Tip", "kind"],
    ["/api/charges?from=2026-03-02&to=2026-03-01", "to"],
    ["/api/payments?memberId=0", "memberId"],
    ["/api/members/1/statement?from=2026-03-02&to=2026-03-01", "to"],
    ["/api/arrears?pageSize=101", "pageSize"],
    ["/api/income?to=soon", "to"],
    ["/api/audit?action=Moved", "action"],
  ])("name the field of a wrong filter in %s", async (url, field) => {
    expect(fieldErrors(problem(await t.client.get(url), 400), field)).not.toEqual([]);
  });

  it("give a code and a message for a broken rule", async () => {
    const { id } = await t.api.start(Member1, 1, "2026-04-01");
    expect(problem(await t.api.step(id, "freeze", { until: "2026-04-10" }), 422)).toMatchObject({
      status: 422,
      title: "A business rule was broken.",
      code: "not_active",
      detail: "The membership is Pending, so this can't be done.",
    });
  });
});
