import { expect } from "vitest";
import { Charge } from "../../../src/domain/billing/charge.js";
import { addDays, atTime, type DateOnly } from "../../../src/domain/common/dates.js";
import { BusinessRuleError } from "../../../src/domain/common/errors.js";
import { Membership, type Step } from "../../../src/domain/memberships/membership.js";
import { Plan, type PlanTerms } from "../../../src/domain/plans/plan.js";

export const Today = "2026-03-16";

const terms = { name: "Basic", price: 31, joiningFee: 25, graceDays: 14, noticeDays: 30, freezeDaysPerYear: 20 };

export function noon(date: DateOnly): Date {
  return atTime(date, 12);
}

/** A plan of 31 per month, so a day in a long month costs 1. */
export function plan(overrides: Partial<PlanTerms & { id: number; code: string; billingMonths: number }> = {}): Plan {
  const { id = 1, code = "BASIC", billingMonths = 1, ...changed } = overrides;
  const created = Plan.create(code, billingMonths, { ...terms, ...changed });
  created.assignId(id);
  return created;
}

/** Takes every step until <date>, and returns what was done and charged. */
export function runUntil(membership: Membership, on: Plan, date: DateOnly, lapsesOn: DateOnly | null = null): [string, DateOnly, number][] {
  const steps: [string, DateOnly, number][] = [];
  const next = (): Step | null => membership.nextStep(lapsesOn);
  for (let step = next(); step && step.on <= date; step = next()) {
    const line = membership.take(step, on, noon(step.on));
    steps.push([step.kind, step.on, line?.amount ?? 0]);
  }
  return steps;
}

/** A membership of plan 1 that started <startsOn> and was charged until <today>. */
export function activeMembership(startsOn: DateOnly = "2026-03-01", today: DateOnly = Today, on: Plan = plan()): Membership {
  const membership = Membership.start(5, on, startsOn, startsOn);
  membership.assignId(7);
  runUntil(membership, on, today);
  membership.dequeueEvents();
  return membership;
}

export function charge(id: number, amount: number, chargedOn: DateOnly = addDays(Today, id)): Charge {
  const raised = Charge.raise(5, 7, { kind: "Period", description: `Charge ${id}`, amount }, chargedOn);
  raised.assignId(id);
  return raised;
}

/** Runs <act> and returns the code of the rule it broke. */
export function brokenRule(act: () => unknown): string {
  try {
    act();
  } catch (error) {
    expect(error).toBeInstanceOf(BusinessRuleError);
    return (error as BusinessRuleError).code;
  }
  throw new Error("No rule was broken.");
}
