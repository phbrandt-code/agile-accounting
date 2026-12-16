import { describe, expect, it } from "vitest";
import { checkBasedOn, historyDigest, scaleRows, suggestionRows } from "../src";

const it_ = [{ account: "2018", amount: -93375 }, { account: "2640", amount: 18675 }, { account: "6540", amount: 74700 }];
const eu = [{ account: "2018", amount: -42319 }, { account: "2614", amount: -10580 }, { account: "2645", amount: 10580 }, { account: "4535", amount: 42319 }];
const sum = (rows: { amount: number }[]) => rows.reduce((s, r) => s + r.amount, 0);

describe("scaleRows", () => {
  it("räknar om ett svenskt köp med 25 % moms", () => {
    expect(scaleRows(it_, 125000, 25000).map((r) => r.amount)).toEqual([-125000, 25000, 100000]);
  });
  it("använder momsen från underlaget och lägger skillnaden på kostnaden", () => {
    const r = scaleRows(it_, 100000, 10714); // 12 % moms
    expect(r.map((x) => x.amount)).toEqual([-100000, 10714, 89286]);
  });
  it("räknar om omvänd moms (EU-tjänst) så att 2614 och 2645 tar ut varandra", () => {
    const r = scaleRows(eu, 50000, 0);
    expect(r.map((x) => x.amount)).toEqual([-50000, -12500, 12500, 50000]);
    expect(sum(r)).toBe(0);
  });
  it("balanserar alltid efter avrundning", () => {
    for (const t of [1, 99, 33333, 123457, 9999999]) expect(sum(scaleRows(it_, t))).toBe(0);
  });
});

describe("suggestionRows", () => {
  it("gör om kronor till öre och rättar ett öre", () => {
    const r = suggestionRows([{ account: "6540", debit: 747.0, credit: 0 }, { account: "2640", debit: 186.76, credit: 0 }, { account: "2018", debit: 0, credit: 933.75 }]);
    expect(sum(r)).toBe(0);
    expect(r[0]!.amount).toBe(74699);
  });
  it("rättar inte stora fel", () => {
    expect(sum(suggestionRows([{ account: "6540", debit: 10, credit: 0 }, { account: "2018", debit: 0, credit: 9 }]))).toBe(100);
  });
});

it("historyDigest", () => {
  const d = historyDigest([
    { ref: "2024 V7", date: "2024-02-20", text: "IT-tjänster", supplier: "Loopia", rows: it_ },
    { ref: "2024 V8", date: "2024-02-29", text: "Inköp tjänster inom EU 25%", rows: eu },
  ]);
  expect(d.split("\n")[0]).toBe('2024 V8 2024-02-29 "Inköp tjänster inom EU 25%": 2018 K 423,19; 2614 K 105,80; 2645 D 105,80; 4535 D 423,19');
  expect(d).toContain("[Loopia]");
});

describe("checkBasedOn", () => {
  const history = [{ ref: "2024 V22", date: "2024-03-01", text: "Loopia", rows: [{ account: "6540", amount: 74700 }, { account: "2640", amount: 18675 }, { account: "1930", amount: -93375 }] }];
  it("godtar en hänvisning som finns och har samma konton", () => {
    expect(checkBasedOn("2024 V22", [{ account: "6540", amount: 100 }, { account: "1930", amount: -100 }], history)).toEqual({ valid: true, warnings: [] });
  });
  it("varnar för en hänvisning som inte finns", () => {
    const r = checkBasedOn("2023 V1", [], history);
    expect(r.valid).toBe(false);
    expect(r.warnings[0]).toContain("finns inte");
  });
  it("varnar för konton som inte finns på verifikationen", () => {
    const r = checkBasedOn("2024 V22", [{ account: "2013", amount: 100 }, { account: "1930", amount: -100 }], history);
    expect(r.valid).toBe(true);
    expect(r.warnings[0]).toContain("2013");
  });
});
