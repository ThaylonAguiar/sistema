-- 029_regras_fiscais_venda (31/12/2026): CEST exigido pelo NCM, CPF na nota, CNPJ só em NF-e, CFOP pela operação (loja só vende no balcão)
alter table itens add column if not exists sem_cest boolean not null default false;          -- nenhum CEST do NCM descreve a peça
alter table perfis_titulo add column if not exists sem_cest boolean not null default false;
alter table vendas add column if not exists cpf_nota text;
alter table vendas add column if not exists consumidor_final boolean not null default true;
comment on column config.tp_regime_ibscbs is 'NT 2026.005: null = a definir; 0 = Simples comum (NÃO enviar a tag tpRegimeIBSCBS); 1 = optou pelo regime regular';

create or replace function public.cest_prefixos() returns jsonb language sql stable set search_path = public as $$
  select coalesce(jsonb_agg(distinct ncm), '[]'::jsonb) from cest_ncm
$$;
revoke execute on function public.cest_prefixos() from anon, public;
grant execute on function public.cest_prefixos() to authenticated;

create or replace function public.aplicar_perfis_titulo() returns integer language plpgsql set search_path = public as $$
declare n int; c record;
begin
  select * into c from config limit 1;
  with base as (
    select i.id, p.ncm, p.cest, p.sem_cest, p.origem, p.unidade, coalesce(p.csosn, c.csosn_padrao) csosn
    from itens i join perfis_titulo p on p.tipo = public.tipo_titulo(i.titulo)
    where not i.fiscal_proprio),
  alvo as (
    select b.*, case when b.csosn in ('201','202','203','500') then c.cfop_st_dentro else c.cfop_sem_st_dentro end cfop_d,
                case when b.csosn in ('201','202','203','500') then c.cfop_st_fora else c.cfop_sem_st_fora end cfop_f
    from base b)
  update itens i set ncm = a.ncm, cest = a.cest, sem_cest = a.sem_cest, origem = a.origem, unidade = a.unidade, csosn = a.csosn,
         cfop_estadual = a.cfop_d, cfop_interestadual = a.cfop_f, atualizado_em = now()
  from alvo a where a.id = i.id
    and (i.ncm is distinct from a.ncm or i.cest is distinct from a.cest or i.sem_cest is distinct from a.sem_cest or i.origem is distinct from a.origem
      or i.unidade is distinct from a.unidade or i.csosn is distinct from a.csosn
      or i.cfop_estadual is distinct from a.cfop_d or i.cfop_interestadual is distinct from a.cfop_f);
  get diagnostics n = row_count;
  return n;
end $$;

create or replace function public.finalizar_venda(p jsonb) returns table(venda_id uuid, numero bigint)
language plpgsql set search_path = public as $$
declare
  v_caixa uuid; v_id uuid; v_num bigint; v_sub numeric := 0; v_total numeric; v_pago numeric := 0;
  v_desc numeric := coalesce((p->>'desconto')::numeric, 0); v_acr numeric := coalesce((p->>'acrescimo')::numeric, 0);
  it jsonb; pg jsonb; v_m record; v_troco numeric; v_orc uuid := nullif(p->>'orcamento_id','')::uuid;
  v_doc text := coalesce(p->>'documento','nfce'); v_cli clientes%rowtype; c config%rowtype;
  v_cpf text := nullif(regexp_replace(coalesce(p->>'cpf_nota',''), '\D', '', 'g'), ''); v_fora boolean; v_st boolean; v_cfop text;
begin
  select id into v_caixa from caixas where status = 'aberto';
  if v_caixa is null then raise exception 'CAIXA_FECHADO'; end if;
  if jsonb_array_length(coalesce(p->'itens','[]'::jsonb)) = 0 then raise exception 'SEM_ITENS'; end if;
  select * into c from config limit 1;
  if nullif(p->>'cliente_id','') is not null then select * into v_cli from clientes where id = (p->>'cliente_id')::uuid; end if;

  for it in select * from jsonb_array_elements(p->'itens') loop
    v_sub := v_sub + round((it->>'preco')::numeric * (it->>'qtd')::numeric, 2) - coalesce((it->>'desconto')::numeric, 0);
  end loop;
  v_total := round(v_sub - v_desc + v_acr, 2);

  if v_doc = 'nfce' then
    if length(coalesce(v_cli.cpf_cnpj,'')) = 14 then raise exception 'CNPJ_USA_NFE'; end if;
    v_cpf := coalesce(v_cpf, nullif(v_cli.cpf_cnpj, ''));
    if v_total >= 10000 and v_cpf is null then raise exception 'CPF_OBRIGATORIO'; end if;
  elsif v_doc = 'nfe' then
    v_cpf := null;
    if v_cli.id is null or coalesce(v_cli.cpf_cnpj,'') = '' or coalesce(v_cli.logradouro,'') = '' or coalesce(v_cli.numero,'') = '' or coalesce(v_cli.bairro,'') = ''
       or coalesce(v_cli.municipio,'') = '' or coalesce(v_cli.uf,'') = '' or coalesce(v_cli.cep,'') = '' or coalesce(v_cli.codigo_municipio,'') = '' then
      raise exception 'CLIENTE_INCOMPLETO'; end if;
  end if;
  -- a loja só vende no balcão: consumidor final sai sempre como operação interna (5xxx), mesmo sendo de outro estado.
  -- só muda para 6xxx quando uma empresa de fora, com IE, compra para revender.
  v_fora := v_doc = 'nfe' and coalesce((p->>'revenda')::boolean, false) and v_cli.indicador_ie = 1 and v_cli.uf <> c.uf;

  for pg in select * from jsonb_array_elements(p->'pagamentos') loop v_pago := v_pago + (pg->>'valor')::numeric; end loop;
  if v_pago + 0.009 < v_total then raise exception 'PAGAMENTO_INSUFICIENTE'; end if;
  v_troco := greatest(round(v_pago - v_total, 2), 0);

  insert into vendas (cliente_id, cliente_nome, documento, status, subtotal, desconto, acrescimo, total, troco, caixa_id, finalizada_em, observacoes, orcamento_id, cpf_nota, consumidor_final)
  values (nullif(p->>'cliente_id','')::uuid, p->>'cliente_nome', v_doc, 'finalizada',
          v_sub, v_desc, v_acr, v_total, v_troco, v_caixa, now(), p->>'observacoes', v_orc, v_cpf,
          not (v_doc = 'nfe' and coalesce((p->>'revenda')::boolean, false) and coalesce(v_cli.indicador_ie, 9) = 1))
  returning id, vendas.numero into v_id, v_num;

  for it in select * from jsonb_array_elements(p->'itens') loop
    select m.id, m.marca, m.codigo, m.gtin, i.titulo, i.ncm, i.cest, i.csosn, i.origem, i.unidade
      into v_m from item_marcas m join itens i on i.id = m.item_id where m.id = (it->>'marca_id')::uuid;
    v_st := coalesce(v_m.csosn in ('201','202','203','500'), false);
    v_cfop := case when v_m.csosn is null then null when v_fora and v_st then c.cfop_st_fora when v_fora then c.cfop_sem_st_fora
                   when v_st then c.cfop_st_dentro else c.cfop_sem_st_dentro end;
    insert into venda_itens (venda_id, marca_id, descricao, quantidade, preco_unitario, desconto, total, ncm, cest, csosn, cfop, origem, unidade, gtin)
    values (v_id, v_m.id, v_m.titulo || ' - ' || v_m.marca || coalesce(' ' || v_m.codigo, ''), (it->>'qtd')::numeric, (it->>'preco')::numeric,
            coalesce((it->>'desconto')::numeric, 0), round((it->>'preco')::numeric * (it->>'qtd')::numeric, 2) - coalesce((it->>'desconto')::numeric, 0),
            v_m.ncm, v_m.cest, v_m.csosn, v_cfop, v_m.origem, v_m.unidade, v_m.gtin);
    insert into movimentos_estoque (marca_id, tipo, quantidade, venda_id) values (v_m.id, 'venda', -(it->>'qtd')::numeric, v_id);
  end loop;

  for pg in select * from jsonb_array_elements(p->'pagamentos') loop
    insert into venda_pagamentos (venda_id, forma, valor, troco)
    values (v_id, pg->>'forma', (pg->>'valor')::numeric, case when pg->>'forma' = 'dinheiro' then v_troco else 0 end);
  end loop;

  if v_orc is not null then
    update orcamentos set status = 'vendido', venda_id = v_id, atualizado_em = now() where id = v_orc;
  end if;

  return query select v_id, v_num;
end $$;
