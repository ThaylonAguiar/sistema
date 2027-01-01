// Ligação do sistema da loja com a Brasil NFe.
// TRAVADA EM HOMOLOGAÇÃO: o ambiente é fixo aqui (2) e não vem do navegador nem do banco.
// O token fica no secret BRASILNFE_TOKEN e nunca é devolvido nem escrito no log.
import { createClient } from "npm:@supabase/supabase-js@2";

const AMBIENTE = 2; // 1 = produção (NÃO usar antes de concluir os testes), 2 = homologação
const AMB = AMBIENTE === 2 ? "homologacao" : "producao";
const API = "https://api.brasilnfe.com.br/services/Fiscal/";
const ORIGENS = ["https://thaylonaguiar.github.io"];
type Obj = Record<string, any>;

const chaveServidor = () => {
  try { const k = JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") || "{}"); if (k.default) return k.default as string; } catch { /* usa a antiga */ }
  return Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
};
const so = (v: unknown) => String(v ?? "").replace(/\D/g, "");
const txt = (v: unknown) => (v == null || String(v).trim() === "" ? null : String(v).trim());
const cent = (v: unknown) => Math.round(Number(v || 0) * 100 + 1e-6);
const VIVAS = ["processando", "autorizada", "contingencia"];
const agora = () => new Date().toISOString();

class ErroApi extends Error { constructor(m: string, public semResposta = false) { super(m); } }

async function brasilnfe(metodo: string, corpo: unknown, ms = 90000): Promise<any> {
  const token = (Deno.env.get("BRASILNFE_TOKEN") || "").trim();
  if (!token) throw new ErroApi("O token não foi encontrado. Confira se o secret se chama BRASILNFE_TOKEN.");
  let r: Response, t: string;
  try {
    r = await fetch(API + metodo, { method: "POST", signal: AbortSignal.timeout(ms), headers: { "Content-Type": "application/json", Accept: "application/json", Token: token }, body: JSON.stringify(corpo) });
    t = await r.text();
  } catch { throw new ErroApi("A Brasil NFe não respondeu.", true); }
  let j: any; try { j = JSON.parse(t); } catch { j = null; }
  if (!r.ok) throw new ErroApi(`Brasil NFe respondeu ${r.status}: ${mensagem(j) || t.replace(/<[^>]*>/g, " ").slice(0, 300) || "sem detalhe"}`.replaceAll(token, "***"), r.status >= 500);
  if (!j || typeof j !== "object") throw new ErroApi("A Brasil NFe devolveu uma resposta que não entendi.", true);
  return j;
}
function mensagem(j: any): string | null {
  if (!j || typeof j !== "object") return txt(j);
  const e = j.erros || j.Erros;
  return txt(j.Error) || txt(j.error) || (Array.isArray(e) && e.length ? e.map((x: Obj) => x.descricao || x.Descricao || x.codigo).join(" · ") : null) || txt(j.message) || txt(j.Message);
}
// documento para imprimir: PDF (NF-e) ou HTML (NFC-e)
const arquivo = (b: unknown) => (txt(b) ? { base64: String(b), tipo: String(b).startsWith("JVBER") ? "pdf" : "html" } : null);

async function verificar() {
  const um = async (ModeloDocumento: number) => { try { const v = await brasilnfe("ConsultarStatusSefaz", { ModeloDocumento }, 40000);
    return { codigo: v.CodStatusRespostaSefaz ?? null, texto: txt(v.DsStatusRespostaSefaz) || mensagem(v), estado: v.DsEstadoEmitente ?? null }; } catch (e) { return { erro: (e as Error).message }; } };
  const [sefaz_nfe, sefaz_nfce] = await Promise.all([um(55), um(65)]);
  return { sefaz_nfe, sefaz_nfce };
}

// reparte um valor (em centavos) entre os itens, na proporção do valor de cada um, sem passar do limite de cada item
function repartir(total: number, pesos: number[], limitar: boolean) {
  const soma = pesos.reduce((a, b) => a + b, 0), r = pesos.map(p => (soma ? Math.floor(total * p / soma) : 0));
  let falta = total - r.reduce((a, b) => a + b, 0);
  for (let i = 0; falta > 0 && i < r.length; i++) { const cabe = limitar ? Math.min(falta, pesos[i] - r[i]) : falta; if (cabe > 0) { r[i] += cabe; falta -= cabe; } }
  return r;
}
const FORMAS: Record<string, string> = { dinheiro: "01", cartao_credito: "03", cartao_debito: "04", pix: "20", credito_cliente: "21" }; // 20 = Pix estático (chave/QR fixo)

/* d = { venda, itens, cliente, pagamentos }: itens com preco_unitario, quantidade e desconto do item */
function montarNota(d: Obj, cfg: Obj, ref: string) {
  const v = d.venda, modelo = v.documento === "nfe" ? 55 : 65, t2 = (x: unknown) => String(x ?? "").trim();
  const bruto = d.itens.map((i: Obj) => cent(Number(i.preco_unitario) * Number(i.quantidade))), dItem = d.itens.map((i: Obj) => cent(i.desconto));
  const liq = bruto.map((b: number, k: number) => b - dItem[k]), dGeral = repartir(cent(v.desconto), liq, true), acr = repartir(cent(v.acrescimo), liq, false);
  const total = liq.reduce((a: number, b: number) => a + b, 0) - cent(v.desconto) + cent(v.acrescimo);
  if (total !== cent(v.total)) throw new ErroApi(`A soma dos itens (${(total / 100).toFixed(2)}) não bate com o total da venda (${Number(v.total).toFixed(2)}).`);
  const c = d.cliente, doc = so(c?.cpf_cnpj) || so(v.cpf_nota);
  let Cliente: Obj | undefined;
  if (modelo === 55) Cliente = { CpfCnpj: doc, NmCliente: AMBIENTE === 2 ? "NF-E EMITIDA EM AMBIENTE DE HOMOLOGACAO - SEM VALOR FISCAL" : t2(c.nome).slice(0, 60), IndicadorIe: Number(c.indicador_ie || 9),
    ...(txt(c.inscricao_estadual) && Number(c.indicador_ie) !== 2 ? { Ie: so(c.inscricao_estadual) } : {}),
    Endereco: { Logradouro: t2(c.logradouro).slice(0, 60), Numero: t2(c.numero), ...(txt(c.complemento) ? { Complemento: t2(c.complemento).slice(0, 60) } : {}), Bairro: t2(c.bairro).slice(0, 60), CodMunicipio: so(c.codigo_municipio), Municipio: t2(c.municipio), Uf: t2(c.uf), Cep: so(c.cep), CodPais: 1058, Pais: "BRASIL" } };
  else if (doc) Cliente = { CpfCnpj: doc, IndicadorIe: 9, ...(c ? { NmCliente: t2(c.nome).slice(0, 60) } : {}) };
  let troco = cent(v.troco);
  const pg = [...d.pagamentos].sort((a: Obj, b: Obj) => Number(b.forma === "dinheiro") - Number(a.forma === "dinheiro"));
  return { TipoAmbiente: AMBIENTE, ModeloDocumento: modelo, Finalidade: 1, NaturezaOperacao: "VENDA DE MERCADORIA", IndicadorPresenca: 1, ConsumidorFinal: modelo === 65 || v.consumidor_final !== false,
    CalcularIBPT: true, EnviarEmail: false, IdentificadorInterno: ref, Observacao: d.obs || `Venda ${v.numero}`, ValorTotal: total / 100, ...(Cliente ? { Cliente } : {}),
    Produtos: d.itens.map((i: Obj, k: number) => ({ CodProdutoServico: t2(i.codigo).slice(0, 60), NmProduto: t2(i.descricao).slice(0, 120), EAN: txt(i.gtin) || "SEM GTIN", NCM: t2(i.ncm), ...(t2(i.cest) ? { CEST: t2(i.cest) } : {}),
      CFOP: Number(i.cfop), UnidadeComercial: t2(i.unidade) || "UN", Quantidade: Number(i.quantidade), ValorUnitario: Number(i.preco_unitario), ValorTotal: bruto[k] / 100,
      ValorDesconto: (dItem[k] + dGeral[k]) / 100, ValorOutrasDespesas: acr[k] / 100, OrigemProduto: Number(i.origem || 0),
      Imposto: { ICMS: { CodSituacaoTributaria: t2(i.csosn) }, PIS: { CodSituacaoTributaria: t2(cfg.pis_cst), Aliquota: 0 }, COFINS: { CodSituacaoTributaria: t2(cfg.cofins_cst), Aliquota: 0 },
        ...(modelo === 55 ? { IPI: { CodSituacaoTributaria: t2(cfg.ipi_cst), CodEnquadramento: t2(cfg.ipi_cenq), Aliquota: 0 } } : {}) } })),
    Pagamentos: pg.map((p: Obj) => { const tr = troco; troco = 0; const cartao = ["cartao_credito", "cartao_debito", "pix"].includes(p.forma);
      return { IndicadorPagamento: 0, FormaPagamento: FORMAS[p.forma], VlPago: Number(p.valor), ...(tr ? { VlTroco: tr / 100 } : {}), ...(cartao ? { TipoIntegracao: false } : {}) }; }),
    Transporte: { ModalidadeFrete: 9 } };
}

const resumo = (n: Obj, arq: unknown = null) => ({ id: n.id, venda_id: n.venda_id, modelo: n.modelo, status: n.status, serie: n.serie, numero: n.numero, chave: n.chave, protocolo: n.protocolo, mensagem: n.mensagem_sefaz, arquivo: arq });
async function gravar(db: any, id: string, up: Obj) {
  const { data, error } = await db.from("notas_fiscais").update({ ...up, atualizado_em: agora() }).eq("id", id).select("*").single();
  if (error) { console.error("gravar nota", id, error.message); throw new ErroApi("A nota foi enviada, mas não consegui gravar o resultado. Use Consultar situação."); }
  return data;
}

async function transmitir(db: any, modelo: number, ref: string, nota: Obj, venda_id: string | null) {
  // registra antes de enviar: se a conexão cair, a tentativa não some
  const { data: reg, error } = await db.from("notas_fiscais").insert({ venda_id, modelo, ambiente: AMB, status: "processando", ref_emissor: ref, enviado: nota }).select("*").single();
  if (error) throw new ErroApi(error.code === "23505" ? "Esta venda já tem uma nota em andamento. Use Consultar situação." : error.message.includes("VENDA_NAO_FINALIZADA") ? "A venda não está finalizada." : "Não consegui registrar a nota.");
  let j: any;
  try { j = await brasilnfe("EnviarNotaFiscal", nota); }
  // sem resposta = pode ter sido autorizada: fica "processando" e só a consulta resolve
  catch (e) { return resumo(await gravar(db, reg.id, { status: (e as ErroApi).semResposta ? "processando" : "erro", mensagem_sefaz: (e as Error).message })); }
  const n = j.ReturnNF || {}, ok = n.Ok === true, { Base64File, ...resto } = j as Obj;
  const msg = [n.CodStatusRespostaSefaz || null, txt(n.DsStatusRespostaSefaz), mensagem(j)].filter(Boolean).join(" · ") || "Sem mensagem";
  // autorizada sem protocolo = emitida em contingência (SEFAZ fora): vale, e a Brasil NFe transmite depois
  const conting = ok && !txt(n.NumeroProtocolo), fora = [108, 109].includes(Number(n.CodStatusRespostaSefaz));
  if (conting) resto.Base64File = Base64File; // guarda para reimprimir enquanto não transmite
  return resumo(await gravar(db, reg.id, { status: conting ? "contingencia" : ok ? "autorizada" : n.CodStatusRespostaSefaz && !fora ? "rejeitada" : "erro", contingencia: conting, serie: n.Serie ?? null, numero: n.Numero ?? null, chave: so(n.ChaveNF).length === 44 ? so(n.ChaveNF) : null,
    protocolo: txt(n.NumeroProtocolo), mensagem_sefaz: msg, resposta: resto }), ok ? arquivo(Base64File) : null);
}

/* Pergunta à Brasil NFe como está a nota (pela referência que enviamos) e acerta o nosso registro. */
async function consultar(db: any, n: Obj) {
  const j = await brasilnfe("ConsultarNotaFiscal", { IdentificadorInterno: n.ref_emissor, TipoAmbiente: AMBIENTE, ModeloDocumento: n.modelo, RetornarArquivos: true }, 60000);
  const x = j.Nota;
  if (j.Encontrada === false && !mensagem(j)) {
    if (n.status !== "processando") return resumo(n, n.status === "contingencia" ? arquivo(n.resposta?.Base64File) : null);
    if (Date.now() - Date.parse(n.criado_em) < 180000) return resumo({ ...n, mensagem_sefaz: "Ainda sem resposta. Consulte de novo em alguns minutos." });
    return resumo(await gravar(db, n.id, { status: "erro", mensagem_sefaz: "A nota não chegou à Brasil NFe. Pode emitir de novo." }));
  }
  if (!x?.Status) return resumo({ ...n, mensagem_sefaz: mensagem(j) || "A consulta não trouxe a situação da nota." });
  let st = ({ 1: "autorizada", 2: "cancelada", 3: "rejeitada", 4: "denegada", 5: "processando" } as Obj)[x.Status] || n.status;
  if (n.status === "contingencia" && (st === "processando" || (st === "autorizada" && !txt(x.NumeroProtocolo)))) st = "contingencia"; // ainda não transmitida
  const up: Obj = { status: st, mensagem_sefaz: [x.CodStatusResposta || null, txt(x.DsStatusResposta) || txt(x.DsStatus)].filter(Boolean).join(" · ") };
  if (x.Serie) up.serie = Number(x.Serie); if (x.Numero) up.numero = x.Numero; if (txt(x.NumeroProtocolo) && !n.protocolo) up.protocolo = txt(x.NumeroProtocolo);
  if (so(x.Chave).length === 44) up.chave = so(x.Chave);
  if (txt(x.Base64Xml) && (!n.resposta?.Base64Xml || (n.status === "contingencia" && st === "autorizada"))) up.resposta = { ...(n.resposta || {}), Base64Xml: x.Base64Xml };
  if (st === "cancelada" && !n.cancelada_em) up.cancelada_em = agora();
  return resumo(await gravar(db, n.id, up), arquivo(x.Base64File) || (st === "contingencia" ? arquivo(n.resposta?.Base64File) : null));
}

async function emitir(db: any, cfg: Obj, venda_id: string) {
  const { data: vivas } = await db.from("notas_fiscais").select("*").eq("venda_id", venda_id).eq("ambiente", AMB).in("status", VIVAS).limit(1);
  if (vivas?.[0]) { const n = vivas[0]; try { return await consultar(db, n); } catch (e) { return resumo({ ...n, mensagem_sefaz: n.status === "processando" ? (e as Error).message : n.mensagem_sefaz }); } }
  const { data: d, error } = await db.rpc("preparar_nota", { p_venda: venda_id });
  if (error) throw new Error(error.message);
  if (d.problemas.length) return { venda_id, status: "pendente", problemas: d.problemas };
  const ref = `V${d.venda.numero}-${Date.now()}`, nota = montarNota(d, cfg, ref);
  return await transmitir(db, nota.ModeloDocumento, ref, nota, venda_id);
}

async function cancelar(db: any, n: Obj, motivo: string) {
  if (n.status !== "autorizada") throw new ErroApi(n.status === "contingencia" ? "Esta nota ainda não foi transmitida à SEFAZ. Espere a transmissão para cancelar." : "Só dá para cancelar nota autorizada.");
  let j: any;
  try { j = await brasilnfe("CancelarNotaFiscal", { ChaveNF: n.chave, NumeroProtocolo: n.protocolo, Justificativa: motivo, TipoAmbiente: AMBIENTE, TipoDocumento: 0, NumeroSequencial: 1 }); }
  catch (e) { if ((e as ErroApi).semResposta) throw new ErroApi("Sem resposta do cancelamento. Use Consultar situação antes de tentar de novo."); throw e; }
  const { Base64File: _f, ...resto } = j, cod = Number(j.CodStatusRespostaSefaz), msg = [cod || null, txt(j.DsMotivo), mensagem(j)].filter(Boolean).join(" · ") || "Sem mensagem";
  if (![135, 136, 155].includes(cod)) { await gravar(db, n.id, { cancelamento: resto }); return { ...resumo(n), cancelou: false, mensagem: msg }; }
  return { ...resumo(await gravar(db, n.id, { status: "cancelada", cancelada_em: agora(), motivo_cancelamento: motivo, cancelamento: resto, mensagem_sefaz: msg })), cancelou: true };
}

async function enviarTeste(db: any, cfg: Obj, modelo: 55 | 65) {
  const { data: its, error } = await db.from("itens").select("titulo,referencia,ncm,cest,csosn,origem,unidade,item_marcas!inner(marca,codigo,ativo)").eq("ativo", true).eq("item_marcas.ativo", true).eq("ncm", "87089300").not("cest", "is", null).order("titulo").limit(1);
  if (error) throw new Error(error.message);
  const it = its?.[0]; if (!it) throw new ErroApi("Não achei o atuador de embreagem com NCM e CEST no cadastro.");
  const m = it.item_marcas[0], ref = `T${modelo}-${Date.now()}`;
  // CPF de exemplo da documentação da Brasil NFe
  const cliente = modelo === 55 ? { cpf_cnpj: "12345678909", nome: "TESTE", indicador_ie: 9, logradouro: "RUA DE TESTE", numero: "1", bairro: "CENTRO", codigo_municipio: "5205497", municipio: "CIDADE OCIDENTAL", uf: "GO", cep: "72880000" } : null;
  const nota = montarNota({ obs: "Teste do sistema da loja em homologacao. Sem valor fiscal.", cliente, venda: { documento: modelo === 55 ? "nfe" : "nfce", total: 10, desconto: 0, acrescimo: 0, troco: 0, consumidor_final: true },
    itens: [{ ...it, codigo: m.codigo || it.referencia, descricao: `${it.titulo} - ${m.marca} ${m.codigo || ""}`, cfop: cfg.cfop_sem_st_dentro, quantidade: 1, preco_unitario: 10, desconto: 0 }], pagamentos: [{ forma: "dinheiro", valor: 10 }] }, cfg, ref);
  return await transmitir(db, modelo, ref, nota, null);
}

Deno.serve(async (req: Request) => {
  const org = req.headers.get("origin") || "";
  const cors = { "Access-Control-Allow-Origin": ORIGENS.includes(org) ? org : ORIGENS[0], Vary: "Origin", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type", "Access-Control-Allow-Methods": "POST, OPTIONS" };
  const resp = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, "Content-Type": "application/json" } });
  if (req.method === "OPTIONS") return new Response(null, { headers: cors });
  if (req.method !== "POST") return resp({ erro: "Use POST." }, 405);
  try {
    const db = createClient(Deno.env.get("SUPABASE_URL")!, chaveServidor(), { auth: { persistSession: false, autoRefreshToken: false } });
    const { data: u } = await db.auth.getUser((req.headers.get("authorization") || "").replace(/^Bearer\s+/i, ""));
    if (!u?.user) return resp({ erro: "Entre no sistema de novo." }, 401);
    const { data: p } = await db.from("perfis").select("papel,ativo").eq("usuario_id", u.user.id).maybeSingle();
    if (!p?.ativo) return resp({ erro: "Usuário sem acesso." }, 403);
    const b = await req.json().catch(() => ({})), id = /^[0-9a-f-]{36}$/i.test(String(b.id || "")) ? b.id : null;
    if (!["emitir", "consultar"].includes(b.acao) && p.papel !== "gerente") return resp({ erro: "Só o gerente pode fazer isso." }, 403);
    const { data: cfg, error } = await db.from("config").select("*").eq("id", true).single();
    if (error) throw new Error(error.message);
    const nota = async () => { const { data } = await db.from("notas_fiscais").select("*").eq("id", id).eq("ambiente", AMB).maybeSingle(); if (!data) throw new ErroApi("Nota não encontrada."); return data; };
    let r: unknown;
    if (b.acao === "verificar") r = await verificar();
    else if (b.acao === "teste" && [55, 65].includes(b.modelo)) r = await enviarTeste(db, cfg, b.modelo);
    else if (b.acao === "emitir" && id) r = await emitir(db, cfg, id);
    else if (b.acao === "consultar" && id) r = await consultar(db, await nota());
    else if (b.acao === "cancelar" && id) {
      const motivo = String(b.motivo || "").trim().replace(/\s+/g, " ").slice(0, 255);
      if (motivo.length < 15) return resp({ erro: "Escreva o motivo com pelo menos 15 letras." });
      r = await cancelar(db, await nota(), motivo);
    } else return resp({ erro: "Ação desconhecida." }, 400);
    console.log(b.acao, JSON.stringify(r, (k, v) => (k === "arquivo" ? (v ? v.tipo : null) : v)).slice(0, 3000));
    return resp(r);
  } catch (e) {
    console.error("falha", (e as Error).message);
    return resp({ erro: e instanceof ErroApi ? e.message : "Erro interno na ligação com o emissor." });
  }
});
