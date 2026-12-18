import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { applyTemplate, scaleRows, suggestionRows, templateById, TEMPLATES, type EventTemplate, type RuleResult } from "@aa/core";
import { api, attachmentUrl, parseKr, post, sek, shrinkImage, uploadFile, type InboxItem, type VoucherMatch, type Year } from "./api";
import { AttachmentViewer } from "./AttachmentViewer";
import { NewVoucher, type Prefill } from "./NewVoucher";

/** Filtyper som Claude kan läsa (samma som canInterpret i API:t). */
const INTERPRETABLE = ["application/pdf", "image/jpeg", "image/png", "image/gif", "image/webp"];

const statusText = (i: InboxItem) =>
  i.interpret_status === "pending" ? "Väntar på tolkning"
  : i.interpret_status === "running" ? "Tolkas …"
  : i.interpret_status === "done" ? "Klar att granska"
  : i.interpret_status === "skipped" ? (INTERPRETABLE.includes(i.content_type) ? "Inte tolkat, fråga Claude" : "Fyll i själv")
  : "Tolkningen misslyckades";

const cameraName = () => `kvitto-${new Date().toISOString().slice(0, 19).replace(/[-:T]/g, "")}.jpg`;

/**
 * Underlag att bokföra: en kö i datumordning. Underlag läggs till med fil eller mobilkamera,
 * tolkas av Claude och bokförs ett i taget efter granskning.
 */
export function Inbox({ companyId, years, onCount, onPosted }: { companyId: string; years: Year[]; onCount: (n: number) => void; onPosted: () => void }) {
  const [items, setItems] = useState<InboxItem[] | null>(null);
  const [showRejected, setShowRejected] = useState(false);
  const [rejected, setRejected] = useState<InboxItem[]>([]);
  const [openId, setOpenId] = useState<string | null>(null);
  const [uploading, setUploading] = useState("");
  const [messages, setMessages] = useState<string[]>([]);
  // Filer som redan finns: användaren kan välja att använda samma underlag till en verifikation till.
  const [dups, setDups] = useState<{ name: string; message: string; attachmentId: string }[]>([]);
  const running = useRef(new Set<string>());

  const load = useCallback(async () => {
    const list = await api<InboxItem[]>(`/companies/${companyId}/inbox`);
    setItems(list);
    onCount(list.length);
    return list;
  }, [companyId, onCount]);
  useEffect(() => {
    load();
  }, [load]);
  useEffect(() => {
    if (showRejected) api<InboxItem[]>(`/companies/${companyId}/inbox?status=rejected`).then(setRejected);
  }, [showRejected, companyId, items]);

  // Tolka underlag som väntar, två åt gången.
  useEffect(() => {
    if (!items) return;
    const waiting = items.filter((i) => i.interpret_status === "pending" && !running.current.has(i.id));
    const free = 2 - running.current.size;
    for (const i of waiting.slice(0, Math.max(0, free))) {
      running.current.add(i.id);
      post(`/companies/${companyId}/inbox/${i.id}/interpret`)
        .catch(() => undefined)
        .finally(() => {
          running.current.delete(i.id);
          load();
        });
    }
    // Uppdatera listan medan något tolkas i en annan flik.
    if (items.some((i) => i.interpret_status === "running") && running.current.size === 0) {
      const t = setTimeout(load, 4000);
      return () => clearTimeout(t);
    }
  }, [items, companyId, load]);

  async function upload(files: File[], fromCamera = false) {
    const msgs: string[] = [];
    const found: typeof dups = [];
    for (const [n, f0] of files.entries()) {
      setUploading(`Laddar upp ${n + 1} av ${files.length} …`);
      const f = await shrinkImage(f0);
      const name = fromCamera ? cameraName() : f.name;
      const r = await uploadFile(`/companies/${companyId}/inbox`, name, f);
      if (!r.ok && r.duplicate && r.attachmentId) found.push({ name, message: r.message ?? `${name} finns redan`, attachmentId: r.attachmentId });
      else if (!r.ok) msgs.push(r.message ?? `${name} kunde inte laddas upp`);
      else if (r.duplicate) msgs.push(`${name} finns redan i kön`);
    }
    setUploading("");
    setMessages(msgs);
    setDups(found);
    load();
  }

  async function copy(d: (typeof dups)[number]) {
    try {
      await post(`/companies/${companyId}/inbox/copy`, { attachmentId: d.attachmentId });
      setMessages([`${d.name} ligger nu i kön en gång till. Rätta beloppen till den del som ska bokföras.`]);
    } catch (e: any) {
      setMessages([e.body?.message ?? e.message]);
    }
    setDups(dups.filter((x) => x !== d));
    load();
  }

  const open = items?.find((i) => i.id === openId);
  if (openId && open) {
    const idx = items!.indexOf(open);
    return (
      <Review
        key={open.id}
        companyId={companyId}
        item={open}
        years={years}
        position={`${idx + 1} av ${items!.length}`}
        onClose={() => setOpenId(null)}
        onSkip={() => setOpenId(items![idx + 1]?.id ?? null)}
        onDone={async (msg) => {
          setMessages([msg]);
          onPosted();
          const list = await load();
          // Vidare till nästa underlag i datumordning.
          setOpenId(list[Math.min(idx, list.length - 1)]?.id ?? null);
        }}
        onChanged={load}
        notice={messages}
        clearNotice={() => setMessages([])}
      />
    );
  }

  return (
    <section className="inbox">
      <h2>Underlag att bokföra</h2>
      <div className="row">
        <label className="button primary">
          Ladda upp filer
          <input type="file" accept="application/pdf,image/*" multiple hidden onChange={(e) => { upload([...(e.target.files ?? [])]); e.target.value = ""; }} />
        </label>
        <label className="button primary mobile-only">
          Fota kvitto
          <input type="file" accept="image/*" capture="environment" hidden onChange={(e) => { upload([...(e.target.files ?? [])], true); e.target.value = ""; }} />
        </label>
        {items && items.length > 0 && <button onClick={() => setOpenId(items[0]!.id)}>Bokför nästa ({items.length})</button>}
        {uploading && <span className="muted small">{uploading}</span>}
      </div>
      {messages.length > 0 && <ul className="notice" onClick={() => setMessages([])}>{messages.map((m, i) => <li key={i}>{m}</li>)}</ul>}
      {dups.length > 0 && (
        <ul className="notice">
          {dups.map((d) => (
            <li key={d.attachmentId + d.name} className="row">
              <span>{d.message} Innehåller underlaget flera affärshändelser (till exempel två försäljningar) kan samma fil användas till flera verifikationer.</span>
              <button className="small-button" onClick={() => copy(d)}>Använd till en verifikation till</button>
              <button className="small-button" onClick={() => setDups(dups.filter((x) => x !== d))}>Nej</button>
            </li>
          ))}
        </ul>
      )}

      {!items ? <p className="muted">Laddar …</p> : items.length === 0 ? (
        <p className="muted">Inga underlag väntar. Ladda upp kvitton och fakturor, eller fota ett kvitto med mobilen.</p>
      ) : (
        <table className="vouchers">
          <thead><tr><th>Datum</th><th>Leverantör</th><th className="num">Belopp</th><th>Status</th></tr></thead>
          <tbody>
            {items.map((i) => (
              <tr key={i.id} className="clickable" onClick={() => setOpenId(i.id)}>
                <td>{i.doc_date ?? <span className="muted small">{i.created_at.slice(0, 10)}</span>}</td>
                <td>
                  {i.supplier ?? <span className="muted">{i.file_name}</span>}
                  {(i.copy_of_attachment || i.open_copies > 0 || i.shared_with) && <span className="badge" title="Samma fil används till flera verifikationer">delat underlag</span>}
                  {i.description && <div className="muted small">{i.description}</div>}
                </td>
                <td className="num">{i.total_ore != null ? sek(i.total_ore) : i.interpretation?.total != null ? `${i.interpretation.total} ${i.currency ?? ""}` : ""}</td>
                <td className={i.interpret_status === "failed" ? "error small" : "small"}>{statusText(i)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      <p className="small">
        <button className="link" onClick={() => setShowRejected(!showRejected)}>{showRejected ? "Dölj avvisade" : "Visa avvisade underlag"}</button>
      </p>
      {showRejected && (
        rejected.length === 0 ? <p className="muted small">Inga avvisade underlag.</p> : (
          <table className="vouchers">
            <tbody>
              {rejected.map((i) => (
                <tr key={i.id}>
                  <td>{i.doc_date ?? i.created_at.slice(0, 10)}</td>
                  <td><a href={attachmentUrl(companyId, i.attachment_id)} target="_blank" rel="noopener">{i.supplier ?? i.file_name}</a></td>
                  <td className="small muted">{i.reject_reason}</td>
                  <td className="nowrap">
                    <button className="small-button" onClick={() => post(`/companies/${companyId}/inbox/${i.id}/reopen`).then(load)}>Tillbaka till kön</button>{" "}
                    <button className="small-button" onClick={() => api(`/companies/${companyId}/inbox/${i.id}`, { method: "DELETE" }).then(load)}>Ta bort</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )
      )}
    </section>
  );
}

interface Fields { doc_date: string; supplier: string; invoice_no: string; description: string; total: string; vat: string }

const fieldsOf = (i: InboxItem): Fields => ({
  doc_date: i.doc_date ?? "",
  supplier: i.supplier ?? "",
  invoice_no: i.invoice_no ?? "",
  description: i.description ?? "",
  total: i.total_ore != null ? sek(i.total_ore) : "",
  vat: i.vat_ore != null ? sek(i.vat_ore) : "",
});

/** Granskning av ett underlag: dokumentet bredvid de tolkade uppgifterna och konteringsförslaget. */
function Review({ companyId, item, years, position, onClose, onSkip, onDone, onChanged, notice, clearNotice }: {
  companyId: string; item: InboxItem; years: Year[]; position: string;
  onClose: () => void; onSkip: () => void; onDone: (msg: string) => void; onChanged: () => void;
  notice: string[]; clearNotice: () => void;
}) {
  const [detail, setDetail] = useState<(InboxItem & { matches: VoucherMatch[] }) | null>(null);
  const [fields, setFields] = useState<Fields>(fieldsOf(item));
  const [applied, setApplied] = useState<Fields>(fieldsOf(item));
  const [rejecting, setRejecting] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [reason, setReason] = useState("Dubblett");
  const [error, setError] = useState("");
  const [zoom, setZoom] = useState(false);
  const [persons, setPersons] = useState(item.interpretation?.proposal?.persons ? String(item.interpretation.proposal.persons) : "");

  useEffect(() => {
    setFields(fieldsOf(item));
    setApplied(fieldsOf(item));
    setPersons(item.interpretation?.proposal?.persons ? String(item.interpretation.proposal.persons) : "");
  }, [item.interpret_status]); // eslint-disable-line react-hooks/exhaustive-deps

  const it = item.interpretation;
  const total = parseKr(applied.total);
  const vat = applied.vat.trim() ? parseKr(applied.vat) : null;

  useEffect(() => {
    const q = new URLSearchParams();
    if (total) q.set("total_ore", String(total));
    if (applied.doc_date) q.set("date", applied.doc_date);
    api(`/companies/${companyId}/inbox/${item.id}?${q}`).then(setDetail);
  }, [companyId, item.id, item.interpret_status, total, applied.doc_date]);

  // Händelsemall: raderna räknas av regelmotorn när historiken saknar liknande underlag (och alltid för måltidsrepresentation,
  // där momsavdraget beror på antalet personer).
  const proposal = it?.proposal;
  // Användaren kan välja en annan mall; då räknas förslaget om av regelmotorn.
  const [chosen, setChosen] = useState<string | null>(null);
  const template = templateById(chosen ?? proposal?.template_id);
  const useRules = !!template && !!proposal && !!total && (!!chosen || proposal.level === "template" || template.vat === "representation_meal");
  const nPersons = Number(persons) > 0 ? Math.floor(Number(persons)) : null;
  const rules: RuleResult | null = useMemo(
    () => (useRules ? applyTemplate(template!, { date: applied.doc_date || new Date().toISOString().slice(0, 10), total: total!, vat, paymentAccount: proposal!.payment_account, persons: nPersons }) : null),
    [useRules, template, applied.doc_date, total, vat, proposal, nPersons],
  );

  // Förslaget räknas om när totalbelopp eller moms rättas.
  const prefill: Prefill = useMemo(() => {
    let rows = rules ? rules.rows : it ? suggestionRows(it.suggestion.rows) : [];
    if (!rules && rows.length && total && (total !== item.total_ore || vat !== item.vat_ore)) rows = scaleRows(rows, total, vat);
    return {
      date: applied.doc_date || undefined,
      text: it?.suggestion.text ?? (applied.supplier ? `${applied.supplier}${applied.description ? `, ${applied.description}` : ""}` : ""),
      rows: rows.map((r) => ({ account: r.account, amount_ore: r.amount })),
    };
  }, [it, rules, applied, total, vat, item.total_ore, item.vat_ore]);

  const year = years.find((y) => applied.doc_date >= y.start_date && applied.doc_date <= y.end_date);
  const blockers = [
    ...(applied.doc_date && !year ? [`Det finns inget räkenskapsår för ${applied.doc_date}. Skapa det först med knappen Nytt räkenskapsår.`] : []),
    ...(year?.locked_at ? [`Räkenskapsåret ${year.start_date.slice(0, 4)} är låst.`] : []),
  ];

  const reviewed = () => ({
    doc_date: fields.doc_date || null,
    supplier: fields.supplier,
    invoice_no: fields.invoice_no,
    description: fields.description,
    total_ore: parseKr(fields.total),
    vat_ore: fields.vat.trim() ? parseKr(fields.vat) : null,
  });
  const set = (k: keyof Fields) => (e: React.ChangeEvent<HTMLInputElement>) => setFields({ ...fields, [k]: e.target.value });
  const apply = () => setApplied(fields);
  const changed = JSON.stringify(fields) !== JSON.stringify(applied);

  // Underlag som inte är tolkade (ingen API-nyckel när de laddades upp, eller tolkningen misslyckades) kan skickas till Claude i efterhand.
  const [asking, setAsking] = useState(false);
  const canAsk = INTERPRETABLE.includes(item.content_type);
  async function askClaude() {
    setError("");
    setAsking(true);
    try {
      await post(`/companies/${companyId}/inbox/${item.id}/interpret`);
    } catch (e: any) {
      setError(e.body?.error ?? e.message);
    } finally {
      setAsking(false);
      onChanged();
    }
  }

  async function act(fn: () => Promise<string>) {
    setError("");
    try {
      onDone(await fn());
    } catch (e: any) {
      setError(e.body?.errors?.join(" ") ?? e.body?.error ?? e.message);
    }
  }

  const file = { id: item.attachment_id, file_name: item.file_name, content_type: item.content_type };
  const url = attachmentUrl(companyId, item.attachment_id);
  const pending = item.interpret_status === "pending" || item.interpret_status === "running";

  return (
    <section className="review">
      <div className="row">
        <button className="small-button" onClick={onClose}>‹ Till kön</button>
        <span className="muted small">Underlag {position}</span>
        <span className="spacer" />
        <button className="small-button" onClick={onSkip}>Hoppa över</button>
      </div>
      {notice.length > 0 && <p className="notice" role="status" onClick={clearNotice}>{notice.join(" ")}</p>}

      <div className="review-grid">
        <div className="review-doc">
          {item.content_type === "application/pdf" ? <iframe src={url} title={item.file_name} />
            : item.content_type.startsWith("image/") ? <img src={url} alt={item.file_name} onClick={() => setZoom(true)} />
            : <p className="pad"><a href={url} target="_blank" rel="noopener">Öppna {item.file_name}</a></p>}
          <div className="small"><button className="link" onClick={() => setZoom(true)}>Visa större</button> · <span className="muted">{item.file_name}</span></div>
        </div>

        <div>
          <h3>1. Kontrollera underlaget</h3>
          {(pending || asking) && <p className="muted">Claude läser underlaget … (brukar ta 10–30 sekunder)</p>}
          {item.interpret_error && !asking && <p className="warning small">{item.interpret_error}</p>}
          {!it && !pending && !asking && canAsk && (
            <p className="row">
              <button className="small-button" onClick={askClaude}>Fråga Claude</button>
              <span className="muted small">Claude läser av underlaget och föreslår uppgifter och kontering.</span>
            </p>
          )}
          {it?.warnings.map((w, i) => <p key={i} className="warning small">⚠ {w}</p>)}
          {(item.shared_with || item.open_copies > 0) && (
            <p className="notice small">
              Samma fil används till flera verifikationer.
              {item.shared_with && <> Den är redan underlag till {item.shared_with}.</>}
              {item.open_copies > 0 && <> {item.open_copies === 1 ? "En kopia till" : `${item.open_copies} kopior till`} ligger i kön.</>}
              {" "}Bokför bara den del av underlaget som hör till den här verifikationen och skriv gärna i texten vilken del det gäller.
            </p>
          )}
          <div className="fields">
            <label>Datum<input type="date" value={fields.doc_date} onChange={set("doc_date")} onBlur={apply} /></label>
            <label>Leverantör<input value={fields.supplier} onChange={set("supplier")} onBlur={apply} /></label>
            <label>Fakturanr<input value={fields.invoice_no} onChange={set("invoice_no")} /></label>
            <label>Beskrivning<input value={fields.description} onChange={set("description")} onBlur={apply} /></label>
            <label>Att betala (kr)<input className="num" inputMode="decimal" value={fields.total} onChange={set("total")} onBlur={apply} /></label>
            <label>Varav moms (kr)<input className="num" inputMode="decimal" value={fields.vat} onChange={set("vat")} onBlur={apply} /></label>
          </div>
          {it && it.currency && it.currency.toUpperCase() !== "SEK" && (
            <p className="warning small">Underlaget är i {it.currency} ({it.total} {it.currency}). Fyll i beloppet i kronor som det drogs från kontot.</p>
          )}
          {changed && <button className="small-button" onClick={apply}>Räkna om förslaget</button>}
          {it?.vat_lines && it.vat_lines.length > 1 && (
            <p className="muted small">Moms per sats: {it.vat_lines.map((l) => `${l.rate} %: ${l.vat.toFixed(2).replace(".", ",")} kr`).join(" · ")}</p>
          )}

          {detail && detail.matches.length > 0 && (
            <div className="matches">
              <strong className="small">Redan bokfört? Verifikationer med samma belopp:</strong>
              {detail.matches.map((m) => (
                <div key={m.id} className="row small">
                  <span>{m.year} {m.series}{m.number} · {m.date} · {m.text}{m.attachment_count > 0 && <span className="badge">har underlag</span>}</span>
                  <button className="small-button" onClick={() => act(async () => {
                    const r = await post<{ voucher: string }>(`/companies/${companyId}/inbox/${item.id}/link`, { voucherId: m.id, reviewed: reviewed() });
                    return `Underlaget är kopplat till ${r.voucher} (${m.year}).`;
                  })}>Koppla till {m.series}{m.number}</button>
                </div>
              ))}
            </div>
          )}

          <h3>2. Kontering</h3>
          {it && proposal ? (
            <ProposalInfo it={it} proposal={proposal} template={template ?? null} chosen={!!chosen} rules={rules} persons={persons} setPersons={setPersons} choose={setChosen} />
          ) : it && (
            <p className="muted small">
              {it.suggestion.based_on ? <>Förslaget bygger på <strong>{it.suggestion.based_on}</strong>. </> : null}
              {it.suggestion.explanation}
            </p>
          )}
          <NewVoucher
            key={JSON.stringify(prefill)}
            companyId={companyId}
            year={year}
            prefill={prefill}
            heading={null}
            allowAttachments={false}
            extraErrors={blockers}
            onCancel={onClose}
            onSubmit={async (v) => {
              const r = await post<{ series: string; number: number }>(`/companies/${companyId}/inbox/${item.id}/post`, { voucher: v, reviewed: reviewed() });
              return `${r.series}${r.number} är bokförd med underlaget ${item.file_name}.`;
            }}
            onDone={onDone}
          />

          <div className="row">
            {it && !pending && !asking && <button className="small-button" onClick={askClaude}>Tolka igen</button>}
            <button
              className="small-button"
              title="För underlag med flera affärshändelser, till exempel två försäljningar på samma pdf. Ett nytt ärende med samma fil läggs i kön."
              onClick={async () => {
                setError("");
                try {
                  await post(`/companies/${companyId}/inbox/copy`, { itemId: item.id });
                  onChanged();
                } catch (e: any) {
                  setError(e.body?.message ?? e.message);
                }
              }}
            >Använd till en verifikation till</button>
            {!rejecting ? <button className="small-button" onClick={() => setRejecting(true)}>Avvisa …</button> : (
              <span className="row">
                <select value={reason} onChange={(e) => setReason(e.target.value)}>
                  <option>Dubblett</option>
                  <option>Inte ett underlag</option>
                  <option>Privat utgift</option>
                  <option>Påminnelse, fakturan finns redan</option>
                </select>
                <button className="small-button" onClick={() => act(async () => {
                  await post(`/companies/${companyId}/inbox/${item.id}/reject`, { reason, reviewed: reviewed() });
                  return `${item.file_name} är avvisat (${reason}). Filen finns kvar under Visa avvisade underlag.`;
                })}>Avvisa</button>
              </span>
            )}
            <span className="spacer" />
            {!deleting ? <button className="small-button" onClick={() => setDeleting(true)}>Ta bort …</button> : (
              <span className="row">
                <span className="small">Ta bort {item.file_name} helt?</span>
                <button className="small-button danger" onClick={() => act(async () => {
                  await api(`/companies/${companyId}/inbox/${item.id}`, { method: "DELETE" });
                  return `${item.file_name} är borttaget.`;
                })}>Ja, ta bort</button>
                <button className="small-button" onClick={() => setDeleting(false)}>Avbryt</button>
              </span>
            )}
          </div>
          {error && <p className="error">{error}</p>}
        </div>
      </div>
      {zoom && <AttachmentViewer companyId={companyId} title={item.supplier ?? "Underlag"} files={[file]} onClose={() => setZoom(false)} />}
    </section>
  );
}

type Interp = NonNullable<InboxItem["interpretation"]>;

/**
 * Varifrån konteringsförslaget kommer och hur säkert det är: egen historik (grön), händelsemall (gul)
 * eller bara Claudes bedömning (orange). Regler som slagit till, frågor och länkar till källorna visas här.
 */
function ProposalInfo({ it, proposal, template, chosen, rules, persons, setPersons, choose }: {
  it: Interp; proposal: NonNullable<Interp["proposal"]>; template: EventTemplate | null; chosen: boolean; rules: RuleResult | null;
  persons: string; setPersons: (v: string) => void; choose: (id: string | null) => void;
}) {
  const warnings = [...(chosen ? [] : proposal.checks), ...(rules?.warnings ?? [])];
  const level = chosen ? "template" : warnings.length || (rules?.questions.length ?? 0) ? "uncertain" : proposal.level;
  const heading =
    chosen ? <>Du har valt mallen <strong>{template?.name}</strong>.</>
    : proposal.level === "history" ? <>Som tidigare: bygger på <strong>{it.suggestion.based_on}</strong>.</>
    : proposal.level === "template" ? <>Ny typ av händelse. Förslaget följer mallen <strong>{template?.name}</strong>.</>
    : <>Inget liknande i historiken och ingen mall passar. Välj en mall nedan eller kontrollera kontona noga.</>;
  const alternatives = (template?.alternatives ?? []).map((id) => templateById(id)).filter((t): t is EventTemplate => !!t);
  const sources = [...(rules?.sources ?? []), ...proposal.sources].filter((s, i, a) => a.findIndex((x) => x.url === s.url) === i);
  return (
    <div className={`proposal level-${level}`}>
      <p className="small">{heading}{proposal.level !== "history" && proposal.seller_country && proposal.seller_country !== "SE" ? ` Säljaren finns i ${proposal.seller_country}.` : ""}</p>
      {proposal.sni && <p className="muted small">Bransch enligt SCB: {proposal.sni.text} (SNI {proposal.sni.code}){proposal.sni.name ? `, ${proposal.sni.name}` : ""}.</p>}
      {proposal.sni_error && <p className="muted small">Branschen kunde inte hämtas: {proposal.sni_error}.</p>}
      {proposal.level !== "template" && <p className="muted small">{it.suggestion.explanation}</p>}
      {rules?.notes.map((n, i) => <p key={i} className="small">{n}</p>)}
      {rules?.questions.map((q) => (
        <label key={q.id} className="small question">{q.text}
          <input type="number" min={1} inputMode="numeric" value={persons} onChange={(e) => setPersons(e.target.value)} style={{ width: "5em" }} />
        </label>
      ))}
      {rules && !rules.questions.length && persons && (
        <label className="small question">Antal personer
          <input type="number" min={1} inputMode="numeric" value={persons} onChange={(e) => setPersons(e.target.value)} style={{ width: "5em" }} />
        </label>
      )}
      {warnings.map((w, i) => <p key={i} className="warning small">⚠ {w}</p>)}
      <p className="small row">
        {alternatives.map((a) => <button key={a.id} className="small-button" onClick={() => choose(a.id)}>{a.name}</button>)}
        <select value="" onChange={(e) => e.target.value && choose(e.target.value)} aria-label="Välj annan mall">
          <option value="">{template ? "Annan mall …" : "Välj mall …"}</option>
          {TEMPLATES.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
        </select>
        {chosen && <button className="link" onClick={() => choose(null)}>Tillbaka till förslaget</button>}
      </p>
      {sources.length > 0 && (
        <p className="small sources">Källor: {sources.map((s, i) => <span key={s.url}>{i > 0 && " · "}<a href={s.url} target="_blank" rel="noopener">{s.title}</a></span>)}</p>
      )}
    </div>
  );
}
