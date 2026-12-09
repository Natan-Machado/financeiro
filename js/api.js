// Conversa com o Apps Script da planilha. Lançamentos entram numa fila local
// primeiro, então nada se perde se a internet do celular cair.

const K_CFG = 'fin_conexao';
const K_FILA = 'fin_fila';
const K_CACHE = 'fin_cache_';

export function conexao() {
  try { return JSON.parse(localStorage.getItem(K_CFG)) || {}; } catch { return {}; }
}
export function salvarConexao(url, token) {
  localStorage.setItem(K_CFG, JSON.stringify({ url: url.trim(), token: token.trim() }));
}
export function conectado() { const c = conexao(); return !!(c.url && c.token); }

export class ErroRede extends Error {}

export async function chamar(acao, dados = {}) {
  const { url, token } = conexao();
  if (!url || !token) throw new Error('Configure o endereço da API e o token em Configurações.');
  let resp;
  try {
    // text/plain evita o "preflight" de CORS, que o Apps Script não responde.
    resp = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ token, acao, dados }),
      redirect: 'follow',
    });
  } catch (e) {
    throw new ErroRede('Sem conexão com a planilha.');
  }
  if (!resp.ok) throw new ErroRede(`A planilha respondeu ${resp.status}.`);
  let json;
  try { json = await resp.json(); } catch {
    throw new Error('Resposta inesperada. Confira se a implantação do Apps Script está como "Qualquer pessoa".');
  }
  if (!json.ok) throw new Error(json.erro || 'Erro desconhecido na planilha.');
  return json.dados;
}

/* ---------------- cache local (abre o app instantâneo) ---------------- */

export function lerCache(chave) {
  try { return JSON.parse(localStorage.getItem(K_CACHE + chave)); } catch { return null; }
}
export function gravarCache(chave, valor) {
  try { localStorage.setItem(K_CACHE + chave, JSON.stringify(valor)); } catch { /* cheio */ }
}

/* ------------------------------ fila ------------------------------ */

export function fila() {
  try { return JSON.parse(localStorage.getItem(K_FILA)) || []; } catch { return []; }
}
function gravarFila(f) { localStorage.setItem(K_FILA, JSON.stringify(f)); }

export function enfileirar(acao, dados, resumo, idFixo) {
  // Código fixo (ex.: id do extrato do banco): se já está na fila, não entra de novo.
  if (idFixo && fila().some((x) => x.id === idFixo)) return idFixo;
  // Toque duplo: o mesmo lançamento novo em menos de 4 s vira um só.
  if (!idFixo && acao.startsWith('add')) {
    const chave = acao + JSON.stringify(dados);
    const igual = fila().find((x) => x.acao + JSON.stringify(x.dados) === chave && Date.now() - x.criado < 4000);
    if (igual) return igual.id;
  }
  const item = { id: idFixo || `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, acao, dados, resumo, criado: Date.now() };
  gravarFila([...fila(), item]);
  return item.id;
}

export function descartar(id) { gravarFila(fila().filter((x) => x.id !== id)); }

let enviando = null;

/**
 * Envia tudo o que está na fila. Itens que a planilha recusou ficam marcados
 * com `erro` (para você corrigir ou descartar); falha de rede mantém na fila.
 * Retorna { enviados: [{item, resultado}], recusados: [item] }.
 */
export function enviarFila() {
  if (enviando) return enviando;
  enviando = (async () => {
    const pendentes = fila().filter((x) => !x.erro);
    if (!pendentes.length || !conectado()) return { enviados: [], recusados: [] };
    const res = await chamar('lote', { itens: pendentes.map(({ id, acao, dados }) => ({ id, acao, dados })) });
    const porId = Object.fromEntries(res.map((r) => [r.id, r]));
    const enviados = [], recusados = [];
    const nova = fila().map((item) => {
      const r = porId[item.id];
      if (!r) return item;
      if (r.ok) { enviados.push({ item, resultado: r.dados }); return null; }
      const marcado = { ...item, erro: r.erro };
      recusados.push(marcado);
      return marcado;
    }).filter(Boolean);
    gravarFila(nova);
    return { enviados, recusados };
  })().finally(() => { enviando = null; });
  return enviando;
}
