import { daysBetween, maxDate, minDate, type DateOnly } from "../common/dates.js";
import { Entity } from "../common/entity.js";

export interface FreezeState {
  from: DateOnly;
  /** The last frozen day. */
  until: DateOnly;
  isOver: boolean;
}

export class Freeze extends Entity {
  readonly state: Readonly<FreezeState>;

  constructor(id: number, state: FreezeState) {
    super(id);
    this.state = state;
  }
}

export function frozenDays(from: DateOnly, until: DateOnly): number {
  return daysBetween(from, until) + 1;
}

export function frozenDaysIn(year: number, { from, until }: Pick<FreezeState, "from" | "until">): number {
  return Math.max(0, frozenDays(maxDate(from, `${year}-01-01`), minDate(until, `${year}-12-31`)));
}
