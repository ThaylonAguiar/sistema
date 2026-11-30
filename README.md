# Sistema · Menor Preço Auto Peças

Sistema da loja: pesquisa de peças (estilo catálogo de distribuidor), venda de balcão e, nas próximas etapas, emissão de NFC-e / NF-e.

- Endereço: https://thaylonaguiar.github.io/sistema/
- Banco de dados e login: Supabase (projeto `sistema-loja`, São Paulo).
- O catálogo antigo (thaylonaguiar.github.io) continua separado e não é alterado; o sistema lê os dados dele.

## Pastas
- `index.html` – o app (um arquivo só).
- `supabase/` – estrutura do banco (para referência; já aplicada no Supabase).
- `importacao/` – scripts que converteram o backup do catálogo para o banco.

A chave que aparece no `index.html` é a chave **pública** do Supabase; quem protege os dados são as regras do banco (só usuários logados acessam). Nenhuma senha ou chave secreta fica neste repositório.
