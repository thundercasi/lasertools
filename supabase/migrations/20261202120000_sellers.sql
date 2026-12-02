-- Cadastro de vendedores e vínculo da venda com quem vendeu.
create table if not exists public.sellers (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  email text,
  phone text,
  commission_percent numeric(6,2) not null default 0,
  active boolean not null default true,
  notes text,
  created_at timestamptz not null default now()
);
create unique index if not exists sellers_name_key on public.sellers (lower(name));

alter table public.sellers enable row level security;
create policy sellers_staff_select on public.sellers for select to authenticated using (is_staff());
create policy sellers_staff_insert on public.sellers for insert to authenticated with check (is_staff());
create policy sellers_staff_update on public.sellers for update to authenticated using (is_staff()) with check (is_staff());
create policy sellers_staff_delete on public.sellers for delete to authenticated using (is_staff());

alter table public.sales
  add column if not exists seller_id uuid references public.sellers(id) on delete set null;
create index if not exists sales_seller_id_idx on public.sales (seller_id);
