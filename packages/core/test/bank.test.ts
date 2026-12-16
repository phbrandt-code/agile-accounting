import { deflateRawSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import {
  bankFingerprints, documentCandidates, parseBankAmount, parseBankDate, parseBankStatement, suggestBankPosting, uniquePairs, voucherCandidates,
  type BankTransaction, type HistoryVoucher,
} from "../src";

const latin1 = (s: string) => Uint8Array.from([...s].map((c) => c.charCodeAt(0)));
const utf8 = (s: string) => new TextEncoder().encode(s);

describe("belopp och datum", () => {
  it.each([
    ["-1 234,50", -123450], ["1.234,50", 123450], ["1,234.50", 123450], ["−12,00", -1200], ["12,5 kr", 1250], ["(12,00)", -1200],
    ["3", 300], ["-0,01", -1], ["12.300000000000001", 1230], ["1 000 000", 100000000], ["1,000", 100000], ["abc", null], ["", null],
  ])("%s", (s, v) => expect(parseBankAmount(s)).toBe(v));
  it.each([
    ["2024-03-05", "2024-03-05"], ["20240305", "2024-03-05"], ["24-03-05", "2024-03-05"], ["05.03.2024", "2024-03-05"],
    ["5/3/2024", "2024-03-05"], ["45356", "2024-03-05"], ["2024-02-30", null], ["Saldo", null],
  ])("%s", (s, v) => expect(parseBankDate(s)).toBe(v));
});

describe("tabellformat", () => {
  it("Handelsbanken: tabbseparerad Latin-1 med rader före rubriken, nyast först", async () => {
    const file = latin1(
      "Kontoutdrag\r\nKonto: 6000-123 456 789 Företagskonto\r\n\r\n" +
        "Reskontradatum\tTransaktionsdatum\tText\tBelopp\tSaldo\r\n" +
        "2024-12-31\t2024-12-31\tINLÅNINGSRÄNTA\t3,00\t1 668,04\r\n" +
        "2024-12-13\t2024-12-12\tLOOPIA AB\t-1 758,00\t1 665,04\r\n" +
        "2024-12-13\t2024-12-12\tLOOPIA AB\t-248,75\t3 423,04\r\n",
    );
    const s = await parseBankStatement(file);
    expect(s.format).toBe("csv");
    expect(s.account).toBe("6000-123 456 789");
    expect(s.transactions.map((t) => [t.date, t.amount, t.text])).toEqual([
      ["2024-12-13", -24875, "LOOPIA AB"],
      ["2024-12-13", -175800, "LOOPIA AB"],
      ["2024-12-31", 300, "INLÅNINGSRÄNTA"],
    ]);
    expect(s.transactions[0]!.transactionDate).toBe("2024-12-12");
    expect(s.opening).toEqual({ date: "2024-12-13", amount: 367179 });
    expect(s.closing).toEqual({ date: "2024-12-31", amount: 166804 });
    expect(s.warnings).toEqual([]);
  });

  it("HTML-tabell sparad som .xls", async () => {
    const html = `<html><body><table><tr><th>Reskontradatum</th><th>Transaktionsdatum</th><th>Text</th><th>Belopp</th><th>Saldo</th></tr>
      <tr><td>2024-04-02</td><td>2024-04-02</td><td>Swish fr&aring;n KUND</td><td>278,00</td><td>2 175,04</td></tr></table></body></html>`;
    const s = await parseBankStatement(utf8(html));
    expect(s.format).toBe("html");
    expect(s.transactions).toEqual([{ date: "2024-04-02", text: "Swish från KUND", amount: 27800, balance: 217504 }]);
  });

  it("Nordea: semikolon, flera textkolumner, citattecken med radbrytning", async () => {
    const s = await parseBankStatement(utf8(
      'Bokföringsdag;Belopp;Avsändare;Mottagare;Namn;Rubrik;Saldo;Valuta\n2024/04/30;-54,30;;;Zettle;"Avgifter\nApril";1 000,00;SEK\n',
    ));
    expect(s.transactions[0]).toMatchObject({ date: "2024-04-30", amount: -5430, text: "Zettle Avgifter April" });
    expect(s.currency).toBe("SEK");
  });

  it("separata kolumner för insättning och uttag, summeringsrad hoppas över", async () => {
    const s = await parseBankStatement(utf8("Datum,Beskrivning,Insättning,Uttag\n2024-01-02,Kund,100.00,\n2024-01-03,Avgift,,25.00\nSumma,,100.00,25.00\n"));
    expect(s.transactions.map((t) => t.amount)).toEqual([10000, -2500]);
    expect(s.warnings).toEqual([]);
  });

  it("varnar när saldot inte går ihop", async () => {
    const s = await parseBankStatement(utf8("Datum;Text;Belopp;Saldo\n2024-01-01;A;10,00;110,00\n2024-01-02;B;10,00;200,00\n"));
    expect(s.warnings.join()).toMatch(/Saldot/);
  });

  it("ger begripligt fel för PDF, gammal xls och fil utan rubrik", async () => {
    await expect(parseBankStatement(latin1("%PDF-1.4"))).rejects.toThrow(/PDF/);
    await expect(parseBankStatement(Uint8Array.from([0xd0, 0xcf, 0x11, 0xe0, 0, 0]))).rejects.toThrow(/xlsx/);
    await expect(parseBankStatement(utf8("a;b;c\n1;2;3\n"))).rejects.toThrow(/rubrikrad/);
  });
});

/** Bygger en minimal .xlsx (zip) i minnet. */
function zip(files: Record<string, string>): Uint8Array {
  const parts: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const data = deflateRawSync(Buffer.from(content));
    const n = Buffer.from(name);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(content.length, 22);
    local.writeUInt16LE(n.length, 26);
    parts.push(local, n, data);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0);
    c.writeUInt16LE(8, 10);
    c.writeUInt32LE(data.length, 20);
    c.writeUInt32LE(content.length, 24);
    c.writeUInt16LE(n.length, 28);
    c.writeUInt32LE(offset, 42);
    central.push(c, n);
    offset += 30 + n.length + data.length;
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 8);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  return new Uint8Array(Buffer.concat([...parts, cd, end]));
}

it("xlsx med delade strängar och datum som tal", async () => {
  const file = zip({
    "xl/sharedStrings.xml": `<sst><si><t>Reskontradatum</t></si><si><t>Text</t></si><si><t>Belopp</t></si><si><t>LOOPIA AB</t></si></sst>`,
    "xl/styles.xml": `<styleSheet><cellXfs count="2"><xf numFmtId="0"/><xf numFmtId="14"/></cellXfs></styleSheet>`,
    "xl/worksheets/sheet1.xml": `<worksheet><sheetData>
      <row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="s"><v>2</v></c></row>
      <row r="2"><c r="A2" s="1"><v>45638</v></c><c r="B2" t="s"><v>3</v></c><c r="C2"><v>-248.75</v></c></row>
    </sheetData></worksheet>`,
  });
  const s = await parseBankStatement(file);
  expect(s.format).toBe("xlsx");
  expect(s.transactions).toEqual([{ date: "2024-12-12", text: "LOOPIA AB", amount: -24875 }]);
});

it("xlsx som packas upp till för mycket stoppas (zip-bomb)", async () => {
  const file = zip({ "xl/sharedStrings.xml": "<sst>" + " ".repeat(51 * 1024 * 1024) + "</sst>" });
  await expect(parseBankStatement(file)).rejects.toThrow(/för stor uppackad/);
});

it("camt.053: bokförda poster, saldon, motpart och referens", async () => {
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.053.001.02"><BkToCstmrStmt><Stmt>
  <Acct><Id><IBAN>SE4550000000058398257466</IBAN></Id><Ccy>SEK</Ccy></Acct>
  <Bal><Tp><CdOrPrtry><Cd>OPBD</Cd></CdOrPrtry></Tp><Amt Ccy="SEK">1897.04</Amt><CdtDbtInd>CRDT</CdtDbtInd><Dt><Dt>2024-01-01</Dt></Dt></Bal>
  <Bal><Tp><CdOrPrtry><Cd>CLBD</Cd></CdOrPrtry></Tp><Amt Ccy="SEK">1648.29</Amt><CdtDbtInd>CRDT</CdtDbtInd><Dt><Dt>2024-12-31</Dt></Dt></Bal>
  <Ntry><Amt Ccy="SEK">248.75</Amt><CdtDbtInd>DBIT</CdtDbtInd><Sts>BOOK</Sts><BookgDt><Dt>2024-12-13</Dt></BookgDt><ValDt><Dt>2024-12-13</Dt></ValDt>
    <AcctSvcrRef>ABC123</AcctSvcrRef><NtryDtls><TxDtls><RltdPties><Cdtr><Nm>Loopia AB</Nm></Cdtr></RltdPties>
    <RmtInf><Strd><CdtrRefInf><Ref>1002323101</Ref></CdtrRefInf></Strd></RmtInf></TxDtls></NtryDtls></Ntry>
  <Ntry><Amt Ccy="SEK">5.00</Amt><CdtDbtInd>CRDT</CdtDbtInd><Sts>PDNG</Sts><BookgDt><Dt>2024-12-30</Dt></BookgDt></Ntry>
</Stmt></BkToCstmrStmt></Document>`;
  const s = await parseBankStatement(utf8(xml));
  expect(s.format).toBe("camt053");
  expect(s.account).toBe("SE4550000000058398257466");
  expect(s.opening).toEqual({ date: "2024-01-01", amount: 189704 });
  expect(s.closing).toEqual({ date: "2024-12-31", amount: 164829 });
  expect(s.transactions).toEqual([{ date: "2024-12-13", text: "Loopia AB", reference: "1002323101", amount: -24875, bankRef: "ABC123" }]);
});

describe("avstämning", () => {
  const tx = (date: string, amount: number, text = "x", id = date + amount): BankTransaction & { id: string } => ({ id, date, amount, text });

  it("fingeravtryck skiljer likadana poster samma dag åt", () => {
    const f = bankFingerprints([tx("2024-01-01", -100, "Avgift"), tx("2024-01-01", -100, "Avgift"), tx("2024-01-02", -100, "Avgift")]);
    expect(new Set(f).size).toBe(3);
    expect(f).toEqual(bankFingerprints([tx("2024-01-01", -100, "AVGIFT"), tx("2024-01-01", -100, "Avgift"), tx("2024-01-02", -100, "Avgift")]));
  });

  const booked = [
    { id: "v33", ref: "V33", date: "2024-12-12", text: "LOOPIA AB - IT-produkter Inrikes", amount: -24875 },
    { id: "v34", ref: "V34", date: "2024-12-12", text: "LOOPIA AB - IT-produkter Inrikes", amount: -175800 },
    { id: "v11", ref: "V11", date: "2024-04-02", text: "Försäljning varor 25% moms", amount: 27800 },
    { id: "v18", ref: "V18", date: "2024-09-18", text: "Försäljning varor 25% moms", amount: 44700 },
    { id: "v15", ref: "V15", date: "2024-04-22", text: "Försäljning varor 25% moms", amount: 44700 },
  ];

  it("hittar verifikation med samma belopp inom fönstret", () => {
    expect(voucherCandidates(tx("2024-12-13", -24875, "LOOPIA AB"), booked).map((r) => r.id)).toEqual(["v33"]);
    expect(voucherCandidates(tx("2025-03-01", -24875), booked)).toEqual([]);
    expect(voucherCandidates(tx("2024-04-23", 44700), booked).map((r) => r.id)).toEqual(["v15"]);
  });

  it("säkra par kräver entydighet åt båda håll", () => {
    const txs = [tx("2024-12-13", -24875, "LOOPIA", "a"), tx("2024-04-23", 44700, "Swish", "b"), tx("2024-04-24", 44700, "Swish", "c")];
    const p = uniquePairs(txs, booked);
    expect([...p.entries()].map(([k, v]) => [k, v.id])).toEqual([["a", "v33"]]);
  });

  it("hittar underlag i kön med samma belopp", () => {
    const docs = [
      { id: "d1", date: "2024-12-01", supplier: "Loopia AB", description: "Webbhotell", total: 24875 },
      { id: "d2", date: "2024-12-01", supplier: "Annan", description: null, total: 24875 },
      { id: "d3", date: "2023-01-01", supplier: "Loopia AB", description: null, total: 24875 },
    ];
    expect(documentCandidates(tx("2024-12-13", -24875, "LOOPIA AB"), docs).map((d) => d.id)).toEqual(["d1", "d2"]);
    expect(documentCandidates(tx("2024-12-13", 24875, "LOOPIA AB"), docs)).toEqual([]);
  });
});

describe("förslag för bankposter", () => {
  const history: HistoryVoucher[] = [
    { ref: "2024 V34", date: "2024-12-12", text: "LOOPIA AB - IT-produkter Inrikes", rows: [{ account: "1930", amount: -175800 }, { account: "2640", amount: 35160 }, { account: "6230", amount: 140640 }] },
    { ref: "2024 V11", date: "2024-04-02", text: "Försäljning varor 25% moms", rows: [{ account: "1930", amount: 27800 }, { account: "2610", amount: -5560 }, { account: "3001", amount: -22240 }] },
    { ref: "2024 V36", date: "2024-12-31", text: "INLÅNINGSRÄNTA - Ränteintäkter", rows: [{ account: "1930", amount: 300 }, { account: "8311", amount: -300 }] },
  ];
  const sum = (rows: { amount: number }[]) => rows.reduce((s, r) => s + r.amount, 0);

  it("samma motpart som tidigare, omräknat till nytt belopp", () => {
    const s = suggestBankPosting({ date: "2025-12-12", text: "LOOPIA AB", amount: -125000 }, "1930", history)!;
    expect(s.level).toBe("history");
    expect(s.based_on).toBe("2024 V34");
    expect(s.rows).toEqual([{ account: "1930", amount: -125000 }, { account: "2640", amount: 25000 }, { account: "6230", amount: 100000 }]);
    expect(s.warnings.join()).toMatch(/kvitto/);
  });

  it("ränta enligt historiken", () => {
    const s = suggestBankPosting({ date: "2025-12-31", text: "INLÅNINGSRÄNTA", amount: 412 }, "1930", history)!;
    expect(s.rows).toEqual([{ account: "1930", amount: 412 }, { account: "8311", amount: -412 }]);
  });

  it("riktningen måste stämma", () => {
    const s = suggestBankPosting({ date: "2025-01-01", text: "LOOPIA AB återbetalning", amount: 500 }, "1930", history);
    expect(s).toBeNull();
  });

  it("samma belopp som en tidigare insättning", () => {
    const s = suggestBankPosting({ date: "2025-04-02", text: "Swish 0701234567", amount: 27800 }, "1930", history)!;
    expect(s.based_on).toBe("2024 V11");
    expect(s.note).toMatch(/samma belopp/);
  });

  it("regler utan historik: bankavgift, ränta, skattekonto", () => {
    const fee = suggestBankPosting({ date: "2025-01-31", text: "Månadsavgift Företagspaket", amount: -9900 }, "1930", [])!;
    expect(fee.level).toBe("rule");
    expect(fee.rows).toEqual([{ account: "6570", amount: 9900 }, { account: "1930", amount: -9900 }]);
    const interest = suggestBankPosting({ date: "2025-12-31", text: "Ränta", amount: 100 }, "1930", [])!;
    expect(interest.rows).toEqual([{ account: "1930", amount: 100 }, { account: "8311", amount: -100 }]);
    const tax = suggestBankPosting({ date: "2025-02-12", text: "SKATTEVERKET 5050-1055", amount: -50000 }, "1930", [])!;
    expect(tax.rows.find((r) => r.account === "1630")!.amount).toBe(50000);
    expect(tax.warnings.length).toBe(1);
    for (const s of [fee, interest, tax]) expect(sum(s.rows)).toBe(0);
    expect(suggestBankPosting({ date: "2025-01-31", text: "Okänd", amount: -100 }, "1930", [])).toBeNull();
  });
});

it("Handelsbanken xlsx: textceller (inlineStr), rader före rubriken, nyast först", async () => {
  const c = (ref: string, t: string) => `<c r="${ref}" t="inlineStr"><is><t>${t}</t></is></c>`;
  const row = (n: number, ...cells: string[]) => `<row r="${n}">${cells.map((t, i) => c(String.fromCharCode(65 + i) + n, t)).join("")}</row>`;
  const file = zip({
    "xl/worksheets/sheet1.xml": `<worksheet><sheetData>${[
      row(1, "Handelsbanken"), row(2, "2026-12-15, 17:30"), row(3, ""), row(4, "Företagskonto 111 222 333"), row(5, ""),
      row(6, "Kontoform: Allkonto", "Clearingnummer: 6000", "Saldo: 0.00"), row(7, "Period: 2025-01-01 - 2026-01-01", "Transaktionstyp: Alla"), row(8, ""),
      row(9, "Reskontradatum", "Transaktionsdatum", "Text", "Belopp", "Saldo"),
      row(10, "2025-12-01", "2025-11-30", "LOOPIA AB", "-298.75", "1869.29"),
      row(11, "2025-04-15", "2025-04-15", "LK0665277", "253.93", "2168.04"),
    ].join("")}</sheetData></worksheet>`,
  });
  const s = await parseBankStatement(file);
  expect(s.account).toBe("6000-111 222 333");
  expect(s.transactions.map((t) => [t.date, t.transactionDate, t.amount, t.text])).toEqual([
    ["2025-04-15", undefined, 25393, "LK0665277"],
    ["2025-12-01", "2025-11-30", -29875, "LOOPIA AB"],
  ]);
  expect(s.opening).toEqual({ date: "2025-04-15", amount: 191411 });
  expect(s.warnings).toEqual([]);
});
