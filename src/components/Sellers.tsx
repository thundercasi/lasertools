import { Fragment, useEffect, useMemo, useState } from 'react';
import { Plus, Pencil, Trash2, BadgeCheck, ChevronDown, ChevronRight, Printer } from 'lucide-react';
import { supabase, type Seller, BRL, formatDate } from '../lib/supabase';
import { Modal, Field, Badge, EmptyState, PageHeader, ConfirmDelete, ViewEditFooter, statusTone } from './ui';
import { useSessionState } from '../lib/useSessionState';

// Colaboradores: cadastro (vendedores e demais) + consulta das vendas de cada vendedor no mês.

type MonthSale = {
  id: string; code: string; sale_date: string; status: string; payment_status: string | null;
  total_amount: number; salesperson_commission: number; seller_id: string | null;
  customer: { name: string } | null;
};

const empty = { name: '', email: '', phone: '', commission_percent: 0, is_seller: true, active: true, notes: '' };
const NONE = '__none';

const thisMonth = () => new Date().toLocaleDateString('en-CA').slice(0, 7);
const monthRange = (ym: string) => {
  const [y, m] = ym.split('-').map(Number);
  const last = new Date(y, m, 0).getDate();
  return { from: `${ym}-01`, to: `${ym}-${String(last).padStart(2, '0')}` };
};
const monthLabel = (ym: string) => {
  const [y, m] = ym.split('-').map(Number);
  return new Date(y, m - 1, 1).toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' });
};
const commissionOf = (s: MonthSale) => (Number(s.total_amount) || 0) * (Number(s.salesperson_commission) || 0) / 100;

export default function Sellers() {
  const [tab, setTab] = useSessionState<'month' | 'list'>('sellers:tab', 'month');
  const [sellers, setSellers] = useState<Seller[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const loadSellers = async () => {
    const { data, error: e } = await supabase.from('sellers').select('*').order('name');
    if (e) setError(e.message); else setSellers(data as Seller[]);
    setLoading(false);
  };
  useEffect(() => { loadSellers(); }, []);

  return (
    <div>
      <PageHeader title="Colaboradores" subtitle="Cadastro de colaboradores e vendas de cada vendedor no mês" />
      <div className="flex gap-1 mb-4 border-b border-slate-200 print:hidden">
        {([['month', 'Vendas do mês'], ['list', 'Cadastro']] as const).map(([id, label]) => (
          <button key={id} onClick={() => setTab(id)}
            className={`px-4 py-2 text-sm font-medium border-b-2 -mb-px ${tab === id ? 'border-sky-500 text-sky-700' : 'border-transparent text-slate-500 hover:text-slate-700'}`}>
            {label}
          </button>
        ))}
      </div>
      {error && <div className="text-sm text-red-600 bg-red-50 rounded-lg p-3 mb-4">{error}</div>}
      {tab === 'month'
        ? <MonthReport sellers={sellers} />
        : <SellerList sellers={sellers} loading={loading} onChanged={loadSellers} />}
    </div>
  );
}

function MonthReport({ sellers }: { sellers: Seller[] }) {
  const [month, setMonth] = useSessionState('sellers:month', thisMonth());
  const [sellerFilter, setSellerFilter] = useSessionState('sellers:filter', '');
  const [sales, setSales] = useState<MonthSale[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [expanded, setExpanded] = useState<Set<string>>(new Set());

  useEffect(() => {
    if (!month) return;
    const { from, to } = monthRange(month);
    setLoading(true);
    supabase.from('sales')
      .select('id, code, sale_date, status, payment_status, total_amount, salesperson_commission, seller_id, customer:customer_id(name)')
      .gte('sale_date', from).lte('sale_date', to).order('sale_date')
      .then(({ data, error: e }) => {
        if (e) setError(e.message); else { setError(''); setSales((data as any[]) ?? []); }
        setLoading(false);
      });
  }, [month]);

  // Um bloco por vendedor que vendeu no mês (+ "Sem vendedor", se houver).
  const groups = useMemo(() => {
    const by = new Map<string, MonthSale[]>();
    for (const s of sales) {
      const k = s.seller_id ?? NONE;
      by.set(k, [...(by.get(k) ?? []), s]);
    }
    const rows = [...by.entries()].map(([id, list]) => {
      const valid = list.filter((s) => s.status !== 'Cancelada');
      return {
        id,
        name: id === NONE ? 'Sem vendedor' : sellers.find((x) => x.id === id)?.name ?? '(vendedor excluído)',
        list,
        count: valid.length,
        total: valid.reduce((a, s) => a + (Number(s.total_amount) || 0), 0),
        commission: valid.reduce((a, s) => a + commissionOf(s), 0),
      };
    });
    rows.sort((a, b) => (a.id === NONE ? 1 : b.id === NONE ? -1 : b.total - a.total));
    return sellerFilter ? rows.filter((r) => r.id === sellerFilter) : rows;
  }, [sales, sellers, sellerFilter]);

  const grand = groups.reduce((a, g) => ({ count: a.count + g.count, total: a.total + g.total, commission: a.commission + g.commission }), { count: 0, total: 0, commission: 0 });

  const toggle = (id: string) => setExpanded((prev) => {
    const n = new Set(prev);
    if (n.has(id)) n.delete(id); else n.add(id);
    return n;
  });

  return (
    <div>
      <div className="card p-4 mb-4 flex flex-col sm:flex-row gap-3 sm:items-center print:hidden">
        <input type="month" className="input sm:w-48" value={month} onChange={(e) => setMonth(e.target.value)} />
        <select className="input sm:w-64" value={sellerFilter} onChange={(e) => setSellerFilter(e.target.value)}>
          <option value="">Todos os vendedores</option>
          {sellers.filter((s) => s.is_seller).map((s) => <option key={s.id} value={s.id}>{s.name}{s.active ? '' : ' (inativo)'}</option>)}
          <option value={NONE}>Sem vendedor</option>
        </select>
        <div className="flex-1" />
        <button className="btn-secondary" onClick={() => { setExpanded(new Set(groups.map((g) => g.id))); setTimeout(() => window.print(), 50); }}>
          <Printer size={16} /> Imprimir
        </button>
      </div>

      <h2 className="hidden print:block text-lg font-bold mb-3">Vendas por vendedor — {monthLabel(month)}</h2>

      <div className="grid sm:grid-cols-3 gap-3 mb-4">
        <div className="card p-4"><div className="text-xs text-slate-500">Vendas no mês</div><div className="text-xl font-bold text-slate-900">{grand.count}</div></div>
        <div className="card p-4"><div className="text-xs text-slate-500">Total vendido</div><div className="text-xl font-bold text-slate-900">{BRL(grand.total)}</div></div>
        <div className="card p-4"><div className="text-xs text-slate-500">Comissões</div><div className="text-xl font-bold text-slate-900">{BRL(grand.commission)}</div></div>
      </div>

      {error && <div className="text-sm text-red-600 bg-red-50 rounded-lg p-3 mb-4">{error}</div>}

      <div className="card overflow-hidden">
        {loading ? (
          <div className="p-8 text-center text-slate-400 text-sm">Carregando...</div>
        ) : groups.length === 0 ? (
          <EmptyState icon={BadgeCheck} title="Nenhuma venda no mês" subtitle={`Não há vendas em ${monthLabel(month)}${sellerFilter ? ' para este vendedor' : ''}.`} />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead className="bg-slate-50 border-b border-slate-200">
                <tr>
                  <th className="th w-8"></th>
                  <th className="th">Vendedor</th>
                  <th className="th text-right">Vendas</th>
                  <th className="th text-right">Total vendido</th>
                  <th className="th text-right">Comissão</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {groups.map((g) => (
                  <Fragment key={g.id}>
                    <tr className="hover:bg-slate-50/50 cursor-pointer" onClick={() => toggle(g.id)}>
                      <td className="td text-slate-400">{expanded.has(g.id) ? <ChevronDown size={16} /> : <ChevronRight size={16} />}</td>
                      <td className={`td font-semibold ${g.id === NONE ? 'text-amber-700' : 'text-slate-900'}`}>{g.name}</td>
                      <td className="td text-right">{g.count}</td>
                      <td className="td text-right font-semibold">{BRL(g.total)}</td>
                      <td className="td text-right">{BRL(g.commission)}</td>
                    </tr>
                    {expanded.has(g.id) && (
                      <tr className="bg-slate-50/60">
                        <td></td>
                        <td colSpan={4} className="px-5 py-3">
                          <table className="w-full text-sm">
                            <thead>
                              <tr className="text-xs text-slate-500 text-left">
                                <th className="py-1 font-medium">Venda</th>
                                <th className="py-1 font-medium">Data</th>
                                <th className="py-1 font-medium">Cliente</th>
                                <th className="py-1 font-medium">Status</th>
                                <th className="py-1 font-medium">Pagamento</th>
                                <th className="py-1 font-medium text-right">Total</th>
                                <th className="py-1 font-medium text-right">Comissão</th>
                              </tr>
                            </thead>
                            <tbody>
                              {g.list.map((s) => (
                                <tr key={s.id} className={s.status === 'Cancelada' ? 'line-through text-slate-400' : ''}>
                                  <td className="py-1.5 font-medium">{s.code}</td>
                                  <td className="py-1.5">{formatDate(s.sale_date)}</td>
                                  <td className="py-1.5">{s.customer?.name ?? '—'}</td>
                                  <td className="py-1.5"><Badge tone={statusTone(s.status)}>{s.status}</Badge></td>
                                  <td className="py-1.5"><Badge tone={statusTone(s.payment_status ?? 'Pendente')}>{s.payment_status ?? 'Pendente'}</Badge></td>
                                  <td className="py-1.5 text-right">{BRL(s.total_amount)}</td>
                                  <td className="py-1.5 text-right">
                                    {BRL(commissionOf(s))}
                                    {Number(s.salesperson_commission) > 0 && <span className="text-xs text-slate-400"> ({Number(s.salesperson_commission)}%)</span>}
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </td>
                      </tr>
                    )}
                  </Fragment>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
      <p className="text-xs text-slate-400 mt-2 print:hidden">
        Vendas canceladas aparecem riscadas e não entram nos totais. A comissão usa o % gravado em cada venda.
      </p>
    </div>
  );
}

function SellerList({ sellers, loading, onChanged }: { sellers: Seller[]; loading: boolean; onChanged: () => void }) {
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<Seller | null>(null);
  const [viewing, setViewing] = useState(false);
  const [form, setForm] = useState(empty);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [deleteId, setDeleteId] = useState<string | null>(null);

  const openNew = () => { setEditing(null); setViewing(false); setForm(empty); setError(''); setOpen(true); };
  const openEdit = (s: Seller, view = false) => {
    setEditing(s); setViewing(view);
    setForm({ name: s.name, email: s.email ?? '', phone: s.phone ?? '', commission_percent: Number(s.commission_percent) || 0, is_seller: s.is_seller !== false, active: s.active, notes: s.notes ?? '' });
    setError(''); setOpen(true);
  };

  const save = async () => {
    if (!form.name.trim()) { setError('Nome é obrigatório.'); return; }
    setSaving(true); setError('');
    const payload = {
      name: form.name.trim(), email: form.email.trim() || null, phone: form.phone.trim() || null,
      commission_percent: form.is_seller ? Number(form.commission_percent) || 0 : 0, is_seller: form.is_seller, active: form.active, notes: form.notes.trim() || null,
    };
    const { error: e } = editing
      ? await supabase.from('sellers').update(payload).eq('id', editing.id)
      : await supabase.from('sellers').insert(payload);
    setSaving(false);
    if (e) { setError(e.code === '23505' ? 'Já existe um colaborador com esse nome.' : e.message); return; }
    setOpen(false); onChanged();
  };

  const remove = async () => {
    if (!deleteId) return;
    await supabase.from('sellers').delete().eq('id', deleteId);
    setDeleteId(null); onChanged();
  };

  return (
    <div>
      <div className="flex justify-end mb-4">
        <button className="btn-primary" onClick={openNew}><Plus size={16} /> Novo colaborador</button>
      </div>
      <div className="card overflow-hidden">
        {loading ? (
          <div className="p-8 text-center text-slate-400 text-sm">Carregando...</div>
        ) : sellers.length === 0 ? (
          <EmptyState icon={BadgeCheck} title="Nenhum colaborador cadastrado" subtitle="Cadastre os colaboradores: vendedores (para as vendas) e quem tiver despesas a reembolsar." />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead className="bg-slate-50 border-b border-slate-200">
                <tr>
                  <th className="th">Nome</th>
                  <th className="th">E-mail</th>
                  <th className="th">Telefone</th>
                  <th className="th">Vendedor</th>
                  <th className="th text-right">Comissão padrão</th>
                  <th className="th">Situação</th>
                  <th className="th text-right">Ações</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {sellers.map((s) => (
                  <tr key={s.id} className="hover:bg-slate-50/50 cursor-pointer" onClick={() => openEdit(s, true)}>
                    <td className="td font-medium text-slate-900">{s.name}</td>
                    <td className="td text-slate-600">{s.email || '—'}</td>
                    <td className="td text-slate-600">{s.phone || '—'}</td>
                    <td className="td">{s.is_seller ? <Badge tone="blue">Vendedor</Badge> : <span className="text-xs text-slate-400">—</span>}</td>
                    <td className="td text-right">{s.is_seller ? `${Number(s.commission_percent) || 0}%` : '—'}</td>
                    <td className="td">{s.active ? <Badge tone="green">Ativo</Badge> : <Badge tone="slate">Inativo</Badge>}</td>
                    <td className="td" onClick={(e) => e.stopPropagation()}>
                      <div className="flex justify-end gap-1">
                        <button className="icon-btn" onClick={() => openEdit(s)}><Pencil size={15} /></button>
                        <button className="icon-btn hover:text-red-600" onClick={() => setDeleteId(s.id)}><Trash2 size={15} /></button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {open && (
        <Modal title={viewing ? 'Consultar colaborador' : editing ? 'Editar colaborador' : 'Novo colaborador'} onClose={() => setOpen(false)}>
          <div className="space-y-4">
            {error && <div className="text-sm text-red-600 bg-red-50 rounded-lg p-3">{error}</div>}
            <fieldset disabled={viewing} className="space-y-4 min-w-0">
              <Field label="Nome"><input className="input" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></Field>
              <div className="grid sm:grid-cols-2 gap-4">
                <Field label="E-mail"><input className="input" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} /></Field>
                <Field label="Telefone"><input className="input" value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} /></Field>
                <Field label="É vendedor?" hint="aparece no campo Vendedor das vendas">
                  <select className="input" value={form.is_seller ? '1' : '0'} onChange={(e) => setForm({ ...form, is_seller: e.target.value === '1' })}>
                    <option value="1">Sim</option>
                    <option value="0">Não</option>
                  </select>
                </Field>
                {form.is_seller && (
                  <Field label="Comissão padrão (%)" hint="sugerida ao escolher o vendedor na venda">
                    <input type="number" step="0.01" min={0} className="input" value={form.commission_percent}
                      onChange={(e) => setForm({ ...form, commission_percent: Number(e.target.value) })} />
                  </Field>
                )}
                <Field label="Situação">
                  <select className="input" value={form.active ? '1' : '0'} onChange={(e) => setForm({ ...form, active: e.target.value === '1' })}>
                    <option value="1">Ativo</option>
                    <option value="0">Inativo (não aparece em novos lançamentos)</option>
                  </select>
                </Field>
              </div>
              <Field label="Observações"><textarea className="input" rows={2} value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} /></Field>
            </fieldset>
            <ViewEditFooter viewing={viewing} saving={saving} onEdit={() => setViewing(false)} onClose={() => setOpen(false)} onSave={save} />
          </div>
        </Modal>
      )}

      {deleteId && (
        <Modal title="Excluir colaborador" onClose={() => setDeleteId(null)}>
          <ConfirmDelete
            message="Excluir este colaborador? As vendas dele ficam sem vendedor (não são excluídas). Se ele tiver despesas lançadas, a exclusão é bloqueada — marque como Inativo."
            onConfirm={remove} onCancel={() => setDeleteId(null)}
          />
        </Modal>
      )}
    </div>
  );
}
