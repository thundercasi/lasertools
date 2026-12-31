-- Taxa de importacao como conta separada: soma no custo da compra e das pecas,
-- mas tem parcela propria (reference_type 'purchase_tax') e nao mexe na do fornecedor.
alter table public.purchases
  add column if not exists import_tax_separate boolean not null default false,
  add column if not exists import_tax_due_date date,
  add column if not exists import_tax_status text;
alter table public.purchases drop constraint if exists purchases_import_tax_status_check;
alter table public.purchases add constraint purchases_import_tax_status_check
  check (import_tax_status is null or import_tax_status in ('pending', 'none'));
comment on column public.purchases.import_tax_separate is 'true = a taxa tem parcela propria; false com import_tax > 0 = compra antiga, taxa somada na parcela do fornecedor';
comment on column public.purchases.import_tax_status is 'pending = cobranca da taxa ainda nao chegou; none = nao houve taxa; null = lancada ou nao se aplica';

create or replace function public.generate_purchase_installments()
returns trigger language plpgsql security definer set search_path to 'public' as $function$
declare
  v_base numeric := coalesce(new.total_amount, 0) - case when new.import_tax_separate then coalesce(new.import_tax, 0) else 0 end;
  v_old_base numeric;
begin
  if coalesce(current_setting('app.sync_financial', true), 'true') = 'false' then
    return new;
  end if;

  -- So a taxa mudou: a parcela do fornecedor (e a baixa dela) fica como esta.
  if tg_op = 'UPDATE' and new.import_tax_separate and new.import_tax is distinct from old.import_tax then
    v_old_base := coalesce(old.total_amount, 0) - case when old.import_tax_separate then coalesce(old.import_tax, 0) else 0 end;
    if abs(v_base - v_old_base) <= 0.02
       and new.installment_count is not distinct from old.installment_count
       and new.installment_interval_days is not distinct from old.installment_interval_days
       and new.purchase_date is not distinct from old.purchase_date
       and new.first_installment_date is not distinct from old.first_installment_date
       and new.supplier_id is not distinct from old.supplier_id then
      return new;
    end if;
  end if;

  delete from installments where reference_id = new.id and reference_type = 'purchase';

  if v_base <= 0 then
    perform recompute_payment_status('purchase', new.id);
    return new;
  end if;

  for i in 1..greatest(new.installment_count, 1) loop
    insert into installments (
      reference_type, reference_id, purchase_id, supplier_id,
      installment_number, due_date, amount, paid, paid_amount,
      currency, collection_status
    ) values (
      'purchase', new.id, new.id, new.supplier_id, i,
      (coalesce(new.first_installment_date, new.purchase_date)::date + ((i - 1) * new.installment_interval_days))::date,
      v_base / greatest(new.installment_count, 1),
      false, 0, 'BRL', 'Não Cobrado'
    );
  end loop;

  return new;
end;
$function$;

create or replace function public.sync_purchase_tax_installment()
returns trigger language plpgsql security definer set search_path to 'public' as $$
declare
  v_amount numeric := case when new.import_tax_separate then round(coalesce(new.import_tax, 0), 2) else 0 end;
  v_inst installments%rowtype;
begin
  -- Nao depende de app.sync_financial: aqui nada pago e recriado.
  select * into v_inst from installments
   where reference_type = 'purchase_tax' and reference_id = new.id limit 1;

  if v_inst.id is not null and coalesce(v_inst.paid_amount, 0) > 0 then
    if v_amount <= 0 then
      raise exception 'A taxa de importação desta compra já teve pagamento. Estorne em Contas a Pagar antes de remover.';
    end if;
    if v_amount <> v_inst.amount then
      update installments set amount = v_amount, paid = (coalesce(paid_amount, 0) >= v_amount - 0.01) where id = v_inst.id;
    end if;
  elsif v_amount <= 0 then
    delete from installments where reference_type = 'purchase_tax' and reference_id = new.id;
  elsif v_inst.id is not null then
    update installments set amount = v_amount, due_date = coalesce(new.import_tax_due_date, due_date) where id = v_inst.id;
  else
    insert into installments (reference_type, reference_id, purchase_id, installment_number, due_date, amount, paid, paid_amount, currency, collection_status)
    values ('purchase_tax', new.id, new.id, 1, coalesce(new.import_tax_due_date, current_date), v_amount, false, 0, 'BRL', 'Não Cobrado');
  end if;
  return new;
end;
$$;

drop trigger if exists trg_sync_purchase_tax on public.purchases;
create trigger trg_sync_purchase_tax
  after insert or update of import_tax, import_tax_separate, import_tax_due_date
  on public.purchases for each row execute function sync_purchase_tax_installment();

create unique index if not exists installments_purchase_tax_key
  on public.installments (reference_id) where reference_type = 'purchase_tax';

-- Lanca, corrige ou remove a taxa de uma compra ja salva: conta a pagar, custo das pecas
-- e, se pedido, custo gravado em vendas ja feitas. Tudo ou nada.
create or replace function public.set_purchase_import_tax(
  p_purchase_id uuid, p_amount numeric, p_due_date date default null,
  p_none boolean default false, p_sale_item_ids uuid[] default '{}')
returns integer language plpgsql security definer set search_path to 'public' as $$
declare
  p purchases%rowtype;
  v_new numeric := round(coalesce(p_amount, 0), 2);
  v_delta numeric;
  v_value numeric;
  v_count integer := 0;
begin
  if not is_staff() then raise exception 'Sem permissão'; end if;
  if v_new < 0 then raise exception 'O valor da taxa não pode ser negativo.'; end if;
  select * into p from purchases where id = p_purchase_id for update;
  if not found then raise exception 'Compra não encontrada.'; end if;
  if not p.is_import then raise exception 'Esta compra não é de importação.'; end if;
  if not p.import_tax_separate and coalesce(p.import_tax, 0) > 0 then
    raise exception 'Nesta compra a taxa já foi somada na parcela do fornecedor.';
  end if;
  v_delta := v_new - coalesce(p.import_tax, 0);

  update purchases set
    import_tax = v_new, import_tax_separate = true,
    import_tax_due_date = case when v_new > 0 then coalesce(p_due_date, import_tax_due_date) end,
    import_tax_status = case when v_new > 0 then null when p_none then 'none' else 'pending' end,
    total_amount = total_amount + v_delta
  where id = p.id;

  select sum(quantity * unit_cost) into v_value from purchase_items where purchase_id = p.id;
  if v_delta = 0 or coalesce(v_value, 0) <= 0 then return 0; end if;

  -- Mesmo rateio da tela: proporcional ao valor de cada peca.
  update purchase_items set
    unit_cost_total = coalesce(unit_cost_total, unit_cost * p.exchange_rate) + v_delta * unit_cost / v_value
  where purchase_id = p.id;

  update part_units u set unit_cost = u.unit_cost + v_delta * i.unit_cost / v_value
  from purchase_items i where i.purchase_id = p.id and u.purchase_item_id = i.id;

  -- Custo medio da peca: so a parte da taxa das unidades que ainda estao no estoque
  -- (ou a caminho, se a compra ainda nao foi recebida).
  update parts pa set unit_cost = greatest(pa.unit_cost + case
      when p.status = 'Concluída' and pa.stock_quantity > 0 then x.d * least(pa.stock_quantity, x.q) / pa.stock_quantity
      when p.status = 'Concluída' then x.d
      else x.d * x.q / (greatest(pa.stock_quantity, 0) + x.q) end, 0)
  from (select part_id, sum(quantity) q, sum(quantity * unit_cost) * v_delta / v_value / sum(quantity) d
          from purchase_items where purchase_id = p.id group by part_id having sum(quantity) > 0) x
  where pa.id = x.part_id and x.d <> 0;

  if coalesce(array_length(p_sale_item_ids, 1), 0) > 0 then
    update sale_items si set unit_cost = greatest(si.unit_cost + x.d, 0)
    from (select part_id, sum(quantity * unit_cost) * v_delta / v_value / sum(quantity) d
            from purchase_items where purchase_id = p.id group by part_id having sum(quantity) > 0) x, sales s
    where si.id = any(p_sale_item_ids) and si.part_id = x.part_id and s.id = si.sale_id and s.sale_date >= p.purchase_date;
    get diagnostics v_count = row_count;
  end if;
  return v_count;
end;
$$;
revoke all on function public.set_purchase_import_tax(uuid, numeric, date, boolean, uuid[]) from public, anon;
grant execute on function public.set_purchase_import_tax(uuid, numeric, date, boolean, uuid[]) to authenticated;

-- Importacoes ainda nao concluidas e sem taxa entram como "taxa pendente". As demais ficam como estao.
update public.purchases set import_tax_status = 'pending'
where is_import and coalesce(import_tax, 0) = 0 and status <> 'Concluída' and import_tax_status is null;
