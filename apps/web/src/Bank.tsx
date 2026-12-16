import { useCallback, useEffect, useState } from "react";
import { api, ApiError, post, sek, type Attachment, type Year } from "./api";
import { AttachmentViewer } from "./AttachmentViewer";
import { NewVoucher, type Prefill } from "./NewVoucher";

type Status = "open" | "matched" | "posted" | "ignored";
interface Row { account: string; amount: number }
interface Source { title: string; url: string }
interface Suggestion { level: "history" | "rule" | "ai" | "template"; text: string; based_on: string | null; rows: Row[]; note: string; warnings: string[]; sources: Source[] }
interface Candidate { id: string; ref: string; date: string; text: string }
interface Doc { id: string; attachment_id: string; interpreted: boolean; date: string | null; supplier: string | null; description: string | null; total_ore: number; file_name: string; content_type: string; text: string; rows: Row[]; sources: Source[] }
interface Tx {
  id: string; date: string; tx_date: string | null; text: string; reference: string | null; amount_ore: number; balance_ore: number | null;
  status: Status; voucher_ref: string | null; note: string | null;
  candidates?: Candidate[]; documents?: Doc[]; suggestion: Suggestion | null;
}
interface Overview {
  accounts: { number: string; name: string }[];
  account: string;
  counts: Partial<Record<Status, number>>;
  imports: { id: string; file_name: string; period_from: string; period_to: string; tx_count: number; new_count: number; created_at: string }[];
  balance: { date: string; bank: number; books: number | null } | null;
  ai: boolean;
  uninterpreted: { id: string; file_name: string; interpret_status: string; interpret_error: string | null }[];
}
interface ImportResult { ok: boolean; message?: string; from: string; to: string; total: number; added: number; duplicates: number; matched: number; warnings: string[]; bankAccount: string | null; columns: Record<string, string> | null }

const STATUS: Record<Status, string> = { open: "Att stämma av", matched: "Kopplade", posted: "Bokförda härifrån", ignored: "Hanterade" };
const LEVEL: Record<Suggestion["level"], string> = { history: "Från din historik", rule: "Regel för bankhändelser", template: "Händelsemall (Claude valde)", ai: "Claudes förslag" };

/**
 * Bankimport och avstämning: läs in kontoutdrag och se till att varje post på bankkontot
 * finns i bokföringen, antingen som en befintlig verifikation, ett underlag i kön eller en ny verifikation.
 */
export function Bank({ companyId, years, onPosted }: { companyId: string; years: Year[]; onPosted: () => void }) {
  const [account, setAccount] = useState<string | undefined>();
  const [ov, setOv] = useState<Overview | null>(null);
  const [status, setStatus] = useState<Status>("open");
  const [txs, setTxs] = useState<Tx[] | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [result, setResult] = useState<ImportResult | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");

  const load = useCallback(async () => {
    const o = await api<Overview>(`/companies/${companyId}/bank${account ? `?account=${account}` : ""}`);
    setOv(o);
    if (!account) setAccount(o.account);
    setTxs(await api<Tx[]>(`/companies/${companyId}/bank/transactions?account=${o.account}&status=${status}`));
  }, [companyId, account, status]);
  useEffect(() => {
    setTxs(null);
    load().catch((e) => setError(e.message));
  }, [load]);

  async function upload(file: File) {
    setError("");
    setResult(null);
    setBusy(`Läser in ${file.name} …`);
    try {
      const r = await api<ImportResult>(`/companies/${companyId}/bank/import?name=${encodeURIComponent(file.name)}&account=${ov?.account ?? "1930"}`, {
        method: "POST", headers: { "Content-Type": "application/octet-stream" }, body: file,
      });
      setResult(r);
      setStatus("open");
      await load();
    } catch (e: any) {
      setError(e instanceof ApiError ? e.body?.message ?? e.message : e.message);
    }
    setBusy("");
  }

  /** Tolkar underlag i kön med Claude, ett i taget, och läser sedan om bankposterna så att de kan matchas. */
  async function interpretAll(ids: string[]) {
    setError("");
    let failed = 0;
    for (const [i, id] of ids.entries()) {
      setBusy(`Claude läser underlag ${i + 1} av ${ids.length} … (brukar ta 10–30 sekunder per underlag)`);
      const r = await post<{ ok: boolean }>(`/companies/${companyId}/inbox/${id}/interpret`).catch(() => ({ ok: false }));
      if (!r.ok) failed++;
    }
    setBusy("");
    if (failed) setError(`${failed} underlag kunde inte tolkas. Öppna dem i fliken Att bokföra och fyll i uppgifterna själv.`);
    await load();
    onPosted();
  }

  const done = async (msg?: string) => {
    if (msg) setResult(null);
    setOpenId(null);
    await load();
    onPosted();
  };

  if (!ov) return <p className="muted">{error || "Laddar …"}</p>;
  const name = ov.accounts.find((a) => a.number === ov.account)?.name ?? "";
  const diff = ov.balance && ov.balance.books != null ? ov.balance.bank - ov.balance.books : null;

  return (
    <section className="bank">
      <div className="row">
        {ov.accounts.length > 1 ? (
          <label>Bankkonto
            <select value={ov.account} onChange={(e) => { setAccount(e.target.value); setOpenId(null); }}>
              {ov.accounts.map((a) => <option key={a.number} value={a.number}>{a.number} {a.name}</option>)}
            </select>
          </label>
        ) : <strong>{ov.account} {name}</strong>}
        <span className="spacer" />
        <label className="button primary">
          Läs in kontoutdrag
          <input type="file" hidden accept=".csv,.txt,.tsv,.xlsx,.xls,.xml,.html,.htm,text/csv,application/xml" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) upload(f); }} />
        </label>
      </div>
      <p className="muted small">
        Exportera kontohändelserna från internetbanken (Excel, CSV eller camt.053) och läs in filen här. Poster som redan finns läses inte in två gånger,
        och poster som entydigt motsvarar en bokförd verifikation kopplas direkt.
      </p>
      {busy && <p className="muted">{busy}</p>}
      {error && <p className="error">{error}</p>}
      {result && (
        <div className="notice" onClick={() => setResult(null)}>
          {result.total} poster {result.from} – {result.to}{result.bankAccount ? ` (konto ${result.bankAccount})` : ""}: {result.added} nya
          {result.duplicates > 0 && `, ${result.duplicates} fanns redan`}
          {result.matched > 0 && `. ${result.matched} kopplades till befintliga verifikationer`}.
          {result.columns && <div className="small muted">Kolumner: {Object.entries(result.columns).map(([k, v]) => `${v}`).join(", ")}</div>}
        </div>
      )}
      {result?.warnings.map((w, i) => <p key={i} className="warning small">⚠ {w}</p>)}

      {ov.balance && (
        <p className={`small ${diff === 0 ? "ok" : "warning"}`}>
          Saldo enligt banken {ov.balance.date}: {sek(ov.balance.bank)} kr.{" "}
          {ov.balance.books == null ? "Det finns inget räkenskapsår för datumet i bokföringen."
            : diff === 0 ? `Bokfört saldo samma dag: ${sek(ov.balance.books)} kr. Det stämmer.`
            : `Bokfört saldo samma dag: ${sek(ov.balance.books)} kr. Skillnad ${sek(diff!)} kr${ov.counts.open ? ", stäm av posterna nedan" : ""}.`}
        </p>
      )}

      {ov.uninterpreted.length > 0 && (
        <div className="matches">
          <span className="small">
            {ov.uninterpreted.length === 1 ? "1 underlag" : `${ov.uninterpreted.length} underlag`} i kön är inte tolkade ({ov.uninterpreted.map((u) => u.file_name).join(", ")}).
            De saknar belopp och kan därför inte matchas mot bankposterna.
          </span>
          {ov.ai ? (
            <div className="row">
              <button className="small-button primary" disabled={!!busy} onClick={() => interpretAll(ov.uninterpreted.map((u) => u.id))}>Fråga Claude</button>
            </div>
          ) : <span className="muted small">Lägg in en API-nyckel för Claude (ANTHROPIC_API_KEY) eller fyll i beloppen i fliken Att bokföra.</span>}
        </div>
      )}

      <nav className="tabs">
        {(Object.keys(STATUS) as Status[]).map((s) => (
          <button key={s} className={s === status ? "active" : ""} onClick={() => { setStatus(s); setOpenId(null); }}>
            {STATUS[s]}{ov.counts[s] ? <span className="count">{ov.counts[s]}</span> : null}
          </button>
        ))}
      </nav>

      {!txs ? <p className="muted">Laddar …</p> : txs.length === 0 ? (
        <p className="muted">{status === "open" ? (ov.imports.length ? "Alla poster är avstämda." : "Inga kontoutdrag är inlästa ännu.") : "Inga poster."}</p>
      ) : (
        <table className="vouchers">
          <thead><tr><th>Datum</th><th>Text</th><th className="num">Belopp</th><th>{status === "open" ? "Förslag" : status === "ignored" ? "Anledning" : "Verifikation"}</th></tr></thead>
          <tbody>
            {txs.map((t) => [
              <tr key={t.id} className="clickable" onClick={() => setOpenId(openId === t.id ? null : t.id)}>
                <td className="nowrap">{t.date}{t.tx_date && <div className="muted small">köp {t.tx_date}</div>}</td>
                <td>{t.text}{t.reference && <div className="muted small">{t.reference}</div>}</td>
                <td className={`num ${t.amount_ore < 0 ? "" : "ok"}`}>{sek(t.amount_ore)}</td>
                <td className="small">
                  {status === "open" ? hint(t) : status === "ignored" ? <span className="muted">{t.note}</span> : t.voucher_ref}
                </td>
              </tr>,
              openId === t.id && (
                <tr key={t.id + "d"} className="detail">
                  <td colSpan={4}>
                    {status === "open"
                      ? <Reconcile companyId={companyId} tx={t} years={years} ai={ov.ai} account={ov.account} onDone={done} onSuggested={load} />
                      : status !== "posted" && <button className="small-button" onClick={() => post(`/companies/${companyId}/bank/transactions/${t.id}/reopen`).then(() => done())}>{status === "matched" ? "Ta bort kopplingen" : "Tillbaka till avstämning"}</button>}
                    {status === "posted" && <p className="muted small">Bokförd som {t.voucher_ref}. Fel rättas genom att verifikationen annulleras (Verifikationer), då kommer posten tillbaka hit.</p>}
                  </td>
                </tr>
              ),
            ])}
          </tbody>
        </table>
      )}
      {ov.imports.length > 0 && (
        <details className="small">
          <summary className="muted">Inlästa filer ({ov.imports.length})</summary>
          <ul>{ov.imports.map((i) => <li key={i.id}>{i.created_at.slice(0, 16)}: {i.file_name}, {i.period_from} – {i.period_to}, {i.tx_count} poster varav {i.new_count} nya</li>)}</ul>
        </details>
      )}
    </section>
  );
}

function hint(t: Tx) {
  if (t.candidates?.length) return <span>Bokförd? {t.candidates[0]!.ref}</span>;
  if (t.documents?.length) return <span>📎 {t.documents[0]!.supplier ?? t.documents[0]!.file_name}</span>;
  if (t.suggestion) return <span className="muted">{t.suggestion.level === "history" ? t.suggestion.note : t.suggestion.text}</span>;
  return <span className="muted">Inget förslag</span>;
}

const toPrefill = (date: string, text: string, rows: Row[]): Prefill => ({ date, text, rows: rows.map((r) => ({ account: r.account, amount_ore: r.amount })) });

/** Avstämning av en post: koppla, bokföra med underlag, bokföra förslaget eller markera som hanterad. */
function Reconcile({ companyId, tx, years, ai, account, onDone, onSuggested }: {
  companyId: string; tx: Tx; years: Year[]; ai: boolean; account: string; onDone: (msg?: string) => void; onSuggested: () => void;
}) {
  const [form, setForm] = useState<{ prefill: Prefill; inboxItemId?: string; heading: string } | null>(null);
  const [note, setNote] = useState("");
  const [error, setError] = useState("");
  const [asking, setAsking] = useState(false);
  const [view, setView] = useState<Attachment | null>(null);
  const year = years.find((y) => tx.date >= y.start_date && tx.date <= y.end_date);
  const s = tx.suggestion;
  const run = (fn: () => Promise<unknown>) => fn().catch((e: any) => setError(e.body?.errors?.join(" ") ?? e.message));

  if (form)
    return (
      <NewVoucher
        key={JSON.stringify(form)}
        companyId={companyId}
        year={year}
        prefill={form.prefill}
        heading={form.heading}
        allowAttachments={false}
        extraErrors={year ? [] : [`Det finns inget räkenskapsår för ${tx.date}. Skapa det först.`]}
        onCancel={() => setForm(null)}
        onDone={(msg) => onDone(msg)}
        onSubmit={async (v) => {
          const r = await post<{ series: string; number: number }>(`/companies/${companyId}/bank/transactions/${tx.id}/post`, { voucher: v, inboxItemId: form.inboxItemId ?? null });
          return `${r.series}${r.number} är bokförd.`;
        }}
      />
    );

  return (
    <div className="stack">
      {error && <p className="error small">{error}</p>}
      {tx.candidates && tx.candidates.length > 0 && (
        <div className="matches">
          <strong className="small">Redan bokförd? Verifikationer med samma belopp på {account}:</strong>
          {tx.candidates.map((c) => (
            <div key={c.id} className="row small">
              <span>{c.ref} {c.date} {c.text}</span>
              <button className="small-button primary" onClick={() => run(() => post(`/companies/${companyId}/bank/transactions/${tx.id}/match`, { voucherId: c.id }).then(() => onDone()))}>Koppla</button>
            </div>
          ))}
        </div>
      )}
      {tx.documents && tx.documents.length > 0 && (
        <div className="matches">
          <strong className="small">Underlag i kön med samma belopp:</strong>
          {tx.documents.map((d) => (
            <div key={d.id} className="row small">
              <span>📎 <button className="link" onClick={() => setView({ id: d.attachment_id, file_name: d.file_name, content_type: d.content_type })}>{d.supplier ?? d.file_name}</button> {d.date} {d.description}</span>
              {!d.interpreted && ai && (
                <button className="small-button" disabled={asking} onClick={() => { setAsking(true); setError(""); run(() => post<{ ok: boolean }>(`/companies/${companyId}/inbox/${d.id}/interpret`).then((r) => { if (!r.ok) throw new Error("Underlaget kunde inte tolkas. Fyll i raderna själv."); onSuggested(); })).finally(() => setAsking(false)); }}>
                  {asking ? "Claude läser …" : "Fråga Claude"}
                </button>
              )}
              <button className="small-button primary" onClick={() => setForm({ heading: `Bokför ${d.supplier ?? "underlaget"} mot bankposten`, inboxItemId: d.id, prefill: toPrefill(tx.date, d.text, d.rows.length ? d.rows : [{ account, amount: tx.amount_ore }]) })}>
                Bokför med underlaget
              </button>
            </div>
          ))}
        </div>
      )}
      {s && (
        <div className="matches">
          <strong className="small">{LEVEL[s.level]}{s.based_on ? `: ${s.based_on}` : ""}</strong>
          <div className="small">{s.text}</div>
          <table className="small suggestion-rows"><thead><tr><th>Konto</th><th className="num">Debet</th><th className="num">Kredit</th></tr></thead><tbody>{s.rows.map((r, i) => <tr key={i}><td>{r.account}</td><td className="num">{r.amount > 0 ? sek(r.amount) : ""}</td><td className="num">{r.amount < 0 ? sek(-r.amount) : ""}</td></tr>)}</tbody></table>
          {s.note && <p className="muted small">{s.note}</p>}
          {s.warnings.map((w, i) => <p key={i} className="warning small">⚠ {w}</p>)}
          {s.sources.length > 0 && <p className="small sources">Källor: {s.sources.map((x, i) => <span key={x.url}>{i > 0 && " · "}<a href={x.url} target="_blank" rel="noopener">{x.title}</a></span>)}</p>}
          <div className="row"><button className="small-button primary" onClick={() => setForm({ heading: "Bokför förslaget", prefill: toPrefill(tx.date, s.text, s.rows) })}>Granska och bokför</button></div>
        </div>
      )}
      <div className="row">
        <button className="small-button" onClick={() => setForm({ heading: "Bokför bankposten", prefill: toPrefill(tx.date, tx.text, [{ account, amount: tx.amount_ore }]) })}>Bokför själv</button>
        {ai && (
          <button className="small-button" disabled={asking} onClick={() => { setAsking(true); setError(""); run(() => post(`/companies/${companyId}/bank/transactions/${tx.id}/suggest`).then(onSuggested)).finally(() => setAsking(false)); }}>
            {asking ? "Claude tänker …" : s?.level === "ai" || s?.level === "template" ? "Fråga Claude igen" : "Fråga Claude"}
          </button>
        )}
      </div>
      <div className="row">
        <input placeholder="Varför ska posten inte bokföras? (t.ex. bokförd i annat program)" value={note} onChange={(e) => setNote(e.target.value)} style={{ flex: 1, minWidth: 220 }} />
        <button className="small-button" disabled={!note.trim()} onClick={() => run(() => post(`/companies/${companyId}/bank/transactions/${tx.id}/ignore`, { note }).then(() => onDone()))}>Markera som hanterad</button>
      </div>
      {view && <AttachmentViewer companyId={companyId} title={view.file_name} files={[view]} onClose={() => setView(null)} />}
    </div>
  );
}
