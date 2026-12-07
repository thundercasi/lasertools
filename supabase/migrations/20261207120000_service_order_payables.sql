-- Pagamento do técnico terceirizado de uma Ordem de Serviço vai para o Contas a Pagar
-- (reference_type = 'service_order', reference_id = id da OS, supplier_id = técnico).
alter table public.installments
  add column if not exists service_order_id uuid references public.service_orders(id) on delete cascade;
create index if not exists installments_service_order_idx on public.installments (service_order_id);
