import { AuditService } from "./audit/audit-service.js";
import { BillingService } from "./billing/billing-service.js";
import { BillingReportService } from "./billing/billing-report-service.js";
import { MemberService } from "./members/member-service.js";
import { MembershipService } from "./memberships/membership-service.js";
import { PlanService } from "./plans/plan-service.js";
import type { AppUnitOfWork, Repositories } from "./repositories.js";

export interface Services {
  plans: PlanService;
  members: MemberService;
  memberships: MembershipService;
  billing: BillingService;
  reports: BillingReportService;
  audit: AuditService<Repositories>;
}

export function createServices(uow: AppUnitOfWork): Services {
  return {
    plans: new PlanService(uow),
    members: new MemberService(uow),
    memberships: new MembershipService(uow),
    billing: new BillingService(uow),
    reports: new BillingReportService(uow),
    audit: new AuditService(uow),
  };
}
