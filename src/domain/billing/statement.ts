import type { DateOnly } from "../common/dates.js";
import { round, sumBy } from "../common/numbers.js";
import type { Charge } from "./charge.js";
import type { Payment } from "./payment.js";

export interface StatementLine {
  date: DateOnly;
  description: string;
  /** Below zero for money that came in. */
  amount: number;
  /** What the member owes after it. */
  balance: number;
}

export interface Statement {
  openingBalance: number;
  lines: StatementLine[];
  closingBalance: number;
}

type Entry = Omit<StatementLine, "balance">;

/** Everything that was charged and paid from <from> until <to>, starting from what was owed before. */
export function statementOf(charges: readonly Charge[], payments: readonly Payment[], from: DateOnly, to: DateOnly): Statement {
  const entries = [
    ...charges.map(({ state }): Entry => ({ date: state.chargedOn, description: state.description, amount: state.amount })),
    ...payments.flatMap(entriesOf),
  ].sort((a, b) => a.date.localeCompare(b.date));
  const openingBalance = sumBy(
    entries.filter((entry) => entry.date < from),
    (entry) => entry.amount,
  );
  let balance = openingBalance;
  const lines = entries
    .filter((entry) => entry.date >= from && entry.date <= to)
    .map((entry): StatementLine => {
      balance = round(balance + entry.amount);
      return { ...entry, balance };
    });
  return { openingBalance, lines, closingBalance: balance };
}

function entriesOf({ state }: Payment): Entry[] {
  const { receivedOn, reversedOn, description, reversalReason, amount } = state;
  const received = { date: receivedOn, description, amount: -amount };
  return reversedOn === null ? [received] : [received, { date: reversedOn, description: `${description}: ${reversalReason}`, amount }];
}
