// Nota de devolução (NF-e de ENTRADA emitida pela loja, ligada à nota da venda) e carta de correção da NF-e.
// TRAVADA EM HOMOLOGAÇÃO: o ambiente é fixo aqui (2), igual à função nota-fiscal. Consultar e cancelar ficam na nota-fiscal.
import { createClient } from "npm:@supabase/supabase-js@2";

const AMBIENTE = 2; // 1 = produção (NÃO usar antes de concluir os testes), 2 = homologação
const AMB = AMBIENTE === 2 ? "homologacao" : "producao";
const API = "https://api.brasilnfe.com.br/services/Fiscal/";
const cors = { "Access-Control-Allow-Origin": "https://thaylonaguiar.github.io", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type", "Access-Control-Allow-Methods": "POST, OPTIONS" };
const resp = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, "Content-Type": "application/json" } });
type Obj = Record<string, any>;
function chaveServidor() { try { const k = JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") || "{}"); if (k.default) return k.default as string; } catch { /* usa a antiga */ } return Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!; }
const so = (v: unknown) => String(v ?? "").replace(/\D/g, "");
const txt = (v: unknown) => (v == null || String(v).trim() === "" ? null : String(v).trim());
const cent = (v: unknown) => Math.round(Number(v || 0) * 100 + 1e-6);
const agora = () => new Date().toISOString();
class Aviso extends Error { constructor(m: string, public semResposta = false) { super(m); } }

function mensagem(j: any): string | null {
  if (!j || typeof j !== "object") return txt(j);
  const e = j.erros || j.Erros;
  return txt(j.Error) || txt(j.error) || (Array.isArray(e) && e.length ? e.map((x: Obj) => x.descricao || x.Descricao || x.codigo).join(" · ") : null) || txt(j.message) || txt(j.Message);
}
async function brasilnfe(metodo: string, corpo: unknown, ms = 90000): Promise<any> {
  const token = (Deno.env.get("BRASILNFE_TOKEN") || "").trim(); if (!token) throw new Aviso("O token do emissor não foi encontrado.");
  let r: Response, t: string;
  try { r = await fetch(API + metodo, { method: "POST", signal: AbortSignal.timeout(ms), headers: { "Content-Type": "application/json", Accept: "application/json", Token: token }, body: JSON.stringify(corpo) }); t = await r.text(); }
  catch { throw new Aviso("A Brasil NFe não respondeu.", true); }
  let j: any; try { j = JSON.parse(t); } catch { j = null; }
  if (!r.ok) throw new Aviso(`Brasil NFe respondeu ${r.status}: ${mensagem(j) || t.replace(/<[^>]*>/g, " ").slice(0, 300) || "sem detalhe"}`.replaceAll(token, "***"), r.status >= 500);
  if (!j || typeof j !== "object") throw new Aviso("A Brasil NFe devolveu uma resposta que não entendi.", true);
  return j;
}
const arquivo = (b: unknown) => (txt(b) ? { base64: String(b), tipo: String(b).startsWith("JVBER") ? "pdf" : "html" } : null);
const resumo = (n: Obj, arq: unknown = null) => ({ id: n.id, devolucao_id: n.devolucao_id, modelo: n.modelo, status: n.status, serie: n.serie, numero: n.numero, chave: n.chave, protocolo: n.protocolo, mensagem: n.mensagem_sefaz, arquivo: arq });
async function gravar(db: any, id: string, up: Obj) {
  const { data, error } = await db.from("notas_fiscais").update({ ...up, atualizado_em: agora() }).eq("id", id).select("*").single();
  if (error) { console.error("gravar", id, error.message); throw new Aviso("O envio foi feito, mas não consegui gravar o resultado. Use Consultar situação."); }
  return data;
}
async function ler(q: any) { const { data, error } = await q; if (error) throw new Error(error.message); return data; }

const completo = (c: Obj | null) => !!c && [11, 14].includes(so(c.cpf_cnpj).length) && [c.nome, c.logradouro, c.numero, c.bairro, c.municipio, c.uf, c.cep, c.codigo_municipio].every(txt);
const pessoa = (c: Obj, ie: number) => ({ CpfCnpj: so(c.cpf_cnpj ?? c.cnpj), NmCliente: AMBIENTE === 2 ? "NF-E EMITIDA EM AMBIENTE DE HOMOLOGACAO - SEM VALOR FISCAL" : String(c.nome ?? c.razao_social).trim().slice(0, 60), IndicadorIe: ie, ...(ie === 1 ? { Ie: so(c.inscricao_estadual) } : {}),
  Endereco: { Logradouro: String(c.logradouro).trim().slice(0, 60), Numero: String(c.numero).trim(), ...(txt(c.complemento) ? { Complemento: String(c.complemento).trim().slice(0, 60) } : {}), Bairro: String(c.bairro).trim().slice(0, 60), CodMunicipio: so(c.codigo_municipio), Municipio: String(c.municipio).trim(), Uf: String(c.uf).trim(), Cep: so(c.cep), CodPais: 1058, Pais: "BRASIL" } });

/* Espelha a nota da venda: mesmos produtos, NCM, CSOSN e valor de cada peça. Sem cadastro completo do cliente, a própria loja entra como destinatária. */
function montar(d: Obj, dev: Obj[], itensVenda: Obj[], orig: Obj, cli: Obj | null, cfg: Obj, ref: string) {
  const usaCli = completo(cli), ufFora = usaCli && String(cli!.uf).trim() !== String(cfg.uf).trim();
  const soma = dev.reduce((a, i) => a + cent(i.valor), 0), sobra = soma - cent(d.valor); // centavo de arredondamento
  const Produtos = dev.map((i, k) => {
    const nItem = itensVenda.findIndex(v => v.id === i.venda_item_id) + 1, o = orig.enviado?.Produtos?.[nItem - 1];
    if (!o) throw new Aviso("Não achei a peça na nota da venda.");
    const bruto = cent(Number(o.ValorUnitario) * Number(i.quantidade)), liq = cent(i.valor) - (k === 0 ? sobra : 0), dif = bruto - liq;
    return { CodProdutoServico: o.CodProdutoServico, NmProduto: o.NmProduto, EAN: o.EAN, NCM: o.NCM, ...(o.CEST ? { CEST: o.CEST } : {}), CFOP: ufFora ? 2202 : 1202, UnidadeComercial: o.UnidadeComercial, Quantidade: Number(i.quantidade), ValorUnitario: o.ValorUnitario, ValorTotal: bruto / 100,
      ValorDesconto: Math.max(0, dif) / 100, ValorOutrasDespesas: Math.max(0, -dif) / 100, OrigemProduto: o.OrigemProduto, ChaveAcessoReferenciada: orig.chave, NItemReferenciado: nItem,
      Imposto: { ICMS: { CodSituacaoTributaria: o.Imposto.ICMS.CodSituacaoTributaria }, PIS: { CodSituacaoTributaria: cfg.pis_cst, Aliquota: 0 }, COFINS: { CodSituacaoTributaria: cfg.cofins_cst, Aliquota: 0 } } };
  });
  return { TipoAmbiente: AMBIENTE, ModeloDocumento: 55, Finalidade: 4, NaturezaOperacao: "DEVOLUCAO DE VENDA", IndicadorPresenca: 1, ConsumidorFinal: usaCli, CalcularIBPT: false, EnviarEmail: false, IdentificadorInterno: ref,
    Observacao: `Devolucao ${d.numero} referente a ${Number(orig.modelo) === 55 ? "NF-e" : "NFC-e"} ${orig.numero} serie ${orig.serie}, chave ${orig.chave}.${usaCli ? "" : " Consumidor final nao identificado; nota de entrada emitida pela propria empresa."}`,
    ValorTotal: cent(d.valor) / 100, Cliente: usaCli ? pessoa(cli!, 9) : pessoa(cfg, 1), Produtos, Pagamentos: [{ FormaPagamento: "90", VlPago: 0 }], Transporte: { ModalidadeFrete: 9 } };
}

async function emitir(db: any, cfg: Obj, id: string) {
  const d = await ler(db.from("devolucoes").select("*").eq("id", id).maybeSingle()); if (!d || d.status !== "feita") throw new Aviso("Devolução não encontrada ou cancelada.");
  if (!(Number(d.valor) > 0)) throw new Aviso("Devolução sem valor não gera nota.");
  const orig = (await ler(db.from("notas_fiscais").select("*").eq("venda_id", d.venda_id).eq("ambiente", AMB).eq("status", "autorizada").limit(1)))[0];
  if (!orig?.chave) throw new Aviso("A venda não tem nota autorizada. Sem nota da venda não há nota de devolução.");
  const cli = d.cliente_id ? await ler(db.from("clientes").select("*").eq("id", d.cliente_id).maybeSingle()) : null;
  if (cli && Number(cli.indicador_ie) === 1) throw new Aviso("Este cliente tem inscrição estadual: é ele quem emite a nota de devolução para a loja. Peça a nota a ele.");
  const [dev, itens] = await Promise.all([ler(db.from("devolucao_itens").select("*").eq("devolucao_id", id).order("id")), ler(db.from("venda_itens").select("id").eq("venda_id", d.venda_id).order("id"))]);
  const ref = `D${d.numero}-${Date.now()}`, nota = montar(d, dev, itens, orig, cli, cfg, ref);
  const { data: reg, error } = await db.from("notas_fiscais").insert({ devolucao_id: id, modelo: 55, ambiente: AMB, status: "processando", ref_emissor: ref, enviado: nota }).select("*").single();
  if (error) throw new Aviso(error.code === "23505" ? "Esta devolução já tem nota. Consulte a situação dela." : "Não consegui registrar a nota.");
  let j: any;
  try { j = await brasilnfe("EnviarNotaFiscal", nota); }
  catch (e) { return resumo(await gravar(db, reg.id, { status: (e as Aviso).semResposta ? "processando" : "erro", mensagem_sefaz: (e as Error).message })); }
  const n = j.ReturnNF || {}, ok = n.Ok === true, { Base64File, ...resto } = j as Obj, conting = ok && !txt(n.NumeroProtocolo), fora = [108, 109].includes(Number(n.CodStatusRespostaSefaz));
  if (conting) resto.Base64File = Base64File;
  return resumo(await gravar(db, reg.id, { status: conting ? "contingencia" : ok ? "autorizada" : n.CodStatusRespostaSefaz && !fora ? "rejeitada" : "erro", contingencia: conting, serie: n.Serie ?? null, numero: n.Numero ?? null, chave: so(n.ChaveNF).length === 44 ? so(n.ChaveNF) : null,
    protocolo: txt(n.NumeroProtocolo), mensagem_sefaz: [n.CodStatusRespostaSefaz || null, txt(n.DsStatusRespostaSefaz), mensagem(j)].filter(Boolean).join(" · ") || "Sem mensagem", resposta: resto }), ok ? arquivo(Base64File) : null);
}

/* A carta nova substitui a anterior: o texto precisa trazer todas as correções da nota. */
async function carta(db: any, id: string, texto: string) {
  const n = await ler(db.from("notas_fiscais").select("*").eq("id", id).eq("ambiente", AMB).maybeSingle());
  if (!n || Number(n.modelo) !== 55) throw new Aviso("Carta de correção só existe para NF-e. Para NFC-e não há.");
  if (n.status !== "autorizada") throw new Aviso("Só dá para corrigir nota autorizada.");
  if (Date.now() - Date.parse(n.criado_em) > 720 * 36e5) throw new Aviso("Passou o prazo de 30 dias para a carta de correção.");
  const cartas = n.cartas || [], seq = cartas.reduce((a: number, c: Obj) => Math.max(a, c.seq), 0) + 1;
  if (seq > 20) throw new Aviso("Esta nota já chegou ao limite de 20 cartas de correção.");
  let j = await brasilnfe("EnviarCartaCorrecao", { TipoAmbiente: AMBIENTE, ChaveNF: n.chave, Correcao: texto, NumeroSequencial: seq });
  let cod = Number(j.CodStatusRespostaSefaz), achada = false;
  // 573 = esse número já foi registrado (a resposta anterior se perdeu): busca a carta que ficou valendo
  if (cod === 573) { const b = await brasilnfe("BuscarEventos", { TipoAmbiente: AMBIENTE, Chave: n.chave, TipoEvento: 110110 }, 40000);
    const e = (b.Eventos || []).find((x: Obj) => x.Chave === n.chave && Number(x.NumeroSequencial ?? seq) === seq && x.Base64Xml); if (e) { j = e; cod = 135; achada = true; } }
  const msg = [cod || null, txt(j.DsMotivo), mensagem(j)].filter(Boolean).join(" · ") || "Sem mensagem";
  if (![135, 136].includes(cod)) return { ok: false, mensagem: msg };
  let valeu = texto;
  if (achada) { const x = new TextDecoder().decode(Uint8Array.from(atob(j.Base64Xml), c => c.charCodeAt(0))).match(/<xCorrecao>([\s\S]*?)<\/xCorrecao>/); if (x) valeu = x[1]; }
  const nova = { seq, texto: valeu, em: agora(), protocolo: txt(j.NuProtocolo) || txt(j.NumeroProtocolo), xml: j.Base64Xml || null };
  await gravar(db, id, { cartas: [...cartas, nova] });
  return { ok: true, seq, recuperada: achada && valeu !== texto, texto: valeu, mensagem: msg, arquivo: arquivo(j.Base64File) };
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: cors });
  if (req.method !== "POST") return resp({ erro: "Use POST." }, 405);
  try {
    const db = createClient(Deno.env.get("SUPABASE_URL")!, chaveServidor(), { auth: { persistSession: false, autoRefreshToken: false } });
    const { data: u } = await db.auth.getUser((req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "")); if (!u?.user) return resp({ erro: "Entre no sistema de novo." }, 401);
    const { data: p } = await db.from("perfis").select("papel,ativo").eq("usuario_id", u.user.id).maybeSingle(); if (!p?.ativo) return resp({ erro: "Usuário sem acesso." }, 403);
    const b = await req.json().catch(() => ({})); if (!/^[0-9a-f-]{36}$/i.test(String(b.id || ""))) return resp({ erro: "Registro inválido." }, 400);
    let r: unknown;
    if (b.acao === "emitir") r = await emitir(db, await ler(db.from("config").select("*").eq("id", true).single()), b.id);
    else if (b.acao === "carta") {
      if (p.papel !== "gerente") return resp({ erro: "Só o gerente pode enviar carta de correção." }, 403);
      const t = String(b.texto || "").replace(/\s+/g, " ").trim(); if (t.length < 15 || t.length > 1000) return resp({ erro: "Escreva a correção com 15 a 1.000 letras." });
      r = await carta(db, b.id, t);
    } else return resp({ erro: "Ação desconhecida." }, 400);
    console.log(b.acao, JSON.stringify(r, (k, v) => (k === "arquivo" ? (v ? v.tipo : null) : v)).slice(0, 2000));
    return resp(r);
  } catch (e) { console.error("falha", (e as Error).message); return resp({ erro: e instanceof Aviso ? e.message : "Erro interno na ligação com o emissor." }); }
});
