-- Cópia das peças no aparelho: cada item guarda quando mudou (ele ou qualquer parte dele)
alter table itens add column if not exists mudou_em timestamptz not null default clock_timestamp();
create index if not exists itens_mudou_idx on itens (mudou_em, id);

-- referencia_norm é coluna gerada: no BEFORE ela vem vazia, por isso fica fora da comparação
create or replace function public.tg_item_mudou() returns trigger language plpgsql set search_path = public as $$
begin
  if to_jsonb(new) - 'referencia_norm' is distinct from to_jsonb(old) - 'referencia_norm' then new.mudou_em := clock_timestamp(); end if;
  return new;
end $$;
create or replace trigger zz_item_mudou before update on itens for each row execute function public.tg_item_mudou();

-- partes do item (marcas, aplicações, fotos, EANs, relacionados): marca o item como mudado, uma vez por comando
create or replace function public.tg_parte_mudou() returns trigger language plpgsql security definer set search_path = public as $$
declare ids uuid[]; js jsonb[];
begin
  if tg_op = 'INSERT' then select array_agg(to_jsonb(n)) into js from novas n;
  elsif tg_op = 'DELETE' then select array_agg(to_jsonb(n)) into js from velhas n;
  else select array_agg(j) into js from ((select to_jsonb(n) j from novas n except select to_jsonb(o) from velhas o) union all (select to_jsonb(o) from velhas o except select to_jsonb(n) from novas n)) u;
  end if;
  if js is null then return null; end if;
  if tg_table_name = 'item_marca_eans' then select array_agg(distinct m.item_id) into ids from unnest(js) j join item_marcas m on m.id = (j->>'marca_id')::uuid;
  else select array_agg(distinct x::uuid) into ids from unnest(js) j, lateral (values (j->>'item_id'), (j->>'a'), (j->>'b')) v(x) where x is not null; end if;
  if ids is not null then update itens set mudou_em = clock_timestamp() where id = any(ids); end if;
  return null;
end $$;
revoke execute on function public.tg_parte_mudou() from public, anon, authenticated;

do $do$
declare t text;
begin
  foreach t in array array['item_marcas','aplicacoes','item_fotos','item_marca_eans','itens_relacionados'] loop
    execute format('create or replace trigger zz_mudou_i after insert on %I referencing new table as novas for each statement execute function public.tg_parte_mudou()', t);
    execute format('create or replace trigger zz_mudou_u after update on %I referencing new table as novas old table as velhas for each statement execute function public.tg_parte_mudou()', t);
    execute format('create or replace trigger zz_mudou_d after delete on %I referencing old table as velhas for each statement execute function public.tg_parte_mudou()', t);
  end loop;
end $do$;

-- Entrega os itens que mudaram depois de (p_desde, p_id), em ordem, no formato compacto (listas em vez de nomes de campo).
-- Sem custo: a cópia fica no aparelho de quem vende.
create or replace function public.copia_itens(p_desde timestamptz default '-infinity', p_id uuid default '00000000-0000-0000-0000-000000000000', p_limite int default 500)
returns jsonb language sql stable set search_path = public as $$
  with l as (select * from itens i where (i.mudou_em, i.id) > (p_desde, p_id) order by i.mudou_em, i.id limit least(p_limite, 1000))
  select jsonb_build_object('agora', clock_timestamp(), 'total', (select count(*) from itens),
    'itens', coalesce(jsonb_agg(jsonb_build_array(l.id, l.catalogo_id, l.titulo, l.referencia, l.grupo, l.subgrupo, l.observacoes,
      l.ativo::int + l.desativado_em_estoque::int * 2 + l.controla_estoque::int * 4 + l.sem_cest::int * 8 + l.removido_catalogo::int * 16 + l.fiscal_proprio::int * 32,
      trim(l.ncm), trim(l.cest), trim(l.csosn), trim(l.cfop_estadual), l.grupo_itens_id, (select g.nome from grupos_itens g where g.id = l.grupo_itens_id),
      coalesce((select jsonb_agg(jsonb_build_array(m.id, m.marca, m.codigo, m.gtin, m.preco_venda, m.estoque_prateleira, m.estoque_excesso, m.vende::int + m.ativo::int * 2, m.ordem, m.observacao, m.codigo_interno,
          (select jsonb_agg(e.gtin) from item_marca_eans e where e.marca_id = m.id and not e.recusado))) from item_marcas m where m.item_id = l.id), '[]'),
      coalesce((select jsonb_agg(jsonb_build_array(a.montadora, a.modelo, a.ano_ini, a.ano_fim, a.obs) order by a.ordem nulls first) from aplicacoes a where a.item_id = l.id), '[]'),
      coalesce((select jsonb_agg(f.drive_id order by f.ordem) from item_fotos f where f.item_id = l.id), '[]'),
      coalesce((select jsonb_agg(case when r.a = l.id then r.b else r.a end) from itens_relacionados r where r.a = l.id or r.b = l.id), '[]'),
      l.mudou_em) order by l.mudou_em, l.id), '[]'::jsonb)) from l
$$;
revoke execute on function public.copia_itens(timestamptz, uuid, int) from public, anon;
grant execute on function public.copia_itens(timestamptz, uuid, int) to authenticated;
