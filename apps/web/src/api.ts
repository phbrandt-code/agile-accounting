export class ApiError extends Error {
  constructor(public status: number, public body: any) {
    super(body?.error ?? body?.message ?? `HTTP ${status}`);
  }
}

export async function api<T = any>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(`/api${path}`, { credentials: "same-origin", ...init });
  const body = res.headers.get("content-type")?.includes("json") ? await res.json() : await res.text();
  if (!res.ok) throw new ApiError(res.status, body);
  return body as T;
}

export const post = <T = any>(path: string, data?: unknown) =>
  api<T>(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: data === undefined ? undefined : JSON.stringify(data) });

export interface Company { id: string; org_nr: string; name: string; form: string; role: string }
export interface Year { id: string; start_date: string; end_date: string; locked_at: string | null; voucher_count: number; result_ore: number }
export interface VoucherRow { row_no: number; account: string; account_name: string | null; amount_ore: number; text: string | null }
export interface Attachment { id: string; file_name: string; content_type: string }
export interface Voucher { id: string; series: string; number: number; date: string; text: string; registered_at: string; source: string; rows: VoucherRow[]; attachments: Attachment[]; corrected_by: string | null; corrects: string | null }

export const attachmentUrl = (companyId: string, id: string) => `/api/companies/${companyId}/attachments/${id}`;

export async function uploadFile(path: string, name: string, data: BlobPart): Promise<{ ok: boolean; message?: string; voucher?: string; duplicate?: boolean }> {
  try {
    return await api(`${path}?name=${encodeURIComponent(name)}`, { method: "POST", headers: { "Content-Type": "application/octet-stream" }, body: new Blob([data]) });
  } catch (e: any) {
    return { ok: false, message: e.body?.message ?? e.message };
  }
}
export interface Issue { level: "error" | "warning"; code: string; message: string; line?: number }
export interface ImportResult { ok: boolean; companyId?: string; summary: { year?: { start: string; end: string }; voucherCount: number; program?: string }; issues: Issue[] }
export interface Balances {
  balance: { account: string; name: string | null; ib: number; period: number; ub: number }[];
  income: { account: string; name: string | null; period: number }[];
  result_ore: number;
}

export function sek(ore: number): string {
  const sign = ore < 0 ? "−" : "";
  const abs = Math.abs(ore);
  return `${sign}${String(Math.floor(abs / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, " ")},${String(abs % 100).padStart(2, "0")}`;
}

export interface Account { number: string; name: string; uses: number }
export interface LedgerLine { voucher_id: string; series: string; number: number; date: string; text: string; amount_ore: number; row_text: string | null; balance: number }
export interface Ledger { account: { number: string; name: string }; opening: number; closing: number; lines: LedgerLine[] }

/** Tolkar belopp som användaren skriver: "1 234,50" -> 123450 öre. */
export function parseKr(text: string): number | null {
  const s = text.replace(/[\s\u00a0]/g, "").replace(/kr$/i, "").replace(",", ".");
  if (!s) return null;
  if (!/^-?\d+(\.\d{1,2})?$/.test(s)) return null;
  const neg = s.startsWith("-");
  const [kr, ore = ""] = s.replace("-", "").split(".");
  const v = Number(kr) * 100 + Number(ore.padEnd(2, "0"));
  return neg ? -v : v;
}
