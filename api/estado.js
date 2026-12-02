// Vercel Function: /api/estado
// Guarda o estado do painel (lançamentos manuais, edições, configurações, equipe, excluídos...) num banco Redis,
// para o painel ser o mesmo em qualquer navegador ou aparelho. Exige a senha do painel.
// Banco: Vercel > Storage > Upstash Redis (plano gratuito). A Vercel cria sozinha as variáveis
// KV_REST_API_URL e KV_REST_API_TOKEN (ou UPSTASH_REDIS_REST_URL / UPSTASH_REDIS_REST_TOKEN).
const auth = require("./_auth");

const KEY = "tg_bonificacao_estado";
const URL_ = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
const TOKEN = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;

async function redis(cmd) {
  const r = await fetch(URL_, {
    method: "POST",
    headers: { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json" },
    body: JSON.stringify(cmd)
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.error) throw new Error(j.error || ("Redis HTTP " + r.status));
  return j.result;
}

module.exports = async (req, res) => {
  if (!(await auth(req, res))) return;
  if (!URL_ || !TOKEN) {
    return res.status(500).json({ ok: false, error: "Banco não configurado: na Vercel, crie um Upstash Redis em Storage, conecte ao projeto e faça Redeploy" });
  }
  try {
    if (req.method === "GET") {
      const v = await redis(["GET", KEY]);
      return res.status(200).json({ ok: true, estado: v ? JSON.parse(v) : null });
    }
    if (req.method === "POST" || req.method === "PUT") {
      let b = req.body;
      if (typeof b === "string") b = JSON.parse(b);
      if (!b || typeof b !== "object" || Array.isArray(b)) return res.status(400).json({ ok: false, error: "Estado inválido" });
      const txt = JSON.stringify(b);
      if (txt.length > 900000) return res.status(413).json({ ok: false, error: "Estado grande demais para o plano gratuito do banco" });
      await redis(["SET", KEY, txt]);
      return res.status(200).json({ ok: true, ts: b.ts || 0 });
    }
    return res.status(405).json({ ok: false, error: "Método não permitido" });
  } catch (e) {
    return res.status(500).json({ ok: false, error: e.message });
  }
};
