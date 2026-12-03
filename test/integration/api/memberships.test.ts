import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { created, fieldErrors, ok, problem } from "../support/client.js";
import { Basic, Member1, Member2, Plus, startApp, Year, type TestApp } from "../support/harness.js";

describe("memberships", () => {
  let t: TestApp;

  beforeEach(async () => {
    t = await startApp();
  });

  afterEach(async () => {
    await t.close();
  });

  it("start today and are charged at once", async () => {
    const response = await t.client.post("/api/memberships", { memberId: Member1, planId: Basic });
    const membership = created(response);
    expect(response.location).toBe("/api/memberships/1");
    expect(membership).toEqual({
      id: 1,
      memberId: Member1,
      memberCode: "M-001",
      memberName: "Member 001",
      planId: Basic,
      planCode: "BASIC",
      status: "Active",
      startsOn: "2026-03-01",
      periodFrom: "2026-03-01",
      renewsOn: "2026-04-01",
      periodPrice: 31,
      noticeUntil: null,
      cancelReason: null,
      endsOn: null,
      endedOn: null,
      freezes: [],
      freezeDaysLeft: 30,
    });
    expect(await t.api.membership(1)).toEqual(membership);
    expect(await t.api.charges(Member1)).toEqual([
      ["JoiningFee", 0, 10],
      ["Period", 0, 31],
    ]);
    problem(await t.client.post("/api/memberships", { memberId: Member1, planId: Plus }), 409);
    expect(Object.keys(problem(await t.client.post("/api/memberships", { planId: "1" }), 400).errors)).toEqual(["memberId", "planId"]);
  });

  it("start later when asked to", async () => {
    const { id, status } = await t.api.start(Member1, Basic, "2026-03-10");
    expect([status, await t.api.balance(Member1)]).toEqual(["Pending", 0]);
    expect(ok(await t.api.step(id, "plan-change", { planId: Plus })).planCode).toBe("PLUS");
    expect(await t.goTo("2026-03-09")).toEqual({ charges: 0, lapsed: [], cancelled: [] });
    expect(await t.goTo("2026-03-12")).toEqual({ charges: 2, lapsed: [], cancelled: [] });
    expect(await t.api.membership(id)).toMatchObject({ status: "Active", periodFrom: "2026-03-10", renewsOn: "2026-04-10" });
    expect(await t.api.balance(Member1)).toBe(72);
  });

  it("are charged once for each period", async () => {
    await t.api.start(Member1);
    await t.api.pay(Member1, 41);
    expect((await t.goTo("2026-04-01")).charges).toBe(1);
    expect((await t.goTo("2026-04-01")).charges).toBe(0);
    await t.api.pay(Member1, 31);
    expect((await t.goTo("2026-06-15")).charges).toBe(2);
    expect(t.events.received("RenewalCharged")).toMatchObject([
      { membershipId: 1, amount: 31, periodFrom: "2026-04-01" },
      { membershipId: 1, amount: 31, periodFrom: "2026-05-01" },
      { membershipId: 1, amount: 31, periodFrom: "2026-06-01" },
    ]);
  });

  it("take a new price from the next renewal", async () => {
    await t.api.start(Member1);
    const terms = { name: "Basic", price: 35, graceDays: 60 };
    ok(await t.client.put(`/api/plans/${Basic}`, terms));
    expect((await t.client.getOk("/api/renewals?until=2026-04-01")).items).toEqual([
      { membershipId: 1, memberCode: "M-001", planCode: "BASIC", renewsOn: "2026-04-01", amount: 35 },
    ]);
    expect((await t.client.getOk("/api/renewals")).totalCount).toBe(0);
    await t.goTo("2026-04-01");
    expect((await t.api.charges(Member1)).at(-1)).toEqual(["Period", 0, 35]);
  });

  it("can be upgraded partway through a period", async () => {
    const { id } = await t.api.start(Member1);
    await t.api.pay(Member1, 41);
    await t.goTo("2026-03-12");
    const quote = await t.client.getOk(`/api/memberships/${id}/plan-change?planId=${Plus}`);
    expect(quote).toEqual({ credit: 20, charge: 40, amountDue: 20, renewsOn: "2026-04-01" });
    const changed = ok(await t.api.step(id, "plan-change", { planId: Plus }));
    expect(changed).toMatchObject({ planCode: "PLUS", renewsOn: "2026-04-01", periodPrice: 62 });
    expect((await t.api.charges(Member1)).at(-1)).toEqual(["PlanChange", 0, 20]);
    expect(problem(await t.api.step(id, "plan-change", { planId: Plus }), 422).code).toBe("same_plan");
    expect(fieldErrors(problem(await t.client.get(`/api/memberships/${id}/plan-change`), 400), "planId")).toEqual(["Required."]);
    await t.api.pay(Member1, 20);
    await t.goTo("2026-04-01");
    expect((await t.api.charges(Member1)).at(-1)).toEqual(["Period", 0, 62]);
  });

  it("give credit for a downgrade, which pays the next period", async () => {
    const { id } = await t.api.start(Member1, Plus);
    await t.api.pay(Member1, 72);
    await t.goTo("2026-03-12");
    ok(await t.api.step(id, "plan-change", { planId: Basic }));
    expect(await t.api.balance(Member1)).toBe(-20);
    await t.goTo("2026-04-01");
    expect((await t.api.charges(Member1)).at(-1)).toEqual(["Period", 20, 11]);
  });

  it("start a new period with a plan of another length", async () => {
    const { id } = await t.api.start(Member1);
    await t.goTo("2026-03-12");
    expect(ok(await t.api.step(id, "plan-change", { planId: Year })).renewsOn).toBe("2027-03-12");
    expect((await t.api.charges(Member1)).at(-1)).toEqual(["PlanChange", 0, 290]);
  });

  it("can be frozen, which extends the period", async () => {
    const { id } = await t.api.start(Member1);
    await t.api.pay(Member1, 41);
    const frozen = ok(await t.api.step(id, "freeze", { until: "2026-03-10" }));
    expect(frozen).toMatchObject({ status: "Frozen", renewsOn: "2026-04-11", freezeDaysLeft: 20 });
    expect(frozen.freezes).toEqual([{ from: "2026-03-01", until: "2026-03-10", isOver: false }]);
    expect(t.events.received("MembershipFrozen")).toMatchObject([{ membershipId: id, until: "2026-03-10", renewsOn: "2026-04-11" }]);
    await t.goTo("2026-03-11");
    expect((await t.api.membership(id)).status).toBe("Active");
    expect(problem(await t.api.step(id, "freeze", { from: "2026-07-01", until: "2026-07-21" }), 422).code).toBe("too_many_freeze_days");
    ok(await t.api.step(id, "freeze", { from: "2026-03-20", until: "2026-03-25" }));
    expect(ok(await t.api.step(id, "stop-freeze")).freezes).toHaveLength(1);
    expect(problem(await t.api.step(id, "stop-freeze"), 422).code).toBe("no_freeze");
    expect((await t.goTo("2026-04-10")).charges).toBe(0);
    expect((await t.goTo("2026-04-11")).charges).toBe(1);
  });

  it("end after a notice period", async () => {
    const { id } = await t.api.start(Member1);
    await t.api.pay(Member1, 100);
    await t.goTo("2026-03-12");
    const ending = ok(await t.api.step(id, "cancel", { reason: "Moved away" }));
    expect(ending).toMatchObject({ status: "Active", noticeUntil: "2026-04-11", endsOn: "2026-04-11", cancelReason: "Moved away" });
    expect((await t.client.getOk("/api/memberships?isEnding=true")).totalCount).toBe(1);
    await t.goTo("2026-04-01");
    expect((await t.api.charges(Member1)).at(-1)).toEqual(["Period", 10.33, 0]);
    expect(await t.goTo("2026-04-11")).toEqual({ charges: 0, lapsed: [], cancelled: [id] });
    expect(t.events.received("MembershipCancelled")).toMatchObject([{ membershipId: id, reason: "Moved away" }]);
    problem(await t.api.step(id, "cancel"), 409);
  });

  it("can be kept after all", async () => {
    const { id } = await t.api.start(Member1);
    ok(await t.api.step(id, "cancel"));
    expect(ok(await t.api.step(id, "withdraw-notice")).endsOn).toBeNull();
    expect(problem(await t.api.step(id, "withdraw-notice"), 422).code).toBe("no_notice");
  });

  it("lapse after the grace period, and continue once everything is paid", async () => {
    const { id } = await t.api.start(Member1);
    expect((await t.client.getOk("/api/arrears")).items).toEqual([
      { memberId: Member1, owed: 41, dueOn: "2026-03-01", memberCode: "M-001", memberName: "Member 001", lapsesOn: "2026-03-16" },
    ]);
    await t.api.pay(Member1, 40);
    expect((await t.goTo("2026-03-15")).lapsed).toEqual([]);
    expect((await t.goTo("2026-03-16")).lapsed).toEqual([id]);
    expect(t.events.received("MembershipLapsed")).toMatchObject([{ membershipId: id }]);
    expect((await t.client.getOk("/api/arrears")).items).toMatchObject([{ owed: 1, lapsesOn: null }]);
    expect((await t.goTo("2026-04-20")).charges).toBe(0);
    expect(problem(await t.api.step(id, "reinstate"), 422).detail).toBe("M-001 has to pay 1.00 first.");
    expect(problem(await t.client.post("/api/memberships", { memberId: Member1, planId: Basic }), 422).code).toBe("money_owed");
    await t.api.pay(Member1, 1);
    expect(ok(await t.api.step(id, "reinstate"))).toMatchObject({ status: "Active", periodFrom: "2026-04-20", renewsOn: "2026-05-20" });
    expect(await t.api.balance(Member1)).toBe(31);
  });

  it("are listed with filters", async () => {
    await t.api.start(Member1);
    await t.api.start(Member2, Plus, "2026-05-01");
    const ids = async (query: string) => (await t.client.getOk(`/api/memberships?${query}`)).items.map((one: any) => one.id);
    expect(await ids("")).toEqual([2, 1]);
    expect(await ids("status=pending")).toEqual([2]);
    expect(await ids(`planId=${Basic}`)).toEqual([1]);
    expect(await ids(`memberId=${Member2}&isEnding=false`)).toEqual([2]);
    expect(await ids("search=member1@")).toEqual([1]);
    expect(await ids("renewsBy=2026-04-01")).toEqual([1]);
    expect(await ids("isEnding=true")).toEqual([]);
  });
});
