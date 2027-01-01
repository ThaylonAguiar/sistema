// Busca na Brasil NFe o XML do cancelamento (o da NFC-e não vem na resposta do cancelamento) e guarda na nota.
// Só consulta: não emite nem cancela nada.
import { createClient } from "npm:@supabase/supabase-js@2";
const ORIGEM = "https://thaylonaguiar.github.io";
const cors = { "Access-Control-Allow-Origin": ORIGEM, "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type", "Access-Control-Allow-Methods": "POST, OPTIONS" };
const resp = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, "Content-Type": "application/json" } });
function chave() { try { const k = JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") || "{}"); if (k.default) return k.default; } catch { /* usa a antiga */ } return Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!; }

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: cors });
  try {
    const db = createClient(Deno.env.get("SUPABASE_URL")!, chave(), { auth: { persistSession: false, autoRefreshToken: false } });
    const { data: u } = await db.auth.getUser((req.headers.get("authorization") || "").replace(/^Bearer\s+/i, ""));
    if (!u?.user) return resp({ erro: "Entre no sistema de novo." }, 401);
    const { data: p } = await db.from("perfis").select("papel,ativo").eq("usuario_id", u.user.id).maybeSingle();
    if (!p?.ativo || p.papel !== "gerente") return resp({ erro: "Só o gerente pode fazer isso." }, 403);
    const { id } = await req.json().catch(() => ({}));
    if (!/^[0-9a-f-]{36}$/i.test(String(id || ""))) return resp({ erro: "Nota inválida." }, 400);
    const { data: n } = await db.from("notas_fiscais").select("id,chave,ambiente,status,cancelamento").eq("id", id).maybeSingle();
    if (!n || n.status !== "cancelada" || !n.chave) return resp({ erro: "Esta nota não está cancelada." });
    if (n.cancelamento?.Base64Xml) return resp({ xml: n.cancelamento.Base64Xml });
    const r = await fetch("https://api.brasilnfe.com.br/services/Fiscal/BuscarEventos", { method: "POST", signal: AbortSignal.timeout(40000),
      headers: { "Content-Type": "application/json", Accept: "application/json", Token: (Deno.env.get("BRASILNFE_TOKEN") || "").trim() },
      body: JSON.stringify({ TipoAmbiente: n.ambiente === "producao" ? 1 : 2, Chave: n.chave, TipoEvento: 110111 }) });
    const j = await r.json().catch(() => null), L = j?.Eventos || [];
    const e = L.find((x: any) => x.Chave === n.chave && [135, 136, 155].includes(Number(x.CodStatusRespostaSefaz)) && x.Base64Xml);
    console.log("BuscarEventos", r.status, "eventos", L.length, "com xml", !!e, String(j?.Error || "").slice(0, 200));
    if (!e) return resp({ erro: "A Brasil NFe ainda não tem o XML deste cancelamento." });
    const { error } = await db.from("notas_fiscais").update({ cancelamento: { ...(n.cancelamento || {}), Base64Xml: e.Base64Xml } }).eq("id", id);
    if (error) console.error("gravar", error.message);
    return resp({ xml: e.Base64Xml });
  } catch (e) { console.error("falha", (e as Error).message); return resp({ erro: "A Brasil NFe não respondeu. Tente de novo." }); }
});
