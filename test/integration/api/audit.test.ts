import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { fieldErrors, ok, problem } from "../support/client.js";
import { Member1, startApp, type TestApp } from "../support/harness.js";

describe("the audit trail", () => {
  let t: TestApp;

  beforeEach(async () => {
    t = await startApp();
  });

  afterEach(async () => {
    await t.close();
  });

  async function audit(query: string): Promise<any[]> {
    return (await t.client.getOk(`/api/audit?${query}&pageSize=100`)).items;
  }

  it("records every status of a membership, and who changed it", async () => {
    const { id } = await t.api.start(Member1);
    await t.goTo("2026-03-16");
    expect((await audit(`entityType=Membership&entityId=${id}`)).map((e) => [e.summary, e.actor])).toEqual([
      ["Status changed from Active to Lapsed", "system"],
      ["Changed periodFrom, renewsOn, periodDays, periodPrice", "user1"],
      ["Status changed from Pending to Active", "user1"],
      ["Membership created", "user1"],
    ]);
  });

  it("records charges, payments and what they were used for", async () => {
    await t.api.start(Member1);
    await t.api.pay(Member1, 41);
    const summaries = (await audit("actor=user1")).map((e) => e.summary);
    expect(summaries.filter((summary) => summary.endsWith("created")).sort()).toEqual([
      "Allocation created",
      "Allocation created",
      "Charge created",
      "Charge created",
      "Membership created",
      "Payment created",
    ]);
  });

  it("filters by actor and time, and checks its filters", async () => {
    const { id } = await t.api.start(Member1, 1, "2026-06-01");
    t.clock.set(new Date("2026-03-18T09:00:00Z"));
    ok(await t.client.as("user8").post(`/api/memberships/${id}/cancel`));
    expect((await audit("actor=USER8")).map((e) => e.summary)).toEqual(["Status changed from Pending to Cancelled"]);
    expect((await audit("from=2026-03-17")).map((e) => e.actor)).toEqual(["user8"]);
    expect((await audit("entityType=Membership&to=2026-03-17")).map((e) => e.actor)).toEqual(["user1"]);
    expect(fieldErrors(problem(await t.client.get("/api/audit?from=2026-03-20&to=2026-03-10"), 400), "to")).toEqual([
      "Must be on or after from.",
    ]);
  });

  it("calls a request without an actor anonymous", async () => {
    const payload = { code: "M-009", name: "Member 009", email: "member9@example.com" };
    const response = await t.app.server.inject({ method: "POST", url: "/api/members", payload });
    expect(response.statusCode).toBe(201);
    expect((await audit("actor=anonymous")).map((e) => e.summary)).toEqual(["Member created"]);
  });
});
