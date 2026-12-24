-- Serviços contratados de terceiros numa compra (ex.: instalação feita por outro técnico).
-- O valor já está somado em purchases.total_amount (vai para Contas a Pagar), não mexe no
-- estoque nem no custo das peças. sale_id: venda em que o serviço foi usado (desconta do líquido).
create table if not exists public.purchase_services (
  id uuid primary key default gen_random_uuid(),
  purchase_id uuid not null references public.purchases(id) on delete cascade,
  sale_id uuid references public.sales(id) on delete set null,
  position int not null default 0,
  description text not null,
  amount numeric(12,2) not null check (amount >= 0),      -- na moeda da compra
  amount_brl numeric(12,2) not null check (amount_brl >= 0), -- em R$, com IOF
  created_at timestamptz not null default now()
);
create index if not exists purchase_services_purchase_idx on public.purchase_services (purchase_id);
create index if not exists purchase_services_sale_idx on public.purchase_services (sale_id);

alter table public.purchase_services enable row level security;
create policy purchase_services_staff_select on public.purchase_services for select to authenticated using (is_staff());
create policy purchase_services_staff_insert on public.purchase_services for insert to authenticated with check (is_staff());
create policy purchase_services_staff_update on public.purchase_services for update to authenticated using (is_staff()) with check (is_staff());
create policy purchase_services_staff_delete on public.purchase_services for delete to authenticated using (is_staff());
