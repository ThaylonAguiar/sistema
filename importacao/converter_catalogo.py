#!/usr/bin/env python3
"""
Converte o backup do catálogo (dados/backup_completo.json) para o formato
do sistema novo: itens, marcas (códigos), EAN, aplicações, fotos, relacionados.

Não altera o backup. Gera arquivos em ./saida/ e um relatório de conferência.

Uso: python3 converter_catalogo.py caminho/backup_completo.json
"""
import json, re, sys, csv, collections, os, unicodedata

def rk(r):
    n = unicodedata.normalize('NFD', str(r or '').upper())
    n = ''.join(c for c in n if unicodedata.category(c) != 'Mn')
    return re.sub(r'^_|_$', '', re.sub(r'[^A-Z0-9]+', '_', n))


SEC_COD  = re.compile(r'^C[ÓO]DIGOS?(\s+SIMILARES|\s+E\s+REFER[ÊE]NCIAS?|\s+DE\s+REFER[ÊE]NCIA)?\s*:?\s*$', re.I)
SEC_EAN  = re.compile(r'^(EANS?|MARCAS\s*\+\s*EAN)\s*:?\s*(.*)$', re.I)
SEC_OBS  = re.compile(r'^OBSERVA[ÇC][ÃA]O(ES|ÕES)?\s*:?\s*$', re.I)
HDR      = re.compile(r'^([^:]{1,40}):\s*$')                  # "FIAT:" etc.
KV       = re.compile(r'^([^:]{1,40}):\s*(.+)$')              # "TECFIL: AR2147, X"
ANOS     = re.compile(r'(\d{2,4}|X{2,4}|\.{3}|…)\s*(>|/)\s*(\d{2,4}|X{2,4}|\.{3}|…)?')
SO_ANOS  = re.compile(r'^\s*(\d{2,4}|X{2,4}|\.{3})\s*(>|/)\s*(\d{2,4}|X{2,4}|\.{3}|…)?\s*(\(.*\)|\[.*\])?\s*$')
EAN_NUM  = re.compile(r'\b(\d{8}|\d{12,14})\b')

def norm_marca(m):
    return re.sub(r'\s+', ' ', m.strip().upper())

def ano(v):
    if not v: return None
    v = v.strip()
    if re.fullmatch(r'X+|\.{3}|…', v): return None   # "em diante" / indefinido
    return v

def parse_aplicacao(linha, montadora, ultimo_modelo):
    """Linha de aplicação nos dois formatos do catálogo."""
    raw = linha.rstrip()
    s = raw.strip()
    m = SO_ANOS.match(s)
    if m and ultimo_modelo:                      # continuação: só anos (mesmo modelo)
        obs = (m.group(4) or '').strip('()[] ') or None
        return dict(montadora=montadora, modelo=ultimo_modelo, ano_ini=ano(m.group(1)),
                    ano_fim=ano(m.group(3)), obs=obs, texto_original=raw)
    s = s.lstrip('#').strip()
    obs = None
    mo = re.search(r'\[([^\]]*)\]\s*$', s) or re.search(r'\(([^)]*)\)\s*$', s)
    if mo:
        obs = mo.group(1).strip() or None
        s = s[:mo.start()].rstrip()
    a = ANOS.search(s)
    if a:
        modelo = s[:a.start()].strip()
        resto = s[a.end():].strip()
        if resto: obs = (resto + (' ' + obs if obs else '')).strip()
        ini, fim = ano(a.group(1)), ano(a.group(3))
        if a.group(2) == '/' and a.group(3) is None: fim = None
    else:
        partes = re.split(r'\s{2,}', s)
        modelo = partes[0].strip()
        if len(partes) > 1:
            extra = ' '.join(partes[1:]).strip()
            obs = (extra + (' ' + obs if obs else '')).strip()
        ini = fim = None
    if not modelo:
        return None
    return dict(montadora=montadora, modelo=modelo, ano_ini=ini, ano_fim=fim,
                obs=obs, texto_original=raw)

def parse_descricao(txt):
    aplic, codigos, eans, obs = [], [], [], []
    modo, montadora, ultimo = 'obs', None, None
    for l in txt.replace('\r', '').split('\n'):
        s = l.strip()
        if not s:
            continue
        if SEC_COD.match(s):
            modo = 'cod'; continue
        me = SEC_EAN.match(s)
        if me:
            modo = 'ean'
            if me.group(2).strip():
                eans.append(me.group(2).strip())
            continue
        if SEC_OBS.match(s):
            modo = 'obs'; continue
        h = HDR.match(s)
        if h and not EAN_NUM.search(s):
            nome = h.group(1).strip()
            if re.match(r'C[ÓO]DIGOS', nome, re.I):      # "CÓDIGOS DOS COMPONENTES:" etc.
                modo = 'obs'; obs.append(s); continue
            modo, montadora, ultimo = 'apl', norm_marca(nome), None
            continue
        if modo == 'cod':
            kv = KV.match(s)
            if kv:
                marca = norm_marca(kv.group(1))
                for c in re.split(r'\s*[,;]\s*', kv.group(2)):
                    c = c.strip()
                    if c: codigos.append((marca, c))
            else:
                obs.append(s)
        elif modo == 'ean':
            eans.append(s)
        elif modo == 'apl':
            a = parse_aplicacao(l, montadora, ultimo)
            if a:
                aplic.append(a); ultimo = a['modelo']
            else:
                obs.append(s)
        else:
            obs.append(s)
    return aplic, codigos, eans, obs

def main(path):
    d = json.load(open(path, encoding='utf-8'))
    ov = d.get('overlay', {})
    off = {k: v for k, v in (ov.get('off') or {}).items() if v}
    fotos = d.get('fotos', {})
    out = collections.defaultdict(list)
    rel = collections.Counter()
    sem_cod, ean_sem_marca, ean_amb = [], [], []
    marcas_count = collections.Counter(); ean_criou = 0
    rc = collections.Counter(rk(x.get('r')) for x in d['itens'])

    for x in d['itens']:
        iid = x['id']
        aplic, codigos, eans, obs = parse_descricao(x.get('d') or '')
        o = off.get(iid) or {}
        out['itens'].append(dict(
            catalogo_id=iid, referencia=x.get('r') or '', titulo=x.get('t') or '',
            grupo=x.get('g') or None, subgrupo=x.get('sg') or None,
            endereco=x.get('e') or None,
            observacoes='\n'.join(obs) or None,
            ativo=not o.get('v', False), desativado_em_estoque=bool(o.get('est')),
            descricao_original=x.get('d') or ''))
        for a in aplic:
            out['aplicacoes'].append(dict(catalogo_id=iid, **a))
        vistos = set(); minhas = []; obs_extra = []
        for marca, cod in codigos:
            k = (marca, cod.upper())
            if k in vistos: continue
            vistos.add(k)
            marcas_count[marca] += 1
            mm = dict(catalogo_id=iid, marca=marca, codigo=cod, gtin=None)
            out['marcas'].append(mm); minhas.append(mm)
        if not codigos: sem_cod.append(iid)
        # EAN → marca
        def achar(marca, cod=None):
            r = [m for m in minhas if m['marca'] == marca]
            if cod is not None:
                r = [m for m in r if (m['codigo'] or '').upper().replace(' ', '') == cod.upper().replace(' ', '')]
            return r
        for e in eans:
            e2 = e.strip()
            mk = re.match(r'^([^:\d][^:]*?)\s*:\s*(.+)$', e2) or re.match(r'^([A-Za-zÀ-ÿ][A-Za-zÀ-ÿ .&\-]*?)\s+(\d.*)$', e2)
            if not mk:
                ean_sem_marca.append((iid, e2)); obs_extra.append('EAN: ' + e2); continue
            marca, resto = norm_marca(mk.group(1)), mk.group(2)
            pelo_codigo = [m for m in minhas if (m['codigo'] or '').upper().replace(' ', '') == marca.replace(' ', '')]
            nums0 = EAN_NUM.findall(resto)
            if pelo_codigo and nums0:                  # "COX0160: 7899152556489" (código: EAN)
                if not pelo_codigo[0]['gtin']: pelo_codigo[0]['gtin'] = nums0[0]
                continue
            pares = re.findall(r'([A-Za-z0-9][A-Za-z0-9./\- ]*?)\s*:\s*(\d{8}|\d{12,14})\b', resto)
            if pares:                                  # "WEGA: FAP4054/2: 7798..."
                for cod, num in pares:
                    alvo = achar(marca, cod.strip())
                    if alvo:
                        if not alvo[0]['gtin']: alvo[0]['gtin'] = num
                    else:
                        mm = dict(catalogo_id=iid, marca=marca, codigo=cod.strip(), gtin=num, _ean=e2)
                        out['marcas'].append(mm); minhas.append(mm); marcas_count[marca] += 1; ean_criou += 1
                continue
            nums = EAN_NUM.findall(resto)
            if not nums:
                ean_sem_marca.append((iid, e2)); obs_extra.append('EAN: ' + e2); continue
            alvo = [m for m in achar(marca) if not m['gtin']]
            for num in nums:
                if alvo:
                    if len(achar(marca)) > 1: ean_amb.append((iid, e2))
                    alvo.pop(0)['gtin'] = num
                else:
                    mm = dict(catalogo_id=iid, marca=marca, codigo=None, gtin=num, _ean=e2)
                    out['marcas'].append(mm); minhas.append(mm); marcas_count[marca] += 1; ean_criou += 1
        if obs_extra:
            it0 = out['itens'][-1]
            it0['observacoes'] = '\n'.join(filter(None, [it0['observacoes']] + obs_extra))
        k = rk(x.get('r'))
        lista = fotos.get('id_' + iid) or fotos.get(k + '__' + iid) or (fotos.get(k) if rc[k] == 1 or k else None) or []
        for fid in lista:
            out['fotos'].append(dict(catalogo_id=iid, drive_id=fid))

    # Linhas criadas pelo EAN cuja "marca" parece um código (ex.: "SCA01: 789...") e
    # nunca aparece como marca em CÓDIGOS: não vira marca, vai para observações do item.
    marcas_reais = {m['marca'] for m in out['marcas'] if '_ean' not in m}
    por_id = {i['catalogo_id']: i for i in out['itens']}
    manter = []
    for m in out['marcas']:
        e = m.pop('_ean', None)
        if e and m['marca'] not in marcas_reais and re.search(r'\d', m['marca']):
            it0 = por_id[m['catalogo_id']]
            it0['observacoes'] = '\n'.join(filter(None, [it0['observacoes'], 'EAN: ' + e]))
            marcas_count[m['marca']] -= 1; ean_criou -= 1; ean_sem_marca.append((m['catalogo_id'], e))
            continue
        manter.append(m)
    out['marcas'] = manter
    marcas_count = +marcas_count

    for par in d.get('relacionamentos', []):
        a, b = par.split('_') if isinstance(par, str) else (par[0], par[1])
        out['relacionados'].append(dict(a=a, b=b))

    os.makedirs('saida', exist_ok=True)
    for nome, linhas in out.items():
        json.dump(linhas, open(f'saida/{nome}.json', 'w', encoding='utf-8'), ensure_ascii=False)

    fotos_ok = len({f['catalogo_id'] for f in out['fotos']})
    rep = [
        f"Itens: {len(out['itens'])}  (ativos {sum(i['ativo'] for i in out['itens'])}, desativados {sum(not i['ativo'] for i in out['itens'])})",
        f"Aplicações: {len(out['aplicacoes'])}  (itens com aplicação: {len({a['catalogo_id'] for a in out['aplicacoes']})})",
        f"Linhas de marca/código: {len(out['marcas'])}  (marcas diferentes: {len(marcas_count)})",
        f"Itens sem nenhum código: {len(sem_cod)}",
        f"EAN ligados a uma marca: {sum(1 for m in out['marcas'] if m['gtin'])}",
        f"EAN de marca/código que não estava em CÓDIGOS (linha criada): {ean_criou}",
        f"EAN que não deu para ligar: {len(ean_sem_marca)}",
        f"EAN de marca com vários códigos (ligado ao 1º): {len(ean_amb)}",
        f"Fotos (referências do Drive): {len(out['fotos'])} em {fotos_ok} itens",
        f"Relacionados: {len(out['relacionados'])}",
        f"Itens com endereço: {sum(1 for i in out['itens'] if i['endereco'])}",
        "", "Marcas mais frequentes: " + ', '.join(f'{m} ({n})' for m, n in marcas_count.most_common(40)),
    ]
    open('saida/RELATORIO.txt', 'w', encoding='utf-8').write('\n'.join(rep) + '\n\nEAN sem marca (amostra):\n' +
        '\n'.join(f'{a}: {b}' for a, b in ean_sem_marca[:40]) + '\n\nItens sem código (amostra): ' + ', '.join(sem_cod[:60]))
    with open('saida/marcas_encontradas.csv', 'w', newline='', encoding='utf-8-sig') as f:
        w = csv.writer(f, delimiter=';'); w.writerow(['MARCA', 'CODIGOS'])
        for m, n in marcas_count.most_common(): w.writerow([m, n])
    print('\n'.join(rep))

if __name__ == '__main__':
    main(sys.argv[1] if len(sys.argv) > 1 else 'bk/dados/backup_completo.json')
