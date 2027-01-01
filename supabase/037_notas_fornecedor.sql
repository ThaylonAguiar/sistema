-- NOTA DE DEVOLUÇÃO / GARANTIA DA LOJA PARA O FORNECEDOR (aplicada em 01/01/2027)
alter table fornecedores add column if not exists nome_fantasia text, add column if not exists inscricao_estadual text, add column if not exists indicador_ie smallint not null default 1, add column if not exists simples boolean,
  add column if not exists logradouro text, add column if not exists numero text, add column if not exists complemento text, add column if not exists bairro text, add column if not exists municipio text, add column if not exists codigo_municipio text,
  add column if not exists uf text, add column if not exists cep text, add column if not exists email text, add column if not exists contato text;

-- dados = { operacao, motivo, compra:{chave,numero,serie,data,itens}, itens:[...], transporte, obs }
create table notas_fornecedor (
  id uuid primary key default gen_random_uuid(), numero bigint generated always as identity unique, fornecedor_id uuid references fornecedores(id),
  status text not null default 'rascunho' check (status in ('rascunho','emitida','resolvida','excluida')), dados jsonb not null, valor numeric(12,2) not null default 0,
  previa_em timestamptz, pecas uuid[] not null default '{}', protocolo text, resultado text check (resultado in ('credito','reposicao','dinheiro','recusada')), valor_resultado numeric(12,2), resolvida_em timestamptz, observacao text,
  criado_por uuid default auth.uid() references auth.users(id), criado_em timestamptz not null default now(), atualizado_em timestamptz not null default now());
create index on notas_fornecedor (status); create index on notas_fornecedor (fornecedor_id);
alter table notas_fornecedor enable row level security;
create policy notas_fornecedor_leitura on notas_fornecedor for select to authenticated using (true);
create policy notas_fornecedor_inclui on notas_fornecedor for insert to authenticated with check (status = 'rascunho');
create policy notas_fornecedor_muda on notas_fornecedor for update to authenticated using (true) with check (true);

alter table notas_fiscais add column if not exists nota_fornecedor_id uuid references notas_fornecedor(id);
create unique index notas_fiscais_uma_por_nota_fornecedor on notas_fiscais (nota_fornecedor_id, ambiente) where nota_fornecedor_id is not null and status in ('processando','autorizada','contingencia');

-- com nota enviada, o conteúdo não muda mais; emitida/rascunho só muda pela situação da nota fiscal
create or replace function public.tg_nota_forn_trava() returns trigger language plpgsql set search_path = public as $$
declare viva boolean := exists (select 1 from notas_fiscais where nota_fornecedor_id = old.id and status in ('processando','autorizada','contingencia'));
begin
  if viva and (new.dados is distinct from old.dados or new.fornecedor_id is distinct from old.fornecedor_id or new.valor is distinct from old.valor or new.pecas is distinct from old.pecas) then raise exception 'NOTA_JA_EMITIDA'; end if;
  if viva and new.status in ('rascunho','excluida') then raise exception 'NOTA_JA_EMITIDA'; end if;
  if not viva and new.status in ('emitida','resolvida') then raise exception 'SEM_NOTA'; end if;
  new.atualizado_em := now(); return new;
end $$;
create trigger nota_forn_trava before update on notas_fornecedor for each row execute function public.tg_nota_forn_trava();

create or replace function public.tg_nota_forn_situacao() returns trigger language plpgsql security definer set search_path = public as $$
declare p uuid[];
begin
  if new.nota_fornecedor_id is null then return new; end if;
  if new.status in ('autorizada','contingencia') then
    update notas_fornecedor set status = 'emitida' where id = new.nota_fornecedor_id and status = 'rascunho' returning pecas into p;
    if p is not null then update pecas_fornecedor set status = 'enviada', enviada_em = now(), atualizado_em = now() where id = any(p) and status = 'separada'; end if;
  elsif new.status in ('cancelada','denegada') then
    update notas_fornecedor set status = 'rascunho', previa_em = null, resultado = null, valor_resultado = null, resolvida_em = null where id = new.nota_fornecedor_id and status in ('emitida','resolvida') returning pecas into p;
    if p is not null then update pecas_fornecedor set status = 'separada', enviada_em = null, atualizado_em = now() where id = any(p) and status = 'enviada'; end if;
  end if; return new;
end $$;
create trigger nota_forn_situacao after insert or update of status on notas_fiscais for each row execute function public.tg_nota_forn_situacao();
revoke execute on function public.tg_nota_forn_situacao() from public, anon, authenticated; revoke execute on function public.tg_nota_forn_trava() from public, anon;
