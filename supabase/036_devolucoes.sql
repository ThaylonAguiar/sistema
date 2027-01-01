-- DEVOLUÇÕES, CRÉDITO/TROCA (vale) E PEÇAS PARA O FORNECEDOR (garantia, vendida errada, comprada errada)
alter table config add column if not exists dias_devolucao int not null default 7;

create table devolucoes (
  id uuid primary key default gen_random_uuid(), numero bigint generated always as identity unique, chave uuid unique,
  venda_id uuid not null references vendas(id), caixa_id uuid references caixas(id),
  cliente_id uuid references clientes(id), cliente_nome text, motivo text not null check (motivo in ('peca_errada','defeito','desistiu','outro')),
  destino text not null check (destino in ('dinheiro','credito')), forma text check (forma in ('dinheiro','pix','cartao_credito','cartao_debito')),
  valor numeric(12,2) not null check (valor >= 0), observacao text, status text not null default 'feita' check (status in ('feita','cancelada')),
  criado_por uuid default auth.uid() references auth.users(id), criado_em timestamptz not null default now(), cancelada_em timestamptz);
create index on devolucoes (venda_id); create index on devolucoes (caixa_id); create index on devolucoes (criado_em);

create table devolucao_itens (
  id uuid primary key default gen_random_uuid(), devolucao_id uuid not null references devolucoes(id) on delete cascade, venda_item_id uuid not null references venda_itens(id),
  marca_id uuid not null references item_marcas(id), descricao text not null, quantidade numeric(12,3) not null check (quantidade > 0), valor numeric(12,2) not null,
  peca text not null check (peca in ('venda','fornecedor','descarte')));
create index on devolucao_itens (devolucao_id); create index on devolucao_itens (venda_item_id);

-- crédito do cliente / troca: nasce de uma devolução, tem número e saldo, serve mesmo sem cadastro
create table vales (
  id uuid primary key default gen_random_uuid(), numero bigint generated always as identity unique, devolucao_id uuid references devolucoes(id), cliente_id uuid references clientes(id), cliente_nome text,
  valor numeric(12,2) not null check (valor > 0), saldo numeric(12,2) not null check (saldo >= 0), criado_em timestamptz not null default now());
create index on vales (cliente_id) where saldo > 0;
create table vale_usos (
  id uuid primary key default gen_random_uuid(), vale_id uuid not null references vales(id), venda_id uuid references vendas(id), valor numeric(12,2) not null, tipo text not null check (tipo in ('venda','volta','dinheiro','cancelado')),
  usuario_id uuid default auth.uid() references auth.users(id), criado_em timestamptz not null default now());
create index on vale_usos (vale_id); create index on vale_usos (venda_id);

-- cada peça que precisa ir (ou foi) para o fornecedor
create table pecas_fornecedor (
  id uuid primary key default gen_random_uuid(), numero bigint generated always as identity unique, devolucao_item_id uuid references devolucao_itens(id), marca_id uuid not null references item_marcas(id), descricao text not null,
  quantidade numeric(12,3) not null check (quantidade > 0), tipo text not null check (tipo in ('garantia','devolucao')), origem text not null default 'loja' check (origem in ('cliente','loja')),
  fornecedor_id uuid references fornecedores(id), defeito text, cliente_nome text, cliente_telefone text, nota_compra text, valor_compra numeric(12,2),
  status text not null default 'separada' check (status in ('separada','enviada','resolvida','cancelada')), enviada_em timestamptz, protocolo text,
  resultado text check (resultado in ('credito','reposicao','dinheiro','recusada')), valor_resultado numeric(12,2), resolvida_em timestamptz, observacao text,
  criado_por uuid default auth.uid() references auth.users(id), criado_em timestamptz not null default now(), atualizado_em timestamptz not null default now());
create index on pecas_fornecedor (status, fornecedor_id);

do $do$ declare t text; begin
  foreach t in array array['devolucoes','devolucao_itens','vales','vale_usos','pecas_fornecedor'] loop
    execute format('alter table %I enable row level security', t);
    execute format('create policy %I on %I for select to authenticated using (true)', t||'_leitura', t);
  end loop; end $do$;
-- só o controle com o fornecedor é editado direto pela tela; devolução e crédito só pelas funções abaixo
create policy pecas_fornecedor_escrita on pecas_fornecedor for insert to authenticated with check (true);
create policy pecas_fornecedor_muda on pecas_fornecedor for update to authenticated using (true) with check (true);

alter table notas_fiscais add column if not exists devolucao_id uuid references devolucoes(id), add column if not exists cartas jsonb not null default '[]';
create unique index notas_fiscais_uma_por_devolucao on notas_fiscais (devolucao_id, ambiente) where devolucao_id is not null and status in ('processando','autorizada','contingencia');

/* p = { chave, venda_id, motivo, destino, forma, observacao, telefone, itens:[{venda_item_id, qtd, peca, fornecedor_id, defeito}] } */
create or replace function public.registrar_devolucao(p jsonb) returns jsonb language plpgsql security definer set search_path = public as $$
declare v vendas%rowtype; v_caixa uuid; v_dias int; d devolucoes%rowtype; it jsonb; vi venda_itens%rowtype; v_ja numeric; v_q numeric; f numeric; v_val numeric; v_tot numeric := 0; v_di uuid; v_vale vales%rowtype; v_tel text; v_pode boolean;
begin
  if not exists (select 1 from perfis where usuario_id = auth.uid() and ativo) then raise exception 'SEM_ACESSO'; end if;
  v_pode := exists (select 1 from perfis where usuario_id = auth.uid() and ativo and (papel = 'gerente' or pode_aprovar));
  if nullif(p->>'chave','') is not null then
    select * into d from devolucoes where chave = (p->>'chave')::uuid;
    if found then return jsonb_build_object('id', d.id, 'numero', d.numero, 'valor', d.valor, 'vale', (select to_jsonb(x) from vales x where x.devolucao_id = d.id)); end if;
  end if;
  select id into v_caixa from caixas where status = 'aberto' for share;
  if v_caixa is null then raise exception 'CAIXA_FECHADO'; end if;
  select * into v from vendas where id = (p->>'venda_id')::uuid for update;
  if v.id is null or v.status <> 'finalizada' then raise exception 'VENDA_NAO_FINALIZADA'; end if;
  select dias_devolucao into v_dias from config limit 1;
  if v.finalizada_em < now() - make_interval(days => v_dias) and not v_pode then raise exception 'FORA_DO_PRAZO'; end if;
  if jsonb_array_length(coalesce(p->'itens','[]')) = 0 then raise exception 'SEM_ITENS'; end if;
  if p->>'destino' = 'dinheiro' and nullif(p->>'forma','') is null then raise exception 'FALTA_FORMA'; end if;
  if p->>'destino' = 'dinheiro' and not v_pode and exists (select 1 from venda_pagamentos where venda_id = v.id and forma = 'credito_cliente') then raise exception 'PAGA_COM_CREDITO'; end if;
  insert into devolucoes (chave, venda_id, caixa_id, cliente_id, cliente_nome, motivo, destino, forma, valor, observacao)
    values (nullif(p->>'chave','')::uuid, v.id, v_caixa, v.cliente_id, coalesce(nullif(p->>'cliente_nome',''), v.cliente_nome), p->>'motivo', p->>'destino', case when p->>'destino' = 'dinheiro' then p->>'forma' end, 0, nullif(p->>'observacao','')) returning * into d;
  select telefone into v_tel from clientes where id = v.cliente_id;
  f := case when v.subtotal > 0 then v.total / v.subtotal else 1 end;   -- desconto geral e valor adicional entram na proporção
  for it in select * from jsonb_array_elements(p->'itens') loop
    select * into vi from venda_itens where id = (it->>'venda_item_id')::uuid and venda_id = v.id;
    if vi.id is null then raise exception 'ITEM_INVALIDO'; end if;
    v_q := (it->>'qtd')::numeric;
    select coalesce(sum(x.quantidade), 0) into v_ja from devolucao_itens x join devolucoes y on y.id = x.devolucao_id and y.status = 'feita' where x.venda_item_id = vi.id;
    if v_q <= 0 or v_ja + v_q > vi.quantidade then raise exception 'QUANTIDADE_MAIOR'; end if;
    v_val := round(vi.total * f * (v_ja + v_q) / vi.quantidade, 2) - round(vi.total * f * v_ja / vi.quantidade, 2);   -- devolvendo tudo, a soma bate no centavo
    insert into devolucao_itens (devolucao_id, venda_item_id, marca_id, descricao, quantidade, valor, peca) values (d.id, vi.id, vi.marca_id, vi.descricao, v_q, v_val, it->>'peca') returning id into v_di;
    v_tot := v_tot + v_val;
    if it->>'peca' = 'venda' then insert into movimentos_estoque (marca_id, tipo, quantidade, venda_id, observacao) values (vi.marca_id, 'devolucao_cliente', v_q, v.id, 'Devolução nº ' || d.numero);
    elsif it->>'peca' = 'fornecedor' then
      insert into pecas_fornecedor (devolucao_item_id, marca_id, descricao, quantidade, tipo, origem, fornecedor_id, defeito, cliente_nome, cliente_telefone)
        values (v_di, vi.marca_id, vi.descricao, v_q, case when p->>'motivo' = 'defeito' then 'garantia' else 'devolucao' end, 'cliente', nullif(it->>'fornecedor_id','')::uuid, nullif(it->>'defeito',''), d.cliente_nome, coalesce(nullif(p->>'telefone',''), v_tel));
    end if;
  end loop;
  -- arredondamento entre itens: devolvendo a venda inteira, nunca passa do que foi pago
  v_tot := least(v_tot, v.total - (select coalesce(sum(valor), 0) from devolucoes where venda_id = v.id and status = 'feita' and id <> d.id));
  update devolucoes set valor = v_tot where id = d.id;
  if p->>'destino' = 'credito' then
    if v_tot > 0 then insert into vales (devolucao_id, cliente_id, cliente_nome, valor, saldo) values (d.id, v.cliente_id, d.cliente_nome, v_tot, v_tot) returning * into v_vale; end if;
  elsif p->>'forma' = 'dinheiro' and v_tot > 0 then
    insert into caixa_movimentos (caixa_id, tipo, valor, motivo) values (v_caixa, 'saida', v_tot, 'Devolução nº ' || d.numero || ' (venda nº ' || v.numero || ')');
  end if;
  return jsonb_build_object('id', d.id, 'numero', d.numero, 'valor', v_tot, 'vale', case when v_vale.id is null then null else to_jsonb(v_vale) end);
end $$;

create or replace function public.cancelar_devolucao(p_id uuid) returns void language plpgsql security definer set search_path = public as $$
declare d devolucoes%rowtype; va vales%rowtype;
begin
  if not eh_gerente() then raise exception 'SO_GERENTE'; end if;
  select * into d from devolucoes where id = p_id for update;
  if d.id is null or d.status <> 'feita' then raise exception 'JA_CANCELADA'; end if;
  if not exists (select 1 from caixas where id = d.caixa_id and status = 'aberto') then raise exception 'CAIXA_JA_FECHADO'; end if;
  if exists (select 1 from notas_fiscais where devolucao_id = p_id and status in ('processando','autorizada','contingencia')) then raise exception 'TEM_NOTA'; end if;
  if exists (select 1 from pecas_fornecedor p join devolucao_itens i on i.id = p.devolucao_item_id where i.devolucao_id = p_id and p.status in ('enviada','resolvida')) then raise exception 'PECA_ENVIADA'; end if;
  select * into va from vales where devolucao_id = p_id for update;
  if va.id is not null and va.saldo <> va.valor then raise exception 'CREDITO_USADO'; end if;
  if va.id is not null then update vales set saldo = 0 where id = va.id; insert into vale_usos (vale_id, valor, tipo) values (va.id, va.valor, 'cancelado'); end if;
  update pecas_fornecedor p set status = 'cancelada', atualizado_em = now() from devolucao_itens i where i.id = p.devolucao_item_id and i.devolucao_id = p_id;
  insert into movimentos_estoque (marca_id, tipo, quantidade, venda_id, observacao) select marca_id, 'ajuste', -quantidade, d.venda_id, 'Devolução nº ' || d.numero || ' cancelada' from devolucao_itens where devolucao_id = p_id and peca = 'venda';
  if d.destino = 'dinheiro' and d.forma = 'dinheiro' and d.valor > 0 then insert into caixa_movimentos (caixa_id, tipo, valor, motivo) values (d.caixa_id, 'entrada', d.valor, 'Devolução nº ' || d.numero || ' cancelada'); end if;
  update devolucoes set status = 'cancelada', cancelada_em = now() where id = p_id;
end $$;

-- crédito vira dinheiro: só gerente
create or replace function public.vale_em_dinheiro(p_vale uuid) returns numeric language plpgsql security definer set search_path = public as $$
declare va vales%rowtype; v_caixa uuid;
begin
  if not eh_gerente() then raise exception 'SO_GERENTE'; end if;
  select id into v_caixa from caixas where status = 'aberto'; if v_caixa is null then raise exception 'CAIXA_FECHADO'; end if;
  select * into va from vales where id = p_vale for update; if va.id is null or va.saldo <= 0 then raise exception 'SEM_SALDO'; end if;
  update vales set saldo = 0 where id = va.id; insert into vale_usos (vale_id, valor, tipo) values (va.id, va.saldo, 'dinheiro');
  insert into caixa_movimentos (caixa_id, tipo, valor, motivo) values (v_caixa, 'saida', va.saldo, 'Crédito nº ' || va.numero || ' pago em dinheiro');
  return va.saldo;
end $$;

-- gasta o crédito ao gravar o pagamento da venda (qualquer caminho de gravação passa por aqui)
alter table venda_pagamentos add column if not exists vale_id uuid references vales(id);
create or replace function public.tg_usa_vale() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.forma = 'credito_cliente' then
    if new.vale_id is null or new.valor <= 0 then raise exception 'CREDITO_INVALIDO'; end if;
    -- crédito não vira troco: só cobre até o total da venda
    if new.valor + (select coalesce(sum(valor), 0) from venda_pagamentos where venda_id = new.venda_id and forma = 'credito_cliente') > (select total from vendas where id = new.venda_id) then raise exception 'CREDITO_MAIOR'; end if;
    update vales set saldo = saldo - new.valor where id = new.vale_id and saldo >= new.valor;
    if not found then raise exception 'CREDITO_INSUFICIENTE'; end if;
    insert into vale_usos (vale_id, venda_id, valor, tipo) values (new.vale_id, new.venda_id, new.valor, 'venda');
  else new.vale_id := null; end if;
  return new;
end $$;
create trigger usa_vale before insert on venda_pagamentos for each row execute function public.tg_usa_vale();

-- venda cancelada devolve o crédito usado
create or replace function public.tg_volta_vale() returns trigger language plpgsql security definer set search_path = public as $$
declare r record;
begin
  if new.status = 'cancelada' and old.status <> 'cancelada' then
    for r in select vale_id, sum(valor) v from venda_pagamentos where venda_id = new.id and vale_id is not null group by 1 loop
      update vales set saldo = saldo + r.v where id = r.vale_id; insert into vale_usos (vale_id, venda_id, valor, tipo) values (r.vale_id, new.id, r.v, 'volta');
    end loop;
  end if; return new;
end $$;
create trigger volta_vale after update of status on vendas for each row execute function public.tg_volta_vale();

-- saldo no cadastro do cliente = soma dos créditos dele
create or replace function public.tg_saldo_cliente() returns trigger language plpgsql security definer set search_path = public as $$
begin if new.cliente_id is not null then update clientes set saldo_credito = (select coalesce(sum(saldo), 0) from vales where cliente_id = new.cliente_id) where id = new.cliente_id; end if; return new; end $$;
create trigger saldo_cliente after insert or update on vales for each row execute function public.tg_saldo_cliente();

do $do$
declare f text; g text; fn text;
begin
  select pg_get_functiondef(oid) into f from pg_proc where pronamespace = 'public'::regnamespace and proname = 'finalizar_venda';
  g := replace(f, 'insert into venda_pagamentos (venda_id, forma, valor, troco)', 'insert into venda_pagamentos (venda_id, vale_id, forma, valor, troco)');
  g := replace(g, $a$values (v_id, pg->>'forma', (pg->>'valor')::numeric,$a$, $a$values (v_id, nullif(pg->>'vale_id','')::uuid, pg->>'forma', (pg->>'valor')::numeric,$a$);
  if g not like '%pg->>''vale_id''%' or g not like '%(venda_id, vale_id, forma%' then raise exception 'finalizar'; end if; execute g;
  select pg_get_functiondef(oid) into f from pg_proc where pronamespace = 'public'::regnamespace and proname = 'cancelar_venda';
  g := replace(f, $a$  insert into movimentos_estoque$a$, $a$  if exists (select 1 from devolucoes where venda_id = p_venda and status = 'feita') then raise exception 'TEM_DEVOLUCAO'; end if;
  insert into movimentos_estoque$a$);
  if g = f then raise exception 'cancelar'; end if; execute g;
  select pg_get_functiondef(oid) into f from pg_proc where pronamespace = 'public'::regnamespace and proname = 'resumo_caixa';
  g := replace(f, $a$    'troco_inicial',$a$, $a$    'devolucoes', (select coalesce(sum(valor),0) from devolucoes where caixa_id = p_caixa and status = 'feita'),
    'estornos', (select coalesce(jsonb_object_agg(forma, v), '{}'::jsonb) from (select forma, sum(valor) v from devolucoes where caixa_id = p_caixa and status = 'feita' and destino = 'dinheiro' group by forma) e),
    'troco_inicial',$a$);
  if g = f then raise exception 'resumo'; end if; execute g;
  foreach fn in array array['registrar_devolucao(jsonb)','cancelar_devolucao(uuid)','vale_em_dinheiro(uuid)'] loop
    execute 'revoke execute on function public.'||fn||' from public, anon'; execute 'grant execute on function public.'||fn||' to authenticated';
  end loop;
  foreach fn in array array['tg_usa_vale()','tg_volta_vale()','tg_saldo_cliente()'] loop execute 'revoke execute on function public.'||fn||' from public, anon, authenticated'; end loop;
end $do$;
