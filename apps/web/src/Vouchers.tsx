import { useEffect, useMemo, useState } from "react";
import { api, sek, type Voucher } from "./api";

export function Vouchers({ companyId, yearId }: { companyId: string; yearId: string }) {
  const [vouchers, setVouchers] = useState<Voucher[] | null>(null);
  const [filter, setFilter] = useState("");
  const [open, setOpen] = useState<string | null>(null);

  useEffect(() => {
    setVouchers(null);
    api<Voucher[]>(`/companies/${companyId}/years/${yearId}/vouchers`).then(setVouchers);
  }, [companyId, yearId]);

  const shown = useMemo(() => {
    const f = filter.trim().toLowerCase();
    if (!vouchers || !f) return vouchers ?? [];
    return vouchers.filter((v) => `${v.series}${v.number} ${v.text} ${v.date} ${v.rows.map((r) => r.account).join(" ")}`.toLowerCase().includes(f));
  }, [vouchers, filter]);

  if (!vouchers) return <p className="muted">Laddar verifikationer …</p>;
  return (
    <section>
      <input type="search" placeholder="Sök på text, datum, konto eller nummer" value={filter} onChange={(e) => setFilter(e.target.value)} />
      <table className="vouchers">
        <thead>
          <tr><th>Nr</th><th>Datum</th><th>Text</th><th className="num">Belopp</th></tr>
        </thead>
        <tbody>
          {shown.map((v) => {
            const total = v.rows.reduce((s, r) => s + Math.max(r.amount_ore, 0), 0);
            return (
              <FragmentRow key={v.id} v={v} total={total} open={open === v.id} toggle={() => setOpen(open === v.id ? null : v.id)} />
            );
          })}
        </tbody>
      </table>
      <p className="muted small">{shown.length} av {vouchers.length} verifikationer</p>
    </section>
  );
}

function FragmentRow({ v, total, open, toggle }: { v: Voucher; total: number; open: boolean; toggle: () => void }) {
  return (
    <>
      <tr className="clickable" onClick={toggle} aria-expanded={open}>
        <td>{v.series}{v.number}</td>
        <td className="nowrap">{v.date}</td>
        <td>{v.text}</td>
        <td className="num">{sek(total)}</td>
      </tr>
      {open && (
        <tr className="detail">
          <td colSpan={4}>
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
            <p className="muted small">Registrerad {v.registered_at} · källa: {v.source === "sie" ? "SIE-import" : v.source}</p>
          </td>
        </tr>
      )}
    </>
  );
}
