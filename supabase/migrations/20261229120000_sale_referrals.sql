-- Comissao de quem indicou a venda (terceiro), no mesmo modelo da comissao do vendedor.
alter table public.sellers
  add column if not exists is_referrer boolean not null default false;

-- Sem "on delete set null": apagar o indicador deixaria comissao sem dono na venda.
alter table public.sales
  add column if not exists referrer_id uuid references public.sellers(id),
  add column if not exists referral_commission numeric not null default 0;
create index if not exists sales_referrer_id_idx on public.sales (referrer_id);
