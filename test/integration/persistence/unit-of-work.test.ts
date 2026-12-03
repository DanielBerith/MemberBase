import { sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ConflictError } from "../../../src/application/common/errors.js";
import { found, type Repositories } from "../../../src/application/repositories.js";
import { Charge } from "../../../src/domain/billing/charge.js";
import { Member } from "../../../src/domain/members/member.js";
import { Membership } from "../../../src/domain/memberships/membership.js";
import { Plan } from "../../../src/domain/plans/plan.js";
import { EventDispatcher } from "../../../src/infrastructure/events/event-dispatcher.js";
import { applyMigrations, openDatabase, type AppDatabase } from "../../../src/infrastructure/persistence/database.js";
import { createRepositories } from "../../../src/infrastructure/persistence/repositories.js";
import { SqliteUnitOfWork } from "../../../src/infrastructure/persistence/unit-of-work.js";
import { ManualClock } from "../../../src/infrastructure/time/clocks.js";
import { noon, plan } from "../../unit/support/test-data.js";
import { EventRecorder } from "../support/client.js";
import { StartTime } from "../support/harness.js";

const member = (number: number) => Member.create(`M-00${number}`, `Member 00${number}`, `member${number}@example.com`, "2026-03-01");
const period = { kind: "Period", description: "March", amount: 31, periodFrom: "2026-03-01" } as const;

describe("the unit of work", () => {
  let database: AppDatabase;
  let uow: SqliteUnitOfWork<Repositories>;
  let recorder: EventRecorder;

  beforeEach(async () => {
    database = openDatabase(":memory:");
    applyMigrations(database);
    const events = new EventDispatcher();
    recorder = new EventRecorder();
    events.register("MembershipCancelled", recorder.handle);
    uow = new SqliteUnitOfWork<Repositories>(database, new ManualClock(StartTime), events, createRepositories);
    await uow.write("user1", (tx) => void tx.members.add(member(1)));
  });

  afterEach(() => {
    database.close();
  });

  const audits = () => uow.read((tx) => tx.audit.list({}).totalCount);

  it("undoes everything when the work fails", async () => {
    const work = uow.write("user1", (tx) => {
      tx.charges.add(Charge.raise(1, null, period, "2026-03-01"));
      tx.save();
      throw new Error("Stopped halfway.");
    });
    await expect(work).rejects.toThrow("Stopped halfway.");
    expect([uow.read((tx) => tx.charges.list({}).totalCount), audits()]).toEqual([0, 1]);
  });

  it("refuses a record that points nowhere, and doesn't announce it", async () => {
    const work = uow.write("user1", (tx) => {
      const membership = tx.memberships.add(Membership.start(1, plan({ id: 99 }), "2026-03-10", "2026-03-01"));
      membership.cancel(null, plan(), noon("2026-03-01"));
    });
    await expect(work).rejects.toThrow();
    expect([uow.read((tx) => tx.memberships.list({}).totalCount), recorder.events]).toEqual([0, []]);
  });

  it("refuses a second charge for the same period", async () => {
    const id = await uow.write("user1", (tx) => {
      const basic = tx.plans.add(Plan.create("BASIC", 1, plan().state));
      tx.save();
      const membership = tx.memberships.add(Membership.start(1, basic, "2026-03-01", "2026-03-01"));
      tx.save();
      return membership.id;
    });
    const charge = () => uow.write("user1", (tx) => void tx.charges.add(Charge.raise(1, id, period, "2026-03-01")));
    await charge();
    await expect(charge()).rejects.toThrow("A record with the same key already exists.");
  });

  it("refuses to save over a newer version", async () => {
    const work = uow.write("user1", (tx) => {
      const loaded = found(tx.members.get(1), "Member", 1);
      database.db.run(sql`update members set version = version + 1 where id = 1`);
      loaded.change("Member 01", "member1@example.com");
    });
    await expect(work).rejects.toThrow(ConflictError);
    expect(uow.read((tx) => tx.members.get(1)?.state.name)).toBe("Member 001");
  });

  it("writes nothing for a record that did not change", async () => {
    await uow.write("user1", (tx) => found(tx.members.get(1), "Member", 1).change("Member 001", "member1@example.com"));
    expect([audits(), uow.read((tx) => tx.members.get(1)?.version)]).toEqual([1, 1]);
  });

  it("gives one instance per record in a transaction", () => {
    uow.read((tx) => expect(tx.members.get(1)).toBe(tx.members.list({}).items[0]));
  });
});
