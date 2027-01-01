-- Emissão da nota pela venda e cancelamento (nota e venda)
alter table notas_fiscais add column if not exists cancelada_em timestamptz, add column if not exists motivo_cancelamento text, add column if not exists cancelamento jsonb;
alter table vendas add column if not exists cancelada_em timestamptz, add column if not exists cancelada_por uuid references auth.users(id), add column if not exists motivo_cancelamento text;

-- uma venda só pode ter uma nota viva por ambiente: dois cliques não geram duas notas
create unique index if not exists notas_fiscais_uma_por_venda on notas_fiscais (venda_id, ambiente) where venda_id is not null and status in ('processando','autorizada');

-- não deixa criar nota de venda cancelada (trava a venda durante a conferência)
create or replace function public.tg_nota_venda() returns trigger language plpgsql set search_path = public as $$
begin
  if new.venda_id is not null then
    perform 1 from vendas where id = new.venda_id and status = 'finalizada' for share;
    if not found then raise exception 'VENDA_NAO_FINALIZADA'; end if;
  end if;
  return new;
end $$;
drop trigger if exists nota_venda on notas_fiscais;
create trigger nota_venda before insert on notas_fiscais for each row execute function public.tg_nota_venda();

-- Junta tudo que a nota precisa. Enquanto não há nota viva, os dados fiscais dos itens são relidos do cadastro
-- (se faltou o NCM na hora da venda, basta completar o cadastro e emitir de novo).
create or replace function public.preparar_nota(p_venda uuid) returns jsonb language plpgsql set search_path = public as $$
declare v vendas%rowtype; c config%rowtype; cli clientes%rowtype; v_fora boolean; prob text[] := '{}'; r record; v_itens jsonb;
begin
  select * into v from vendas where id = p_venda for update;
  if v.id is null or v.status <> 'finalizada' then return jsonb_build_object('problemas', jsonb_build_array('A venda não está finalizada.')); end if;
  if v.documento = 'sem_nota' then return jsonb_build_object('problemas', jsonb_build_array('Esta venda foi feita como "Pedido sem nota".')); end if;
  select * into c from config limit 1;
  if v.cliente_id is not null then select * into cli from clientes where id = v.cliente_id; end if;
  v_fora := v.documento = 'nfe' and not v.consumidor_final and coalesce(cli.indicador_ie, 9) = 1 and cli.uf <> c.uf;

  if not exists (select 1 from notas_fiscais where venda_id = p_venda and status in ('processando','autorizada')) then
    update venda_itens vi set ncm = i.ncm, cest = i.cest, csosn = i.csosn, origem = i.origem, unidade = i.unidade, gtin = m.gtin,
      cfop = case when i.csosn is null then null when i.csosn in ('201','202','203','500') then case when v_fora then c.cfop_st_fora else c.cfop_st_dentro end
                  else case when v_fora then c.cfop_sem_st_fora else c.cfop_sem_st_dentro end end
    from item_marcas m join itens i on i.id = m.item_id where vi.venda_id = p_venda and m.id = vi.marca_id;
  end if;

  for r in select vi.*, i.sem_cest, exists (select 1 from cest_ncm cn where vi.ncm like cn.ncm || '%') tem_cest
           from venda_itens vi join item_marcas m on m.id = vi.marca_id join itens i on i.id = m.item_id where vi.venda_id = p_venda loop
    if coalesce(r.ncm,'') = '' then prob := prob || (r.descricao || ': falta o NCM.'); end if;
    if coalesce(r.csosn,'') = '' or coalesce(r.cfop,'') = '' then prob := prob || (r.descricao || ': falta a operação (CSOSN).'); end if;
    if coalesce(r.cest,'') = '' and (r.csosn in ('201','202','203','500') or (r.tem_cest and not r.sem_cest)) then prob := prob || (r.descricao || ': falta o CEST.'); end if;
    if coalesce(r.gtin,'') <> '' and gtin_valido(r.gtin) is not true then prob := prob || (r.descricao || ': EAN ' || r.gtin || ' inválido.'); end if;
  end loop;

  if v.documento = 'nfe' and (cli.id is null or coalesce(cli.cpf_cnpj,'') = '' or coalesce(cli.logradouro,'') = '' or coalesce(cli.numero,'') = '' or coalesce(cli.bairro,'') = ''
     or coalesce(cli.municipio,'') = '' or coalesce(cli.uf,'') = '' or coalesce(cli.cep,'') = '' or coalesce(cli.codigo_municipio,'') = '') then
    prob := prob || 'Falta CPF/CNPJ ou endereço no cadastro do cliente.'::text; end if;

  select jsonb_agg(to_jsonb(vi) || jsonb_build_object('codigo', coalesce(nullif(m.codigo,''), i.referencia)) order by vi.id) into v_itens
    from venda_itens vi join item_marcas m on m.id = vi.marca_id join itens i on i.id = m.item_id where vi.venda_id = p_venda;
  return jsonb_build_object('problemas', to_jsonb(prob), 'venda', to_jsonb(v), 'itens', v_itens, 'cliente', case when cli.id is null then null else to_jsonb(cli) end,
    'pagamentos', (select jsonb_agg(to_jsonb(p) order by p.id) from venda_pagamentos p where p.venda_id = p_venda));
end $$;
revoke execute on function public.preparar_nota(uuid) from public, anon, authenticated;
grant execute on function public.preparar_nota(uuid) to service_role;

-- Cancela a venda: sai do caixa e o estoque volta. Só gerente, só com o caixa dela ainda aberto e sem nota valendo.
create or replace function public.cancelar_venda(p_venda uuid, p_motivo text) returns void language plpgsql set search_path = public as $$
declare v vendas%rowtype;
begin
  if not eh_gerente() then raise exception 'SO_GERENTE'; end if;
  if length(trim(coalesce(p_motivo,''))) < 5 then raise exception 'MOTIVO_CURTO'; end if;
  select * into v from vendas where id = p_venda for update;
  if v.id is null or v.status <> 'finalizada' then raise exception 'VENDA_NAO_FINALIZADA'; end if;
  if not exists (select 1 from caixas where id = v.caixa_id and status = 'aberto') then raise exception 'CAIXA_JA_FECHADO'; end if;
  if exists (select 1 from notas_fiscais where venda_id = p_venda and status in ('processando','autorizada')) then raise exception 'TEM_NOTA'; end if;
  insert into movimentos_estoque (marca_id, tipo, local, quantidade, venda_id, observacao)
    select marca_id, 'cancelamento_venda', local, -quantidade, venda_id, 'Venda cancelada' from movimentos_estoque where venda_id = p_venda and tipo = 'venda' and afetou_saldo;
  update orcamentos set status = 'aberto', venda_id = null, atualizado_em = now() where venda_id = p_venda;
  update vendas set status = 'cancelada', cancelada_em = now(), cancelada_por = auth.uid(), motivo_cancelamento = trim(p_motivo) where id = p_venda;
end $$;
revoke execute on function public.cancelar_venda(uuid, text) from public, anon;
grant execute on function public.cancelar_venda(uuid, text) to authenticated;
