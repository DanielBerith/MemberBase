import { and, asc, between, desc, eq, gt, gte, inArray, isNotNull, isNull, lt, lte, min, sql, type SQL } from "drizzle-orm";
import { pageOf, paged, pageWindow, type Paged, type PageRequest } from "../../application/common/paging.js";
import type {
  Arrears,
  ChargeFilter,
  ChargeRepository,
  MonthAmounts,
  PaymentFilter,
  PaymentRepository,
  Repositories,
} from "../../application/repositories.js";
import type { Charge, ChargeKind } from "../../domain/billing/charge.js";
import type { Payment, PaymentKind } from "../../domain/billing/payment.js";
import type { DateOnly } from "../../domain/common/dates.js";
import { SqliteAuditRepository } from "./audit-repository.js";
import { chargeMapping, paymentMapping, restoreCharge, restorePayment } from "./mappings.js";
import { SqliteMemberRepository, SqliteMembershipRepository, SqlitePlanRepository } from "./member-repositories.js";
import { allOf, contains, countRows, groupBy, Repository } from "./repository.js";
import { allocations, charges, payments } from "./schema.js";
import type { RepositoryContext } from "./unit-of-work.js";

function perMonth(rows: readonly { month: string; amount: number }[]): MonthAmounts {
  return new Map(rows.map((row) => [row.month, row.amount]));
}

const monthOf = (column: typeof charges.chargedOn | typeof payments.receivedOn) => sql<string>`substr(${column}, 1, 7)`;
const total = (column: typeof charges.amount | typeof payments.amount) => sql<number>`round(sum(${column}), 2)`;

export class SqliteChargeRepository extends Repository<Charge> implements ChargeRepository {
  protected readonly mapping = chargeMapping;

  withIds(ids: readonly number[]): Charge[] {
    return this.#find(inArray(charges.id, [...ids]));
  }

  ofMember(memberId: number): Charge[] {
    return this.#find(eq(charges.memberId, memberId));
  }

  openOf(memberId: number): Charge[] {
    return this.#find(and(eq(charges.memberId, memberId), lt(charges.paid, charges.amount)));
  }

  arrears(page: PageRequest): Paged<Arrears> {
    const c = charges;
    const dueOn = min(c.dueOn);
    const owed = sql<number>`round(sum(${c.amount} - ${c.paid}), 2)`;
    const rows = this.db
      .select({ memberId: c.memberId, owed, dueOn: sql<string>`${dueOn}` })
      .from(c)
      .where(lt(c.paid, c.amount))
      .groupBy(c.memberId)
      .orderBy(dueOn, asc(c.memberId))
      .all();
    return pageOf(rows, page);
  }

  perMonth(kinds: readonly ChargeKind[], from: DateOnly, to: DateOnly): MonthAmounts {
    const c = charges;
    const month = monthOf(c.chargedOn);
    const condition = and(inArray(c.kind, [...kinds]), between(c.chargedOn, from, to));
    return perMonth(
      this.db
        .select({ month, amount: total(c.amount) })
        .from(c)
        .where(condition)
        .groupBy(month)
        .all(),
    );
  }

  list(filter: ChargeFilter): Paged<Charge> {
    const c = charges;
    const condition = allOf([
      filter.memberId === undefined ? undefined : eq(c.memberId, filter.memberId),
      filter.membershipId === undefined ? undefined : eq(c.membershipId, filter.membershipId),
      filter.kind === undefined ? undefined : eq(c.kind, filter.kind),
      filter.isOpen === undefined ? undefined : filter.isOpen ? lt(c.paid, c.amount) : gte(c.paid, c.amount),
      filter.from === undefined ? undefined : gte(c.chargedOn, filter.from),
      filter.to === undefined ? undefined : lte(c.chargedOn, filter.to),
    ]);
    const { page, size, offset } = pageWindow(filter);
    const rows = this.db.select().from(c).where(condition).orderBy(desc(c.id)).limit(size).offset(offset).all();
    return paged(this.#restore(rows), page, size, countRows(this.db, c, condition));
  }

  #find(condition: SQL | undefined): Charge[] {
    return this.#restore(this.db.select().from(charges).where(condition).orderBy(asc(charges.id)).all());
  }

  #restore(rows: readonly (typeof charges.$inferSelect)[]): Charge[] {
    return rows.map((row) => this.loaded(row.id, () => restoreCharge(row)));
  }
}

export class SqlitePaymentRepository extends Repository<Payment> implements PaymentRepository {
  protected readonly mapping = paymentMapping;

  get(id: number): Payment | undefined {
    return this.#find(eq(payments.id, id))[0];
  }

  ofMember(memberId: number): Payment[] {
    return this.#find(eq(payments.memberId, memberId));
  }

  withCreditOf(memberId: number): Payment[] {
    return this.#find(and(eq(payments.memberId, memberId), gt(payments.remaining, 0)));
  }

  perMonth(kind: PaymentKind, from: DateOnly, to: DateOnly): MonthAmounts {
    const p = payments;
    const month = monthOf(p.receivedOn);
    const condition = and(eq(p.kind, kind), isNull(p.reversedOn), between(p.receivedOn, from, to));
    return perMonth(
      this.db
        .select({ month, amount: total(p.amount) })
        .from(p)
        .where(condition)
        .groupBy(month)
        .all(),
    );
  }

  list(filter: PaymentFilter): Paged<Payment> {
    const p = payments;
    const { isReversed } = filter;
    const condition = allOf([
      filter.search ? contains(p.description, filter.search) : undefined,
      filter.memberId === undefined ? undefined : eq(p.memberId, filter.memberId),
      filter.kind === undefined ? undefined : eq(p.kind, filter.kind),
      isReversed === undefined ? undefined : isReversed ? isNotNull(p.reversedOn) : isNull(p.reversedOn),
      filter.from === undefined ? undefined : gte(p.receivedOn, filter.from),
      filter.to === undefined ? undefined : lte(p.receivedOn, filter.to),
    ]);
    const { page, size, offset } = pageWindow(filter);
    const rows = this.db.select().from(p).where(condition).orderBy(desc(p.id)).limit(size).offset(offset).all();
    return paged(this.#restore(rows), page, size, countRows(this.db, p, condition));
  }

  #find(condition: SQL | undefined): Payment[] {
    return this.#restore(this.db.select().from(payments).where(condition).orderBy(asc(payments.id)).all());
  }

  #restore(rows: readonly (typeof payments.$inferSelect)[]): Payment[] {
    const a = allocations;
    const ids = rows.map((row) => row.id);
    const parts = groupBy(this.db.select().from(a).where(inArray(a.paymentId, ids)).orderBy(asc(a.id)).all(), (row) => row.paymentId);
    return rows.map((row) => this.loaded(row.id, () => restorePayment(row, parts.get(row.id) ?? [])));
  }
}

export function createRepositories(context: RepositoryContext): Repositories {
  return {
    plans: new SqlitePlanRepository(context),
    members: new SqliteMemberRepository(context),
    memberships: new SqliteMembershipRepository(context),
    charges: new SqliteChargeRepository(context),
    payments: new SqlitePaymentRepository(context),
    audit: new SqliteAuditRepository(context.db),
  };
}
