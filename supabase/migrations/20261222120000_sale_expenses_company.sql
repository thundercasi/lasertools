-- Despesa da venda pode ser paga pela própria empresa (collaborator_id nulo).
-- Com colaborador = ele pagou do bolso e entra na tela Reembolsos.
alter table public.sale_expenses alter column collaborator_id drop not null;
