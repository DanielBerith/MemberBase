import { z } from "zod";
import { dateOf, yearOf, type DateOnly } from "../../domain/common/dates.js";
import { BusinessRuleError } from "../../domain/common/errors.js";
import { round } from "../../domain/common/numbers.js";
import { Payment } from "../../domain/billing/payment.js";
import type { FreezeState } from "../../domain/memberships/freeze.js";
import { Membership, MembershipStatuses, type MembershipState } from "../../domain/memberships/membership.js";
import type { PlanChange } from "../../domain/memberships/period.js";
import { balanceOf, charge, payOpenCharges } from "../billing/ledger.js";
import { ConflictError } from "../common/errors.js";
import { mapPage, type Paged } from "../common/paging.js";
import { date, id, object, optionalDate, optionalText, pagingShape, parse, query } from "../common/validation.js";
import { memberWith } from "../members/member-service.js";
import { planWith } from "../plans/plan-service.js";
import { found, type AppUnitOfWork, type Tx } from "../repositories.js";
import { bringUpToDate } from "./progress.js";

const startRequest = object({ memberId: id(), planId: id(), startsOn: optionalDate() });

const planRequest = object({ planId: id() });

const planChangeQuery = z.object({ planId: query.requiredId() });

const freezeRequest = object({ from: optionalDate(), until: date() });

const cancelRequest = object({ reason: optionalText(Membership.ReasonMaxLength) });

const membershipQuery = z.object({
  search: query.text(),
  memberId: query.id(),
  planId: query.id(),
  status: query.oneOf(MembershipStatuses),
  isEnding: query.boolean(),
  renewsBy: query.date(),
  ...pagingShape,
});

export interface MembershipDto extends Omit<MembershipState, "version" | "periodDays" | "billingDay"> {
  memberCode: string;
  memberName: string;
  planCode: string;
  endsOn: DateOnly | null;
  freezes: FreezeState[];
  /** How many days can still be frozen this year. */
  freezeDaysLeft: number;
}

export interface PlanChangeDto {
  credit: number;
  charge: number;
  /** Below zero when the member gets money back. */
  amountDue: number;
  renewsOn: DateOnly;
}

/** Every change first does what is due for the membership, so it never depends on when the daily job ran. */
export class MembershipService {
  readonly #uow: AppUnitOfWork;

  constructor(uow: AppUnitOfWork) {
    this.#uow = uow;
  }

  list(input: unknown): Paged<MembershipDto> {
    const filter = parse(membershipQuery, input);
    return this.#uow.read((tx) => mapPage(tx.memberships.list(filter), (membership) => membershipDto(tx, membership)));
  }

  get(membershipId: number): MembershipDto {
    return this.#uow.read((tx) => membershipDto(tx, membershipWith(tx, membershipId)));
  }

  start(actor: string, input: unknown): Promise<MembershipDto> {
    const request = parse(startRequest, input);
    return this.#uow.write(actor, (tx) => {
      const today = dateOf(tx.now);
      const plan = planWith(tx, request.planId);
      ensureCanStart(tx, request.memberId);
      const membership = tx.memberships.add(Membership.start(request.memberId, plan, request.startsOn ?? today, today));
      tx.save();
      bringUpToDate(tx, membership);
      return membershipDto(tx, membership);
    });
  }

  quotePlanChange(membershipId: number, input: unknown): PlanChangeDto {
    const { planId } = parse(planChangeQuery, input);
    return this.#uow.read((tx) => {
      const membership = membershipWith(tx, membershipId);
      const [from, to] = [planWith(tx, membership.state.planId), planWith(tx, planId)];
      return planChangeDto(membership.quotePlanChange(from, to, dateOf(tx.now)));
    });
  }

  changePlan(actor: string, membershipId: number, input: unknown): Promise<MembershipDto> {
    const { planId } = parse(planRequest, input);
    return this.#change(actor, membershipId, (membership, tx) => {
      const [from, to] = [planWith(tx, membership.state.planId), planWith(tx, planId)];
      const change = membership.changePlan(from, to, dateOf(tx.now));
      if (change) {
        settle(tx, membership, `Change from ${from.code} to ${to.code}`, planChangeDto(change).amountDue);
      }
    });
  }

  freeze(actor: string, membershipId: number, input: unknown): Promise<MembershipDto> {
    const { from, until } = parse(freezeRequest, input);
    return this.#change(actor, membershipId, (membership, tx) => {
      const today = dateOf(tx.now);
      membership.planFreeze(from ?? today, until, planWith(tx, membership.state.planId), today);
    });
  }

  stopFreeze(actor: string, membershipId: number): Promise<MembershipDto> {
    return this.#change(actor, membershipId, (membership, tx) => membership.stopFreeze(dateOf(tx.now)));
  }

  cancel(actor: string, membershipId: number, input: unknown): Promise<MembershipDto> {
    const { reason } = parse(cancelRequest, input ?? {});
    return this.#change(actor, membershipId, (membership, tx) => membership.cancel(reason, planWith(tx, membership.state.planId), tx.now));
  }

  withdrawNotice(actor: string, membershipId: number): Promise<MembershipDto> {
    return this.#change(actor, membershipId, (membership) => membership.withdrawNotice());
  }

  /** The member has to pay everything first. */
  reinstate(actor: string, membershipId: number): Promise<MembershipDto> {
    return this.#change(actor, membershipId, (membership, tx) => {
      ensureCanStart(tx, membership.state.memberId);
      membership.reinstate(dateOf(tx.now));
    });
  }

  #change(actor: string, membershipId: number, change: (membership: Membership, tx: Tx) => void): Promise<MembershipDto> {
    return this.#uow.write(actor, (tx) => {
      const membership = membershipWith(tx, membershipId);
      bringUpToDate(tx, membership);
      change(membership, tx);
      bringUpToDate(tx, membership);
      return membershipDto(tx, membership);
    });
  }
}

function membershipWith(tx: Tx, membershipId: number): Membership {
  return found(tx.memberships.get(membershipId), "Membership", membershipId);
}

/** A member has one running membership at a time, and no new one while money is owed for an old one. */
function ensureCanStart(tx: Tx, memberId: number): void {
  const { code } = memberWith(tx, memberId);
  const running = tx.memberships.runningOf(memberId);
  if (running) {
    throw new ConflictError(`${code} already has membership ${running.id}.`);
  }
  const balance = balanceOf(tx, memberId);
  if (balance > 0) {
    throw new BusinessRuleError("money_owed", `${code} has to pay ${balance.toFixed(2)} first.`);
  }
}

/** Charges the difference of a plan change, or gives credit for it. */
function settle(tx: Tx, membership: Membership, description: string, amount: number): void {
  const { memberId } = membership.state;
  if (amount > 0) {
    charge(tx, memberId, membership.id, { kind: "PlanChange", description, amount });
  } else if (amount < 0) {
    tx.payments.add(Payment.credit(memberId, -amount, description, dateOf(tx.now)));
    payOpenCharges(tx, memberId);
  }
}

function planChangeDto({ credit, charge: price, period }: PlanChange): PlanChangeDto {
  return { credit, charge: price, amountDue: round(price - credit), renewsOn: period.renewsOn };
}

function membershipDto(tx: Tx, membership: Membership): MembershipDto {
  const { version: _version, periodDays: _days, billingDay: _day, ...state } = membership.state;
  const { code: memberCode, name: memberName } = memberWith(tx, state.memberId).state;
  const plan = planWith(tx, state.planId);
  return {
    ...state,
    id: membership.id,
    memberCode,
    memberName,
    planCode: plan.code,
    endsOn: membership.endsOn,
    freezes: membership.freezes.map((freeze) => freeze.state),
    freezeDaysLeft: Math.max(0, plan.state.freezeDaysPerYear - membership.freezeDaysIn(yearOf(dateOf(tx.now)))),
  };
}
