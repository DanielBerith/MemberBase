import type { DateOnly } from "../domain/common/dates.js";
import { NotFoundError } from "../domain/common/errors.js";
import type { Charge, ChargeKind } from "../domain/billing/charge.js";
import type { Payment, PaymentKind } from "../domain/billing/payment.js";
import type { Member } from "../domain/members/member.js";
import type { Membership, MembershipStatus } from "../domain/memberships/membership.js";
import type { Plan } from "../domain/plans/plan.js";
import type { AuditRepositories } from "./audit/audit-service.js";
import type { PageRequest, Paged } from "./common/paging.js";
import type { Transaction, UnitOfWork } from "./common/ports.js";

export interface PlanFilter extends PageRequest {
  search?: string | undefined;
  isActive?: boolean | undefined;
}

export interface PlanRepository {
  get(id: number): Plan | undefined;
  codeTaken(code: string): boolean;
  list(filter: PlanFilter): Paged<Plan>;
  add(plan: Plan): Plan;
}

export interface MemberFilter extends PageRequest {
  search?: string | undefined;
}

export interface MemberRepository {
  get(id: number): Member | undefined;
  withCode(code: string): Member | undefined;
  emailTaken(email: string, exceptId: number): boolean;
  list(filter: MemberFilter): Paged<Member>;
  add(member: Member): Member;
}

export interface MembershipFilter extends PageRequest {
  search?: string | undefined;
  memberId?: number | undefined;
  planId?: number | undefined;
  status?: MembershipStatus | undefined;
  /** Whether notice was given. */
  isEnding?: boolean | undefined;
  renewsBy?: DateOnly | undefined;
}

export interface StatusCount {
  planId: number;
  status: MembershipStatus;
  count: number;
}

export interface MembershipRepository {
  get(id: number): Membership | undefined;
  /** Memberships that are pending, active or frozen. */
  running(): Membership[];
  runningOf(memberId: number): Membership | undefined;
  list(filter: MembershipFilter): Paged<Membership>;
  countByStatus(): StatusCount[];
  add(membership: Membership): Membership;
}

export interface ChargeFilter extends PageRequest {
  memberId?: number | undefined;
  membershipId?: number | undefined;
  kind?: ChargeKind | undefined;
  isOpen?: boolean | undefined;
  from?: DateOnly | undefined;
  to?: DateOnly | undefined;
}

/** What a member owes. */
export interface Arrears {
  memberId: number;
  owed: number;
  dueOn: DateOnly;
}

/** An amount per month, written yyyy-mm. */
export type MonthAmounts = Map<string, number>;

export interface ChargeRepository {
  withIds(ids: readonly number[]): Charge[];
  ofMember(memberId: number): Charge[];
  /** Charges that aren't fully paid, the oldest first. */
  openOf(memberId: number): Charge[];
  /** Members who owe money, who waited longest first. */
  arrears(page: PageRequest): Paged<Arrears>;
  perMonth(kinds: readonly ChargeKind[], from: DateOnly, to: DateOnly): MonthAmounts;
  list(filter: ChargeFilter): Paged<Charge>;
  add(charge: Charge): Charge;
}

export interface PaymentFilter extends PageRequest {
  search?: string | undefined;
  memberId?: number | undefined;
  kind?: PaymentKind | undefined;
  isReversed?: boolean | undefined;
  from?: DateOnly | undefined;
  to?: DateOnly | undefined;
}

export interface PaymentRepository {
  get(id: number): Payment | undefined;
  ofMember(memberId: number): Payment[];
  /** Payments that weren't fully used, the oldest first. */
  withCreditOf(memberId: number): Payment[];
  /** Without payments that were reversed. */
  perMonth(kind: PaymentKind, from: DateOnly, to: DateOnly): MonthAmounts;
  list(filter: PaymentFilter): Paged<Payment>;
  add(payment: Payment): Payment;
}

export interface Repositories extends AuditRepositories {
  plans: PlanRepository;
  members: MemberRepository;
  memberships: MembershipRepository;
  charges: ChargeRepository;
  payments: PaymentRepository;
}

export type AppUnitOfWork = UnitOfWork<Repositories>;
export type Tx = Transaction<Repositories>;

export function found<T>(value: T | undefined, entityName: string, key: number | string): T {
  if (value === undefined) {
    throw new NotFoundError(entityName, key);
  }
  return value;
}
