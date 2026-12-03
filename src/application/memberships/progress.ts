import { addDays, dateOf } from "../../domain/common/dates.js";
import type { Membership } from "../../domain/memberships/membership.js";
import { charge } from "../billing/ledger.js";
import { planWith } from "../plans/plan-service.js";
import type { Tx } from "../repositories.js";

/** Takes every step that is due, in the order of their days, and returns how many charges that gave. */
export function bringUpToDate(tx: Tx, membership: Membership): number {
  const { memberId } = membership.state;
  const today = dateOf(tx.now);
  let charges = 0;
  for (;;) {
    const plan = planWith(tx, membership.state.planId);
    const [oldest] = tx.charges.openOf(memberId);
    const step = membership.nextStep(oldest ? addDays(oldest.state.dueOn, plan.state.graceDays + 1) : null);
    if (!step || step.on > today) {
      return charges;
    }
    const line = membership.take(step, plan, tx.now);
    if (line && line.amount > 0) {
      charge(tx, memberId, membership.id, line);
      charges += 1;
    }
  }
}
