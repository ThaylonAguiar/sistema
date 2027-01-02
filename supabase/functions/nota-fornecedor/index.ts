// NF-e da loja para o fornecedor: devolução de compra ou remessa em garantia. Prévia em PDF, emissão e consulta de cadastro.
// TRAVADA EM HOMOLOGAÇÃO: o ambiente é fixo aqui (2), igual às outras funções. Consultar e cancelar ficam na nota-fiscal.
import { createClient } from "npm:@supabase/supabase-js@2";

const AMBIENTE = 2; // 1 = produção (NÃO usar antes de concluir os testes), 2 = homologação
const AMB = AMBIENTE === 2 ? "homologacao" : "producao";
const cors = { "Access-Control-Allow-Origin": "https://thaylonaguiar.github.io", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type", "Access-Control-Allow-Methods": "POST, OPTIONS" };
const resp = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, "Content-Type": "application/json" } });
type Obj = Record<string, any>;
const so = (v: unknown) => String(v ?? "").replace(/\D/g, "");
const t = (v: unknown, n = 60) => String(v ?? "").trim().replace(/\s+/g, " ").slice(0, n);
const cent = (v: unknown) => Math.round(Number(v || 0) * 100 + 1e-6);
const br = (c: number) => (c / 100).toFixed(2).replace(".", ",");
const agora = () => new Date().toISOString();
class Aviso extends Error { constructor(m: string, public semResposta = false) { super(m); } }

function mensagem(j: any): string | null {
  if (!j || typeof j !== "object") return j ? String(j) : null;
  const e = j.erros || j.Erros;
  return t(j.Error || j.error, 500) || (Array.isArray(e) && e.length ? e.map((x: Obj) => x.descricao || x.Descricao || x.codigo).join(" · ") : null) || t(j.message || j.Message, 500) || null;
}
async function emissor(metodo: string, corpo: unknown, ms = 90000): Promise<any> {
  const chave = (Deno.env.get("BRASILNFE_TOKEN") || "").trim(); if (!chave) throw new Aviso("O acesso ao emissor não foi encontrado.");
  let r: Response, x: string;
  try { r = await fetch("https://api.brasilnfe.com.br/services/Fiscal/" + metodo, { method: "POST", signal: AbortSignal.timeout(ms), headers: { "Content-Type": "application/json", Accept: "application/json", Token: chave }, body: JSON.stringify(corpo) }); x = await r.text(); }
  catch { throw new Aviso("A Brasil NFe não respondeu.", true); }
  let j: any; try { j = JSON.parse(x); } catch { j = null; }
  if (!r.ok) throw new Aviso(`Brasil NFe respondeu ${r.status}: ${mensagem(j) || x.replace(/<[^>]*>/g, " ").slice(0, 300) || "sem detalhe"}`.replaceAll(chave, "***"), r.status >= 500);
  if (!j || typeof j !== "object") throw new Aviso("A Brasil NFe devolveu uma resposta que não entendi.", true);
  return j;
}
async function ler(q: any) { const { data, error } = await q; if (error) throw new Error(error.message); return data; }
async function gravar(db: any, id: string, up: Obj) { return await ler(db.from("notas_fiscais").update({ ...up, atualizado_em: agora() }).eq("id", id).select("*").single()); }
const arquivo = (b: unknown) => (b ? { base64: String(b), tipo: "pdf" } : null);
const resumo = (n: Obj, arq: unknown = null) => ({ id: n.id, nota_fornecedor_id: n.nota_fornecedor_id, modelo: 55, status: n.status, serie: n.serie, numero: n.numero, chave: n.chave, mensagem: n.mensagem_sefaz, arquivo: arq });

function chaveValida(c: string) { if (!/^\d{44}$/.test(c)) return false; let s = 0, p = 2; for (let i = 42; i >= 0; i--) { s += Number(c[i]) * p; p = p === 9 ? 2 : p + 1; } const r = s % 11; return (r < 2 ? 0 : 11 - r) === Number(c[43]); }

/* Confere tudo antes de montar. Devolve a lista do que falta, em linguagem simples. */
async function conferir(db: any, n: Obj, f: Obj | null, cfg: Obj) {
  const d = n.dados, p: string[] = [], c = d.compra || {}, I: Obj[] = d.itens || [], dev = d.operacao !== "garantia", chave = so(c.chave);
  if (!f) return ["Escolha o fornecedor."];
  if (so(f.cnpj).length !== 14) p.push("Fornecedor: falta o CNPJ.");
  for (const [k, r] of [["logradouro", "a rua"], ["numero", "o número"], ["bairro", "o bairro"], ["municipio", "a cidade"], ["codigo_municipio", "o código da cidade"], ["uf", "a UF"], ["cep", "o CEP"]]) if (!t(f[k])) p.push(`Fornecedor: falta ${r}.`);
  if (Number(f.indicador_ie) === 1 && !so(f.inscricao_estadual)) p.push("Fornecedor: falta a inscrição estadual.");
  if (chave ? !chaveValida(chave) : dev) p.push(chave ? "A chave da nota de compra está errada. Confira os 44 números." : "Falta a chave da nota de compra (44 números).");
  if (chave && chaveValida(chave) && chave.slice(6, 20) !== so(f.cnpj)) p.push("A chave da nota de compra é de outro CNPJ, não deste fornecedor.");
  if (!I.length) p.push("Inclua pelo menos uma peça.");
  const lado = t(f.uf) === t(cfg.uf) ? "5" : "6";
  I.forEach((i, k) => { const q = `Peça ${k + 1} (${t(i.desc, 40) || "sem nome"}): `;
    if (!t(i.desc)) p.push(q + "falta a descrição."); if (!t(i.cod)) p.push(q + "falta o código do fornecedor."); if (so(i.ncm).length !== 8) p.push(q + "o NCM precisa ter 8 números.");
    if (!t(i.un)) p.push(q + "falta a unidade."); if (!(Number(i.q) > 0)) p.push(q + "falta a quantidade."); if (!(Number(i.vu) > 0)) p.push(q + "falta o valor.");
    if (!/^\d{4}$/.test(so(i.cfop)) || so(i.cfop)[0] !== lado) p.push(q + `o CFOP precisa começar com ${lado} (fornecedor de ${t(f.uf) || "?"}).`);
    if (dev && !(Number(i.n) > 0)) p.push(q + "falta o número do item na nota de compra."); if (!t(i.csosn)) p.push(q + "falta o CSOSN.");
    if (!dev && Number(i.icms) > 0) p.push(q + "garantia não leva ICMS destacado (Simples Nacional)."); });
  if (dev && chave && I.every(i => Number(i.qc) > 0)) { // não devolver mais do que comprou, somando as notas já emitidas
    const outras = await ler(db.from("notas_fornecedor").select("id,numero,dados").in("status", ["emitida", "resolvida"]).eq("dados->compra->>chave", chave).neq("id", n.id)), soma: Record<string, number> = {};
    for (const o of outras) if (o.dados.operacao !== "garantia") for (const i of o.dados.itens || []) soma[i.n] = (soma[i.n] || 0) + Number(i.q);
    for (const i of I) { const ja = soma[i.n] || 0; soma[i.n] = ja + Number(i.q); if (soma[i.n] > Number(i.qc) + 1e-6) p.push(`${t(i.desc, 40)}: comprou ${Number(i.qc)}, ${ja ? `já tem ${ja} em outra linha ou nota de devolução e ` : ""}está devolvendo ${Number(i.q)}.`); } }
  return p;
}

function montar(n: Obj, f: Obj, cfg: Obj, ref: string, previa: boolean) {
  const d = n.dados, dev = d.operacao !== "garantia", c = d.compra || {}, chave = so(c.chave), tr = d.transporte || {}, S: Obj = { prod: 0, desc: 0, frete: 0, outras: 0, ipi: 0, st: 0, bc: 0, icms: 0, bcst: 0 };
  const Produtos = d.itens.map((i: Obj) => {
    const prod = cent(Number(i.vu) * Number(i.q)), st = cent(i.st), ipi = cent(i.ipi), v = { prod, desc: cent(i.dsc), frete: cent(i.frete), outras: cent(i.outras), ipi, st, bc: cent(i.bc), icms: cent(i.icms), bcst: cent(i.bcst) };
    for (const k in v) S[k] += (v as Obj)[k];
    return { CodProdutoServico: t(i.cod), NmProduto: t(i.desc, 120), EAN: so(i.ean) || "SEM GTIN", NCM: so(i.ncm), ...(so(i.cest) ? { CEST: so(i.cest) } : {}), CFOP: Number(so(i.cfop)), UnidadeComercial: t(i.un, 6).toUpperCase(), Quantidade: Number(i.q), ValorUnitario: Number(i.vu), ValorTotal: prod / 100,
      ValorDesconto: v.desc / 100, ValorFrete: v.frete / 100, ValorOutrasDespesas: (v.outras + st) / 100, OrigemProduto: Number(i.orig || 0), ...(dev && chave ? { ChaveAcessoReferenciada: chave, NItemReferenciado: Number(i.n) } : {}), ...(t(i.info) ? { InformacaoAdicional: t(i.info, 500) } : {}),
      Imposto: { ICMS: { CodSituacaoTributaria: t(i.csosn), ...(t(i.csosn) === "900" ? { BaseCalculo: v.bc / 100, AliquotaICMS: Number(i.aliq || 0), ValorIcms: v.icms / 100 } : {}) }, PIS: { CodSituacaoTributaria: cfg.pis_cst, Aliquota: 0 }, COFINS: { CodSituacaoTributaria: cfg.cofins_cst, Aliquota: 0 },
        ...(ipi ? { IPI: { ValorIpiDevolvido: ipi / 100, PercentualMercadoriaDevolvida: Number(i.qc) > 0 ? Math.min(100, Math.round(Number(i.q) / Number(i.qc) * 10000) / 100) : 100 } } : {}) } };
  });
  const total = S.prod - S.desc + S.frete + S.outras + S.ipi + S.st, data = t(c.data).split("-").reverse().join("/");
  const obs = [`${dev ? "Devolucao de mercadoria" : "Remessa em garantia"}${chave ? ` referente a NF-e ${t(c.numero)} serie ${t(c.serie)}${data ? " de " + data : ""}, chave ${chave}` : ""}.`, t(d.motivo, 400) && `Motivo: ${t(d.motivo, 400).replace(/[.\s]+$/, "")}.`,
    S.icms && `ICMS da compra: base ${br(S.bc)}, valor ${br(S.icms)}.`, S.ipi && `IPI devolvido: ${br(S.ipi)}.`, S.st && `ICMS-ST da compra: base ${br(S.bcst)}, valor ${br(S.st)}, somado em outras despesas.`, t(n.protocolo) && `Autorizacao do fornecedor: ${t(n.protocolo)}.`,
    "Documento emitido por ME ou EPP optante pelo Simples Nacional. Nao gera direito a credito fiscal de IPI.", t(d.obs, 1500)].filter(Boolean).join(" ");
  const ie = Number(f.indicador_ie ?? 1), tel = so(f.telefone);
  return { total, nota: { TipoAmbiente: AMBIENTE, ModeloDocumento: 55, Finalidade: dev ? 4 : 1, NaturezaOperacao: dev ? "DEVOLUCAO DE COMPRA" : "REMESSA EM GARANTIA", IndicadorPresenca: 0, ConsumidorFinal: false, CalcularIBPT: false, EnviarEmail: false, IdentificadorInterno: ref, Observacao: obs, ValorTotal: total / 100,
    ...(!dev && chave ? { NFReferencia: [chave] } : {}),
    Cliente: { CpfCnpj: so(f.cnpj), NmCliente: AMBIENTE === 2 && !previa ? "NF-E EMITIDA EM AMBIENTE DE HOMOLOGACAO - SEM VALOR FISCAL" : t(f.nome), IndicadorIe: ie, ...(ie === 1 ? { Ie: so(f.inscricao_estadual) } : {}), ...(tel || t(f.email) ? { Contato: { ...(tel ? { Telefone: tel } : {}), ...(t(f.email) ? { Email: t(f.email) } : {}) } } : {}),
      Endereco: { Logradouro: t(f.logradouro), Numero: t(f.numero), ...(t(f.complemento) ? { Complemento: t(f.complemento) } : {}), Bairro: t(f.bairro), CodMunicipio: so(f.codigo_municipio), Municipio: t(f.municipio), Uf: t(f.uf), Cep: so(f.cep), CodPais: 1058, Pais: "BRASIL" } },
    Produtos, Pagamentos: [{ FormaPagamento: "90", VlPago: 0 }],
    Transporte: { ModalidadeFrete: Number(tr.modalidade ?? 9), ...(t(tr.nome) ? { NmTransportador: t(tr.nome), ...(so(tr.cnpj) ? { CNPJ: so(tr.cnpj) } : {}) } : {}), ...(Number(tr.volumes) > 0 ? { Volumes: [{ QuantidadeVolume: Number(tr.volumes), Especie: t(tr.especie) || "VOLUME", ...(Number(tr.peso) > 0 ? { PesoBruto: Number(tr.peso), PesoLiquido: Number(tr.peso) } : {}) }] } : {}) } } };
}

async function rodar(db: any, acao: string, id: string) {
  const n = await ler(db.from("notas_fornecedor").select("*").eq("id", id).maybeSingle()); if (!n || n.status === "excluida") throw new Aviso("Nota não encontrada.");
  const [f, cfg, viva] = await Promise.all([n.fornecedor_id ? ler(db.from("fornecedores").select("*").eq("id", n.fornecedor_id).maybeSingle()) : null, ler(db.from("config").select("*").eq("id", true).single()),
    ler(db.from("notas_fiscais").select("id").eq("nota_fornecedor_id", id).eq("ambiente", AMB).in("status", ["processando", "autorizada", "contingencia"]).limit(1))]);
  if (viva[0]) throw new Aviso("Esta devolução já tem nota. Use Consultar situação.");
  const problemas = await conferir(db, n, f, cfg); if (problemas.length) return { status: "pendente", problemas };
  const ref = `F${n.numero}-${Date.now()}`, { nota } = montar(n, f!, cfg, ref, acao === "previa");
  if (acao === "previa") {
    const j = await emissor("PreVisualizarNotaFiscal", { notaFiscal: { TipoAmbiente: AMBIENTE, ModeloDocumento: 55, Lote: 1, nFInfos: [nota] }, TipoArquivo: 2, TipoEnvio: 1, mostrarTarjaPreVisualizacao: true });
    if (!j.Base64File) { console.log("previa sem arquivo", JSON.stringify(j).slice(0, 1500)); throw new Aviso("Não consegui montar a prévia: " + (mensagem(j) || "a Brasil NFe não devolveu o PDF.")); }
    if (j.Base64Xml) { try { console.log("previa xml", new TextDecoder().decode(Uint8Array.from(atob(j.Base64Xml), c => c.charCodeAt(0))).slice(0, 7000)); } catch { /* só para conferência */ } }
    await ler(db.from("notas_fornecedor").update({ previa_em: agora() }).eq("id", id));
    return { status: "previa", arquivo: arquivo(j.Base64File) };
  }
  const { data: reg, error } = await db.from("notas_fiscais").insert({ nota_fornecedor_id: id, modelo: 55, ambiente: AMB, status: "processando", ref_emissor: ref, enviado: nota }).select("*").single();
  if (error) throw new Aviso(error.code === "23505" ? "Esta devolução já tem nota. Use Consultar situação." : "Não consegui registrar a nota.");
  let j: any;
  try { j = await emissor("EnviarNotaFiscal", nota); }
  catch (e) { return resumo(await gravar(db, reg.id, { status: (e as Aviso).semResposta ? "processando" : "erro", mensagem_sefaz: (e as Error).message })); }
  const x = j.ReturnNF || {}, ok = x.Ok === true, { Base64File, ...resto } = j as Obj, conting = ok && !t(x.NumeroProtocolo), fora = [108, 109].includes(Number(x.CodStatusRespostaSefaz));
  if (conting) resto.Base64File = Base64File;
  return resumo(await gravar(db, reg.id, { status: conting ? "contingencia" : ok ? "autorizada" : x.CodStatusRespostaSefaz && !fora ? "rejeitada" : "erro", contingencia: conting, serie: x.Serie ?? null, numero: x.Numero ?? null, chave: so(x.ChaveNF).length === 44 ? so(x.ChaveNF) : null,
    protocolo: t(x.NumeroProtocolo) || null, mensagem_sefaz: [x.CodStatusRespostaSefaz || null, t(x.DsStatusRespostaSefaz, 500) || null, mensagem(j)].filter(Boolean).join(" · ") || "Sem mensagem", resposta: resto }), ok ? arquivo(Base64File) : null);
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: cors });
  if (req.method !== "POST") return resp({ erro: "Use POST." }, 405);
  try {
    let sk = ""; try { sk = JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") || "{}").default || ""; } catch { /* usa a antiga */ }
    const db = createClient(Deno.env.get("SUPABASE_URL")!, sk || Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false, autoRefreshToken: false } });
    const { data: u } = await db.auth.getUser((req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "")); if (!u?.user) return resp({ erro: "Entre no sistema de novo." }, 401);
    const { data: p } = await db.from("perfis").select("papel,ativo").eq("usuario_id", u.user.id).maybeSingle(); if (!p?.ativo) return resp({ erro: "Usuário sem acesso." }, 403);
    const b = await req.json().catch(() => ({})); let r: any;
    if (b.acao === "cadastro" && so(b.cnpj).length === 14 && /^[A-Z]{2}$/.test(String(b.uf))) {
      const j = await emissor("ConsultarCadastroSefaz", { cpfCnpjIe: so(b.cnpj), uf: b.uf }, 30000), g = (k: string) => j[k] ?? j[k[0].toUpperCase() + k.slice(1)];
      r = { ie: so(g("ie")) || null, situacao: g("situacao") ?? null, nome: g("razaoSocial") || null, regime: g("regimeApuracao") || null, mensagem: g("mensagem") || mensagem(j) };
    } else if (["previa", "emitir"].includes(b.acao) && /^[0-9a-f-]{36}$/i.test(String(b.id || ""))) r = await rodar(db, b.acao, b.id);
    else return resp({ erro: "Ação desconhecida." }, 400);
    console.log(b.acao, JSON.stringify(r, (k, v) => (k === "arquivo" ? (v ? v.tipo : null) : v)).slice(0, 2000));
    return resp(r);
  } catch (e) { console.error("falha", (e as Error).message); return resp({ erro: e instanceof Aviso ? e.message : "Erro interno na ligação com o emissor." }); }
});
