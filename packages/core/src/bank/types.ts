import type { Ore } from "../money";

/** En rad på kontoutdraget. Belopp i öre: insättning positivt, uttag negativt. */
export interface BankTransaction {
  /** Bokföringsdag på banken, YYYY-MM-DD. */
  date: string;
  /** Transaktionsdag (köpdag), om banken anger en annan än bokföringsdagen. */
  transactionDate?: string;
  valueDate?: string;
  text: string;
  reference?: string;
  amount: Ore;
  /** Saldo efter transaktionen, om banken anger det. */
  balance?: Ore;
  /** Bankens egen id för posten (camt.053), används för att känna igen dubbletter. */
  bankRef?: string;
}

export interface BankStatement {
  format: "camt053" | "csv" | "html" | "xlsx";
  /** Kontonummer eller IBAN enligt filen, om det framgår. */
  account?: string;
  currency?: string;
  /** Saldo före första och efter sista posten, om det framgår. */
  opening?: { date: string; amount: Ore };
  closing?: { date: string; amount: Ore };
  /** Sorterade på datum, äldst först. */
  transactions: BankTransaction[];
  warnings: string[];
  /** Vilka kolumner som användes (tabellformat), för att visa användaren. */
  columns?: Record<string, string>;
}
