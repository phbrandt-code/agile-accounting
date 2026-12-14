import { useEffect, useState } from "react";
import { api, sek, type Balances as B } from "./api";

/** Balansräkning (IB, period, UB) och resultaträkning för ett räkenskapsår. */
export function Balances({ companyId, yearId }: { companyId: string; yearId: string }) {
  const [data, setData] = useState<B | null>(null);
  useEffect(() => {
    setData(null);
    api<B>(`/companies/${companyId}/years/${yearId}/balances`).then(setData);
  }, [companyId, yearId]);
  if (!data) return <p className="muted">Laddar saldon …</p>;

  const balance = data.balance.filter((r) => r.ib !== 0 || r.period !== 0);
  const sum = (k: "ib" | "period" | "ub") => balance.reduce((s, r) => s + r[k], 0);
  return (
    <section>
      <h3>Resultaträkning</h3>
      <table>
        <thead><tr><th>Konto</th><th className="num">Belopp</th></tr></thead>
        <tbody>
          {data.income.filter((r) => r.period !== 0).map((r) => (
            <tr key={r.account}><td>{r.account} {r.name}</td><td className="num">{sek(-r.period)}</td></tr>
          ))}
        </tbody>
        <tfoot><tr><th>Årets resultat (före 8999)</th><th className="num">{sek(data.result_ore)}</th></tr></tfoot>
      </table>
      <p className="muted small">Intäkter visas som positiva och kostnader som negativa belopp.</p>

      <h3>Balansräkning</h3>
      <table>
        <thead><tr><th>Konto</th><th className="num">Ingående</th><th className="num">Period</th><th className="num">Utgående</th></tr></thead>
        <tbody>
          {balance.map((r) => (
            <tr key={r.account}>
              <td>{r.account} {r.name}</td>
              <td className="num">{sek(r.ib)}</td>
              <td className="num">{sek(r.period)}</td>
              <td className="num">{sek(r.ub)}</td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr><th>Summa</th><th className="num">{sek(sum("ib"))}</th><th className="num">{sek(sum("period"))}</th><th className="num">{sek(sum("ub"))}</th></tr>
        </tfoot>
      </table>
    </section>
  );
}
