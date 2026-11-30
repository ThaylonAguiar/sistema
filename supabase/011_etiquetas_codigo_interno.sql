-- 011_etiquetas_codigo_interno (aplicada no Supabase em 30/11/2026)
-- sigla_marca(text): 3 primeiras letras/números da marca, sem acento (fallback 'X')
-- item_marcas.codigo_interno = 'MP-' || itens.catalogo_id || '-' || sigla (+ 2, 3… quando a sigla repete no mesmo item, pela ordem)
-- índice único item_marcas_codigo_interno_uq; trigger tg_codigo_interno preenche em novas marcas
create or replace function public.sigla_marca(p text) returns text language sql immutable as $$
  select coalesce(nullif(left(regexp_replace(upper(translate(coalesce(p,''),'áàâãäéèêëíìîïóòôõöúùûüçÁÀÂÃÄÉÈÊËÍÌÎÏÓÒÔÕÖÚÙÛÜÇ','aaaaaeeeeiiiiooooouuuucAAAAAEEEEIIIIOOOOOUUUUC')),'[^A-Z0-9]','','g'),3),''),'X')
$$;
alter table public.item_marcas add column if not exists codigo_interno text;
with b as (
  select m.id, 'MP-' || i.catalogo_id || '-' || public.sigla_marca(m.marca) as base,
         row_number() over (partition by m.item_id, public.sigla_marca(m.marca) order by m.ordem nulls last, m.id) rn
  from public.item_marcas m join public.itens i on i.id = m.item_id)
update public.item_marcas m set codigo_interno = b.base || case when b.rn > 1 then b.rn::text else '' end from b where b.id = m.id;
create unique index if not exists item_marcas_codigo_interno_uq on public.item_marcas (codigo_interno);
create or replace function public.tg_codigo_interno() returns trigger language plpgsql security definer set search_path = public as $$
declare base text; n int := 1; cand text;
begin
  if new.codigo_interno is not null then return new; end if;
  select 'MP-' || catalogo_id || '-' || public.sigla_marca(new.marca) into base from itens where id = new.item_id;
  if base is null then return new; end if;
  cand := base;
  while exists (select 1 from item_marcas where codigo_interno = cand) loop n := n + 1; cand := base || n; end loop;
  new.codigo_interno := cand; return new;
end $$;
create trigger item_marcas_codigo_interno before insert on public.item_marcas for each row execute function public.tg_codigo_interno();
revoke execute on function public.tg_codigo_interno() from anon, authenticated, public;
