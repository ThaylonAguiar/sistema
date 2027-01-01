-- Contingência: a nota vale, mas ainda vai ser transmitida à SEFAZ. Conta como "viva" (não deixa emitir outra nem cancelar a venda).
alter table notas_fiscais drop constraint notas_fiscais_status_check;
alter table notas_fiscais add constraint notas_fiscais_status_check check (status in ('processando','autorizada','contingencia','rejeitada','cancelada','denegada','erro'));
alter table notas_fiscais add column if not exists contingencia boolean not null default false;
drop index if exists notas_fiscais_uma_por_venda;
create unique index notas_fiscais_uma_por_venda on notas_fiscais (venda_id, ambiente) where venda_id is not null and status in ('processando','autorizada','contingencia');

-- chave da tentativa: se a internet cair no meio do "Finalizar", clicar de novo devolve a mesma venda em vez de criar outra
alter table vendas add column if not exists chave uuid unique;

do $do$
declare f text; g text; nome text;
begin
  foreach nome in array array['preparar_nota','cancelar_venda'] loop
    select pg_get_functiondef(oid) into f from pg_proc where pronamespace = 'public'::regnamespace and proname = nome;
    g := replace(f, $a$('processando','autorizada')$a$, $a$('processando','autorizada','contingencia')$a$);
    if g = f then raise exception 'nada trocado em %', nome; end if;
    execute g;
  end loop;
  select pg_get_functiondef(oid) into f from pg_proc where pronamespace = 'public'::regnamespace and proname = 'finalizar_venda';
  g := replace(f, $a$  select id into v_caixa from caixas where status = 'aberto';$a$,
$a$  if nullif(p->>'chave','') is not null then
    return query select x.id, x.numero from vendas x where x.chave = (p->>'chave')::uuid;
    if found then return; end if;
  end if;
  select id into v_caixa from caixas where status = 'aberto';$a$);
  if g = f then raise exception 'finalizar 1'; end if; f := g;
  g := replace(f, $a$  returning id, vendas.numero into v_id, v_num;$a$, $a$  returning id, vendas.numero into v_id, v_num;
  if nullif(p->>'chave','') is not null then update vendas set chave = (p->>'chave')::uuid where id = v_id; end if;$a$);
  if g = f then raise exception 'finalizar 2'; end if;
  execute g;
end $do$;
