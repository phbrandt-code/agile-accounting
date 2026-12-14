import { describe, expect, it } from "vitest";
import { isVatSettlement, vatBoxFor, vatPeriodText, vatReport, vatSettlementRows, vatXml } from "../src";

// Rader från 2020 i exempelbokföringen, sammanslagna per konto.
const rows2020 = [
  { account: "3001", amount: -301120 }, { account: "2610", amount: -75480 },
  { account: "4535", amount: 267052 }, { account: "2614", amount: -66763 }, { account: "2645", amount: 66763 },
  { account: "2640", amount: 85387 }, { account: "1930", amount: 0 },
];

describe("vatReport", () => {
  const r = vatReport(rows2020);
  it("lägger konton i rätt ruta och stryker ören", () => {
    expect(r.boxes["05"]).toBe(3011);
    expect(r.boxes["10"]).toBe(754);
    expect(r.boxes["21"]).toBe(2670);
    expect(r.boxes["30"]).toBe(667);
    expect(r.boxes["48"]).toBe(1521); // 853,87 + 667,63 = 1 521,50
  });
  it("räknar ruta 49 från de strukna beloppen", () => expect(r.boxes["49"]).toBe(754 + 667 - 1521));
  it("bokför momsredovisningen som Bokio gjorde 2020 (V48)", () => {
    const v = vatSettlementRows(r, "1650");
    expect(v).toEqual([
      { account: "2610", amount: 75480 }, { account: "2614", amount: 66763 }, { account: "2640", amount: -85387 },
      { account: "2645", amount: -66763 }, { account: "1650", amount: 10000 }, { account: "3740", amount: -93 },
    ]);
    expect(v.reduce((s, x) => s + x.amount, 0)).toBe(0);
  });
  it("moms att betala krediteras 2650", () => {
    const v = vatSettlementRows(vatReport([{ account: "2610", amount: -25075 }, { account: "2640", amount: 5000 }]));
    expect(v.find((x) => x.account === "2650")!.amount).toBe(-20000);
    expect(v.reduce((s, x) => s + x.amount, 0)).toBe(0);
  });
});

it("vatBoxFor", () => {
  expect([vatBoxFor("3001"), vatBoxFor("3004"), vatBoxFor("3308"), vatBoxFor("3740"), vatBoxFor("2614"), vatBoxFor("2615"), vatBoxFor("2650"), vatBoxFor("6540")]).toEqual(["05", "42", "39", null, "30", "60", null, null]);
});

it("isVatSettlement", () => {
  expect(isVatSettlement([{ account: "2610", amount: 100 }, { account: "2640", amount: -50 }, { account: "2650", amount: -50 }])).toBe(true);
  expect(isVatSettlement([{ account: "2012", amount: -189 }, { account: "2650", amount: 189 }])).toBe(false);
  expect(isVatSettlement([{ account: "1930", amount: 125 }, { account: "2610", amount: -25 }, { account: "3001", amount: -100 }])).toBe(false);
});

it("vatXml följer Skatteverkets format", () => {
  const r = vatReport(rows2020);
  const x = vatXml("197001011234", "202012", r.boxes);
  expect(x.split("\r\n")).toEqual([
    '<?xml version="1.0" encoding="ISO-8859-1"?>', '<eSKDUpload Version="6.0">', "<OrgNr>700101-1234</OrgNr>", "<Moms>", "<Period>202012</Period>",
    "<ForsMomsEjAnnan>3011</ForsMomsEjAnnan>", "<MomsUtgHog>754</MomsUtgHog>", "<InkopTjanstAnnatEg>2670</InkopTjanstAnnatEg>",
    "<MomsInkopUtgHog>667</MomsInkopUtgHog>", "<MomsIngAvdr>1521</MomsIngAvdr>", "<MomsBetala>-100</MomsBetala>", "</Moms>", "</eSKDUpload>", "",
  ]);
});

it("vatPeriodText", () => expect(vatPeriodText("2024-01-01", "2024-12-31")).toBe("januari 2024 - december 2024"));
