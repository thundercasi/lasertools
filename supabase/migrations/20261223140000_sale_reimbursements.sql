-- Reembolso cobrado do cliente à parte da venda (ex.: deslocamento do instalador), sem NF.
-- Fica em installments com reference_type = 'sale_reimbursement' e sale_id da venda: aparece no
-- Contas a Receber, mas não entra em sales.total_amount nem no status de pagamento da venda, e
-- não é recriado quando a venda é salva (generate_sale_installments só mexe em 'sale').
alter table public.installments add column if not exists description text;

create or replace function public.sync_installment_customer()
 returns trigger
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
begin
  if new.customer_id is distinct from old.customer_id then
    update installments set customer_id = new.customer_id
    where reference_type in ('sale', 'sale_reimbursement') and reference_id = new.id;
  end if;
  return new;
end;
$function$;
