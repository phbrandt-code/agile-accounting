import { describe, expect, it } from "vitest";
import { activeVouchers, closingSteps, neCarryForward, nePrevTaxYear, neTaxYear, encodeLatin1, neFieldFor, neFormCode, neReport, neSchablon, neSruFields, sruBlanketter, sruId, sruInfo } from "../src";

const v = (ref: string, date: string, text: string, rows: [string, number][], corrects: string | null = null) => ({
  id: ref, ref, date, text, corrects, rows: rows.map(([account, amount]) => ({ account, amount })),
});

describe("bokslutssteg", () => {
  const previous = [
    v("V1", "2023-03-01", "Försäljning", [["1930", 12500], ["3001", -10000], ["2611", -2500]]),
    v("V9", "2023-12-31", "Periodisering", [["1790", 300000], ["4000", -300000]]),
    v("V10", "2023-12-31", "Årets resultat", [["2099", 10000], ["8999", -10000]]),
  ];
  const opening = new Map([["1790", 300000], ["1930", 50000], ["2010", -200000], ["2018", 80000], ["2099", 10000], ["2650", -2500]]);

  it("föreslår nollställning, återföring, periodisering och resultat när inget är gjort", () => {
    const vouchers = [v("V1", "2024-02-01", "Inköp", [["4000", 100000], ["2018", -100000]])];
    const steps = closingSteps({ start: "2024-01-01", end: "2024-12-31", opening, vouchers, previous });
    expect(steps.map((s) => s.key)).toEqual(["equity_reset", "accrual_reversal", "accrual", "result"]);
    expect(steps.every((s) => !s.done)).toBe(true);
    expect(steps[0]!.rows).toEqual([{ account: "2018", amount: -80000 }, { account: "2099", amount: -10000 }, { account: "2010", amount: 90000 }]);
    expect(steps[1]!.rows).toEqual([{ account: "1790", amount: -300000 }, { account: "4000", amount: 300000 }]);
    expect(steps[2]!.rows).toEqual([{ account: "1790", amount: 300000 }, { account: "4000", amount: -300000 }]);
    expect(steps[2]!.editable).toBe(true);
    // Förlust 1 000 kr: 2099 debet, 8999 kredit.
    expect(steps[3]!.rows).toEqual([{ account: "2099", amount: 100000 }, { account: "8999", amount: -100000 }]);
  });

  it("känner igen gjorda steg och räknar bort annullerade", () => {
    const vouchers = [
      v("V1", "2024-01-01", "Nollställning eget kapital", [["2018", -80000], ["2099", -10000], ["2010", 90000]]),
      v("V2", "2024-01-01", "Periodisering", [["1790", -300000], ["4000", 300000]]),
      v("V3", "2024-12-31", "Periodisering", [["1790", 200000], ["4000", -200000]]),
      v("V4", "2024-12-31", "Annullering av V3: Periodisering", [["1790", -200000], ["4000", 200000]]),
      v("V5", "2024-12-31", "Periodisering", [["1790", 250000], ["4000", -250000]]),
      v("V6", "2024-12-31", "Årets resultat", [["2099", 50000], ["8999", -50000]]),
    ];
    expect(activeVouchers(vouchers).map((x) => x.ref)).toEqual(["V1", "V2", "V5", "V6"]);
    const steps = closingSteps({ start: "2024-01-01", end: "2024-12-31", opening, vouchers, previous });
    expect(steps.map((s) => s.done?.ref)).toEqual(["V1", "V2", "V5", "V6"]);
  });
});

describe("NE-bilaga", () => {
  it("för konton till rätt ruta", () => {
    expect(neFieldFor("1930", 100)).toBe("B9");
    expect(neFieldFor("1930", -100)).toBe("B16");
    expect(neFieldFor("2650", 100)).toBe("B8");
    expect(neFieldFor("2650", -100)).toBe("B16");
    expect(neFieldFor("2440", -100)).toBe("B15");
    expect(neFieldFor("1220", 100)).toBe("B4");
    expect(neFieldFor("3001", -100)).toBe("R1");
    expect(neFieldFor("3004", -100, "Försäljning inom Sverige, momsfri")).toBe("R2");
    expect(neFieldFor("4535", 100)).toBe("R5");
    expect(neFieldFor("6540", 100)).toBe("R6");
    expect(neFieldFor("7832", 100)).toBe("R10");
    expect(neFieldFor("7820", 100)).toBe("R9");
    expect(neFieldFor("8311", -100)).toBe("R4");
    expect(neFieldFor("8410", 100)).toBe("R8");
  });

  it("räknar sida 1 och 2 i hela kronor och balanserar", () => {
    const closing = new Map([["1930", 123456], ["1790", 150000], ["2010", -200000], ["2018", -80000], ["2650", 6100], ["2099", 0]]);
    const movements = new Map([["3001", -149120], ["4000", 50000], ["6540", 298800], ["8311", -300], ["1930", 0]]);
    const r = neReport(closing, movements, new Map(), { R24: 1000 });
    const f = r.fields;
    expect([f.B8, f.B9]).toEqual([1561, 1235]);
    expect(f.B10).toBe(1561 + 1235);
    expect([f.R1, f.R4, f.R5, f.R6]).toEqual([1491, 3, 500, 2988]);
    expect(f.R11).toBe(1491 + 3 - 500 - 2988);
    expect(f.R12).toBe(f.R11);
    expect(f.R29).toBe(f.R11 - 1000);
    expect(f.R48).toBe(-(f.R11 - 1000));
    expect(f.R47).toBe(0);
    expect(f.R43).toBe(0);
  });

  it("räknar schablonavdraget för egenavgifter på överskott", () => {
    const r = neReport(new Map(), new Map([["3001", -10000000]]), new Map());
    expect(r.fields.R42).toBe(100000);
    expect(r.fields.R43).toBe(25000);
    expect(r.fields.R47).toBe(75000);
    expect(neSchablon(-5)).toBe(0);
    expect(neReport(new Map(), new Map([["3001", -10000000]]), new Map(), { R43: 20000 }).fields.R47).toBe(80000);
  });

  it("varnar för konton utan ruta", () => {
    const r = neReport(new Map(), new Map([["8910", 100]]), new Map([["8910", "Skatt"]]));
    expect(r.warnings[0]).toContain("8910");
  });
});

describe("SRU-filer", () => {
  const created = new Date(2026, 11, 14, 9, 5, 7);
  it("gör tolvsiffriga nummer", () => {
    expect(sruId("700408-0326", created)).toBe("197004080326");
    expect(sruId("0501011234", created)).toBe("200501011234");
    expect(sruId("556677-8899", created)).toBe("165566778899");
    expect(sruId("197004080326", created)).toBe("197004080326");
  });

  it("skriver INFO.SRU och BLANKETTER.SRU", () => {
    expect(sruInfo({ id: "700408-0326", name: "Test Testsson", postalCode: "123 45", city: "Göteborg" }, created)).toBe(
      [
        "#DATABESKRIVNING_START", "#PRODUKT SRU", "#SKAPAD 20261214 090507", "#PROGRAM AgileAccounting", "#FILNAMN BLANKETTER.SRU", "#DATABESKRIVNING_SLUT",
        "#MEDIELEV_START", "#ORGNR 197004080326", "#NAMN Test Testsson", "#POSTNR 12345", "#POSTORT Göteborg", "#MEDIELEV_SLUT", "",
      ].join("\n"),
    );
    const f = neReport(new Map([["1930", 100000], ["2010", -100000]]), new Map(), new Map()).fields;
    expect(sruBlanketter([{ form: neFormCode("2025-12-31"), id: "700408-0326", fields: neSruFields(f, "2025-01-01", "2025-12-31") }], created)).toBe(
      [
        "#BLANKETT NE-2025P4", "#IDENTITET 197004080326 20261214 090507",
        "#UPPGIFT 7011 20250101", "#UPPGIFT 7012 20251231", "#UPPGIFT 7280 1000", "#UPPGIFT 7300 1000",
        "#BLANKETTSLUT", "#FIL_SLUT", "",
      ].join("\n"),
    );
    expect([...encodeLatin1("Gö€")]).toEqual([71, 0xf6, 63]);
  });
});

describe("förval från inlämnad NE", () => {
  const prev = neReport(new Map(), new Map([["4000", 1000000]]), new Map(), { R24: 5000 }); // förlust 10 000 + 5 000
  it("använder appens NE för förra året om inget är inlämnat", () => {
    expect(prev.fields.R48).toBe(15000);
    expect(neCarryForward(prev, null)).toEqual({ defaults: { R24: 15000, R40: 0 }, source: { R24: "app", R40: "app" } });
  });
  it("inlämnat belopp går före appens beräkning", () => {
    expect(neCarryForward(prev, { taxYear: 2024, R48: 14707, R43: null })).toEqual({ defaults: { R24: 14707, R40: 0 }, source: { R24: "filed", R40: "app" } });
    expect(neCarryForward(null, { taxYear: 2025, R48: 0, R43: 1200 }).source).toEqual({ R24: "filed", R40: "filed" });
  });
  it("första året utan inlämnat ger noll", () => {
    expect(neCarryForward(null, undefined)).toEqual({ defaults: { R24: 0, R40: 0 }, source: { R24: "none", R40: "none" } });
  });
  it("räknar beskattningsår, även för brutet räkenskapsår", () => {
    expect(neTaxYear("2024-12-31")).toBe(2024);
    expect(nePrevTaxYear("2025-01-01")).toBe(2024);
    expect(nePrevTaxYear("2024-07-01")).toBe(2024);
  });
});
