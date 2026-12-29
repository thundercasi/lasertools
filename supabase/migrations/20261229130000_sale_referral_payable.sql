-- Comissao de indicacao vai para o Contas a Pagar (a do vendedor, nao).
-- Uma parcela por venda, reference_type 'sale_referral'. Nunca apaga nem recria o que ja teve baixa.
alter table public.sales add column if not exists referral_due_date date;

create or replace function public.sync_sale_referral_installment()
returns trigger language plpgsql security definer set search_path to 'public' as $$
declare
  v_amount numeric := round(coalesce(new.total_amount, 0) * coalesce(new.referral_commission, 0) / 100, 2);
  v_due date := coalesce(new.referral_due_date, new.first_installment_date, new.sale_date);
  v_inst installments%rowtype;
begin
  -- Nao depende de app.sync_financial: aqui nada pago e recriado.
  select * into v_inst from installments
   where reference_type = 'sale_referral' and reference_id = new.id limit 1;

  if found and coalesce(v_inst.paid_amount, 0) > 0 then
    if tg_op = 'UPDATE' and new.referrer_id is distinct from old.referrer_id then
      raise exception 'A comissão desta indicação já teve pagamento. Estorne em Contas a Pagar antes de trocar ou remover quem indicou.';
    end if;
    if new.status = 'Cancelada' then return new; end if;
    if v_amount <> v_inst.amount then
      update installments set amount = v_amount, paid = (coalesce(paid_amount, 0) >= v_amount - 0.01)
       where id = v_inst.id;
    end if;
    return new;
  end if;

  if new.referrer_id is null or v_amount <= 0 or new.status = 'Cancelada' then
    delete from installments where reference_type = 'sale_referral' and reference_id = new.id;
  elsif v_inst.id is not null then
    update installments set amount = v_amount, due_date = v_due, currency = new.currency where id = v_inst.id;
  else
    insert into installments (reference_type, reference_id, sale_id, installment_number, due_date, amount, paid, paid_amount, currency, collection_status)
    values ('sale_referral', new.id, new.id, 1, v_due, v_amount, false, 0, new.currency, 'Não Cobrado');
  end if;
  return new;
end;
$$;

drop trigger if exists trg_sync_sale_referral on public.sales;
create trigger trg_sync_sale_referral
  after insert or update of total_amount, referrer_id, referral_commission, referral_due_date, first_installment_date, sale_date, status, currency
  on public.sales for each row execute function sync_sale_referral_installment();

create unique index if not exists installments_sale_referral_key
  on public.installments (reference_id) where reference_type = 'sale_referral';

-- Vendas que ja tinham indicacao.
insert into public.installments (reference_type, reference_id, sale_id, installment_number, due_date, amount, paid, paid_amount, currency, collection_status)
select 'sale_referral', s.id, s.id, 1, coalesce(s.referral_due_date, s.first_installment_date, s.sale_date),
       round(s.total_amount * s.referral_commission / 100, 2), false, 0, s.currency, 'Não Cobrado'
from public.sales s
where s.referrer_id is not null and s.status <> 'Cancelada' and round(s.total_amount * s.referral_commission / 100, 2) > 0
on conflict do nothing;
