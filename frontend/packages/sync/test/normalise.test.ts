import { normaliseEntity } from "../src";
import { account, amount, book, budget, payee, price, rate, schedule, split, transaction } from "./entities";

describe("normaliseEntity", () => {
  it("keeps exact minor units and drops the display strings", () => {
    const n = normaliseEntity("TRANSACTION", transaction());
    expect(n.splits[0]?.value).toEqual({ commodity_id: "c-eur", minor: 1200, scale: 100 });
    expect(n.splits[0]?.price).toBeNull();
    expect(n.splits[0]?.implied_price).toBeNull();
    expect(n.splits[0]?.tag_ids).toEqual(["t1"]);
  });

  it("drops the code strings that merely repeat an id", () => {
    expect("commodity" in normaliseEntity("ACCOUNT", account())).toBe(false);
    expect("currency" in normaliseEntity("TRANSACTION", transaction())).toBe(false);
    expect("currency" in normaliseEntity("BUDGET", budget())).toBe(false);
    const p = normaliseEntity("PRICE", price());
    expect("base" in p).toBe(false);
    expect("quote" in p).toBe(false);
    expect(p.rate).toEqual({ num: 11, den: 10 });
  });

  it("drops schedule fields the mirror recomputes or renders itself", () => {
    const s = normaliseEntity("SCHEDULE", schedule());
    expect("recurrence_text" in s).toBe(false);
    expect("upcoming" in s).toBe(false);
    expect(s.name).toBe("Rent");
    expect(s.last_occurrence).toBeNull();
    expect(s.next_due).toBeNull();
    expect(s.total_occurrences).toBeNull();
  });

  it("canonicalises optionals to be always present", () => {
    const t = normaliseEntity("TRANSACTION", transaction("tx1", { splits: [split("s1", { price: rate(2), tag_ids: undefined as never })] }));
    expect(t.splits[0]?.price).toEqual({ num: 2, den: 1 });
    expect(t.splits[0]?.tag_ids).toEqual([]);
    expect(normaliseEntity("BOOK", book("b1", { role: undefined as never })).role).toBeNull();
    expect(normaliseEntity("BUDGET", budget("bud1", { months: undefined as never })).months).toEqual({});
  });

  it("normalises every amount of a budget month map", () => {
    const b = normaliseEntity("BUDGET", budget("bud1", { months: { "2026-01": amount(1), "2026-02": amount(2) } }));
    expect(b.months).toEqual({
      "2026-01": { commodity_id: "c-eur", minor: 1, scale: 100 },
      "2026-02": { commodity_id: "c-eur", minor: 2, scale: 100 },
    });
  });

  it("is idempotent on its own output", () => {
    const once = normaliseEntity("TRANSACTION", transaction());
    const twice = normaliseEntity("TRANSACTION", once as never);
    expect(twice).toEqual(once);
    const payee1 = normaliseEntity("PAYEE", payee());
    expect(normaliseEntity("PAYEE", payee1 as never)).toEqual(payee1);
  });

  it("keeps a price's rate exact and never its approximation", () => {
    const p = normaliseEntity("PRICE", price("pr1", { rate: rate(10, 3) }));
    expect(p.rate).toEqual({ num: 10, den: 3 });
  });
});
