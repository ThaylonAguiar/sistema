-- 030_original_desativado (31/12/2026): marca ORIGINAL entra sempre desativada (trigger item_marcas_original, só no INSERT); as existentes à venda foram desativadas.
-- Ligar à mão continua valendo: a atualização do catálogo não mexe em "ativo" de marca que já existe. ORIGINAL PARTS é outra marca e fica fora.
create or replace function public.tg_marca_original() returns trigger language plpgsql set search_path = public as $$
begin
  if upper(trim(new.marca)) in ('ORIGINAL','ORIGINAL HYUNDAI','ORIGINAL KIA') then new.ativo := false; end if;
  return new;
end $$;
drop trigger if exists item_marcas_original on item_marcas;
create trigger item_marcas_original before insert on item_marcas for each row execute function public.tg_marca_original();
update item_marcas set ativo = false, atualizado_em = now() where ativo and vende and upper(trim(marca)) in ('ORIGINAL','ORIGINAL HYUNDAI','ORIGINAL KIA');
