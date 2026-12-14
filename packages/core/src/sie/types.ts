import type { Ore } from "../money";

/** Datum som "YYYY-MM-DD". */
export type IsoDate = string;

export interface SieAccount {
  number: string;
  name: string;
  /** #KTYP: T (tillgång), S (skuld), K (kostnad), I (intäkt) */
  type?: "T" | "S" | "K" | "I";
  sru?: string;
}

export interface SieYear {
  /** 0 = aktuellt år, -1 = föregående osv. */
  index: number;
  start: IsoDate;
  end: IsoDate;
}

export interface SieBalance {
  yearIndex: number;
  account: string;
  amount: Ore;
  quantity?: number;
}

export interface SieTransaction {
  account: string;
  /** Objektlista {dim obj ...} som par. */
  objects: Array<[string, string]>;
  amount: Ore;
  date?: IsoDate;
  text?: string;
  quantity?: number;
  sign?: string;
}

export interface SieVoucher {
  series: string;
  number: string;
  date: IsoDate;
  text: string;
  registeredAt?: IsoDate;
  sign?: string;
  rows: SieTransaction[];
  /** Rader som #BTRANS/#RTRANS (borttagna/tillagda i efterhand) sparas för spårbarhet. */
  supplementaryRows: Array<SieTransaction & { kind: "BTRANS" | "RTRANS" }>;
  line: number;
}

export interface SieFile {
  flag?: number;
  program?: { name: string; version: string };
  format?: string;
  generated?: { date: IsoDate; sign?: string };
  sieType?: number;
  orgNr?: string;
  companyName?: string;
  companyType?: string;
  chartType?: string;
  currency?: string;
  years: SieYear[];
  accounts: Map<string, SieAccount>;
  openingBalances: SieBalance[]; // #IB
  closingBalances: SieBalance[]; // #UB
  results: SieBalance[]; // #RES
  vouchers: SieVoucher[];
  /** Taggar som inte tolkas men som inte heller är fel. */
  unknownTags: Map<string, number>;
  warnings: SieIssue[];
}

export interface SieIssue {
  level: "error" | "warning";
  code: string;
  message: string;
  line?: number;
}
