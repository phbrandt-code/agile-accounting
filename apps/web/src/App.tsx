import { useCallback, useEffect, useState } from "react";
import { api, post, sek, type Company, type Year } from "./api";
import { Balances } from "./Balances";
import { Import } from "./Import";
import { ImportAttachments } from "./ImportAttachments";
import { Login } from "./Login";
import { Vouchers } from "./Vouchers";

type Tab = "vouchers" | "balances" | "import";

export function App() {
  const [user, setUser] = useState<{ name: string } | null | undefined>(undefined);
  const [companies, setCompanies] = useState<Company[]>([]);
  const [companyId, setCompanyId] = useState<string | undefined>();
  const [years, setYears] = useState<Year[]>([]);
  const [yearId, setYearId] = useState<string | undefined>();
  const [tab, setTab] = useState<Tab>("vouchers");

  const loadUser = useCallback(() => {
    api("/auth/me").then(setUser, () => setUser(null));
  }, []);
  useEffect(loadUser, [loadUser]);

  const loadCompanies = useCallback(async (select?: string) => {
    const list = await api<Company[]>("/companies");
    setCompanies(list);
    setCompanyId((cur) => select ?? cur ?? list[0]?.id);
    if (list.length === 0) setTab("import");
  }, []);
  useEffect(() => {
    if (user) loadCompanies();
  }, [user, loadCompanies]);

  const loadYears = useCallback(async () => {
    if (!companyId) return;
    const list = await api<Year[]>(`/companies/${companyId}/years`);
    setYears(list);
    setYearId((cur) => (cur && list.some((y) => y.id === cur) ? cur : list[0]?.id));
  }, [companyId]);
  useEffect(() => {
    loadYears();
  }, [loadYears]);

  if (user === undefined) return <p className="muted pad">Laddar …</p>;
  if (user === null) return <Login onLogin={loadUser} />;

  const company = companies.find((c) => c.id === companyId);
  const year = years.find((y) => y.id === yearId);

  return (
    <div className="app">
      <header>
        <strong>AgileAccounting</strong>
        {companies.length > 1 && (
          <select value={companyId} onChange={(e) => setCompanyId(e.target.value)} aria-label="Företag">
            {companies.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        )}
        {companies.length === 1 && <span>{company?.name}</span>}
        <span className="spacer" />
        <span className="muted small">{user.name}</span>
        <button className="link" onClick={() => post("/auth/logout").then(() => setUser(null))}>Logga ut</button>
      </header>

      {years.length > 0 && (
        <nav className="years" aria-label="Räkenskapsår">
          {years.map((y) => (
            <button key={y.id} className={y.id === yearId ? "active" : ""} onClick={() => setYearId(y.id)}>
              {y.start_date.slice(0, 4)}
            </button>
          ))}
        </nav>
      )}

      {year && (
        <div className="summary">
          <div><span className="muted small">Räkenskapsår</span><br />{year.start_date} – {year.end_date}</div>
          <div><span className="muted small">Verifikationer</span><br />{year.voucher_count}</div>
          <div><span className="muted small">Resultat</span><br />{sek(year.result_ore)} kr</div>
          <div>
            <a className="button" href={`/api/companies/${companyId}/years/${yearId}/export.se`}>Exportera SIE</a>
          </div>
        </div>
      )}

      <nav className="tabs">
        <button className={tab === "vouchers" ? "active" : ""} onClick={() => setTab("vouchers")} disabled={!year}>Verifikationer</button>
        <button className={tab === "balances" ? "active" : ""} onClick={() => setTab("balances")} disabled={!year}>Saldon</button>
        <button className={tab === "import" ? "active" : ""} onClick={() => setTab("import")}>Importera</button>
      </nav>

      <main>
        {tab === "vouchers" && companyId && yearId && <Vouchers companyId={companyId} yearId={yearId} />}
        {tab === "balances" && companyId && yearId && <Balances companyId={companyId} yearId={yearId} />}
        {tab === "import" && (
          <>
            <Import
              companyId={companyId}
              onDone={async (cid) => {
                await loadCompanies(cid);
                await loadYears();
              }}
            />
            {companyId && years.length > 0 && <ImportAttachments companyId={companyId} years={years} onDone={loadYears} />}
          </>
        )}
      </main>
    </div>
  );
}
