import { useEffect, useState } from 'react';

// Juros dos empréstimos de sócios: SELIC diária oficial (Banco Central, série 11),
// composta por dia útil, a partir de 10/12/2026 qualquer que seja a data do empréstimo.
export const INTEREST_START = '2026-12-10';

/** Taxa de um dia útil: date em YYYY-MM-DD, rate em fração (0,050788% = 0.00050788). */
export type DailyRate = { date: string; rate: number };

export type LedgerEntry = { id: string; entry_date: string; kind: 'Empréstimo' | 'Devolução'; amount: number };
/** Situação de um empréstimo: balance = valor + juros − devoluções abatidas dele. */
export type LoanState = { interest: number; paid: number; balance: number; days: number };

const cents = (v: number) => Math.round((v + Number.EPSILON) * 100) / 100;

/**
 * Juros e saldo de cada empréstimo de UM sócio até a data `asOf`. Cada empréstimo rende sozinho, com
 * juros sobre juros; a taxa do dia D remunera de D até o dia seguinte, então o dia `asOf` ainda não rende.
 * Devolução abate do empréstimo mais antigo em aberto (valor e juros); se sobrar, passa para o próximo.
 * `entries` deve vir em ordem de data. `balance` negativo = a empresa devolveu a mais.
 */
export function computeLoans(entries: LedgerEntry[], rates: DailyRate[], asOf: string) {
  const loans: { id: string; amount: number; paid: number; balance: number; days: number }[] = [];
  let credit = 0, k = 0;
  const accrueUntil = (limit: string) => {
    for (; k < rates.length && rates[k].date < limit; k++) {
      const { date, rate } = rates[k];
      if (date < INTEREST_START || date >= asOf) continue;
      for (const x of loans) if (x.balance > 0) { x.balance += x.balance * rate; x.days += 1; }
    }
  };
  const payFrom = () => {
    for (const x of loans) {
      if (credit <= 0) break;
      x.balance = cents(x.balance);
      const part = Math.min(credit, x.balance);
      if (part <= 0) continue;
      x.balance = cents(x.balance - part);
      x.paid = cents(x.paid + part);
      credit = cents(credit - part);
    }
  };
  for (const e of entries) {
    accrueUntil(e.entry_date);
    if (e.kind === 'Empréstimo') loans.push({ id: e.id, amount: e.amount, paid: 0, balance: e.amount, days: 0 });
    else credit = cents(credit + e.amount);
    payFrom();
  }
  accrueUntil(asOf);
  const byId = new Map<string, LoanState>();
  let balance = -credit, interest = 0;
  for (const x of loans) {
    const b = cents(x.balance);
    const i = cents(b + x.paid - x.amount);
    byId.set(x.id, { interest: i, paid: x.paid, balance: b, days: x.days });
    balance += b; interest += i;
  }
  return { byId, balance: cents(balance), interest: cents(interest) };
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
