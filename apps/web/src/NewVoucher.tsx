import { useEffect, useMemo, useState } from "react";
import { TEMPLATE_ACCOUNT_NAMES } from "@aa/core";
import { api, parseKr, post, sek, uploadFile, type Account, type Year } from "./api";

interface Line { account: string; debet: string; kredit: string; text: string }
const empty = (): Line => ({ account: "", debet: "", kredit: "", text: "" });

export interface Prefill { date?: string; text?: string; rows?: { account: string; amount_ore: number }[] }

/**
 * Formulär för en ny verifikation. Fungerar i mobilen: kontot väljs ur en lista med sökning,
 * underlag kan fotas direkt. Knappen Bokför är aktiv först när debet = kredit.
 */
export interface VoucherInput { date: string; text: string; rows: { account: string; amount: number; text?: string }[] }

export function NewVoucher({ companyId, year, prefill, onDone, onCancel, onSubmit, heading = "Ny verifikation", allowAttachments = true, extraErrors }: {
  companyId: string;
  /** Räkenskapsåret som datumet ska ligga i. Saknas det kan verifikationen inte bokföras. */
  year: Year | undefined;
  prefill?: Prefill;
  onDone: (msg: string) => void;
  onCancel: () => void;
  /** Egen bokföring (till exempel från underlagskön). Returnerar meddelandet som visas. */
  onSubmit?: (v: VoucherInput) => Promise<string>;
  heading?: string | null;
  allowAttachments?: boolean;
  extraErrors?: string[];
}) {
  const [accounts, setAccounts] = useState<Account[]>([]);
  const defaultDate = () => {
    const t = new Date().toISOString().slice(0, 10);
    return !year || (t >= year.start_date && t <= year.end_date) ? t : year.end_date;
  };
  const [date, setDate] = useState(prefill?.date ?? defaultDate());
  const [text, setText] = useState(prefill?.text ?? "");
  const [lines, setLines] = useState<Line[]>(
    () => {
      const rows = prefill?.rows?.map((r) => ({ account: r.account, debet: r.amount_ore > 0 ? sek(r.amount_ore) : "", kredit: r.amount_ore < 0 ? sek(-r.amount_ore) : "", text: "" })) ?? [];
      return rows.length ? [...rows, empty()] : [empty(), empty()];
    },
  );
  const [files, setFiles] = useState<File[]>([]);
  const [errors, setErrors] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api<Account[]>(`/companies/${companyId}/accounts`).then(setAccounts);
  }, [companyId]);

  const names = useMemo(() => new Map(accounts.map((a) => [a.number, a.name])), [accounts]);
  // Använda konton först, sedan resten av kontoplanen.
  const options = useMemo(() => [...accounts].sort((a, b) => (b.uses > 0 ? 1 : 0) - (a.uses > 0 ? 1 : 0) || a.number.localeCompare(b.number)), [accounts]);

  const amounts = lines.map((l) => {
    const d = l.debet.trim() ? parseKr(l.debet) : 0;
    const k = l.kredit.trim() ? parseKr(l.kredit) : 0;
    return d === null || k === null ? null : (d ?? 0) - (k ?? 0);
  });
  const debet = amounts.reduce<number>((s, a) => s + (a && a > 0 ? a : 0), 0);
  const kredit = amounts.reduce<number>((s, a) => s + (a && a < 0 ? -a : 0), 0);
  const used = lines.filter((l, i) => l.account.trim() || amounts[i]);
  const balanced = debet === kredit && debet > 0 && amounts.every((a) => a !== null) && used.length >= 2;

  const set = (i: number, patch: Partial<Line>) => {
    const next = lines.map((l, j) => (j === i ? { ...l, ...patch } : l));
    if (i === next.length - 1 && (patch.account || patch.debet || patch.kredit)) next.push(empty());
    setLines(next);
  };

  /** Fyller i det belopp som saknas på raden för att verifikationen ska balansera. */
  const fillRest = (i: number) => {
    const others = amounts.reduce<number>((s, a, j) => s + (j === i ? 0 : a ?? 0), 0);
    if (others === 0 || lines[i]!.debet || lines[i]!.kredit) return;
    set(i, others < 0 ? { debet: sek(-others) } : { kredit: sek(others) });
  };

  async function submit() {
    setBusy(true);
    setErrors([]);
    const rows = lines
      .map((l, i) => ({ account: l.account.trim().slice(0, 4), amount: amounts[i] ?? 0, text: l.text }))
      .filter((r) => r.account || r.amount);
    try {
      if (onSubmit) {
        onDone(await onSubmit({ date, text, rows }));
        setBusy(false);
        return;
      }
      if (!year) throw new Error("Det finns inget räkenskapsår för datumet");
      const r = await post<{ ok: boolean; id: string; series: string; number: number }>(`/companies/${companyId}/years/${year.id}/vouchers`, { date, text, rows });
      for (const f of files) await uploadFile(`/companies/${companyId}/vouchers/${r.id}/attachments`, f.name || "kamera.jpg", f);
      onDone(`${r.series}${r.number} är bokförd${files.length ? ` med ${files.length} underlag` : ""}.`);
    } catch (e: any) {
      setErrors(e.body?.errors ?? [e.message]);
    }
    setBusy(false);
  }

  return (
    <section className="new-voucher">
      {heading && <h2>{heading}</h2>}
      <div className="grid2">
        <label>Datum<input type="date" value={date} min={onSubmit ? undefined : year?.start_date} max={onSubmit ? undefined : year?.end_date} onChange={(e) => setDate(e.target.value)} /></label>
        <label>Text<input value={text} maxLength={200} placeholder="Vad gäller affärshändelsen?" onChange={(e) => setText(e.target.value)} /></label>
      </div>

      <datalist id="accounts">
        {options.map((a) => <option key={a.number} value={a.number}>{a.number} {a.name}</option>)}
      </datalist>
      <table className="rows">
        <thead><tr><th>Konto</th><th className="num">Debet</th><th className="num">Kredit</th><th /></tr></thead>
        <tbody>
          {lines.map((l, i) => (
            <tr key={i}>
              <td>
                <input list="accounts" inputMode="numeric" value={l.account} placeholder="Konto" aria-label={`Konto rad ${i + 1}`}
                  onChange={(e) => set(i, { account: e.target.value.replace(/\D/g, "").slice(0, 4) })} />
                <div className="muted small acc-name">{names.get(l.account) ?? (l.account.length !== 4 ? "" : onSubmit && TEMPLATE_ACCOUNT_NAMES[l.account] ? `${TEMPLATE_ACCOUNT_NAMES[l.account]} (läggs till i kontoplanen)` : "Okänt konto")}</div>
              </td>
              <td><input className="num" inputMode="decimal" value={l.debet} aria-label={`Debet rad ${i + 1}`} onFocus={() => fillRest(i)} onChange={(e) => set(i, { debet: e.target.value, kredit: "" })} /></td>
              <td><input className="num" inputMode="decimal" value={l.kredit} aria-label={`Kredit rad ${i + 1}`} onChange={(e) => set(i, { kredit: e.target.value, debet: "" })} /></td>
              <td>{lines.length > 2 && <button className="link" aria-label="Ta bort rad" onClick={() => setLines(lines.filter((_, j) => j !== i))}>✕</button>}</td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr>
            <th>Summa</th><th className="num">{sek(debet)}</th><th className="num">{sek(kredit)}</th><th />
          </tr>
          <tr>
            <td colSpan={4} className={balanced ? "ok small" : "warning small"}>
              {balanced ? "Debet och kredit stämmer." : debet !== kredit ? `Skillnad ${sek(Math.abs(debet - kredit))} kr. Klicka i ett tomt debetfält för att fylla i resten.` : "Fyll i minst två rader."}
            </td>
          </tr>
        </tfoot>
      </table>

      {allowAttachments && <div className="attachments">
        <strong className="small">Underlag</strong>
        {files.map((f, i) => <span key={i} className="small">📎 {f.name || "foto"} <button className="link" onClick={() => setFiles(files.filter((_, j) => j !== i))}>✕</button></span>)}
        <label className="button small-button">Välj fil<input type="file" accept="application/pdf,image/*" multiple hidden onChange={(e) => setFiles([...files, ...(e.target.files ?? [])])} /></label>
        <label className="button small-button mobile-only">Fota kvitto<input type="file" accept="image/*" capture="environment" hidden onChange={(e) => setFiles([...files, ...(e.target.files ?? [])])} /></label>
      </div>}

      {extraErrors && extraErrors.length > 0 && <ul className="warning">{extraErrors.map((e, i) => <li key={i}>{e}</li>)}</ul>}
      {errors.length > 0 && <ul className="error">{errors.map((e, i) => <li key={i}>{e}</li>)}</ul>}
      <p className="muted small">En bokförd verifikation kan inte ändras. Fel rättas med en annullering och en ny verifikation.</p>
      <div className="row">
        <button className="primary" disabled={!balanced || !text.trim() || busy || (!!extraErrors && extraErrors.length > 0)} onClick={submit}>{busy ? "Bokför …" : "Bokför"}</button>
        <button onClick={onCancel}>Avbryt</button>
      </div>
    </section>
  );
}
