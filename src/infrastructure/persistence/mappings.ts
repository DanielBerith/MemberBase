import type { AggregateRoot } from "../../domain/common/entity.js";
import { Charge, type ChargeKind } from "../../domain/billing/charge.js";
import { Allocation, Payment, type PaymentKind } from "../../domain/billing/payment.js";
import type { Member } from "../../domain/members/member.js";
import { Freeze } from "../../domain/memberships/freeze.js";
import { Membership, type MembershipStatus } from "../../domain/memberships/membership.js";
import type { Plan } from "../../domain/plans/plan.js";
import type { AggregateMapping, ChildMapping, VersionedTable } from "./change-tracker.js";
import { allocations, charges, freezes, members, memberships, payments, plans } from "./schema.js";

function mapping<A extends AggregateRoot & { state: { id: number; version: number } }>(
  entityType: string,
  table: VersionedTable,
  children: readonly ChildMapping<A>[] = [],
): AggregateMapping<A> {
  return {
    entityType,
    table,
    row: ({ state }) => {
      const { id: _id, version: _version, ...row } = state;
      return row;
    },
    children,
  };
}

export const planMapping = mapping<Plan>("Plan", plans);
export const memberMapping = mapping<Member>("Member", members);
export const chargeMapping = mapping<Charge>("Charge", charges);

export const membershipMapping = mapping<Membership>("Membership", memberships, [
  {
    entityType: "Freeze",
    table: freezes,
    rows: (membership) => membership.freezes.map((freeze) => ({ entity: freeze, row: { membershipId: membership.id, ...freeze.state } })),
  },
]);

export const paymentMapping = mapping<Payment>("Payment", payments, [
  {
    entityType: "Allocation",
    table: allocations,
    rows: (payment) => payment.allocations.map((part) => ({ entity: part, row: { paymentId: payment.id, ...part.state } })),
  },
]);

export function restoreMembership(row: typeof memberships.$inferSelect, parts: readonly (typeof freezes.$inferSelect)[]): Membership {
  return Membership.restore(
    { ...row, status: row.status as MembershipStatus },
    parts.map(({ id, from, until, isOver }) => new Freeze(id, { from, until, isOver })),
  );
}

export function restoreCharge(row: typeof charges.$inferSelect): Charge {
  return Charge.restore({ ...row, kind: row.kind as ChargeKind });
}

export function restorePayment(row: typeof payments.$inferSelect, parts: readonly (typeof allocations.$inferSelect)[]): Payment {
  return Payment.restore(
    { ...row, kind: row.kind as PaymentKind },
    parts.map(({ id, chargeId, amount }) => new Allocation(id, { chargeId, amount })),
  );
}
