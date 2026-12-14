import { useEffect, useMemo, useState } from "react";
import { VAT_BOXES } from "@aa/core";
import { api, post, sek, type Year } from "./api";

interface VatData {
  from: string;
  to: string;
  period: string;
  periodText: string;
  boxes: Record<string, number>;
  exact: Record<string, number>;
  names: Record<string, string>;
  accounts: { account: string; name: string; box: string; amount: number }[];
  settled: { id: string; ref: string; date: string; text: string }[];
  unsettled: { account: string; amount: number }[];
  preview: { account: string; name: string; amount: number }[];
  locked: boolean;
}

const MONTHS = ["jan", "feb", "mar", "apr", "maj", "jun", "jul", "aug", "sep", "okt", "nov", "dec"];
const lastDay = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);

/** Perioder att välja: helår, kvartal och månader inom räkenskapsåret. */
function periods(year: Year) {
  const out = [{ label: "Helår", from: year.start_date, to: year.end_date }];
  const y = Number(year.start_date.slice(0, 4));
  if (year.start_date.endsWith("-01-01") && year.end_date === `${y}-12-31`) {
    for (let q = 0; q < 4; q++) out.push({ label: `Kvartal ${q + 1}`, from: `${y}-${String(q * 3 + 1).padStart(2, "0")}-01`, to: lastDay(y, q * 3 + 3) });
    for (let m = 0; m < 12; m++) out.push({ label: `${MONTHS[m]} ${y}`, from: `${y}-${String(m + 1).padStart(2, "0")}-01`, to: lastDay(y, m + 1) });
  }
  return out;
}

const kr = (n: number) => String(Math.abs(n)).replace(/\B(?=(\d{3})+(?!\d))/g, " ");

/** Momsrapport: rutorna i momsdeklarationen, kontona bakom, bokföring av momsredovisningen och fil till Skatteverket. */
export function Vat({ companyId, year, onPosted }: { companyId: string; year: Year; onPosted: (msg: string) => void }) {
  const options = useMemo(() => periods(year), [year]);
  const [sel, setSel] = useState(0);
  const [data, setData] = useState<VatData | null>(null);
  const [all, setAll] = useState(false);
  const [showAccounts, setShowAccounts] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [reload, setReload] = useState(0);
  const p = options[sel] ?? options[0]!;
  const q = `from=${p.from}&to=${p.to}`;

  useEffect(() => {
    setData(null);
    setError("");
    api<VatData>(`/companies/${companyId}/years/${year.id}/vat?${q}`).then(setData, (e) => setError(e.message));
  }, [companyId, year.id, q, reload]);

  if (error && !data) return <p className="error">{error}</p>;
  if (!data) return <p className="muted">Räknar fram momsen …</p>;

  const tax = data.boxes["49"]!;
  const shown = VAT_BOXES.filter((b) => all || b === "49" || b === "48" || data.boxes[b] !== 0);

  async function settle() {
    setBusy(true);
    setError("");
    try {
      const r = await post<{ series: string; number: number }>(`/companies/${companyId}/years/${year.id}/vat/settle?${q}`, {});
      onPosted(`Momsredovisningen för ${data!.periodText} är bokförd som ${r.series}${r.number}.`);
      setReload((n) => n + 1);
    } catch (e: any) {
      setError(e.body?.errors?.join(" ") ?? e.message);
    }
    setBusy(false);
  }

  return (
    <section className="vat">
      <div className="row">
        <h2>Momsrapport</h2>
        <select value={sel} onChange={(e) => setSel(Number(e.target.value))} aria-label="Period">
          {options.map((o, i) => <option key={i} value={i}>{o.label}</option>)}
        </select>
        <span className="muted small">{data.from} – {data.to}</span>
      </div>

      <div className={`vat-result ${tax > 0 ? "pay" : tax < 0 ? "refund" : ""}`}>
        <span className="small">{tax > 0 ? "Moms att betala" : tax < 0 ? "Moms att få tillbaka" : "Ingen moms att betala eller få tillbaka"}</span>
        <strong>{kr(tax)} kr</strong>
      </div>

      <table className="vat-boxes">
        <thead><tr><th>Ruta</th><th>Beskrivning</th><th className="num">Kronor</th></tr></thead>
        <tbody>
          {shown.map((b) => (
            <tr key={b} className={b === "49" ? "total" : ""}>
              <td>{b}</td>
              <td>{data.names[b]}</td>
              <td className="num">{data.boxes[b]}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="small">
        <button className="link" onClick={() => setAll(!all)}>{all ? "Visa bara rutor med belopp" : "Visa alla rutor"}</button>
        {" · "}
        <button className="link" onClick={() => setShowAccounts(!showAccounts)}>{showAccounts ? "Dölj konton" : "Visa vilka konton som ingår"}</button>
      </p>
      <p className="muted small">Ören stryks i varje ruta, som Skatteverket kräver. Ruta 49 räknas från de strukna beloppen.</p>

      {showAccounts && (
        <table className="vouchers">
          <thead><tr><th>Konto</th><th>Namn</th><th>Ruta</th><th className="num">Saldo</th></tr></thead>
          <tbody>
            {data.accounts.map((a) => (
              <tr key={a.account}><td>{a.account}</td><td>{a.name}</td><td>{a.box}</td><td className="num">{sek(a.amount)}</td></tr>
            ))}
          </tbody>
        </table>
      )}

      <h3>Bokföring</h3>
      {data.settled.length > 0 ? (
        <>
          <p className="ok">Momsen för perioden är bokförd i {data.settled.map((s) => `${s.ref} (${s.date})`).join(", ")}.</p>
          {data.unsettled.length > 0 && (
            <p className="warning">
              ⚠ Efter momsredovisningen har det bokförts moms som inte är redovisad
              ({data.unsettled.map((u) => `${u.account}: ${sek(u.amount)} kr`).join(", ")}).
              Rutorna ovan visar momsen med dessa verifikationer. Annullera {data.settled.at(-1)!.ref} under Verifikationer och bokför momsredovisningen igen,
              och rätta deklarationen hos Skatteverket om den redan är inskickad.
            </p>
          )}
        </>
      ) : data.preview.length < 2 ? (
        <p className="muted">Det finns ingen moms att redovisa för perioden.</p>
      ) : (
        <>
          <p className="small">
            När deklarationen är klar förs momsen över till {tax > 0 ? "2650 Redovisningskonto för moms" : data.preview.find((r) => r.amount > 0 && ["1650", "2650"].includes(r.account))?.account === "1650" ? "1650 Momsfordran" : "2650 Redovisningskonto för moms"}.
            Verifikationen dateras {data.to}:
          </p>
          <table className="vouchers">
            <thead><tr><th>Konto</th><th>Namn</th><th className="num">Debet</th><th className="num">Kredit</th></tr></thead>
            <tbody>
              {data.preview.map((r) => (
                <tr key={r.account}><td>{r.account}</td><td>{r.name}</td><td className="num">{r.amount > 0 ? sek(r.amount) : ""}</td><td className="num">{r.amount < 0 ? sek(-r.amount) : ""}</td></tr>
              ))}
            </tbody>
          </table>
          <button className="primary" disabled={busy || data.locked} onClick={settle}>{busy ? "Bokför …" : "Bokför momsredovisning"}</button>
          {data.locked && <span className="muted small"> Räkenskapsåret är låst.</span>}
        </>
      )}
      {error && <p className="error">{error}</p>}

      <h3>Deklarera</h3>
      <p className="small">
        <a className="button small-button" href={`/api/companies/${companyId}/years/${year.id}/vat.xml?${q}`}>Ladda ner fil till Skatteverket</a>
      </p>
      <p className="muted small">
        Logga in på skatteverket.se, öppna e-tjänsten Momsdeklaration och välj att lämna deklarationen via fil. Kontrollera rutorna där innan du skriver under.
        Perioden i filen är {data.period}.
      </p>
    </section>
  );
}
