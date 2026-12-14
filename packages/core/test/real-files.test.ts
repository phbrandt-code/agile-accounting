/**
 * Kör mot riktiga SIE-filer om SIE_DIR pekar på en mapp med .se-filer.
 * Filerna ligger utanför repot eftersom de innehåller riktig bokföring.
 *   SIE_DIR=/sökväg/till/SE-filer npm test
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { closingBalances, diffBalances, parseSie, sumByAccount, validateSie, writeSie } from "../src";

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
