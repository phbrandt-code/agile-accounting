import { createPortal } from "react-dom";
import { useCallback, useEffect, useMemo, useState } from "react";
import { api, attachmentUrl, post, sek, uploadFile, type Voucher } from "./api";
import { AttachmentViewer } from "./AttachmentViewer";

export interface UndoResult {
  undone: string;
  reversal: string;
  inboxItemId: string | null;
  voucher: { date: string; text: string; rows: { account: string; amount_ore: number }[] };
}

export function Vouchers({ companyId, yearId, locked, onCopy, onUndone }: {
  companyId: string; yearId: string; locked: boolean; onCopy: (v: Voucher) => void; onUndone: (r: UndoResult) => void;
}) {
  const [vouchers, setVouchers] = useState<Voucher[] | null>(null);
  const [filter, setFilter] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  const [undoable, setUndoable] = useState<{ id: string; series: string; number: number } | null>(null);
  const [confirmUndo, setConfirmUndo] = useState(false);
  const [undoError, setUndoError] = useState("");

  const load = useCallback(() => {
    api<{ voucher: { id: string; series: string; number: number } | null }>(`/companies/${companyId}/years/${yearId}/undo`).then((r) => setUndoable(r.voucher));
    return api<Voucher[]>(`/companies/${companyId}/years/${yearId}/vouchers`).then(setVouchers);
  }, [companyId, yearId]);

  async function undo() {
    setUndoError("");
    try {
      const r = await post<UndoResult>(`/companies/${companyId}/years/${yearId}/undo`, { expected: undoable?.id });
      setConfirmUndo(false);
      onUndone(r);
    } catch (e: any) {
      setUndoError(e.body?.errors?.join(" ") ?? e.message);
    }
  }
  useEffect(() => {
    setVouchers(null);
    load();
  }, [load]);

  const shown = useMemo(() => {
    const f = filter.trim().toLowerCase();
    if (!vouchers || !f) return vouchers ?? [];
    return vouchers.filter((v) => `${v.series}${v.number} ${v.text} ${v.date} ${v.rows.map((r) => r.account).join(" ")}`.toLowerCase().includes(f));
  }, [vouchers, filter]);

  if (!vouchers) return <p className="muted">Laddar verifikationer …</p>;
  const withFiles = vouchers.filter((v) => v.attachments.length > 0).length;
  return (
    <section>
      <div className="row">
        <input type="search" placeholder="Sök på text, datum, konto eller nummer" value={filter} onChange={(e) => setFilter(e.target.value)} />
        {undoable && !locked && !confirmUndo && (
          <button className="small-button" onClick={() => setConfirmUndo(true)} title="Annullerar senaste verifikationen så att du kan göra om den">
            ↶ Ångra {undoable.series}{undoable.number}
          </button>
        )}
      </div>
      {confirmUndo && undoable && (
        <div className="confirm-undo">
          <p className="small">
            {undoable.series}{undoable.number} annulleras med en ny verifikation (bokförda poster får inte raderas) och öppnas igen så att du kan göra om den.
            Kom den från underlagskön läggs underlaget tillbaka i kön. Du kan sedan ångra nästa, en i taget bakåt.
          </p>
          <div className="row">
            <button className="small-button primary" onClick={undo}>Ja, ångra {undoable.series}{undoable.number}</button>
            <button className="small-button" onClick={() => setConfirmUndo(false)}>Avbryt</button>
          </div>
        </div>
      )}
      {undoError && <p className="error small">{undoError}</p>}
      <table className="vouchers">
        <thead>
          <tr><th>Nr</th><th>Datum</th><th>Text</th><th aria-label="Underlag" /><th className="num">Belopp</th></tr>
        </thead>
        <tbody>
          {shown.map((v) => (
            <VoucherRow key={v.id} v={v} companyId={companyId} locked={locked} onCopy={onCopy} open={open === v.id} toggle={() => setOpen(open === v.id ? null : v.id)} reload={load} />
          ))}
        </tbody>
      </table>
      <p className="muted small">
        {shown.length} av {vouchers.length} verifikationer · {withFiles} med underlag
      </p>
    </section>
  );
}

function VoucherRow({ v, companyId, locked, onCopy, open, toggle, reload }: {
  v: Voucher; companyId: string; locked: boolean; onCopy: (v: Voucher) => void; open: boolean; toggle: () => void; reload: () => void;
}) {
  const [confirmReverse, setConfirmReverse] = useState(false);
  async function reverse() {
    setError("");
    try {
      await post(`/companies/${companyId}/vouchers/${v.id}/reverse`, {});
      setConfirmReverse(false);
      reload();
    } catch (e: any) {
      setError(e.body?.errors?.join(" ") ?? e.message);
    }
  }
  const total = v.rows.reduce((s, r) => s + Math.max(r.amount_ore, 0), 0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [viewing, setViewing] = useState<number | null>(null);

  async function add(files: FileList | null) {
    if (!files?.length) return;
    setBusy(true);
    setError("");
    for (const f of files) {
      const r = await uploadFile(`/companies/${companyId}/vouchers/${v.id}/attachments`, f.name || "kamera.jpg", f);
      if (!r.ok) setError(r.message ?? "Uppladdningen misslyckades");
    }
    setBusy(false);
    reload();
  }

  const first = v.attachments[0];
  return (
    <>
      <tr className="clickable" onClick={toggle} aria-expanded={open}>
        <td>{v.series}{v.number}</td>
        <td className="nowrap">{v.date}</td>
        <td>
          {v.text}
          {v.corrected_by && <span className="badge">annullerad av {v.corrected_by}</span>}
          {v.corrects && <span className="badge">rättar {v.corrects}</span>}
        </td>
        <td className="clip">
          {first && (
            <a
              href={attachmentUrl(companyId, first.id)}
              target="_blank"
              rel="noopener"
              title={v.attachments.map((a) => a.file_name).join(", ")}
              onClick={(e) => {
                e.preventDefault();
                e.stopPropagation();
                setViewing(0);
              }}
            >
              📎{v.attachments.length > 1 ? v.attachments.length : ""}
            </a>
          )}
        </td>
        <td className="num">{sek(total)}</td>
      </tr>
      {viewing !== null &&
        createPortal(
          <AttachmentViewer
            companyId={companyId}
            title={`${v.series}${v.number} ${v.text}`}
            files={v.attachments}
            start={viewing}
            onClose={() => setViewing(null)}
          />,
          document.body,
        )}
      {open && (
        <tr className="detail">
          <td colSpan={5}>
            <table>
              <thead>
                <tr><th>Konto</th><th className="num">Debet</th><th className="num">Kredit</th></tr>
              </thead>
              <tbody>
                {v.rows.map((r) => (
                  <tr key={r.row_no}>
                    <td>{r.account} {r.account_name}</td>
                    <td className="num">{r.amount_ore > 0 ? sek(r.amount_ore) : ""}</td>
                    <td className="num">{r.amount_ore < 0 ? sek(-r.amount_ore) : ""}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="attachments">
              <strong className="small">Underlag</strong>
              {v.attachments.length === 0 && <span className="muted small">Inget underlag</span>}
              {v.attachments.map((a, i) => (
                <a
                  key={a.id}
                  className="file"
                  href={attachmentUrl(companyId, a.id)}
                  onClick={(e) => {
                    e.preventDefault();
                    setViewing(i);
                  }}
                >
                  📎 {a.file_name}
                </a>
              ))}
              <label className="button small-button">
                {busy ? "Laddar upp …" : "Lägg till underlag"}
                <input type="file" accept="application/pdf,image/*" multiple hidden disabled={busy} onChange={(e) => add(e.target.files)} />
              </label>
              <label className="button small-button mobile-only">
                Fota kvitto
                <input type="file" accept="image/*" capture="environment" hidden disabled={busy} onChange={(e) => add(e.target.files)} />
              </label>
              {error && <span className="error small">{error}</span>}
            </div>
            <div className="row">
              <button className="small-button" onClick={() => onCopy(v)} disabled={locked}>Kopiera till ny verifikation</button>
              {!v.corrected_by && !locked && !confirmReverse && (
                <button className="small-button" onClick={() => setConfirmReverse(true)}>Annullera</button>
              )}
              {confirmReverse && (
                <>
                  <span className="small">Bokför en annullering med omvända belopp?</span>
                  <button className="small-button primary" onClick={reverse}>Ja, annullera {v.series}{v.number}</button>
                  <button className="small-button" onClick={() => setConfirmReverse(false)}>Avbryt</button>
                </>
              )}
            </div>
            <p className="muted small">
              Registrerad {v.registered_at} · källa: {v.source === "sie" ? "SIE-import" : v.source === "manual" ? "manuell" : v.source}
            </p>
          </td>
        </tr>
      )}
    </>
  );
}
