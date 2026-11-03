/**
 * The E2.3 search criteria model: the form state, its validation, the wire
 * query, and the URL encoding that makes a search shareable. Every rule is
 * web `SearchPage`'s rule (`frontend/apps/web/src/ledger/SearchPage.tsx`) —
 * same cleaning, same problem checks, same "defaults are not written" URL
 * semantics — so identical criteria give identical server searches.
 */
import { describe, expect, it } from "vitest";

import {
  SEARCH_DEFAULTS,
  fromUrlParams,
  searchIsEmpty,
  searchProblems,
  toSearchQuery,
  toUrlParams,
  type SearchCriteria,
} from "../../src/search/criteria";

function criteria(patch: Partial<SearchCriteria> = {}): SearchCriteria {
  return { ...SEARCH_DEFAULTS, ...patch };
}

describe("searchIsEmpty", () => {
  it("is empty until one criterion is set", () => {
    expect(searchIsEmpty(criteria())).toBe(true);
    expect(searchIsEmpty(criteria({ q: "gas" }))).toBe(false);
    expect(searchIsEmpty(criteria({ amount: "84.20" }))).toBe(false);
    expect(searchIsEmpty(criteria({ min: "1" }))).toBe(false);
    expect(searchIsEmpty(criteria({ max: "1" }))).toBe(false);
    expect(searchIsEmpty(criteria({ start: "2026-01-01" }))).toBe(false);
    expect(searchIsEmpty(criteria({ end: "2026-01-31" }))).toBe(false);
    expect(searchIsEmpty(criteria({ account: "acc-1" }))).toBe(false);
    expect(searchIsEmpty(criteria({ payee: "pay-1" }))).toBe(false);
    expect(searchIsEmpty(criteria({ tag: "tag-1" }))).toBe(false);
  });

  it("the include-children toggle alone is no criterion (web: it rides account_id)", () => {
    expect(searchIsEmpty(criteria({ children: true }))).toBe(true);
  });

  it("whitespace alone is still empty", () => {
    expect(searchIsEmpty(criteria({ q: "  " }))).toBe(true);
  });
});

describe("searchProblems", () => {
  it("clean inputs have no problems", () => {
    expect(searchProblems(criteria({ amount: "84.20", min: "1.00", max: "9", start: "2026-01-01", end: "2026-01-31" }))).toEqual({
      amount: false,
      range: false,
      date: false,
      period: false,
    });
  });

  it("an amount that is not a plain decimal is an amount problem", () => {
    expect(searchProblems(criteria({ amount: "84.20.1" })).amount).toBe(true);
    expect(searchProblems(criteria({ min: "abc" })).amount).toBe(true);
    expect(searchProblems(criteria({ max: "" })).amount).toBe(false);
  });

  it("a decimal comma is a decimal point, as typed on a Dutch keyboard", () => {
    expect(searchProblems(criteria({ amount: "84,20" })).amount).toBe(false);
  });

  it("a smallest amount above the largest is a range problem", () => {
    expect(searchProblems(criteria({ min: "5", max: "4.5" }))).toEqual({
      amount: false,
      range: true,
      date: false,
      period: false,
    });
  });

  it("equal bounds are fine; one bound alone is fine", () => {
    expect(searchProblems(criteria({ min: "5", max: "5" })).range).toBe(false);
    expect(searchProblems(criteria({ min: "5" })).range).toBe(false);
    expect(searchProblems(criteria({ max: "5" })).range).toBe(false);
  });

  it("an unparseable bound is an amount problem, not a range guess", () => {
    const problems = searchProblems(criteria({ min: "abc", max: "4" }));
    expect(problems.amount).toBe(true);
    expect(problems.range).toBe(false);
  });

  it("a date that is not ISO is a date problem", () => {
    expect(searchProblems(criteria({ start: "yesterday" })).date).toBe(true);
    expect(searchProblems(criteria({ end: "31-01-2026" })).date).toBe(true);
    expect(searchProblems(criteria({ start: "2026-01-01" })).date).toBe(false);
  });

  it("a period that ends before it starts is a period problem", () => {
    expect(searchProblems(criteria({ start: "2026-03-31", end: "2026-03-01" }))).toEqual({
      amount: false,
      range: false,
      date: false,
      period: true,
    });
    expect(searchProblems(criteria({ start: "2026-03-01", end: "2026-03-01" })).period).toBe(false);
  });
});

describe("toSearchQuery", () => {
  it("no criteria, no request — the server would refuse an empty search", () => {
    expect(toSearchQuery(criteria())).toBeNull();
  });

  it("problems mean no request either", () => {
    expect(toSearchQuery(criteria({ min: "9", max: "1" }))).toBeNull();
    expect(toSearchQuery(criteria({ amount: "x" }))).toBeNull();
    expect(toSearchQuery(criteria({ start: "2026-02-01", end: "2026-01-01" }))).toBeNull();
    expect(toSearchQuery(criteria({ end: "tomorrow" }))).toBeNull();
  });

  it("sends every criterion exactly as web sends it", () => {
    expect(
      toSearchQuery(
        criteria({
          q: "  full tank ",
          amount: "84,20",
          min: "1,00",
          max: "100",
          start: "2026-01-01",
          end: "2026-01-31",
          account: "acc-gas",
          children: true,
          payee: "pay-station",
          tag: "tag-car",
        }),
      ),
    ).toEqual({
      q: "full tank",
      amount: "84.20",
      amount_min: "1.00",
      amount_max: "100",
      start: "2026-01-01",
      end: "2026-01-31",
      account_id: "acc-gas",
      include_children: true,
      payee_id: "pay-station",
      tag_id: "tag-car",
      limit: 200,
    });
  });

  it("omits criteria that were left blank", () => {
    expect(toSearchQuery(criteria({ q: "rent" }))).toEqual({ q: "rent", limit: 200 });
  });

  it("include_children rides account_id — without an account it is not sent", () => {
    expect(toSearchQuery(criteria({ payee: "pay-1", children: true }))).toEqual({
      payee_id: "pay-1",
      limit: 200,
    });
    expect(toSearchQuery(criteria({ account: "acc-1", children: false }))).toEqual({
      account_id: "acc-1",
      include_children: false,
      limit: 200,
    });
  });
});

describe("URL params — filter state shareable", () => {
  it("round-trips every criterion", () => {
    const c = criteria({
      q: "tank",
      amount: "84.20",
      min: "1",
      max: "9",
      start: "2026-01-01",
      end: "2026-01-31",
      account: "acc-1",
      children: true,
      payee: "pay-1",
      tag: "tag-1",
    });
    expect(fromUrlParams(toUrlParams(c))).toEqual(c);
  });

  it("writes only what the user changed — a default is written as undefined so the router drops it", () => {
    expect(toUrlParams(criteria({ q: "gas" }))).toEqual({ q: "gas" });
    expect(toUrlParams(criteria({ children: true })).children).toBe("1");
    // `toEqual` ignores undefined-valued keys: every other key is present but
    // undefined — a `setParams` patch that deletes it from the URL.
    expect(toUrlParams(criteria({ children: false })).children).toBeUndefined();
    expect(toUrlParams(criteria()).q).toBeUndefined();
  });

  it("reads a shared link back, defaults for what it does not carry", () => {
    expect(fromUrlParams({ q: "gas", children: "1", start: "2026-01-01" })).toEqual(
      criteria({ q: "gas", children: true, start: "2026-01-01" }),
    );
    expect(fromUrlParams({})).toEqual(SEARCH_DEFAULTS);
    expect(fromUrlParams({ q: undefined })).toEqual(SEARCH_DEFAULTS);
  });

  it("accepts web's boolean spellings and repeated params", () => {
    expect(fromUrlParams({ children: "true" }).children).toBe(true);
    expect(fromUrlParams({ children: "0" }).children).toBe(false);
    expect(fromUrlParams({ q: ["first", "second"] }).q).toBe("first");
  });
});
