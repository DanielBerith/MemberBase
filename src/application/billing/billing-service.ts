import { z } from "zod";
import { dateOf, type DateOnly } from "../../domain/common/dates.js";
import { BusinessRuleError } from "../../domain/common/errors.js";
import { ChargeKinds, type Charge, type ChargeState } from "../../domain/billing/charge.js";
import { Payment, PaymentKinds, type AllocationState, type PaymentState } from "../../domain/billing/payment.js";
import { Member } from "../../domain/members/member.js";
import { RequestValidationError } from "../common/errors.js";
import { mapPage, type Paged } from "../common/paging.js";
import { checkDateRange, code, list, number, object, optionalDate, pagingShape, parse, query, text } from "../common/validation.js";
import { memberWith } from "../members/member-service.js";
import { bringUpToDate } from "../memberships/progress.js";
import { found, type AppUnitOfWork, type Tx } from "../repositories.js";
import { balanceOf, charge, payOpenCharges } from "./ledger.js";

const MaxAmount = 1_000_000;
const MaxPayments = 1_000;

const amount = () => number({ min: 0, max: MaxAmount, decimals: 2 });

const paymentRequest = object({
  amount: amount(),
  receivedOn: optionalDate(),
  description: text(Payment.TextMaxLength).default("Payment"),
});

const refundRequest = object({ amount: amount(), description: text(Payment.TextMaxLength).default("Refund") });

const batchRequest = object({
  receivedOn: optionalDate(),
  description: text(Payment.TextMaxLength).default("Payment"),
  payments: list(object({ memberCode: code(Member.CodeMaxLength), amount: amount() }), {
    min: 1,
    max: MaxPayments,
    minMessage: "Give at least one payment.",
    noun: "payments",
  }),
});

const reasonRequest = object({ reason: text(Payment.TextMaxLength) });

const period = { from: query.date(), to: query.date(), ...pagingShape };

const chargeQuery = z
  .object({
    memberId: query.id(),
    membershipId: query.id(),
    kind: query.oneOf(ChargeKinds),
    isOpen: query.boolean(),
    ...period,
  })
  .superRefine((value, ctx) => checkDateRange(value.from, value.to, ctx, "to", "from"));

const paymentQuery = z
  .object({
    search: query.text(),
    memberId: query.id(),
    kind: query.oneOf(PaymentKinds),
    isReversed: query.boolean(),
    ...period,
  })
  .superRefine((value, ctx) => checkDateRange(value.from, value.to, ctx, "to", "from"));

export interface ChargeDto extends Omit<ChargeState, "version"> {
  open: number;
}

export interface PaymentDto extends Omit<PaymentState, "version"> {
  allocations: AllocationState[];
}

export interface DailyCheckDto {
  charges: number;
  lapsed: number[];
  cancelled: number[];
}

export class BillingService {
  readonly #uow: AppUnitOfWork;

  constructor(uow: AppUnitOfWork) {
    this.#uow = uow;
  }

  charges(input: unknown): Paged<ChargeDto> {
    const filter = parse(chargeQuery, input);
    return this.#uow.read((tx) => mapPage(tx.charges.list(filter), chargeDto));
  }

  payments(input: unknown): Paged<PaymentDto> {
    const filter = parse(paymentQuery, input);
    return this.#uow.read((tx) => mapPage(tx.payments.list(filter), paymentDto));
  }

  payment(id: number): PaymentDto {
    return this.#uow.read((tx) => paymentDto(paymentWith(tx, id)));
  }

  /** The money goes to the oldest charges first, and what is left to later ones. */
  receive(actor: string, memberId: number, input: unknown): Promise<PaymentDto> {
    const request = parse(paymentRequest, input);
    return this.#uow.write(actor, (tx) => paymentDto(receive(tx, memberWith(tx, memberId), request.amount, request)));
  }

  /** Books the payments of a bank file, or none of them when a member is unknown. */
  receiveBatch(actor: string, input: unknown): Promise<PaymentDto[]> {
    const { payments, ...request } = parse(batchRequest, input);
    return this.#uow.write(actor, (tx) =>
      payments.map((one, i) => {
        const member = tx.members.withCode(one.memberCode.toUpperCase());
        if (!member) {
          throw RequestValidationError.single(`payments[${i}].memberCode`, "There is no member with this code.");
        }
        return paymentDto(receive(tx, member, one.amount, request));
      }),
    );
  }

  reverse(actor: string, paymentId: number, input: unknown): Promise<PaymentDto> {
    const { reason } = parse(reasonRequest, input);
    return this.#uow.write(actor, (tx) => {
      const payment = paymentWith(tx, paymentId);
      const charges = tx.charges.withIds(payment.allocations.map((allocation) => allocation.state.chargeId));
      payment.reverse(reason, charges, tx.now);
      payOpenCharges(tx, payment.state.memberId);
      return paymentDto(payment);
    });
  }

  /** Pays back money that a member has left. It is a charge that the money is used for. */
  refund(actor: string, memberId: number, input: unknown): Promise<ChargeDto> {
    const request = parse(refundRequest, input);
    return this.#uow.write(actor, (tx) => {
      const member = memberWith(tx, memberId);
      const credit = Math.max(0, -balanceOf(tx, memberId));
      if (request.amount > credit) {
        throw new BusinessRuleError("not_enough_credit", `${member.code} has ${credit.toFixed(2)} left.`);
      }
      return chargeDto(charge(tx, memberId, null, { kind: "Refund", ...request }));
    });
  }

  /** Writes off what is open of a charge, by giving credit for it. */
  waive(actor: string, chargeId: number, input: unknown): Promise<ChargeDto> {
    const { reason } = parse(reasonRequest, input);
    return this.#uow.write(actor, (tx) => {
      const waived = found(tx.charges.withIds([chargeId])[0], "Charge", chargeId);
      if (waived.open === 0) {
        throw new BusinessRuleError("already_paid", "There is nothing open on this charge.");
      }
      const credit = Payment.credit(waived.state.memberId, waived.open, `Waived: ${reason}`, dateOf(tx.now));
      credit.allocate([waived]);
      tx.payments.add(credit);
      return chargeDto(waived);
    });
  }

  /** Does everything that is due today for every membership. Running it again does nothing. */
  dailyCheck(actor: string): Promise<DailyCheckDto> {
    return this.#uow.write(actor, (tx) => {
      const memberships = tx.memberships.running();
      const charges = memberships.reduce((total, membership) => total + bringUpToDate(tx, membership), 0);
      const idsWith = (status: string) => memberships.filter(({ state }) => state.status === status).map(({ id }) => id);
      return { charges, lapsed: idsWith("Lapsed"), cancelled: idsWith("Cancelled") };
    });
  }
}

function receive(tx: Tx, member: Member, paid: number, request: { receivedOn: DateOnly | null; description: string }): Payment {
  const receivedOn = request.receivedOn ?? dateOf(tx.now);
  const payment = tx.payments.add(Payment.receive(member.id, paid, request.description, receivedOn, tx.now));
  payOpenCharges(tx, member.id);
  return payment;
}

function paymentWith(tx: Tx, id: number): Payment {
  return found(tx.payments.get(id), "Payment", id);
}

function chargeDto(raised: Charge): ChargeDto {
  const { version: _version, ...state } = raised.state;
  return { ...state, id: raised.id, open: raised.open };
}

function paymentDto(payment: Payment): PaymentDto {
  const { version: _version, ...state } = payment.state;
  return { ...state, id: payment.id, allocations: payment.allocations.map((allocation) => allocation.state) };
}
