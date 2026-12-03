import { addDays, addYears, dateOf, dayOf, maxDate, minDate, yearOf, type DateOnly } from "../common/dates.js";
import { AggregateRoot, type DomainEvent } from "../common/entity.js";
import { BusinessRuleError } from "../common/errors.js";
import { Guard } from "../common/guard.js";
import { sumBy } from "../common/numbers.js";
import { StatusTransitions } from "../common/status-transitions.js";
import type { ChargeLine } from "../billing/charge.js";
import type { Plan } from "../plans/plan.js";
import { Freeze, frozenDays, frozenDaysIn } from "./freeze.js";
import { planChange, valueFrom, wholePeriod, type Period, type PlanChange } from "./period.js";

export const MembershipStatuses = ["Pending", "Active", "Frozen", "Lapsed", "Cancelled"] as const;
export type MembershipStatus = (typeof MembershipStatuses)[number];

export interface MembershipState extends Period {
  id: number;
  version: number;
  memberId: number;
  planId: number;
  status: MembershipStatus;
  startsOn: DateOnly;
  /** The end of the notice period, once it is given. */
  noticeUntil: DateOnly | null;
  cancelReason: string | null;
  endedOn: DateOnly | null;
}

/** Something that happens by itself on a day. */
export interface Step {
  kind: "Start" | "Renew" | "Freeze" | "Resume" | "Lapse" | "End";
  on: DateOnly;
}

export interface RenewalCharged extends DomainEvent {
  readonly type: "RenewalCharged";
  readonly membershipId: number;
  readonly amount: number;
  readonly periodFrom: DateOnly;
}

export interface MembershipFrozen extends DomainEvent {
  readonly type: "MembershipFrozen";
  readonly membershipId: number;
  readonly until: DateOnly;
  readonly renewsOn: DateOnly;
}

export interface MembershipLapsed extends DomainEvent {
  readonly type: "MembershipLapsed";
  readonly membershipId: number;
}

export interface MembershipCancelled extends DomainEvent {
  readonly type: "MembershipCancelled";
  readonly membershipId: number;
  readonly reason: string | null;
}

export class Membership extends AggregateRoot {
  static readonly ReasonMaxLength = 300;
  static readonly Transitions = new StatusTransitions<MembershipStatus>("Membership")
    .allow("Pending", "Active", "Cancelled")
    .allow("Active", "Frozen", "Lapsed", "Cancelled")
    .allow("Frozen", "Active", "Lapsed")
    .allow("Lapsed", "Active", "Cancelled");

  readonly state: Readonly<MembershipState>;
  readonly #state: MembershipState;
  #freezes: Freeze[];

  private constructor(state: MembershipState, freezes: readonly Freeze[]) {
    super(state.id, state.version);
    this.#state = { ...state };
    this.state = this.#state;
    this.#freezes = [...freezes];
  }

  static start(memberId: number, plan: Plan, startsOn: DateOnly, today: DateOnly): Membership {
    plan.ensureActive();
    if (startsOn < today || startsOn > addYears(today, 1)) {
      throw new BusinessRuleError("invalid_start", "A membership starts today or within a year.");
    }
    const period = { periodFrom: null, renewsOn: startsOn, periodDays: 0, periodPrice: 0, billingDay: dayOf(startsOn) };
    const end = { noticeUntil: null, cancelReason: null, endedOn: null };
    return new Membership({ id: 0, version: 0, memberId, planId: plan.id, status: "Pending", startsOn, ...period, ...end }, []);
  }

  static restore(state: MembershipState, freezes: readonly Freeze[]): Membership {
    return new Membership(state, freezes);
  }

  get freezes(): readonly Freeze[] {
    return this.#freezes;
  }

  /** The last day comes after the notice period, but never before the end of what was charged. */
  get endsOn(): DateOnly | null {
    const { noticeUntil, renewsOn, endedOn } = this.#state;
    return endedOn ?? (noticeUntil === null ? null : maxDate(noticeUntil, renewsOn));
  }

  freezeDaysIn(year: number): number {
    return sumBy(this.#freezes, (freeze) => frozenDaysIn(year, freeze.state), 0);
  }

  /** What happens next by itself. <lapsesOn> is the day that unpaid money ends the membership, if there is any. */
  nextStep(lapsesOn: DateOnly | null): Step | null {
    const { status, renewsOn, noticeUntil } = this.#state;
    if (status === "Pending") {
      return { kind: "Start", on: renewsOn };
    }
    if (status !== "Active" && status !== "Frozen") {
      return null;
    }
    const steps: Step[] = lapsesOn === null ? [] : [{ kind: "Lapse", on: lapsesOn }];
    const freeze = this.#openFreeze;
    if (freeze) {
      steps.push(status === "Active" ? { kind: "Freeze", on: freeze.state.from } : { kind: "Resume", on: addDays(freeze.state.until, 1) });
    }
    if (status === "Active") {
      steps.push({ kind: noticeUntil !== null && renewsOn >= noticeUntil ? "End" : "Renew", on: renewsOn });
    }
    return steps.reduce((first, step) => (step.on < first.on ? step : first));
  }

  /** Takes a step, and returns what the member has to pay for it. */
  take(step: Step, plan: Plan, now: Date): ChargeLine | null {
    const dayBefore = addDays(step.on, -1);
    switch (step.kind) {
      case "Start":
        this.#moveTo("Active");
        return { kind: "JoiningFee", description: `Joining fee of ${plan.code}`, amount: plan.state.joiningFee };
      case "Renew":
        return this.#renew(plan, now);
      case "Freeze":
        this.#startFreeze(now);
        return null;
      case "Resume":
        this.#endFreeze(dayBefore);
        this.#moveTo("Active");
        return null;
      case "Lapse":
        this.#endFreeze(dayBefore);
        this.#moveTo("Lapsed");
        this.raise((): MembershipLapsed => ({ type: "MembershipLapsed", occurredAt: now, membershipId: this.id }));
        return null;
      case "End":
        this.#end(now);
        return null;
    }
  }

  /** What the next period costs, or null when the membership ends instead. */
  quoteRenewal(plan: Plan): number | null {
    const { status, renewsOn, noticeUntil } = this.#state;
    const isOver = status === "Lapsed" || status === "Cancelled" || (noticeUntil !== null && renewsOn >= noticeUntil);
    return isOver ? null : valueFrom(renewsOn, this.#nextPeriod(plan));
  }

  quotePlanChange(from: Plan, to: Plan, today: DateOnly): PlanChange {
    this.#ensureActive();
    this.#ensureNoNotice();
    this.#ensureOther(to);
    return planChange(this.#state, from, to, today);
  }

  /** Before the start there is nothing to settle. */
  changePlan(from: Plan, to: Plan, today: DateOnly): PlanChange | null {
    if (this.#state.status === "Pending") {
      this.#ensureOther(to);
      this.#state.planId = to.id;
      return null;
    }
    const change = this.quotePlanChange(from, to, today);
    Object.assign(this.#state, { planId: to.id }, change.period);
    return change;
  }

  /** Plans a freeze, which starts by itself on its first day. */
  planFreeze(from: DateOnly, until: DateOnly, plan: Plan, today: DateOnly): void {
    this.#ensureActive();
    this.#ensureNoNotice();
    if (this.#openFreeze) {
      throw new BusinessRuleError("freeze_planned", `There already is a freeze from ${this.#openFreeze.state.from}.`);
    }
    if (from < today || until < from || until > addYears(from, 1)) {
      throw new BusinessRuleError("invalid_freeze", "A freeze starts today or later, and ends within a year.");
    }
    const allowed = plan.state.freezeDaysPerYear;
    for (const year of new Set([yearOf(from), yearOf(until)])) {
      const used = this.freezeDaysIn(year);
      if (used + frozenDaysIn(year, { from, until }) > allowed) {
        throw new BusinessRuleError("too_many_freeze_days", `${used} of the ${allowed} freeze days of ${year} are used.`);
      }
    }
    this.#freezes.push(new Freeze(0, { from, until, isOver: false }));
  }

  /** Takes back a freeze that is planned, or ends one before its time. */
  stopFreeze(today: DateOnly): void {
    if (!this.#openFreeze) {
      throw new BusinessRuleError("no_freeze", "There is no freeze to stop.");
    }
    this.#endFreeze(addDays(today, -1));
    if (this.#state.status === "Frozen") {
      this.#moveTo("Active");
    }
  }

  /** Gives notice. A membership that didn't start or that lapsed ends at once. */
  cancel(reason: string | null, plan: Plan, now: Date): void {
    const { status } = this.#state;
    const checkedReason = Guard.optionalText(reason, "Reason", Membership.ReasonMaxLength);
    if (status === "Active" || status === "Frozen") {
      this.#ensureNoNotice();
      Object.assign(this.#state, { noticeUntil: addDays(dateOf(now), plan.state.noticeDays), cancelReason: checkedReason });
    } else {
      Membership.Transitions.ensureCanTransition(status, "Cancelled");
      this.#state.cancelReason = checkedReason;
      this.#end(now);
    }
  }

  withdrawNotice(): void {
    if (this.#state.noticeUntil === null || this.#state.endedOn !== null) {
      throw new BusinessRuleError("no_notice", "There is no notice to withdraw.");
    }
    Object.assign(this.#state, { noticeUntil: null, cancelReason: null });
  }

  /** Continues a lapsed membership, with a new period when the old one is over. */
  reinstate(today: DateOnly): void {
    if (this.#state.status !== "Lapsed") {
      throw new BusinessRuleError("not_lapsed", "Only a lapsed membership can be reinstated.");
    }
    this.#moveTo("Active");
    Object.assign(this.#state, { noticeUntil: null, cancelReason: null });
    if (this.#state.renewsOn < today) {
      Object.assign(this.#state, { renewsOn: today, billingDay: dayOf(today) });
    }
  }

  get #openFreeze(): Freeze | undefined {
    return this.#freezes.find((freeze) => !freeze.state.isOver);
  }

  /** The period after this one, which is shorter when the notice period ends in it. */
  #nextPeriod(plan: Plan): Period {
    const { renewsOn, billingDay, noticeUntil } = this.#state;
    const period = wholePeriod(renewsOn, plan, billingDay);
    return noticeUntil !== null && noticeUntil < period.renewsOn
      ? { ...period, renewsOn: noticeUntil, billingDay: dayOf(noticeUntil) }
      : period;
  }

  #renew(plan: Plan, now: Date): ChargeLine {
    const { renewsOn: periodFrom, periodFrom: last } = this.#state;
    const period = this.#nextPeriod(plan);
    Object.assign(this.#state, period);
    const amount = valueFrom(periodFrom, period);
    if (last !== null && amount > 0) {
      this.raise((): RenewalCharged => ({ type: "RenewalCharged", occurredAt: now, membershipId: this.id, amount, periodFrom }));
    }
    const description = `${plan.code} from ${periodFrom} until ${addDays(period.renewsOn, -1)}`;
    return { kind: "Period", description, amount, periodFrom };
  }

  #startFreeze(now: Date): void {
    const freeze = this.#openFreeze;
    if (!freeze) {
      return;
    }
    this.#moveTo("Frozen");
    const { from, until } = freeze.state;
    const renewsOn = addDays(this.#state.renewsOn, frozenDays(from, until));
    this.#state.renewsOn = renewsOn;
    this.raise((): MembershipFrozen => ({ type: "MembershipFrozen", occurredAt: now, membershipId: this.id, until, renewsOn }));
  }

  /** Days that weren't frozen after all no longer extend the period. */
  #endFreeze(lastDay: DateOnly): void {
    const freeze = this.#openFreeze;
    if (!freeze) {
      return;
    }
    this.#freezes = this.#freezes.filter((other) => other !== freeze);
    if (this.#state.status !== "Frozen") {
      return;
    }
    const { from, until } = freeze.state;
    const last = maxDate(minDate(until, lastDay), addDays(from, -1));
    this.#state.renewsOn = addDays(this.#state.renewsOn, frozenDays(from, last) - frozenDays(from, until));
    if (last >= from) {
      this.#freezes.push(new Freeze(freeze.id, { from, until: last, isOver: true }));
      this.#state.billingDay = dayOf(this.#state.renewsOn);
    }
  }

  #end(now: Date): void {
    this.#endFreeze(dateOf(now));
    this.#moveTo("Cancelled");
    this.#state.endedOn = dateOf(now);
    const reason = this.#state.cancelReason;
    this.raise((): MembershipCancelled => ({ type: "MembershipCancelled", occurredAt: now, membershipId: this.id, reason }));
  }

  #moveTo(status: MembershipStatus): void {
    Membership.Transitions.ensureCanTransition(this.#state.status, status);
    this.#state.status = status;
  }

  #ensureActive(): void {
    if (this.#state.status !== "Active") {
      throw new BusinessRuleError("not_active", `The membership is ${this.#state.status}, so this can't be done.`);
    }
  }

  #ensureNoNotice(): void {
    if (this.#state.noticeUntil !== null) {
      throw new BusinessRuleError("notice_given", `Notice was given, and the membership ends on ${this.endsOn}.`);
    }
  }

  #ensureOther(plan: Plan): void {
    plan.ensureActive();
    if (plan.id === this.#state.planId) {
      throw new BusinessRuleError("same_plan", `The membership already has plan ${plan.code}.`);
    }
  }
}
