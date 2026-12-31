import { useEffect, useState } from 'react';
import { Plane } from 'lucide-react';
import { supabase, type Purchase, type Installment, BRL, formatDate } from '../lib/supabase';
import { Field, Badge } from './ui';

type SoldItem = { id: string; code: string; date: string; customer: string; part: string; quantity: number; cost: number; share: number };

// Taxa de importação da compra: conta própria no Contas a Pagar, somada ao custo das peças.
// Funciona também no modo consulta e grava na hora, sem mexer na parcela do fornecedor.
export default function PurchaseTax({ purchase, blocked, onSaved }: { purchase: Purchase; blocked?: boolean; onSaved: () => Promise<void> | void }) {
  const current = Number(purchase.import_tax) || 0;
  const [amount, setAmount] = useState(current > 0 ? String(current) : '');
  const [due, setDue] = useState(purchase.import_tax_due_date ?? '');
  const [inst, setInst] = useState<Installment | null>(null);
  const [sold, setSold] = useState<SoldItem[]>([]);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState('');

  useEffect(() => {
    let alive = true;
    setAmount(current > 0 ? String(current) : '');
    setDue(purchase.import_tax_due_date ?? '');
    setPicked(new Set());
    (async () => {
      const [iRes, pRes] = await Promise.all([
        supabase.from('installments').select('*').eq('reference_type', 'purchase_tax').eq('purchase_id', purchase.id).maybeSingle(),
        supabase.from('purchase_items').select('part_id, quantity, unit_cost').eq('purchase_id', purchase.id),
      ]);
      if (!alive) return;
      if (iRes.error || pRes.error) { setError((iRes.error ?? pRes.error)!.message); return; }
      const i = iRes.data as Installment | null;
      setInst(i);
      if (i) setDue(i.due_date);
      // Fração da taxa que cabe a cada unidade: proporcional ao valor da peça na compra.
      const by = new Map<string, { q: number; v: number }>();
      let total = 0;
      for (const it of (pRes.data as any[]) ?? []) {
        const v = Number(it.quantity) * Number(it.unit_cost);
        const x = by.get(it.part_id) ?? { q: 0, v: 0 };
        by.set(it.part_id, { q: x.q + Number(it.quantity), v: x.v + v });
        total += v;
      }
      const ids = [...by].filter(([, x]) => x.v > 0 && x.q > 0).map(([id]) => id);
      if (ids.length === 0) { setSold([]); return; }
      const sRes = await supabase.from('sale_items')
        .select('id, part_id, quantity, unit_cost, part:part_id(name), sale:sale_id!inner(code, sale_date, status, customer:customer_id(name))')
        .in('part_id', ids).gte('sale.sale_date', purchase.purchase_date).neq('sale.status', 'Cancelada');
      if (!alive) return;
      if (sRes.error) { setError(sRes.error.message); return; }
      setSold(((sRes.data as any[]) ?? []).map((x) => ({
        id: x.id, code: x.sale.code, date: x.sale.sale_date, customer: x.sale.customer?.name ?? '—', part: x.part?.name ?? '—',
        quantity: Number(x.quantity), cost: Number(x.unit_cost), share: by.get(x.part_id)!.v / total / by.get(x.part_id)!.q,
      })).sort((a, b) => a.date.localeCompare(b.date)));
    })();
    return () => { alive = false; };
  }, [purchase.id, purchase.purchase_date, purchase.import_tax_due_date, current]);

  const value = Number(amount) || 0;
  const delta = value - current;
  const paid = Number(inst?.paid_amount || 0);

  const run = async (newAmount: number, none: boolean, message: string) => {
    setError(''); setDone('');
    setSaving(true);
    const { data, error: e } = await supabase.rpc('set_purchase_import_tax', {
      p_purchase_id: purchase.id, p_amount: newAmount, p_due_date: due || null, p_none: none,
      p_sale_item_ids: newAmount !== current ? [...picked] : [],
    });
    if (e) { setSaving(false); setError(e.message); return; }
    await onSaved();
    setSaving(false);
    setDone(message + (Number(data) > 0 ? ` Custo atualizado em ${data} item(ns) de venda.` : ''));
  };

  const submit = () => {
    if (!(value > 0)) { setError('Informe o valor da taxa.'); return; }
    if (!due) { setError('Informe o vencimento da taxa.'); return; }
    run(value, false, 'Taxa lançada no Contas a Pagar e somada ao custo das peças.');
  };

  return (
    <div className="border border-sky-100 bg-sky-50 rounded-xl p-4 space-y-3">
      <div className="flex items-center gap-2 flex-wrap">
        <span className="text-sm font-semibold text-slate-800 inline-flex items-center gap-1.5"><Plane size={14} className="text-sky-500" /> Taxa de importação</span>
        {current > 0
          ? inst?.paid ? <Badge tone="green">Paga</Badge> : paid > 0 ? <Badge tone="blue">Parcial · pago {BRL(paid)}</Badge> : <Badge tone="amber">A pagar</Badge>
          : purchase.import_tax_status === 'none' ? <Badge tone="slate">Não houve taxa</Badge>
          : purchase.import_tax_status === 'pending' ? <Badge tone="amber">Aguardando cobrança</Badge> : null}
        {inst?.paid && inst.paid_date && <span className="text-xs text-slate-500">em {formatDate(inst.paid_date)}</span>}
      </div>
      <p className="text-xs text-slate-500">Vira uma conta separada no Contas a Pagar e soma no custo das peças. A parcela do fornecedor não muda.</p>
      {blocked ? (
        <p className="text-xs text-amber-700">Para lançar ou alterar a taxa, salve ou cancele a edição e abra a compra clicando na linha.</p>
      ) : (
        <>
          <div className="grid sm:grid-cols-2 gap-4">
            <Field label="Valor (R$)"><input type="number" step="0.01" min={0} className="input" value={amount} onChange={(e) => setAmount(e.target.value)} /></Field>
            <Field label="Vencimento"><input type="date" className="input" disabled={paid > 0} value={due} onChange={(e) => setDue(e.target.value)} /></Field>
          </div>
          {sold.length > 0 && value > 0 && Math.abs(delta) > 0.004 && (
            <div className="bg-white rounded-lg border border-sky-100 p-3 space-y-2">
              <p className="text-xs text-slate-600">
                Estas vendas têm peças iguais às desta compra e foram feitas depois dela. Marque as que usaram peças <strong>desta compra</strong> para corrigir o custo e o lucro. O valor cobrado do cliente não muda.
              </p>
              <div className="max-h-48 overflow-y-auto space-y-1">
                {sold.map((x) => (
                  <label key={x.id} className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                    <input type="checkbox" checked={picked.has(x.id)} onChange={() => setPicked((prev) => { const n = new Set(prev); if (n.has(x.id)) n.delete(x.id); else n.add(x.id); return n; })} />
                    <span className="flex-1 min-w-0">{x.code} · {formatDate(x.date)} · {x.customer} · {x.quantity}x {x.part}</span>
                    <span className="shrink-0 text-slate-500">custo {BRL(x.cost)} → <strong className="text-slate-700">{BRL(Math.max(x.cost + delta * x.share, 0))}</strong></span>
                  </label>
                ))}
              </div>
            </div>
          )}
          <div className="flex gap-2 flex-wrap">
            <button type="button" className="btn-primary" disabled={saving} onClick={submit}>{saving ? 'Salvando...' : current > 0 ? 'Salvar taxa' : 'Lançar taxa'}</button>
            {current > 0 ? (
              <button type="button" className="btn-secondary" disabled={saving} onClick={() => {
                if (window.confirm(`Remover a taxa de ${BRL(current)} desta compra? Ela sai do Contas a Pagar e do custo das peças.${sold.length ? ' Vendas que tiveram o custo corrigido não voltam sozinhas.' : ''}`)) run(0, false, 'Taxa removida.');
              }}>Remover taxa</button>
            ) : purchase.import_tax_status === 'none' ? (
              <button type="button" className="btn-secondary" disabled={saving} onClick={() => run(0, false, 'A compra voltou a aguardar a cobrança.')}>Voltar para "aguardando"</button>
            ) : (
              <button type="button" className="btn-secondary" disabled={saving} onClick={() => run(0, true, 'Marcada como sem taxa.')}>Não houve taxa</button>
            )}
          </div>
        </>
      )}
      {error && <div className="text-sm text-red-600 bg-red-50 rounded-lg p-3">{error}</div>}
      {done && <div className="text-sm text-emerald-700 bg-emerald-50 rounded-lg p-3">{done}</div>}
    </div>
  );
}
