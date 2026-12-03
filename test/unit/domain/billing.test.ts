import { describe, expect, it } from "vitest";
import { Payment } from "../../../src/domain/billing/payment.js";
import { statementOf } from "../../../src/domain/billing/statement.js";
import { brokenRule, charge, noon, Today } from "../support/test-data.js";

const payment = (amount: number, receivedOn = Today) => Payment.receive(5, amount, "Payment", receivedOn, noon("2026-04-30"));

describe("a payment", () => {
  it("goes to the oldest charges first", () => {
    const charges = [charge(1, 30), charge(2, 30), charge(3, 30)];
    const paid = payment(45.5);
    paid.allocate(charges);
    expect(charges.map((one) => one.open)).toEqual([0, 14.5, 30]);
    expect(paid.allocations.map((part) => part.state)).toEqual([
      { chargeId: 1, amount: 30 },
      { chargeId: 2, amount: 15.5 },
    ]);
    expect(paid.state.remaining).toBe(0);
  });

  it("keeps what is left for later charges", () => {
    const paid = payment(100);
    paid.allocate([charge(1, 30.1)]);
    expect(paid.state.remaining).toBe(69.9);
    paid.allocate([charge(2, 30.2)]);
    expect(paid.state.remaining).toBe(39.7);
  });

  it("opens its charges again when it is reversed, with a new grace period", () => {
    const charges = [charge(1, 30, "2026-03-01"), charge(2, 30, "2026-04-20")];
    const paid = payment(50);
    paid.allocate(charges);
    paid.reverse("Direct debit failed", charges, noon("2026-04-02"));
    expect(charges.map((one) => [one.open, one.state.dueOn])).toEqual([
      [30, "2026-04-02"],
      [30, "2026-04-20"],
    ]);
    expect(paid.state).toMatchObject({ remaining: 0, reversedOn: "2026-04-02", reversalReason: "Direct debit failed" });
    expect(paid.allocations).toEqual([]);
    expect(brokenRule(() => paid.reverse("Again", [], noon(Today)))).toBe("already_reversed");
  });

  it("can't come from the future, and credit can't be reversed", () => {
    expect(brokenRule(() => payment(10, "2026-05-01"))).toBe("date_in_future");
    expect(brokenRule(() => Payment.credit(5, 10, "Credit", Today).reverse("Error", [], noon(Today)))).toBe("not_a_payment");
  });
});

describe("a statement", () => {
  const reversed = payment(20, "2026-03-20");
  reversed.reverse("No money", [], noon("2026-04-01"));
  const charges = [charge(1, 30, "2026-03-01"), charge(2, 30, "2026-04-01")];

  it("has a balance after every line", () => {
    expect(statementOf(charges, [payment(10, "2026-03-05"), reversed], "2026-03-01", "2026-04-30")).toEqual({
      openingBalance: 0,
      lines: [
        { date: "2026-03-01", description: "Charge 1", amount: 30, balance: 30 },
        { date: "2026-03-05", description: "Payment", amount: -10, balance: 20 },
        { date: "2026-03-20", description: "Payment", amount: -20, balance: 0 },
        { date: "2026-04-01", description: "Charge 2", amount: 30, balance: 30 },
        { date: "2026-04-01", description: "Payment: No money", amount: 20, balance: 50 },
      ],
      closingBalance: 50,
    });
  });

  it("starts from what was owed before", () => {
    const statement = statementOf(charges, [payment(10, "2026-03-05")], "2026-03-02", "2026-03-31");
    expect([statement.openingBalance, statement.lines.length, statement.closingBalance]).toEqual([30, 1, 20]);
    expect(statementOf([], [], "2026-03-02", "2026-03-31")).toEqual({ openingBalance: 0, lines: [], closingBalance: 0 });
  });
});
