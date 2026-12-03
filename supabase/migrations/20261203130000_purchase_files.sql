-- Anexos da compra (invoice, comprovante de câmbio, DI, NF...), como os anexos da venda.
-- Arquivos no bucket privado sale-files, na pasta purchases/<purchase_id>/.
create table if not exists public.purchase_files (
  id uuid primary key default gen_random_uuid(),
  purchase_id uuid not null references public.purchases(id) on delete cascade,
  file_name text not null,
  file_path text not null,
  content_type text,
  file_size bigint,
  created_at timestamptz not null default now()
);
create index if not exists purchase_files_purchase_idx on public.purchase_files (purchase_id);

alter table public.purchase_files enable row level security;
create policy purchase_files_staff_select on public.purchase_files for select to authenticated using (is_staff());
create policy purchase_files_staff_insert on public.purchase_files for insert to authenticated with check (is_staff());
create policy purchase_files_staff_update on public.purchase_files for update to authenticated using (is_staff()) with check (is_staff());
create policy purchase_files_staff_delete on public.purchase_files for delete to authenticated using (is_staff());
