// Vercel Function: /api/notion
// Lê a página "clientes fechados" (Marketing) do Notion e devolve os fechamentos em JSON,
// já com valor, moeda (£ ou R$), data, comprovante e o tipo. O tipo vem da coluna "Status":
// "Publicado" = fechamento novo (30%) e "Renovação" = renovação (15%). A bonificação é calculada no painel.
// Requer a variável de ambiente NOTION_TOKEN na Vercel.

const NOTION_VERSION = "2022-06-28";

const DATABASES = [
  { nome: "MKT", id: "2d7a8b9d89e447749775c0a28d03e978", tipo: "Marketing" }
];

// ================== CAMPOS QUE SÃO LIDOS DO NOTION ==================
// Para mudar, basta trocar os nomes abaixo. Escreva só um pedaço do nome da coluna
// (não importa maiúscula, minúscula ou acento). Vale o primeiro que for encontrado.
// Se a coluna EXISTIR no Notion, ela precisa estar preenchida para o fechamento contar
// (assim o painel só calcula a bonificação quando as colunas principais estão completas).
const CAMPOS = {
  Marketing: {
    funcionario: ["funcion", "responsavel", "colaborador", "vendedor"], // quem fechou
    data: ["data", "dia"],                                              // dia do fechamento (obrigatória)
    valor: ["valor", "preco"],                                          // valor fechado (em libras ou reais)
    comprovante: ["comprovante", "arquivo", "anexo", "print"],         // arquivo ou link do comprovante
    status: ["status", "situacao"],                                     // "Publicado" = novo (30%) · "Renovação" = renovação (15%)
    plano: ["plano"],                                                   // plano contratado
    vencimento: ["vencimento", "venc"],                                 // vencimento do plano
    contrato: ["contrato"],                                             // arquivo ou link do contrato
    moeda: ["moeda", "currency"],                                       // (opcional) coluna com a moeda: £/libra ou R$/real
    renovacao: ["renov"]                                                // só usado se NÃO existir a coluna Status
  }
};
// O cliente é sempre o nome da página (coluna de título).
// ====================================================================

const headers = {
  "Content-Type": "application/json",
  "Cache-Control": "no-store"
};

// Busca TODAS as páginas do banco (o Notion devolve no máximo 100 por vez)
async function queryDatabase(id) {
  const token = process.env.NOTION_TOKEN;
  if (!token) throw new Error("Variável NOTION_TOKEN não configurada na Vercel");

  let results = [];
  let cursor;
  do {
    const r = await fetch(`https://api.notion.com/v1/databases/${id}/query`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Notion-Version": NOTION_VERSION,
        "Content-Type": "application/json"
      },
      body: JSON.stringify(cursor ? { page_size: 100, start_cursor: cursor } : { page_size: 100 })
    });
    if (!r.ok) throw new Error(`Notion ${r.status}: ${await r.text()}`);
    const data = await r.json();
    results = results.concat(data.results);
    cursor = data.has_more ? data.next_cursor : undefined;
  } while (cursor);
  return results;
}

const norm = s => String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();

function text(prop) {
  if (!prop) return "";
  if (prop.title) return prop.title.map(x => x.plain_text).join("");
  if (prop.rich_text) return prop.rich_text.map(x => x.plain_text).join("");
  if (prop.select) return prop.select.name || "";
  if (prop.status) return prop.status.name || "";
  if (prop.multi_select) return prop.multi_select.map(x => x.name).join(", ");
  if (prop.people) return prop.people.map(x => x.name || "").join(", ");
  if (prop.formula) return prop.formula.string || "";
  if (prop.type === "checkbox") return prop.checkbox ? "sim" : "";
  return "";
}

function titleProperty(props) {
  const p = Object.values(props).find(x => x.type === "title");
  return text(p);
}

function hasFile(p) {
  return !!(p && ((p.files && p.files.length) || p.url));
}

// Converte "£1,250.50", "1.250,50", "100" etc. em número
function parseNum(s) {
  let t = String(s || "").replace(/[^0-9,.\-]/g, "");
  if (!t) return 0;
  const lc = t.lastIndexOf(","), lp = t.lastIndexOf(".");
  if (lc > -1 && lp > -1) t = lc > lp ? t.replace(/\./g, "").replace(",", ".") : t.replace(/,/g, "");
  else if (lc > -1) t = /,\d{1,2}$/.test(t) ? t.replace(",", ".") : t.replace(/,/g, "");
  else if (lp > -1) t = /\.\d{1,2}$/.test(t) ? t : t.replace(/\./g, "");
  const n = parseFloat(t);
  return isNaN(n) ? 0 : n;
}

function numberOf(p) {
  if (!p) return 0;
  if (p.type === "number") return p.number || 0;
  if (p.type === "formula") return p.formula && p.formula.number != null ? p.formula.number : parseNum(p.formula && p.formula.string);
  if (p.type === "rollup") return p.rollup && p.rollup.number != null ? p.rollup.number : 0;
  return parseNum(text(p));
}

// Procura a propriedade pelo nome, respeitando a ordem de prioridade das palavras
// Primeiro procura o nome exato da coluna ("Data" não pode pegar "Data de vencimento"); depois por pedaço do nome.
function find(props, words) {
  const keys = Object.keys(props);
  for (const w of words) {
    const k = keys.find(x => norm(x) === norm(w));
    if (k) return props[k];
  }
  for (const w of words) {
    const k = keys.find(x => norm(x).includes(norm(w)));
    if (k) return props[k];
  }
  return null;
}

function dateOf(p) {
  const d = p && p.date && p.date.start;
  return d ? d.slice(0, 10) : "";
}

// Renovação: coluna com "renov" no nome (caixa marcada, ou texto diferente de não/vazio)
// ou coluna tipo/categoria/situação cujo valor contenha "renov".
function isRenovacao(props) {
  const words = CAMPOS.Marketing.renovacao.map(norm);
  for (const [k, p] of Object.entries(props)) {
    const nk = norm(k);
    if (words.some(w => nk.includes(w))) {
      if (p.type === "checkbox") return !!p.checkbox;
      const t = norm(text(p)).trim();
      return !!t && !/^(nao|no|false|0|-)$/.test(t);
    }
    if (p.type !== "title" && /tipo|categoria|situacao|natureza|modalidade/.test(nk) && norm(text(p)).includes("renov")) return true;
  }
  return false;
}

// Status → tipo do fechamento. "Renovação" = 15% · "Publicado" = novo, 30%. Outro valor = não conta.
function tipoPorStatus(p) {
  const t = norm(text(p));
  if (t.includes("renov")) return "renovacao";
  if (t.includes("publicad")) return "novo";
  return "";
}

// Esquema do banco (para saber se a coluna de valor está formatada em Libra ou Real). Se falhar, segue sem.
async function lerEsquema(id) {
  try {
    const r = await fetch(`https://api.notion.com/v1/databases/${id}`, {
      headers: { Authorization: `Bearer ${process.env.NOTION_TOKEN}`, "Notion-Version": NOTION_VERSION }
    });
    if (!r.ok) return {};
    const j = await r.json();
    return j.properties || {};
  } catch (e) { return {}; }
}

function moedaDoTexto(t) {
  const n = norm(t);
  if (/r\$|\breais?\b|\breal\b|\bbrl\b/.test(n)) return "BRL";
  if (/£|\blibras?\b|\bpounds?\b|\bgbp\b/.test(n)) return "GBP";
  return "";
}

// Moeda do fechamento: 1) coluna "Moeda"  2) símbolo escrito no valor (R$ / £)
// 3) formato do campo número no Notion (Real / Libra)  4) libras (padrão)
function moedaOf(props, pv, esquema, C) {
  const pm = find(props, C.moeda);
  const m1 = pm ? moedaDoTexto(text(pm)) : "";
  if (m1) return m1;
  const m2 = pv && pv.type !== "number" ? moedaDoTexto(text(pv)) : "";
  if (m2) return m2;
  if (pv && pv.type === "number") {
    const col = Object.values(esquema).find(x => x.id === pv.id);
    const f = col && col.number && col.number.format;
    if (f === "real") return "BRL";
    if (f === "pound") return "GBP";
  }
  return "GBP";
}

async function lerBanco(db, stats) {
  const pages = await queryDatabase(db.id);
  const esquema = await lerEsquema(db.id);
  const out = [];

  for (const item of pages) {
    const p = item.properties;

    if (db.tipo === "Marketing") {
      const C = CAMPOS.Marketing;
      const cliente = titleProperty(p);
      if (!cliente) continue; // linha vazia
      const pv = find(p, C.valor), pc = find(p, C.comprovante);
      const data = dateOf(find(p, C.data));
      const valorOk = !pv || numberOf(pv) > 0;
      const compOk = !pc || hasFile(pc);
      // Status: "Publicado" (novo, 30%) ou "Renovação" (15%). Se a coluna existir e estiver vazia/outra, não conta.
      const pst = find(p, C.status);
      const tipo = pst ? tipoPorStatus(pst) : (isRenovacao(p) ? "renovacao" : "novo");
      const statusOk = !pst || !!tipo;
      if (data && valorOk && compOk && statusOk) {
        const pvc = find(p, C.vencimento), pct = find(p, C.contrato);
        out.push({
          id: item.id,
          tipo: "Marketing",
          funcionario: text(find(p, C.funcionario)),
          cliente,
          data,
          valor: numberOf(pv),
          moeda: moedaOf(p, pv, esquema, C),
          status: pst ? text(pst) : "",
          renovacao: tipo === "renovacao",
          plano: text(find(p, C.plano)),
          vencimento: pvc ? (dateOf(pvc) || text(pvc)) : "",
          comprovante: !!pc,
          contrato: !!(pct && hasFile(pct))
        });
      } else {
        stats.inc++;
        if (stats.lista.length < 20) stats.lista.push(cliente);
      }
    }
  }
  return out;
}

module.exports = async (req, res) => {
  Object.entries(headers).forEach(([k, v]) => res.setHeader(k, v));
  if (!(await require("./_auth")(req, res))) return; // exige a senha do painel

  const debug = req.query && req.query.debug;
  const fechamentos = [];
  const erros = [];
  const diagnostico = [];
  const stats = { inc: 0, lista: [] };

  for (const db of DATABASES) {
    try {
      if (debug) {
        // Mostra os nomes/tipos das colunas de cada banco para conferir
        const r = await fetch(`https://api.notion.com/v1/databases/${db.id}`, {
          headers: {
            Authorization: `Bearer ${process.env.NOTION_TOKEN}`,
            "Notion-Version": NOTION_VERSION
          }
        });
        const j = await r.json();
        diagnostico.push({
          banco: db.nome,
          status: r.status,
          colunas: j.properties
            ? Object.entries(j.properties).map(([n, v]) => `${n} (${v.type})`)
            : j
        });
      }
      fechamentos.push(...await lerBanco(db, stats));
    } catch (e) {
      erros.push({ banco: db.nome, erro: e.message });
    }
  }

  const tudoFalhou = erros.length === DATABASES.length;
  return res.status(tudoFalhou ? 500 : 200).json({
    ok: !tudoFalhou,
    total: fechamentos.length,
    incompletos: stats.inc,
    incompletosLista: stats.lista,
    fechamentos,
    erros,
    ...(debug ? { diagnostico } : {})
  });
};
