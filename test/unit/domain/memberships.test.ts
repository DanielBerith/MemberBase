import { describe, expect, it } from "vitest";
import { Membership } from "../../../src/domain/memberships/membership.js";
import { activeMembership, brokenRule, noon, plan, runUntil, Today } from "../support/test-data.js";

describe("a membership", () => {
  it("charges the joining fee and the first period when it starts", () => {
    const membership = Membership.start(5, plan(), "2026-03-20", Today);
    expect(runUntil(membership, plan(), "2026-03-19")).toEqual([]);
    expect(runUntil(membership, plan(), "2026-03-20")).toEqual([
      ["Start", "2026-03-20", 25],
      ["Renew", "2026-03-20", 31],
    ]);
    expect(membership.dequeueEvents()).toEqual([]);
  });

  it("charges every period once, and announces renewals", () => {
    const membership = activeMembership("2026-01-31", "2026-02-01");
    expect(runUntil(membership, plan(), "2026-04-29")).toEqual([
      ["Renew", "2026-02-28", 31],
      ["Renew", "2026-03-31", 31],
    ]);
    expect(runUntil(membership, plan(), "2026-04-29")).toEqual([]);
    expect(membership.state).toMatchObject({ periodFrom: "2026-03-31", renewsOn: "2026-04-30" });
    expect(membership.dequeueEvents()[0]).toEqual({
      type: "RenewalCharged",
      occurredAt: noon("2026-02-28"),
      membershipId: 7,
      amount: 31,
      periodFrom: "2026-02-28",
    });
  });

  it.each(["2026-03-15", "2027-03-17"])("can't start on %s", (startsOn) => {
    expect(brokenRule(() => Membership.start(5, plan(), startsOn, Today))).toBe("invalid_start");
  });

  it("lapses before it renews", () => {
    const membership = activeMembership();
    expect(runUntil(membership, plan(), "2026-05-01", "2026-04-01")).toEqual([["Lapse", "2026-04-01", 0]]);
    expect(membership.state.status).toBe("Lapsed");
    expect(membership.dequeueEvents()).toMatchObject([{ type: "MembershipLapsed", membershipId: 7 }]);
    expect(membership.quoteRenewal(plan())).toBeNull();
  });

  it.each([
    ["in the paid period", "2026-03-25", "2026-04-01"],
    ["after it", "2026-04-10", "2026-04-10"],
  ])("that is reinstated %s continues from there", (_name, today, renewsOn) => {
    const membership = activeMembership();
    expect(brokenRule(() => membership.reinstate(Today))).toBe("not_lapsed");
    runUntil(membership, plan(), Today, Today);
    membership.reinstate(today);
    expect(membership.state).toMatchObject({ status: "Active", renewsOn });
  });

  it.each([
    ["Pending", "Frozen"],
    ["Frozen", "Cancelled"],
    ["Lapsed", "Frozen"],
    ["Cancelled", "Active"],
  ] as const)("can't go from %s to %s", (from, to) => {
    expect(() => Membership.Transitions.ensureCanTransition(from, to)).toThrow(`Membership cannot move from ${from} to ${to}.`);
  });
});

describe("a notice", () => {
  it("lets the paid period finish when that takes longer", () => {
    const membership = activeMembership();
    membership.cancel("Moved", plan({ noticeDays: 7 }), noon(Today));
    expect([membership.state.noticeUntil, membership.endsOn, membership.state.status]).toEqual(["2026-03-23", "2026-04-01", "Active"]);
    expect(membership.quoteRenewal(plan())).toBeNull();
    expect(runUntil(membership, plan(), "2026-05-01")).toEqual([["End", "2026-04-01", 0]]);
    expect(membership.dequeueEvents()).toMatchObject([{ type: "MembershipCancelled", membershipId: 7, reason: "Moved" }]);
    expect([membership.state.status, membership.endsOn]).toEqual(["Cancelled", "2026-04-01"]);
  });

  it("charges only the days until it is over", () => {
    const membership = activeMembership("2026-03-01", "2026-03-01", plan({ price: 30 }));
    membership.cancel(null, plan(), noon("2026-03-12"));
    expect(membership.endsOn).toBe("2026-04-11");
    expect(membership.quoteRenewal(plan({ price: 30 }))).toBe(10);
    expect(runUntil(membership, plan({ price: 30 }), "2026-05-01")).toEqual([
      ["Renew", "2026-04-01", 10],
      ["End", "2026-04-11", 0],
    ]);
  });

  it("can be withdrawn", () => {
    const membership = activeMembership();
    expect(brokenRule(() => membership.withdrawNotice())).toBe("no_notice");
    membership.cancel("Moved", plan(), noon(Today));
    expect(brokenRule(() => membership.cancel(null, plan(), noon(Today)))).toBe("notice_given");
    membership.withdrawNotice();
    expect([membership.endsOn, membership.state.cancelReason]).toEqual([null, null]);
    expect(runUntil(membership, plan(), "2026-04-30")).toEqual([["Renew", "2026-04-01", 31]]);
  });

  it("isn't needed before the start, or after a lapse", () => {
    const pending = Membership.start(5, plan(), "2026-04-01", Today);
    const lapsed = activeMembership();
    runUntil(lapsed, plan(), Today, Today);
    for (const membership of [pending, lapsed]) {
      membership.cancel(null, plan(), noon(Today));
      expect(membership.state).toMatchObject({ status: "Cancelled", endedOn: Today });
      expect(() => membership.cancel(null, plan(), noon(Today))).toThrow("Membership cannot move from Cancelled to Cancelled.");
    }
  });
});

describe("a freeze", () => {
  const frozen = (from: string, until: string) => {
    const membership = activeMembership();
    membership.planFreeze(from, until, plan(), Today);
    return membership;
  };

  it("extends the period by its days", () => {
    const membership = frozen("2026-03-20", "2026-03-24");
    expect(membership.state).toMatchObject({ status: "Active", renewsOn: "2026-04-01" });
    expect(runUntil(membership, plan(), "2026-03-24")).toEqual([["Freeze", "2026-03-20", 0]]);
    expect(membership.state).toMatchObject({ status: "Frozen", renewsOn: "2026-04-06" });
    expect(membership.dequeueEvents()).toEqual([
      { type: "MembershipFrozen", occurredAt: noon("2026-03-20"), membershipId: 7, until: "2026-03-24", renewsOn: "2026-04-06" },
    ]);
    expect(runUntil(membership, plan(), "2026-05-05")).toEqual([
      ["Resume", "2026-03-25", 0],
      ["Renew", "2026-04-06", 31],
    ]);
    expect(membership.state.renewsOn).toBe("2026-05-06");
  });

  it("that covers the renewal moves it", () => {
    const membership = frozen("2026-03-30", "2026-04-05");
    expect(runUntil(membership, plan(), "2026-04-08")).toEqual([
      ["Freeze", "2026-03-30", 0],
      ["Resume", "2026-04-06", 0],
      ["Renew", "2026-04-08", 31],
    ]);
  });

  it("gives back the days that are left when it stops", () => {
    const membership = frozen(Today, "2026-03-25");
    runUntil(membership, plan(), Today);
    expect(membership.state.renewsOn).toBe("2026-04-11");
    membership.stopFreeze("2026-03-18");
    expect(membership.state).toMatchObject({ status: "Active", renewsOn: "2026-04-03", billingDay: 3 });
    expect(membership.freezes.map((freeze) => freeze.state)).toEqual([{ from: Today, until: "2026-03-17", isOver: true }]);
    expect(brokenRule(() => membership.stopFreeze("2026-03-18"))).toBe("no_freeze");
  });

  it("leaves no trace when it stops on its first day, or before it", () => {
    const [started, planned] = [frozen(Today, "2026-03-25"), frozen("2026-03-20", "2026-03-25")];
    runUntil(started, plan(), Today);
    for (const membership of [started, planned]) {
      membership.stopFreeze(Today);
      expect(membership.state).toMatchObject({ status: "Active", renewsOn: "2026-04-01", billingDay: 1 });
      expect(membership.freezes).toEqual([]);
    }
  });

  it("ends when the membership lapses", () => {
    const membership = frozen(Today, "2026-03-25");
    runUntil(membership, plan(), "2026-03-20", "2026-03-20");
    expect(membership.state).toMatchObject({ status: "Lapsed", renewsOn: "2026-04-05" });
    expect(membership.freezeDaysIn(2026)).toBe(4);
  });

  it("takes at most the days of the plan in each year", () => {
    const membership = frozen("2026-03-20", "2026-03-31");
    expect(brokenRule(() => membership.planFreeze("2026-04-02", "2026-04-03", plan(), Today))).toBe("freeze_planned");
    runUntil(membership, plan(), "2026-04-01");
    expect(() => membership.planFreeze("2026-12-01", "2026-12-09", plan(), "2026-04-01")).toThrow(
      "12 of the 20 freeze days of 2026 are used.",
    );
    membership.planFreeze("2026-12-24", "2027-01-20", plan(), "2026-04-01");
    expect([membership.freezeDaysIn(2026), membership.freezeDaysIn(2027)]).toEqual([20, 20]);
  });

  it.each([
    ["2026-03-15", "2026-03-20"],
    ["2026-03-20", "2026-03-19"],
    ["2026-03-20", "2027-03-21"],
  ])("can't last from %s until %s", (from, until) => {
    expect(brokenRule(() => frozen(from, until))).toBe("invalid_freeze");
  });

  it("needs an active membership without a notice", () => {
    const membership = activeMembership();
    membership.cancel(null, plan(), noon(Today));
    expect(brokenRule(() => membership.planFreeze(Today, Today, plan(), Today))).toBe("notice_given");
    const pending = Membership.start(5, plan(), "2026-04-01", Today);
    expect(brokenRule(() => pending.planFreeze(Today, Today, plan(), Today))).toBe("not_active");
  });
});

describe("another plan", () => {
  const plus = plan({ id: 2, code: "PLUS", price: 62 });

  it("counts from the day it is chosen", () => {
    const membership = activeMembership();
    expect(membership.changePlan(plan(), plus, "2026-03-12")).toMatchObject({ credit: 20, charge: 40 });
    expect(membership.state).toMatchObject({ planId: 2, periodPrice: 62, renewsOn: "2026-04-01" });
    expect(brokenRule(() => membership.changePlan(plus, plus, "2026-03-12"))).toBe("same_plan");
  });

  it("uses only the days that weren't frozen", () => {
    const membership = activeMembership();
    membership.planFreeze(Today, "2026-03-25", plan(), Today);
    runUntil(membership, plan(), "2026-03-26");
    expect(membership.quotePlanChange(plan(), plus, "2026-03-26")).toMatchObject({ credit: 16, charge: 32 });
  });

  it("costs nothing before the start", () => {
    const pending = Membership.start(5, plan(), "2026-04-01", Today);
    expect(pending.changePlan(plan(), plus, Today)).toBeNull();
    expect(pending.state.planId).toBe(2);
    expect(runUntil(pending, plus, "2026-04-01")[1]).toEqual(["Renew", "2026-04-01", 62]);
  });

  it("can't be chosen after a notice", () => {
    const membership = activeMembership();
    membership.cancel(null, plan(), noon(Today));
    expect(brokenRule(() => membership.changePlan(plan(), plus, Today))).toBe("notice_given");
  });
});
