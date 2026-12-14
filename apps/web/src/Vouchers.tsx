import { useCallback, useEffect, useMemo, useState } from "react";
import { api, attachmentUrl, sek, uploadFile, type Voucher } from "./api";

export function Vouchers({ companyId, yearId }: { companyId: string; yearId: string }) {
  const [vouchers, setVouchers] = useState<Voucher[] | null>(null);
  const [filter, setFilter] = useState("");
  const [open, setOpen] = useState<string | null>(null);

  const load = useCallback(() => api<Voucher[]>(`/companies/${companyId}/years/${yearId}/vouchers`).then(setVouchers), [companyId, yearId]);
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
      <input type="search" placeholder="Sök på text, datum, konto eller nummer" value={filter} onChange={(e) => setFilter(e.target.value)} />
      <table className="vouchers">
        <thead>
          <tr><th>Nr</th><th>Datum</th><th>Text</th><th aria-label="Underlag" /><th className="num">Belopp</th></tr>
        </thead>
        <tbody>
          {shown.map((v) => (
            <VoucherRow key={v.id} v={v} companyId={companyId} open={open === v.id} toggle={() => setOpen(open === v.id ? null : v.id)} reload={load} />
          ))}
        </tbody>
      </table>
      <p className="muted small">
        {shown.length} av {vouchers.length} verifikationer · {withFiles} med underlag
      </p>
    </section>
  );
}

function VoucherRow({ v, companyId, open, toggle, reload }: { v: Voucher; companyId: string; open: boolean; toggle: () => void; reload: () => void }) {
  const total = v.rows.reduce((s, r) => s + Math.max(r.amount_ore, 0), 0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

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
        <td>{v.text}</td>
        <td className="clip">
          {first && (
            <a
              href={attachmentUrl(companyId, first.id)}
              target="_blank"
              rel="noopener"
              title={v.attachments.map((a) => a.file_name).join(", ")}
              onClick={(e) => e.stopPropagation()}
            >
              📎{v.attachments.length > 1 ? v.attachments.length : ""}
            </a>
          )}
        </td>
        <td className="num">{sek(total)}</td>
      </tr>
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
              {v.attachments.map((a) => (
                <a key={a.id} className="file" href={attachmentUrl(companyId, a.id)} target="_blank" rel="noopener">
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
            <p className="muted small">Registrerad {v.registered_at} · källa: {v.source === "sie" ? "SIE-import" : v.source}</p>
          </td>
        </tr>
      )}
    </>
  );
}
