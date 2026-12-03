import { and, asc, count, desc, eq, inArray, isNotNull, isNull, lte, ne, or } from "drizzle-orm";
import { paged, pageWindow, type Paged } from "../../application/common/paging.js";
import type {
  MemberFilter,
  MemberRepository,
  MembershipFilter,
  MembershipRepository,
  PlanFilter,
  PlanRepository,
  StatusCount,
} from "../../application/repositories.js";
import { Member } from "../../domain/members/member.js";
import type { Membership, MembershipStatus } from "../../domain/memberships/membership.js";
import { Plan } from "../../domain/plans/plan.js";
import { memberMapping, membershipMapping, planMapping, restoreMembership } from "./mappings.js";
import { allOf, contains, countRows, groupBy, Repository } from "./repository.js";
import { freezes, members, memberships, plans } from "./schema.js";

export class SqlitePlanRepository extends Repository<Plan> implements PlanRepository {
  protected readonly mapping = planMapping;

  get(id: number): Plan | undefined {
    return this.#restore(this.db.select().from(plans).where(eq(plans.id, id)).all())[0];
  }

  codeTaken(code: string): boolean {
    return countRows(this.db, plans, eq(plans.code, code)) > 0;
  }

  list(filter: PlanFilter): Paged<Plan> {
    const { search, isActive } = filter;
    const condition = allOf([
      search ? or(contains(plans.code, search), contains(plans.name, search)) : undefined,
      isActive === undefined ? undefined : eq(plans.isActive, isActive),
    ]);
    const { page, size, offset } = pageWindow(filter);
    const rows = this.db.select().from(plans).where(condition).orderBy(asc(plans.code)).limit(size).offset(offset).all();
    return paged(this.#restore(rows), page, size, countRows(this.db, plans, condition));
  }

  #restore(rows: readonly (typeof plans.$inferSelect)[]): Plan[] {
    return rows.map((row) => this.loaded(row.id, () => Plan.restore(row)));
  }
}

function memberCondition(search: string | undefined) {
  return search ? or(contains(members.code, search), contains(members.name, search), contains(members.email, search)) : undefined;
}

export class SqliteMemberRepository extends Repository<Member> implements MemberRepository {
  protected readonly mapping = memberMapping;

  get(id: number): Member | undefined {
    return this.#restore(this.db.select().from(members).where(eq(members.id, id)).all())[0];
  }

  withCode(code: string): Member | undefined {
    return this.#restore(this.db.select().from(members).where(eq(members.code, code)).all())[0];
  }

  emailTaken(email: string, exceptId: number): boolean {
    return countRows(this.db, members, and(eq(members.email, email), ne(members.id, exceptId))) > 0;
  }

  list(filter: MemberFilter): Paged<Member> {
    const condition = memberCondition(filter.search);
    const { page, size, offset } = pageWindow(filter);
    const rows = this.db.select().from(members).where(condition).orderBy(asc(members.code)).limit(size).offset(offset).all();
    return paged(this.#restore(rows), page, size, countRows(this.db, members, condition));
  }

  #restore(rows: readonly (typeof members.$inferSelect)[]): Member[] {
    return rows.map((row) => this.loaded(row.id, () => Member.restore(row)));
  }
}

const isRunning = inArray(memberships.status, ["Pending", "Active", "Frozen"] satisfies MembershipStatus[]);

export class SqliteMembershipRepository extends Repository<Membership> implements MembershipRepository {
  protected readonly mapping = membershipMapping;

  get(id: number): Membership | undefined {
    return this.#restore(this.db.select().from(memberships).where(eq(memberships.id, id)).all())[0];
  }

  running(): Membership[] {
    return this.#restore(this.db.select().from(memberships).where(isRunning).orderBy(asc(memberships.id)).all());
  }

  runningOf(memberId: number): Membership | undefined {
    const condition = and(isRunning, eq(memberships.memberId, memberId));
    return this.#restore(this.db.select().from(memberships).where(condition).all())[0];
  }

  list(filter: MembershipFilter): Paged<Membership> {
    const m = memberships;
    const { search, memberId, planId, status, isEnding, renewsBy } = filter;
    const condition = allOf([
      search ? inArray(m.memberId, this.db.select({ id: members.id }).from(members).where(memberCondition(search))) : undefined,
      memberId === undefined ? undefined : eq(m.memberId, memberId),
      planId === undefined ? undefined : eq(m.planId, planId),
      status === undefined ? undefined : eq(m.status, status),
      isEnding === undefined ? undefined : and(isRunning, isEnding ? isNotNull(m.noticeUntil) : isNull(m.noticeUntil)),
      renewsBy === undefined ? undefined : and(isRunning, lte(m.renewsOn, renewsBy)),
    ]);
    const { page, size, offset } = pageWindow(filter);
    const rows = this.db.select().from(m).where(condition).orderBy(desc(m.id)).limit(size).offset(offset).all();
    return paged(this.#restore(rows), page, size, countRows(this.db, m, condition));
  }

  countByStatus(): StatusCount[] {
    const { planId, status } = memberships;
    const rows = this.db.select({ planId, status, count: count() }).from(memberships).groupBy(planId, status).all();
    return rows.map((row) => ({ ...row, status: row.status as MembershipStatus }));
  }

  #restore(rows: readonly (typeof memberships.$inferSelect)[]): Membership[] {
    const ids = rows.map((row) => row.id);
    const found = this.db.select().from(freezes).where(inArray(freezes.membershipId, ids)).orderBy(asc(freezes.from)).all();
    const parts = groupBy(found, (row) => row.membershipId);
    return rows.map((row) => this.loaded(row.id, () => restoreMembership(row, parts.get(row.id) ?? [])));
  }
}
