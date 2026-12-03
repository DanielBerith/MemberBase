import { describe, expect, it } from "vitest";
import { frozenDays, frozenDaysIn } from "../../../src/domain/memberships/freeze.js";
import { planChange, valueFrom, wholePeriod } from "../../../src/domain/memberships/period.js";
import { brokenRule, plan } from "../support/test-data.js";

describe("a period", () => {
  it.each([
    ["2026-03-16", 1, 16, "2026-04-16", 31],
    ["2026-01-31", 1, 31, "2026-02-28", 28],
    ["2026-02-28", 1, 31, "2026-03-31", 31],
    ["2028-01-30", 1, 30, "2028-02-29", 30],
    ["2026-12-01", 3, 1, "2027-03-01", 90],
    ["2026-03-16", 12, 16, "2027-03-16", 365],
  ])("from %s for %i months on day %i ends on %s", (from, billingMonths, day, renewsOn, days) => {
    const period = wholePeriod(from, plan({ billingMonths }), day);
    expect(period).toEqual({ periodFrom: from, renewsOn, periodDays: days, periodPrice: 31, billingDay: day });
  });

  it("is worth less every day", () => {
    const period = wholePeriod("2026-03-01", plan());
    expect(["2026-03-01", "2026-03-02", "2026-03-31", "2026-04-01", "2026-04-05"].map((date) => valueFrom(date, period))).toEqual([
      31, 30, 1, 0, 0,
    ]);
  });
});

describe("a plan change", () => {
  const current = wholePeriod("2026-03-01", plan());

  it("keeps the renewal date when both plans are billed as often", () => {
    const change = planChange(current, plan(), plan({ id: 2, price: 62 }), "2026-03-12");
    expect(change).toEqual({ credit: 20, charge: 40, period: { ...current, periodPrice: 62 } });
  });

  it("starts a new period when they aren't", () => {
    const year = plan({ id: 2, price: 300, billingMonths: 12 });
    expect(planChange(current, plan(), year, "2026-03-12")).toEqual({
      credit: 20,
      charge: 300,
      period: { periodFrom: "2026-03-12", renewsOn: "2027-03-12", periodDays: 365, periodPrice: 300, billingDay: 12 },
    });
  });

  it("takes nothing but the period from a larger object", () => {
    const change = planChange({ ...current, planId: 1 } as typeof current, plan(), plan({ id: 2 }), "2026-03-12");
    expect(Object.keys(change.period)).not.toContain("planId");
  });
});

describe("freeze days", () => {
  it("include the first and the last day", () => {
    expect([frozenDays("2026-03-16", "2026-03-16"), frozenDays("2026-03-16", "2026-03-20")]).toEqual([1, 5]);
  });

  it.each([
    [2026, 3],
    [2027, 5],
    [2028, 0],
  ])("count for their own year: %i", (year, days) => {
    expect(frozenDaysIn(year, { from: "2026-12-29", until: "2027-01-05" })).toBe(days);
  });
});

describe("a plan", () => {
  it("can't have an impossible price or period", () => {
    expect(brokenRule(() => plan({ price: -1 }))).toBe("out_of_range");
    expect(brokenRule(() => plan({ billingMonths: 0 }))).toBe("out_of_range");
    expect(brokenRule(() => plan({ name: " " }))).toBe("required");
  });

  it("can't be chosen when it is inactive", () => {
    const old = plan();
    old.setActive(false);
    expect(brokenRule(() => old.ensureActive())).toBe("plan_inactive");
    expect(brokenRule(() => old.setActive(false))).toBe("plan_already_inactive");
  });
});
