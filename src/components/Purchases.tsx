import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { Plus, Pencil, Trash2, ShoppingCart, Search, Plane, CheckCircle2, X as XIcon, ChevronDown, ChevronRight, Paperclip, FileText, ExternalLink } from 'lucide-react';
import { supabase, type Purchase, type Supplier, type Part, type PurchaseItem, type PurchaseService, money, BRL, formatDate } from '../lib/supabase';
import { useUsdRate } from '../lib/useUsdRate';
import { useSessionState } from '../lib/useSessionState';
import PurchaseTax from './PurchaseTax';
import { Modal, Field, Badge, EmptyState, PageHeader, ConfirmDelete, ConfirmFinancialSync, statusTone, ViewEditFooter } from './ui';

type ItemRow = { part_id: string; condition: string; quantity: number; unit_cost: number; serial_number: string };
// Serviço de terceiro (ex.: instalação). Vai para o financeiro, mas não para o estoque.
type ServiceRow = { description: string; amount: number; sale_id: string };
type PurchaseFile = { id: string; purchase_id: string; file_name: string; file_path: string; content_type: string | null; file_size: number | null; created_at: string };
const inputCls = 'input';

const PAYMENT_METHODS = ['PIX', 'Cartão', 'Boleto', 'Troca/Permuta'] as const;
type PaymentMethod = typeof PAYMENT_METHODS[number];

const PAYMENT_STATUS = ['Pendente', 'Parcial', 'Concluída'] as const;
type PaymentStatus = typeof PAYMENT_STATUS[number];

const PURCHASE_STATUS = ['Pendente', 'Aguardando Entrega', 'Concluída'] as const;
type PurchaseStatus = typeof PURCHASE_STATUS[number];

// IOF da compra de dólares: sempre 3,5%. Compras antigas guardam o % que tiveram.
const IOF_PERCENT = 3.5;

const emptyForm = {
  code: '', supplier_id: '', is_import: false, currency: 'BRL', exchange_rate: 0,
  rate_confirmed: true,
  // Câmbio: dólares comprados, R$ pagos ao banco (com IOF) e o % de IOF embutido.
  usd_amount: 0, brl_paid: 0, iof_percent: IOF_PERCENT,
  status: 'Pendente' as PurchaseStatus, payment_status: 'Pendente' as PaymentStatus,
  purchase_date: new Date().toISOString().slice(0, 10), notes: '',
  payment_method: 'PIX' as PaymentMethod, first_installment_date: '',
  installment_count: 1, installment_interval_days: 30,
  related_sale_id: '',
  freight: 0, other_expenses: 0, import_tax: 0, import_tax_due_date: '',
};

// Importação cuja cobrança da taxa ainda não chegou.
const taxPending = (p: Purchase) => p.is_import && p.import_tax_status === 'pending' && !(Number(p.import_tax) > 0);

export default function Purchases({ openId, onOpenConsumed, onRecordClosed }: { openId?: string; onOpenConsumed?: () => void; onRecordClosed?: () => void } = {}) {
  const usd = useUsdRate();
  const [items, setItems] = useState<Purchase[]>([]);
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [salesList, setSalesList] = useState<{ id: string; code: string; customer_name: string }[]>([]);
  const [parts, setParts] = useState<Part[]>([]);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [payFilter, setPayFilter] = useState(''); // 'aberto' = Pendente + Parcial; 'taxa' = taxa de importação pendente
  const [tab, setTab] = useState<'pecas' | 'servicos'>('pecas');
  const [editing, setEditing] = useState<Purchase | null>(null);
  const [form, setForm] = useSessionState('purchase:form', emptyForm);

  // Auto-fill the exchange rate from the daily USD quote (+ spread) —
  // only while the field hasn't been filled in yet (still 0).
  useEffect(() => {
    if (form.currency === 'USD' && Number(form.exchange_rate) === 0 && usd.effectiveRate) {
      setForm((f) => (f.currency === 'USD' && Number(f.exchange_rate) === 0 ? { ...f, exchange_rate: usd.effectiveRate as number } : f));
    }
  }, [usd.effectiveRate, form.currency, form.exchange_rate, setForm]);
  const [rows, setRows] = useSessionState<ItemRow[]>('purchase:rows', [{ part_id: '', condition: 'Novo', quantity: 1, unit_cost: 0, serial_number: '' }]);
  const [services, setServices] = useSessionState<ServiceRow[]>('purchase:services', []);
  const [open, setOpen] = useSessionState('purchase:open', false);
  const [saving, setSaving] = useState(false);
  const [confirmSync, setConfirmSync] = useState(false);
  const [paidCount, setPaidCount] = useState(0);

  const countPaidInstallments = async (purchaseId: string, types: string[] = ['purchase']) => {
    try {
      const { count, error: e } = await supabase
        .from('installments')
        .select('id', { count: 'exact', head: true })
        .in('reference_type', types)
        .eq('reference_id', purchaseId)
        .eq('paid', true);
      if (e) { console.error('countPaidInstallments falhou:', e); return 0; }
      return count ?? 0;
    } catch (e) {
      console.error('countPaidInstallments falhou:', e);
      return 0;
    }
  };
  const [error, setError] = useState('');
  const [loadError, setLoadError] = useState('');
  const [deleteId, setDeleteId] = useState<string | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [expandedItems, setExpandedItems] = useState<Record<string, PurchaseItem[]>>({});
  const [expandedServices, setExpandedServices] = useState<Record<string, PurchaseService[]>>({});
  const [expandedLoading, setExpandedLoading] = useState<string | null>(null);

  // Anexos (invoice, comprovante do câmbio, DI, NF...) — bucket privado, abertos por link temporário.
  const [files, setFiles] = useState<PurchaseFile[]>([]);
  const [fileError, setFileError] = useState('');
  const [uploading, setUploading] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const loadFiles = async (purchaseId: string) => {
    const { data } = await supabase.from('purchase_files').select('*').eq('purchase_id', purchaseId).order('created_at');
    setFiles((data as PurchaseFile[]) ?? []);
  };

  const uploadFile = async (file: File) => {
    if (!editing) return;
    setFileError(''); setUploading(true);
    try {
      const ext = file.name.split('.').pop();
      const path = `purchases/${editing.id}/${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${ext}`;
      const { error: upErr } = await supabase.storage.from('sale-files').upload(path, file);
      if (upErr) { setFileError(`Falha ao enviar "${file.name}": ${upErr.message}`); return; }
      const { data: rec, error: dbErr } = await supabase.from('purchase_files').insert({
        purchase_id: editing.id, file_name: file.name, file_path: path,
        content_type: file.type || null, file_size: file.size,
      }).select().single();
      if (dbErr) { await supabase.storage.from('sale-files').remove([path]); setFileError(`Falha ao registrar "${file.name}": ${dbErr.message}`); return; }
      setFiles((prev) => [...prev, rec as PurchaseFile]);
    } finally {
      setUploading(false);
    }
  };

  // A janela é aberta antes da chamada para o navegador não bloquear o pop-up.
  const openFile = async (f: PurchaseFile) => {
    const win = window.open('', '_blank');
    const { data, error: e } = await supabase.storage.from('sale-files').createSignedUrl(f.file_path, 300);
    if (e || !data?.signedUrl) { win?.close(); setFileError(`Não foi possível abrir "${f.file_name}": ${e?.message ?? 'link indisponível'}`); return; }
    if (win) win.location.href = data.signedUrl; else window.location.href = data.signedUrl;
  };

  const removeFile = async (f: PurchaseFile) => {
    if (!window.confirm(`Excluir o anexo "${f.file_name}"?`)) return;
    await supabase.storage.from('sale-files').remove([f.file_path]);
    await supabase.from('purchase_files').delete().eq('id', f.id);
    setFiles((prev) => prev.filter((x) => x.id !== f.id));
  };

  const toggleExpand = async (id: string) => {
    if (expandedId === id) { setExpandedId(null); return; }
    setExpandedId(id);
    if (!expandedItems[id]) {
      setExpandedLoading(id);
      const [{ data }, { data: sv }] = await Promise.all([
        supabase.from('purchase_items').select('*, part:part_id(*)').eq('purchase_id', id),
        supabase.from('purchase_services').select('*').eq('purchase_id', id).order('position'),
      ]);
      setExpandedServices((prev) => ({ ...prev, [id]: (sv as PurchaseService[]) ?? [] }));
      setExpandedItems((prev) => ({ ...prev, [id]: (data as any) ?? [] }));
      setExpandedLoading(null);
    }
  };

  const load = async () => {
    setLoading(true);
    setLoadError('');
    try {
      const [sRes, ptRes, salesRes] = await Promise.all([
        supabase.from('suppliers').select('*').order('name'),
        supabase.from('parts').select('*').order('name'),
        supabase.from('sales').select('id, code, customer:customer_id(name)').order('sale_date', { ascending: false }).limit(300),
      ]);
      setSuppliers((sRes.data as Supplier[]) ?? []);
      setParts((ptRes.data as Part[]) ?? []);
      setSalesList(((salesRes.data as any[]) ?? []).map((s) => ({ id: s.id, code: s.code, customer_name: s.customer?.name ?? '—' })));

      // Try the nested relation first; fall back to a flat query if the
      // PostgREST schema cache hasn't picked up the foreign key yet.
      let pRes = await supabase.from('purchases').select('*, supplier(*), related_sale:related_sale_id(code, customer:customer_id(name)), purchase_items(id), purchase_services(description, sale:sale_id(code))').order('purchase_date', { ascending: false });
      if (pRes.error && /relationship.*schema cache/i.test(pRes.error.message)) {
        pRes = await supabase.from('purchases').select('*').order('purchase_date', { ascending: false });
      }
      if (pRes.error) setLoadError(pRes.error.message);
      const purchases = (pRes.data as Purchase[]) ?? [];
      // When the nested relation is unavailable, join supplier manually.
      if (purchases.length && !purchases[0].supplier && (sRes.data as Supplier[])) {
        const supMap = new Map((sRes.data as Supplier[]).map((s) => [s.id, s]));
        purchases.forEach((p) => { p.supplier = (p.supplier_id && supMap.get(p.supplier_id)) || null; });
      }
      setItems(purchases);
    } catch (err: any) {
      setLoadError(err?.message ?? 'Falha ao carregar compras.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { load(); }, []);

  // Veio de outra tela (Contas a Pagar) para ver uma compra específica.
  useEffect(() => {
    if (!openId || loading) return;
    const p = items.find((x) => x.id === openId);
    if (p) { openEdit(p, true); openedByLink.current = true; }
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

  useEffect(() => {
    if (open && !editing) {
      const maxNum = items.reduce((max, p) => {
        const m = p.code.match(/(\d+)$/);
        return m ? Math.max(max, parseInt(m[1], 10)) : max;
      }, 0);
      setForm((f) => ({ ...f, code: `COMP-${String(maxNum + 1).padStart(4, '0')}` }));
    }
  }, [items, open, editing]);

  const searched = useMemo(() => {
    const q = query.trim().toLowerCase();
    return items.filter((p) => {
      if (statusFilter && p.status !== statusFilter) return false;
      const pay = p.payment_status ?? 'Pendente';
      if (payFilter === 'taxa') { if (!taxPending(p)) return false; }
      else if (payFilter && (payFilter === 'aberto' ? pay === 'Concluída' : pay !== payFilter)) return false;
      return !q ||
        p.code.toLowerCase().includes(q) ||
        (p.supplier?.name ?? '').toLowerCase().includes(q) ||
        p.status.toLowerCase().includes(q);
    });
  }, [items, query, statusFilter, payFilter]);

  const computedTotal = useMemo(
    () => rows.reduce((sum, r) => sum + r.quantity * r.unit_cost, 0),
    [rows]
  );

  // Clique na linha abre em modo consulta (campos travados); o lápis abre já editando.
  const [viewing, setViewing] = useState(false);

  const openNew = () => {
    setViewing(false);
    const maxNum = items.reduce((max, p) => {
      const m = p.code.match(/(\d+)$/);
      return m ? Math.max(max, parseInt(m[1], 10)) : max;
    }, 0);
    setEditing(null);
    setForm({ ...emptyForm, code: `COMP-${String(maxNum + 1).padStart(4, '0')}`, rate_confirmed: true, first_installment_date: emptyForm.purchase_date });
    setRows([{ part_id: '', condition: 'Novo', quantity: 1, unit_cost: 0, serial_number: '' }]);
    setServices([]);
    setFiles([]); setFileError('');
    setError(''); setOpen(true);
  };

  // Compra só de serviço (ex.: instalação de terceiro) fica numa aba própria, fora das compras de peças.
  const isServiceOnly = (p: Purchase) => (p.purchase_services?.length ?? 0) > 0 && (p.purchase_items?.length ?? 0) === 0;
  const servicePurchases = searched.filter(isServiceOnly);
  const partPurchases = searched.filter((p) => !isServiceOnly(p));
  const filtered = tab === 'servicos' ? servicePurchases : partPurchases;

  const closeForm = () => {
    setOpen(false);
    setForm(emptyForm);
    setServices([]);
    setRows([{ part_id: '', condition: 'Novo', quantity: 1, unit_cost: 0, serial_number: '' }]);
  };

  const openEdit = async (p: Purchase, view = false) => {
    // Sem os serviços carregados, salvar a compra perderia o valor deles.
    const { data: sv, error: svErr } = await supabase.from('purchase_services').select('*').eq('purchase_id', p.id).order('position');
    if (svErr) { setLoadError(`Não foi possível abrir a compra: ${svErr.message}`); return; }
    setServices(((sv as PurchaseService[]) ?? []).map((x) => ({ description: x.description, amount: Number(x.amount), sale_id: x.sale_id ?? '' })));
    setEditing(p);
    setViewing(view);
    setForm({
      code: p.code, supplier_id: p.supplier_id ?? '', is_import: p.is_import,
      currency: p.currency, exchange_rate: p.currency === 'BRL' ? 1 : (Number(p.exchange_rate) || 1),
      rate_confirmed: p.rate_confirmed,
      usd_amount: Number(p.usd_amount) || 0,
      brl_paid: Number(p.brl_paid) || 0,
      // Compras antigas não têm o %: deduzido do IOF gravado (0 se não houve IOF).
      iof_percent: p.iof_percent != null ? Number(p.iof_percent) : 0, status: p.status as PurchaseStatus,
      payment_status: (PAYMENT_STATUS.includes(p.payment_status as PaymentStatus) ? p.payment_status : 'Pendente') as PaymentStatus,
      purchase_date: p.purchase_date, notes: p.notes ?? '',
      payment_method: (PAYMENT_METHODS.includes(p.payment_method as PaymentMethod) ? p.payment_method : 'PIX') as PaymentMethod,
      first_installment_date: p.first_installment_date ?? '',
      related_sale_id: p.related_sale_id ?? '',
      installment_count: Number(p.installment_count) || 1,
      installment_interval_days: Number(p.installment_interval_days) || 30,
      freight: Number(p.freight) || 0,
      other_expenses: Number(p.other_expenses) || 0,
      import_tax: Number(p.import_tax) || 0,
      import_tax_due_date: p.import_tax_due_date ?? '',
    });
    const { data: pi } = await supabase.from('purchase_items').select('*').eq('purchase_id', p.id);
    if (p.currency === 'USD' && p.iof_percent == null && Number(p.iof) > 0) {
      const usdTot = ((pi ?? []) as any[]).reduce((s, r) => s + Number(r.quantity) * Number(r.unit_cost), 0)
        + (Number(p.freight) || 0) + (Number(p.other_expenses) || 0);
      const base = usdTot * (Number(p.exchange_rate) || 0);
      if (base > 0) setForm((f) => ({ ...f, iof_percent: Math.round((Number(p.iof) / base) * 100000) / 1000 }));
    }
    setRows((pi ?? []).map((r: any) => ({
      // unit_cost stays the raw value the user typed, in the purchase's own
      // currency — unit_cost_total (R$, apportioned) is not editable here,
      // it's recomputed on save from the current form values.
      part_id: r.part_id, condition: r.condition ?? 'Novo', quantity: Number(r.quantity), unit_cost: Number(r.unit_cost),
      serial_number: r.serial_number ?? '',
    })));
    if (!pi || pi.length === 0) setRows([{ part_id: '', condition: 'Novo', quantity: 1, unit_cost: 0, serial_number: '' }]);
    setFileError('');
    loadFiles(p.id);
    setError(''); setOpen(true);
  };

  const servicesTotal = services.reduce((s, x) => s + (Number(x.amount) || 0), 0); // in form.currency
  const updateService = (i: number, patch: Partial<ServiceRow>) =>
    setServices((prev) => prev.map((x, idx) => (idx === i ? { ...x, ...patch } : x)));

  const updateRow = (i: number, patch: Partial<ItemRow>) => {
    setRows((prev) => prev.map((r, idx) => idx === i ? { ...r, ...patch } : r));
  };
  const addRow = () => setRows((prev) => [...prev, { part_id: '', condition: 'Novo', quantity: 1, unit_cost: 0, serial_number: '' }]);
  const removeRow = (i: number) => setRows((prev) => prev.filter((_, idx) => idx !== i));

  const setCurrency = (c: string) => {
    const isBRL = c === 'BRL';
    setForm((f) => ({
      ...f, currency: c,
      exchange_rate: isBRL ? 1 : f.exchange_rate,
      rate_confirmed: isBRL ? true : f.rate_confirmed,
    }));
  };

  const setIsImport = (checked: boolean) => {
    setForm((f) => ({
      ...f,
      is_import: checked,
      rate_confirmed: checked ? f.rate_confirmed : true,
    }));
  };

  const freight = Number(form.freight) || 0;
  const otherExpenses = Number(form.other_expenses) || 0;
  // A taxa de importação é sempre informada direto em R$.
  const importTax = !form.is_import ? 0 : (Number(form.import_tax) || 0);

  // Compra antiga com a taxa somada na parcela do fornecedor: continua como era.
  const legacyTax = !!editing && !editing.import_tax_separate && Number(editing.import_tax) > 0;

  const itemsTotal = computedTotal; // in form.currency
  const foreignExtras = freight + otherExpenses; // in form.currency

  // ── Câmbio ─────────────────────────────────────────────────────────────
  // Como no comprovante do banco: R$ pagos = valor do câmbio (já com spread)
  // + IOF, e o IOF é X% sobre o valor do câmbio. Então:
  //   valor do câmbio = R$ pagos / (1 + IOF%)      IOF = R$ pagos − valor do câmbio
  //   taxa de câmbio  = valor do câmbio / US$ comprados
  // Sem o valor pago (compra ainda não fechada), usa a taxa estimada + IOF%.
  const isUSD = form.currency === 'USD';
  const usdTotal = isUSD ? itemsTotal + foreignExtras + servicesTotal : 0;
  const usdBought = Number(form.usd_amount) > 0 ? Number(form.usd_amount) : usdTotal;
  const brlPaid = Number(form.brl_paid) || 0;
  // Com o valor pago informado, o IOF é sempre 3,5%. Só compra antiga ainda estimada mantém o % que tinha.
  const iofPct = brlPaid > 0 ? IOF_PERCENT : (form.iof_percent == null ? IOF_PERCENT : Number(form.iof_percent) || 0);
  const paidMode = isUSD && brlPaid > 0 && usdBought > 0;
  const fxBase = paidMode ? brlPaid / (1 + iofPct / 100) : 0;
  const fxIof = paidMode ? brlPaid - fxBase : 0;
  const exchangeRate = !isUSD ? 1 : paidMode ? fxBase / usdBought : (Number(form.exchange_rate) || 0);
  const effectiveRate = paidMode ? brlPaid / usdBought : exchangeRate * (1 + iofPct / 100);
  const toBRL = (v: number) => (isUSD ? v * exchangeRate : v);

  const subtotalBRL = toBRL(itemsTotal + foreignExtras + servicesTotal);
  // IOF desta compra (se comprou mais dólares do que a compra usa, só a parte proporcional).
  const iofAmountBRL = isUSD ? subtotalBRL * iofPct / 100 : 0;
  // Total geral is always expressed in R$, since import tax and IOF can
  // never be converted and everything else must be brought to the same
  // currency before summing.
  const grandTotal = subtotalBRL + importTax + iofAmountBRL;
  // Rateado no custo das peças: o serviço (e o IOF dele) fica de fora.
  const partsIofBRL = isUSD ? toBRL(itemsTotal + foreignExtras) * iofPct / 100 : 0;
  const extraCostsBRL = toBRL(foreignExtras) + importTax + partsIofBRL;

  // Extracted so it can run BEFORE the "Atualizar financeiro?" dialog
  // opens — see the identical fix/explanation in Sales.tsx.
  const validateForm = (): string | null => {
    const validRows = rows.filter((r) => r.part_id);
    const usedServices = services.filter((x) => x.description.trim() || Number(x.amount) > 0);
    if (validRows.length === 0 && usedServices.length === 0) return 'Adicione ao menos uma peça ou um serviço à compra.';
    if (usedServices.some((x) => !x.description.trim())) return 'Descreva o serviço contratado.';
    if (usedServices.some((x) => !(Number(x.amount) > 0))) return 'Informe o valor de cada serviço.';
    if (usedServices.length > 0 && !form.supplier_id) return 'Selecione o fornecedor (quem prestou o serviço).';
    if (isUSD && !paidMode && !(Number(form.exchange_rate) > 0)) return 'Informe o valor pago em R$ pelos dólares ou uma taxa de câmbio estimada.';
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
      const payload = {
        supplier_id: form.supplier_id || null,
        is_import: form.is_import,
        currency: form.currency,
        exchange_rate: Math.round(exchangeRate * 10000) / 10000,
        iof: Math.round(iofAmountBRL * 100) / 100,
        iof_type: 'percent',
        // Câmbio confirmado = já se sabe quanto o banco cobrou.
        rate_confirmed: !isUSD || paidMode,
        usd_amount: isUSD ? usdBought : null,
        brl_paid: paidMode ? brlPaid : null,
        iof_percent: isUSD ? iofPct : null,
        total_usd: isUSD ? usdTotal : null,
        status: form.status,
        // payment_status is intentionally NOT sent — it's derived from the
        // installments by a DB trigger; writing it here would overwrite it.
        purchase_date: form.purchase_date,
        total_amount: grandTotal,
        freight: freight,
        other_expenses: otherExpenses,
        import_tax: importTax,
        import_tax_separate: !legacyTax,
        import_tax_due_date: !legacyTax && importTax > 0 ? form.import_tax_due_date || null : null,
        import_tax_status: !form.is_import || importTax > 0 ? null : editing?.is_import ? editing.import_tax_status : 'pending',
        payment_method: form.payment_method,
        installment_count: Number(form.installment_count) || 1,
        installment_interval_days: Number(form.installment_interval_days) || 30,
        first_installment_date: Number(form.installment_count) > 1 ? (form.first_installment_date || null) : null,
        related_sale_id: form.related_sale_id || null,
        notes: form.notes || null,
      };

      // Working snapshot of stock/cost per part, so we can (a) reverse the
      // previous version of this purchase exactly and (b) apply several
      // rows of the same part in one purchase without reading stale data.
      const workingParts = new Map(parts.map((p) => [p.id, { stock: Number(p.stock_quantity), cost: Number(p.unit_cost) }]));

      let purchaseId = editing?.id;
      if (editing) {
        const { error: e } = syncFinancial
          ? await supabase.from('purchases').update(payload).eq('id', editing.id)
          : await supabase.rpc('apply_update_skip_financial', { p_table: 'purchases', p_id: editing.id, p_payload: payload });
        if (e) { setError(e.message); return; }

        // Reverse the stock/cost impact of the OLD items of this purchase
        // before deleting them, so editing never double-counts quantity.
        const { data: oldItems } = await supabase.from('purchase_items').select('*').eq('purchase_id', editing.id);
        for (const oi of (oldItems ?? []) as any[]) {
          const w = workingParts.get(oi.part_id);
          if (!w) continue;
          const oldQty = Number(oi.quantity);
          const oldCostTotal = Number(oi.unit_cost_total) || Number(oi.unit_cost) || 0;
          const newStock = w.stock - oldQty;
          let newCost = w.cost;
          if (newStock > 0) {
            const backedOut = (w.stock * w.cost) - (oldQty * oldCostTotal);
            newCost = backedOut > 0 ? backedOut / newStock : w.cost;
          }
          workingParts.set(oi.part_id, { stock: Math.max(newStock, 0), cost: newCost });
        }

        await supabase.from('purchase_items').delete().eq('purchase_id', editing.id);
      } else {
        const { data: existing } = await supabase.from('purchases').select('code');
        const maxNum = (existing ?? []).reduce((max, p: any) => {
          const m = (p.code as string).match(/(\d+)$/);
          return m ? Math.max(max, parseInt(m[1], 10)) : max;
        }, 0);
        const finalCode = `COMP-${String(maxNum + 1).padStart(4, '0')}`;
        const { data, error: e } = await supabase.from('purchases').insert({ ...payload, code: finalCode }).select('id').single();
        if (e) { setError(e.message); return; }
        purchaseId = (data as any).id;
      }

      // Apportion extra costs (freight + other expenses + import tax, all
      // already in BRL) proportionally to each item, based on its BRL value.
      const itemsTotalBRL = toBRL(itemsTotal);
      const itemPayload = validRows.map((r) => {
        const unitCostBRL = toBRL(r.unit_cost);
        const proportion = itemsTotalBRL > 0 ? (r.quantity * unitCostBRL) / itemsTotalBRL : 0;
        const extraPerUnitBRL = r.quantity > 0 ? (extraCostsBRL * proportion) / r.quantity : 0;
        return {
          purchase_id: purchaseId, part_id: r.part_id,
          condition: r.condition || 'Novo',
          quantity: Number(r.quantity),
          unit_cost: Number(r.unit_cost),               // raw entered cost, in the purchase currency
          unit_cost_total: unitCostBRL + extraPerUnitBRL, // apportioned cost in R$ — used for avg stock cost
          serial_number: r.serial_number || null,
        };
      });
      if (itemPayload.length > 0) {
        const { error: ie } = await supabase.from('purchase_items').insert(itemPayload);
        if (ie) { setError(ie.message); return; }
      }

      // Serviços: grava os atuais e só depois apaga os anteriores.
      if (purchaseId) {
        const { data: old, error: oldErr } = await supabase.from('purchase_services').select('id').eq('purchase_id', purchaseId);
        if (oldErr) { setError(oldErr.message); return; }
        const validServices = services.filter((x) => x.description.trim() && Number(x.amount) > 0);
        if (validServices.length > 0) {
          const { error: svErr } = await supabase.from('purchase_services').insert(validServices.map((x, position) => ({
            purchase_id: purchaseId, position, sale_id: x.sale_id || null,
            description: x.description.trim(), amount: Number(x.amount),
            amount_brl: Math.round(toBRL(Number(x.amount)) * (isUSD ? 1 + iofPct / 100 : 1) * 100) / 100,
          })));
          if (svErr) { setError(`Falha ao gravar os serviços: ${svErr.message}`); return; }
        }
        if (old && old.length > 0) {
          const { error: rmErr } = await supabase.from('purchase_services').delete().in('id', old.map((x: any) => x.id));
          if (rmErr) { setError(`Falha ao atualizar os serviços: ${rmErr.message}`); return; }
        }
      }

      // Apply the new items on top of the (already reversed, if editing) stock/cost.
      for (const r of itemPayload) {
        const w = workingParts.get(r.part_id) ?? { stock: 0, cost: 0 };
        const newQty = Number(r.quantity);
        const newCost = Number(r.unit_cost_total); // already in R$
        const totalQty = w.stock + newQty;
        const avgCost = totalQty > 0 ? (w.stock * w.cost + newQty * newCost) / totalQty : newCost;
        workingParts.set(r.part_id, { stock: totalQty, cost: avgCost });
      }

      // Persist only unit_cost — stock_quantity is now recomputed
      // automatically by the database (trigger on purchase_items), so we
      // never write it here. The "stock" tracked in workingParts above is
      // still used as the weighting input for the average-cost formula,
      // it's just internal to this calculation now.
      for (const [partId, w] of workingParts) {
        const original = parts.find((p) => p.id === partId);
        if (!original) continue;
        if (w.cost !== Number(original.unit_cost)) {
          await supabase.from('parts').update({
            unit_cost: w.cost,
            purchase_date: form.purchase_date,
          }).eq('id', partId);
        }
      }

      // The accordion caches each purchase's items on first expand, so a
      // just-saved purchase must have its cache dropped or it would keep
      // showing the pre-edit list of parts.
      if (purchaseId) {
        setExpandedItems((prev) => {
          const next = { ...prev };
          delete next[purchaseId as string];
          return next;
        });
      }

      // Mostra a aba onde a compra salva aparece.
      setTab(validRows.length === 0 ? 'servicos' : 'pecas');
      closeForm();
    } catch (err: any) {
      console.error('Falha ao salvar a compra:', err);
      setError(err?.message ?? 'Falha ao salvar a compra.');
      return;
    } finally {
      setSaving(false);
      await load();
    }
  };

  // A taxa é gravada na hora: recarrega a compra aberta e os custos das peças.
  const refreshAfterTax = async () => {
    if (!editing) return;
    const { data } = await supabase.from('purchases').select('*, supplier(*)').eq('id', editing.id).single();
    if (data) {
      const p = data as Purchase;
      setEditing(p);
      setForm((f) => ({ ...f, import_tax: Number(p.import_tax) || 0, import_tax_due_date: p.import_tax_due_date ?? '' }));
    }
    await load();
  };

  const remove = async () => {
    if (!deleteId) return;
    // Os registros de anexo somem em cascata; os arquivos do storage, apagamos aqui.
    const { data: pf } = await supabase.from('purchase_files').select('file_path').eq('purchase_id', deleteId);
    const paths = ((pf as { file_path: string }[]) ?? []).map((f) => f.file_path);
    if (paths.length) await supabase.storage.from('sale-files').remove(paths);
    await supabase.from('purchases').delete().eq('id', deleteId);
    setExpandedItems((prev) => {
      const next = { ...prev };
      delete next[deleteId];
      return next;
    });
    setDeleteId(null); load();
  };

  const statusLabel = (s: string) => {
    const map: Record<string, string> = { pending: 'Pendente', 'Aguardando Entrega': 'Aguardando Entrega', completed: 'Concluída', Concluída: 'Concluída', cancelled: 'Cancelada', in_progress: 'Em andamento', Pendente: 'Pendente' };
    return map[s] ?? s;
  };

  return (
    <div>
      <PageHeader
        title="Compras"
        subtitle={`${items.length} compras registradas`}
        action={<button className="btn-primary" onClick={openNew}><Plus size={16} /> Nova compra</button>}
      />

      <div className="flex gap-2 mb-4">
        {([['pecas', 'Peças', partPurchases.length], ['servicos', 'Serviços de terceiros', servicePurchases.length]] as const).map(([id, label, count]) => (
          <button key={id} type="button" onClick={() => setTab(id)}
            className={`px-3.5 py-2 rounded-xl text-sm font-medium transition ${tab === id ? 'bg-slate-900 text-white' : 'bg-white text-slate-600 border border-slate-200 hover:bg-slate-50'}`}>
            {label} <span className={tab === id ? 'text-slate-300' : 'text-slate-400'}>({count})</span>
          </button>
        ))}
      </div>

      <div className="card p-4 mb-4 flex flex-col sm:flex-row sm:items-center gap-3">
        <div className="relative flex-1">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" size={18} />
          <input className="input pl-10" placeholder="Buscar por código, fornecedor ou status..." value={query} onChange={(e) => setQuery(e.target.value)} />
        </div>
        <select className="input sm:w-56" title="Status da compra" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
          <option value="">Compra: todos os status</option>
          {PURCHASE_STATUS.map((s) => <option key={s} value={s}>Compra: {s}</option>)}
        </select>
        <select className="input sm:w-60" title="Status do pagamento" value={payFilter} onChange={(e) => setPayFilter(e.target.value)}>
          <option value="">Pagamento: todos os status</option>
          <option value="aberto">Pagamento: Em aberto (pendente + parcial)</option>
          {PAYMENT_STATUS.map((s) => <option key={s} value={s}>Pagamento: {s}</option>)}
          <option value="taxa">Taxa de importação pendente</option>
        </select>
        {(statusFilter || payFilter) && (
          <button type="button" className="btn-ghost text-xs px-2 py-1 shrink-0" onClick={() => { setStatusFilter(''); setPayFilter(''); }}><XIcon size={14} /> Limpar</button>
        )}
      </div>

      {loadError && <div className="text-sm text-red-600 bg-red-50 rounded-lg p-3 mb-4">{loadError}</div>}

      <div className="card overflow-hidden">
        {loading ? (
          <div className="p-8 text-center text-slate-400 text-sm">Carregando...</div>
        ) : filtered.length === 0 ? (
          <EmptyState icon={ShoppingCart} title="Nenhuma compra encontrada" subtitle="Registre compras para controlar custos e estoque." />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead className="bg-slate-50 border-b border-slate-200">
                <tr>
                  <th className="th w-8"></th>
                  <th className="th">Compra</th>
                  <th className="th">Fornecedor</th>
                  <th className="th">Data</th>
                  <th className="th">Pagamento</th>
                  <th className="th">Status Compra</th>
                  <th className="th">Status Pgto</th>
                  <th className="th text-right">Total</th>
                  <th className="th text-right">Ações</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filtered.map((p) => (
                  <Fragment key={p.id}>
                    <tr className="hover:bg-slate-50/50 transition cursor-pointer" onClick={() => openEdit(p, true)}>
                      <td className="td text-slate-400 hover:text-slate-700" title="Ver itens" onClick={(e) => { e.stopPropagation(); toggleExpand(p.id); }}>
                        {expandedId === p.id ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
                      </td>
                      <td className="td font-semibold text-slate-900 whitespace-nowrap">{p.code}</td>
                      <td className="td">
                        <div className="flex items-center gap-2">
                          {p.is_import && <Plane size={14} className="text-sky-500" />}
                          <span className="font-medium text-slate-900">{p.supplier?.name ?? '—'}</span>
                        </div>
                        {taxPending(p) && <div className="text-xs text-amber-600 mt-0.5">taxa de importação pendente</div>}
                        {(p.purchase_services ?? []).map((x, i) => (
                          <div key={i} className="text-xs text-slate-500 mt-0.5">
                            {x.description} · {x.sale ? `venda ${x.sale.code}` : <span className="text-amber-600">sem venda vinculada</span>}
                          </div>
                        ))}
                      </td>
                      <td className="td text-slate-500">{formatDate(p.purchase_date)}</td>
                      <td className="td text-slate-600">{p.payment_method}</td>
                      <td className="td"><Badge tone={statusTone(p.status)}>{statusLabel(p.status)}</Badge></td>
                      <td className="td">
                        <Badge tone={p.payment_status === 'Concluída' ? 'green' : p.payment_status === 'Parcial' ? 'blue' : 'amber'}>{p.payment_status}</Badge>
                        {p.installment_count > 1 && <span className="ml-1.5 text-xs text-slate-400">{p.installment_count}x</span>}
                      </td>
                      <td className="td text-right whitespace-nowrap">
                        <div className="font-semibold text-slate-900">{BRL(Number(p.total_amount))}</div>
                        {p.is_import && Number(p.import_tax) > 0 && <div className="text-xs text-slate-500">inclui taxa {BRL(Number(p.import_tax))}</div>}
                        {p.currency === 'USD' && p.total_usd != null && (
                          <div className="text-xs text-slate-500" title={p.rate_confirmed ? `câmbio ${Number(p.exchange_rate).toFixed(4)}` : 'câmbio estimado'}>
                            {money(Number(p.total_usd), 'USD')}{!p.rate_confirmed && ' · estimado'}
                          </div>
                        )}
                      </td>
                      <td className="td">
                        <div className="flex justify-end gap-1" onClick={(e) => e.stopPropagation()}>
                          <button className="icon-btn" onClick={() => openEdit(p)}><Pencil size={15} /></button>
                          <button className="icon-btn hover:text-red-600" onClick={async () => { setPaidCount(await countPaidInstallments(p.id, ['purchase', 'purchase_tax'])); setDeleteId(p.id); }}><Trash2 size={15} /></button>
                        </div>
                      </td>
                    </tr>
                    {expandedId === p.id && (
                      <tr key={`${p.id}-expanded`} className="bg-slate-50/60">
                        <td></td>
                        <td colSpan={8} className="px-5 py-3">
                          {p.payment_method === 'Troca/Permuta' && (
                            <div className="text-xs text-sky-700 bg-sky-50 rounded-lg px-2.5 py-1.5 mb-2 inline-block">
                              🔄 Troca/Permuta{p.related_sale ? ` — venda ${p.related_sale.code} (${p.related_sale.customer?.name ?? '—'})` : ''}
                            </div>
                          )}
                          {expandedLoading === p.id ? (
                            <div className="text-xs text-slate-400 py-2">Carregando itens...</div>
                          ) : (expandedItems[p.id]?.length ?? 0) + (expandedServices[p.id]?.length ?? 0) === 0 ? (
                            <div className="text-xs text-slate-400 py-2">Nenhuma peça ou serviço nesta compra.</div>
                          ) : (
                            <table className="w-full text-sm">
                              <thead>
                                <tr className="text-slate-400">
                                  <th className="text-left font-medium py-1.5">Peça / serviço</th>
                                  <th className="text-left font-medium py-1.5">Marca</th>
                                  <th className="text-left font-medium py-1.5">Estado</th>
                                  <th className="text-right font-medium py-1.5">Qtd</th>
                                  <th className="text-right font-medium py-1.5">Custo Unit.</th>
                                  <th className="text-right font-medium py-1.5">Subtotal</th>
                                  <th className="text-left font-medium py-1.5">Nº Série</th>
                                </tr>
                              </thead>
                              <tbody className="divide-y divide-slate-200/70">
                                {(expandedItems[p.id] ?? []).map((it) => (
                                  <tr key={it.id}>
                                    <td className="py-1.5 font-medium text-slate-800">{it.part?.name ?? '—'}</td>
                                    <td className="py-1.5 text-slate-500">{it.part?.brand || '—'}</td>
                                    <td className="py-1.5">
                                      <Badge tone={it.condition === 'Novo' ? 'green' : 'amber'}>
                                        {it.condition ?? 'Novo'}
                                      </Badge>
                                    </td>
                                    <td className="py-1.5 text-right text-slate-600">{it.quantity}</td>
                                    <td className="py-1.5 text-right text-slate-600">{money(Number(it.unit_cost), p.currency)}</td>
                                    <td className="py-1.5 text-right font-medium text-slate-800">{money(Number(it.unit_cost) * Number(it.quantity), p.currency)}</td>
                                    <td className="py-1.5 text-slate-500">{it.serial_number || '—'}</td>
                                  </tr>
                                ))}
                                {(expandedServices[p.id] ?? []).map((sv) => (
                                  <tr key={sv.id}>
                                    <td className="py-1.5 font-medium text-slate-800">
                                      {sv.description}
                                      {sv.sale_id && <span className="text-xs font-normal text-slate-500"> · venda {salesList.find((s) => s.id === sv.sale_id)?.code ?? ''}</span>}
                                    </td>
                                    <td className="py-1.5 text-slate-500">—</td>
                                    <td className="py-1.5"><Badge tone="violet">Serviço</Badge></td>
                                    <td className="py-1.5 text-right text-slate-600">1</td>
                                    <td className="py-1.5 text-right text-slate-600">{money(Number(sv.amount), p.currency)}</td>
                                    <td className="py-1.5 text-right font-medium text-slate-800">{money(Number(sv.amount), p.currency)}</td>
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
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {open && (
        <Modal title={viewing ? 'Consultar compra' : editing ? 'Editar compra' : 'Nova compra'} onClose={closeForm} wide>
          <div className="space-y-5">
            {error && <div className="text-sm text-red-600 bg-red-50 rounded-lg p-3">{error}</div>}
            <fieldset disabled={viewing} className="space-y-5 min-w-0">

            {/* Importação — no topo, pois define moeda/câmbio que ajustam os demais campos */}
            <div className="bg-sky-50 rounded-xl p-4 space-y-4">
              <label htmlFor="is_import_check" className="flex items-center gap-2.5 cursor-pointer select-none">
                <input
                  id="is_import_check"
                  type="checkbox"
                  checked={form.is_import}
                  onChange={(e) => setIsImport(e.target.checked)}
                  className="w-4 h-4 rounded text-sky-600 focus:ring-sky-500 cursor-pointer"
                />
                <span className="text-sm font-semibold text-slate-800 inline-flex items-center gap-1.5">
                  <Plane size={14} className="text-sky-500" /> Compra de importação
                </span>
              </label>
              {form.is_import && (
                <div className="space-y-4">
                  <div className="grid sm:grid-cols-2 gap-4">
                    <Field label="Moeda">
                      <select className={inputCls} value={form.currency} onChange={(e) => setCurrency(e.target.value)}>
                        <option value="BRL">BRL (R$)</option>
                        <option value="USD">USD (US$)</option>
                      </select>
                    </Field>
                    {legacyTax ? (
                      <Field label="Taxa de importação (R$)" hint="compra antiga: a taxa está dentro da parcela do fornecedor">
                        <input
                          type="number" step="0.01"
                          className={inputCls}
                          value={form.import_tax}
                          onChange={(e) => setForm({ ...form, import_tax: Number(e.target.value) })}
                        />
                      </Field>
                    ) : !editing ? (
                      <Field label="Taxa de importação (R$)" hint="ainda não chegou? deixe vazio e lance depois, dentro da compra">
                        <input
                          type="number" step="0.01" min={0}
                          className={inputCls}
                          value={form.import_tax === 0 ? '' : form.import_tax}
                          onChange={(e) => setForm({ ...form, import_tax: Number(e.target.value) })}
                        />
                      </Field>
                    ) : null}
                    {!editing && importTax > 0 && (
                      <Field label="Vencimento da taxa" hint="conta separada no Contas a Pagar; vazio = hoje">
                        <input type="date" className={inputCls} value={form.import_tax_due_date} onChange={(e) => setForm({ ...form, import_tax_due_date: e.target.value })} />
                      </Field>
                    )}
                  </div>

                  {isUSD && (
                    <div className="bg-white rounded-xl border border-sky-100 p-4 space-y-4">
                      <div className="flex items-center justify-between gap-2 flex-wrap">
                        <span className="text-sm font-semibold text-slate-800">Câmbio</span>
                        {paidMode
                          ? <Badge tone="green"><CheckCircle2 size={12} className="inline -mt-0.5 mr-1" />Câmbio confirmado</Badge>
                          : <Badge tone="amber">Câmbio estimado — informe o valor pago quando fechar</Badge>}
                      </div>
                      <div className="grid sm:grid-cols-3 gap-4">
                        <Field label="Dólares comprados (US$)" hint={`vazio = total da compra (${money(usdTotal, 'USD')})`}>
                          <input
                            type="number" step="0.01" min={0} className={inputCls}
                            value={form.usd_amount === 0 ? '' : form.usd_amount}
                            placeholder={usdTotal ? usdTotal.toFixed(2) : ''}
                            onChange={(e) => setForm({ ...form, usd_amount: e.target.value === '' ? 0 : Number(e.target.value) })}
                          />
                        </Field>
                        <Field label="Valor pago em R$ (com IOF)" hint="o total que saiu da conta">
                          <input
                            type="number" step="0.01" min={0} className={inputCls}
                            value={form.brl_paid === 0 ? '' : form.brl_paid}
                            placeholder="ex.: 43013.17"
                            onChange={(e) => setForm({ ...form, brl_paid: e.target.value === '' ? 0 : Number(e.target.value) })}
                          />
                        </Field>
                        <Field label="IOF" hint="fixo, embutido no valor pago">
                          <div className="input bg-slate-50 text-slate-700 cursor-default">
                            {iofPct.toLocaleString('pt-BR', { maximumFractionDigits: 3 })}%
                            {iofPct !== IOF_PERCENT && <span className="text-xs text-slate-400"> (compra antiga)</span>}
                          </div>
                        </Field>
                      </div>

                      {paidMode ? (
                        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 bg-slate-50 rounded-lg p-3 text-sm">
                          <div><div className="text-xs text-slate-400 font-semibold uppercase">Valor do câmbio</div><div className="font-semibold text-slate-800">{BRL(fxBase)}</div><div className="text-[11px] text-slate-400">sem IOF (inclui spread)</div></div>
                          <div><div className="text-xs text-slate-400 font-semibold uppercase">IOF ({iofPct}%)</div><div className="font-semibold text-slate-800">{BRL(fxIof)}</div></div>
                          <div><div className="text-xs text-slate-400 font-semibold uppercase">Taxa de câmbio</div><div className="font-bold text-sky-700">R$ {exchangeRate.toFixed(4)}</div><div className="text-[11px] text-slate-400">por US$, sem IOF</div></div>
                          <div><div className="text-xs text-slate-400 font-semibold uppercase">Custo efetivo</div><div className="font-semibold text-slate-800">R$ {effectiveRate.toFixed(4)}</div><div className="text-[11px] text-slate-400">por US$, com IOF</div></div>
                        </div>
                      ) : (
                        <div className="grid sm:grid-cols-3 gap-4 items-end">
                          <Field label="Taxa de câmbio estimada" hint={usd.loading && Number(form.exchange_rate) === 0 ? 'buscando cotação do dia...' : 'cotação do dia + spread'}>
                            <input
                              type="number" step="0.0001" className={inputCls}
                              value={form.exchange_rate === 0 ? '' : form.exchange_rate}
                              placeholder={String(usd.effectiveRate ?? '')}
                              onChange={(e) => setForm({ ...form, exchange_rate: e.target.value === '' ? 0 : Number(e.target.value) })}
                            />
                          </Field>
                          <p className="sm:col-span-2 text-xs text-slate-500 pb-2.5">
                            Enquanto o valor pago não for informado, o custo usa esta taxa + IOF de {iofPct}%
                            {exchangeRate > 0 && <> (≈ R$ {effectiveRate.toFixed(4)} por US$)</>}.
                          </p>
                        </div>
                      )}
                      {paidMode && Math.abs(usdBought - usdTotal) > 0.009 && usdTotal > 0 && (
                        <p className="text-xs text-amber-700 bg-amber-50 rounded-lg px-3 py-2">
                          Foram comprados {money(usdBought, 'USD')}, mas a compra soma {money(usdTotal, 'USD')}: o custo usa a taxa acima só sobre {money(usdTotal, 'USD')} (IOF proporcional).
                        </p>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>

            <div className="grid sm:grid-cols-2 gap-4">
              <Field label="Fornecedor">
                <select className={inputCls} value={form.supplier_id} onChange={(e) => setForm({ ...form, supplier_id: e.target.value })}>
                  <option value="">— Selecione —</option>
                  {suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                </select>
              </Field>
              <Field label="Data"><input type="date" className={inputCls} value={form.purchase_date} onChange={(e) => setForm({ ...form, purchase_date: e.target.value })} /></Field>
              <Field label="Status Compra">
                <select className={inputCls} value={form.status} onChange={(e) => setForm({ ...form, status: e.target.value as PurchaseStatus })}>
                  {PURCHASE_STATUS.map((s) => <option key={s} value={s}>{s}</option>)}
                </select>
              </Field>
            </div>

            <Field label="Status do pagamento" hint="calculado automaticamente pelas baixas em Contas a Pagar">
              <div className="flex items-center gap-2 px-3 py-2.5 rounded-xl bg-slate-50 border border-slate-200">
                <Badge tone={form.payment_status === 'Concluída' ? 'green' : form.payment_status === 'Parcial' ? 'blue' : 'amber'}>
                  {form.payment_status}
                </Badge>
                <span className="text-xs text-slate-400">dê baixa nas parcelas em Contas a Pagar para alterar</span>
              </div>
            </Field>

            {/* Peças */}
            <div>
              <div className="flex items-center justify-between mb-2">
                <span className="label mb-0">Peças</span>
                <button type="button" className="btn-ghost text-xs px-2 py-1" onClick={addRow}><Plus size={14} /> Adicionar peça</button>
              </div>
              {/* Column headers */}
              <div className="grid grid-cols-[minmax(0,1fr)_84px_68px_104px_minmax(0,0.7fr)_28px] gap-2 mb-1 px-0.5">
                <span className="text-xs font-semibold text-slate-400 uppercase tracking-wide">Peça</span>
                <span className="text-xs font-semibold text-slate-400 uppercase tracking-wide">Condição</span>
                <span className="text-xs font-semibold text-slate-400 uppercase tracking-wide text-center">Qtde</span>
                <span className="text-xs font-semibold text-slate-400 uppercase tracking-wide text-right">Valor unit.</span>
                <span className="text-xs font-semibold text-slate-400 uppercase tracking-wide">Nº Série</span>
              </div>
              <div className="space-y-2">
                {rows.map((r, i) => {
                  const selectedPart = parts.find((x) => x.id === r.part_id);
                  return (
                  <div key={i} className="grid grid-cols-[minmax(0,1fr)_84px_68px_104px_minmax(0,0.7fr)_28px] gap-2 items-center">
                    <select
                      className={inputCls}
                      value={r.part_id}
                      onChange={(e) => {
                        const p = parts.find((x) => x.id === e.target.value);
                        // Trocar a peça de um item que já tem custo mantém o custo digitado. O custo da peça
                        // está em R$, então só é sugerido em compra em reais.
                        const keep = Number(r.unit_cost) > 0 && !!p;
                        updateRow(i, { part_id: e.target.value, unit_cost: keep ? r.unit_cost : (p && form.currency !== 'USD' ? Number(p.unit_cost) : 0) });
                      }}
                    >
                      <option value="">— Selecione —</option>
                      {parts.map((p) => (
                        <option key={p.id} value={p.id}>{p.name}{p.brand ? ` — ${p.brand}` : ''}</option>
                      ))}
                    </select>
                    <select
                      className={`${inputCls} text-xs`}
                      value={r.condition}
                      onChange={(e) => updateRow(i, { condition: e.target.value })}
                    >
                      <option value="Novo">Novo</option>
                      <option value="Usado">Usado</option>
                    </select>
                    <input
                      type="number" min={1} placeholder="Qtd"
                      className={`${inputCls} text-center px-1`}
                      value={r.quantity}
                      onChange={(e) => updateRow(i, { quantity: Number(e.target.value) })}
                    />
                    <input
                      type="number" step="0.01" placeholder="Custo unit."
                      className={`${inputCls} text-right`}
                      value={r.unit_cost}
                      onChange={(e) => updateRow(i, { unit_cost: Number(e.target.value) })}
                    />
                    <input
                      type="text" placeholder="Nº Série/Lote (opc.)"
                      className={`${inputCls} text-xs`}
                      value={r.serial_number}
                      onChange={(e) => updateRow(i, { serial_number: e.target.value })}
                    />
                    <button type="button" className="icon-btn hover:text-red-600 justify-self-center" onClick={() => removeRow(i)}>
                      <XIcon size={16} />
                    </button>
                  </div>
                  );
                })}
              </div>
              {/* Serviços de terceiros */}
              <div className="mt-4 border-t border-slate-200 pt-4">
                <div className="flex items-center justify-between mb-2">
                  <span className="label mb-0">Serviços de terceiros</span>
                  <button type="button" className="btn-ghost text-xs px-2 py-1"
                    onClick={() => setServices((p) => [...p, { description: '', amount: 0, sale_id: '' }])}><Plus size={14} /> Adicionar serviço</button>
                </div>
                {services.length === 0 ? (
                  <p className="text-xs text-slate-400">Instalação ou outro serviço pago a terceiro. Vai para Contas a Pagar e não mexe no estoque.</p>
                ) : (
                  <div className="space-y-2">
                    {services.map((x, i) => (
                      <div key={i} className="grid grid-cols-12 gap-2 items-center">
                        <input className={`${inputCls} col-span-5`} placeholder="Ex.: Instalação ndYag"
                          value={x.description} onChange={(e) => updateService(i, { description: e.target.value })} />
                        <select className={`${inputCls} col-span-4 text-xs`} title="Venda em que o serviço foi usado" value={x.sale_id}
                          onChange={(e) => updateService(i, { sale_id: e.target.value })}>
                          <option value="">— Venda (opcional) —</option>
                          {salesList.map((s) => <option key={s.id} value={s.id}>{s.code} — {s.customer_name}</option>)}
                        </select>
                        <input type="number" step="0.01" min={0} className={`${inputCls} col-span-2 text-right`} placeholder="Valor"
                          value={x.amount || ''} onChange={(e) => updateService(i, { amount: Number(e.target.value) })} />
                        <button type="button" className="col-span-1 icon-btn hover:text-red-600 justify-self-center" title="Remover"
                          onClick={() => setServices((p) => p.filter((_, idx) => idx !== i))}><XIcon size={16} /></button>
                      </div>
                    ))}
                    <p className="text-xs text-slate-400">Com a venda escolhida, o custo do serviço é descontado do líquido dela.</p>
                  </div>
                )}
              </div>
              <div className="mt-3 space-y-2">
                <div className="grid grid-cols-2 gap-4">
                  <Field label="Valor do frete">
                    <input type="number" step="0.01" className={inputCls} value={form.freight} onChange={(e) => setForm({ ...form, freight: Number(e.target.value) })} />
                  </Field>
                  <Field label="Outras despesas">
                    <input type="number" step="0.01" className={inputCls} value={form.other_expenses} onChange={(e) => setForm({ ...form, other_expenses: Number(e.target.value) })} />
                  </Field>
                </div>
                <div className="flex justify-end">
                  <div className="bg-slate-50 rounded-xl px-4 py-2.5 text-sm space-y-1">
                    <div className="flex justify-between gap-6">
                      <span className="text-slate-500">Itens:</span>
                      <span className="font-semibold text-slate-700">{money(computedTotal, form.currency)}</span>
                    </div>
                    {servicesTotal > 0 && (
                      <div className="flex justify-between gap-6">
                        <span className="text-slate-500">Serviços:</span>
                        <span className="font-semibold text-slate-700">{money(servicesTotal, form.currency)}</span>
                      </div>
                    )}
                    {freight > 0 && (
                      <div className="flex justify-between gap-6">
                        <span className="text-slate-500">Frete:</span>
                        <span className="font-semibold text-slate-700">{money(freight, form.currency)}</span>
                      </div>
                    )}
                    {otherExpenses > 0 && (
                      <div className="flex justify-between gap-6">
                        <span className="text-slate-500">Outras despesas:</span>
                        <span className="font-semibold text-slate-700">{money(otherExpenses, form.currency)}</span>
                      </div>
                    )}
                    {isUSD && (
                      <>
                        <div className="flex justify-between gap-6 border-t border-slate-200 pt-1">
                          <span className="text-slate-600 font-semibold">Total em US$:</span>
                          <span className="font-bold text-slate-900">{money(usdTotal, 'USD')}</span>
                        </div>
                        <div className="flex justify-between gap-6">
                          <span className="text-slate-500">Convertido em R$:</span>
                          <span className="font-semibold text-slate-700">{BRL(subtotalBRL)} <span className="text-slate-400 font-normal">(câmbio {exchangeRate.toFixed(4)}{paidMode ? '' : ', estimado'})</span></span>
                        </div>
                      </>
                    )}
                    {importTax > 0 && (
                      <div className="flex justify-between gap-6">
                        <span className="text-slate-500">Taxa de importação (R$):</span>
                        <span className="font-semibold text-slate-700">{BRL(importTax)}</span>
                      </div>
                    )}
                    {iofAmountBRL > 0 && (
                      <div className="flex justify-between gap-6">
                        <span className="text-slate-500">IOF ({iofPct}%):</span>
                        <span className="font-semibold text-slate-700">{BRL(iofAmountBRL)}</span>
                      </div>
                    )}
                    <div className="flex justify-between gap-6 border-t border-slate-200 pt-1">
                      <span className="text-slate-500 font-semibold">Total geral (R$):</span>
                      <span className="font-bold text-slate-900">{BRL(grandTotal)}</span>
                    </div>
                  </div>
                </div>
              </div>
            </div>

            {/* Pagamento */}
            <div className="border-t border-slate-200 pt-4">
              <span className="label">Pagamento</span>
              <p className="text-xs text-slate-400 mb-1">Qualquer forma de pagamento pode ser parcelada.</p>
              <div className="grid sm:grid-cols-3 gap-4 mt-1">
                <Field label="Forma de pagamento">
                  <select className={inputCls} value={form.payment_method} onChange={(e) => setForm({ ...form, payment_method: e.target.value as PaymentMethod })}>
                    {PAYMENT_METHODS.map((m) => <option key={m} value={m}>{m}</option>)}
                  </select>
                </Field>
                {form.payment_method === 'Troca/Permuta' && (
                  <Field label="Venda de origem" hint="opcional — rastreabilidade">
                    <select className={inputCls} value={form.related_sale_id} onChange={(e) => setForm({ ...form, related_sale_id: e.target.value })}>
                      <option value="">— Nenhuma —</option>
                      {salesList.map((s) => <option key={s.id} value={s.id}>{s.code} — {s.customer_name}</option>)}
                    </select>
                  </Field>
                )}
                <Field label="Nº de parcelas">
                  <input type="number" min={1} className={inputCls} value={form.installment_count} onChange={(e) => setForm({ ...form, installment_count: Number(e.target.value) })} />
                </Field>
                {form.installment_count > 1 && (
                  <Field label="Intervalo (dias)">
                    <input type="number" min={1} className={inputCls} value={form.installment_interval_days} onChange={(e) => setForm({ ...form, installment_interval_days: Number(e.target.value) })} />
                  </Field>
                )}
                <Field label="Data da primeira parcela" hint={form.installment_count > 1 ? 'vencimento' : 'à vista'}>
                  <input
                    type="date"
                    className={inputCls}
                    value={form.first_installment_date}
                    disabled={form.installment_count <= 1}
                    onChange={(e) => setForm({ ...form, first_installment_date: e.target.value })}
                  />
                </Field>
              </div>
            </div>

            {/* Anexos */}
            <div>
              <div className="flex items-center justify-between mb-2">
                <span className="text-xs font-semibold text-slate-600 uppercase tracking-wide">Anexos (invoice, câmbio, DI, NF, comprovantes)</span>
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
              {!editing && <p className="text-xs text-slate-400">Salve a compra primeiro para poder anexar arquivos.</p>}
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
                        <XIcon size={15} />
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

            {editing?.is_import && !legacyTax && <PurchaseTax purchase={editing} blocked={!viewing} onSaved={refreshAfterTax} />}

            {viewing ? (
              <ViewEditFooter viewing saving={saving} onEdit={() => setViewing(false)} onClose={closeForm} onSave={() => {}} />
            ) : (
            <div className="flex justify-end gap-2 pt-2">
              <button className="btn-secondary" onClick={closeForm}>Cancelar</button>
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

      {deleteId && (
        <Modal title="Excluir compra" onClose={() => setDeleteId(null)}>
          <ConfirmDelete message="Excluir esta compra?" paidCount={paidCount} onConfirm={remove} onCancel={() => setDeleteId(null)} />
        </Modal>
      )}
    </div>
  );
}
