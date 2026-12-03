import { z } from "zod";
import { round } from "../../domain/common/numbers.js";
import { MembershipStatuses, type MembershipStatus } from "../../domain/memberships/membership.js";
import { Plan, type PlanState } from "../../domain/plans/plan.js";
import { ConflictError } from "../common/errors.js";
import { mapPage, type Paged } from "../common/paging.js";
import { code, integer, number, object, pagingShape, parse, query, text } from "../common/validation.js";
import { found, type AppUnitOfWork, type Tx } from "../repositories.js";

const amount = () => number({ between: [0, Plan.MaxAmount], decimals: 2 });
const days = () => integer(0, Plan.MaxDays);

const terms = {
  name: text(Plan.NameMaxLength),
  price: amount(),
  joiningFee: amount().default(0),
  graceDays: days().default(14),
  noticeDays: days().default(30),
  freezeDaysPerYear: days().default(30),
};

const createRequest = object({ code: code(Plan.CodeMaxLength), billingMonths: integer(1, Plan.MaxBillingMonths), ...terms });

const changeRequest = object(terms);

const planQuery = z.object({ search: query.text(), isActive: query.boolean(), ...pagingShape });

export type PlanDto = Omit<PlanState, "version">;

export interface PlanTotalsDto {
  planId: number;
  planCode: string;
  memberships: Record<MembershipStatus, number>;
  /** What the active memberships bring in per month, at the current price. */
  monthlyIncome: number;
}

export class PlanService {
  readonly #uow: AppUnitOfWork;

  constructor(uow: AppUnitOfWork) {
    this.#uow = uow;
  }

  list(input: unknown): Paged<PlanDto> {
    const filter = parse(planQuery, input);
    return this.#uow.read((tx) => mapPage(tx.plans.list(filter), planDto));
  }

  get(id: number): PlanDto {
    return this.#uow.read((tx) => planDto(planWith(tx, id)));
  }

  create(actor: string, input: unknown): Promise<PlanDto> {
    const request = parse(createRequest, input);
    return this.#uow.write(actor, (tx) => {
      const plan = Plan.create(request.code, request.billingMonths, request);
      if (tx.plans.codeTaken(plan.code)) {
        throw new ConflictError(`Plan code ${plan.code} is already in use.`);
      }
      tx.plans.add(plan);
      tx.save();
      return planDto(plan);
    });
  }

  change(actor: string, id: number, input: unknown): Promise<PlanDto> {
    const request = parse(changeRequest, input);
    return this.#change(actor, id, (plan) => plan.change(request));
  }

  setActive(actor: string, id: number, isActive: boolean): Promise<PlanDto> {
    return this.#change(actor, id, (plan) => plan.setActive(isActive));
  }

  totals(input: unknown): Paged<PlanTotalsDto> {
    const filter = parse(planQuery, input);
    return this.#uow.read((tx) => {
      const counts = tx.memberships.countByStatus();
      return mapPage(tx.plans.list(filter), (plan): PlanTotalsDto => {
        const countOf = (status: MembershipStatus) => counts.find((one) => one.planId === plan.id && one.status === status)?.count ?? 0;
        const memberships = Object.fromEntries(MembershipStatuses.map((status) => [status, countOf(status)]));
        const { price, billingMonths } = plan.state;
        return {
          planId: plan.id,
          planCode: plan.code,
          memberships: memberships as Record<MembershipStatus, number>,
          monthlyIncome: round((countOf("Active") * price) / billingMonths),
        };
      });
    });
  }

  #change(actor: string, id: number, change: (plan: Plan) => void): Promise<PlanDto> {
    return this.#uow.write(actor, (tx) => {
      const plan = planWith(tx, id);
      change(plan);
      return planDto(plan);
    });
  }
}

export function planWith(tx: Tx, id: number): Plan {
  return found(tx.plans.get(id), "Plan", id);
}

function planDto(plan: Plan): PlanDto {
  const { version: _version, ...state } = plan.state;
  return { ...state, id: plan.id };
}
