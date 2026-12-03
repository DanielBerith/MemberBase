import { z } from "zod";
import { dateOf } from "../../domain/common/dates.js";
import { Member, type MemberState } from "../../domain/members/member.js";
import { balanceOf } from "../billing/ledger.js";
import { ConflictError } from "../common/errors.js";
import { mapPage, type Paged } from "../common/paging.js";
import { code, email, object, pagingShape, parse, query, text } from "../common/validation.js";
import { found, type AppUnitOfWork, type Tx } from "../repositories.js";

const details = { name: text(Member.TextMaxLength), email: email(Member.TextMaxLength) };

const createRequest = object({ code: code(Member.CodeMaxLength), ...details });

const changeRequest = object(details);

const memberQuery = z.object({ search: query.text(), ...pagingShape });

export interface MemberDto extends Omit<MemberState, "version"> {
  /** What the member owes, or below zero what is left of their payments. */
  balance: number;
}

export class MemberService {
  readonly #uow: AppUnitOfWork;

  constructor(uow: AppUnitOfWork) {
    this.#uow = uow;
  }

  list(input: unknown): Paged<MemberDto> {
    const filter = parse(memberQuery, input);
    return this.#uow.read((tx) => mapPage(tx.members.list(filter), (member) => memberDto(tx, member)));
  }

  get(id: number): MemberDto {
    return this.#uow.read((tx) => memberDto(tx, memberWith(tx, id)));
  }

  create(actor: string, input: unknown): Promise<MemberDto> {
    const request = parse(createRequest, input);
    return this.#uow.write(actor, (tx) => {
      const member = Member.create(request.code, request.name, request.email, dateOf(tx.now));
      if (tx.members.withCode(member.code)) {
        throw new ConflictError(`Member code ${member.code} is already in use.`);
      }
      ensureFreeEmail(tx, member);
      tx.members.add(member);
      tx.save();
      return memberDto(tx, member);
    });
  }

  change(actor: string, id: number, input: unknown): Promise<MemberDto> {
    const request = parse(changeRequest, input);
    return this.#uow.write(actor, (tx) => {
      const member = memberWith(tx, id);
      member.change(request.name, request.email);
      ensureFreeEmail(tx, member);
      return memberDto(tx, member);
    });
  }
}

export function memberWith(tx: Tx, id: number): Member {
  return found(tx.members.get(id), "Member", id);
}

function ensureFreeEmail(tx: Tx, member: Member): void {
  const { email: address } = member.state;
  if (tx.members.emailTaken(address, member.id)) {
    throw new ConflictError(`There already is a member with the email ${address}.`);
  }
}

function memberDto(tx: Tx, member: Member): MemberDto {
  const { version: _version, ...state } = member.state;
  return { ...state, id: member.id, balance: balanceOf(tx, member.id) };
}
