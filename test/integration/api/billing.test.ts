import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { created, fieldErrors, ok, problem } from "../support/client.js";
import { Basic, Member1, Member2, Plus, startApp, type TestApp } from "../support/harness.js";

describe("payments", () => {
  let t: TestApp;

  beforeEach(async () => {
    t = await startApp();
  });

  afterEach(async () => {
    await t.close();
  });

  it("go to the oldest charge first", async () => {
    await t.api.start(Member1);
    const response = await t.client.post(`/api/members/${Member1}/payments`, { amount: 25, description: "Cash" });
    const payment = created(response);
    expect(response.location).toBe("/api/payments/1");
    expect(payment).toEqual({
      id: 1,
      memberId: Member1,
      kind: "Payment",
      description: "Cash",
      amount: 25,
      remaining: 0,
      receivedOn: "2026-03-01",
      reversedOn: null,
      reversalReason: null,
      allocations: [
        { chargeId: 1, amount: 10 },
        { chargeId: 2, amount: 15 },
      ],
    });
    expect(await t.client.getOk("/api/payments/1")).toEqual(payment);
    expect(await t.api.charges(Member1)).toEqual([
      ["JoiningFee", 10, 0],
      ["Period", 15, 16],
    ]);
    expect(fieldErrors(problem(await t.client.post("/api/members/1/payments", { amount: 0 }), 400), "amount")).toEqual([
      "Must be greater than 0.",
    ]);
    expect(problem(await t.client.post("/api/members/1/payments", { amount: 5, receivedOn: "2026-03-02" }), 422).code).toBe(
      "date_in_future",
    );
  });

  it("made in advance pay later charges", async () => {
    await t.api.start(Member1);
    await t.api.pay(Member1, 100);
    expect(await t.api.balance(Member1)).toBe(-59);
    await t.goTo("2026-05-01");
    expect(await t.api.charges(Member1)).toEqual([
      ["JoiningFee", 10, 0],
      ["Period", 31, 0],
      ["Period", 31, 0],
      ["Period", 28, 3],
    ]);
  });

  it("can be reversed, which gives a new grace period", async () => {
    const { id } = await t.api.start(Member1);
    const payment = await t.api.pay(Member1, 41);
    await t.goTo("2026-03-20");
    const reverse = () => t.client.post(`/api/payments/${payment.id}/reverse`, { reason: "Direct debit failed" });
    expect(ok(await reverse())).toMatchObject({ remaining: 0, reversedOn: "2026-03-20", allocations: [] });
    expect(problem(await reverse(), 422).code).toBe("already_reversed");
    expect(await t.api.balance(Member1)).toBe(41);
    expect((await t.goTo("2026-04-03")).lapsed).toEqual([]);
    expect((await t.goTo("2026-04-04")).lapsed).toEqual([id]);
    expect((await t.client.getOk("/api/payments?isReversed=true&search=pay")).totalCount).toBe(1);
  });

  it("that are left over can be paid back", async () => {
    await t.api.start(Member1);
    await t.api.pay(Member1, 60);
    const refund = (amount: number) => t.client.post(`/api/members/${Member1}/refunds`, { amount });
    expect(problem(await refund(19.01), 422).detail).toBe("M-001 has 19.00 left.");
    expect(created(await refund(19))).toMatchObject({ kind: "Refund", description: "Refund", paid: 19, open: 0 });
    expect(await t.api.balance(Member1)).toBe(0);
  });

  it("come from a bank file all together, or not at all", async () => {
    await t.api.start(Member1);
    await t.api.start(Member2);
    const send = (...codes: string[]) =>
      t.client.post("/api/payment-batches", {
        description: "Direct debit",
        payments: codes.map((memberCode) => ({ memberCode, amount: 41 })),
      });
    expect(fieldErrors(problem(await send("M-001", "M-999"), 400), "payments[1].memberCode")).toEqual([
      "There is no member with this code.",
    ]);
    expect(await t.api.balance(Member1)).toBe(41);
    expect(created(await send("M-001", "m-002")).map((payment: any) => payment.memberId)).toEqual([Member1, Member2]);
    expect([await t.api.balance(Member1), await t.api.balance(Member2)]).toEqual([0, 0]);
    problem(await send(), 400);
  });

  it("aren't needed for a charge that is waived", async () => {
    await t.api.start(Member1);
    await t.api.pay(Member1, 15);
    const waive = () => t.client.post("/api/charges/2/waive", { reason: "Closed for repairs" });
    expect(ok(await waive())).toMatchObject({ amount: 31, paid: 31, open: 0 });
    expect(problem(await waive(), 422).code).toBe("already_paid");
    expect((await t.client.getOk("/api/payments?kind=credit")).items).toMatchObject([
      { description: "Waived: Closed for repairs", amount: 26 },
    ]);
    problem(await t.client.post("/api/charges/99/waive", { reason: "None" }), 404);
  });
});

describe("reports", () => {
  let t: TestApp;

  beforeEach(async () => {
    t = await startApp();
  });

  afterEach(async () => {
    await t.close();
  });

  it("have a statement per member", async () => {
    await t.api.start(Member1);
    await t.goTo("2026-03-05");
    await t.api.pay(Member1, 41, { description: "Cash" });
    expect(await t.client.getOk(`/api/members/${Member1}/statement`)).toEqual({
      memberCode: "M-001",
      memberName: "Member 001",
      from: "2025-03-06",
      to: "2026-03-05",
      openingBalance: 0,
      lines: [
        { date: "2026-03-01", description: "Joining fee of BASIC", amount: 10, balance: 10 },
        { date: "2026-03-01", description: "BASIC from 2026-03-01 until 2026-03-31", amount: 31, balance: 41 },
        { date: "2026-03-05", description: "Cash", amount: -41, balance: 0 },
      ],
      closingBalance: 0,
    });
    const url = `/api/members/${Member1}/statement/export?from=2026-03-02`;
    const response = await t.app.server.inject({ method: "GET", url });
    expect(response.headers["content-type"]).toContain("text/csv");
    expect(response.body.split("\r\n")).toEqual(["Date,Description,Amount,Balance", "2026-03-05,Cash,-41,0", ""]);
  });

  it("have the income per month", async () => {
    const { id } = await t.api.start(Member1, Plus);
    await t.api.pay(Member1, 100);
    await t.goTo("2026-03-12");
    ok(await t.api.step(id, "plan-change", { planId: Basic }));
    created(await t.client.post(`/api/members/${Member1}/refunds`, { amount: 5 }));
    await t.goTo("2026-04-01");
    const failed = await t.api.pay(Member1, 50);
    ok(await t.client.post(`/api/payments/${failed.id}/reverse`, { reason: "No money" }));
    expect((await t.client.getOk("/api/income?from=2026-02-01&to=2026-04-30")).items).toEqual([
      { month: "2026-02", charged: 0, received: 0, refunded: 0, credited: 0 },
      { month: "2026-03", charged: 72, received: 100, refunded: 5, credited: 20 },
      { month: "2026-04", charged: 31, received: 0, refunded: 0, credited: 0 },
    ]);
  });

  it("have totals per plan", async () => {
    await t.api.start(Member1, Plus);
    await t.api.start(Member2, Plus, "2026-05-01");
    const totals = (await t.client.getOk("/api/plan-totals?search=plus")).items;
    expect(totals).toEqual([
      {
        planId: Plus,
        planCode: "PLUS",
        memberships: { Pending: 1, Active: 1, Frozen: 0, Lapsed: 0, Cancelled: 0 },
        monthlyIncome: 62,
      },
    ]);
  });
});
