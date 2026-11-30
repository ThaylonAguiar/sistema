-- =====================================================================
-- Sistema da loja · Menor Preço Auto Peças
-- 001 · Estrutura do banco (Supabase / Postgres)
--
-- Como rodar: Supabase → SQL Editor → New query → colar tudo → Run.
-- Pode rodar numa base vazia. Não emite nada, não toca no catálogo atual.
-- =====================================================================


-- ---------------------------------------------------------------------
-- CONFIGURAÇÃO GERAL (uma linha só)
-- ---------------------------------------------------------------------
create table config (
  id                  boolean primary key default true check (id),  -- garante linha única
  -- Controle de estoque GERAL. Desligado = o sistema vende sem mexer em saldo.
  controla_estoque    boolean not null default false,
  -- Fiscal
  ambiente_fiscal     text    not null default 'homologacao'
                      check (ambiente_fiscal in ('homologacao','producao')),
  serie_nfce          int     not null default 1,
  serie_nfe           int     not null default 1,
  -- Emitente (preenchido depois, com o contador)
  cnpj                text,
  razao_social        text,
  nome_fantasia       text,
  inscricao_estadual  text,
  crt                 smallint not null default 1,   -- 1 = Simples Nacional
  logradouro          text,
  numero              text,
  bairro              text,
  municipio           text default 'Cidade Ocidental',
  codigo_municipio    text,                          -- código IBGE, confirmar
  uf                  char(2) default 'GO',
  cep                 text,
  telefone            text,
  atualizado_em       timestamptz not null default now()
);
insert into config default values;

-- ---------------------------------------------------------------------
-- USUÁRIOS E PERFIS (login pelo Supabase Auth)
-- ---------------------------------------------------------------------
create table perfis (
  usuario_id        uuid primary key references auth.users(id) on delete cascade,
  nome              text not null,
  papel             text not null default 'vendedor'
                    check (papel in ('gerente','vendedor')),
  limite_desconto   numeric(5,2) not null default 10,   -- % máximo sem aprovação
  pode_aprovar      boolean not null default false,     -- desconto acima do limite, devolução fora do prazo, crédito → dinheiro
  ativo             boolean not null default true,
  criado_em         timestamptz not null default now()
);

create or replace function eh_gerente() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from perfis
                 where usuario_id = auth.uid() and ativo and papel = 'gerente');
$$;

-- ---------------------------------------------------------------------
-- ITEM PRINCIPAL (main item)
-- Tudo que é fiscal fica AQUI. Corrigiu o NCM no item → vale para todas as marcas.
-- ---------------------------------------------------------------------
create table itens (
  id                 uuid primary key default gen_random_uuid(),
  catalogo_id        text unique,          -- ID do item no catálogo atual (para migrar e sincronizar)
  referencia         text not null,        -- ex.: LB55, PSL340
  titulo             text not null,        -- ex.: FILTRO OLEO FIAT PALIO/SIENA/STRADA FIRE 1.0 1.3
  grupo              text,
  subgrupo           text,
  observacoes        text,
  -- Fiscal (no item, nunca na marca)
  ncm                char(8)  check (ncm  ~ '^[0-9]{8}$'),
  cest               char(7)  check (cest ~ '^[0-9]{7}$'),   -- só para itens com ST
  csosn              char(3)  check (csosn in ('101','102','103','201','202','203','300','400','500','900')),
  cfop_estadual      char(4)  check (cfop_estadual   ~ '^5[0-9]{3}$'),  -- ex.: 5102 ou 5405 (com ST)
  cfop_interestadual char(4)  check (cfop_interestadual ~ '^6[0-9]{3}$'),
  origem             smallint not null default 0 check (origem between 0 and 8),
  unidade            text     not null default 'UN',
  -- Estoque
  controla_estoque   boolean  not null default true,   -- individual: false = fora da contagem (lâmpada, fusível...)
  estoque_min        numeric(12,3),
  estoque_max        numeric(12,3),
  ativo              boolean  not null default true,
  criado_em          timestamptz not null default now(),
  atualizado_em      timestamptz not null default now()
);
create index itens_referencia_idx on itens (upper(referencia));
create index itens_titulo_idx     on itens using gin (to_tsvector('simple', titulo));

-- Aplicações (montadora / modelo / anos), vindas do catálogo
create table aplicacoes (
  id         uuid primary key default gen_random_uuid(),
  item_id    uuid not null references itens(id) on delete cascade,
  montadora  text not null,
  modelo     text not null,
  ano_ini    text,           -- texto para aceitar "96", "2022", "..."
  ano_fim    text,
  obs        text
);
create index aplicacoes_item_idx on aplicacoes (item_id);

-- ---------------------------------------------------------------------
-- FORNECEDORES / DISTRIBUIDORES
-- ---------------------------------------------------------------------
create table fornecedores (
  id         uuid primary key default gen_random_uuid(),
  cnpj       text unique,
  nome       text not null,
  telefone   text,
  prazo_dias int,
  observacoes text,
  ativo      boolean not null default true
);

-- ---------------------------------------------------------------------
-- MARCAS DO ITEM (sub item) — é o que vai para o carrinho e para a nota.
-- Só o GTIN é "fiscal" aqui; o resto do fiscal vem do item.
-- ---------------------------------------------------------------------
create table item_marcas (
  id                  uuid primary key default gen_random_uuid(),
  item_id             uuid not null references itens(id) on delete cascade,
  marca               text not null,          -- TECFIL, VOX, BOSCH...
  codigo              text not null,          -- PSL340, LB55, 0986B00015...
  gtin                text check (gtin is null or gtin ~ '^[0-9]{8}$|^[0-9]{12,14}$'),
  preco_venda         numeric(12,2),
  custo               numeric(12,4),          -- virá da entrada por XML
  fornecedor_id       uuid references fornecedores(id),
  estoque_prateleira  numeric(12,3) not null default 0,
  estoque_excesso     numeric(12,3) not null default 0,   -- sobre-estoque, fora da prateleira
  observacao          text,
  vende               boolean not null default true,   -- false = só código de referência (aparece, não vende)
  ativo               boolean not null default true,
  criado_em           timestamptz not null default now(),
  atualizado_em       timestamptz not null default now(),
  unique (item_id, marca, codigo)
);
create index item_marcas_item_idx   on item_marcas (item_id);
create index item_marcas_codigo_idx on item_marcas (upper(codigo));
create index item_marcas_gtin_idx   on item_marcas (gtin);

-- O estoque desse item conta? (geral E individual ligados)
create or replace function estoque_ativo(p_item uuid) returns boolean
language sql stable set search_path = public as $$
  select (select controla_estoque from config)
     and coalesce((select controla_estoque from itens where id = p_item), false);
$$;

-- Visão de estoque por item: total, sobre-estoque e abaixo do mínimo
create or replace view vw_estoque_itens with (security_invoker = true) as
select
  i.id                                   as item_id,
  i.referencia,
  i.titulo,
  estoque_ativo(i.id)                    as conta_estoque,
  coalesce(sum(m.estoque_prateleira),0)  as prateleira,
  coalesce(sum(m.estoque_excesso),0)     as excesso,
  coalesce(sum(m.estoque_prateleira + m.estoque_excesso),0) as total,
  i.estoque_min,
  i.estoque_max,
  (coalesce(sum(m.estoque_excesso),0) > 0
     or (i.estoque_max is not null
         and coalesce(sum(m.estoque_prateleira + m.estoque_excesso),0) > i.estoque_max)) as sobre_estoque,
  (i.estoque_min is not null
     and coalesce(sum(m.estoque_prateleira + m.estoque_excesso),0) < i.estoque_min)    as abaixo_minimo
from itens i
left join item_marcas m on m.item_id = i.id and m.ativo
where i.ativo
group by i.id;

-- ---------------------------------------------------------------------
-- MOVIMENTOS DE ESTOQUE (histórico de tudo)
-- Sempre registra; só mexe no saldo se o controle estiver ativo para o item.
-- ---------------------------------------------------------------------
create table movimentos_estoque (
  id            bigint generated always as identity primary key,
  marca_id      uuid not null references item_marcas(id),
  tipo          text not null check (tipo in ('venda','cancelamento_venda','entrada_xml','ajuste','inventario','devolucao_cliente','devolucao_fornecedor','transferencia')),
  local         text not null default 'prateleira' check (local in ('prateleira','excesso')),
  quantidade    numeric(12,3) not null,   -- positivo entra, negativo sai
  afetou_saldo  boolean not null default false,
  venda_id      uuid,
  observacao    text,
  usuario_id    uuid default auth.uid(),
  criado_em     timestamptz not null default now()
);
create index movimentos_marca_idx on movimentos_estoque (marca_id, criado_em desc);

create or replace function aplicar_movimento() returns trigger
language plpgsql set search_path = public as $$
declare v_item uuid;
begin
  select item_id into v_item from item_marcas where id = new.marca_id;
  if estoque_ativo(v_item) then
    if new.local = 'prateleira' then
      update item_marcas set estoque_prateleira = estoque_prateleira + new.quantidade,
                             atualizado_em = now() where id = new.marca_id;
    else
      update item_marcas set estoque_excesso = estoque_excesso + new.quantidade,
                             atualizado_em = now() where id = new.marca_id;
    end if;
    new.afetou_saldo := true;
  end if;
  return new;
end $$;
create trigger trg_aplicar_movimento before insert on movimentos_estoque
  for each row execute function aplicar_movimento();

-- ---------------------------------------------------------------------
-- CLIENTES
-- ---------------------------------------------------------------------
create table clientes (
  id                uuid primary key default gen_random_uuid(),
  tipo_pessoa       char(1) not null default 'F' check (tipo_pessoa in ('F','J')),
  cpf_cnpj          text unique,
  nome              text not null,
  inscricao_estadual text,
  indicador_ie      smallint not null default 9 check (indicador_ie in (1,2,9)),  -- 1 contribuinte, 2 isento, 9 não contribuinte
  logradouro        text, numero text, complemento text, bairro text,
  municipio         text, codigo_municipio text, uf char(2), cep text,
  telefone          text,
  email             text,
  tipo              text default 'balcao' check (tipo in ('balcao','oficina','empresa')),
  saldo_credito     numeric(12,2) not null default 0,
  observacoes       text,
  ativo             boolean not null default true,
  criado_em         timestamptz not null default now()
);

-- ---------------------------------------------------------------------
-- VENDAS
-- ---------------------------------------------------------------------
create table vendas (
  id                  uuid primary key default gen_random_uuid(),
  numero              bigint generated always as identity unique,
  cliente_id          uuid references clientes(id),
  vendedor_id         uuid default auth.uid() references auth.users(id),
  documento           text not null default 'nfce' check (documento in ('nfce','nfe','sem_nota')),
  status              text not null default 'aberta' check (status in ('aberta','finalizada','cancelada')),
  subtotal            numeric(12,2) not null default 0,
  desconto            numeric(12,2) not null default 0,
  total               numeric(12,2) not null default 0,
  desconto_aprovado_por uuid references auth.users(id),
  observacoes         text,
  criado_em           timestamptz not null default now(),
  finalizada_em       timestamptz
);

-- Itens da venda: guarda uma CÓPIA dos dados fiscais do momento da venda
-- (se o NCM do item mudar depois, a nota antiga continua certa).
create table venda_itens (
  id             uuid primary key default gen_random_uuid(),
  venda_id       uuid not null references vendas(id) on delete cascade,
  marca_id       uuid not null references item_marcas(id),
  descricao      text not null,            -- título do item + marca/código
  quantidade     numeric(12,3) not null check (quantidade > 0),
  preco_unitario numeric(12,2) not null,
  desconto       numeric(12,2) not null default 0,
  total          numeric(12,2) not null,
  ncm text, cest text, csosn text, cfop text, origem smallint, unidade text, gtin text
);
create index venda_itens_venda_idx on venda_itens (venda_id);

create table venda_pagamentos (
  id        uuid primary key default gen_random_uuid(),
  venda_id  uuid not null references vendas(id) on delete cascade,
  forma     text not null check (forma in ('dinheiro','pix','cartao_credito','cartao_debito','credito_cliente')),
  valor     numeric(12,2) not null check (valor > 0),
  troco     numeric(12,2) not null default 0
);

-- ---------------------------------------------------------------------
-- NOTAS FISCAIS (NFC-e 65 / NF-e 55) — controle do que foi enviado ao emissor
-- ---------------------------------------------------------------------
create table notas_fiscais (
  id             uuid primary key default gen_random_uuid(),
  venda_id       uuid references vendas(id),
  modelo         smallint not null check (modelo in (55,65)),
  ambiente       text not null check (ambiente in ('homologacao','producao')),
  serie          int,
  numero         int,
  status         text not null default 'processando'
                 check (status in ('processando','autorizada','rejeitada','cancelada','denegada','erro')),
  chave          char(44) unique,
  protocolo      text,
  ref_emissor    text unique,          -- referência usada na API do emissor
  mensagem_sefaz text,
  url_xml        text,
  url_danfe      text,
  enviado        jsonb,                -- o que mandamos
  resposta       jsonb,                -- o que voltou
  criado_em      timestamptz not null default now(),
  atualizado_em  timestamptz not null default now()
);
create index notas_venda_idx on notas_fiscais (venda_id);

-- ---------------------------------------------------------------------
-- SEGURANÇA (RLS): só quem fez login usa o sistema.
-- Config e perfis: só gerente altera. Custo escondido do vendedor: etapa 2.
-- ---------------------------------------------------------------------
do $$
declare t text;
begin
  foreach t in array array['config','perfis','itens','aplicacoes','fornecedores','item_marcas',
                           'movimentos_estoque','clientes','vendas','venda_itens',
                           'venda_pagamentos','notas_fiscais']
  loop
    execute format('alter table %I enable row level security', t);
    execute format('create policy "%s_leitura" on %I for select to authenticated using (true)', t, t);
  end loop;

  foreach t in array array['itens','aplicacoes','fornecedores','item_marcas','movimentos_estoque',
                           'clientes','vendas','venda_itens','venda_pagamentos']
  loop
    execute format('create policy "%s_escrita" on %I for all to authenticated using (true) with check (true)', t, t);
  end loop;
end $$;

create policy "config_gerente" on config for update to authenticated
  using (eh_gerente()) with check (eh_gerente());
create policy "perfis_gerente" on perfis for all to authenticated
  using (eh_gerente()) with check (eh_gerente());
-- notas_fiscais: só o servidor (Edge Function com service role) grava.
