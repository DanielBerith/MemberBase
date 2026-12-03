import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { created, ok, problem } from "../support/client.js";
import { Basic, Member1, startApp, type TestApp } from "../support/harness.js";

describe("plans and members", () => {
  let t: TestApp;

  beforeEach(async () => {
    t = await startApp();
  });

  afterEach(async () => {
    await t.close();
  });

  it("have plans with their own terms", async () => {
    const response = await t.client.post("/api/plans", { code: "quarter", name: "Quarter", price: 80, billingMonths: 3 });
    const plan = created(response);
    expect(response.location).toBe("/api/plans/4");
    expect(plan).toEqual({
      id: 4,
      code: "QUARTER",
      name: "Quarter",
      price: 80,
      billingMonths: 3,
      joiningFee: 0,
      graceDays: 14,
      noticeDays: 30,
      freezeDaysPerYear: 30,
      isActive: true,
    });
    expect(ok(await t.client.put("/api/plans/4", { name: "Three months", price: 85.5, noticeDays: 0 }))).toMatchObject({
      name: "Three months",
      price: 85.5,
      noticeDays: 0,
      billingMonths: 3,
    });
    problem(await t.client.post("/api/plans", { code: "BASIC", name: "Again", price: 1, billingMonths: 1 }), 409);
    const wrong = { code: "B 1", name: "", price: 1.234, billingMonths: 25 };
    expect(Object.keys(problem(await t.client.post("/api/plans", wrong), 400).errors)).toEqual(["code", "billingMonths", "name", "price"]);
    expect((await t.client.getOk("/api/plans?search=month")).items.map((one: any) => one.code)).toEqual(["QUARTER"]);
  });

  it("keep members on an inactive plan", async () => {
    const { id } = await t.api.start(Member1);
    await t.api.pay(Member1, 41);
    ok(await t.client.post(`/api/plans/${Basic}/deactivate`));
    expect((await t.client.getOk("/api/plans?isActive=false")).totalCount).toBe(1);
    expect(problem(await t.client.post("/api/memberships", { memberId: 2, planId: Basic }), 422).code).toBe("plan_inactive");
    expect((await t.goTo("2026-04-01")).charges).toBe(1);
    expect((await t.api.membership(id)).status).toBe("Active");
    expect(ok(await t.client.post(`/api/plans/${Basic}/activate`)).isActive).toBe(true);
  });

  it("have members with their own code and email", async () => {
    const response = await t.client.post("/api/members", { code: "m-003", name: "Member 003", email: "Member3@example.com" });
    expect(created(response)).toEqual({
      id: 3,
      code: "M-003",
      name: "Member 003",
      email: "member3@example.com",
      addedOn: "2026-03-01",
      balance: 0,
    });
    expect(response.location).toBe("/api/members/3");
    const change = (email: string) => t.client.put("/api/members/3", { name: "Member 03", email });
    expect(ok(await change("member3@example.com")).name).toBe("Member 03");
    expect(problem(await change("MEMBER1@example.com"), 409).detail).toBe("There already is a member with the email member1@example.com.");
    problem(await t.client.post("/api/members", { code: "M-003", name: "Member 004", email: "member4@example.com" }), 409);
    problem(await t.client.post("/api/members", { code: "M-004", name: "Member 004", email: "member3@example.com" }), 409);
    expect((await t.client.getOk("/api/members?search=member+03")).items.map((one: any) => one.code)).toEqual(["M-003"]);
  });
});
