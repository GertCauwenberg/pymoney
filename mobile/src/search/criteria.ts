/**
 * The transaction search criteria (E2.3): the form state, its validation, the
 * wire query, and the URL encoding that makes a search shareable. Every rule
 * is web `SearchPage`'s rule (`frontend/apps/web/src/ledger/SearchPage.tsx`) —
 * same cleaning, same problem checks, same "only what the user changed"
 * parameter semantics — so identical criteria produce identical searches on
 * both clients. Pure: no React, no React Native.
 */
import { isIsoDate, parseDecimal } from "@pymoney/core";
import type { TransactionSearchQuery } from "@pymoney/core";

/** The form state: raw strings as typed, entity ids for the pickers. */
export interface SearchCriteria {
  /** A word from the memo, or a cheque number. Never payee/account names. */
  q: string;
  /** Exactly this amount, as typed. */
  amount: string;
  /** Smallest / largest absolute amount, as typed. */
  min: string;
  max: string;
  /** Inclusive post dates, ISO or blank. */
  start: string;
  end: string;
  /** Entity ids, or "" for "any". */
  account: string;
  /** The account's whole subtree; rides `account_id`. */
  children: boolean;
  payee: string;
  tag: string;
}

export const SEARCH_DEFAULTS: SearchCriteria = {
  q: "",
  amount: "",
  min: "",
  max: "",
  start: "",
  end: "",
  account: "",
  children: false,
  payee: "",
  tag: "",
};

/** What `useLocalSearchParams` hands over. */
export type RawParams = Record<string, string | string[] | undefined | null>;

/**
 * A typed decimal comma is a decimal point; everything else is sent exactly
 * as typed — the server does the comparing in exact arithmetic.
 */
function clean(text: string): string {
  return text.trim().replace(",", ".");
}

export function searchIsEmpty(c: SearchCriteria): boolean {
  return (
    c.q.trim() === "" &&
    c.amount.trim() === "" &&
    c.min.trim() === "" &&
    c.max.trim() === "" &&
    c.start === "" &&
    c.end === "" &&
    c.account === "" &&
    c.payee === "" &&
    c.tag === ""
  );
}

export interface SearchProblems {
  /** An amount field is not a plain decimal. */
  amount: boolean;
  /** The smallest amount is larger than the largest. */
  range: boolean;
  /** A date is present but not ISO. */
  date: boolean;
  /** The period ends before it starts. */
  period: boolean;
}

const AMOUNT_SCALE = 1_000_000;

export function searchProblems(c: SearchCriteria): SearchProblems {
  const texts = [c.amount, c.min, c.max];
  const amount = texts.some(
    (text) => text.trim() !== "" && parseDecimal(clean(text), AMOUNT_SCALE) === null,
  );
  const bound = (text: string) =>
    text.trim() === "" ? null : parseDecimal(clean(text), AMOUNT_SCALE);
  const [min, max] = [bound(c.min), bound(c.max)];
  return {
    amount,
    range: !amount && min !== null && max !== null && min > max,
    date: (c.start !== "" && !isIsoDate(c.start)) || (c.end !== "" && !isIsoDate(c.end)),
    period: isIsoDate(c.start) && isIsoDate(c.end) && c.start > c.end,
  };
}

function hasProblems(p: SearchProblems): boolean {
  return p.amount || p.range || p.date || p.period;
}

/** The wire query — `null` when nothing is set or something is wrong. */
export function toSearchQuery(c: SearchCriteria): TransactionSearchQuery | null {
  if (searchIsEmpty(c) || hasProblems(searchProblems(c))) return null;
  return {
    ...(c.q.trim() !== "" ? { q: c.q.trim() } : {}),
    ...(c.amount.trim() !== "" ? { amount: clean(c.amount) } : {}),
    ...(c.min.trim() !== "" ? { amount_min: clean(c.min) } : {}),
    ...(c.max.trim() !== "" ? { amount_max: clean(c.max) } : {}),
    ...(c.start !== "" ? { start: c.start } : {}),
    ...(c.end !== "" ? { end: c.end } : {}),
    ...(c.account !== "" ? { account_id: c.account, include_children: c.children } : {}),
    ...(c.payee !== "" ? { payee_id: c.payee } : {}),
    ...(c.tag !== "" ? { tag_id: c.tag } : {}),
    limit: 200,
  };
}

/**
 * A `router.setParams` patch: every key is present, `undefined` where the
 * value is the default — merge semantics would otherwise keep the old query
 * parameter, and undefined drops it from the URL. The URL then only carries
 * what the user changed (web writes and deletes the same way); `children` is
 * web's "1".
 */
export function toUrlParams(c: SearchCriteria): Record<string, string | undefined> {
  const out: Record<string, string | undefined> = {};
  for (const key of Object.keys(SEARCH_DEFAULTS) as (keyof SearchCriteria)[]) {
    const value = c[key];
    if (value === SEARCH_DEFAULTS[key]) {
      out[key] = undefined;
      continue;
    }
    out[key] = typeof value === "boolean" ? (value ? "1" : "0") : String(value);
  }
  return out;
}

export function fromUrlParams(params: RawParams): SearchCriteria {
  const text = (key: keyof SearchCriteria): string => {
    const raw = params[key];
    const value = Array.isArray(raw) ? raw[0] : raw;
    return value === undefined || value === null ? "" : value;
  };
  const flag = (key: keyof SearchCriteria): boolean => {
    const value = text(key);
    return value === "1" || value === "true";
  };
  return {
    q: text("q"),
    amount: text("amount"),
    min: text("min"),
    max: text("max"),
    start: text("start"),
    end: text("end"),
    account: text("account"),
    children: flag("children"),
    payee: text("payee"),
    tag: text("tag"),
  };
}
