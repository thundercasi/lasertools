import { useEffect, useMemo, useState } from 'react';
import { Plus, Pencil, Trash2, HandCoins, ArrowDownLeft, ArrowUpRight } from 'lucide-react';
import { supabase, BRL, formatDate } from '../lib/supabase';
import { computeLoans, monthSelic, daysInMonth, useSelic, INTEREST_START, type LoanState } from '../lib/selic';
import { Modal, Field, Badge, EmptyState, PageHeader, ConfirmDelete, ViewEditFooter } from './ui';

// Empréstimos de sócios (juros pela SELIC desde 10/12/2026, ver lib/selic) — conta corrente da empresa com cada sócio.
//   Empréstimo: o sócio pagou algo pela empresa → a empresa passa a dever.
//   Devolução: a empresa devolveu dinheiro ao sócio → a dívida diminui.

type Kind = 'Empréstimo' | 'Devolução';
type Entry = {
  id: string;
  lender: string;
  entry_date: string;
  kind: Kind;
  amount: number;
  description: string | null;
  created_at: string;
};

const today = () => new Date().toLocaleDateString('en-CA');
const empty = { lender: '', entry_date: today(), kind: 'Empréstimo' as Kind, amount: 0, description: '' };
const ALL = '';

export default function Loans() {
  const selic = useSelic();
  const [entries, setEntries] = useState<Entry[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [lenderFilter, setLenderFilter] = useState(ALL);
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<Entry | null>(null);
  const [viewing, setViewing] = useState(false);
  const [form, setForm] = useState(empty);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState('');
  const [deleteId, setDeleteId] = useState<string | null>(null);

  const load = async () => {
    setLoading(true);
    const { data, error: e } = await supabase
      .from('partner_loans')
      .select('*')
      .order('entry_date', { ascending: true })
      .order('created_at', { ascending: true });
    if (e) setError(e.message);
    setEntries(((data as Entry[]) ?? []).map((x) => ({ ...x, amount: Number(x.amount) })));
    setLoading(false);
  };

  useEffect(() => { load(); }, []);

  const lenders = useMemo(() => Array.from(new Set(entries.map((e) => e.lender))).sort(), [entries]);

  // Totais de cada sócio e situação (juros e saldo) de cada empréstimo.
  const { byLender, loanOf } = useMemo(() => {
    const byLender = new Map<string, { lent: number; returned: number; interest: number; balance: number }>();
    const loanOf = new Map<string, LoanState>();
    for (const lender of lenders) {
      const own = entries.filter((e) => e.lender === lender);
      const { byId, balance, interest } = computeLoans(own, selic.rates, today());
      byLender.set(lender, {
        lent: own.filter((e) => e.kind === 'Empréstimo').reduce((s, e) => s + e.amount, 0),
        returned: own.filter((e) => e.kind === 'Devolução').reduce((s, e) => s + e.amount, 0),
        interest, balance,
      });
      byId.forEach((v, id) => loanOf.set(id, v));
    }
    return { byLender, loanOf };
  }, [entries, lenders, selic.rates]);

  // SELIC do mês corrente, para mostrar a conta na tela.
  const month = monthSelic(selic.rates, today());
  const pct = (v: number) => `${(v * 100).toLocaleString('pt-BR', { minimumFractionDigits: 4, maximumFractionDigits: 4 })}%`;

  const balanceOf = (lender: string) => byLender.get(lender)?.balance ?? 0;
  const sumOf = (k: 'lent' | 'returned' | 'interest') => lenders.reduce((s, l) => s + (byLender.get(l)?.[k] ?? 0), 0);
  const totals = { lent: sumOf('lent'), returned: sumOf('returned'), interest: sumOf('interest') };
  const totalOwed = lenders.reduce((s, l) => s + balanceOf(l), 0);

  // Lista mais recente primeiro.
  const visible = useMemo(
    () => entries.filter((e) => !lenderFilter || e.lender === lenderFilter).slice().reverse(),
    [entries, lenderFilter],
  );

  const openNew = () => {
    setEditing(null);
    setViewing(false);
    setForm({ ...empty, entry_date: today(), lender: lenderFilter || (lenders.length === 1 ? lenders[0] : '') });
    setFormError('');
    setOpen(true);
  };

  const openEdit = (e: Entry, view = false) => {
    setEditing(e);
    setViewing(view);
    setForm({ lender: e.lender, entry_date: e.entry_date, kind: e.kind, amount: e.amount, description: e.description ?? '' });
    setFormError('');
    setOpen(true);
  };

  const save = async () => {
    const lender = form.lender.trim();
    const amount = Math.round((Number(form.amount) || 0) * 100) / 100;
    if (!lender) { setFormError('Informe o sócio.'); return; }
    if (amount <= 0) { setFormError('Informe um valor maior que zero.'); return; }
    if (!form.entry_date) { setFormError('Informe a data.'); return; }
    setSaving(true);
    setFormError('');
    const payload = {
      lender, entry_date: form.entry_date, kind: form.kind, amount,
      description: form.description.trim() || null, updated_at: new Date().toISOString(),
    };
    const { error: e } = editing
      ? await supabase.from('partner_loans').update(payload).eq('id', editing.id)
      : await supabase.from('partner_loans').insert(payload);
    setSaving(false);
    if (e) { setFormError(e.message); return; }
    setOpen(false);
    load();
  };

  const remove = async () => {
    if (!deleteId) return;
    await supabase.from('partner_loans').delete().eq('id', deleteId);
    setDeleteId(null);
    load();
  };

  // Aviso (não bloqueia): devolução maior que o saldo devido ao sócio.
  // Saldo com juros na data do lançamento, sem contar o próprio lançamento em edição.
  const currentBalance = useMemo(() => {
    const lender = form.lender.trim();
    if (!lender || !form.entry_date) return 0;
    const others = entries.filter((e) => e.lender === lender && e.id !== editing?.id && e.entry_date <= form.entry_date);
    return computeLoans(others, selic.rates, form.entry_date).balance;
  }, [entries, editing, form.lender, form.entry_date, selic.rates]);
  const overReturn = form.kind === 'Devolução' && Number(form.amount) > currentBalance + 0.01;

  return (
    <div>
      <PageHeader
        title="Empréstimos de Sócios"
        subtitle="Quanto a empresa deve a cada sócio — empréstimos (o sócio pagou pela empresa) e devoluções (a empresa devolveu). Juros pela SELIC a partir de 10/12/2026."
        action={<button className="btn-primary" onClick={openNew}><Plus size={16} /> Novo lançamento</button>}
      />

      {error && <div className="text-sm text-red-600 bg-red-50 rounded-lg p-3 mb-4">{error}</div>}

      {selic.error && (
        <div className="text-sm text-amber-700 bg-amber-50 rounded-lg p-3 mb-4">
          Não foi possível consultar a SELIC no Banco Central ({selic.error}). {selic.lastDate
            ? `Os juros estão calculados com as taxas até ${formatDate(selic.lastDate)}.`
            : 'Os saldos abaixo estão SEM juros. Recarregue a página para tentar de novo.'}
        </div>
      )}

      {/* Saldos por sócio */}
      <div className="card p-5 mb-4">
        <div className={`grid grid-cols-1 gap-4 ${totals.returned > 0 ? 'sm:grid-cols-4' : 'sm:grid-cols-3'}`}>
          <div>
            <div className="text-xs font-semibold text-slate-400 uppercase tracking-wide">Valor emprestado</div>
            <div className="mt-2 text-2xl font-bold text-slate-900">{BRL(totals.lent)}</div>
          </div>
          <div>
            <div className="text-xs font-semibold text-slate-400 uppercase tracking-wide">Juros SELIC</div>
            <div className="mt-2 text-2xl font-bold text-violet-700">+ {BRL(totals.interest)}</div>
          </div>
          {totals.returned > 0 && (
            <div>
              <div className="text-xs font-semibold text-slate-400 uppercase tracking-wide">Já devolvido</div>
              <div className="mt-2 text-2xl font-bold text-emerald-700">− {BRL(totals.returned)}</div>
            </div>
          )}
          <div>
            <div className="text-xs font-semibold text-slate-400 uppercase tracking-wide">Total devido</div>
            <div className={`mt-2 text-2xl font-bold ${totalOwed > 0 ? 'text-amber-700' : 'text-slate-900'}`}>{BRL(totalOwed)}</div>
          </div>
        </div>
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 mb-6">
        {lenders.map((l) => {
          const t = byLender.get(l)!;
          const bal = t.balance;
          const active = lenderFilter === l;
          return (
            <button
              key={l}
              onClick={() => setLenderFilter(active ? ALL : l)}
              className={`card p-5 text-left transition ${active ? 'ring-2 ring-slate-900' : 'hover:ring-2 hover:ring-slate-200'}`}
              title={active ? 'Mostrar todos' : `Ver só ${l}`}
            >
              <div className="text-xs font-semibold text-slate-400 uppercase tracking-wide truncate">{l}</div>
              <div className={`mt-2 text-2xl font-bold ${bal > 0 ? 'text-amber-700' : bal < 0 ? 'text-sky-700' : 'text-emerald-700'}`}>{BRL(bal)}</div>
              <div className="text-xs text-slate-400 mt-1">
                emprestou {BRL(t.lent)} · devolvido {BRL(t.returned)}
              </div>
              <div className="text-xs text-slate-500 mt-1">juros SELIC {BRL(t.interest)}</div>
              {bal < 0 && <div className="text-xs text-sky-700 mt-1">A empresa devolveu a mais.</div>}
              {bal === 0 && t.lent > 0 && <div className="text-xs text-emerald-700 mt-1">Quitado.</div>}
            </button>
          );
        })}
      </div>

      <div className="flex items-center gap-3 mb-4">
        <select className="input sm:w-72" value={lenderFilter} onChange={(e) => setLenderFilter(e.target.value)}>
          <option value={ALL}>Todos os sócios</option>
          {lenders.map((l) => <option key={l} value={l}>{l}</option>)}
        </select>
        <p className="text-xs text-slate-500">
          {selic.loading && !selic.lastDate ? 'Consultando a SELIC no Banco Central...' : selic.yearly != null && selic.lastDate && (
            <>SELIC {selic.yearly.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}% ao ano. Neste mês: {pct(month.rate)}{month.forecast && ' (previsão até o mês fechar)'} ÷ {daysInMonth(today())} dias = {pct(month.rate / daysInMonth(today()))} por dia corrido. Juros desde {formatDate(INTEREST_START)}, somados ao saldo de cada empréstimo na virada do mês. Devolução abate primeiro o mais antigo.</>
          )}
        </p>
      </div>

      <div className="card overflow-hidden">
        {loading ? (
          <div className="p-8 text-center text-slate-400 text-sm">Carregando...</div>
        ) : visible.length === 0 ? (
          <EmptyState icon={HandCoins} title="Nenhum lançamento" subtitle="Registre aqui quando um sócio pagar algo pela empresa, e quando a empresa devolver." />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead className="bg-slate-50 border-b border-slate-200">
                <tr>
                  <th className="th">Data</th>
                  <th className="th">Sócio</th>
                  <th className="th">Tipo</th>
                  <th className="th">Descrição</th>
                  <th className="th text-right">Valor</th>
                  <th className="th text-right">Juros SELIC</th>
                  <th className="th text-right">Total com juros</th>
                  <th className="th text-right">Ações</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {visible.map((e) => {
                  const loan = loanOf.get(e.id);
                  return (
                  <tr key={e.id} className="hover:bg-slate-50/50 transition cursor-pointer" onClick={() => openEdit(e, true)}>
                    <td className="td text-slate-500 whitespace-nowrap">{formatDate(e.entry_date)}</td>
                    <td className="td font-medium text-slate-900">{e.lender}</td>
                    <td className="td">
                      {e.kind === 'Empréstimo'
                        ? <Badge tone="amber"><ArrowDownLeft size={12} /> Empréstimo</Badge>
                        : <Badge tone="green"><ArrowUpRight size={12} /> Devolução</Badge>}
                    </td>
                    <td className="td text-slate-600">{e.description || '—'}</td>
                    <td className={`td text-right font-semibold whitespace-nowrap ${e.kind === 'Empréstimo' ? 'text-amber-700' : 'text-emerald-700'}`}>
                      {e.kind === 'Empréstimo' ? '+ ' : '− '}{BRL(e.amount)}
                    </td>
                    <td className="td text-right whitespace-nowrap text-violet-700">
                      {loan ? <>{loan.interest > 0 ? '+ ' : ''}{BRL(loan.interest)}<div className="text-xs text-slate-400">{loan.days} {loan.days === 1 ? 'dia' : 'dias'}</div></> : <span className="text-slate-400">—</span>}
                    </td>
                    <td className="td text-right whitespace-nowrap">
                      {!loan ? <span className="text-slate-400">—</span> : loan.balance <= 0 ? <Badge tone="green">Quitado</Badge> : <span className="font-semibold text-slate-900">{BRL(loan.balance)}</span>}
                      {loan && loan.paid > 0 && <div className="text-xs text-emerald-700">já devolvido {BRL(loan.paid)}</div>}
                    </td>
                    <td className="td" onClick={(ev) => ev.stopPropagation()}>
                      <div className="flex justify-end gap-1">
                        <button className="icon-btn" title="Editar" onClick={() => openEdit(e)}><Pencil size={15} /></button>
                        <button className="icon-btn hover:text-red-600" title="Excluir" onClick={() => setDeleteId(e.id)}><Trash2 size={15} /></button>
                      </div>
                    </td>
                  </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {open && (
        <Modal title={viewing ? 'Consultar lançamento' : editing ? 'Editar lançamento' : 'Novo lançamento'} onClose={() => setOpen(false)}>
          <div className="space-y-4">
            {formError && <div className="text-sm text-red-600 bg-red-50 rounded-lg p-3">{formError}</div>}
            <fieldset disabled={viewing} className="space-y-4 min-w-0">
              <div className="grid grid-cols-2 gap-2">
                {(['Empréstimo', 'Devolução'] as Kind[]).map((k) => (
                  <button
                    key={k}
                    type="button"
                    onClick={() => setForm({ ...form, kind: k })}
                    className={`rounded-xl border p-3 text-left transition ${form.kind === k
                      ? (k === 'Empréstimo' ? 'border-amber-400 bg-amber-50' : 'border-emerald-400 bg-emerald-50')
                      : 'border-slate-200 hover:bg-slate-50'}`}
                  >
                    <div className="text-sm font-semibold text-slate-800">{k}</div>
                    <div className="text-xs text-slate-500">
                      {k === 'Empréstimo' ? 'O sócio pagou algo pela empresa' : 'A empresa devolveu ao sócio'}
                    </div>
                  </button>
                ))}
              </div>
              <div className="grid grid-cols-2 gap-4">
                <Field label="Sócio">
                  <input className="input" list="loan-lenders" value={form.lender} onChange={(e) => setForm({ ...form, lender: e.target.value })} placeholder="Nome do sócio" />
                  <datalist id="loan-lenders">{lenders.map((l) => <option key={l} value={l} />)}</datalist>
                </Field>
                <Field label="Data">
                  <input type="date" className="input" value={form.entry_date} onChange={(e) => setForm({ ...form, entry_date: e.target.value })} />
                </Field>
              </div>
              <Field label="Valor (R$)">
                <input type="number" step="0.01" min={0} className="input" value={form.amount || ''} onChange={(e) => setForm({ ...form, amount: Number(e.target.value) })} />
              </Field>
              <Field label="Descrição" hint={form.kind === 'Empréstimo' ? 'ex.: pagou COMP-0009 (fornecedor X)' : 'ex.: PIX de devolução'}>
                <input className="input" value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} />
              </Field>
              {editing && loanOf.has(editing.id) && (() => {
                const loan = loanOf.get(editing.id)!;
                return (
                  <div className="bg-slate-50 rounded-xl p-4 text-sm space-y-1">
                    <div className="flex justify-between"><span className="text-slate-500">Valor emprestado</span><span className="font-medium text-slate-900">{BRL(editing.amount)}</span></div>
                    <div className="flex justify-between"><span className="text-slate-500">Juros SELIC até hoje ({loan.days} {loan.days === 1 ? 'dia' : 'dias'})</span><span className="font-medium text-violet-700">+ {BRL(loan.interest)}</span></div>
                    {loan.paid > 0 && <div className="flex justify-between"><span className="text-slate-500">Já devolvido</span><span className="font-medium text-emerald-700">− {BRL(loan.paid)}</span></div>}
                    <div className="flex justify-between border-t border-slate-200 pt-1"><span className="font-semibold text-slate-600">Total devido</span><span className="font-bold text-slate-900">{BRL(loan.balance)}</span></div>
                  </div>
                );
              })()}
              {!viewing && form.lender.trim() && (
                <p className={`text-xs ${overReturn ? 'text-amber-700' : 'text-slate-400'}`}>
                  Saldo devido a {form.lender.trim()} em {formatDate(form.entry_date)}, com juros: {BRL(currentBalance)}
                  {overReturn && ' — esta devolução é maior que o saldo devido.'}
                  {form.kind === 'Devolução' && currentBalance > 0 && Number(form.amount) !== currentBalance && (
                    <button type="button" className="ml-2 font-semibold text-sky-600 hover:underline" onClick={() => setForm({ ...form, amount: currentBalance })}>Quitar tudo</button>
                  )}
                </p>
              )}
            </fieldset>
            <ViewEditFooter viewing={viewing} saving={saving} onEdit={() => setViewing(false)} onClose={() => setOpen(false)} onSave={save} />
          </div>
        </Modal>
      )}

      {deleteId && (
        <Modal title="Excluir lançamento" onClose={() => setDeleteId(null)}>
          <ConfirmDelete message="Excluir este lançamento? O saldo do sócio será recalculado." onConfirm={remove} onCancel={() => setDeleteId(null)} />
        </Modal>
      )}
    </div>
  );
}
