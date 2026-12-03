import { z } from "zod";
import { addDays, dateOf, type DateOnly } from "../../domain/common/dates.js";
import { monthOf, monthsBetween, shiftMonth, type Month } from "../../domain/common/months.js";
import { statementOf, type Statement, type StatementLine } from "../../domain/billing/statement.js";
import { toCsv, type CsvColumns } from "../common/csv.js";
import { mapPage, pageOf, type Paged } from "../common/paging.js";
import { periodOf, periodQuery, type Period } from "../common/period.js";
import { pagingShape, parse, query } from "../common/validation.js";
import { memberWith } from "../members/member-service.js";
import { planWith } from "../plans/plan-service.js";
import type { AppUnitOfWork, Arrears, MonthAmounts } from "../repositories.js";

const DaysAhead = 30;

const pageQuery = z.object(pagingShape);

const renewalQuery = z.object({ until: query.date(), ...pagingShape });

export interface StatementDto extends Statement, Period {
  memberCode: string;
  memberName: string;
}

export interface ArrearsDto extends Arrears {
  memberCode: string;
  memberName: string;
  /** The day the membership lapses when nothing is paid, or null when none is running. */
  lapsesOn: DateOnly | null;
}

export interface RenewalDto {
  membershipId: number;
  memberCode: string;
  planCode: string;
  renewsOn: DateOnly;
  amount: number;
}

export interface IncomeDto {
  month: Month;
  /** Fees, periods and plan changes. */
  charged: number;
  received: number;
  refunded: number;
  /** Given back for cheaper plans, or written off. */
  credited: number;
}

const csvColumns: CsvColumns<StatementLine> = {
  Date: (line) => line.date,
  Description: (line) => line.description,
  Amount: (line) => line.amount,
  Balance: (line) => line.balance,
};

export class BillingReportService {
  readonly #uow: AppUnitOfWork;

  constructor(uow: AppUnitOfWork) {
    this.#uow = uow;
  }

  statement(memberId: number, input: unknown): StatementDto {
    const request = parse(periodQuery, input);
    return this.#uow.read((tx) => {
      const { code: memberCode, name: memberName } = memberWith(tx, memberId).state;
      const { from, to } = periodOf(request, tx.now);
      const statement = statementOf(tx.charges.ofMember(memberId), tx.payments.ofMember(memberId), from, to);
      return { memberCode, memberName, from, to, ...statement };
    });
  }

  exportStatement(memberId: number, input: unknown): string {
    return toCsv(csvColumns, this.statement(memberId, input).lines);
  }

  arrears(input: unknown): Paged<ArrearsDto> {
    const page = parse(pageQuery, input);
    return this.#uow.read((tx) =>
      mapPage(tx.charges.arrears(page), (arrears): ArrearsDto => {
        const { code: memberCode, name: memberName } = memberWith(tx, arrears.memberId).state;
        const membership = tx.memberships.runningOf(arrears.memberId);
        const lapsesOn = membership ? addDays(arrears.dueOn, planWith(tx, membership.state.planId).state.graceDays + 1) : null;
        return { ...arrears, memberCode, memberName, lapsesOn };
      }),
    );
  }

  /** The periods that will be charged, by default in the next 30 days. */
  renewals(input: unknown): Paged<RenewalDto> {
    const request = parse(renewalQuery, input);
    return this.#uow.read((tx) => {
      const until = request.until ?? addDays(dateOf(tx.now), DaysAhead);
      const renewals = tx.memberships.running().flatMap((membership): RenewalDto[] => {
        const { memberId, planId, renewsOn } = membership.state;
        const plan = planWith(tx, planId);
        const amount = membership.quoteRenewal(plan);
        const { code: memberCode } = memberWith(tx, memberId);
        return amount === null || renewsOn > until
          ? []
          : [{ membershipId: membership.id, memberCode, planCode: plan.code, renewsOn, amount }];
      });
      return pageOf(
        renewals.sort((a, b) => a.renewsOn.localeCompare(b.renewsOn)),
        request,
      );
    });
  }

  income(input: unknown): Paged<IncomeDto> {
    const request = parse(periodQuery, input);
    const page = parse(pageQuery, input);
    return this.#uow.read((tx) => {
      const { from, to } = periodOf(request, tx.now);
      const charged = tx.charges.perMonth(["JoiningFee", "Period", "PlanChange"], from, to);
      const refunded = tx.charges.perMonth(["Refund"], from, to);
      const received = tx.payments.perMonth("Payment", from, to);
      const credited = tx.payments.perMonth("Credit", from, to);
      const first = monthOf(from);
      const months = Array.from({ length: monthsBetween(first, monthOf(to)) + 1 }, (_, i) => shiftMonth(first, i));
      return mapPage(pageOf(months, page), (month): IncomeDto => {
        const inMonth = (amounts: MonthAmounts) => amounts.get(month) ?? 0;
        return { month, charged: inMonth(charged), received: inMonth(received), refunded: inMonth(refunded), credited: inMonth(credited) };
      });
    });
  }
}
