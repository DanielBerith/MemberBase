import { SystemActor, type Clock } from "../../application/common/ports.js";
import type { Services } from "../../application/services.js";
import { addDays, atTime, dateOf } from "../../domain/common/dates.js";
import { ManualClock } from "../time/clocks.js";

const office = "user1";
const desk = "user2";
const historyDays = 120;

/** Members who stop paying, with the first day that they don't, counted back from today. */
const stopsPaying = new Map([[6, 40]]);

/** Replays 120 days of memberships up to today, so the sample records pass the same rules as real ones. */
export async function seedSampleData(servicesAt: (clock: Clock) => Services, clock: Clock): Promise<boolean> {
  if (servicesAt(clock).plans.list({}).totalCount > 0) {
    return false;
  }
  const today = dateOf(clock.now());
  const day = (daysAgo: number) => addDays(today, -daysAgo);
  const past = new ManualClock(atTime(day(historyDays), 8));
  const { plans, members, memberships, billing, reports } = servicesAt(past);

  const planId = async (code: string, name: string, price: number, billingMonths: number, joiningFee: number) =>
    (await plans.create(office, { code, name, price, billingMonths, joiningFee })).id;
  const basic = await planId("BASIC", "Basic", 30, 1, 25);
  const plus = await planId("PLUS", "Plus", 50, 1, 25);
  const year = await planId("YEAR", "A year of Plus", 540, 12, 0);
  const trial = await planId("TRIAL", "Trial", 10, 1, 0);
  await plans.setActive(office, trial, false);

  const memberIds: number[] = [];
  for (let number = 1; number <= 10; number++) {
    const code = `M-${String(number).padStart(3, "0")}`;
    memberIds.push((await members.create(desk, { code, name: `Member ${code.slice(2)}`, email: `member${number}@example.com` })).id);
  }
  const chosen = [basic, basic, plus, year, basic, basic, plus, basic, plus, basic];
  const start = async (number: number, startsOn = dateOf(past.now())) =>
    memberships.start(desk, { memberId: memberIds[number - 1], planId: chosen[number - 1], startsOn });
  for (const number of [1, 2, 3, 4, 5, 6, 7, 8]) {
    await start(number);
  }

  /** What members did, and how many days ago. The membership of member n has id n. */
  const actions = new Map<number, () => Promise<unknown>>([
    [80, () => memberships.cancel(desk, 7, { reason: "Moved away" })],
    [50, () => memberships.changePlan(desk, 2, { planId: plus })],
    [45, () => memberships.changePlan(desk, 3, { planId: basic })],
    [30, () => memberships.freeze(desk, 4, { until: day(21) })],
    [20, () => start(10)],
    [10, () => billing.receive(desk, memberIds[0] ?? 0, { amount: 30, description: "Paid twice" })],
    [9, () => billing.refund(office, memberIds[0] ?? 0, { amount: 30 })],
    [5, () => memberships.freeze(desk, 5, { until: day(-9) })],
    [4, () => memberships.cancel(desk, 8, {})],
    [3, async () => billing.reverse(office, await lastPaymentOf(10), { reason: "Direct debit failed" })],
    [2, () => start(9, day(-10))],
  ]);
  const lastPaymentOf = async (number: number) => billing.payments({ memberId: String(memberIds[number - 1]) }).items[0]?.id ?? 0;

  for (let daysAgo = historyDays; daysAgo >= 0; daysAgo--) {
    past.set(daysAgo === 0 ? clock.now() : atTime(day(daysAgo), 9));
    await billing.dailyCheck(SystemActor);
    await actions.get(daysAgo)?.();
    for (const { memberId, owed } of reports.arrears({ pageSize: "100" }).items) {
      const number = memberIds.indexOf(memberId) + 1;
      const failed = number === 10 && daysAgo <= 3;
      if (!failed && daysAgo > (stopsPaying.get(number) ?? -1)) {
        await billing.receive(desk, memberId, { amount: owed, description: "Direct debit" });
      }
    }
  }
  return true;
}
