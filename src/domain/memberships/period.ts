import { addDays, addMonths, dayOf, daysBetween, firstOfMonth, lastOfMonth, minDate, type DateOnly } from "../common/dates.js";
import { round } from "../common/numbers.js";
import type { Plan } from "../plans/plan.js";

export interface Period {
  periodFrom: DateOnly | null;
  /** The day after the period, on which the next one is charged. */
  renewsOn: DateOnly;
  /** The length and price of the whole period, to know what a part of it is worth. */
  periodDays: number;
  periodPrice: number;
  /** The day of the month to renew on. Shorter months use their last day. */
  billingDay: number;
}

export function wholePeriod(from: DateOnly, plan: Plan, billingDay = dayOf(from)): Period {
  const month = addMonths(firstOfMonth(from), plan.state.billingMonths);
  const renewsOn = minDate(addDays(month, billingDay - 1), lastOfMonth(month));
  return { periodFrom: from, renewsOn, periodDays: daysBetween(from, renewsOn), periodPrice: plan.state.price, billingDay };
}

/** The price of the days from <from> until the period ends. */
export function valueFrom(from: DateOnly, { renewsOn, periodDays, periodPrice }: Period): number {
  return round((periodPrice * Math.max(0, daysBetween(from, renewsOn))) / periodDays);
}

export interface PlanChange {
  /** What the rest of the period is worth with the old plan. */
  credit: number;
  charge: number;
  period: Period;
}

/**
 * Plans that are billed as often keep the renewal date, and the new price counts for the days that are left. Otherwise a new
 * period starts today.
 */
export function planChange(current: Period, from: Plan, to: Plan, today: DateOnly): PlanChange {
  const { periodFrom, renewsOn, periodDays, billingDay } = current;
  const isSameLength = from.state.billingMonths === to.state.billingMonths;
  const rest = { periodFrom, renewsOn, periodDays, periodPrice: to.state.price, billingDay };
  const period = isSameLength ? rest : wholePeriod(today, to);
  return { credit: valueFrom(today, current), charge: valueFrom(today, period), period };
}
