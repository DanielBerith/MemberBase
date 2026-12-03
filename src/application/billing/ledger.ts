import { dateOf } from "../../domain/common/dates.js";
import { round, sumBy } from "../../domain/common/numbers.js";
import { Charge, type ChargeLine } from "../../domain/billing/charge.js";
import type { Tx } from "../repositories.js";

/** What a member owes, or below zero what is left of their payments. */
export function balanceOf(tx: Tx, memberId: number): number {
  const owed = sumBy(tx.charges.openOf(memberId), (charge) => charge.open);
  return round(owed - sumBy(tx.payments.withCreditOf(memberId), (payment) => payment.state.remaining));
}

/** Uses the money that a member has left for their oldest charges. */
export function payOpenCharges(tx: Tx, memberId: number): void {
  tx.save();
  const open = tx.charges.openOf(memberId);
  for (const payment of tx.payments.withCreditOf(memberId)) {
    payment.allocate(open);
  }
  tx.save();
}

export function charge(tx: Tx, memberId: number, membershipId: number | null, line: ChargeLine): Charge {
  const raised = tx.charges.add(Charge.raise(memberId, membershipId, line, dateOf(tx.now)));
  payOpenCharges(tx, memberId);
  return raised;
}
