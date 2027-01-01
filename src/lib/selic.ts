import { useEffect, useState } from 'react';

// Juros dos empréstimos de sócios, por dias corridos: valor × SELIC do mês ÷ dias do mês × dias.
// Contam a partir de 10/12/2026, qualquer que seja a data do empréstimo, e entram no saldo na virada do mês.
export const INTEREST_START = '2026-12-10';

// Taxas do mês inteiro de dezembro/2026, para fechar a SELIC daquele mês.
const RATES_FROM = '2026-12-01';

/** Taxa de um dia útil (Banco Central, série 11): date em YYYY-MM-DD, rate em fração (0,050788% = 0.00050788). */
export type DailyRate = { date: string; rate: number };

export type LedgerEntry = { id: string; entry_date: string; kind: 'Empréstimo' | 'Devolução'; amount: number };
/** Situação de um empréstimo: balance = valor + juros − devoluções abatidas dele. */
export type LoanState = { interest: number; paid: number; balance: number; days: number };

const cents = (v: number) => Math.round((v + Number.EPSILON) * 100) / 100;

const DAY = 86400000;
const toDay = (iso: string) => Date.parse(`${iso}T00:00:00Z`) / DAY;
const toIso = (day: number) => new Date(day * DAY).toISOString().slice(0, 10);
const nextMonth = (iso: string) => {
  const [y, m] = iso.split('-').map(Number);
  return toIso(Date.UTC(y, m, 1) / DAY);
};
export const daysInMonth = (iso: string) => toDay(nextMonth(iso)) - toDay(`${iso.slice(0, 7)}-01`);

// Feriados bancários nacionais (só para prever os dias úteis que faltam no mês).
function isHoliday(iso: string) {
  if (['01-01', '04-21', '05-01', '09-07', '10-12', '11-02', '11-15', '11-20', '12-25'].includes(iso.slice(5))) return true;
  const y = Number(iso.slice(0, 4));
  const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4;
  const f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
  const easter = Date.UTC(y, Math.floor((h + l - 7 * m + 114) / 31) - 1, ((h + l - 7 * m + 114) % 31) + 1) / DAY;
  return [-48, -47, -2, 60].includes(toDay(iso) - easter); // Carnaval, Sexta-feira Santa e Corpus Christi
}

/**
 * SELIC do mês (fração): taxas diárias publicadas acumuladas. Os dias úteis ainda não publicados entram
 * com a última taxa conhecida; por isso o mês em andamento é previsão e se ajusta sozinho.
 */
export function monthSelic(rates: DailyRate[], iso: string): { rate: number; forecast: boolean } {
  const last = rates[rates.length - 1];
  if (!last) return { rate: 0, forecast: true };
  const ym = iso.slice(0, 7);
  let factor = 1, forecast = false;
  for (const r of rates) if (r.date.slice(0, 7) === ym) factor *= 1 + r.rate;
  for (let d = Math.max(toDay(`${ym}-01`), toDay(last.date) + 1); d < toDay(nextMonth(iso)); d++) {
    const weekday = new Date(d * DAY).getUTCDay();
    if (weekday === 0 || weekday === 6 || isHoliday(toIso(d))) continue;
    factor *= 1 + last.rate;
    forecast = true;
  }
  return { rate: factor - 1, forecast };
}

/**
 * Juros e saldo de cada empréstimo de UM sócio até a data `asOf`. Conta o dia do empréstimo e não conta
 * o dia `asOf`. Dentro do mês o juro é simples; na virada do mês ele entra no saldo e passa a render.
 * Devolução abate do empréstimo mais antigo em aberto (valor e juros); se sobrar, passa para o próximo.
 * `entries` deve vir em ordem de data. `balance` negativo = a empresa devolveu a mais.
 */
export function computeLoans(entries: LedgerEntry[], rates: DailyRate[], asOf: string) {
  const loans: { id: string; amount: number; paid: number; base: number; accrued: number; days: number }[] = [];
  let credit = 0, cur = INTEREST_START;
  const accrueUntil = (date: string) => {
    const limit = date < asOf ? date : asOf;
    while (cur < limit) {
      const turn = nextMonth(cur);
      const end = turn < limit ? turn : limit;
      const days = toDay(end) - toDay(cur);
      const daily = monthSelic(rates, cur).rate / daysInMonth(cur);
      for (const x of loans) {
        if (x.base > 0) { x.accrued += x.base * daily * days; x.days += days; }
        if (end === turn) { x.base = cents(x.base + x.accrued); x.accrued = 0; }
      }
      cur = end;
    }
  };
  const payFrom = () => {
    for (const x of loans) {
      if (credit <= 0) break;
      const due = cents(x.base + x.accrued);
      const part = Math.min(credit, due);
      if (part <= 0) continue;
      x.base = cents(due - part);
      x.accrued = 0;
      x.paid = cents(x.paid + part);
      credit = cents(credit - part);
    }
  };
  for (const e of entries) {
    accrueUntil(e.entry_date);
    if (e.kind === 'Empréstimo') loans.push({ id: e.id, amount: e.amount, paid: 0, base: e.amount, accrued: 0, days: 0 });
    else credit = cents(credit + e.amount);
    payFrom();
  }
  accrueUntil(asOf);
  const byId = new Map<string, LoanState>();
  let balance = -credit, interest = 0;
  for (const x of loans) {
    const b = cents(x.base + x.accrued);
    const i = cents(b + x.paid - x.amount);
    byId.set(x.id, { interest: i, paid: x.paid, balance: b, days: x.days });
    balance += b; interest += i;
  }
  return { byId, balance: cents(balance), interest: cents(interest) };
}

const CACHE_KEY = 'selic:diaria:v2';
const readCache = (): DailyRate[] => {
  try { return JSON.parse(localStorage.getItem(CACHE_KEY) ?? '[]') as DailyRate[]; } catch { return []; }
};
const br = (iso: string) => iso.split('-').reverse().join('/');

/** SELIC diária desde dezembro/2026. Se o Banco Central não responder, usa a última cópia deste navegador. */
export function useSelic() {
  const [rates, setRates] = useState<DailyRate[]>(readCache);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  useEffect(() => {
    let alive = true;
    (async () => {
      const today = new Date().toLocaleDateString('en-CA');
      try {
        const res = await fetch(`https://api.bcb.gov.br/dados/serie/bcdata.sgs.11/dados?formato=json&dataInicial=${br(RATES_FROM)}&dataFinal=${br(today)}`);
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
