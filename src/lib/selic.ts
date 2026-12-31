import { useEffect, useState } from 'react';

// Juros dos empréstimos de sócios: SELIC diária oficial (Banco Central, série 11),
// composta por dia útil, a partir de 10/12/2026 qualquer que seja a data do empréstimo.
export const INTEREST_START = '2026-12-10';

/** Taxa de um dia útil: date em YYYY-MM-DD, rate em fração (0,050788% = 0.00050788). */
export type DailyRate = { date: string; rate: number };

export type LedgerEntry = { id: string; entry_date: string; kind: 'Empréstimo' | 'Devolução'; amount: number };
export type LedgerRow<T> =
  | { type: 'entry'; entry: T; date: string; balance: number }
  | { type: 'interest'; id: string; date: string; from: string; days: number; amount: number; balance: number };

const cents = (v: number) => Math.round((v + Number.EPSILON) * 100) / 100;
const monthEnd = (d: string) => {
  const [y, m] = d.split('-').map(Number);
  return `${d.slice(0, 7)}-${String(new Date(y, m, 0).getDate()).padStart(2, '0')}`;
};

/**
 * Extrato de UM sócio até a data `asOf`. A taxa do dia D remunera de D até o dia seguinte, então o
 * dia `asOf` ainda não rende. Os juros são lançados no fim de cada mês, antes de cada devolução e em
 * `asOf`; lançados, passam a compor o saldo (juros sobre juros) até a quitação.
 * `entries` deve vir em ordem de data.
 */
export function buildLedger<T extends LedgerEntry>(entries: T[], rates: DailyRate[], asOf: string) {
  const rows: LedgerRow<T>[] = [];
  let balance = 0, accrued = 0, days = 0, from = '', interest = 0, k = 0;
  const post = (date: string) => {
    const amount = cents(accrued);
    if (amount > 0) {
      balance = cents(balance + amount);
      interest = cents(interest + amount);
      rows.push({ type: 'interest', id: `juros-${date}-${rows.length}`, date, from, days, amount, balance });
    }
    accrued = 0; days = 0; from = '';
  };
  // Rende os dias úteis anteriores a `limit`, lançando os juros na virada de cada mês.
  const accrueUntil = (limit: string) => {
    for (; k < rates.length && rates[k].date < limit; k++) {
      const { date, rate } = rates[k];
      if (date < INTEREST_START || date >= asOf) continue;
      if (from && date.slice(0, 7) !== from.slice(0, 7)) post(monthEnd(from));
      if (balance <= 0) continue;
      if (!from) from = date;
      accrued += (balance + accrued) * rate;
      days += 1;
    }
    if (from && limit.slice(0, 7) > from.slice(0, 7)) post(monthEnd(from));
  };
  for (const e of entries) {
    accrueUntil(e.entry_date);
    if (e.kind === 'Devolução') post(e.entry_date);
    balance = cents(balance + (e.kind === 'Empréstimo' ? e.amount : -e.amount));
    rows.push({ type: 'entry', entry: e, date: e.entry_date, balance });
  }
  accrueUntil(asOf);
  post(asOf);
  return { rows, balance, interest };
}

const CACHE_KEY = 'selic:diaria';
const readCache = (): DailyRate[] => {
  try { return JSON.parse(localStorage.getItem(CACHE_KEY) ?? '[]') as DailyRate[]; } catch { return []; }
};
const br = (iso: string) => iso.split('-').reverse().join('/');

/** SELIC diária desde o início dos juros. Se o Banco Central não responder, usa a última cópia deste navegador. */
export function useSelic() {
  const [rates, setRates] = useState<DailyRate[]>(readCache);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  useEffect(() => {
    let alive = true;
    (async () => {
      const today = new Date().toLocaleDateString('en-CA');
      try {
        const res = await fetch(`https://api.bcb.gov.br/dados/serie/bcdata.sgs.11/dados?formato=json&dataInicial=${br(INTEREST_START)}&dataFinal=${br(today)}`);
        if (!res.ok) throw new Error(`o Banco Central respondeu ${res.status}`);
        const data = (await res.json()) as { data: string; valor: string }[];
        const list = data.map((x) => ({ date: x.data.split('/').reverse().join('-'), rate: Number(x.valor) / 100 }))
          .sort((a, b) => a.date.localeCompare(b.date));
        if (list.length === 0 || list.some((x) => !/^\d{4}-\d{2}-\d{2}$/.test(x.date) || !isFinite(x.rate) || x.rate < 0)) throw new Error('resposta inválida');
        if (!alive) return;
        setRates(list);
        try { localStorage.setItem(CACHE_KEY, JSON.stringify(list)); } catch { /* sem espaço: segue sem cópia */ }
      } catch (e: any) {
        if (alive) setError(e?.message ?? 'falha de conexão');
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => { alive = false; };
  }, []);
  const last = rates.length ? rates[rates.length - 1] : null;
  return { rates, loading, error, lastDate: last?.date ?? null, yearly: last ? (Math.pow(1 + last.rate, 252) - 1) * 100 : null };
}
