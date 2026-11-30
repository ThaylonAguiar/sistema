-- =====================================================================
-- 002 · Ajustes para o catálogo virar o cadastro do sistema
-- Rodar depois do 001_estrutura.sql.
-- =====================================================================

-- Item: campos que o catálogo já tem
alter table itens add column endereco             text;      -- localização na loja (campo ENDEREÇO do catálogo)
alter table itens add column descricao_original   text;      -- texto completo do catálogo, guardado como veio
alter table itens add column desativado_em_estoque boolean not null default false;  -- "DESATIVADO · EM ESTOQUE"

-- Aplicação: guarda a linha original também (nada se perde na conversão)
alter table aplicacoes add column texto_original text;
alter table aplicacoes add column ordem int;

-- Marca do item: o código pode faltar (catálogo tem EAN de marca sem código listado)
alter table item_marcas alter column codigo drop not null;
alter table item_marcas drop constraint item_marcas_item_id_marca_codigo_key;
create unique index item_marcas_unq on item_marcas (item_id, marca, coalesce(upper(codigo), ''));
alter table item_marcas add column ordem int;

-- ---------------------------------------------------------------------
-- MARCAS TRABALHADAS (cadastro de marcas)
--  tipo 'fabricante' = marca que pode ser vendida (TECFIL, VOX, BOSCH...)
--  tipo 'referencia' = só código de referência (ORIGINAL, montadoras...): aparece na ficha, não vende
--  trabalhada = a loja trabalha com essa marca
-- ---------------------------------------------------------------------
create table marcas (
  nome        text primary key,
  tipo        text not null default 'fabricante' check (tipo in ('fabricante','referencia')),
  trabalhada  boolean not null default true,
  observacao  text
);

-- ---------------------------------------------------------------------
-- FOTOS (continuam no Google Drive; aqui fica só o ID do arquivo)
-- ---------------------------------------------------------------------
create table item_fotos (
  id        uuid primary key default gen_random_uuid(),
  item_id   uuid not null references itens(id) on delete cascade,
  drive_id  text not null,
  ordem     int  not null default 0,
  unique (item_id, drive_id)
);
create index item_fotos_item_idx on item_fotos (item_id, ordem);

-- ---------------------------------------------------------------------
-- PRODUTOS RELACIONADOS (pares) e GRUPOS DE ITENS
-- ---------------------------------------------------------------------
create table itens_relacionados (
  a uuid not null references itens(id) on delete cascade,
  b uuid not null references itens(id) on delete cascade,
  primary key (a, b),
  check (a < b)
);

create table grupos_itens (
  id          uuid primary key default gen_random_uuid(),
  catalogo_id text unique,
  nome        text not null,
  referencia  text
);
alter table itens add column grupo_itens_id uuid references grupos_itens(id) on delete set null;

-- Segurança (mesmo padrão do 001)
do $$
declare t text;
begin
  foreach t in array array['marcas','item_fotos','itens_relacionados','grupos_itens'] loop
    execute format('alter table %I enable row level security', t);
    execute format('create policy "%s_leitura" on %I for select to authenticated using (true)', t, t);
    execute format('create policy "%s_escrita" on %I for all to authenticated using (true) with check (true)', t, t);
  end loop;
end $$;

-- Busca rápida por código de qualquer marca, referência e título (tela estilo Kaizen)
create extension if not exists pg_trgm with schema extensions;
create index item_marcas_codigo_trgm on item_marcas using gin (upper(codigo) extensions.gin_trgm_ops);
create index itens_referencia_trgm   on itens       using gin (upper(referencia) extensions.gin_trgm_ops);
create index itens_titulo_trgm       on itens       using gin (upper(titulo) extensions.gin_trgm_ops);
