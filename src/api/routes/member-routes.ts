import type { FastifyInstance } from "fastify";
import type { Services } from "../../application/services.js";
import { actorOf, created, idParam } from "../http.js";

export function planRoutes(app: FastifyInstance, { plans }: Services): void {
  const base = "/api/plans";
  const one = `${base}/:id`;
  app.get(base, async (request) => plans.list(request.query));
  app.get(one, async (request) => plans.get(idParam(request)));
  app.get("/api/plan-totals", async (request) => plans.totals(request.query));
  app.post(base, async (request, reply) => created(reply, base, await plans.create(actorOf(request), request.body)));
  app.put(one, async (request) => plans.change(actorOf(request), idParam(request), request.body));
  app.post(`${one}/activate`, async (request) => plans.setActive(actorOf(request), idParam(request), true));
  app.post(`${one}/deactivate`, async (request) => plans.setActive(actorOf(request), idParam(request), false));
}

export function memberRoutes(app: FastifyInstance, { members, reports, billing }: Services): void {
  const base = "/api/members";
  const one = `${base}/:id`;
  app.get(base, async (request) => members.list(request.query));
  app.get(one, async (request) => members.get(idParam(request)));
  app.get(`${one}/statement`, async (request) => reports.statement(idParam(request), request.query));
  app.get(`${one}/statement/export`, async (request, reply) =>
    reply
      .type("text/csv")
      .header("content-disposition", 'attachment; filename="statement.csv"')
      .send(reports.exportStatement(idParam(request), request.query)),
  );
  app.post(base, async (request, reply) => created(reply, base, await members.create(actorOf(request), request.body)));
  app.put(one, async (request) => members.change(actorOf(request), idParam(request), request.body));
  app.post(`${one}/payments`, async (request, reply) =>
    created(reply, "/api/payments", await billing.receive(actorOf(request), idParam(request), request.body)),
  );
  app.post(`${one}/refunds`, async (request, reply) =>
    reply.code(201).send(await billing.refund(actorOf(request), idParam(request), request.body)),
  );
}

export function membershipRoutes(app: FastifyInstance, { memberships }: Services): void {
  const base = "/api/memberships";
  const one = `${base}/:id`;
  app.get(base, async (request) => memberships.list(request.query));
  app.get(one, async (request) => memberships.get(idParam(request)));
  app.get(`${one}/plan-change`, async (request) => memberships.quotePlanChange(idParam(request), request.query));
  app.post(base, async (request, reply) => created(reply, base, await memberships.start(actorOf(request), request.body)));
  app.post(`${one}/plan-change`, async (request) => memberships.changePlan(actorOf(request), idParam(request), request.body));
  app.post(`${one}/freeze`, async (request) => memberships.freeze(actorOf(request), idParam(request), request.body));
  app.post(`${one}/stop-freeze`, async (request) => memberships.stopFreeze(actorOf(request), idParam(request)));
  app.post(`${one}/cancel`, async (request) => memberships.cancel(actorOf(request), idParam(request), request.body));
  app.post(`${one}/withdraw-notice`, async (request) => memberships.withdrawNotice(actorOf(request), idParam(request)));
  app.post(`${one}/reinstate`, async (request) => memberships.reinstate(actorOf(request), idParam(request)));
}

export function billingRoutes(app: FastifyInstance, { billing, reports }: Services): void {
  const payments = "/api/payments";
  app.get("/api/charges", async (request) => billing.charges(request.query));
  app.post("/api/charges/:id/waive", async (request) => billing.waive(actorOf(request), idParam(request), request.body));
  app.get("/api/arrears", async (request) => reports.arrears(request.query));
  app.get("/api/renewals", async (request) => reports.renewals(request.query));
  app.get("/api/income", async (request) => reports.income(request.query));
  app.post("/api/payment-batches", async (request, reply) =>
    reply.code(201).send(await billing.receiveBatch(actorOf(request), request.body)),
  );
  app.get(payments, async (request) => billing.payments(request.query));
  app.get(`${payments}/:id`, async (request) => billing.payment(idParam(request)));
  app.post(`${payments}/:id/reverse`, async (request) => billing.reverse(actorOf(request), idParam(request), request.body));
  app.post("/api/daily-checks", async (request) => billing.dailyCheck(actorOf(request)));
}
