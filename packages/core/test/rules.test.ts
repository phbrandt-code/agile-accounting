import { describe, expect, it } from "vitest";
import { applyTemplate, checkRows, halfPriceBase, paymentAccountFor, templateById, TEMPLATES, TEMPLATE_ACCOUNT_NAMES, vatReport } from "../src";

const t = (id: string) => templateById(id)!;
const sum = (rows: { amount: number }[]) => rows.reduce((s, r) => s + r.amount, 0);
const acc = (rows: { account: string; amount: number }[]) => Object.fromEntries(rows.map((r) => [r.account, r.amount]));

describe("mallar", () => {
  it("har unika id, källor och namn på alla konton", () => {
    expect(new Set(TEMPLATES.map((x) => x.id)).size).toBe(TEMPLATES.length);
    for (const x of TEMPLATES) {
      expect(x.sources.length).toBeGreaterThan(0);
      for (const a of x.alternatives ?? []) expect(templateById(a), `${x.id} -> ${a}`).toBeTruthy();
      for (const a of [x.account, x.equipment?.asset, x.equipment?.expense].filter(Boolean)) expect(TEMPLATE_ACCOUNT_NAMES[a!], `${x.id} ${a}`).toBeTruthy();
    }
  });
  it("ger balanserade rader för alla mallar", () => {
    for (const x of TEMPLATES) {
      const r = applyTemplate(x, { date: "2026-05-10", total: 125000, vat: x.vat === "domestic" || x.vat === "representation_meal" ? 25000 : 0, paymentAccount: "1930", persons: 4 });
      expect(sum(r.rows), x.id).toBe(0);
      for (const row of r.rows) expect(TEMPLATE_ACCOUNT_NAMES[row.account], `${x.id} ${row.account}`).toBeTruthy();
    }
  });
});

describe("regelmotor", () => {
  it("svensk moms", () => {
    expect(acc(applyTemplate(t("kontorsmaterial"), { date: "2026-03-01", total: 12500, vat: 2500, paymentAccount: "1930" }).rows)).toEqual({ "6110": 10000, "2640": 2500, "1930": -12500 });
  });
  it("EU-tjänst med omvänd skattskyldighet hamnar i ruta 21, 30 och 48", () => {
    const r = applyTemplate(t("it_tjanster_eu"), { date: "2026-03-01", total: 100000, vat: 0, paymentAccount: "2018" });
    expect(acc(r.rows)).toEqual({ "6540": 100000, "4535": 100000, "4598": -100000, "2645": 25000, "2614": -25000, "2018": -100000 });
    const rep = vatReport(r.rows);
    expect(rep.boxes["21"]).toBe(1000);
    expect(rep.boxes["30"]).toBe(250);
    expect(rep.boxes["48"]).toBe(250);
    expect(r.sources.some((s) => s.url.includes("kopatjansterfranandraeulander"))).toBe(true);
  });
  it("byggtjänst med omvänd betalningsskyldighet går till ruta 24", () => {
    const rep = vatReport(applyTemplate(t("byggtjanst"), { date: "2026-03-01", total: 40000, vat: 0, paymentAccount: "1930" }).rows);
    expect(rep.boxes["24"]).toBe(400);
    expect(rep.boxes["30"]).toBe(100);
  });
  it("inventarie över halvt prisbasbelopp blir tillgång", () => {
    const over = applyTemplate(t("dator"), { date: "2026-02-01", total: 3_750_000, vat: 750_000, paymentAccount: "1930" });
    expect(acc(over.rows)["1250"]).toBe(3_000_000);
    const under = applyTemplate(t("dator"), { date: "2026-02-01", total: 1_250_000, vat: 250_000, paymentAccount: "1930" });
    expect(acc(under.rows)["5410"]).toBe(1_000_000);
    expect(halfPriceBase("2026-06-30")).toBe(2_960_000);
    expect(halfPriceBase("2016-01-01")).toBe(2_215_000);
  });
  it("representation: ingen fråga under 300 kr", () => {
    const r = applyTemplate(t("representation_maltid"), { date: "2026-05-01", total: 28000, vat: 1585, paymentAccount: "1930" });
    expect(r.questions).toEqual([]);
    expect(acc(r.rows)).toEqual({ "6072": 26415, "2640": 1585, "1930": -28000 });
  });
  it("representation: frågar efter antal personer över 300 kr och räknar om", () => {
    const f = { date: "2026-05-01", total: 106000, vat: 6000, paymentAccount: "1930" }; // 1 000 kr exkl. moms
    const ask = applyTemplate(t("representation_maltid"), f);
    expect(ask.questions.map((q) => q.id)).toEqual(["persons"]);
    expect(acc(ask.rows)["2640"]).toBe(1800); // 300/1000 av momsen
    expect(acc(applyTemplate(t("representation_maltid"), { ...f, persons: 2 }).rows)["2640"]).toBe(3600);
    expect(acc(applyTemplate(t("representation_maltid"), { ...f, persons: 4 }).rows)["2640"]).toBe(6000);
    expect(sum(applyTemplate(t("representation_maltid"), { ...f, persons: 3 }).rows)).toBe(0);
  });
  it("livsmedel för eget bruk blir eget uttag utan moms", () => {
    expect(acc(applyTemplate(t("livsmedel_privat"), { date: "2026-05-01", total: 21200, vat: 1200, paymentAccount: "1930" }).rows)).toEqual({ "2013": 21200, "1930": -21200 });
  });
  it("momsfritt varnar om underlaget har moms", () => {
    expect(applyTemplate(t("bankavgift"), { date: "2026-01-01", total: 5000, vat: 1000, paymentAccount: "1930" }).warnings.length).toBe(1);
  });
});

describe("betalkonto och kontroller", () => {
  it("väljer vanligaste betalkontot i historiken", () => {
    const h = [{ rows: [{ account: "2018", amount: -100 }, { account: "6540", amount: 100 }] }, { rows: [{ account: "2018", amount: -5 }, { account: "6110", amount: 5 }] }, { rows: [{ account: "1930", amount: -5 }, { account: "6110", amount: 5 }] }];
    expect(paymentAccountFor("kort", h)).toBe("2018");
    expect(paymentAccountFor("obetald_faktura", h)).toBe("2440");
    expect(paymentAccountFor("kort", [])).toBe("1930");
  });
  it("varnar när utländsk säljare saknar omvänd moms", () => {
    const w = checkRows([{ account: "6540", amount: 1000 }, { account: "1930", amount: -1000 }], { date: "2026-01-01", total: 1000, vat: 0, sellerCountry: "IE" });
    expect(w.warnings.length).toBe(1);
    expect(checkRows([{ account: "6540", amount: 1000 }, { account: "1930", amount: -1000 }], { date: "2026-01-01", total: 1000, vat: 0, sellerCountry: "SE" }).warnings).toEqual([]);
    // Försäljning med utgående moms: ingen varning om att momsen inte dras av.
    const sale = [{ account: "1930", amount: 56600 }, { account: "2610", amount: -11320 }, { account: "3001", amount: -45280 }];
    expect(checkRows(sale, { date: "2025-05-06", total: 56600, vat: 11320, sellerCountry: null }).warnings).toEqual([]);
    expect(checkRows([{ account: "6540", amount: 800 }, { account: "1930", amount: -800 }], { date: "2026-01-01", total: 1000, vat: 200, sellerCountry: "SE" }).warnings).toHaveLength(1);
  });
});
