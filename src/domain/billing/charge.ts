import { maxDate, type DateOnly } from "../common/dates.js";
import { AggregateRoot } from "../common/entity.js";
import { round } from "../common/numbers.js";

export const ChargeKinds = ["JoiningFee", "Period", "PlanChange", "Refund"] as const;
export type ChargeKind = (typeof ChargeKinds)[number];

export interface ChargeLine {
  kind: ChargeKind;
  description: string;
  amount: number;
  /** For a period: a membership can be charged only once for a period that starts on this day. */
  periodFrom?: DateOnly;
}

export interface ChargeState {
  id: number;
  version: number;
  memberId: number;
  membershipId: number | null;
  kind: ChargeKind;
  description: string;
  amount: number;
  paid: number;
  chargedOn: DateOnly;
  dueOn: DateOnly;
  periodFrom: DateOnly | null;
}

/** Money that a member has to pay. */
export class Charge extends AggregateRoot {
  readonly state: Readonly<ChargeState>;
  readonly #state: ChargeState;

  private constructor(state: ChargeState) {
    super(state.id, state.version);
    this.#state = { ...state };
    this.state = this.#state;
  }

  static raise(memberId: number, membershipId: number | null, line: ChargeLine, today: DateOnly): Charge {
    const { kind, description, amount, periodFrom = null } = line;
    const dates = { chargedOn: today, dueOn: today, periodFrom };
    return new Charge({ id: 0, version: 0, memberId, membershipId, kind, description, amount, paid: 0, ...dates });
  }

  static restore(state: ChargeState): Charge {
    return new Charge(state);
  }

  get open(): number {
    return round(this.#state.amount - this.#state.paid);
  }

  pay(amount: number): void {
    this.#state.paid = round(this.#state.paid + amount);
  }

  /** Takes a payment away again. The member gets a new grace period for it. */
  reopen(amount: number, today: DateOnly): void {
    this.#state.paid = round(this.#state.paid - amount);
    this.#state.dueOn = maxDate(this.#state.dueOn, today);
  }
}
