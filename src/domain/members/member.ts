import type { DateOnly } from "../common/dates.js";
import { AggregateRoot } from "../common/entity.js";
import { Guard } from "../common/guard.js";

export interface MemberState {
  id: number;
  version: number;
  code: string;
  name: string;
  email: string;
  addedOn: DateOnly;
}

export class Member extends AggregateRoot {
  static readonly CodeMaxLength = 20;
  static readonly TextMaxLength = 100;

  readonly state: Readonly<MemberState>;
  readonly #state: MemberState;

  private constructor(state: MemberState) {
    super(state.id, state.version);
    this.#state = { ...state };
    this.state = this.#state;
  }

  static create(code: string, name: string, email: string, today: DateOnly): Member {
    const checkedCode = Guard.code(code, "Code", Member.CodeMaxLength);
    return new Member({ id: 0, version: 0, code: checkedCode, ...checkedDetails(name, email), addedOn: today });
  }

  static restore(state: MemberState): Member {
    return new Member(state);
  }

  get code(): string {
    return this.#state.code;
  }

  change(name: string, email: string): void {
    Object.assign(this.#state, checkedDetails(name, email));
  }
}

function checkedDetails(name: string, email: string): Pick<MemberState, "name" | "email"> {
  return {
    name: Guard.text(name, "Name", Member.TextMaxLength),
    email: Guard.text(email, "Email", Member.TextMaxLength).toLowerCase(),
  };
}
