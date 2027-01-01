-- Venda feita sem internet: chega depois, com a hora em que aconteceu (no máximo 7 dias atrás, nunca no futuro)
alter table vendas add column if not exists sem_internet boolean not null default false;
do $do$
declare f text; g text;
begin
  select pg_get_functiondef(oid) into f from pg_proc where pronamespace = 'public'::regnamespace and proname = 'finalizar_venda';
  g := replace(f, $a$v_troco, v_caixa, now(),$a$, $a$v_troco, v_caixa,
          case when nullif(p->>'em','') is null then now() else greatest(least((p->>'em')::timestamptz, now()), now() - interval '7 days') end,$a$);
  if g = f then raise exception 'finalizar 1'; end if; f := g;
  g := replace(f, $a$update vendas set chave = (p->>'chave')::uuid where id = v_id$a$, $a$update vendas set chave = (p->>'chave')::uuid, sem_internet = nullif(p->>'em','') is not null where id = v_id$a$);
  if g = f then raise exception 'finalizar 2'; end if;
  execute g;
end $do$;
