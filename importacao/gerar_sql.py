#!/usr/bin/env python3
"""
Gera os arquivos SQL de importação a partir de ./saida/*.json (do converter_catalogo.py).
IDs são fixos (derivados do ID do catálogo), então rodar de novo não duplica nada.

Uso: python3 gerar_sql.py caminho/backup_completo.json
Saída: ./sql/10_itens.sql, 20_marcas_*.sql, ...
"""
import json, os, sys, uuid, collections, glob

NS = uuid.UUID('6f1c2b8e-4a1d-4c55-9a0e-1c0a7e5b2d10')
def uid(*p): return str(uuid.uuid5(NS, '|'.join(p)))
def q(v):
    if v is None: return 'null'
    if isinstance(v, bool): return 'true' if v else 'false'
    if isinstance(v, (int, float)): return str(v)
    return "'" + str(v).replace("'", "''") + "'"

def csv_out(nome, cols, linhas):
    import csv
    os.makedirs('csv', exist_ok=True)
    with open(f'csv/{nome}.csv', 'w', newline='', encoding='utf-8') as f:
        w = csv.writer(f, quoting=csv.QUOTE_MINIMAL)
        w.writerow(cols)
        for r in linhas:
            w.writerow(['' if r[c] is None else ('true' if r[c] is True else 'false' if r[c] is False else r[c]) for c in cols])

def blocos(nome, tabela, cols, linhas, conflito, tam=2000):
    csv_out(nome, cols, linhas)
    arqs = []
    for n, i in enumerate(range(0, len(linhas), tam)):
        parte = linhas[i:i + tam]
        vals = ',\n'.join('(' + ','.join(q(r[c]) for c in cols) + ')' for r in parte)
        sql = f"insert into {tabela} ({','.join(cols)}) values\n{vals}\non conflict {conflito};\n"
        arq = f"sql/{nome}_{n+1:02d}.sql" if len(linhas) > tam else f"sql/{nome}.sql"
        open(arq, 'w', encoding='utf-8').write(sql); arqs.append(arq)
    return arqs

def main(bk):
    L = lambda n: json.load(open(f'saida/{n}.json', encoding='utf-8'))
    itens, marcas, aplic, fotos, rel = L('itens'), L('marcas'), L('aplicacoes'), L('fotos'), L('relacionados')
    d = json.load(open(bk, encoding='utf-8'))
    os.makedirs('sql', exist_ok=True)
    for f in glob.glob('sql/*.sql') + glob.glob('csv/*.csv'): os.remove(f)
    ids = {i['catalogo_id'] for i in itens}

    # Grupos de itens (Extras > Grupos de itens no catálogo)
    grupos, item_grupo = [], {}
    for gid, g in (d.get('overlay', {}).get('fam') or {}).items():
        if not g or g.get('del'): continue
        grupos.append(dict(id=uid('grupo', gid), catalogo_id=gid, nome=g.get('name') or gid, referencia=g.get('ref') or None))
        for iid in g.get('items') or []: item_grupo[iid] = uid('grupo', gid)

    for i in itens:
        i['id'] = uid('item', i['catalogo_id']); i['grupo_itens_id'] = item_grupo.get(i['catalogo_id'])

    # Marcas: referência = ORIGINAL, REFERENCIAS, montadoras e afins (só código, não vende)
    cm = collections.Counter(a['montadora'] for a in aplic)
    montadoras = {k for k, v in cm.items() if v >= 3} - {'WEGA', 'FEBI BILSTEIN', 'MULLER', 'IPIRANGA', 'TOTAL ENERGIES', 'MWM'}
    ref_fixas = {'ORIGINAL', 'REFERENCIAS', 'REFERENCIA', 'SHORT CODE', 'OEM', 'GM/CHEVROLET'}
    nomes = collections.Counter(m['marca'] for m in marcas)
    cad = [dict(nome=n, tipo='referencia' if (n in ref_fixas or n in montadoras) else 'fabricante') for n in sorted(nomes)]
    tipo = {c['nome']: c['tipo'] for c in cad}

    ordem = collections.Counter(); vistos = set(); mlin = []
    for m in marcas:
        k = (m['catalogo_id'], m['marca'], (m['codigo'] or '').upper())
        if k in vistos: continue
        vistos.add(k); ordem[m['catalogo_id']] += 1
        mlin.append(dict(id=uid('marca', *k), item_id=uid('item', m['catalogo_id']), marca=m['marca'],
                         codigo=m['codigo'], gtin=m['gtin'], vende=tipo[m['marca']] == 'fabricante',
                         ordem=ordem[m['catalogo_id']]))
    # GTIN repetido no mesmo item fica só no primeiro
    alin = []
    o2 = collections.Counter()
    for a in aplic:
        o2[a['catalogo_id']] += 1
        alin.append(dict(id=uid('aplic', a['catalogo_id'], str(o2[a['catalogo_id']])), item_id=uid('item', a['catalogo_id']),
                         montadora=a['montadora'], modelo=a['modelo'], ano_ini=a['ano_ini'], ano_fim=a['ano_fim'],
                         obs=a['obs'], texto_original=a['texto_original'], ordem=o2[a['catalogo_id']]))
    flin, o3 = [], collections.Counter()
    for f in fotos:
        o3[f['catalogo_id']] += 1
        flin.append(dict(item_id=uid('item', f['catalogo_id']), drive_id=f['drive_id'], ordem=o3[f['catalogo_id']]))
    rlin, rv = [], set()
    for r in rel:
        if r['a'] not in ids or r['b'] not in ids or r['a'] == r['b']: continue
        a, b = sorted([uid('item', r['a']), uid('item', r['b'])])
        if (a, b) in rv: continue
        rv.add((a, b)); rlin.append(dict(a=a, b=b))

    arqs = []
    gt = collections.Counter(m['marca'] for m in mlin if m['gtin']); qt = collections.Counter(m['marca'] for m in mlin)
    with open('saida/marcas_para_revisar.csv', 'w', encoding='utf-8-sig') as f:
        f.write('MARCA;TIPO;QTD_CODIGOS;COM_EAN\n')
        for c in sorted(cad, key=lambda c: (c['tipo'] != 'referencia', -qt[c['nome']])):
            f.write(f"{c['nome']};{c['tipo']};{qt[c['nome']]};{gt[c['nome']]}\n")
    arqs += blocos('05_grupos_itens', 'grupos_itens', ['id','catalogo_id','nome','referencia'], grupos, '(id) do nothing')
    arqs += blocos('06_marcas_cadastro', 'marcas', ['nome','tipo'], cad, '(nome) do nothing')
    arqs += blocos('10_itens', 'itens', ['id','catalogo_id','referencia','titulo','grupo','subgrupo','endereco','observacoes',
                   'ativo','desativado_em_estoque','descricao_original','grupo_itens_id'], itens, '(id) do nothing', 1000)
    arqs += blocos('20_item_marcas', 'item_marcas', ['id','item_id','marca','codigo','gtin','vende','ordem'], mlin, 'do nothing', 5000)
    arqs += blocos('30_aplicacoes', 'aplicacoes', ['id','item_id','montadora','modelo','ano_ini','ano_fim','obs','texto_original','ordem'], alin, '(id) do nothing', 5000)
    arqs += blocos('40_item_fotos', 'item_fotos', ['item_id','drive_id','ordem'], flin, '(item_id, drive_id) do nothing', 5000)
    arqs += blocos('50_relacionados', 'itens_relacionados', ['a','b'], rlin, '(a, b) do nothing')
    print(f"grupos {len(grupos)} · marcas cadastro {len(cad)} (referência {sum(c['tipo']=='referencia' for c in cad)}) · itens {len(itens)} · "
          f"marcas de item {len(mlin)} · aplicações {len(alin)} · fotos {len(flin)} · relacionados {len(rlin)}")
    print(len(arqs), 'arquivos em sql/')

if __name__ == '__main__':
    main(sys.argv[1] if len(sys.argv) > 1 else 'bk/dados/backup_completo.json')
