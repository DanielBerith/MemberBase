import { SystemActor } from "../application/common/ports.js";
import type { MembershipCancelled, MembershipFrozen, MembershipLapsed, RenewalCharged } from "../domain/memberships/membership.js";
import { DailyJob } from "../infrastructure/jobs/daily-job.js";
import { applyMigrations, openDatabase } from "../infrastructure/persistence/database.js";
import { seedSampleData } from "../infrastructure/seeding/sample-data.js";
import { SystemClock } from "../infrastructure/time/clocks.js";
import { buildApp } from "./app.js";
import { readBoolean, readInteger, readText, readTimeOfDay } from "./settings.js";

const env = process.env;
const port = readInteger(env, "PORT", 5104, 1, 65535);
const host = readText(env, "HOST", "127.0.0.1");
const databasePath = readText(env, "DATABASE_PATH", "memberbase.db");
const seed = readBoolean(env, "SEED_SAMPLE_DATA", true);
const jobEnabled = readBoolean(env, "DAILY_JOB_ENABLED", true);
const minuteOfDay = readTimeOfDay(env, "DAILY_JOB_TIME", "00:05");
const level = readText(env, "LOG_LEVEL", "info");

const database = openDatabase(databasePath);
applyMigrations(database);
const clock = new SystemClock();
const { server, services, events, servicesAt } = buildApp({ database, clock, logger: { level } });

if (seed) {
  const seeded = await seedSampleData(servicesAt, clock);
  server.log.info(seeded ? "Sample data added." : "Sample data already present.");
}

events.register<RenewalCharged>("RenewalCharged", (e) =>
  server.log.info(`Membership ${e.membershipId} costs ${e.amount} from ${e.periodFrom}.`),
);
events.register<MembershipFrozen>("MembershipFrozen", (e) =>
  server.log.info(`Membership ${e.membershipId} is frozen until ${e.until} and renews on ${e.renewsOn}.`),
);
events.register<MembershipLapsed>("MembershipLapsed", (e) => server.log.info(`Membership ${e.membershipId} lapsed.`));
events.register<MembershipCancelled>("MembershipCancelled", (e) => server.log.info(`Membership ${e.membershipId} ended.`));

if (jobEnabled) {
  const job = new DailyJob({
    name: "Renewals",
    clock,
    minuteOfDay,
    work: async () => {
      const { charges, lapsed, cancelled } = await services.billing.dailyCheck(SystemActor);
      return `charges: ${charges}, lapsed: ${lapsed.length}, cancelled: ${cancelled.length}`;
    },
    logger: { info: (message) => server.log.info(message), error: (message, error) => server.log.error({ err: error }, message) },
  });
  job.start();
  server.addHook("onClose", async () => job.stop());
}

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    void server.close().then(() => process.exit(0));
  });
}

await server.listen({ port, host });
