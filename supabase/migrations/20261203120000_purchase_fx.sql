-- Compra em dólar: câmbio calculado a partir do que o banco cobrou.
--   usd_amount  = dólares comprados (normalmente = total da compra em US$)
--   brl_paid    = R$ debitados pelo banco, já com IOF (ex.: R$ 43.013,17)
--   iof_percent = % de IOF embutido no valor pago (3,5% hoje)
--   total_usd   = total da compra em US$ (itens + frete + outras despesas), para exibir na lista
-- exchange_rate passa a ser o câmbio SEM IOF (valor pago / (1 + IOF%) / US$).
alter table public.purchases
  add column if not exists usd_amount numeric(14,2),
  add column if not exists brl_paid numeric(14,2),
  add column if not exists iof_percent numeric(6,3),
  add column if not exists total_usd numeric(14,2);

update public.purchases p
set total_usd = coalesce((select sum(quantity * unit_cost) from public.purchase_items where purchase_id = p.id), 0)
              + coalesce(p.freight, 0) + coalesce(p.other_expenses, 0)
where p.currency = 'USD' and p.total_usd is null;
