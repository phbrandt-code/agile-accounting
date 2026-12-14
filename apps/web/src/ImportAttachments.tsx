import { unzipSync } from "fflate";
import { useState } from "react";
import { uploadFile, type Year } from "./api";

interface Item { name: string; year: string; ok: boolean; message: string }

/**
 * Läser in underlag där filnamnet anger verifikationen, till exempel V12.pdf.
 * Zip-filer packas upp i webbläsaren. Ett årtal i zip-filens namn (Kvitton_2017.zip) väljer året,
 * annars används året som är valt i listan.
 */
export function ImportAttachments({ companyId, years, onDone }: { companyId: string; years: Year[]; onDone: () => void }) {
  const [yearId, setYearId] = useState(years[0]?.id ?? "");
  const [items, setItems] = useState<Item[]>([]);
  const [busy, setBusy] = useState(false);

  const yearFor = (zipName: string) => {
    const y = /(?:^|\D)(20\d{2}|19\d{2})(?:\D|$)/.exec(zipName)?.[1];
    return years.find((x) => x.start_date.startsWith(y ?? "-"))?.id;
  };
  const label = (id: string) => years.find((y) => y.id === id)?.start_date.slice(0, 4) ?? "?";

  async function upload(files: FileList | null) {
    if (!files?.length) return;
    setBusy(true);
    const out: Item[] = [];
    const push = (i: Item) => {
      out.push(i);
      setItems([...out]);
    };
    for (const f of files) {
      if (f.name.toLowerCase().endsWith(".zip")) {
        const yid = yearFor(f.name) ?? yearId;
        const entries = unzipSync(new Uint8Array(await f.arrayBuffer()));
        const names = Object.keys(entries).filter((n) => !n.endsWith("/") && !n.split("/").pop()!.startsWith("."));
        if (names.length === 0) push({ name: f.name, year: label(yid), ok: false, message: "Zip-filen är tom" });
        for (const n of names.sort((a, b) => a.localeCompare(b, "sv", { numeric: true }))) {
          const base = n.split("/").pop()!;
          const r = await uploadFile(`/companies/${companyId}/years/${yid}/attachments`, base, entries[n]! as Uint8Array<ArrayBuffer>);
          push({ name: `${f.name} › ${base}`, year: label(yid), ok: r.ok, message: r.ok ? `${r.voucher}${r.duplicate ? " (fanns redan)" : ""}` : r.message ?? "Fel" });
        }
      } else {
        const r = await uploadFile(`/companies/${companyId}/years/${yearId}/attachments`, f.name, f);
        push({ name: f.name, year: label(yearId), ok: r.ok, message: r.ok ? `${r.voucher}${r.duplicate ? " (fanns redan)" : ""}` : r.message ?? "Fel" });
      }
    }
    setBusy(false);
    onDone();
  }

  const ok = items.filter((i) => i.ok).length;
  return (
    <section>
      <h2>Importera underlag</h2>
      <p className="muted">
        Välj zip-filer eller enskilda filer (PDF, JPG, PNG, GIF, HEIC) där filnamnet är verifikationens nummer, till exempel V12.pdf.
        Underlagen sparas för alltid och kopplas till verifikationen.
      </p>
      <div className="row">
        <label>
          År för lösa filer{" "}
          <select value={yearId} onChange={(e) => setYearId(e.target.value)}>
            {years.map((y) => <option key={y.id} value={y.id}>{y.start_date.slice(0, 4)}</option>)}
          </select>
        </label>
        <label className="button primary">
          {busy ? "Laddar upp …" : "Välj filer"}
          <input type="file" accept=".zip,application/pdf,image/*" multiple hidden disabled={busy || !yearId} onChange={(e) => upload(e.target.files)} />
        </label>
      </div>
      {items.length > 0 && (
        <>
          <p>{ok} av {items.length} underlag kopplade{busy ? " …" : "."}</p>
          <table>
            <thead><tr><th>Fil</th><th>År</th><th>Resultat</th></tr></thead>
            <tbody>
              {items.filter((i) => !i.ok).concat(items.filter((i) => i.ok)).map((i, n) => (
                <tr key={n}>
                  <td>{i.name}</td>
                  <td>{i.year}</td>
                  <td className={i.ok ? "ok" : "error"}>{i.message}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </section>
  );
}
