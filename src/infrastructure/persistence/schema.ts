import { index, integer, real, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";

export const auditEntries = sqliteTable(
  "audit_entries",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    entityType: text("entity_type").notNull(),
    entityId: text("entity_id").notNull(),
    action: text("action").notNull(),
    summary: text("summary").notNull(),
    changes: text("changes").notNull(),
    actor: text("actor").notNull(),
    occurredAt: text("occurred_at").notNull(),
  },
  (t) => [index("ix_audit_entries_entity").on(t.entityType, t.entityId), index("ix_audit_entries_occurred_at").on(t.occurredAt)],
);

export const plans = sqliteTable(
  "plans",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    version: integer("version").notNull(),
    code: text("code").notNull(),
    name: text("name").notNull(),
    price: real("price").notNull(),
    billingMonths: integer("billing_months").notNull(),
    joiningFee: real("joining_fee").notNull(),
    graceDays: integer("grace_days").notNull(),
    noticeDays: integer("notice_days").notNull(),
    freezeDaysPerYear: integer("freeze_days_per_year").notNull(),
    isActive: integer("is_active", { mode: "boolean" }).notNull(),
  },
  (t) => [uniqueIndex("ux_plans_code").on(t.code)],
);

export const members = sqliteTable(
  "members",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    version: integer("version").notNull(),
    code: text("code").notNull(),
    name: text("name").notNull(),
    email: text("email").notNull(),
    addedOn: text("added_on").notNull(),
  },
  (t) => [uniqueIndex("ux_members_code").on(t.code), uniqueIndex("ux_members_email").on(t.email)],
);

export const memberships = sqliteTable(
  "memberships",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    version: integer("version").notNull(),
    memberId: integer("member_id")
      .notNull()
      .references(() => members.id),
    planId: integer("plan_id")
      .notNull()
      .references(() => plans.id),
    status: text("status").notNull(),
    startsOn: text("starts_on").notNull(),
    periodFrom: text("period_from"),
    renewsOn: text("renews_on").notNull(),
    periodDays: integer("period_days").notNull(),
    periodPrice: real("period_price").notNull(),
    billingDay: integer("billing_day").notNull(),
    noticeUntil: text("notice_until"),
    cancelReason: text("cancel_reason"),
    endedOn: text("ended_on"),
  },
  (t) => [index("ix_memberships_member").on(t.memberId), index("ix_memberships_status").on(t.status, t.renewsOn)],
);

export const freezes = sqliteTable(
  "freezes",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    membershipId: integer("membership_id")
      .notNull()
      .references(() => memberships.id),
    from: text("from_date").notNull(),
    until: text("until_date").notNull(),
    isOver: integer("is_over", { mode: "boolean" }).notNull(),
  },
  (t) => [index("ix_freezes_membership").on(t.membershipId)],
);

export const charges = sqliteTable(
  "charges",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    version: integer("version").notNull(),
    memberId: integer("member_id")
      .notNull()
      .references(() => members.id),
    membershipId: integer("membership_id").references(() => memberships.id),
    kind: text("kind").notNull(),
    description: text("description").notNull(),
    amount: real("amount").notNull(),
    paid: real("paid").notNull(),
    chargedOn: text("charged_on").notNull(),
    dueOn: text("due_on").notNull(),
    periodFrom: text("period_from"),
  },
  (t) => [uniqueIndex("ux_charges_period").on(t.membershipId, t.periodFrom), index("ix_charges_member").on(t.memberId)],
);

export const payments = sqliteTable(
  "payments",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    version: integer("version").notNull(),
    memberId: integer("member_id")
      .notNull()
      .references(() => members.id),
    kind: text("kind").notNull(),
    description: text("description").notNull(),
    amount: real("amount").notNull(),
    remaining: real("remaining").notNull(),
    receivedOn: text("received_on").notNull(),
    reversedOn: text("reversed_on"),
    reversalReason: text("reversal_reason"),
  },
  (t) => [index("ix_payments_member").on(t.memberId)],
);

export const allocations = sqliteTable(
  "allocations",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    paymentId: integer("payment_id")
      .notNull()
      .references(() => payments.id),
    chargeId: integer("charge_id")
      .notNull()
      .references(() => charges.id),
    amount: real("amount").notNull(),
  },
  (t) => [index("ix_allocations_payment").on(t.paymentId)],
);
