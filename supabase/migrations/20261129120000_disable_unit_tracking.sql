-- Fim do controle individual (por unidade) de peças: tudo passa a ser por quantidade.
-- O estoque (part_stock) já é calculado por compras/vendas, então os saldos não mudam.
-- A tabela part_units e os vínculos antigos ficam guardados como histórico.

-- Manutenções antigas ligadas a uma unidade herdam a condição dela.
update public.maintenances m
set condition = u.condition
from public.part_units u
where u.id = m.part_unit_id and m.condition is distinct from u.condition;

-- Nenhuma peça é mais controlada por unidade (o trigger de compra deixa de criar unidades).
update public.parts set tracked_by_unit = false where tracked_by_unit;
