-- Colaboradores (tabela sellers): nem todo colaborador é vendedor.
alter table public.sellers add column if not exists is_seller boolean not null default true;

-- Despesas pagas por colaboradores (ligadas ou não a uma venda) e o reembolso delas.
-- Ficam fora de Contas a Pagar: o controle é pela tela Reembolsos.
create table if not exists public.sale_expenses (
  id uuid primary key default gen_random_uuid(),
  sale_id uuid references public.sales(id) on delete set null,
  collaborator_id uuid not null references public.sellers(id) on delete restrict,
  expense_date date not null default current_date,
  category text not null default 'Outros',
  description text,
  amount numeric(12,2) not null check (amount >= 0),
  file_path text,
  file_name text,
  reimbursed boolean not null default false,
  reimbursed_date date,
  reimbursed_method text,
  created_at timestamptz not null default now()
);
create index if not exists sale_expenses_sale_idx on public.sale_expenses (sale_id);
create index if not exists sale_expenses_collab_idx on public.sale_expenses (collaborator_id, reimbursed);

alter table public.sale_expenses enable row level security;
create policy sale_expenses_staff_select on public.sale_expenses for select to authenticated using (is_staff());
create policy sale_expenses_staff_insert on public.sale_expenses for insert to authenticated with check (is_staff());
create policy sale_expenses_staff_update on public.sale_expenses for update to authenticated using (is_staff()) with check (is_staff());
create policy sale_expenses_staff_delete on public.sale_expenses for delete to authenticated using (is_staff());
