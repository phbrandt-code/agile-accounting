import { useEffect, useState } from "react";
import { api, sek, type Account, type Ledger as L } from "./api";

/** Huvudbok för ett konto: ingående saldo, alla transaktioner med löpande saldo, utgående saldo. */
export function Ledger({ companyId, yearId }: { companyId: string; yearId: string }) {
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [account, setAccount] = useState("1930");
  const [data, setData] = useState<L | null>(null);

  useEffect(() => {
    api<Account[]>(`/companies/${companyId}/accounts`).then((a) => setAccounts(a.filter((x) => x.uses > 0)));
  }, [companyId]);
  useEffect(() => {
    setData(null);
    if (/^\d{4}$/.test(account)) api<L>(`/companies/${companyId}/years/${yearId}/ledger/${account}`).then(setData);
  }, [companyId, yearId, account]);

  return (
    <section>
      <label>
        Konto{" "}
        <select value={account} onChange={(e) => setAccount(e.target.value)}>
          {accounts.map((a) => <option key={a.number} value={a.number}>{a.number} {a.name}</option>)}
        </select>
      </label>
      {!data ? (
        <p className="muted">Laddar …</p>
      ) : (
        <table>
          <thead><tr><th>Datum</th><th>Ver</th><th>Text</th><th className="num">Debet</th><th className="num">Kredit</th><th className="num">Saldo</th></tr></thead>
          <tbody>
            <tr><td colSpan={5}><em>Ingående saldo</em></td><td className="num">{sek(data.opening)}</td></tr>
            {data.lines.map((l, i) => (
              <tr key={i}>
                <td className="nowrap">{l.date}</td>
                <td>{l.series}{l.number}</td>
                <td>{l.text}{l.row_text ? ` – ${l.row_text}` : ""}</td>
                <td className="num">{l.amount_ore > 0 ? sek(l.amount_ore) : ""}</td>
                <td className="num">{l.amount_ore < 0 ? sek(-l.amount_ore) : ""}</td>
                <td className="num">{sek(l.balance)}</td>
              </tr>
            ))}
          </tbody>
          <tfoot><tr><th colSpan={5}>Utgående saldo</th><th className="num">{sek(data.closing)}</th></tr></tfoot>
        </table>
      )}
    </section>
  );
}
