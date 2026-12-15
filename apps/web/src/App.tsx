import { useCallback, useEffect, useState } from "react";
import { api, post, sek, type Company, type Voucher, type Year } from "./api";
import { Balances } from "./Balances";
import { Bank } from "./Bank";
import { Closing } from "./Closing";
import { Import } from "./Import";
import { Inbox } from "./Inbox";
import { ImportAttachments } from "./ImportAttachments";
import { Ledger } from "./Ledger";
import { Login } from "./Login";
import { NewVoucher, type Prefill } from "./NewVoucher";
import { Opening } from "./Opening";
import { Vat } from "./Vat";
import { Vouchers } from "./Vouchers";

type Tab = "inbox" | "bank" | "vouchers" | "new" | "ledger" | "balances" | "vat" | "opening" | "closing" | "import";

export function App() {
  const [user, setUser] = useState<{ name: string } | null | undefined>(undefined);
  const [companies, setCompanies] = useState<Company[]>([]);
  const [companyId, setCompanyId] = useState<string | undefined>();
  const [years, setYears] = useState<Year[]>([]);
  const [yearId, setYearId] = useState<string | undefined>();
  const [tab, setTab] = useState<Tab>("vouchers");
  const [notice, setNotice] = useState("");
  const [prefill, setPrefill] = useState<Prefill | undefined>();
  const [listKey, setListKey] = useState(0);
  const [inboxCount, setInboxCount] = useState<number | null>(null);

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
  useEffect(() => {
    if (companyId) api<unknown[]>(`/companies/${companyId}/inbox`).then((l) => setInboxCount(l.length), () => setInboxCount(null));
  }, [companyId]);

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

      {years.length > 0 && tab !== "inbox" && tab !== "bank" && (
        <nav className="years" aria-label="Räkenskapsår">
          {years.map((y) => (
            <button key={y.id} className={y.id === yearId ? "active" : ""} onClick={() => setYearId(y.id)}>
              {y.start_date.slice(0, 4)}
            </button>
          ))}
        </nav>
      )}

      {year && tab !== "inbox" && tab !== "bank" && (
        <div className="summary">
          <div><span className="muted small">Räkenskapsår</span><br />{year.start_date} – {year.end_date}{year.locked_at && <span className="badge">låst</span>}</div>
          <div><span className="muted small">Verifikationer</span><br />{year.voucher_count}</div>
          <div><span className="muted small">Resultat</span><br />{sek(year.result_ore)} kr</div>
          <div className="row">
            <a className="button small-button" href={`/api/companies/${companyId}/years/${yearId}/export.se`}>Exportera SIE</a>
            <YearActions companyId={companyId!} year={year} isLatest={years[0]?.id === year.id} onChange={async (msg, newYear) => {
              setNotice(msg);
              await loadYears();
              if (newYear) {
                setYearId(newYear);
                setTab("opening");
              }
            }} />
          </div>
        </div>
      )}

      <nav className="tabs">
        <button className={tab === "inbox" ? "active" : ""} onClick={() => setTab("inbox")} disabled={!companyId}>
          Att bokföra{inboxCount ? <span className="count">{inboxCount}</span> : null}
        </button>
        <button className={tab === "bank" ? "active" : ""} onClick={() => setTab("bank")} disabled={!companyId}>Bank</button>
        <button className={tab === "vouchers" ? "active" : ""} onClick={() => setTab("vouchers")} disabled={!year}>Verifikationer</button>
        <button className={tab === "new" ? "active" : ""} onClick={() => { setPrefill(undefined); setTab("new"); }} disabled={!year || !!year.locked_at}>Ny verifikation</button>
        <button className={tab === "ledger" ? "active" : ""} onClick={() => setTab("ledger")} disabled={!year}>Huvudbok</button>
        <button className={tab === "balances" ? "active" : ""} onClick={() => setTab("balances")} disabled={!year}>Saldon</button>
        <button className={tab === "vat" ? "active" : ""} onClick={() => setTab("vat")} disabled={!year}>Moms</button>
        <button className={tab === "opening" ? "active" : ""} onClick={() => setTab("opening")} disabled={!year}>Årsöppning</button>
        <button className={tab === "closing" ? "active" : ""} onClick={() => setTab("closing")} disabled={!year}>Bokslut</button>
        <button className={tab === "import" ? "active" : ""} onClick={() => setTab("import")}>Importera</button>
      </nav>

      {notice && <p className="notice" role="status" onClick={() => setNotice("")}>{notice}</p>}
      <main>
        {tab === "inbox" && companyId && (
          <Inbox
            companyId={companyId}
            years={years}
            onCount={setInboxCount}
            onPosted={() => {
              setListKey((k) => k + 1);
              loadYears();
            }}
          />
        )}
        {tab === "bank" && companyId && (
          <Bank
            companyId={companyId}
            years={years}
            onPosted={() => {
              setListKey((k) => k + 1);
              loadYears();
              api<unknown[]>(`/companies/${companyId}/inbox`).then((l) => setInboxCount(l.length), () => {});
            }}
          />
        )}
        {tab === "vouchers" && companyId && yearId && year && (
          <Vouchers
            key={listKey}
            companyId={companyId}
            yearId={yearId}
            locked={!!year.locked_at}
            onUndone={async (r) => {
              setListKey((k) => k + 1);
              await loadYears();
              if (r.inboxItemId) {
                setNotice(`${r.undone} är annullerad av ${r.reversal}. Underlaget ligger i kön igen, så att du kan bokföra det på nytt.`);
                api<unknown[]>(`/companies/${companyId}/inbox`).then((l) => setInboxCount(l.length));
                setTab("inbox");
              } else {
                setNotice(`${r.undone} är annullerad av ${r.reversal}. Gör om verifikationen nedan.`);
                setPrefill({ date: r.voucher.date, text: r.voucher.text, rows: r.voucher.rows });
                setTab("new");
              }
            }}
            onCopy={(v: Voucher) => {
              setPrefill({ text: v.text.replace(/^Annullering av \w+: /, ""), rows: v.rows.map((r) => ({ account: r.account, amount_ore: r.amount_ore })) });
              setTab("new");
            }}
          />
        )}
        {tab === "new" && companyId && year && (
          <NewVoucher
            key={JSON.stringify(prefill ?? null) + year.id}
            companyId={companyId}
            year={year}
            prefill={prefill}
            onCancel={() => setTab("vouchers")}
            onDone={async (msg) => {
              setNotice(msg);
              setPrefill(undefined);
              setListKey((k) => k + 1);
              await loadYears();
              setTab("vouchers");
            }}
          />
        )}
        {tab === "ledger" && companyId && yearId && <Ledger companyId={companyId} yearId={yearId} />}
        {tab === "balances" && companyId && yearId && <Balances companyId={companyId} yearId={yearId} />}
        {tab === "vat" && companyId && year && (
          <Vat
            key={year.id}
            companyId={companyId}
            year={year}
            onPosted={async (msg) => {
              setNotice(msg);
              setListKey((k) => k + 1);
              await loadYears();
            }}
          />
        )}
        {tab === "opening" && companyId && year && (
          <Opening
            key={year.id + listKey}
            companyId={companyId}
            year={year}
            onGoYear={(start) => {
              const y = years.find((x) => x.start_date === start);
              if (y) setYearId(y.id);
              setTab("closing");
            }}
            onPosted={async (msg) => {
              setNotice(msg);
              setListKey((k) => k + 1);
              await loadYears();
            }}
          />
        )}
        {tab === "closing" && companyId && year && (
          <Closing
            key={year.id + listKey}
            companyId={companyId}
            year={year}
            onGoVat={() => setTab("vat")}
            onPosted={async (msg) => {
              setNotice(msg);
              await loadYears();
            }}
          />
        )}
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

/** Nytt räkenskapsår (efter det senaste) och låsning av ett år. */
function YearActions({ companyId, year, isLatest, onChange }: { companyId: string; year: Year; isLatest: boolean; onChange: (msg: string, newYearId?: string) => void }) {
  const [unlocking, setUnlocking] = useState(false);
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");
  const run = async (fn: () => Promise<void>) => {
    setError("");
    try {
      await fn();
    } catch (e: any) {
      setError(e.message);
    }
  };
  return (
    <>
      {isLatest && (
        <button className="small-button" onClick={() => run(async () => {
          const r = await post<{ id: string; start: string; end: string; ibAccounts: number }>(`/companies/${companyId}/years`, {});
          onChange(`Räkenskapsår ${r.start} – ${r.end} skapat. Ingående balans för ${r.ibAccounts} konton hämtades från föregående år. Granska årets första verifikationer nedan.`, r.id);
        })}>Nytt räkenskapsår</button>
      )}
      {!year.locked_at && (
        <button className="small-button" onClick={() => run(async () => {
          await post(`/companies/${companyId}/years/${year.id}/lock`);
          onChange(`Räkenskapsåret ${year.start_date.slice(0, 4)} är låst.`);
        })}>Lås år</button>
      )}
      {year.locked_at && !unlocking && <button className="small-button" onClick={() => setUnlocking(true)}>Lås upp</button>}
      {unlocking && (
        <span className="row">
          <input placeholder="Anledning (sparas i loggen)" value={reason} onChange={(e) => setReason(e.target.value)} />
          <button className="small-button primary" disabled={!reason.trim()} onClick={() => run(async () => {
            await post(`/companies/${companyId}/years/${year.id}/unlock`, { reason });
            setUnlocking(false);
            onChange(`Räkenskapsåret ${year.start_date.slice(0, 4)} är upplåst.`);
          })}>Lås upp</button>
        </span>
      )}
      {error && <span className="error small">{error}</span>}
    </>
  );
}
