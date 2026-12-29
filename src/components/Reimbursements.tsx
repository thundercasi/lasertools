import { useEffect, useMemo, useState } from 'react';
import { Plus, Pencil, Trash2, Receipt, Paperclip, CheckCircle2, Undo2, Printer } from 'lucide-react';
import { supabase, type Seller, type SaleExpense, EXPENSE_CATEGORIES, BRL, formatDate } from '../lib/supabase';
import { Modal, Field, Badge, EmptyState, PageHeader, ConfirmDelete } from './ui';
import { useSessionState } from '../lib/useSessionState';

// Reembolsos: despesas que colaboradores pagaram do próprio bolso (ligadas ou
// não a uma venda). Ficam fora de Contas a Pagar de propósito — o controle do
// que falta devolver a cada um é feito aqui.

type ExpenseRow = SaleExpense & {
  collaborator_id: string;
  sale: { code: string; customer: { name: string } | null } | null;
};
type SaleOption = { id: string; code: string; sale_date: string; customer: { name: string } | null };

const REIMBURSE_METHODS = ['PIX', 'Transferência', 'Dinheiro', 'Abatido em adiantamento'] as const;
const today = () => new Date().toLocaleDateString('en-CA');

/** Abre o comprovante (bucket privado → link temporário). */
export async function openExpenseFile(path: string, onError?: (msg: string) => void) {
  const win = window.open('', '_blank');
  const { data, error } = await supabase.storage.from('sale-files').createSignedUrl(path, 300);
  if (error || !data?.signedUrl) { win?.close(); onError?.(`Não foi possível abrir o comprovante: ${error?.message ?? 'link indisponível'}`); return; }
  if (win) win.location.href = data.signedUrl; else window.location.href = data.signedUrl;
}

/** Campos gravados em sale_expenses (sem o comprovante e a venda). */
type ExpenseFields = Pick<SaleExpense, 'collaborator_id' | 'expense_date' | 'category' | 'description' | 'amount' | 'reimbursed' | 'reimbursed_date' | 'reimbursed_method'>;
/** Despesa lançada numa venda ainda não salva: fica na tela até a venda ser gravada. */
export type ExpenseDraft = ExpenseFields & { file: File | null };

async function uploadReceipt(file: File): Promise<{ path?: string; error?: string }> {
  const ext = file.name.split('.').pop();
  const path = `expenses/${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${ext}`;
  const { error } = await supabase.storage.from('sale-files').upload(path, file);
  return error ? { error: `Falha ao enviar o comprovante: ${error.message}` } : { path };
}

/** Grava uma despesa que estava em rascunho. Devolve a mensagem de erro, se houver. */
export async function saveExpenseDraft(draft: ExpenseDraft, saleId: string): Promise<string | null> {
  const { file, ...fields } = draft;
  let file_path: string | null = null;
  if (file) {
    const up = await uploadReceipt(file);
    if (up.error) return up.error;
    file_path = up.path ?? null;
  }
  const { error } = await supabase.from('sale_expenses').insert({ ...fields, sale_id: saleId, file_path, file_name: file?.name ?? null });
  return error?.message ?? null;
}

/** Formulário de despesa — usado na tela Reembolsos e dentro da venda. */
export function ExpenseModal({ expense, saleId, draft, onDraft, onClose, onSaved }: {
  expense?: SaleExpense | null;
  /** Quando aberto de dentro de uma venda, a despesa já fica ligada a ela. */
  saleId?: string;
  /** Venda nova: devolve a despesa para a tela em vez de gravar. */
  draft?: ExpenseDraft | null;
  onDraft?: (d: ExpenseDraft) => void;
  onClose: () => void;
  onSaved: () => void;
}) {
  const inSale = !!saleId || !!onDraft;
  const init = expense ?? draft;
  const [collabs, setCollabs] = useState<Seller[]>([]);
  const [sales, setSales] = useState<SaleOption[]>([]);
  const [form, setForm] = useState({
    collaborator_id: init?.collaborator_id ?? '',
    expense_date: init?.expense_date ?? today(),
    category: init?.category ?? '',
    description: init?.description ?? '',
    amount: init ? Number(init.amount) : 0,
    sale_id: expense?.sale_id ?? saleId ?? '',
    reimbursed: init?.reimbursed ?? false,
    reimbursed_date: init?.reimbursed_date ?? today(),
    reimbursed_method: init?.reimbursed_method ?? 'PIX',
  });
  const [file, setFile] = useState<File | null>(draft?.file ?? null);
  const [removeFile, setRemoveFile] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    supabase.from('sellers').select('*').order('name').then(({ data }) => setCollabs((data as Seller[]) ?? []));
    if (!inSale) {
      supabase.from('sales').select('id, code, sale_date, customer:customer_id(name)').order('sale_date', { ascending: false }).limit(300)
        .then(({ data }) => setSales((data as any[]) ?? []));
    }
  }, [inSale]);

  const save = async () => {
    setError('');
    // Dentro da venda, sem colaborador = paga pela empresa. Em Reembolsos é sempre de alguém.
    if (!inSale && !form.collaborator_id) { setError('Selecione o colaborador.'); return; }
    if (!form.category.trim()) { setError('Informe o tipo da despesa.'); return; }
    if (!(Number(form.amount) > 0)) { setError('Informe o valor da despesa.'); return; }
    const reimbursed = !!form.collaborator_id && form.reimbursed;
    const fields: ExpenseFields = {
      collaborator_id: form.collaborator_id || null,
      expense_date: form.expense_date,
      category: form.category.trim(),
      description: form.description.trim() || null,
      amount: Number(form.amount),
      reimbursed,
      reimbursed_date: reimbursed ? form.reimbursed_date : null,
      reimbursed_method: reimbursed ? form.reimbursed_method : null,
    };
    if (onDraft) { onDraft({ ...fields, file }); return; }
    setSaving(true);
    let file_path = removeFile ? null : expense?.file_path ?? null;
    let file_name = removeFile ? null : expense?.file_name ?? null;
    if (file) {
      const up = await uploadReceipt(file);
      if (up.error) { setSaving(false); setError(up.error); return; }
      file_path = up.path ?? null; file_name = file.name;
    }
    if ((removeFile || file) && expense?.file_path) {
      await supabase.storage.from('sale-files').remove([expense.file_path]);
    }
    const payload = { ...fields, sale_id: form.sale_id || null, file_path, file_name };
    const { error: e } = expense
      ? await supabase.from('sale_expenses').update(payload).eq('id', expense.id)
      : await supabase.from('sale_expenses').insert(payload);
    setSaving(false);
    if (e) { setError(e.message); return; }
    onSaved();
  };

  const activeCollabs = collabs.filter((c) => (c.active && !c.is_referrer) || c.id === form.collaborator_id);

  return (
    <Modal title={init ? 'Editar despesa' : 'Nova despesa'} onClose={onClose}>
      <div className="space-y-4">
        {error && <div className="text-sm text-red-600 bg-red-50 rounded-lg p-3">{error}</div>}
        <div className="grid sm:grid-cols-2 gap-4">
          <Field label={inSale ? 'Quem pagou' : 'Colaborador (quem pagou)'}>
            <select className="input" value={form.collaborator_id} onChange={(e) => setForm({ ...form, collaborator_id: e.target.value })}>
              <option value="">{inSale ? 'LaserTools (empresa)' : '— Selecione —'}</option>
              {activeCollabs.map((c) => <option key={c.id} value={c.id}>{c.name}{inSale ? ' (a reembolsar)' : ''}</option>)}
            </select>
            {!inSale && collabs.length === 0 && <p className="text-xs text-amber-600 mt-1">Cadastre os colaboradores na tela Colaboradores.</p>}
          </Field>
          <Field label="Data da despesa">
            <input type="date" className="input" value={form.expense_date} onChange={(e) => setForm({ ...form, expense_date: e.target.value })} />
          </Field>
          <Field label="Tipo" hint="escolha ou digite">
            <input className="input" list="expense-categories" placeholder="Ex.: Deslocamento" value={form.category}
              onChange={(e) => setForm({ ...form, category: e.target.value })} />
            <datalist id="expense-categories">
              {EXPENSE_CATEGORIES.map((c) => <option key={c} value={c} />)}
            </datalist>
          </Field>
          <Field label="Valor (R$)">
            <input type="number" step="0.01" min={0} className="input" value={form.amount || ''} onChange={(e) => setForm({ ...form, amount: Number(e.target.value) })} />
          </Field>
        </div>
        <Field label="Descrição">
          <input className="input" placeholder="Ex.: viagem a Ituiutaba para entregar a placa" value={form.description}
            onChange={(e) => setForm({ ...form, description: e.target.value })} />
        </Field>
        {!inSale && (
          <Field label="Venda relacionada" hint="opcional — a despesa entra no líquido da venda">
            <select className="input" value={form.sale_id} onChange={(e) => setForm({ ...form, sale_id: e.target.value })}>
              <option value="">— Sem venda (despesa geral) —</option>
              {sales.map((s) => <option key={s.id} value={s.id}>{s.code} · {s.customer?.name ?? '—'} · {formatDate(s.sale_date)}</option>)}
            </select>
          </Field>
        )}
        <Field label="Comprovante" hint="foto ou PDF do cupom/nota">
          {expense?.file_path && !removeFile && !file ? (
            <div className="flex items-center gap-2 text-sm">
              <button type="button" className="text-sky-600 hover:underline inline-flex items-center gap-1"
                onClick={() => openExpenseFile(expense.file_path!, setError)}>
                <Paperclip size={14} /> {expense.file_name ?? 'comprovante'}
              </button>
              <button type="button" className="text-xs text-red-600 hover:underline" onClick={() => setRemoveFile(true)}>remover</button>
            </div>
          ) : draft?.file && file === draft.file ? (
            <div className="flex items-center gap-2 text-sm text-slate-600">
              <Paperclip size={14} /> {file.name}
              <button type="button" className="text-xs text-red-600 hover:underline" onClick={() => setFile(null)}>remover</button>
            </div>
          ) : (
            <input type="file" accept="image/*,application/pdf" className="block w-full text-sm"
              onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
          )}
        </Field>
        {form.collaborator_id && <div className="bg-slate-50 rounded-xl p-3 space-y-3">
          <label className="flex items-center gap-2 text-sm font-medium text-slate-800 cursor-pointer">
            <input type="checkbox" className="w-4 h-4 rounded" checked={form.reimbursed}
              onChange={(e) => setForm({ ...form, reimbursed: e.target.checked })} />
            Já reembolsado ao colaborador
          </label>
          {form.reimbursed && (
            <div className="grid sm:grid-cols-2 gap-3">
              <Field label="Data do reembolso">
                <input type="date" className="input" value={form.reimbursed_date} onChange={(e) => setForm({ ...form, reimbursed_date: e.target.value })} />
              </Field>
              <Field label="Forma">
                <select className="input" value={form.reimbursed_method} onChange={(e) => setForm({ ...form, reimbursed_method: e.target.value })}>
                  {REIMBURSE_METHODS.map((m) => <option key={m} value={m}>{m}</option>)}
                </select>
              </Field>
            </div>
          )}
        </div>}
        <div className="flex justify-end gap-2">
          <button className="btn-ghost" onClick={onClose}>Cancelar</button>
          <button className="btn-primary" disabled={saving} onClick={save}>{saving ? 'Salvando...' : 'Salvar'}</button>
        </div>
      </div>
    </Modal>
  );
}

export default function Reimbursements() {
  const [rows, setRows] = useState<ExpenseRow[]>([]);
  const [collabs, setCollabs] = useState<Seller[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [status, setStatus] = useSessionState<'pending' | 'done' | 'all'>('reimb:status', 'pending');
  const [collabFilter, setCollabFilter] = useSessionState('reimb:collab', '');
  const [month, setMonth] = useSessionState('reimb:month', '');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [editing, setEditing] = useState<SaleExpense | null | undefined>(undefined); // undefined = fechado; null = nova
  const [deleting, setDeleting] = useState<ExpenseRow | null>(null);
  const [payOpen, setPayOpen] = useState(false);
  const [payDate, setPayDate] = useState(today());
  const [payMethod, setPayMethod] = useState<string>('PIX');
  const [paying, setPaying] = useState(false);

  const load = async () => {
    setLoading(true);
    const [eRes, cRes] = await Promise.all([
      supabase.from('sale_expenses').select('*, sale:sale_id(code, customer:customer_id(name))').not('collaborator_id', 'is', null).order('expense_date', { ascending: false }),
      supabase.from('sellers').select('*').order('name'),
    ]);
    if (eRes.error) setError(eRes.error.message); else { setError(''); setRows((eRes.data as any[]) ?? []); }
    setCollabs((cRes.data as Seller[]) ?? []);
    setSelected(new Set());
    setLoading(false);
  };
  useEffect(() => { load(); }, []);

  const collabName = (id: string) => collabs.find((c) => c.id === id)?.name ?? '—';

  const filtered = useMemo(() => rows.filter((r) =>
    (status === 'all' || (status === 'pending' ? !r.reimbursed : r.reimbursed)) &&
    (!collabFilter || r.collaborator_id === collabFilter) &&
    (!month || r.expense_date.startsWith(month))
  ), [rows, status, collabFilter, month]);

  // Saldo pendente por colaborador (independe dos filtros, é o "quanto devemos a cada um").
  const pendingBy = useMemo(() => {
    const m = new Map<string, { total: number; count: number }>();
    for (const r of rows) if (!r.reimbursed) {
      const cur = m.get(r.collaborator_id) ?? { total: 0, count: 0 };
      m.set(r.collaborator_id, { total: cur.total + Number(r.amount), count: cur.count + 1 });
    }
    return [...m.entries()].sort((a, b) => b[1].total - a[1].total);
  }, [rows]);
  const pendingTotal = pendingBy.reduce((a, [, v]) => a + v.total, 0);

  const filteredTotal = filtered.reduce((a, r) => a + Number(r.amount), 0);
  const selRows = rows.filter((r) => selected.has(r.id));
  const selTotal = selRows.reduce((a, r) => a + Number(r.amount), 0);
  const pendingVisible = filtered.filter((r) => !r.reimbursed);

  const toggle = (id: string) => setSelected((prev) => { const n = new Set(prev); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const toggleAll = () => setSelected((prev) => prev.size === pendingVisible.length ? new Set() : new Set(pendingVisible.map((r) => r.id)));

  const payBatch = async () => {
    setPaying(true);
    const { error: e } = await supabase.from('sale_expenses')
      .update({ reimbursed: true, reimbursed_date: payDate, reimbursed_method: payMethod })
      .in('id', [...selected]);
    setPaying(false);
    if (e) { setError(e.message); return; }
    setPayOpen(false); load();
  };

  const undo = async (r: ExpenseRow) => {
    if (!confirm(`Voltar a despesa de ${BRL(r.amount)} (${collabName(r.collaborator_id)}) para pendente?`)) return;
    await supabase.from('sale_expenses').update({ reimbursed: false, reimbursed_date: null, reimbursed_method: null }).eq('id', r.id);
    load();
  };

  const remove = async () => {
    if (!deleting) return;
    if (deleting.file_path) await supabase.storage.from('sale-files').remove([deleting.file_path]);
    await supabase.from('sale_expenses').delete().eq('id', deleting.id);
    setDeleting(null); load();
  };

  return (
    <div>
      <PageHeader
        title="Reembolsos"
        subtitle="Despesas pagas por colaboradores e o que falta reembolsar"
        action={<button className="btn-primary print:hidden" onClick={() => setEditing(null)}><Plus size={16} /> Nova despesa</button>}
      />

      {/* Quanto falta reembolsar a cada um */}
      <div className="card p-4 mb-4">
        <div className="flex items-baseline justify-between mb-2">
          <span className="text-xs font-semibold text-slate-600 uppercase tracking-wide">A reembolsar</span>
          <span className="text-lg font-bold text-slate-900">{BRL(pendingTotal)}</span>
        </div>
        {pendingBy.length === 0 ? (
          <p className="text-sm text-slate-400">Nada pendente.</p>
        ) : (
          <div className="flex flex-wrap gap-2">
            {pendingBy.map(([id, v]) => (
              <button key={id} onClick={() => { setCollabFilter(collabFilter === id ? '' : id); setStatus('pending'); }}
                className={`px-3 py-1.5 rounded-lg border text-sm ${collabFilter === id ? 'border-sky-400 bg-sky-50' : 'border-slate-200 hover:bg-slate-50'}`}>
                <span className="font-medium text-slate-800">{collabName(id)}</span>
                <span className="text-slate-500"> · {v.count} · </span>
                <span className="font-semibold text-amber-700">{BRL(v.total)}</span>
              </button>
            ))}
          </div>
        )}
      </div>

      <div className="card p-4 mb-4 flex flex-col sm:flex-row gap-3 sm:items-center print:hidden">
        <select className="input sm:w-44" value={status} onChange={(e) => setStatus(e.target.value as any)}>
          <option value="pending">Pendentes</option>
          <option value="done">Reembolsados</option>
          <option value="all">Todos</option>
        </select>
        <select className="input sm:w-56" value={collabFilter} onChange={(e) => setCollabFilter(e.target.value)}>
          <option value="">Todos os colaboradores</option>
          {collabs.filter((c) => !c.is_referrer).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
        <input type="month" className="input sm:w-44" title="Mês da despesa (vazio = todos)" value={month} onChange={(e) => setMonth(e.target.value)} />
        {month && <button className="btn-ghost" onClick={() => setMonth('')}>Todos os meses</button>}
        <div className="flex-1" />
        <button className="btn-secondary" onClick={() => window.print()}><Printer size={16} /> Imprimir</button>
        {selected.size > 0 && (
          <button className="btn-primary" onClick={() => { setPayDate(today()); setPayOpen(true); }}>
            <CheckCircle2 size={16} /> Reembolsar {selected.size} · {BRL(selTotal)}
          </button>
        )}
      </div>

      {error && <div className="text-sm text-red-600 bg-red-50 rounded-lg p-3 mb-4">{error}</div>}

      <div className="card overflow-hidden">
        {loading ? (
          <div className="p-8 text-center text-slate-400 text-sm">Carregando...</div>
        ) : filtered.length === 0 ? (
          <EmptyState icon={Receipt} title="Nenhuma despesa" subtitle="Lance aqui ou dentro da venda as despesas que os colaboradores pagaram." />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead className="bg-slate-50 border-b border-slate-200">
                <tr>
                  <th className="th w-8 print:hidden">
                    {pendingVisible.length > 0 && (
                      <input type="checkbox" className="w-4 h-4 rounded" title="Selecionar todas as pendentes"
                        checked={selected.size > 0 && selected.size === pendingVisible.length} onChange={toggleAll} />
                    )}
                  </th>
                  <th className="th">Data</th>
                  <th className="th">Colaborador</th>
                  <th className="th">Categoria</th>
                  <th className="th">Descrição</th>
                  <th className="th">Venda</th>
                  <th className="th text-right">Valor</th>
                  <th className="th">Situação</th>
                  <th className="th text-right print:hidden">Ações</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filtered.map((r) => (
                  <tr key={r.id} className="hover:bg-slate-50/50">
                    <td className="td print:hidden">
                      {!r.reimbursed && <input type="checkbox" className="w-4 h-4 rounded" checked={selected.has(r.id)} onChange={() => toggle(r.id)} />}
                    </td>
                    <td className="td text-slate-600 whitespace-nowrap">{formatDate(r.expense_date)}</td>
                    <td className="td font-medium text-slate-900">{collabName(r.collaborator_id)}</td>
                    <td className="td text-slate-600">{r.category}</td>
                    <td className="td text-slate-600">
                      {r.description || '—'}
                      {r.file_path && (
                        <button className="ml-2 text-sky-600 align-middle print:hidden" title={r.file_name ?? 'Comprovante'}
                          onClick={() => openExpenseFile(r.file_path!, setError)}><Paperclip size={14} /></button>
                      )}
                    </td>
                    <td className="td text-slate-600 whitespace-nowrap">
                      {r.sale ? <><span className="font-medium text-slate-800">{r.sale.code}</span><div className="text-xs text-slate-400">{r.sale.customer?.name}</div></> : <span className="text-slate-400">—</span>}
                    </td>
                    <td className="td text-right font-semibold whitespace-nowrap">{BRL(r.amount)}</td>
                    <td className="td whitespace-nowrap">
                      {r.reimbursed
                        ? <><Badge tone="green">Reembolsado</Badge><div className="text-xs text-slate-400 mt-0.5">{r.reimbursed_date ? formatDate(r.reimbursed_date) : ''}{r.reimbursed_method ? ` · ${r.reimbursed_method}` : ''}</div></>
                        : <Badge tone="amber">Pendente</Badge>}
                    </td>
                    <td className="td print:hidden">
                      <div className="flex justify-end gap-1">
                        {r.reimbursed && <button className="icon-btn" title="Voltar para pendente" onClick={() => undo(r)}><Undo2 size={15} /></button>}
                        <button className="icon-btn" title="Editar" onClick={() => setEditing(r)}><Pencil size={15} /></button>
                        <button className="icon-btn hover:text-red-600" title="Excluir" onClick={() => setDeleting(r)}><Trash2 size={15} /></button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
              <tfoot className="bg-slate-50 border-t border-slate-200">
                <tr>
                  <td className="td print:hidden"></td>
                  <td className="td font-semibold text-slate-700" colSpan={5}>{filtered.length} despesa(s)</td>
                  <td className="td text-right font-bold text-slate-900">{BRL(filteredTotal)}</td>
                  <td className="td" colSpan={2}></td>
                </tr>
              </tfoot>
            </table>
          </div>
        )}
      </div>

      {editing !== undefined && (
        <ExpenseModal expense={editing} onClose={() => setEditing(undefined)} onSaved={() => { setEditing(undefined); load(); }} />
      )}

      {payOpen && (
        <Modal title="Registrar reembolso" onClose={() => setPayOpen(false)}>
          <div className="space-y-4">
            <p className="text-sm text-slate-600">
              {selected.size} despesa(s) de{' '}
              <strong>{[...new Set(selRows.map((r) => collabName(r.collaborator_id)))].join(', ')}</strong>, total <strong>{BRL(selTotal)}</strong>.
            </p>
            <div className="grid sm:grid-cols-2 gap-4">
              <Field label="Data do reembolso"><input type="date" className="input" value={payDate} onChange={(e) => setPayDate(e.target.value)} /></Field>
              <Field label="Forma">
                <select className="input" value={payMethod} onChange={(e) => setPayMethod(e.target.value)}>
                  {REIMBURSE_METHODS.map((m) => <option key={m} value={m}>{m}</option>)}
                </select>
              </Field>
            </div>
            <div className="flex justify-end gap-2">
              <button className="btn-ghost" onClick={() => setPayOpen(false)}>Cancelar</button>
              <button className="btn-primary" disabled={paying} onClick={payBatch}>{paying ? 'Salvando...' : 'Confirmar reembolso'}</button>
            </div>
          </div>
        </Modal>
      )}

      {deleting && (
        <Modal title="Excluir despesa" onClose={() => setDeleting(null)}>
          <ConfirmDelete message={`Excluir a despesa de ${BRL(deleting.amount)} de ${collabName(deleting.collaborator_id)}?`}
            onConfirm={remove} onCancel={() => setDeleting(null)} />
        </Modal>
      )}
    </div>
  );
}
