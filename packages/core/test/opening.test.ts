import { describe, expect, it } from "vitest";
import { openingCheck, openingSteps } from "../src";

const v = (ref: string, date: string, text: string, rows: [string, number][], corrects: string | null = null) => ({
  id: ref, ref, date, text, corrects, rows: rows.map(([account, amount]) => ({ account, amount })),
});

const y2023 = {
  start: "2023-01-01",
  end: "2023-12-31",
  vouchers: [
    v("V1", "2023-01-01", "Periodisering", [["1790", -100000], ["4000", 100000]]),
    v("V2", "2023-01-01", "Nollställning eget kapital", [["2018", 50000], ["2099", -60000], ["2010", 10000]]),
    v("V3", "2023-12-31", "Upplupen hyra", [["1790", 200000], ["5010", -200000]]),
  ],
};
const y2024 = {
  start: "2024-01-01",
  end: "2024-12-31",
  vouchers: [
    v("V1", "2024-01-01", "Periodisering", [["1790", -200000], ["5010", 200000]]),
    v("V20", "2024-12-31", "Periodisering", [["1790", 300000], ["4000", -300000]]),
    v("V21", "2024-12-31", "Förutbetald försäkring", [["1790", 50000], ["6310", -50000]]),
    v("V22", "2024-12-31", "Upplupen el", [["5020", 40000], ["2990", -40000]]),
  ],
};
const opening = new Map([["1790", 350000], ["1930", 100000], ["2010", -300000], ["2013", 20000], ["2018", -80000], ["2099", -50000], ["2990", -40000]]);

describe("årsöppning", () => {
  it("föreslår nollställning och återföring av varje periodisering mot samma konton som förra året", () => {
    const steps = openingSteps({ start: "2025-01-01", end: "2025-12-31", opening, vouchers: [], history: [y2023, y2024] });
    expect(steps.map((s) => [s.key, s.status])).toEqual([["equity_reset", "todo"], ["accrual_reversal", "todo"], ["accrual_reversal", "todo"]]);
    expect(steps[0]!.rows).toEqual([{ account: "2013", amount: -20000 }, { account: "2018", amount: 80000 }, { account: "2099", amount: 50000 }, { account: "2010", amount: -110000 }]);
    expect(steps[0]!.sources.map((s) => `${s.year} ${s.ref}`)).toEqual(["2023 V2"]);
    expect(steps[0]!.text).toBe("Nollställning eget kapital");
    // 1790 kom från två periodiseringar: vänds rad för rad.
    expect(steps[1]!.rows).toEqual([{ account: "1790", amount: -350000 }, { account: "4000", amount: 300000 }, { account: "6310", amount: 50000 }]);
    expect(steps[1]!.sources.map((s) => s.ref)).toEqual(["V20", "V21"]);
    expect(steps[2]!.rows).toEqual([{ account: "5020", amount: -40000 }, { account: "2990", amount: 40000 }]);
    expect(steps[2]!.text).toBe("Periodisering");
  });

  it("använder motkontot från ett tidigare år när förra årets periodisering inte stämmer med IB", () => {
    const steps = openingSteps({ start: "2025-01-01", end: "2025-12-31", opening: new Map([["1790", 123400]]), vouchers: [], history: [y2023, y2024] });
    // Senaste tvåradsverifikationen med 1790 är V21 (6310).
    expect(steps[0]!.rows).toEqual([{ account: "1790", amount: -123400 }, { account: "6310", amount: 123400 }]);
  });

  it("lämnar motkontot tomt när det inte finns något mönster", () => {
    const steps = openingSteps({ start: "2025-01-01", end: "2025-12-31", opening: new Map([["1710", 5000]]), vouchers: [], history: [] });
    expect(steps[0]!.rows).toEqual([{ account: "1710", amount: -5000 }, { account: "", amount: 5000 }]);
    expect(steps[0]!.explanation).toMatch(/Ange kontot/);
  });

  it("föreslår bara skillnaden när ingående balanser har ändrats efter nollställningen", () => {
    const vouchers = [
      v("V1", "2025-01-01", "Nollställning eget kapital", [["2013", -20000], ["2018", 80000], ["2099", 40000], ["2010", -100000]]),
      v("V2", "2025-01-01", "Periodisering", [["1790", -300000], ["4000", 300000]]),
    ];
    const steps = openingSteps({ start: "2025-01-01", end: "2025-12-31", opening, vouchers, history: [y2023, y2024] });
    expect(steps[0]!.status).toBe("partial");
    expect(steps[0]!.title).toBe("Nollställ eget kapital, tillägg");
    expect(steps[0]!.rows).toEqual([{ account: "2099", amount: 10000 }, { account: "2010", amount: -10000 }]);
    expect(steps[0]!.done).toEqual([{ ref: "V1", text: "Nollställning eget kapital" }]);
    expect(steps[1]!.status).toBe("partial");
    expect(steps[1]!.rows).toEqual([{ account: "1790", amount: -50000 }, { account: "6310", amount: 50000 }]);
    expect(steps[2]!.status).toBe("todo");
  });

  it("räknar bort annullerade verifikationer", () => {
    const vouchers = [
      v("V1", "2025-01-01", "Nollställning eget kapital", [["2013", -20000], ["2018", 80000], ["2099", 50000], ["2010", -110000]]),
      v("V2", "2025-01-01", "Annullering av V1: Nollställning eget kapital", [["2013", 20000], ["2018", -80000], ["2099", -50000], ["2010", 110000]]),
    ];
    const steps = openingSteps({ start: "2025-01-01", end: "2025-12-31", opening, vouchers, history: [y2023, y2024] });
    expect(steps[0]!.status).toBe("todo");
    expect(steps[0]!.rows).toHaveLength(4);
  });

  it("jämför IB med föregående års UB och märker ett ej bokfört resultat", () => {
    const prevUb = new Map([["1930", 100000], ["2010", -60000], ["2018", -20000], ["2099", 0]]);
    const check = openingCheck(new Map([["1930", 100000], ["2010", -60000], ["2018", -40000]]), prevUb);
    expect(check.diffs).toEqual([{ account: "2018", expected: -20000, actual: -40000 }]);
    // Tillgångar 1 000 kr, eget kapital −800 kr: 200 kr i vinst är inte förd till 2099.
    expect(check.previousImbalance).toBe(20000);
  });
});
