import { switchActive } from "../common/active.js";
import { AggregateRoot } from "../common/entity.js";
import { BusinessRuleError } from "../common/errors.js";
import { Guard } from "../common/guard.js";

/** The terms of a plan. A price counts from the next renewal, and the rest counts for every membership at once. */
export interface PlanTerms {
  name: string;
  price: number;
  joiningFee: number;
  /** How long a charge can stay unpaid before a membership lapses. */
  graceDays: number;
  noticeDays: number;
  freezeDaysPerYear: number;
}

export interface PlanState extends PlanTerms {
  id: number;
  version: number;
  code: string;
  billingMonths: number;
  isActive: boolean;
}

export class Plan extends AggregateRoot {
  static readonly CodeMaxLength = 20;
  static readonly NameMaxLength = 100;
  static readonly MaxAmount = 100_000;
  static readonly MaxBillingMonths = 24;
  static readonly MaxDays = 365;

  readonly state: Readonly<PlanState>;
  readonly #state: PlanState;

  private constructor(state: PlanState) {
    super(state.id, state.version);
    this.#state = { ...state };
    this.state = this.#state;
  }

  static create(code: string, billingMonths: number, terms: PlanTerms): Plan {
    return new Plan({
      id: 0,
      version: 0,
      code: Guard.code(code, "Code", Plan.CodeMaxLength),
      billingMonths: Guard.range(billingMonths, "Billing months", 1, Plan.MaxBillingMonths),
      ...checked(terms),
      isActive: true,
    });
  }

  static restore(state: PlanState): Plan {
    return new Plan(state);
  }

  get code(): string {
    return this.#state.code;
  }

  change(terms: PlanTerms): void {
    Object.assign(this.#state, checked(terms));
  }

  /** Nobody can choose an inactive plan, but who has it keeps it. */
  setActive(isActive: boolean): void {
    this.#state.isActive = switchActive(this.#state.isActive, isActive, "Plan", this.code);
  }

  ensureActive(): void {
    if (!this.#state.isActive) {
      throw new BusinessRuleError("plan_inactive", `Plan ${this.code} is inactive.`);
    }
  }
}

function checked({ name, price, joiningFee, graceDays, noticeDays, freezeDaysPerYear }: PlanTerms): PlanTerms {
  return {
    name: Guard.text(name, "Name", Plan.NameMaxLength),
    price: Guard.range(price, "Price", 0, Plan.MaxAmount),
    joiningFee: Guard.range(joiningFee, "Joining fee", 0, Plan.MaxAmount),
    graceDays: Guard.range(graceDays, "Grace period", 0, Plan.MaxDays),
    noticeDays: Guard.range(noticeDays, "Notice period", 0, Plan.MaxDays),
    freezeDaysPerYear: Guard.range(freezeDaysPerYear, "Freeze days", 0, Plan.MaxDays),
  };
}
