// Ligação do sistema da loja com a Brasil NFe.
// TRAVADA EM HOMOLOGAÇÃO: o ambiente é fixo aqui (2) e não vem do navegador nem do banco.
// O token fica no secret BRASILNFE_TOKEN e nunca é devolvido nem escrito no log.
import { createClient } from "npm:@supabase/supabase-js@2";

const AMBIENTE = 2; // 1 = produção (NÃO usar antes de concluir os testes), 2 = homologação
const API = "https://api.brasilnfe.com.br/services/";
const ORIGENS = ["https://thaylonaguiar.github.io"];
type Obj = Record<string, any>;

const chaveServidor = () => {
  try { const k = JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") || "{}"); if (k.default) return k.default as string; } catch { /* usa a antiga */ }
  return Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
};
const so = (v: unknown) => String(v ?? "").replace(/\D/g, "");
const txt = (v: unknown) => (v == null || String(v).trim() === "" ? null : String(v).trim());

class ErroApi extends Error { constructor(m: string, public semResposta = false) { super(m); } }

async function brasilnfe(caminho: string, corpo: unknown, ms = 90000): Promise<any> {
  const token = (Deno.env.get("BRASILNFE_TOKEN") || "").trim();
  if (!token) throw new ErroApi("O token não foi encontrado. Confira se o secret se chama BRASILNFE_TOKEN.");
  let r: Response, t: string;
  try {
    r = await fetch(API + caminho, { method: "POST", signal: AbortSignal.timeout(ms),
      headers: { "Content-Type": "application/json", Accept: "application/json", Token: token, UserToken: (Deno.env.get("BRASILNFE_USER_TOKEN") || "").trim() }, body: JSON.stringify(corpo) });
    t = await r.text();
  } catch { throw new ErroApi("A Brasil NFe não respondeu.", true); }
  let j: any; try { j = JSON.parse(t); } catch { j = null; }
  if (!r.ok) throw new ErroApi(`Brasil NFe respondeu ${r.status}: ${mensagem(j) || t.replace(/<[^>]*>/g, " ").slice(0, 300) || "sem detalhe"}`.replaceAll(token, "***"), r.status >= 500);
  if (!caminho.startsWith("Fiscal/Enviar")) console.log(caminho, r.status, t.length + " letras", JSON.stringify(formato(j)).slice(0, 1500));
  if (j === null) throw new ErroApi("A Brasil NFe devolveu uma resposta que não entendi.", true);
  return j;
}
// só nomes de campos e tipos, nunca os valores (pode haver CSC e token na resposta)
function formato(v: any, n = 0): any {
  if (Array.isArray(v)) return [v.length, v.length && n < 3 ? formato(v[0], n + 1) : null];
  if (v && typeof v === "object") return n > 3 ? "{}" : Object.fromEntries(Object.entries(v).map(([k, x]) => [k, formato(x, n + 1)]));
  return v === null ? "null" : typeof v === "string" ? (v ? "texto" : "vazio") : typeof v;
}
// a API mistura maiúsculas e minúsculas nos nomes: leio tudo em minúsculas
function min(v: any): any {
  if (Array.isArray(v)) return v.map(min);
  return v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k.toLowerCase(), min(x)])) : v;
}
const comCnpj = (v: any, n = 0): any => !v || typeof v !== "object" || n > 2 ? null : !Array.isArray(v) && so(v.cnpj).length === 14 ? v : Object.values(v).map(x => comCnpj(x, n + 1)).find(Boolean) || null;
function mensagem(j: any): string | null {
  if (!j) return null; if (typeof j === "string") return j;
  const m = min(j), e = m.erros;
  return txt(m.error) || (Array.isArray(e) && e.length ? e.map((x: Obj) => x.descricao || x.codigo).join(" · ") : null) || txt(m.message);
}
const tentar = async (f: () => Promise<any>) => { try { return { ok: true, v: await f() }; } catch (e) { return { ok: false, erro: (e as Error).message }; } };

// só o que a tela precisa: CSC e token da empresa NÃO saem daqui
function empresaLimpa(e: Obj) {
  const d = e.endereco || {}, n = e.configuracao?.nfce || {}, c = e.contato || {};
  return { cnpj: so(e.cnpj), razao_social: txt(e.rzsocial), nome_fantasia: txt(e.nmfantasia), inscricao_estadual: txt(e.ie), crt: e.crt ?? null,
    logradouro: txt(d.logradouro), numero: txt(d.numero), bairro: txt(d.bairro), municipio: txt(d.municipio), codigo_municipio: txt(d.codmunicipio), uf: txt(d.uf), cep: so(d.cep), telefone: txt(c.telefone),
    csc_homologacao: !!(txt(n.idcschomologacao) && txt(n.cschomologacao)) };
}
async function buscarEmpresa() {
  const j = await brasilnfe("Empresa/BuscarEmpresa", "", 30000);
  const e = comCnpj(min(j));
  if (!e) throw new ErroApi(mensagem(j) || "A Brasil NFe respondeu, mas sem os dados da empresa.");
  return empresaLimpa(e);
}

async function verificar(db: any, cfg: Obj) {
  const emp = await tentar(buscarEmpresa);
  const [serv, num, s55, s65] = await Promise.all([
    tentar(() => brasilnfe("Empresa/ConsultarServicos", "", 30000)), tentar(() => brasilnfe("Empresa/ConsultarNumeracao", "", 30000)),
    tentar(() => brasilnfe("Fiscal/ConsultarStatusSefaz", { ModeloDocumento: 55 }, 40000)), tentar(() => brasilnfe("Fiscal/ConsultarStatusSefaz", { ModeloDocumento: 65 }, 40000))]);
  const sefaz = (x: any) => x.ok ? { codigo: x.v.CodStatusRespostaSefaz ?? null, texto: txt(x.v.DsStatusRespostaSefaz) || mensagem(x.v), estado: x.v.DsEstadoEmitente ?? x.v.CodEstadoEmitente ?? null } : { erro: x.erro };
  // completa só os campos vazios do cadastro da loja
  const campos: string[] = [];
  if (emp.ok && (!txt(cfg.cnpj) || so(cfg.cnpj) === emp.v.cnpj)) {
    const up: Obj = {};
    for (const k of ["cnpj", "razao_social", "nome_fantasia", "inscricao_estadual", "logradouro", "numero", "bairro", "municipio", "codigo_municipio", "uf", "cep", "telefone"])
      if (!txt(cfg[k]) && txt(emp.v[k])) { up[k] = emp.v[k]; campos.push(k); }
    if (campos.length) { const { error } = await db.from("config").update(up).eq("id", true); if (error) { console.error("config", error.message); campos.length = 0; } }
  }
  return { empresa: emp.ok ? emp.v : null, erro: emp.ok ? null : emp.erro,
    servicos: serv.ok ? (min(serv.v).servicos || []).map((s: Obj) => ({ nome: s.nome, ativo: !!s.ativo })) : { erro: serv.erro }, aviso_servicos: serv.ok ? mensagem(serv.v) : null,
    numeracao: num.ok ? (min(num.v).numeracoes || []).filter((n: Obj) => [55, 65].includes(Number(n.modelodocumento))) : { erro: num.erro }, aviso_numeracao: num.ok ? mensagem(num.v) : null,
    sefaz_nfe: sefaz(s55), sefaz_nfce: sefaz(s65), preenchidos: campos };
}

/* Monta a nota. itens já vêm com os dados fiscais conferidos. */
function montarNota(o: { modelo: 55 | 65; ref: string; cfg: Obj; cliente: Obj | null; consumidorFinal: boolean; itens: Obj[]; pagamentos: Obj[]; total: number; obs?: string }) {
  const c = o.cfg, t2 = (v: unknown) => String(v ?? "").trim();
  return { TipoAmbiente: AMBIENTE, ModeloDocumento: o.modelo, Finalidade: 1, NaturezaOperacao: "VENDA DE MERCADORIA", IndicadorPresenca: 1,
    ConsumidorFinal: o.consumidorFinal, CalcularIBPT: true, EnviarEmail: false, IdentificadorInterno: o.ref, Observacao: o.obs, ValorTotal: o.total,
    ...(o.cliente ? { Cliente: o.cliente } : {}),
    Produtos: o.itens.map(i => ({ CodProdutoServico: i.codigo, NmProduto: String(i.descricao).slice(0, 120), EAN: i.gtin || "SEM GTIN", NCM: t2(i.ncm), ...(t2(i.cest) ? { CEST: t2(i.cest) } : {}),
      CFOP: Number(i.cfop), UnidadeComercial: i.unidade || "UN", Quantidade: Number(i.quantidade), ValorUnitario: Number(i.preco), ValorTotal: Math.round(Number(i.preco) * Number(i.quantidade) * 100) / 100,
      ValorDesconto: Number(i.desconto || 0), OrigemProduto: Number(i.origem || 0),
      Imposto: { ICMS: { CodSituacaoTributaria: t2(i.csosn) }, PIS: { CodSituacaoTributaria: t2(c.pis_cst), Aliquota: 0 }, COFINS: { CodSituacaoTributaria: t2(c.cofins_cst), Aliquota: 0 },
        ...(o.modelo === 55 ? { IPI: { CodSituacaoTributaria: t2(c.ipi_cst), CodEnquadramento: t2(c.ipi_cenq), Aliquota: 0 } } : {}) } })),
    Pagamentos: o.pagamentos, Transporte: { ModalidadeFrete: 9 } };
}

async function enviarTeste(db: any, cfg: Obj, modelo: 55 | 65) {
  // endereço do destinatário: o da loja; se a consulta não trouxer, um endereço de exemplo na mesma cidade
  const b = modelo === 55 ? await tentar(buscarEmpresa) : null;
  const emp: Obj = b?.ok && b.v.logradouro && b.v.codigo_municipio && b.v.cep ? b.v : { logradouro: "RUA DE TESTE", numero: "1", bairro: "CENTRO", codigo_municipio: "5205497", municipio: "CIDADE OCIDENTAL", uf: "GO", cep: "72880000" };
  // item já com NCM e CEST definidos
  const { data: its, error } = await db.from("itens").select("titulo,referencia,ncm,cest,csosn,origem,unidade,item_marcas!inner(marca,codigo,gtin,ativo)")
    .eq("ativo", true).eq("item_marcas.ativo", true).eq("ncm", "87089300").not("cest", "is", null).order("titulo").limit(1);
  if (error) throw new Error(error.message);
  const it = its?.[0]; if (!it) throw new ErroApi("Não achei o atuador de embreagem com NCM e CEST no cadastro.");
  const m = it.item_marcas[0], ref = `T${modelo}-${Date.now()}`;
  const { data: okEan } = m.gtin ? await db.rpc("gtin_valido", { p: m.gtin }) : { data: false };
  // CPF de exemplo da documentação da Brasil NFe; endereço da própria loja (operação interna)
  const cliente = modelo === 55 ? { CpfCnpj: "12345678909", NmCliente: "NF-E EMITIDA EM AMBIENTE DE HOMOLOGACAO - SEM VALOR FISCAL", IndicadorIe: 9,
    Endereco: { Logradouro: emp.logradouro, Numero: emp.numero || "S/N", Bairro: emp.bairro, CodMunicipio: emp.codigo_municipio, Municipio: emp.municipio, Uf: emp.uf, Cep: emp.cep, CodPais: 1058, Pais: "BRASIL" } } : null;
  const nota = montarNota({ modelo, ref, cfg, cliente, consumidorFinal: true, total: 10, obs: "Teste do sistema da loja em homologacao. Sem valor fiscal.",
    itens: [{ codigo: m.codigo || it.referencia, descricao: `${it.titulo} - ${m.marca} ${m.codigo || ""}`.trim(), gtin: okEan === true ? m.gtin : null, ncm: it.ncm, cest: it.cest, csosn: it.csosn, cfop: cfg.cfop_sem_st_dentro, unidade: it.unidade, origem: it.origem, quantidade: 1, preco: 10 }],
    pagamentos: [{ IndicadorPagamento: 0, FormaPagamento: "01", VlPago: 10, VlTroco: 0 }] });
  return await transmitir(db, modelo, ref, nota, null);
}

async function transmitir(db: any, modelo: number, ref: string, nota: Obj, venda_id: string | null) {
  // registra antes de enviar: se a conexão cair, a tentativa não some
  const { data: reg, error } = await db.from("notas_fiscais").insert({ venda_id, modelo, ambiente: "homologacao", status: "processando", ref_emissor: ref, enviado: nota }).select("id").single();
  if (error) throw new Error(error.message);
  let j: any;
  try { j = await brasilnfe("Fiscal/EnviarNotaFiscal", nota); }
  catch (e) {
    const sem = (e as ErroApi).semResposta, msg = (e as Error).message;
    // sem resposta = pode ter sido autorizada: fica "processando" para conferir antes de reenviar
    await db.from("notas_fiscais").update({ status: sem ? "processando" : "erro", mensagem_sefaz: msg, atualizado_em: new Date().toISOString() }).eq("id", reg.id);
    return { id: reg.id, status: sem ? "processando" : "erro", mensagem: msg };
  }
  const n = j.ReturnNF || {}, ok = n.Ok === true;
  const msg = [n.CodStatusRespostaSefaz ? `${n.CodStatusRespostaSefaz}` : null, txt(n.DsStatusRespostaSefaz), mensagem(j)].filter(Boolean).join(" · ") || "Sem mensagem";
  const { Base64File, ...resto } = j, status = ok ? "autorizada" : n.CodStatusRespostaSefaz ? "rejeitada" : "erro";
  const { error: e2 } = await db.from("notas_fiscais").update({ status, serie: n.Serie ?? null, numero: n.Numero ?? null, chave: so(n.ChaveNF).length === 44 ? so(n.ChaveNF) : null, protocolo: txt(n.NumeroProtocolo),
    mensagem_sefaz: msg, resposta: resto, atualizado_em: new Date().toISOString() }).eq("id", reg.id);
  if (e2) console.error("gravar nota", reg.id, e2.message);
  return { id: reg.id, status, serie: n.Serie, numero: n.Numero, chave: n.ChaveNF, protocolo: n.NumeroProtocolo, ambiente: n.DsTipoAmbiente, mensagem: msg, avisos: j.Avisos || [], pdf: ok ? Base64File || null : null };
}

Deno.serve(async (req: Request) => {
  const org = req.headers.get("origin") || "";
  const cors = { "Access-Control-Allow-Origin": ORIGENS.includes(org) ? org : ORIGENS[0], Vary: "Origin", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type", "Access-Control-Allow-Methods": "POST, OPTIONS" };
  const resp = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, "Content-Type": "application/json" } });
  if (req.method === "OPTIONS") return new Response(null, { headers: cors });
  if (req.method !== "POST") return resp({ erro: "Use POST." }, 405);
  try {
    const db = createClient(Deno.env.get("SUPABASE_URL")!, chaveServidor(), { auth: { persistSession: false, autoRefreshToken: false } });
    const jwt = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
    const { data: u } = await db.auth.getUser(jwt);
    if (!u?.user) return resp({ erro: "Entre no sistema de novo." }, 401);
    const { data: p } = await db.from("perfis").select("papel,ativo").eq("usuario_id", u.user.id).maybeSingle();
    if (!p?.ativo || p.papel !== "gerente") return resp({ erro: "Só o gerente pode fazer isso." }, 403);
    const { data: cfg, error } = await db.from("config").select("*").eq("id", true).single();
    if (error) throw new Error(error.message);
    const b = await req.json().catch(() => ({}));
    let r: unknown;
    if (b.acao === "verificar") r = await verificar(db, cfg);
    else if (b.acao === "teste" && [55, 65].includes(b.modelo)) r = await enviarTeste(db, cfg, b.modelo);
    else return resp({ erro: "Ação desconhecida." }, 400);
    console.log(b.acao, JSON.stringify(r, (k, v) => (k === "pdf" ? !!v : v)).slice(0, 6000));
    return resp(r);
  } catch (e) {
    console.error("falha", (e as Error).message);
    return resp({ erro: e instanceof ErroApi ? e.message : "Erro interno na ligação com o emissor." }, 200);
  }
});
