import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { MembershipStatuses } from "../../../src/domain/memberships/membership.js";
import { ChargeKinds } from "../../../src/domain/billing/charge.js";
import { seedSampleData } from "../../../src/infrastructure/seeding/sample-data.js";
import { startApp, type TestApp } from "../support/harness.js";

describe("the sample data", () => {
  let t: TestApp;

  beforeAll(async () => {
    t = await startApp({ seed: true });
  });

  afterAll(async () => {
    await t.close();
  });

  const items = async (url: string): Promise<any[]> => (await t.client.getOk(url)).items;
  const distinct = (values: string[]) => [...new Set(values)].sort();

  it("has memberships in every status, one that is ending and one that was frozen", async () => {
    const memberships = await items("/api/memberships?pageSize=100");
    expect(distinct(memberships.map((one) => one.status))).toEqual([...MembershipStatuses].sort());
    expect(await items("/api/memberships?isEnding=true")).toHaveLength(1);
    expect(memberships.some((one) => one.freezes.some((freeze: any) => freeze.isOver))).toBe(true);
  });

  it("has every kind of charge, a credit and a payment that failed", async () => {
    expect(distinct((await items("/api/charges?pageSize=100")).map((charge) => charge.kind))).toEqual([...ChargeKinds].sort());
    expect(await items("/api/payments?kind=Credit")).toHaveLength(1);
    expect(await items("/api/payments?isReversed=true")).toHaveLength(1);
    expect((await items("/api/arrears")).map((arrears) => arrears.memberCode)).toEqual(["M-006", "M-010"]);
  });

  it("is added only once", async () => {
    expect(await seedSampleData(t.app.servicesAt, t.clock)).toBe(false);
  });

  it.each(["2026-01-01T00:00:00Z", "2028-02-29T23:59:00Z", "2027-12-31T06:00:00Z"])("loads on %s", async (now) => {
    const other = await startApp({ seed: true, now });
    const { items: totals } = await other.client.getOk("/api/memberships?pageSize=100");
    expect(distinct(totals.map((one: any) => one.status))).toEqual([...MembershipStatuses].sort());
    await other.close();
  });
});
