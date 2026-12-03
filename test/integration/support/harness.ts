import { buildApp, type App } from "../../../src/api/app.js";
import { applyMigrations, openDatabase } from "../../../src/infrastructure/persistence/database.js";
import { seedSampleData } from "../../../src/infrastructure/seeding/sample-data.js";
import { ManualClock } from "../../../src/infrastructure/time/clocks.js";
import { created, EventRecorder, ok, TestClient, type ApiResponse } from "./client.js";

export const StartTime = new Date("2026-03-01T09:00:00Z");
export const EventTypes = ["RenewalCharged", "MembershipLapsed", "MembershipFrozen", "MembershipCancelled"] as const;

/** Ids of the test data: two monthly plans of 31 and 62 with a joining fee of 10, a plan of 310 per year, and two members. */
export const [Basic, Plus, Year, Member1, Member2] = [1, 2, 3, 1, 2];

export interface TestApp {
  app: App;
  clock: ManualClock;
  client: TestClient;
  api: MemberApi;
  events: EventRecorder;
  /** Moves the clock to a date and runs the daily check. */
  goTo(date: string): Promise<any>;
  close(): Promise<void>;
}

/** The API on an in-memory database of its own, with a clock that moves only when told to. */
export async function startApp(options: { seed?: boolean; now?: string } = {}): Promise<TestApp> {
  const database = openDatabase(":memory:");
  applyMigrations(database);
  const clock = new ManualClock(options.now ? new Date(options.now) : StartTime);
  const app = buildApp({ database, clock });
  if (options.seed) {
    await seedSampleData(app.servicesAt, clock);
  } else {
    const { plans, members } = app.services;
    await plans.create("setup", { code: "BASIC", name: "Basic", billingMonths: 1, price: 31, joiningFee: 10 });
    await plans.create("setup", { code: "PLUS", name: "Plus", billingMonths: 1, price: 62, joiningFee: 10 });
    await plans.create("setup", { code: "YEAR", name: "Year", billingMonths: 12, price: 310 });
    for (const number of [1, 2]) {
      await members.create("setup", { code: `M-00${number}`, name: `Member 00${number}`, email: `member${number}@example.com` });
    }
  }
  const events = new EventRecorder();
  for (const type of EventTypes) {
    app.events.register(type, events.handle);
  }
  await app.server.ready();
  const client = new TestClient(app.server);
  const goTo = async (date: string) => {
    clock.set(new Date(`${date}T09:00:00Z`));
    return ok(await client.as("system").post("/api/daily-checks"));
  };
  return { app, clock, client, api: new MemberApi(client), events, goTo, close: () => app.server.close() };
}

/** Shortcuts for memberships over HTTP. */
export class MemberApi {
  readonly client: TestClient;

  constructor(client: TestClient) {
    this.client = client;
  }

  async start(memberId: number, planId: number = Basic, startsOn?: string): Promise<any> {
    return created(await this.client.post("/api/memberships", { memberId, planId, startsOn }));
  }

  step(membershipId: number, step: string, body?: object): Promise<ApiResponse> {
    return this.client.post(`/api/memberships/${membershipId}/${step}`, body);
  }

  async pay(memberId: number, amount: number, details: object = {}): Promise<any> {
    return created(await this.client.post(`/api/members/${memberId}/payments`, { amount, ...details }));
  }

  async membership(id: number): Promise<any> {
    return this.client.getOk(`/api/memberships/${id}`);
  }

  async balance(memberId: number): Promise<number> {
    return (await this.client.getOk(`/api/members/${memberId}`)).balance;
  }

  /** The open and paid part of each charge of a member, the oldest first. */
  async charges(memberId: number): Promise<[string, number, number][]> {
    const { items } = await this.client.getOk(`/api/charges?memberId=${memberId}`);
    return items.map((charge: any) => [charge.kind, charge.paid, charge.open]).reverse();
  }
}
