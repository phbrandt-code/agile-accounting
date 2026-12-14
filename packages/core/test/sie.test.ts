import { describe, expect, it } from "vitest";
import { encodeCp437, decodeCp437, formatAmount, parseAmount, parseSie, validateSie, writeSie, decodeSie } from "../src";
import { EXAMPLE_SIE } from "./fixtures";

describe("belopp", () => {
  it("tolkar och skriver öre exakt", () => {
    expect(parseAmount("1234.50")).toBe(123450);
    expect(parseAmount("-0.05")).toBe(-5);
    expect(parseAmount("12,5")).toBe(1250);
    expect(parseAmount("-0")).toBe(0);
    expect(formatAmount(-123405)).toBe("-1234.05");
    expect(() => parseAmount("12.345")).toThrow();
  });
});

describe("CP437", () => {
  it("klarar åäö i båda riktningar", () => {
    const s = "Företag Åsa Öberg är här";
    expect(decodeCp437(encodeCp437(s))).toBe(s);
    expect([...encodeCp437("åäöÅÄÖ")]).toEqual([0x86, 0x84, 0x94, 0x8f, 0x8e, 0x99]);
  });
  it("känner igen UTF-8 trots PC8-flagga", () => {
    const bytes = new TextEncoder().encode("#FORMAT PC8\r\n#FNAMN \"Åsa\"\r\n");
    expect(decodeSie(bytes)).toContain("Åsa");
  });
});

describe("SIE-parser", () => {
  const file = parseSie(encodeCp437(EXAMPLE_SIE));

  it("läser huvud, konton och saldon", () => {
    expect(file.sieType).toBe(4);
    expect(file.companyName).toBe("Exempelfirman Åsa Öberg");
    expect(file.years).toHaveLength(2);
    expect(file.accounts.get("2018")?.name).toBe("Övriga egna insättningar");
    expect(file.openingBalances).toHaveLength(2);
  });

  it("läser verifikationer med citat, objekt och valfria fält", () => {
    expect(file.vouchers).toHaveLength(3);
    const v1 = file.vouchers[0]!;
    expect(v1.text).toBe('Försäljning "special"');
    expect(v1.registeredAt).toBe("2024-01-16");
    const row = file.vouchers[1]!.rows[1]!;
    expect(row).toMatchObject({ account: "2640", amount: 2500, objects: [["1", "100"]], date: "2024-02-20", text: "moms", quantity: 1 });
  });

  it("godkänner en korrekt fil", () => {
    const v = validateSie(file);
    expect(v.issues).toEqual([]);
    expect(v.ok).toBe(true);
    expect(v.summary).toMatchObject({ voucherCount: 3, rowCount: 8, usedAccountCount: 7, series: ["V"] });
  });

  it("hittar obalanserad verifikation och fel UB", () => {
    const bad = parseSie(EXAMPLE_SIE.replace("#TRANS 3001 {} -400.00", "#TRANS 3001 {} -399.00"));
    const v = validateSie(bad);
    expect(v.ok).toBe(false);
    expect(v.issues.map((i) => i.code)).toContain("unbalanced");
    expect(v.issues.map((i) => i.code)).toContain("res_mismatch");
  });

  it("export och import ger samma innehåll", () => {
    const again = parseSie(writeSie(file, { generated: "2025-01-01" }));
    expect(again.vouchers.map(({ line, ...v }) => v)).toEqual(file.vouchers.map(({ line, ...v }) => v));
    expect([...again.accounts.values()]).toEqual([...file.accounts.values()]);
    expect(again.openingBalances).toEqual(file.openingBalances);
    expect(again.closingBalances).toEqual(file.closingBalances);
    expect(again.results).toEqual(file.results);
  });
});
