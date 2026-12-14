import { useState } from "react";
import { api, type ImportResult } from "./api";

/** Import av en eller flera SIE-filer. Filerna importeras i datumordning. */
export function Import({ companyId, onDone }: { companyId?: string; onDone: (companyId?: string) => void }) {
  const [results, setResults] = useState<Array<{ name: string; result: ImportResult }>>([]);
  const [busy, setBusy] = useState(false);

  async function upload(files: FileList | null) {
    if (!files?.length) return;
    setBusy(true);
    const list = [...files].sort((a, b) => a.name.localeCompare(b.name, "sv", { numeric: true }));
    const out: typeof results = [];
    let cid = companyId;
    for (const f of list) {
      const path = cid ? `/companies/${cid}/import` : "/companies/import";
      let result: ImportResult;
      try {
        result = await api<ImportResult>(`${path}?name=${encodeURIComponent(f.name)}`, {
          method: "POST",
          headers: { "Content-Type": "application/octet-stream" },
          body: await f.arrayBuffer(),
        });
      } catch (e: any) {
        result = e.body ?? { ok: false, summary: { voucherCount: 0 }, issues: [{ level: "error", code: "network", message: e.message }] };
      }
      cid ??= result.companyId;
      out.push({ name: f.name, result });
      setResults([...out]);
    }
    setBusy(false);
    onDone(cid);
  }

  return (
    <section>
      <h2>Importera SIE</h2>
      <p className="muted">
        Välj en eller flera SIE-filer (typ 4). Varje fil kontrolleras innan något sparas: att verifikationerna balanserar och att
        saldona stämmer. Ett räkenskapsår kan bara importeras en gång.
      </p>
      <label className="button primary">
        {busy ? "Importerar …" : "Välj SIE-filer"}
        <input type="file" accept=".se,.si,.sie,text/plain" multiple hidden disabled={busy} onChange={(e) => upload(e.target.files)} />
      </label>
      {results.length > 0 && (
        <table>
          <thead>
            <tr><th>Fil</th><th>År</th><th className="num">Verifikationer</th><th>Resultat</th></tr>
          </thead>
          <tbody>
            {results.map(({ name, result }) => (
              <tr key={name}>
                <td>{name}</td>
                <td>{result.summary?.year?.start?.slice(0, 4) ?? "–"}</td>
                <td className="num">{result.summary?.voucherCount ?? 0}</td>
                <td>
                  {result.ok ? <span className="ok">Importerad</span> : <span className="error">Ej importerad</span>}
                  {result.issues.map((i, n) => (
                    <div key={n} className={i.level === "error" ? "error small" : "warning small"}>{i.message}</div>
                  ))}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}
