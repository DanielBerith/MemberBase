import { dateOf, type DateOnly } from "../common/dates.js";
import { AggregateRoot, Entity } from "../common/entity.js";
import { BusinessRuleError } from "../common/errors.js";
import { Guard } from "../common/guard.js";
import { round } from "../common/numbers.js";
import type { Charge } from "./charge.js";

export const PaymentKinds = ["Payment", "Credit"] as const;
export type PaymentKind = (typeof PaymentKinds)[number];

export interface PaymentState {
  id: number;
  version: number;
  memberId: number;
  kind: PaymentKind;
  description: string;
  amount: number;
  /** What isn't used for a charge yet. */
  remaining: number;
  receivedOn: DateOnly;
  reversedOn: DateOnly | null;
  reversalReason: string | null;
}

export interface AllocationState {
  chargeId: number;
  amount: number;
}

/** The part of a payment that was used for a charge. */
export class Allocation extends Entity {
  readonly state: Readonly<AllocationState>;

  constructor(id: number, state: AllocationState) {
    super(id);
    this.state = state;
  }
}

/** Money from a member, or credit for the rest of a more expensive plan. */
export class Payment extends AggregateRoot {
  static readonly TextMaxLength = 200;

  readonly state: Readonly<PaymentState>;
  readonly #state: PaymentState;
  #allocations: Allocation[];

  private constructor(state: PaymentState, allocations: readonly Allocation[]) {
    super(state.id, state.version);
    this.#state = { ...state };
    this.state = this.#state;
    this.#allocations = [...allocations];
  }

  static receive(memberId: number, amount: number, description: string, receivedOn: DateOnly, now: Date): Payment {
    if (receivedOn > dateOf(now)) {
      throw new BusinessRuleError("date_in_future", `${receivedOn} is in the future.`);
    }
    return Payment.#create(memberId, "Payment", amount, description, receivedOn);
  }

  static credit(memberId: number, amount: number, description: string, today: DateOnly): Payment {
    return Payment.#create(memberId, "Credit", amount, description, today);
  }

  static restore(state: PaymentState, allocations: readonly Allocation[]): Payment {
    return new Payment(state, allocations);
  }

  static #create(memberId: number, kind: PaymentKind, amount: number, description: string, receivedOn: DateOnly): Payment {
    const text = Guard.text(description, "Description", Payment.TextMaxLength);
    const reversal = { reversedOn: null, reversalReason: null };
    return new Payment({ id: 0, version: 0, memberId, kind, description: text, amount, remaining: amount, receivedOn, ...reversal }, []);
  }

  get allocations(): readonly Allocation[] {
    return this.#allocations;
  }

  /** Pays the charges in the order they are given, as far as the money goes. */
  allocate(charges: readonly Charge[]): void {
    for (const charge of charges) {
      const amount = Math.min(charge.open, this.#state.remaining);
      if (amount > 0) {
        charge.pay(amount);
        this.#state.remaining = round(this.#state.remaining - amount);
        this.#allocations.push(new Allocation(0, { chargeId: charge.id, amount }));
      }
    }
  }

  /** For money that went back, such as a direct debit that failed. <charges> are the ones it was used for. */
  reverse(reason: string, charges: readonly Charge[], now: Date): void {
    if (this.#state.kind !== "Payment") {
      throw new BusinessRuleError("not_a_payment", "Only a payment can be reversed.");
    }
    if (this.#state.reversedOn !== null) {
      throw new BusinessRuleError("already_reversed", `The payment was reversed on ${this.#state.reversedOn}.`);
    }
    const today = dateOf(now);
    const reversalReason = Guard.text(reason, "Reason", Payment.TextMaxLength);
    for (const { state } of this.#allocations) {
      charges.find((charge) => charge.id === state.chargeId)?.reopen(state.amount, today);
    }
    this.#allocations = [];
    Object.assign(this.#state, { remaining: 0, reversedOn: today, reversalReason });
  }
}
