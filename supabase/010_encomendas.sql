-- 010_encomendas (aplicada no Supabase em 30/11/2026)
create table public.encomendas (
  id uuid primary key default gen_random_uuid(),
  numero serial unique,
  veiculo text,
  itens jsonb not null default '[]'::jsonb,   -- [{n,q,v}] v = valor do distribuidor
  pct jsonb not null default '[]'::jsonb,     -- [{n,p}] faixas por forma de pagamento
  soma boolean not null default false,
  entrega text,
  observacao text,
  criado_por uuid default auth.uid(),
  criado_em timestamptz not null default now(),
  atualizado_em timestamptz not null default now()
);
alter table public.encomendas enable row level security;
create policy enc_leitura on public.encomendas for select to authenticated using (true);
create policy enc_escrita on public.encomendas for all to authenticated using (true) with check (true);
create index encomendas_criado_idx on public.encomendas (criado_em desc);
alter table public.config add column if not exists encomenda jsonb not null default
 '{"rows":[{"n":"PIX OU DINHEIRO","p":50},{"n":"CRÉDITO OU DÉBITO","p":55},{"n":"PARCELADO 02X","p":60},{"n":"PARCELADO 03X","p":65},{"n":"PARCELADO 04X","p":70}],"ent":"Em até 3 dias úteis"}'::jsonb;
-- + importação da encomenda 000002 do catálogo (numero 2) e setval da sequência para 2
