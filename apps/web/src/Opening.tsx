import { useEffect, useState } from "react";
import { api, ApiError, parseKr, post, sek, type Year } from "./api";

interface Row { account: string; name: string; amount: number }
interface Source { year: string; ref: string; date: string; text: string }
interface Step {
  key: "equity_reset" | "accrual_reversal";
  title: string;
  explanation: string;
  date: string;
  text: string;
  rows: Row[];
  status: "todo" | "partial" | "done";
  done: { ref: string; text: string }[];
  sources: Source[];
}
interface OpeningData {
  start: string;
  end: string;
  locked: boolean;
  previous: { start: string; end: string; locked: boolean; unbookedResult: number; resultBooked: boolean } | null;
  ibDiffs: { account: string; name: string; expected: number; actual: number }[];
  ibAccounts: number;
  steps: Step[];
}

/** Ett förslag som användaren kan ändra innan det bokförs. Belopp som text i kronor, debet positivt. */
interface Draft { selected: boolean; date: string; text: string; lines: { account: string; debet: string; kredit: string }[] }

const toDraft = (s: Step): Draft => ({
  selected: s.status !== "done" && s.rows.every((r) => r.account),
  date: s.date,
  text: s.text,
  lines: s.rows.map((r) => ({ account: r.account, debet: r.amount > 0 ? sek(r.amount) : "", kredit: r.amount < 0 ? sek(-r.amount) : "" })),
});

function draftRows(d: Draft) {
  const rows = d.lines.map((l) => {
    const de = l.debet.trim() ? parseKr(l.debet) : 0;
    const kr = l.kredit.trim() ? parseKr(l.kredit) : 0;
    return { account: l.account.trim(), amount: de === null || kr === null ? NaN : de - kr };
  });
  const ok = rows.length >= 2 && rows.every((r) => /^\d{4}$/.test(r.account) && Number.isInteger(r.amount) && r.amount !== 0);
  const diff = rows.reduce((s, r) => s + (Number.isInteger(r.amount) ? r.amount : 0), 0);
  return { rows, ok: ok && diff === 0, diff };
}

/**
 * Årsöppning: kontroll av ingående balanser mot förra årets bokslut och förslag på årets första
 * verifikationer (nollställning av eget kapital, återföring av periodiseringar). Förslagen bygger
 * på hur tidigare år öppnades. De granskas och kan ändras innan de bokförs.
 */
export function Opening({ companyId, year, onPosted, onGoYear }: { companyId: string; year: Year; onPosted: (msg: string) => void; onGoYear: (start: string) => void }) {
  const [data, setData] = useState<OpeningData | null>(null);
  const [drafts, setDrafts] = useState<Draft[]>([]);
  const [error, setError] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [reload, setReload] = useState(0);
  const base = `/companies/${companyId}/years/${year.id}/opening`;

  useEffect(() => {
    api<OpeningData>(base).then(
      (d) => {
        setData(d);
        setDrafts(d.steps.map(toDraft));
      },
      (e) => setError([e.message]),
    );
  }, [base, reload]);

  if (!data) return error.length ? <p className="error">{error[0]}</p> : <p className="muted">Hämtar förra årets bokslut …</p>;

  const prevYear = data.previous?.start.slice(0, 4);
  const set = (i: number, patch: Partial<Draft>) => setDrafts(drafts.map((d, j) => (j === i ? { ...d, ...patch } : d)));
  const setLine = (i: number, k: number, patch: Partial<Draft["lines"][number]>) =>
    set(i, { lines: drafts[i]!.lines.map((l, j) => (j === k ? { ...l, ...patch } : l)) });
  const chosen = drafts.map((d, i) => ({ d, i, r: draftRows(d) })).filter((x) => x.d.selected && data.steps[x.i]!.status !== "done");
  const canBook = chosen.length > 0 && chosen.every((x) => x.r.ok && x.d.text.trim()) && !data.locked;

  async function updateIb() {
    setBusy(true);
    setError([]);
    try {
      const r = await post<{ changed: number }>(`${base}/ib`);
      onPosted(`Ingående balanser uppdaterade för ${r.changed} konton från ${prevYear}.`);
      setReload((n) => n + 1);
    } catch (e: any) {
      setError(e instanceof ApiError ? e.body?.errors ?? [e.message] : [e.message]);
    }
    setBusy(false);
  }

  async function book() {
    setBusy(true);
    setError([]);
    try {
      const r = await post<{ refs: string[] }>(base, { vouchers: chosen.map(({ d, r }) => ({ date: d.date, text: d.text, rows: r.rows })) });
      onPosted(`Årsöppningen är bokförd: ${r.refs.join(", ")}.`);
      setReload((n) => n + 1);
    } catch (e: any) {
      setError(e instanceof ApiError ? e.body?.errors ?? [e.message] : [e.message]);
    }
    setBusy(false);
  }

  const allDone = data.steps.length > 0 && data.steps.every((s) => s.status === "done");

  return (
    <section className="closing opening">
      <h2>Årsöppning {data.start.slice(0, 4)}</h2>
      <p className="muted small">
        Årets första verifikationer, utifrån bokslutet {prevYear ?? "förra året"} och hur tidigare år har öppnats. Granska förslagen, ändra vid behov och bokför.
      </p>

      <h3>Ingående balanser</h3>
      {!data.previous ? (
        <p className="muted small">Det finns inget föregående år i appen. Ingående balanser för {data.ibAccounts} konton kommer från importen.</p>
      ) : (
        <>
          {data.previous.unbookedResult !== 0 && !data.previous.resultBooked && (
            <p className="warning small">
              Bokslutet {prevYear} är inte klart: årets resultat ({data.previous.unbookedResult > 0 ? "vinst" : "förlust"} {sek(Math.abs(data.previous.unbookedResult))} kr) är inte bokfört mot eget kapital. Gör klart{" "}
              <button className="link" onClick={() => onGoYear(data.previous!.start)}>bokslutet {prevYear}</button> och uppdatera sedan ingående balanser här.
            </p>
          )}
          {data.previous.unbookedResult !== 0 && data.previous.resultBooked && Math.abs(data.previous.unbookedResult) < 100 && (
            <p className="muted small">
              Notering: utgående balanser {prevYear} skiljer sig med {sek(Math.abs(data.previous.unbookedResult))} kr (öresdifferens mellan bokfört resultat på 8999 och resultatkontona).
            </p>
          )}
          {data.previous.unbookedResult !== 0 && data.previous.resultBooked && Math.abs(data.previous.unbookedResult) >= 100 && (
            <p className="warning small">
              Utgående balanser {prevYear} går inte jämnt ut: tillgångar och skulder plus eget kapital skiljer sig med {sek(Math.abs(data.previous.unbookedResult))} kr. Det bokförda resultatet
              (8999) stämmer inte med resultatkontona. Se{" "}
              <button className="link" onClick={() => onGoYear(data.previous!.start)}>bokslutet {prevYear}</button>.
            </p>
          )}
          {data.ibDiffs.length === 0 ? (
            <p className="ok small">✓ Ingående balanser är desamma som utgående balanser {prevYear} ({data.ibAccounts} konton).</p>
          ) : (
            <>
              <p className="warning small">{prevYear} har ändrats efter att året skapades. Dessa konton skiljer sig från förra årets utgående balans:</p>
              <table className="vouchers">
                <thead><tr><th>Konto</th><th>Namn</th><th className="num">IB nu</th><th className="num">UB {prevYear}</th></tr></thead>
                <tbody>
                  {data.ibDiffs.map((d) => (
                    <tr key={d.account}><td>{d.account}</td><td>{d.name}</td><td className="num">{sek(d.actual)}</td><td className="num">{sek(d.expected)}</td></tr>
                  ))}
                </tbody>
              </table>
              <p className="row">
                <button className="primary small-button" disabled={busy || data.locked} onClick={updateIb}>Uppdatera ingående balanser</button>
                <span className="muted small">Ändringen sparas i behandlingshistoriken. Förslagen nedan räknas om efteråt.</span>
              </p>
            </>
          )}
        </>
      )}

      <h3>Verifikationer vid årets början</h3>
      {data.steps.length === 0 && <p className="muted small">Inget att bokföra: inga saldon på eget kapitals underkonton eller periodiseringskonton.</p>}
      {allDone && <p className="ok small">✓ Årsöppningen är bokförd.</p>}
      <ol className="closing-steps">
        {data.steps.map((s, i) => {
          const d = drafts[i]!;
          const r = draftRows(d);
          return (
            <li key={i} className={s.status === "done" ? "done" : ""}>
              <div className="row">
                <label className="pick">
                  {s.status !== "done" && <input type="checkbox" checked={d.selected} onChange={(e) => set(i, { selected: e.target.checked })} />}
                  <strong>{s.title}</strong>
                </label>
                {s.done.length > 0 && (
                  <span className={s.status === "done" ? "ok small" : "muted small"}>
                    {s.status === "done" ? "✓ " : "Bokfört: "}
                    {s.done.map((x) => `${x.ref} ${x.text}`).join(", ")}
                  </span>
                )}
              </div>
              {s.status !== "done" && (
                <>
                  <p className="muted small">{s.explanation}</p>
                  {s.sources.length > 0 && (
                    <p className="muted small">
                      Mönster: {s.sources.map((x) => `${x.year} ${x.ref} ${x.date} "${x.text}"`).join(", ")}
                    </p>
                  )}
                  <div className="grid2">
                    <label>Datum<input type="date" value={d.date} min={data.start} max={data.end} onChange={(e) => set(i, { date: e.target.value })} /></label>
                    <label>Text<input value={d.text} maxLength={200} onChange={(e) => set(i, { text: e.target.value })} /></label>
                  </div>
                  <table className="rows">
                    <thead><tr><th>Konto</th><th>Namn</th><th className="num">Debet</th><th className="num">Kredit</th></tr></thead>
                    <tbody>
                      {d.lines.map((l, k) => (
                        <tr key={k}>
                          <td><input inputMode="numeric" value={l.account} placeholder="Konto" aria-label={`Konto rad ${k + 1}`} onChange={(e) => setLine(i, k, { account: e.target.value.replace(/\D/g, "").slice(0, 4) })} /></td>
                          <td className="small">{l.account === s.rows[k]?.account ? s.rows[k]?.name : ""}</td>
                          <td><input className="num" inputMode="decimal" value={l.debet} aria-label={`Debet rad ${k + 1}`} onChange={(e) => setLine(i, k, { debet: e.target.value, kredit: "" })} /></td>
                          <td><input className="num" inputMode="decimal" value={l.kredit} aria-label={`Kredit rad ${k + 1}`} onChange={(e) => setLine(i, k, { kredit: e.target.value, debet: "" })} /></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  {!r.ok && <p className="warning small">{r.diff !== 0 ? `Skillnad ${sek(Math.abs(r.diff))} kr mellan debet och kredit.` : "Fyll i konto och belopp på alla rader."}</p>}
                </>
              )}
            </li>
          );
        })}
      </ol>
      {error.length > 0 && <ul className="error">{error.map((e, i) => <li key={i}>{e}</li>)}</ul>}
      {data.locked && <p className="muted small">Räkenskapsåret är låst. Lås upp det för att bokföra.</p>}
      {!allDone && data.steps.length > 0 && (
        <p className="row">
          <button className="primary" disabled={!canBook || busy} onClick={book}>{busy ? "Bokför …" : `Bokför valda (${chosen.length})`}</button>
          <span className="muted small">Verifikationerna får nästa lediga nummer i serie V. En bokförd verifikation rättas med annullering.</span>
        </p>
      )}
    </section>
  );
}
