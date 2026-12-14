import { describe, expect, it } from "vitest";
import { parseScbCompany, peOrgNr, sniHint, templateById } from "../src";

describe("peOrgNr", () => {
  it("gör om organisationsnummer och momsnummer", () => {
    expect(peOrgNr("556036-0793")).toBe("165560360793");
    expect(peOrgNr("SE556036079301")).toBe("165560360793");
    expect(peOrgNr("165560360793")).toBe("165560360793");
  });
  it("skickar aldrig personnummer eller utländska nummer", () => {
    expect(peOrgNr("800101-1234")).toBeNull();
    expect(peOrgNr("IE6388047V")).toBeNull();
    expect(peOrgNr(null)).toBeNull();
  });
});

describe("parseScbCompany", () => {
  it("läser det nya API:ets JSON", () => {
    const c = parseScbCompany({ foretagsnamn: "Exempel AB", naringsgrenar: [{ rangordning: 2, naringsgren: "70220" }, { rangordning: 1, naringsgren: "62010" }] });
    expect(c).toEqual({ name: "Exempel AB", sni: ["62010", "70220"] });
  });
  it("läser äldre variabelnamn", () => {
    expect(parseScbCompany([{ Företagsnamn: "Krogen AB", Bransch1: "56100", Bransch2: "" }])).toEqual({ name: "Krogen AB", sni: ["56100"] });
  });
  it("tomt svar ger null", () => {
    expect(parseScbCompany({})).toBeNull();
    expect(parseScbCompany(null)).toBeNull();
  });
});

describe("sniHint", () => {
  it("pekar ut mallar och väljer längsta prefix", () => {
    expect(sniHint("56100")!.templates).toContain("representation_maltid");
    expect(sniHint("47111")!.templates).toContain("livsmedel_privat");
    expect(sniHint("47910")!.templates).toEqual([]);
    expect(sniHint("01110")!.text).toBe("SNI 01110");
  });
  it("alla mallar i tabellen finns", () => {
    for (const code of ["4711", "473", "35", "41", "4932", "49", "51", "5221", "53", "55", "56", "582", "58", "61", "62", "63", "64", "65", "68", "691", "692", "70", "73", "85", "94"])
      for (const id of sniHint(code)!.templates) expect(templateById(id), `${code} ${id}`).toBeTruthy();
  });
});
