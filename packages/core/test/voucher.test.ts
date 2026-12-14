import { describe, expect, it } from "vitest";
import { checkVoucher, parseUserAmount, reversalRows } from "../src";

const ctx = { year: { start: "2025-01-01", end: "2025-12-31", locked: false }, accounts: new Set(["1930", "2640", "6540", "2018"]) };
const ok = { date: "2025-03-01", text: "IT-tjänster", rows: [{ account: "6540", amount: 74700 }, { account: "2640", amount: 18675 }, { account: "2018", amount: -93375 }] };

describe("checkVoucher", () => {
  it("godkänner en balanserad verifikation", () => expect(checkVoucher(ok, ctx)).toEqual([]));
  it("nekar obalans, okänt konto, nollrad, fel datum och låst år", () => {
    const e = checkVoucher(
      { date: "2024-12-31", text: " ", rows: [{ account: "6541", amount: 100 }, { account: "1930", amount: 0 }] },
      { ...ctx, year: { ...ctx.year, locked: true } },
    );
    expect(e.join("\n")).toMatch(/låst/);
    expect(e.join("\n")).toMatch(/utanför räkenskapsåret/);
    expect(e.join("\n")).toMatch(/text/);
    expect(e.join("\n")).toMatch(/6541 finns inte/);
    expect(e.join("\n")).toMatch(/får inte vara 0/);
    expect(e.join("\n")).toMatch(/skiljer sig med 1,00/);
  });
  it("kräver minst två rader", () => expect(checkVoucher({ ...ok, rows: [ok.rows[0]!] }, ctx).join()).toMatch(/minst två/));
});

describe("hjälpfunktioner", () => {
  it("annullering vänder tecken", () => expect(reversalRows(ok.rows).map((r) => r.amount)).toEqual([-74700, -18675, 93375]));
  it("tolkar belopp som användare skriver", () => {
    expect(parseUserAmount("1 234,50")).toBe(123450);
    expect(parseUserAmount("933.75 kr")).toBe(93375);
    expect(parseUserAmount("-12")).toBe(-1200);
    expect(parseUserAmount("1,234")).toBeNull();
    expect(parseUserAmount("abc")).toBeNull();
  });
});
