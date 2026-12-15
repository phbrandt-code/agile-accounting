import { useEffect, useState } from "react";
import { NE_BALANCE, NE_INPUTS, NE_NAMES, NE_RESULT, type NeField, type NeInput } from "@aa/core";
import { api, ApiError, parseKr, post, sek, type Year } from "./api";

interface Row { account: string; name: string; amount: number }
interface Step {
  key: "equity_reset" | "accrual_reversal" | "accrual" | "result";
  title: string;
  explanation: string;
  date: string;
  text: string;
  rows: Row[];
  editable: boolean;
  done: { ref: string; text: string } | null;
}
type Source = "filed" | "app" | "none";
interface Filed { taxYear: number; R48: number | null; R43: number | null }
type FiledForm = { prevR48: string; prevR43: string; curR48: string; curR43: string };
const str = (n: number | null | undefined) => (n === null || n === undefined ? "" : String(n));
const filedForm = (d: ClosingData): FiledForm => ({ prevR48: str(d.filed.prev?.R48), prevR43: str(d.filed.prev?.R43), curR48: str(d.filed.current?.R48), curR43: str(d.filed.current?.R43) });

interface Contact { name?: string; address?: string; postalCode?: string; city?: string }
interface ClosingData {
  start: string;
  end: string;
  locked: boolean;
  vat: { done: { ref: string; text: string } | null };
  steps: Step[];
  ne: { fields: Record<NeField, number>; accounts: { account: string; name: string; amount: number; field: NeField | null }[]; warnings: string[] };
  inputs: Partial<Record<NeInput, number>>;
  saved: Partial<Record<NeInput, number>>;
  defaults: Partial<Record<NeInput, number>>;
  defaultsSource: { R24: Source; R40: Source };
  filed: { prevTaxYear: number; prev: Filed | null; taxYear: number; current: Filed | null };
  savedAt: string | null;
  contact: Contact;
  form: string;
  orgNr: string;
}

const kr = (n: number) => (n < 0 ? "−" : "") + String(Math.abs(n)).replace(/\B(?=(\d{3})+(?!\d))/g, " ");

/** Sida 2: rader i blankettens ordning. Rader med "calc" räknas fram, övriga fylls i. */
const SIDA2: Array<{ id: NeField; calc?: true; sign?: "+" | "−" }> = [
  { id: "R12", calc: true },
  { id: "R13", sign: "+" }, { id: "R14", sign: "−" }, { id: "R15", sign: "+" }, { id: "R16", sign: "−" }, { id: "R24", sign: "−" },
  { id: "R29", calc: true },
  { id: "R30", sign: "−" }, { id: "R31", sign: "+" }, { id: "R32", sign: "+" },
  { id: "R33", calc: true },
  { id: "R34", sign: "−" },
  { id: "R35", calc: true },
  { id: "R36", sign: "−" }, { id: "R37", sign: "+" }, { id: "R38", sign: "−" }, { id: "R39", sign: "−" }, { id: "R40", sign: "+" }, { id: "R41", sign: "−" },
  { id: "R42", calc: true },
  { id: "R43", sign: "−" },
  { id: "R47", calc: true }, { id: "R48", calc: true },
];

const HINTS: Partial<Record<NeInput, string>> = {
  R13: "T.ex. representation, böter och gåvor som inte är avdragsgilla.",
  R14: "T.ex. skattefria bidrag eller ränta på skattekontot.",
  R41: "Står på slutskattebeskedet för förra året.",
  R43: "Räknas som 25 % av R42 om du lämnar fältet tomt (gäller den som är född 1959 eller senare).",
};

/** Årsbokslut: bokslutsstegen i ordning, NE-bilagan och SRU-filer till Skatteverket. */
export function Closing({ companyId, year, onPosted, onGoVat }: { companyId: string; year: Year; onPosted: (msg: string) => void; onGoVat: () => void }) {
  const [data, setData] = useState<ClosingData | null>(null);
  const [error, setError] = useState("");
  const [reload, setReload] = useState(0);
  const [amounts, setAmounts] = useState<Record<number, string>>({});
  const [busy, setBusy] = useState<number | null>(null);
  const [form, setForm] = useState<Record<string, string>>({});
  const [contact, setContact] = useState<Contact>({});
  const [saveMsg, setSaveMsg] = useState("");
  const [showAccounts, setShowAccounts] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const [filed, setFiled] = useState<FiledForm>({ prevR48: "", prevR43: "", curR48: "", curR43: "" });
  const [filedMsg, setFiledMsg] = useState("");
  const base = `/companies/${companyId}/years/${year.id}`;

  useEffect(() => {
    setError("");
    api<ClosingData>(`${base}/closing`).then(
      (d) => {
        setData(d);
        setForm(Object.fromEntries(NE_INPUTS.map((k) => [k, d.saved[k] !== undefined ? String(d.saved[k]) : ""])));
        setContact(d.contact);
        setFiled(filedForm(d));
      },
      (e) => setError(e.message),
    );
  }, [base, reload]);

  if (error && !data) return <p className="error">{error}</p>;
  if (!data) return <p className="muted">Räknar fram bokslutet …</p>;

  const steps = data.steps;
  const ordered: Array<Step | "vat"> = [
    ...steps.filter((s) => s.key === "equity_reset" || s.key === "accrual_reversal"),
    "vat",
    ...steps.filter((s) => s.key === "accrual"),
    ...steps.filter((s) => s.key === "result"),
  ];

  function rowsFor(i: number, s: Step) {
    const v = amounts[i];
    if (!s.editable || v === undefined) return s.rows;
    const ore = parseKr(v);
    if (ore === null) return null;
    // Två rader: beloppet behåller tecknet från mallen.
    return s.rows.map((r) => ({ ...r, amount: Math.sign(r.amount) * Math.abs(ore) }));
  }

  async function book(i: number, s: Step) {
    const rows = rowsFor(i, s);
    if (!rows) return setError("Ange ett belopp i kronor");
    if (rows.every((r) => r.amount === 0)) return setError("Beloppet är 0. Hoppa över steget om ingen periodisering behövs.");
    setBusy(i);
    setError("");
    try {
      const r = await post<{ series: string; number: number }>(`${base}/vouchers`, { date: s.date, text: s.text, rows: rows.map(({ account, amount }) => ({ account, amount })) });
      onPosted(`${s.title} är bokförd som ${r.series}${r.number}.`);
      setAmounts({});
      setReload((n) => n + 1);
    } catch (e: any) {
      setError(e instanceof ApiError ? e.body?.errors?.join(" ") ?? e.message : e.message);
    }
    setBusy(null);
  }

  async function save() {
    setSaveMsg("");
    setError("");
    try {
      const inputs = Object.fromEntries(Object.entries(form).filter(([, v]) => v.trim() !== "").map(([k, v]) => [k, Number(v.replace(/\s/g, ""))]));
      await api(`${base}/ne`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ inputs, contact }) });
      setSaveMsg("Sparat.");
      setReload((n) => n + 1);
    } catch (e: any) {
      setError(e.message);
    }
  }

  async function saveFiled() {
    setFiledMsg("");
    setError("");
    try {
      const put = (y: number, R48: string, R43: string) =>
        api(`/companies/${companyId}/filed-returns/${y}`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ R48, R43 }) });
      await put(data!.filed.prevTaxYear, filed.prevR48, filed.prevR43);
      await put(data!.filed.taxYear, filed.curR48, filed.curR43);
      setFiledMsg("Sparat.");
      setReload((n) => n + 1);
    } catch (e: any) {
      setError(e instanceof ApiError ? e.body?.errors?.join(" ") ?? e.message : e.message);
    }
  }

  const sourceHint = (field: "R24" | "R40", from: "R48" | "R43") => {
    const s = data.defaultsSource[field];
    if (s === "filed") return `Förval: ${from} från din inlämnade NE för ${data.filed.prevTaxYear}.`;
    if (s === "app") return `Förval: ${from} i appens NE för ${data.filed.prevTaxYear}. Ange det du lämnade in under Inlämnade deklarationer om det skiljer sig.`;
    return `Inget förra år i appen. Ange förra årets ${from} under Inlämnade deklarationer.`;
  };
  const hints: Partial<Record<NeInput, string>> = { ...HINTS, R24: sourceHint("R24", "R48"), R40: sourceHint("R40", "R43") };
  const filedDirty = JSON.stringify(filed) !== JSON.stringify(filedForm(data));

  const f = data.ne.fields;
  const shownB = NE_BALANCE.filter((k) => showAll || f[k] !== 0 || k === "B10");
  const shownR = NE_RESULT.filter((k) => showAll || f[k] !== 0 || k === "R11");
  const dirty = NE_INPUTS.some((k) => (form[k] ?? "") !== (data.saved[k] !== undefined ? String(data.saved[k]) : "")) || JSON.stringify(contact) !== JSON.stringify(data.contact);

  return (
    <section className="closing">
      <h2>Årsbokslut {data.start.slice(0, 4)}</h2>
      <p className="muted small">
        Förenklat årsbokslut för enskild firma. Stegen nedan bygger på hur förra året stängdes. Gör dem uppifrån och ned; årets resultat bokas sist.
      </p>

      <ol className="closing-steps">
        {ordered.map((s, i) =>
          s === "vat" ? (
            <li key="vat" className={data.vat.done ? "done" : ""}>
              <div className="row">
                <strong>Momsredovisning</strong>
                {data.vat.done ? <span className="ok small">✓ {data.vat.done.ref} {data.vat.done.text}</span> : <button className="small-button" onClick={onGoVat}>Gå till Moms</button>}
              </div>
              {!data.vat.done && <p className="muted small">Årets moms förs över till 2650 innan resultatet bokas.</p>}
            </li>
          ) : (
            <li key={i} className={s.done ? "done" : ""}>
              <div className="row">
                <strong>{s.title}</strong>
                {s.done && <span className="ok small">✓ {s.done.ref ? `${s.done.ref} ${s.done.text}` : s.done.text}</span>}
              </div>
              {!s.done && (
                <>
                  <p className="muted small">{s.explanation}</p>
                  <table className="vouchers">
                    <thead><tr><th>Konto</th><th>Namn</th><th className="num">Debet</th><th className="num">Kredit</th></tr></thead>
                    <tbody>
                      {(rowsFor(i, s) ?? s.rows).map((r) => (
                        <tr key={r.account}><td>{r.account}</td><td>{r.name}</td><td className="num">{r.amount > 0 ? sek(r.amount) : ""}</td><td className="num">{r.amount < 0 ? sek(-r.amount) : ""}</td></tr>
                      ))}
                    </tbody>
                  </table>
                  <div className="row">
                    {s.editable && (
                      <label>
                        Belopp
                        <input className="num" style={{ width: "9em" }} value={amounts[i] ?? sek(Math.abs(s.rows[0]?.amount ?? 0))} onChange={(e) => setAmounts({ ...amounts, [i]: e.target.value })} />
                      </label>
                    )}
                    <span className="muted small">{s.date} · "{s.text}"</span>
                    <button className="primary small-button" disabled={busy !== null || data.locked} onClick={() => book(i, s)}>{busy === i ? "Bokför …" : "Bokför"}</button>
                  </div>
                </>
              )}
            </li>
          ),
        )}
      </ol>
      {data.locked && <p className="muted small">Räkenskapsåret är låst. Lås upp det för att bokföra.</p>}
      {error && <p className="error">{error}</p>}

      <h3>NE-bilaga</h3>
      {data.ne.warnings.length > 0 && <ul className="warning">{data.ne.warnings.map((w) => <li key={w}>{w}</li>)}</ul>}
      <div className="ne-pages">
        <div>
          <h4>Balansräkning</h4>
          <table className="vat-boxes">
            <tbody>
              {shownB.map((k) => (
                <tr key={k}><td>{k}</td><td>{NE_NAMES[k]}</td><td className="num">{kr(f[k])}</td></tr>
              ))}
            </tbody>
          </table>
        </div>
        <div>
          <h4>Resultaträkning</h4>
          <table className="vat-boxes">
            <tbody>
              {shownR.map((k) => (
                <tr key={k} className={k === "R11" ? "total" : ""}><td>{k}</td><td>{NE_NAMES[k]}</td><td className="num">{kr(f[k])}</td></tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
      <p className="small">
        <button className="link" onClick={() => setShowAll(!showAll)}>{showAll ? "Visa bara rutor med belopp" : "Visa alla rutor"}</button>
        {" · "}
        <button className="link" onClick={() => setShowAccounts(!showAccounts)}>{showAccounts ? "Dölj konton" : "Visa vilka konton som ingår"}</button>
      </p>
      <p className="muted small">Belopp i hela kronor, avrundade per ruta. Eget kapital (B10) är tillgångar minus skulder och tar med årets resultat.</p>
      {showAccounts && (
        <table className="vouchers">
          <thead><tr><th>Konto</th><th>Namn</th><th>Ruta</th><th className="num">Saldo</th></tr></thead>
          <tbody>
            {data.ne.accounts.map((a) => (
              <tr key={a.account}><td>{a.account}</td><td>{a.name}</td><td>{a.field ?? "–"}</td><td className="num">{sek(a.amount)}</td></tr>
            ))}
          </tbody>
        </table>
      )}

      <h4>Skattemässiga justeringar (sida 2)</h4>
      <table className="vat-boxes ne-adjust">
        <tbody>
          {SIDA2.map(({ id, calc, sign }) => (
            <tr key={id} className={calc ? "total" : ""}>
              <td>{id}</td>
              <td>
                {NE_NAMES[id]}
                {!calc && hints[id as NeInput] && <div className="muted small">{hints[id as NeInput]}</div>}
              </td>
              <td className="num">{sign ?? ""}</td>
              <td className="num" style={{ width: "9em" }}>
                {calc ? (
                  kr(f[id])
                ) : (
                  <input
                    className="num"
                    inputMode="numeric"
                    aria-label={id}
                    placeholder={String(f[id])}
                    value={form[id] ?? ""}
                    disabled={data.locked}
                    onChange={(e) => setForm({ ...form, [id]: e.target.value })}
                  />
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="muted small">
        Tomma fält räknas som förvalet i grått. Rader som inte finns här (t.ex. R17–R23 och R44–R46) fyller du i direkt i e-tjänsten om de behövs.
      </p>

      <h4>Inlämnade deklarationer</h4>
      <p className="muted small">
        Skriv in beloppen från de NE-bilagor du faktiskt har lämnat in. Nästa års R24 och R40 utgår då från dem i stället för från appens egen
        uträkning. Beloppen sparas per år och kan ändras när som helst.
      </p>
      <table className="vat-boxes ne-adjust">
        <thead><tr><th>År</th><th className="num">R48 Underskott</th><th className="num">R43 Avdrag egenavgifter</th></tr></thead>
        <tbody>
          {([["prev", data.filed.prevTaxYear], ["cur", data.filed.taxYear]] as const).map(([k, y]) => (
            <tr key={k}>
              <td>{y}{k === "prev" ? " (förra året)" : ""}</td>
              {(["R48", "R43"] as const).map((r) => {
                const key = `${k}${r}` as keyof FiledForm;
                return (
                  <td key={r} className="num" style={{ width: "10em" }}>
                    <input className="num" inputMode="numeric" aria-label={`${r} inlämnad ${y}`} value={filed[key]} onChange={(e) => setFiled({ ...filed, [key]: e.target.value })} />
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
      <p className="row">
        <button disabled={!filedDirty} onClick={saveFiled}>Spara inlämnade belopp</button>
        {filedMsg && <span className="ok small">{filedMsg}</span>}
        <span className="muted small">Tomt fält betyder att appens uträkning används.</span>
      </p>

      <h4>Uppgifter för filen</h4>
      <div className="fields">
        <label>Namn<input value={contact.name ?? ""} onChange={(e) => setContact({ ...contact, name: e.target.value })} /></label>
        <label>Adress<input value={contact.address ?? ""} onChange={(e) => setContact({ ...contact, address: e.target.value })} /></label>
        <label>Postnummer<input value={contact.postalCode ?? ""} inputMode="numeric" onChange={(e) => setContact({ ...contact, postalCode: e.target.value })} /></label>
        <label>Postort<input value={contact.city ?? ""} onChange={(e) => setContact({ ...contact, city: e.target.value })} /></label>
      </div>
      <p className="row">
        <button className="primary" disabled={!dirty || data.locked} onClick={save}>Spara</button>
        {saveMsg && <span className="ok small">{saveMsg}</span>}
        {data.savedAt && <span className="muted small">Senast sparat {data.savedAt}</span>}
      </p>

      <h3>Deklarera</h3>
      <div className={`vat-result ${f.R47 > 0 ? "pay" : "refund"}`}>
        <span className="small">{f.R47 > 0 ? "Överskott, förs till INK1 punkt 10.1" : "Underskott, förs till INK1 punkt 10.2"}</span>
        <strong>{kr(f.R47 || f.R48)} kr</strong>
      </div>
      <p className="row">
        <a className="button small-button" href={`/api${base}/sru/INFO.SRU`}>Ladda ner INFO.SRU</a>
        <a className="button small-button" href={`/api${base}/sru/BLANKETTER.SRU`}>Ladda ner BLANKETTER.SRU</a>
      </p>
      <p className="muted small">
        Blankett {data.form} för {data.orgNr}. Spara ändringar innan du laddar ner. Logga in på skatteverket.se, öppna e-tjänsten Filöverföring och ladda upp båda filerna
        tillsammans. Där kontrolleras filerna, och du granskar NE-bilagan i Inkomstdeklaration 1 innan du skriver under. Fältkoderna följer
        Skatteverkets fältförteckning för NE (2025P4 och 2026P4).
      </p>
    </section>
  );
}
