-- Serviços cobrados na venda (ex.: mão de obra de instalação). Não mexem no estoque.
-- O valor já está somado em sales.total_amount, junto com as peças.
create table if not exists public.sale_services (
  id uuid primary key default gen_random_uuid(),
  sale_id uuid not null references public.sales(id) on delete cascade,
  position int not null default 0,
  description text not null,
  amount numeric(12,2) not null check (amount >= 0),
  created_at timestamptz not null default now()
);
create index if not exists sale_services_sale_idx on public.sale_services (sale_id);

alter table public.sale_services enable row level security;
create policy sale_services_staff_select on public.sale_services for select to authenticated using (is_staff());
create policy sale_services_staff_insert on public.sale_services for insert to authenticated with check (is_staff());
create policy sale_services_staff_update on public.sale_services for update to authenticated using (is_staff()) with check (is_staff());
create policy sale_services_staff_delete on public.sale_services for delete to authenticated using (is_staff());
