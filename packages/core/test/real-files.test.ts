/**
 * Kör mot riktiga SIE-filer om SIE_DIR pekar på en mapp med .se-filer.
 * Filerna ligger utanför repot eftersom de innehåller riktig bokföring.
 *   SIE_DIR=/sökväg/till/SE-filer npm test
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { activeVouchers, closingBalances, closingSteps, isEquityReset, openingCheck, openingSteps, diffBalances, isVatSettlement, neReport, parseSie, sumByAccount, validateSie, vatReport, vatSettlementRows, writeSie } from "../src";

const dir = process.env.SIE_DIR;
const files = dir ? readdirSync(dir).filter((f) => f.toLowerCase().endsWith(".se")).sort() : [];

describe.skipIf(!dir)("riktiga SIE-filer", () => {
  for (const name of files) {
    it(`${name}: validerar och klarar export + import`, () => {
      const file = parseSie(readFileSync(join(dir!, name)));
      const v = validateSie(file);
      expect(v.issues.filter((i) => i.level === "error")).toEqual([]);
      const again = parseSie(writeSie(file));
      expect(again.vouchers.map(({ line, ...x }) => x)).toEqual(file.vouchers.map(({ line, ...x }) => x));
      expect(again.closingBalances).toEqual(file.closingBalances);
    });
  }

  it("IB stämmer med föregående års beräknade UB", () => {
    const parsed = files.map((f) => parseSie(readFileSync(join(dir!, f))));
    parsed.sort((a, b) => a.years.find((y) => y.index === 0)!.start.localeCompare(b.years.find((y) => y.index === 0)!.start));
    for (let i = 1; i < parsed.length; i++) {
      const prev = parsed[i - 1]!;
      const cur = parsed[i]!;
      const prevIb = new Map(prev.openingBalances.filter((b) => b.yearIndex === 0).map((b) => [b.account, b.amount]));
      const prevUb = closingBalances(prevIb, sumByAccount(prev.vouchers.flatMap((v) => v.rows)));
      const curIb = new Map(cur.openingBalances.filter((b) => b.yearIndex === 0).map((b) => [b.account, b.amount]));
      // Eget kapital (20xx) flyttas om vid årsskiftet, så det jämförs som summa.
      const sum20 = (m: Map<string, number>) => [...m].filter(([a]) => a.startsWith("20")).reduce((s, [, v]) => s + v, 0);
      const strip = (m: Map<string, number>) => new Map([...m].filter(([a]) => !a.startsWith("20")));
      expect(diffBalances(strip(prevUb), strip(curIb))).toEqual([]);
      expect(sum20(curIb)).toBe(sum20(prevUb));
    }
  });
});

describe.skipIf(!dir)("momsredovisning mot riktiga filer", () => {
  for (const name of files) {
    it(`${name}: beräknad momsredovisning = bokförd`, () => {
      const file = parseSie(readFileSync(join(dir!, name)));
      const settlements = file.vouchers.filter((v) => isVatSettlement(v.rows) && !v.text.startsWith("Annullering"));
      if (settlements.length === 0) return;
      const booked = settlements.at(-1)!;
      const rows = file.vouchers.filter((v) => !isVatSettlement(v.rows)).flatMap((v) => v.rows);
      const report = vatReport(rows);
      const refund = booked.rows.some((r) => r.account === "1650") ? "1650" : "2650";
      const sort = (r: { account: string; amount: number }[]) => [...r].map(({ account, amount }) => ({ account, amount })).sort((a, b) => a.account.localeCompare(b.account));
      expect(sort(vatSettlementRows(report, refund))).toEqual(sort(booked.rows));
    });
  }
});

describe.skipIf(!dir)("bokslut och NE mot riktiga filer", () => {
  it("alla bokslutssteg känns igen som gjorda och NE-bilagan balanserar", () => {
    const parsed = files.map((f) => parseSie(readFileSync(join(dir!, f))));
    let previous: Parameters<typeof closingSteps>[0]["vouchers"] = [];
    for (const file of parsed) {
      const y = file.years.find((x) => x.index === 0)!;
      const vouchers = file.vouchers.map((v, i) => ({ id: String(i), ref: v.series + v.number, date: v.date, text: v.text, rows: v.rows.map(({ account, amount }) => ({ account, amount })) }));
      const opening = new Map(file.openingBalances.filter((b) => b.yearIndex === 0).map((b) => [b.account, b.amount]));
      const steps = closingSteps({ start: y.start, end: y.end, opening, vouchers, previous });
      const open = steps.filter((s) => !s.done);
      // Det enda som saknas är 0,44 kr i årets resultat 2016 (felet finns i originalbokföringen).
      if (open.length) expect(open.map((s) => [y.start, s.key, s.rows.map((r) => r.amount)])).toEqual([["2016-01-01", "result", [-44, 44]]]);
      const movements = sumByAccount(vouchers.flatMap((v) => v.rows));
      const ne = neReport(closingBalances(opening, movements), movements, new Map());
      expect(ne.warnings).toEqual([]);
      const f = ne.fields;
      expect(f.B1 + f.B2 + f.B3 + f.B4 + f.B5 + f.B6 + f.B7 + f.B8 + f.B9).toBe(f.B10 + f.B11 + f.B12 + f.B13 + f.B14 + f.B15 + f.B16);
      // R11 avviker högst några kronor från bokfört resultat (avrundning per ruta).
      const booked = -[...movements].filter(([a]) => a >= "3" && a !== "8999").reduce((s, [, v]) => s + v, 0) / 100;
      expect(Math.abs(f.R11 - booked)).toBeLessThan(3);
      previous = vouchers;
    }
  });
});

describe.skipIf(!dir)("årsöppning mot riktiga filer", () => {
  const years = files
    .map((f) => parseSie(readFileSync(join(dir!, f))))
    .map((file) => {
      const y = file.years.find((x) => x.index === 0)!;
      return {
        start: y.start,
        end: y.end,
        opening: new Map(file.openingBalances.filter((b) => b.yearIndex === 0).map((b) => [b.account, b.amount])),
        vouchers: file.vouchers.map((v) => ({ id: `${v.series}${v.number}`, ref: `${v.series}${v.number}`, date: v.date, text: v.text, rows: v.rows.map((r) => ({ account: r.account, amount: r.amount })) })),
      };
    })
    .sort((a, b) => a.start.localeCompare(b.start));
  const key = (rows: { account: string; amount: number }[]) => {
    const m = new Map<string, number>();
    for (const r of rows) m.set(r.account, (m.get(r.account) ?? 0) + r.amount);
    return [...m].filter(([, v]) => v !== 0).sort(([a], [b]) => a.localeCompare(b));
  };

  for (let i = 1; i < years.length; i++) {
    const y = years[i]!;
    it(`${y.start.slice(0, 4)}: förslagen för ett tomt år motsvarar det som bokfördes vid årets början`, () => {
      const steps = openingSteps({ start: y.start, end: y.end, opening: y.opening, vouchers: [], history: years.slice(0, i) });
      const active = activeVouchers(y.vouchers);
      const bookedReset = active.filter((v) => isEquityReset(v, y.start));
      const bookedAccrual = active.filter((v) => v.date === y.start && !isEquityReset(v, y.start) && v.rows.some((r) => /^(17|29)/.test(r.account)));
      const reset = steps.find((s) => s.key === "equity_reset")!;
      const accrual = steps.filter((s) => s.key === "accrual_reversal");
      // Eget kapital: samma konton som Bokio, och beloppen avviker högst på öret (Bokio avrundade).
      const want = key(bookedReset.flatMap((v) => v.rows));
      const got = key(reset.rows);
      expect(got.map(([a]) => a)).toEqual(want.map(([a]) => a));
      for (const [a, v] of got) expect(Math.abs(v - want.find(([b]) => b === a)![1])).toBeLessThan(100);
      // Periodiseringar: exakt samma rader.
      expect(key(accrual.flatMap((s) => s.rows))).toEqual(key(bookedAccrual.flatMap((v) => v.rows)));
      // Med årets verifikationer är allt gjort (möjligen med öresavvikelse på eget kapital).
      const after = openingSteps({ start: y.start, end: y.end, opening: y.opening, vouchers: y.vouchers, history: years.slice(0, i) });
      expect(after.filter((s) => s.status === "todo")).toEqual([]);
      for (const s of after.filter((s) => s.status === "partial")) for (const r of s.rows) expect(Math.abs(r.amount)).toBeLessThan(100);
      // IB = föregående års UB, utom omfördelningen inom eget kapital.
      const prev = years[i - 1]!;
      const check = openingCheck(y.opening, closingBalances(prev.opening, key(prev.vouchers.flatMap((v) => v.rows)).reduce((m, [a, v]) => m.set(a, v), new Map<string, number>())));
      expect(check.diffs.filter((d) => !d.account.startsWith("20"))).toEqual([]);
    });
  }
});
