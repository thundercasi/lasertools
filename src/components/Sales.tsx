import { Fragment, useEffect, useMemo, useState, useRef } from 'react';
import { Plus, Pencil, Trash2, Receipt, Search, Paperclip, FileText, X, ExternalLink, ChevronDown, ChevronRight, Layers } from 'lucide-react';
import { supabase, type Sale, type Customer, type SaleFile, type SaleItem, type SaleService, type PurchaseService, type Part, type PartUnit, type PartStock, type Seller, type SaleExpense, type Installment, BRL, formatDate } from '../lib/supabase';
import { ExpenseModal, openExpenseFile, saveExpenseDraft, type ExpenseDraft } from './Reimbursements';
import CustomerPicker from './CustomerPicker';
import { Modal, Field, Badge, EmptyState, PageHeader, ConfirmDelete, ConfirmFinancialSync, statusTone, ViewEditFooter } from './ui';
import { useSessionState } from '../lib/useSessionState';

const SALE_STATUS = ['Pendente', 'Em andamento', 'Concluída', 'Cancelada'] as const;

// Forma de pagamento combinada com o cliente.
const SALE_PAYMENT_METHODS = ['PIX', 'Cartão de crédito', 'Cartão de débito', 'Boleto', 'Transferência', 'Dinheiro', 'Troca/Permuta'] as const;

const emptyForm = {
  code: '', customer_id: '', seller_id: '', referrer_id: '', status: 'Pendente', payment_method: '',
  sale_date: new Date().toISOString().slice(0, 10),
  currency: 'BRL', total_amount: 0, installment_count: 1, installment_interval_days: 30,
  first_installment_date: new Date().toISOString().slice(0, 10),
  nf_tax: 0, nf_fee: 0, salesperson_commission: 0, referral_commission: 0, referral_due_date: '', card_fee_percent: 0,
  delivery_fee: 0, delivery_cost: 0, notes: '',
};

type SaleRow = { part_id: string; condition: string; part_unit_id: string; quantity: number; unit_price: number; serial_number: string };

// Serviço cobrado do cliente junto com as peças (não mexe no estoque).
type ServiceRow = { description: string; amount: number };
const SERVICE_SUGGESTIONS = ['Instalação ndYag', 'Mão de obra de instalação', 'Mão de obra de manutenção', 'Visita técnica', 'Calibração'] as const;

// Reembolso cobrado do cliente à parte (sem NF): vai direto para o Contas a Receber.
type ReimbDraft = { description: string; amount: number; due_date: string };
const emptyReimb = (): ReimbDraft => ({ description: '', amount: 0, due_date: new Date().toLocaleDateString('en-CA') });
const REIMB_SUGGESTIONS = ['Deslocamento', 'Hospedagem', 'Alimentação', 'Pedágio', 'Frete'] as const;

const inputCls = 'input';

export default function Sales({ onNewCustomer, openId, onOpenConsumed, onRecordClosed }: { onNewCustomer?: () => void; openId?: string; onOpenConsumed?: () => void; onRecordClosed?: () => void } = {}) {
  const [items, setItems] = useState<Sale[]>([]);
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [stockParts, setStockParts] = useState<Part[]>([]);
  const [allParts, setAllParts] = useState<Part[]>([]);
  const [availableUnits, setAvailableUnits] = useState<PartUnit[]>([]);
  const [stockByCondition, setStockByCondition] = useState<PartStock[]>([]);
  const [costBySale, setCostBySale] = useState<Record<string, number>>({});
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState('');
  const [customerFilter, setCustomerFilter] = useState('');
  const [groupFilter, setGroupFilter] = useState('');
  const [groupNames, setGroupNames] = useState<Map<string, string>>(new Map());
  const [sellers, setSellers] = useState<Seller[]>([]);
  const [sellerFilter, setSellerFilter] = useState('');
  // Despesas da venda: soma por venda (lista) e as da venda aberta (form).
  const [expBySale, setExpBySale] = useState<Record<string, number>>({});
  const [saleExpenses, setSaleExpenses] = useState<SaleExpense[]>([]);
  const [expenseModal, setExpenseModal] = useState<SaleExpense | null | undefined>(undefined);
  // Venda nova: as despesas ficam em rascunho e são gravadas junto com a venda.
  const [expenseDrafts, setExpenseDrafts] = useState<ExpenseDraft[]>([]);
  const [draftIndex, setDraftIndex] = useState<number | null>(null); // null = fechado; -1 = nova
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<Sale | null>(null);
  const [form, setForm] = useState(emptyForm);
  const [saving, setSaving] = useState(false);
  const [confirmSync, setConfirmSync] = useState(false);
  const [paidCount, setPaidCount] = useState(0);

  const countPaidInstallments = async (saleId: string) => {
    try {
      const { count, error: e } = await supabase
        .from('installments')
        .select('id', { count: 'exact', head: true })
        .eq('reference_type', 'sale')
        .eq('reference_id', saleId)
        .eq('paid', true);
      if (e) { console.error('countPaidInstallments falhou:', e); return 0; }
      return count ?? 0;
    } catch (e) {
      console.error('countPaidInstallments falhou:', e);
      return 0;
    }
  };
  const [error, setError] = useState('');
  const [deleteId, setDeleteId] = useState<string | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [expandedItems, setExpandedItems] = useState<Record<string, SaleItem[]>>({});
  const [expandedServices, setExpandedServices] = useState<Record<string, SaleService[]>>({});
  const [services, setServices] = useState<ServiceRow[]>([]);
  // Serviços de terceiros pagos em Compras e ligados à venda aberta (na venda nova, os escolhidos).
  const [thirdParty, setThirdParty] = useState<PurchaseService[]>([]);
  const [freeServices, setFreeServices] = useState<PurchaseService[]>([]); // ainda sem venda
  const [linkError, setLinkError] = useState('');
  const [reimbs, setReimbs] = useState<Installment[]>([]); // venda já salva
  const [reimbDrafts, setReimbDrafts] = useState<ReimbDraft[]>([]); // venda nova
  const [reimbForm, setReimbForm] = useState<ReimbDraft | null>(null);
  const [reimbError, setReimbError] = useState('');
  const [reimbSaving, setReimbSaving] = useState(false);
  const [reimbBySale, setReimbBySale] = useState<Record<string, number>>({});
  const [expandedLoading, setExpandedLoading] = useState<string | null>(null);

  const toggleExpand = async (id: string) => {
    if (expandedId === id) { setExpandedId(null); return; }
    setExpandedId(id);
    if (!expandedItems[id]) {
      setExpandedLoading(id);
      const [{ data }, { data: sv }] = await Promise.all([
        supabase.from('sale_items').select('*, part:part_id(*)').eq('sale_id', id),
        supabase.from('sale_services').select('*').eq('sale_id', id).order('position'),
      ]);
      setExpandedServices((prev) => ({ ...prev, [id]: (sv as SaleService[]) ?? [] }));
      setExpandedItems((prev) => ({ ...prev, [id]: (data as any) ?? [] }));
      setExpandedLoading(null);
    }
  };
  const [files, setFiles] = useState<SaleFile[]>([]);
  const [fileError, setFileError] = useState('');
  const [uploading, setUploading] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [rows, setRows] = useSessionState<SaleRow[]>('sale:rows', [{ part_id: '', condition: 'Novo', part_unit_id: '', quantity: 1, unit_price: 0, serial_number: '' }]);
  const [serialsByPart, setSerialsByPart] = useState<Map<string, string[]>>(new Map());
  // Preço e custo de referência por peça+condição (cadastro da peça).
  const [condRef, setCondRef] = useState<Map<string, { price: number; cost: number }>>(new Map());

  const load = async () => {
    setLoading(true);
    setError('');
    try {
      supabase.from('sellers').select('*').order('name').then(({ data }) => setSellers((data as Seller[]) ?? []));
      loadExpenseSums();
      loadReimbSums();
      supabase.from('customer_groups').select('id, name').then(({ data }) =>
        setGroupNames(new Map(((data as { id: string; name: string }[]) ?? []).map((g) => [g.id, g.name]))));
      const [cRes, pRes, piRes, siRes, unitsRes, stockRes, cpRes, psRes] = await Promise.all([
        supabase.from('customers').select('*').order('name'),
        supabase.from('parts').select('*').order('name'),
        supabase.from('purchase_items').select('part_id, serial_number').not('serial_number', 'is', null).neq('serial_number', ''),
        supabase.from('sale_items').select('sale_id, unit_cost, quantity'),
        supabase.from('part_units').select('*').order('code'),
        supabase.from('part_stock').select('*'),
        supabase.from('part_condition_prices').select('part_id, condition, unit_price, unit_cost'),
        supabase.from('purchase_services').select('sale_id, amount_brl').not('sale_id', 'is', null),
      ]);
      const refMap = new Map<string, { price: number; cost: number }>();
      for (const r of (cpRes.data as any[]) ?? []) {
        refMap.set(`${r.part_id}|${r.condition}`, { price: Number(r.unit_price) || 0, cost: Number(r.unit_cost) || 0 });
      }
      setCondRef(refMap);
      setCustomers((cRes.data as Customer[]) ?? []);
      const allP = (pRes.data as Part[]) ?? [];
      setAllParts(allP);
      setAvailableUnits((unitsRes.data as PartUnit[]) ?? []);
      setStockByCondition((stockRes.data as PartStock[]) ?? []);
      setStockParts(allP.filter((p) => Number(p.stock_quantity) > 0));

      // Real acquisition cost (COGS) of each sale, from the cost locked-in
      // on each sale_item at the moment it was sold — used so "Líquido"
      // reflects the actual cost of the parts, not just fees/commissions.
      const costMap: Record<string, number> = {};
      for (const si of (siRes.data as any[]) ?? []) {
        costMap[si.sale_id] = (costMap[si.sale_id] ?? 0) + Number(si.unit_cost) * Number(si.quantity);
      }
      // Serviço de terceiro (Compras) ligado à venda também é custo dela.
      for (const ps of (psRes.data as any[]) ?? []) {
        costMap[ps.sale_id] = (costMap[ps.sale_id] ?? 0) + Number(ps.amount_brl);
      }
      setCostBySale(costMap);

      const serialMap = new Map<string, string[]>();
      for (const pi of (piRes.data as any[]) ?? []) {
        if (pi.serial_number && pi.part_id) {
          const arr = serialMap.get(pi.part_id) ?? [];
          if (!arr.includes(pi.serial_number)) arr.push(pi.serial_number);
          serialMap.set(pi.part_id, arr);
        }
      }
      setSerialsByPart(serialMap);

      let sRes = await supabase.from('sales').select('*, customer(*)').order('sale_date', { ascending: false });
      if (sRes.error && /relationship.*schema cache/i.test(sRes.error.message)) {
        sRes = await supabase.from('sales').select('*').order('sale_date', { ascending: false });
      }
      if (sRes.error) setError(sRes.error.message);
      const sales = (sRes.data as Sale[]) ?? [];
      if (sales.length && !sales[0].customer && (cRes.data as Customer[])) {
        const custMap = new Map((cRes.data as Customer[]).map((c) => [c.id, c]));
        sales.forEach((s) => { s.customer = (s.customer_id && custMap.get(s.customer_id)) || null; });
      }
      // Vendas de serviço (OS): o custo do reparo fica na própria venda.
      setCostBySale((prev) => {
        const next = { ...prev };
        for (const s of sales) if (Number(s.service_cost) > 0) next[s.id] = (next[s.id] ?? 0) + Number(s.service_cost);
        return next;
      });
      setItems(sales);
    } catch (err: any) {
      setError(err?.message ?? 'Falha ao carregar vendas.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { load(); }, []);

  // Veio de outra tela (Contas a Receber) para ver uma venda específica.
  useEffect(() => {
    if (!openId || loading) return;
    const s = items.find((x) => x.id === openId);
    if (s) { openEdit(s, true); openedByLink.current = true; }
    onOpenConsumed?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openId, loading, items]);

  // Aberta por link (ex.: Histórico da Peça): ao fechar, volta para a tela de origem.
  const openedByLink = useRef(false);
  useEffect(() => {
    if (!open && openedByLink.current) {
      openedByLink.current = false;
      onRecordClosed?.();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  // Clientes que têm venda, com a quantidade — alimenta o filtro por cliente.
  const loadExpenseSums = async () => {
    const { data } = await supabase.from('sale_expenses').select('sale_id, amount').not('sale_id', 'is', null);
    const m: Record<string, number> = {};
    for (const e of (data as any[]) ?? []) m[e.sale_id] = (m[e.sale_id] ?? 0) + Number(e.amount);
    setExpBySale(m);
  };
  const SERVICE_SELECT = '*, purchase:purchase_id(code, supplier:supplier_id(name))';
  const loadFreeServices = async () => {
    const { data, error: e } = await supabase.from('purchase_services').select(SERVICE_SELECT).is('sale_id', null).order('created_at', { ascending: false });
    if (e) { setLinkError(`Falha ao carregar os serviços de Compras: ${e.message}`); return; }
    setFreeServices((data as any[]) ?? []);
  };
  // Só vincula se o serviço continua livre: outra pessoa pode ter usado antes.
  const linkToSale = async (serviceId: string, saleId: string): Promise<string | null> => {
    const { data, error: e } = await supabase.from('purchase_services').update({ sale_id: saleId }).eq('id', serviceId).is('sale_id', null).select('id');
    if (e) return e.message;
    return data && data.length > 0 ? null : 'este serviço já foi vinculado a outra venda ou a compra foi alterada';
  };
  const linkService = async (id: string) => {
    const x = freeServices.find((f) => f.id === id);
    if (!x) return;
    setLinkError('');
    if (editing) {
      const msg = await linkToSale(id, editing.id);
      if (msg) { setLinkError(`Não foi possível vincular: ${msg}.`); loadFreeServices(); return; }
      load();
    }
    setThirdParty((p) => [...p, x]);
    setFreeServices((p) => p.filter((f) => f.id !== id));
  };
  const unlinkService = async (x: PurchaseService) => {
    setLinkError('');
    if (editing) {
      const { error: e } = await supabase.from('purchase_services').update({ sale_id: null }).eq('id', x.id).eq('sale_id', editing.id);
      if (e) { setLinkError(e.message); return; }
      load();
    }
    setThirdParty((p) => p.filter((f) => f.id !== x.id));
    setFreeServices((p) => [x, ...p]);
  };
  const loadReimbSums = async () => {
    const { data } = await supabase.from('installments').select('sale_id, amount').eq('reference_type', 'sale_reimbursement');
    const m: Record<string, number> = {};
    for (const r of (data as any[]) ?? []) m[r.sale_id] = (m[r.sale_id] ?? 0) + Number(r.amount);
    setReimbBySale(m);
  };
  const loadReimbs = async (saleId: string) => {
    const { data, error: e } = await supabase.from('installments').select('*').eq('reference_type', 'sale_reimbursement').eq('sale_id', saleId).order('due_date');
    if (e) { setReimbError(`Falha ao carregar os reembolsos: ${e.message}`); return; }
    setReimbs((data as Installment[]) ?? []);
  };
  const insertReimb = async (d: ReimbDraft, saleId: string, customerId: string | null): Promise<string | null> => {
    const { error: e } = await supabase.from('installments').insert({
      reference_type: 'sale_reimbursement', reference_id: saleId, sale_id: saleId, customer_id: customerId,
      installment_number: 1, description: d.description.trim(), amount: d.amount, due_date: d.due_date,
      paid: false, paid_amount: 0, currency: 'BRL',
    });
    return e?.message ?? null;
  };
  const addReimb = async () => {
    if (!reimbForm) return;
    if (!reimbForm.description.trim()) { setReimbError('Descreva o reembolso (ex.: Deslocamento).'); return; }
    if (!(Number(reimbForm.amount) > 0)) { setReimbError('Informe o valor do reembolso.'); return; }
    if (!reimbForm.due_date) { setReimbError('Informe o vencimento do reembolso.'); return; }
    setReimbError('');
    if (!editing) { setReimbDrafts((p) => [...p, reimbForm]); setReimbForm(null); return; }
    setReimbSaving(true);
    const msg = await insertReimb(reimbForm, editing.id, editing.customer_id);
    setReimbSaving(false);
    if (msg) { setReimbError(msg); return; }
    setReimbForm(null);
    loadReimbs(editing.id); loadReimbSums();
  };
  const removeReimb = async (r: Installment) => {
    setReimbError('');
    // Confere no banco: a baixa ou o boleto podem ter sido feitos depois de abrir a venda.
    const [{ data: cur, error: ce }, { data: bol, error: be }] = await Promise.all([
      supabase.from('installments').select('paid, paid_amount').eq('id', r.id).maybeSingle(),
      supabase.from('boletos').select('id').eq('installment_id', r.id).in('status', ['Processando', 'Emitido', 'Pago']).limit(1),
    ]);
    if (ce || be) { setReimbError((ce ?? be)!.message); return; }
    if (cur && (cur.paid || Number(cur.paid_amount) > 0)) { setReimbError('Este reembolso já tem recebimento. Estorne no Contas a Receber antes de excluir.'); return; }
    if (bol && bol.length > 0) { setReimbError('Este reembolso tem boleto ativo. Cancele o boleto no Contas a Receber antes de excluir.'); return; }
    if (!confirm(`Excluir o reembolso "${r.description}" de ${BRL(r.amount)}?`)) return;
    const { error: e } = await supabase.from('installments').delete().eq('id', r.id);
    if (e) { setReimbError(e.message); return; }
    if (r.sale_id) loadReimbs(r.sale_id);
    loadReimbSums();
  };
  const loadSaleExpenses = async (saleId: string) => {
    const { data } = await supabase.from('sale_expenses').select('*').eq('sale_id', saleId).order('expense_date');
    setSaleExpenses((data as SaleExpense[]) ?? []);
  };
  const removeExpense = async (e: SaleExpense) => {
    if (!confirm(`Excluir a despesa "${e.category}" de ${BRL(e.amount)}?`)) return;
    const { error: delErr } = await supabase.from('sale_expenses').delete().eq('id', e.id);
    if (delErr) { setError(delErr.message); return; }
    if (e.file_path) await supabase.storage.from('sale-files').remove([e.file_path]);
    if (e.sale_id) loadSaleExpenses(e.sale_id);
    loadExpenseSums();
  };

  const sellerName = (id: string | null | undefined) => (id ? sellers.find((x) => x.id === id)?.name ?? '' : '');

  const groupOf = (customerId: string | null | undefined) => {
    const gid = customers.find((c) => c.id === customerId)?.group_id;
    return gid ? groupNames.get(gid) ?? '' : '';
  };

  const customersWithSales = useMemo(() => {
    const count = new Map<string, number>();
    for (const s of items) if (s.customer_id) count.set(s.customer_id, (count.get(s.customer_id) ?? 0) + 1);
    return customers.filter((c) => count.has(c.id)).map((c) => ({ ...c, salesCount: count.get(c.id)! }));
  }, [items, customers]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    let list = customerFilter ? items.filter((s) => s.customer_id === customerFilter) : items;
    if (sellerFilter) list = list.filter((s) => (sellerFilter === '__none' ? !s.seller_id : s.seller_id === sellerFilter));
    if (groupFilter) {
      const ids = new Set(customers.filter((c) => groupFilter === '__none' ? !c.group_id : c.group_id === groupFilter).map((c) => c.id));
      list = list.filter((s) => s.customer_id && ids.has(s.customer_id));
    }
    if (q) {
      list = list.filter((s) =>
        s.code.toLowerCase().includes(q) ||
        s.customer?.name.toLowerCase().includes(q) ||
        groupOf(s.customer_id).toLowerCase().includes(q) ||
        sellerName(s.seller_id).toLowerCase().includes(q) ||
        sellerName(s.referrer_id).toLowerCase().includes(q) ||
        s.status.toLowerCase().includes(q)
      );
    }
    return list;
  }, [items, query, customerFilter, groupFilter, sellerFilter, customers, groupNames, sellers]);

  const computedTotal = useMemo(
    () => rows.reduce((sum, r) => sum + (r.part_id ? r.quantity * r.unit_price : 0), 0),
    [rows]
  );

  const servicesTotal = services.reduce((s, x) => s + (Number(x.amount) || 0), 0);
  const saleTotal = computedTotal + servicesTotal;
  const updateService = (i: number, patch: Partial<ServiceRow>) =>
    setServices((prev) => prev.map((x, idx) => (idx === i ? { ...x, ...patch } : x)));

  const updateRow = (i: number, patch: Partial<SaleRow>) =>
    setRows((prev) => prev.map((r, idx) => (idx === i ? { ...r, ...patch } : r)));
  const addRow = () => setRows((prev) => [...prev, { part_id: '', condition: 'Novo', part_unit_id: '', quantity: 1, unit_price: 0, serial_number: '' }]);
  const removeRow = (i: number) => setRows((prev) => prev.filter((_, idx) => idx !== i));

  // Clique na linha abre em modo consulta (campos travados); o lápis abre já editando.
  const [viewing, setViewing] = useState(false);

  const openNew = async () => {
    setEditing(null);
    setViewing(false);
    const today = new Date().toISOString().slice(0, 10);
    // Card fee has no fixed table (rates change with the processor/plan) —
    // just start from whatever the most recent sale actually used, so it
    // tracks reality without ever being "locked in" anywhere.
    const { data: lastSale } = await supabase
      .from('sales')
      .select('card_fee_percent')
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    const lastCardFee = Number(lastSale?.card_fee_percent) || 0;
    setForm({ ...emptyForm, sale_date: today, first_installment_date: today, card_fee_percent: lastCardFee });
    setRows([{ part_id: '', condition: 'Novo', part_unit_id: '', quantity: 1, unit_price: 0, serial_number: '' }]);
    setServices([]);
    setThirdParty([]);
    setLinkError(''); loadFreeServices();
    setFiles([]);
    setSaleExpenses([]);
    setExpenseDrafts([]);
    setReimbs([]); setReimbDrafts([]); setReimbForm(null); setReimbError('');
    setFileError('');
    setError(''); setOpen(true);
  };

  const openEdit = async (s: Sale, view = false) => {
    // Sem os serviços carregados, salvar a venda perderia o valor deles.
    const { data: sv, error: svErr } = await supabase.from('sale_services').select('*').eq('sale_id', s.id).order('position');
    if (svErr) { setError(`Não foi possível abrir a venda: ${svErr.message}`); return; }
    setServices(((sv as SaleService[]) ?? []).map((x) => ({ description: x.description, amount: Number(x.amount) })));
    const { data: tp } = await supabase.from('purchase_services').select('*, purchase:purchase_id(code, supplier:supplier_id(name))').eq('sale_id', s.id);
    setThirdParty((tp as any[]) ?? []);
    setLinkError(''); loadFreeServices();
    setEditing(s);
    // Venda gerada por OS não tem itens de estoque: só consulta por aqui.
    setViewing(view || !!s.service_order_id);
    setForm({
      code: s.code, customer_id: s.customer_id ?? '', seller_id: s.seller_id ?? '', referrer_id: s.referrer_id ?? '', status: s.status, payment_method: s.payment_method ?? '',
      sale_date: s.sale_date, currency: s.currency, total_amount: Number(s.total_amount) || 0,
      installment_count: s.installment_count, installment_interval_days: s.installment_interval_days,
      first_installment_date: s.first_installment_date ?? s.sale_date,
      nf_tax: Number(s.nf_tax) || 0, nf_fee: Number(s.nf_fee) || 0,
      salesperson_commission: Number(s.salesperson_commission) || 0,
      referral_commission: Number(s.referral_commission) || 0,
      referral_due_date: s.referral_due_date ?? '',
      card_fee_percent: Number(s.card_fee_percent) || 0,
      delivery_fee: Number(s.delivery_fee) || 0, delivery_cost: Number(s.delivery_cost) || 0,
      notes: s.notes ?? '',
    });
    const { data: fileData } = await supabase.from('sale_files').select('*').eq('sale_id', s.id).order('created_at');
    setFiles((fileData as SaleFile[]) ?? []);
    setSaleExpenses([]);
    loadSaleExpenses(s.id);
    setReimbs([]); setReimbDrafts([]); setReimbForm(null); setReimbError('');
    loadReimbs(s.id);
    setFileError('');
    const { data: si } = await supabase.from('sale_items').select('*').eq('sale_id', s.id);
    const itemRows = ((si as SaleItem[]) ?? []).map((r) => ({
      part_id: r.part_id,
      condition: r.condition ?? 'Novo',
      part_unit_id: r.part_unit_id ?? '',
      quantity: Number(r.quantity), unit_price: Number(r.unit_price),
      serial_number: r.serial_number ?? '',
    }));
    setRows(itemRows.length > 0 ? itemRows : [{ part_id: '', condition: 'Novo', part_unit_id: '', quantity: 1, unit_price: 0, serial_number: '' }]);
    setError(''); setOpen(true);
  };

  const uploadFile = async (file: File) => {
    if (!editing) return;
    if (file.size > 20 * 1024 * 1024) { setFileError(`"${file.name}" é maior que 20 MB.`); return; }
    setFileError('');
    setUploading(true);
    try {
      const ext = file.name.split('.').pop();
      const path = `${editing.id}/${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${ext}`;
      const { error: upErr } = await supabase.storage.from('sale-files').upload(path, file);
      if (upErr) { setFileError(`Falha ao enviar "${file.name}": ${upErr.message}`); return; }
      const { data: pubData } = supabase.storage.from('sale-files').getPublicUrl(path);
      const { data: rec, error: dbErr } = await supabase.from('sale_files').insert({
        sale_id: editing.id,
        file_name: file.name,
        file_url: pubData.publicUrl,
        content_type: file.type,
        file_size: file.size,
      }).select('*').single();
      if (dbErr) { setFileError(`Falha ao registrar "${file.name}": ${dbErr.message}`); return; }
      setFiles((prev) => [...prev, rec as SaleFile]);
    } catch (err: any) {
      setFileError(err?.message ?? 'Falha ao enviar arquivo.');
    } finally {
      setUploading(false);
    }
  };

  // O depósito é privado: abre o anexo por um link temporário (5 min).
  // A janela é aberta antes da chamada para o navegador não bloquear o pop-up.
  const openFile = async (f: SaleFile) => {
    const path = f.file_url.split('/sale-files/')[1];
    if (!path) return;
    const win = window.open('', '_blank');
    const { data, error: e } = await supabase.storage.from('sale-files').createSignedUrl(decodeURIComponent(path), 300);
    if (e || !data?.signedUrl) { win?.close(); setFileError(`Não foi possível abrir "${f.file_name}": ${e?.message ?? 'link indisponível'}`); return; }
    if (win) win.location.href = data.signedUrl; else window.location.href = data.signedUrl;
  };

  const removeFile = async (f: SaleFile) => {
    const path = f.file_url.split('/sale-files/')[1];
    if (path) await supabase.storage.from('sale-files').remove([path]);
    await supabase.from('sale_files').delete().eq('id', f.id);
    setFiles((prev) => prev.filter((x) => x.id !== f.id));
  };

  // Extracted so it can run BEFORE the "Atualizar financeiro?" dialog
  // opens. Previously validation only ran inside save(), which only
  // fires after the user already answered that dialog — a validation
  // error there had nowhere visible to land, since the confirm dialog
  // had already closed by then (this is what looked like the app
  // "hanging" with no visible error).
  const validateForm = (): string | null => {
    const validRows = rows.filter((r) => r.part_id);
    const usedServices = services.filter((x) => x.description.trim() || Number(x.amount) > 0);
    if (validRows.length === 0 && usedServices.length === 0) return 'Adicione ao menos uma peça ou um serviço à venda.';
    if (usedServices.some((x) => !x.description.trim())) return 'Descreva o serviço cobrado.';
    if (usedServices.some((x) => !(Number(x.amount) > 0))) return 'Informe o valor de cada serviço.';
    if (!form.customer_id) return 'Selecione um cliente.';
    if (reimbForm && (reimbForm.description.trim() || Number(reimbForm.amount) > 0)) return 'Há um reembolso do cliente preenchido e não adicionado. Clique em "Adicionar" ou em "Cancelar" nele.';
    if (!form.payment_method) return 'Selecione a forma de pagamento.';
    if (!editing && !form.seller_id) return 'Selecione o vendedor.';
    return null;
  };

  const save = async (syncFinancial: boolean = true) => {
    setError('');
    const validationError = validateForm();
    if (validationError) { setError(validationError); return; }
    const validRows = rows.filter((r) => r.part_id);
    setConfirmSync(false);
    setSaving(true);
    try {
      const validServices = services.filter((x) => x.description.trim() && Number(x.amount) > 0);
      const total = validRows.reduce((s, r) => s + r.quantity * r.unit_price, 0)
        + validServices.reduce((s, x) => s + Number(x.amount), 0);
      const payload = {
        customer_id: form.customer_id || null,
        seller_id: form.seller_id || null,
        referrer_id: form.referrer_id || null,
        status: form.status,
        payment_method: form.payment_method || null,
        sale_date: form.sale_date,
        currency: form.currency,
        total_amount: total,
        installment_count: Number(form.installment_count),
        installment_interval_days: Number(form.installment_interval_days),
        first_installment_date: form.first_installment_date || null,
        nf_tax: Number(form.nf_tax),
        nf_fee: Number(form.nf_fee),
        salesperson_commission: Number(form.salesperson_commission),
        referral_commission: form.referrer_id ? Number(form.referral_commission) : 0,
        referral_due_date: form.referrer_id ? form.referral_due_date || null : null,
        card_fee_percent: Number(form.card_fee_percent),
        delivery_fee: Number(form.delivery_fee),
        delivery_cost: Number(form.delivery_cost),
        notes: form.notes || null,
      };
      let saleId = editing?.id;
      let err;
      if (editing) {
        ({ error: err } = syncFinancial
          ? await supabase.from('sales').update(payload).eq('id', editing.id)
          : await supabase.rpc('apply_update_skip_financial', { p_table: 'sales', p_id: editing.id, p_payload: payload }));
      } else {
        const { data: existing } = await supabase.from('sales').select('code');
        const maxNum = (existing ?? []).reduce((max, s: any) => {
          const m = (s.code as string).match(/(\d+)$/);
          return m ? Math.max(max, parseInt(m[1], 10)) : max;
        }, 0);
        const finalCode = `VEND-${String(maxNum + 1).padStart(4, '0')}`;
        const { data: ins, error: ie } = await supabase.from('sales').insert({ ...payload, code: finalCode }).select('id').single();
        err = ie;
        if (ins) saleId = (ins as any).id;
      }
      if (err) { setError(err.message); return; }

      // Save sale items — stock is now recomputed automatically by the
      // database (trigger on sale_items), so no manual decrement here.
      if (saleId) {
        await supabase.from('sale_items').delete().eq('sale_id', saleId);
        for (const r of validRows) {
          const part = allParts.find((p) => p.id === r.part_id);
          // A tracked part's real cost is the cost of the exact exemplar
          // being sold — not the catalog average across all exemplars.
          const unitCost = part ? unitCostOf(r) : 0;
          const { error: ie2 } = await supabase.from('sale_items').insert({
            sale_id: saleId, part_id: r.part_id, quantity: r.quantity,
            condition: r.condition || 'Novo',
            part_unit_id: r.part_unit_id || null,
            unit_price: r.unit_price, unit_cost: unitCost,
            serial_number: r.serial_number || null,
          });
          if (ie2) { setError(ie2.message); return; }
        }
      }
      // Serviços: grava os atuais e só depois apaga os anteriores.
      if (saleId) {
        const { data: old, error: oldErr } = await supabase.from('sale_services').select('id').eq('sale_id', saleId);
        if (oldErr) { setError(oldErr.message); return; }
        if (validServices.length > 0) {
          const { error: svErr } = await supabase.from('sale_services').insert(
            validServices.map((x, position) => ({ sale_id: saleId, position, description: x.description.trim(), amount: Number(x.amount) })));
          if (svErr) { setError(`Falha ao gravar os serviços: ${svErr.message}`); return; }
        }
        if (old && old.length > 0) {
          const { error: rmErr } = await supabase.from('sale_services').delete().in('id', old.map((x: any) => x.id));
          if (rmErr) { setError(`Falha ao atualizar os serviços: ${rmErr.message}`); return; }
        }
      }
      // Despesas lançadas antes de a venda existir. A venda já está gravada
      // aqui, então uma falha só avisa — salvar de novo criaria outra venda.
      if (!editing && saleId) {
        const failed: string[] = [];
        for (const d of expenseDrafts) {
          const msg = await saveExpenseDraft(d, saleId);
          if (msg) failed.push(`${d.category} ${BRL(d.amount)}: ${msg}`);
        }
        for (const x of thirdParty) {
          const msg = await linkToSale(x.id, saleId);
          if (msg) failed.push(`Serviço de terceiro ${x.description} (${x.purchase?.code ?? ''}): ${msg}`);
        }
        for (const d of reimbDrafts) {
          const msg = await insertReimb(d, saleId, form.customer_id || null);
          if (msg) failed.push(`Reembolso do cliente ${d.description} ${BRL(d.amount)}: ${msg}`);
        }
        if (failed.length > 0) alert(`A venda foi salva, mas estes lançamentos não foram gravados. Abra a venda e lance de novo:\n\n${failed.join('\n')}`);
      }
      // The accordion caches each sale's items on first expand, so a
      // just-saved sale must have its cache dropped or it would keep
      // showing the pre-edit list of parts.
      if (saleId) {
        setExpandedItems((prev) => {
          const next = { ...prev };
          delete next[saleId as string];
          return next;
        });
      }
      setOpen(false);
    } catch (err: any) {
      console.error('Falha ao salvar a venda:', err);
      setError(err?.message ?? 'Falha ao salvar a venda.');
      return;
    } finally {
      setSaving(false);
      await load();
    }
  };

  const remove = async () => {
    if (!deleteId) return;
    // Despesa paga pela empresa só existe dentro da venda, então sai junto com
    // ela. A de colaborador continua em Reembolsos.
    const { data: own } = await supabase.from('sale_expenses').select('id, file_path').eq('sale_id', deleteId).is('collaborator_id', null);
    const { error: delErr } = await supabase.from('sales').delete().eq('id', deleteId);
    if (!delErr && own && own.length > 0) {
      await supabase.from('sale_expenses').delete().in('id', own.map((e: any) => e.id));
      const paths = own.map((e: any) => e.file_path).filter(Boolean);
      if (paths.length > 0) await supabase.storage.from('sale-files').remove(paths);
    }
    setExpandedItems((prev) => {
      const next = { ...prev };
      delete next[deleteId];
      return next;
    });
    setDeleteId(null); load();
  };

  const statusLabel = (s: string) => s;

  // Preço sugerido da condição; sem preço cadastrado para Usado, fica 0 para
  // não herdar o preço de Novo.
  const priceOf = (partId: string, cond: string) => {
    const ref = condRef.get(`${partId}|${cond}`);
    if (ref && ref.price > 0) return ref.price;
    const p = allParts.find((x) => x.id === partId);
    return cond === 'Novo' && p ? Number(p.unit_price) || 0 : 0;
  };
  // Custo da linha: o da unidade (vendas antigas, do tempo do controle por unidade); senão o custo cadastrado da
  // condição; senão o custo médio da peça.
  const unitCostOf = (r: SaleRow) => {
    const unit = r.part_unit_id ? availableUnits.find((u) => u.id === r.part_unit_id) : null;
    if (unit) return Number(unit.unit_cost) || 0;
    const ref = condRef.get(`${r.part_id}|${r.condition}`);
    if (ref && ref.cost > 0) return ref.cost;
    const p = allParts.find((x) => x.id === r.part_id);
    return p ? Number(p.unit_cost) || 0 : 0;
  };

  const shownExpenses = editing ? saleExpenses : expenseDrafts;
  const reimbTotal = (editing ? reimbs : reimbDrafts).reduce((s, r) => s + Number(r.amount), 0);
  const netCalc = () => {
    const t = saleTotal;
    const fee = Number(form.delivery_fee) || 0;
    const cost = Number(form.delivery_cost) || 0;
    const totalCost = rows.reduce((s, r) => s + (r.part_id ? unitCostOf(r) * r.quantity : 0), 0);
    const ded = t * (Number(form.nf_tax) + Number(form.nf_fee) + Number(form.salesperson_commission) + Number(form.referral_commission) + Number(form.card_fee_percent)) / 100;
    const expenses = shownExpenses.reduce((s, e) => s + Number(e.amount), 0);
    const thirdPartyCost = thirdParty.reduce((s, x) => s + Number(x.amount_brl), 0);
    return { gross: t + fee, ded, cost, totalCost, expenses, thirdPartyCost, net: t + fee - ded - cost - totalCost - expenses - thirdPartyCost + reimbTotal };
  };

  return (
    <div>
      <PageHeader
        title="Vendas"
        subtitle={customerFilter || groupFilter || sellerFilter || query ? `${filtered.length} de ${items.length} vendas` : `${items.length} vendas registradas`}
        action={<button className="btn-primary" onClick={openNew}><Plus size={16} /> Nova venda</button>}
      />

      <div className="card p-4 mb-4 flex flex-col sm:flex-row gap-3">
        <CustomerPicker
          className="sm:w-[28rem]"
          customers={customersWithSales}
          value={customerFilter}
          onChange={setCustomerFilter}
          group={groupFilter}
          onGroupChange={setGroupFilter}
          emptyLabel={groupFilter ? 'Todos os clientes do grupo' : 'Todos os clientes'}
          label={(c) => `${c.name} (${(c as typeof customersWithSales[number]).salesCount})`}
        />
        <select className="input sm:w-48" value={sellerFilter} onChange={(e) => setSellerFilter(e.target.value)}>
          <option value="">Todos os vendedores</option>
          {sellers.filter((s) => s.is_seller !== false).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          <option value="__none">Sem vendedor</option>
        </select>
        <div className="relative flex-1">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" size={18} />
          <input className="input pl-10" placeholder="Buscar por nº da venda, cliente, vendedor, indicação ou status..." value={query} onChange={(e) => setQuery(e.target.value)} />
        </div>
        {(customerFilter || groupFilter || sellerFilter || query) && (
          <button className="btn-ghost shrink-0" onClick={() => { setCustomerFilter(''); setGroupFilter(''); setSellerFilter(''); setQuery(''); }}>
            <X size={15} /> Limpar
          </button>
        )}
      </div>

      {error && <div className="text-sm text-red-600 bg-red-50 rounded-lg p-3 mb-4">{error}</div>}

      <div className="card overflow-hidden">
        {loading ? (
          <div className="p-8 text-center text-slate-400 text-sm">Carregando...</div>
        ) : filtered.length === 0 ? (
          <EmptyState icon={Receipt} title="Nenhuma venda encontrada" subtitle="Registre vendas para acompanhar a receita." />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead className="bg-slate-50 border-b border-slate-200">
                <tr>
                  <th className="th w-8"></th>
                  <th className="th">Venda</th>
                  <th className="th">Grupo</th>
                  <th className="th">Cliente</th>
                  <th className="th">Vendedor</th>
                  <th className="th">Data</th>
                  <th className="th">Parcelas</th>
                  <th className="th">Status</th>
                  <th className="th">Pagamento</th>
                  <th className="th text-right">Total</th>
                  <th className="th text-right">Líquido</th>
                  <th className="th text-right">Ações</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filtered.map((s) => {
                  const t = Number(s.total_amount) + Number(s.delivery_fee || 0);
                  const ded = t * (Number(s.nf_tax) + Number(s.nf_fee) + Number(s.salesperson_commission) + Number(s.referral_commission || 0) + Number(s.card_fee_percent)) / 100;
                  const cogs = costBySale[s.id] ?? 0;
                  const net = t - ded - Number(s.delivery_cost || 0) - cogs - (expBySale[s.id] ?? 0) + (reimbBySale[s.id] ?? 0);
                  return (
                    <Fragment key={s.id}>
                      <tr className="hover:bg-slate-50/50 transition cursor-pointer" onClick={() => openEdit(s, true)}>
                        <td className="td text-slate-400 hover:text-slate-700" title="Ver itens" onClick={(e) => { e.stopPropagation(); toggleExpand(s.id); }}>
                          {expandedId === s.id ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
                        </td>
                        <td className="td font-semibold text-slate-900 whitespace-nowrap">{s.code}</td>
                        <td className="td whitespace-nowrap">{groupOf(s.customer_id) ? <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-violet-50 text-violet-700 text-xs font-medium"><Layers size={12} />{groupOf(s.customer_id)}</span> : <span className="text-slate-400">—</span>}</td>
                        <td className="td font-medium text-slate-900">
                          {s.customer?.name ?? '—'}
                          {s.service_order_id && <span className="ml-2 align-middle"><Badge tone="violet">Serviço</Badge></span>}
                        </td>
                        <td className="td text-slate-600 whitespace-nowrap">{sellerName(s.seller_id) || <span className="text-slate-400">—</span>}
                          {s.referrer_id && <div className="text-xs text-slate-400">Indicação: {sellerName(s.referrer_id) || '—'}</div>}
                        </td>
                        <td className="td text-slate-500">{formatDate(s.sale_date)}</td>
                        <td className="td text-slate-600">
                          {s.installment_count}x
                          {s.payment_method && <div className="text-xs text-slate-400">{s.payment_method}</div>}
                        </td>
                        <td className="td"><Badge tone={statusTone(s.status)}>{statusLabel(s.status)}</Badge></td>
                        <td className="td">
                          <Badge tone={s.payment_status === 'Concluída' ? 'green' : s.payment_status === 'Parcial' ? 'blue' : 'amber'}>
                            {s.payment_status ?? 'Pendente'}
                          </Badge>
                        </td>
                        <td className="td text-right font-semibold text-slate-900">{BRL(t)}</td>
                        <td className="td text-right text-slate-600">{BRL(net)}</td>
                        <td className="td">
                          <div className="flex justify-end gap-1" onClick={(e) => e.stopPropagation()}>
                            <button className="icon-btn" onClick={() => openEdit(s)}><Pencil size={15} /></button>
                            <button className="icon-btn hover:text-red-600" onClick={async () => { setPaidCount(await countPaidInstallments(s.id)); setDeleteId(s.id); }}><Trash2 size={15} /></button>
                          </div>
                        </td>
                      </tr>
                      {expandedId === s.id && (
                        <tr className="bg-slate-50/60">
                          <td></td>
                          <td colSpan={11} className="px-5 py-3">
                            {expandedLoading === s.id ? (
                              <div className="text-xs text-slate-400 py-2">Carregando itens...</div>
                            ) : (expandedItems[s.id]?.length ?? 0) + (expandedServices[s.id]?.length ?? 0) === 0 ? (
                              <div className="text-xs text-slate-400 py-2">Nenhuma peça ou serviço nesta venda.</div>
                            ) : (
                              <table className="w-full text-sm">
                                <thead>
                                  <tr className="text-slate-400">
                                    <th className="text-left font-medium py-1.5">Peça / serviço</th>
                                    <th className="text-left font-medium py-1.5">Marca</th>
                                    <th className="text-left font-medium py-1.5">Estado</th>
                                    <th className="text-right font-medium py-1.5">Qtd</th>
                                    <th className="text-right font-medium py-1.5">Preço Unit.</th>
                                    <th className="text-right font-medium py-1.5">Subtotal</th>
                                    <th className="text-left font-medium py-1.5">Nº Série</th>
                                  </tr>
                                </thead>
                                <tbody className="divide-y divide-slate-200/70">
                                  {(expandedItems[s.id] ?? []).map((it) => (
                                    <tr key={it.id}>
                                      <td className="py-1.5 font-medium text-slate-800">{it.part?.name ?? '—'}</td>
                                      <td className="py-1.5 text-slate-500">{it.part?.brand || '—'}</td>
                                      <td className="py-1.5">
                                        <Badge tone={it.condition === 'Novo' ? 'green' : 'amber'}>
                                          {it.condition ?? 'Novo'}
                                        </Badge>
                                      </td>
                                      <td className="py-1.5 text-right text-slate-600">{it.quantity}</td>
                                      <td className="py-1.5 text-right text-slate-600">{BRL(Number(it.unit_price))}</td>
                                      <td className="py-1.5 text-right font-medium text-slate-800">{BRL(Number(it.unit_price) * Number(it.quantity))}</td>
                                      <td className="py-1.5 text-slate-500">{it.serial_number || '—'}</td>
                                    </tr>
                                  ))}
                                  {(expandedServices[s.id] ?? []).map((sv) => (
                                    <tr key={sv.id}>
                                      <td className="py-1.5 font-medium text-slate-800">{sv.description}</td>
                                      <td className="py-1.5 text-slate-500">—</td>
                                      <td className="py-1.5"><Badge tone="violet">Serviço</Badge></td>
                                      <td className="py-1.5 text-right text-slate-600">1</td>
                                      <td className="py-1.5 text-right text-slate-600">{BRL(Number(sv.amount))}</td>
                                      <td className="py-1.5 text-right font-medium text-slate-800">{BRL(Number(sv.amount))}</td>
                                      <td className="py-1.5 text-slate-500">—</td>
                                    </tr>
                                  ))}
                                </tbody>
                              </table>
                            )}
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {open && (
        <Modal title={viewing ? 'Consultar venda' : editing ? 'Editar venda' : 'Nova venda'} onClose={() => setOpen(false)} wide>
          <div className="space-y-4">
            {error && <div className="text-sm text-red-600 bg-red-50 rounded-lg p-3">{error}</div>}
            {editing?.service_order_id && (
              <div className="text-sm text-violet-700 bg-violet-50 rounded-lg p-3">
                Venda de serviço, gerada por uma Ordem de Serviço — valor {BRL(Number(editing.total_amount))}, custo do reparo {BRL(Number(editing.service_cost))}.
                As peças e valores são editados na tela <strong>Ordens de Serviço</strong>; parcelas e baixas, em Contas a Receber.
              </div>
            )}
            <fieldset disabled={viewing} className="space-y-4 min-w-0">
            <div className="grid sm:grid-cols-2 gap-4">
              <Field label="Cliente">
                <CustomerPicker
                  customers={customers}
                  value={form.customer_id}
                  onChange={(id) => setForm({ ...form, customer_id: id })}
                  onNewCustomer={onNewCustomer}
                />
              </Field>
              <Field label="Vendedor">
                <select className={inputCls} value={form.seller_id}
                  onChange={(e) => {
                    const sel = sellers.find((x) => x.id === e.target.value);
                    // Cada vendedor tem sua comissão fixa (dá para ajustar abaixo).
                    setForm({ ...form, seller_id: e.target.value, salesperson_commission: Number(sel?.commission_percent) || 0 });
                  }}>
                  <option value="">— Selecione —</option>
                  {sellers.filter((x) => (x.active && x.is_seller !== false) || x.id === form.seller_id).map((x) => (
                    <option key={x.id} value={x.id}>{x.name}{x.active ? '' : ' (inativo)'}</option>
                  ))}
                </select>
                {sellers.length === 0 && <p className="text-xs text-amber-600 mt-1">Nenhum vendedor cadastrado — cadastre em Colaboradores.</p>}
              </Field>
              <Field label="Indicação" hint="terceiro que indicou e recebe comissão">
                <select className={inputCls} value={form.referrer_id}
                  onChange={(e) => {
                    const sel = sellers.find((x) => x.id === e.target.value);
                    setForm({ ...form, referrer_id: e.target.value, referral_commission: Number(sel?.commission_percent) || 0 });
                  }}>
                  <option value="">Sem indicação</option>
                  {sellers.filter((x) => (x.active && x.is_referrer) || x.id === form.referrer_id).map((x) => (
                    <option key={x.id} value={x.id}>{x.name}{x.active ? '' : ' (inativo)'}</option>
                  ))}
                </select>
                {!sellers.some((x) => x.is_referrer) && <p className="text-xs text-slate-400 mt-1">Cadastre em Colaboradores, tipo "Indicador".</p>}
              </Field>
              <Field label="Data">
                <input
                  type="date"
                  className={inputCls}
                  value={form.sale_date}
                  onChange={(e) => {
                    const newDate = e.target.value;
                    setForm((f) => ({
                      ...f,
                      sale_date: newDate,
                      // The first installment date keeps following the sale
                      // date as a suggestion — but only while it hasn't been
                      // manually changed to something different already.
                      first_installment_date: f.first_installment_date === f.sale_date ? newDate : f.first_installment_date,
                    }));
                  }}
                />
              </Field>
              <Field label="Status">
                <select className={inputCls} value={form.status} onChange={(e) => setForm({ ...form, status: e.target.value })}>
                  {SALE_STATUS.map((s) => <option key={s} value={s}>{s}</option>)}
                </select>
              </Field>
              <Field label="Forma de pagamento">
                <select className={inputCls} value={form.payment_method} onChange={(e) => setForm({ ...form, payment_method: e.target.value })}>
                  <option value="">— Selecione —</option>
                  {SALE_PAYMENT_METHODS.map((m) => <option key={m} value={m}>{m}</option>)}
                  {form.payment_method && !(SALE_PAYMENT_METHODS as readonly string[]).includes(form.payment_method) && (
                    <option value={form.payment_method}>{form.payment_method}</option>
                  )}
                </select>
              </Field>
            </div>

            {/* Peças */}
            <div>
              <div className="flex items-center justify-between mb-2">
                <span className="label mb-0">Peças vendidas</span>
                <button type="button" className="btn-ghost text-xs px-2 py-1" onClick={addRow}><Plus size={14} /> Adicionar peça</button>
              </div>
              <div className="hidden sm:grid grid-cols-12 gap-2 px-1 mb-1 text-[11px] font-semibold text-slate-400 uppercase tracking-wide">
                <span className="col-span-3">Peça</span>
                <span className="col-span-2">Condição</span>
                <span className="col-span-3">Unidade / Nº Série</span>
                <span className="col-span-1 text-center">Qtd</span>
                <span className="col-span-2 text-right">Valor Unit.</span>
                <span className="col-span-1"></span>
              </div>
              <div className="space-y-2">
                {rows.map((r, i) => {
                  const part = allParts.find((p) => p.id === r.part_id);
                  // Available balance for the selected part AND condition.
                  const balance = stockByCondition.find(
                    (s) => s.part_id === r.part_id && s.condition === r.condition
                  );
                  const available = Number(balance?.disponivel ?? 0);
                  const partSerials = part ? (serialsByPart.get(part.id) ?? []) : [];
                  return (
                    <div key={i} className="grid grid-cols-12 gap-2 items-center">
                      <select
                        className={`${inputCls} col-span-3`}
                        value={r.part_id}
                        onChange={(e) => {
                          // Trocar a peça de um item que já tem preço mantém o preço digitado.
                          const keep = Number(r.unit_price) > 0 && !!e.target.value;
                          updateRow(i, { part_id: e.target.value, unit_price: keep ? r.unit_price : (e.target.value ? priceOf(e.target.value, r.condition) : 0), serial_number: '', part_unit_id: '' });
                        }}
                      >
                        <option value="">— Selecione —</option>
                        {allParts.map((p) => (
                          <option key={p.id} value={p.id}>{p.name}{p.brand ? ` — ${p.brand}` : ''}</option>
                        ))}
                      </select>
                      <select
                        className={`${inputCls} col-span-2 text-xs`}
                        value={r.condition}
                        onChange={(e) => updateRow(i, { condition: e.target.value, part_unit_id: '', ...(r.part_id && !(Number(r.unit_price) > 0) ? { unit_price: priceOf(r.part_id, e.target.value) } : {}) })}
                      >
                        <option value="Novo">Novo ({Number(stockByCondition.find((s) => s.part_id === r.part_id && s.condition === 'Novo')?.disponivel ?? 0)})</option>
                        <option value="Usado">Usado ({Number(stockByCondition.find((s) => s.part_id === r.part_id && s.condition === 'Usado')?.disponivel ?? 0)})</option>
                      </select>
                      <input
                        type="text" list={`serials-${i}`} placeholder="Nº Série/Lote (opc.)"
                        className={`${inputCls} col-span-3 text-xs`}
                        value={r.serial_number}
                        onChange={(e) => updateRow(i, { serial_number: e.target.value })}
                      />
                      <datalist id={`serials-${i}`}>
                        {partSerials.map((s) => <option key={s} value={s} />)}
                      </datalist>
                      <input
                        type="number" min={1} max={available || undefined} placeholder="Qtd"
                        className={`${inputCls} col-span-1 text-center`}
                        value={r.quantity}

                        onChange={(e) => updateRow(i, { quantity: Number(e.target.value) })}
                      />
                      <input
                        type="number" step="0.01" placeholder="Preço unit."
                        className={`${inputCls} col-span-2 text-right`}
                        value={r.unit_price}
                        onChange={(e) => updateRow(i, { unit_price: Number(e.target.value) })}
                      />
                      <button type="button" className="col-span-1 icon-btn hover:text-red-600 justify-self-center" onClick={() => removeRow(i)}>
                        <X size={16} />
                      </button>
                    </div>
                  );
                })}
              </div>
              {stockParts.length === 0 && (
                <p className="text-xs text-amber-600 mt-2">Nenhuma peça em estoque. Registre compras para ter peças disponíveis.</p>
              )}
              {computedTotal > 0 && (() => {
                const totalCost = rows.reduce((s, r) => s + (r.part_id ? unitCostOf(r) * r.quantity : 0), 0);
                const revenue = computedTotal;
                const margin = revenue - totalCost;
                const marginPct = revenue > 0 ? (margin / revenue) * 100 : 0;
                return (
                  <div className="mt-3 grid grid-cols-3 gap-3">
                    <div className="bg-slate-50 rounded-xl px-4 py-2.5 text-sm">
                      <div className="text-xs text-slate-400 font-semibold uppercase">Custo total</div>
                      <div className="font-semibold text-slate-700">{BRL(totalCost)}</div>
                    </div>
                    <div className="bg-slate-50 rounded-xl px-4 py-2.5 text-sm">
                      <div className="text-xs text-slate-400 font-semibold uppercase">Receita das peças</div>
                      <div className="font-semibold text-slate-900">{BRL(revenue)}</div>
                    </div>
                    <div className="bg-emerald-50 rounded-xl px-4 py-2.5 text-sm">
                      <div className="text-xs text-emerald-500 font-semibold uppercase">Margem</div>
                      <div className="font-semibold text-emerald-700">{BRL(margin)} ({marginPct.toFixed(1)}%)</div>
                    </div>
                  </div>
                );
              })()}
            </div>

            {/* Serviços cobrados */}
            <div className="border-t border-slate-200 pt-4">
              <div className="flex items-center justify-between mb-2">
                <span className="label mb-0">Serviços cobrados</span>
                <button type="button" className="btn-ghost text-xs px-2 py-1"
                  onClick={() => setServices((p) => [...p, { description: '', amount: 0 }])}><Plus size={14} /> Adicionar serviço</button>
              </div>
              {services.length === 0 ? (
                <p className="text-xs text-slate-400">Mão de obra cobrada do cliente, como a instalação do ndYag. Não mexe no estoque.</p>
              ) : (
                <div className="space-y-2">
                  {services.map((x, i) => (
                    <div key={i} className="grid grid-cols-12 gap-2 items-center">
                      <input className={`${inputCls} col-span-8`} list="service-suggestions" placeholder="Ex.: Instalação ndYag"
                        value={x.description} onChange={(e) => updateService(i, { description: e.target.value })} />
                      <input type="number" step="0.01" min={0} className={`${inputCls} col-span-3 text-right`} placeholder="Valor (R$)"
                        value={x.amount || ''} onChange={(e) => updateService(i, { amount: Number(e.target.value) })} />
                      <button type="button" className="col-span-1 icon-btn hover:text-red-600 justify-self-center" title="Remover"
                        onClick={() => setServices((p) => p.filter((_, idx) => idx !== i))}><X size={16} /></button>
                    </div>
                  ))}
                  <datalist id="service-suggestions">
                    {SERVICE_SUGGESTIONS.map((d) => <option key={d} value={d} />)}
                  </datalist>
                  <div className="text-right text-xs text-slate-500">
                    Peças {BRL(computedTotal)} + serviços {BRL(servicesTotal)} = <strong>{BRL(saleTotal)}</strong>
                  </div>
                </div>
              )}
            </div>

            <div className="grid sm:grid-cols-2 gap-4">
              <Field label="Taxa entrega (R$)" hint="cliente paga">
                <input type="number" step="0.01" className={inputCls} value={form.delivery_fee} onChange={(e) => setForm({ ...form, delivery_fee: Number(e.target.value) })} />
              </Field>
              {/* Só em vendas antigas que já têm valor aqui; hoje o frete pago entra em Despesas da venda. */}
              {Number(editing?.delivery_cost) > 0 && (
                <Field label="Custo entrega (R$)" hint="nós pagamos">
                  <input type="number" step="0.01" className={inputCls} value={form.delivery_cost} onChange={(e) => setForm({ ...form, delivery_cost: Number(e.target.value) })} />
                </Field>
              )}
            </div>
            </fieldset>

            {/* Serviços de terceiros já lançados em Compras — também liberado em modo consulta */}
            <div className="border-t border-slate-200 pt-4">
              <span className="text-xs font-semibold text-slate-600 uppercase tracking-wide">Serviços de terceiros (pagos por nós)</span>
              {linkError && <div className="text-sm text-red-600 bg-red-50 rounded-lg p-3 mt-2">{linkError}</div>}
              <div className="space-y-1.5 mt-2">
                {thirdParty.map((x) => (
                  <div key={x.id} className="flex items-center gap-3 bg-slate-50 rounded-lg px-3 py-2 text-sm">
                    <span className="text-slate-800 truncate"><span className="font-medium">{x.description}</span><span className="text-slate-500"> · {x.purchase?.code} · {x.purchase?.supplier?.name ?? '—'}</span></span>
                    <span className="ml-auto font-semibold shrink-0">{BRL(Number(x.amount_brl))}</span>
                    <button type="button" className="icon-btn hover:text-red-600 shrink-0" title="Desvincular desta venda (a compra continua)" onClick={() => unlinkService(x)}><X size={14} /></button>
                  </div>
                ))}
                {freeServices.length > 0 ? (
                  <select className={inputCls} value="" onChange={(e) => linkService(e.target.value)}>
                    <option value="">Vincular serviço lançado em Compras...</option>
                    {freeServices.map((x) => (
                      <option key={x.id} value={x.id}>{x.purchase?.code} — {x.purchase?.supplier?.name ?? '—'} — {x.description} — {BRL(Number(x.amount_brl))}</option>
                    ))}
                  </select>
                ) : thirdParty.length === 0 && (
                  <p className="text-xs text-slate-400">Nenhum serviço de Compras aguardando venda. Lance em Compras e ele aparece aqui para vincular.</p>
                )}
                {thirdParty.length > 0 && <div className="text-right text-xs text-slate-500">Já descontado do Líquido</div>}
              </div>
            </div>

            {/* Despesas da venda — fora do fieldset para poder lançar também em modo consulta */}
            <div className="border-t border-slate-200 pt-4">
              <div className="flex items-center justify-between mb-2">
                <span className="text-xs font-semibold text-slate-600 uppercase tracking-wide">Despesas da venda</span>
                <button type="button" onClick={() => (editing ? setExpenseModal(null) : setDraftIndex(-1))}
                  className="inline-flex items-center gap-1.5 text-xs font-semibold text-sky-600 hover:text-sky-700">
                  <Plus size={14} /> Lançar despesa
                </button>
              </div>
              {shownExpenses.length === 0 ? (
                <p className="text-xs text-slate-400">Nenhuma despesa lançada (deslocamento, frete, alimentação, hospedagem...).</p>
              ) : (
                <div className="space-y-1.5">
                  {shownExpenses.map((e, i) => {
                    const saved = editing ? saleExpenses[i] : null;
                    return (
                      <div key={saved?.id ?? i} className="flex items-center gap-3 bg-slate-50 rounded-lg px-3 py-2 text-sm">
                        <span className="text-slate-500 w-20 shrink-0">{formatDate(e.expense_date)}</span>
                        <span className="text-slate-800 truncate">
                          <span className="font-medium">{e.category}</span>
                          {e.description && <span className="text-slate-500"> · {e.description}</span>}
                        </span>
                        {saved?.file_path && (
                          <button type="button" className="text-sky-600 shrink-0" title={saved.file_name ?? 'Comprovante'}
                            onClick={() => openExpenseFile(saved.file_path!, setFileError)}><Paperclip size={14} /></button>
                        )}
                        <span className="ml-auto text-xs text-slate-500 shrink-0">{e.collaborator_id ? sellerName(e.collaborator_id) || '—' : 'Empresa'}</span>
                        {e.collaborator_id && (e.reimbursed ? <Badge tone="green">Reembolsado</Badge> : <Badge tone="amber">A reembolsar</Badge>)}
                        <span className="font-semibold shrink-0">{BRL(e.amount)}</span>
                        <button type="button" className="icon-btn shrink-0" title="Editar"
                          onClick={() => (saved ? setExpenseModal(saved) : setDraftIndex(i))}><Pencil size={14} /></button>
                        <button type="button" className="icon-btn hover:text-red-600 shrink-0" title="Excluir"
                          onClick={() => (saved ? removeExpense(saved) : setExpenseDrafts((p) => p.filter((_, x) => x !== i)))}><Trash2 size={14} /></button>
                      </div>
                    );
                  })}
                  <div className="text-right text-xs text-slate-500 pt-1">
                    Total: <strong>{BRL(shownExpenses.reduce((s, e) => s + Number(e.amount), 0))}</strong> — já descontado do Líquido
                  </div>
                </div>
              )}
            </div>

            {/* Reembolsos do cliente — também liberado em modo consulta */}
            <div className="border-t border-slate-200 pt-4">
              <div className="flex items-center justify-between mb-2">
                <span className="text-xs font-semibold text-slate-600 uppercase tracking-wide">Reembolsos do cliente (fora da venda)</span>
                {!reimbForm && (
                  <button type="button" onClick={() => { setReimbError(''); setReimbForm(emptyReimb()); }}
                    className="inline-flex items-center gap-1.5 text-xs font-semibold text-sky-600 hover:text-sky-700">
                    <Plus size={14} /> Cobrar reembolso
                  </button>
                )}
              </div>
              {reimbError && <div className="text-sm text-red-600 bg-red-50 rounded-lg p-3 mb-2">{reimbError}</div>}
              {(editing ? reimbs : reimbDrafts).length === 0 && !reimbForm && (
                <p className="text-xs text-slate-400">Deslocamento e outros gastos que o cliente paga separado, sem NF. Vai para o Contas a Receber e não entra no total, nas parcelas nem na comissão.</p>
              )}
              <div className="space-y-1.5">
                {(editing ? reimbs : reimbDrafts).map((r, i) => {
                  const saved = editing ? reimbs[i] : null;
                  return (
                    <div key={saved?.id ?? i} className="flex items-center gap-3 bg-slate-50 rounded-lg px-3 py-2 text-sm">
                      <span className="font-medium text-slate-800 truncate">{r.description}</span>
                      <span className="ml-auto text-xs text-slate-500 shrink-0">vence {formatDate(r.due_date)}</span>
                      {saved && (saved.paid ? <Badge tone="green">Recebido</Badge> : Number(saved.paid_amount || 0) > 0 ? <Badge tone="blue">Parcial</Badge> : <Badge tone="amber">A receber</Badge>)}
                      <span className="font-semibold shrink-0">{BRL(r.amount)}</span>
                      <button type="button" className="icon-btn hover:text-red-600 shrink-0" title="Excluir"
                        onClick={() => (saved ? removeReimb(saved) : setReimbDrafts((p) => p.filter((_, x) => x !== i)))}><Trash2 size={14} /></button>
                    </div>
                  );
                })}
              </div>
              {reimbForm && (
                <div className="bg-slate-50 rounded-xl p-3 mt-2 space-y-3">
                  <div className="grid sm:grid-cols-3 gap-3">
                    <Field label="Descrição">
                      <input className={inputCls} list="reimb-suggestions" placeholder="Ex.: Deslocamento" value={reimbForm.description}
                        onChange={(e) => setReimbForm({ ...reimbForm, description: e.target.value })} />
                    </Field>
                    <Field label="Valor (R$)">
                      <input type="number" step="0.01" min={0} className={inputCls} value={reimbForm.amount || ''}
                        onChange={(e) => setReimbForm({ ...reimbForm, amount: Number(e.target.value) })} />
                    </Field>
                    <Field label="Vencimento">
                      <input type="date" className={inputCls} value={reimbForm.due_date}
                        onChange={(e) => setReimbForm({ ...reimbForm, due_date: e.target.value })} />
                    </Field>
                  </div>
                  <datalist id="reimb-suggestions">{REIMB_SUGGESTIONS.map((d) => <option key={d} value={d} />)}</datalist>
                  <div className="flex justify-end gap-2">
                    <button type="button" className="btn-secondary" onClick={() => { setReimbForm(null); setReimbError(''); }}>Cancelar</button>
                    <button type="button" className="btn-primary" disabled={reimbSaving} onClick={addReimb}>{reimbSaving ? 'Salvando...' : 'Adicionar'}</button>
                  </div>
                </div>
              )}
            </div>

            <fieldset disabled={viewing} className="space-y-4 min-w-0">

            {/* Parcelamento */}
            <div className="border-t border-slate-200 pt-4">
              <span className="label">Parcelamento</span>
              <div className="grid sm:grid-cols-3 gap-4 mt-1">
                <Field label="Nº de parcelas"><input type="number" min={1} className={inputCls} value={form.installment_count} onChange={(e) => setForm({ ...form, installment_count: Number(e.target.value) })} /></Field>
                <Field label="Intervalo (dias)"><input type="number" min={1} className={inputCls} value={form.installment_interval_days} onChange={(e) => setForm({ ...form, installment_interval_days: Number(e.target.value) })} /></Field>
                <Field label="Primeira parcela" hint={form.installment_count > 1 ? 'vencimento' : 'avista'}>
                  <input
                    type="date"
                    className={inputCls}
                    value={form.first_installment_date}
                    onChange={(e) => setForm({ ...form, first_installment_date: e.target.value })}
                  />
                </Field>
              </div>
            </div>

            <div className="grid sm:grid-cols-3 gap-4">
              <Field label="Imposto NF (%)"><input type="number" step="0.01" className={inputCls} value={form.nf_tax} onChange={(e) => setForm({ ...form, nf_tax: Number(e.target.value) })} /></Field>
              <Field label="Taxa NF (%)"><input type="number" step="0.01" className={inputCls} value={form.nf_fee} onChange={(e) => setForm({ ...form, nf_fee: Number(e.target.value) })} /></Field>
              <Field label="Comissão Vendedor (%)"><input type="number" step="0.01" className={inputCls} value={form.salesperson_commission} onChange={(e) => setForm({ ...form, salesperson_commission: Number(e.target.value) })} />
                {Number(form.salesperson_commission) > 0 && saleTotal > 0 && <p className="text-xs text-slate-400 mt-1">= {BRL(saleTotal * Number(form.salesperson_commission) / 100)}</p>}
              </Field>
              {form.referrer_id && (
                <Field label="Comissão Indicação (%)">
                  <input type="number" step="0.01" min={0} className={inputCls} value={form.referral_commission} onChange={(e) => setForm({ ...form, referral_commission: Number(e.target.value) })} />
                  {Number(form.referral_commission) > 0 && saleTotal > 0 && <p className="text-xs text-slate-400 mt-1">= {BRL(saleTotal * Number(form.referral_commission) / 100)}</p>}
                </Field>
              )}
              {form.referrer_id && (
                <Field label="Vencimento da indicação" hint="vai para o Contas a Pagar; vazio = data da 1ª parcela">
                  <input type="date" className={inputCls} value={form.referral_due_date} onChange={(e) => setForm({ ...form, referral_due_date: e.target.value })} />
                </Field>
              )}
              <Field label="Taxa Cartão (%)" hint="digite a taxa real da operadora para este nº de parcelas">
                <input type="number" step="0.01" className={inputCls} value={form.card_fee_percent} onChange={(e) => setForm({ ...form, card_fee_percent: Number(e.target.value) })} />
              </Field>
            </div>
            {(() => {
              const { gross, ded, cost, totalCost, expenses, thirdPartyCost, net } = netCalc();
              return saleTotal > 0 ? (
                <div className="bg-slate-50 rounded-xl p-4 grid grid-cols-2 sm:grid-cols-5 gap-3 text-sm">
                  <div><div className="text-xs text-slate-400 font-semibold uppercase">Bruto c/ entrega</div><div className="font-semibold text-slate-900">{BRL(gross)}</div></div>
                  <div><div className="text-xs text-slate-400 font-semibold uppercase">Custo das peças</div><div className="font-semibold text-red-600">- {BRL(totalCost)}</div></div>
                  <div><div className="text-xs text-slate-400 font-semibold uppercase">Deduções</div><div className="font-semibold text-red-600">- {BRL(ded)}</div></div>
                  {cost > 0 && <div><div className="text-xs text-slate-400 font-semibold uppercase">Custo entrega</div><div className="font-semibold text-red-600">- {BRL(cost)}</div></div>}
                  {thirdPartyCost > 0 && <div><div className="text-xs text-slate-400 font-semibold uppercase">Serviço de terceiros</div><div className="font-semibold text-red-600">- {BRL(thirdPartyCost)}</div></div>}
                  {expenses > 0 && <div><div className="text-xs text-slate-400 font-semibold uppercase">Despesas</div><div className="font-semibold text-red-600">- {BRL(expenses)}</div></div>}
                  {reimbTotal > 0 && <div><div className="text-xs text-slate-400 font-semibold uppercase">Reembolso do cliente</div><div className="font-semibold text-emerald-600">+ {BRL(reimbTotal)}</div></div>}
                  <div><div className="text-xs text-slate-400 font-semibold uppercase">Líquido</div><div className="font-semibold text-emerald-600">{BRL(net)}</div></div>
                </div>
              ) : null;
            })()}

            {/* File attachments */}
            <div>
              <div className="flex items-center justify-between mb-2">
                <span className="text-xs font-semibold text-slate-600 uppercase tracking-wide">Anexos (NFs, comprovantes)</span>
                {editing && (
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    disabled={uploading}
                    className="inline-flex items-center gap-1.5 text-xs font-semibold text-sky-600 hover:text-sky-700 disabled:opacity-50"
                  >
                    <Paperclip size={14} /> {uploading ? 'Enviando...' : 'Anexar arquivo'}
                  </button>
                )}
              </div>
              <input
                ref={fileInputRef}
                type="file"
                multiple
                className="hidden"
                onChange={(e) => {
                  const selected = Array.from(e.target.files ?? []);
                  selected.forEach(uploadFile);
                  e.target.value = '';
                }}
              />
              {!editing && (
                <p className="text-xs text-slate-400">Salve a venda primeiro para poder anexar arquivos.</p>
              )}
              {fileError && <div className="text-sm text-red-600 bg-red-50 rounded-lg p-3 mb-2 break-words">{fileError}</div>}
              {files.length > 0 ? (
                <div className="space-y-2">
                  {files.map((f) => (
                    <div key={f.id} className="flex items-center gap-3 bg-slate-50 rounded-lg p-3">
                      <FileText size={16} className="text-slate-400 shrink-0" />
                      <a href="#" onClick={(e) => { e.preventDefault(); openFile(f); }} className="text-sm text-slate-700 hover:text-sky-600 hover:underline truncate flex items-center gap-1">
                        {f.file_name} <ExternalLink size={11} className="inline" />
                      </a>
                      <span className="text-xs text-slate-400 ml-auto shrink-0">
                        {f.file_size ? `${(f.file_size / 1024).toFixed(0)} KB` : ''}
                      </span>
                      <button type="button" onClick={() => removeFile(f)} className="text-slate-400 hover:text-red-600 shrink-0">
                        <X size={15} />
                      </button>
                    </div>
                  ))}
                </div>
              ) : editing ? (
                <p className="text-xs text-slate-400">Nenhum arquivo anexado.</p>
              ) : null}
            </div>

            <Field label="Observações"><textarea className={inputCls} rows={2} value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} /></Field>
            </fieldset>

            {viewing ? (
              editing?.service_order_id ? (
                <div className="flex justify-end pt-2"><button className="btn-primary" onClick={() => setOpen(false)}>Fechar</button></div>
              ) : (
                <ViewEditFooter viewing saving={saving} onEdit={() => setViewing(false)} onClose={() => setOpen(false)} onSave={() => {}} />
              )
            ) : (
            <div className="flex justify-end gap-2 pt-2">
              <button className="btn-secondary" onClick={() => setOpen(false)}>Cancelar</button>
              <button
                className="btn-primary"
                disabled={saving}
                onClick={async () => {
                  const validationError = validateForm();
                  if (validationError) { setError(validationError); return; }
                  setError('');
                  if (editing) { setPaidCount(await countPaidInstallments(editing.id)); setConfirmSync(true); }
                  else { save(true); }
                }}
              >
                {saving ? 'Salvando...' : 'Salvar'}
              </button>
            </div>
            )}
          </div>
        </Modal>
      )}

      {confirmSync && (
        <Modal title="Atualizar financeiro?" onClose={() => setConfirmSync(false)}>
          <ConfirmFinancialSync
            paidCount={paidCount}
            onSync={() => save(true)}
            onSkip={() => save(false)}
            onCancel={() => setConfirmSync(false)}
          />
        </Modal>
      )}

      {expenseModal !== undefined && editing && (
        <ExpenseModal expense={expenseModal} saleId={editing.id}
          onClose={() => setExpenseModal(undefined)}
          onSaved={() => { setExpenseModal(undefined); loadSaleExpenses(editing.id); loadExpenseSums(); }} />
      )}

      {draftIndex !== null && !editing && (
        <ExpenseModal draft={draftIndex >= 0 ? expenseDrafts[draftIndex] : null}
          onDraft={(d) => {
            setExpenseDrafts((prev) => (draftIndex >= 0 ? prev.map((x, i) => (i === draftIndex ? d : x)) : [...prev, d]));
            setDraftIndex(null);
          }}
          onClose={() => setDraftIndex(null)}
          onSaved={() => setDraftIndex(null)} />
      )}

      {deleteId && (
        <Modal title="Excluir venda" onClose={() => setDeleteId(null)}>
          <ConfirmDelete message="Excluir esta venda?" paidCount={paidCount} onConfirm={remove} onCancel={() => setDeleteId(null)} />
        </Modal>
      )}
    </div>
  );
}
