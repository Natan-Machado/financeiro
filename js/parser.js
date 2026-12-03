// Entende frases como "mercado 52,90 pix ontem" ou "uber 10 reais no débito".
// Devolve { tipo, valor, data, forma, categoria, descricao, parcelas, palavraChave }.

export function normalizar(s) {
  return String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').trim();
}

const DIAS_SEMANA = ['domingo', 'segunda', 'terca', 'quarta', 'quinta', 'sexta', 'sabado'];

const PALAVRAS_VAZIAS = new Set([
  'no', 'na', 'nos', 'nas', 'de', 'do', 'da', 'dos', 'das', 'um', 'uma', 'uns', 'umas', 'o', 'a', 'os', 'as',
  'e', 'em', 'com', 'pro', 'pra', 'para', 'por', 'pelo', 'pela', 'ao', 'aos', 'que', 'foi', 'mais',
  'pedi', 'comprei', 'gastei', 'paguei', 'peguei', 'fiz', 'tomei', 'comi', 'bebi', 'deu', 'custou',
  'reais', 'real', 'conto', 'contos', 'rs', 'r', 'valor', 'gasto', 'compra', 'dia', 'hoje', 'ontem',
  'anteontem', 'feira', 'cartao', 'via', 'vezes', 'parcelas', 'parcelado', 'parcelei', 'x',
  'recebi', 'investi', 'guardei', 'apliquei', 'eu', 'meu', 'minha'
]);

function pad(n) { return String(n).padStart(2, '0'); }
export function iso(d) { return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; }

/**
 * Forma de pagamento. `formas` vem da aba Categorias (coluna K).
 * Devolve { forma, trechos } com os trechos do texto que foram usados.
 */
function acharForma(t, formas) {
  const temCredito = /\b(credito|cartao|cc)\b/.test(t);
  const lista = [...formas].sort((a, b) => b.length - a.length);

  // "crédito nubank", "nubank", "mercado pago" -> forma que contém o nome do cartão
  for (const f of lista) {
    const nf = normalizar(f);
    const m = nf.match(/^credito (.+)$/);
    if (!m) continue;
    const cartao = m[1];
    const re = new RegExp(`\\b(?:no |na |do |de )?(?:(?:credito|cartao)(?: do| da| de)? )?${cartao.replace(/\s+/g, '\\s+')}\\b`);
    if (re.test(t)) return { forma: f, trechos: [re] };
    if (cartao === 'mercado pago' && /\bmp\b/.test(t) && temCredito) {
      return { forma: f, trechos: [/\b(?:credito |cartao )?mp\b/, /\b(credito|cartao)\b/] };
    }
  }
  const achar = (nome) => formas.find((f) => normalizar(f) === nome) || null;
  const regras = [
    [/\bdebito automatico\b/, 'debito automatico'],
    [/\bdebito\b/, 'debito'],
    [/\bpix\b/, 'pix'],
    [/\b(dinheiro|especie|cash)\b/, 'dinheiro'],
    [/\b(credito|cartao)\b/, 'credito'],
  ];
  for (const [re, nome] of regras) {
    if (re.test(t)) {
      const f = achar(nome);
      if (f) return { forma: f, trechos: [re] };
    }
  }
  return { forma: '', trechos: [] };
}

function acharData(t, hoje) {
  const base = new Date(hoje.getFullYear(), hoje.getMonth(), hoje.getDate(), 12);
  let m;
  if (/\banteontem\b/.test(t)) return { data: addDias(base, -2), trechos: [/\banteontem\b/] };
  if (/\bontem\b/.test(t)) return { data: addDias(base, -1), trechos: [/\bontem\b/] };
  if (/\bhoje\b/.test(t)) return { data: base, trechos: [/\bhoje\b/] };
  if ((m = t.match(/\b(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?\b/))) {
    let ano = m[3] ? Number(m[3]) : base.getFullYear();
    if (ano < 100) ano += 2000;
    const d = new Date(ano, Number(m[2]) - 1, Number(m[1]), 12);
    if (!isNaN(d) && d.getDate() === Number(m[1])) return { data: d, trechos: [m[0]] };
  }
  if ((m = t.match(/\bdia (\d{1,2})\b/))) {
    const dia = Number(m[1]);
    if (dia >= 1 && dia <= 31) {
      let d = new Date(base.getFullYear(), base.getMonth(), dia, 12);
      if (d > base) d = new Date(base.getFullYear(), base.getMonth() - 1, dia, 12);
      return { data: d, trechos: [m[0]] };
    }
  }
  for (let i = 0; i < 7; i++) {
    const re = new RegExp(`\\b(?:no |na |nesse |nessa |neste |nesta |ultimo |ultima |passado |passada )*${DIAS_SEMANA[i]}(?:[- ]feira)?\\b`);
    if (re.test(t)) {
      let diff = base.getDay() - i;
      if (diff < 0) diff += 7;
      return { data: addDias(base, -diff), trechos: [re] };
    }
  }
  return { data: base, trechos: [] };
}

function addDias(d, n) { const x = new Date(d); x.setDate(x.getDate() + n); return x; }

function acharParcelas(t) {
  const m = t.match(/\b(?:em )?(\d{1,2})\s*(?:x|vezes|parcelas)\b/);
  if (m && Number(m[1]) >= 2) return { parcelas: Number(m[1]), trecho: m[0] };
  return { parcelas: 1, trecho: null };
}

function acharValor(t) {
  // Ignora datas (19/11) e parcelas (3x) antes de procurar o valor.
  const limpo = t
    .replace(/\b\d{1,2}\/\d{1,2}(?:\/\d{2,4})?\b/g, ' ')
    .replace(/\b\d{1,2}\s*(?:x|vezes|parcelas)\b/g, ' ')
    .replace(/\bdia \d{1,2}\b/g, ' ');
  const re = /(?:r\$\s*)?(\d{1,3}(?:\.\d{3})+(?:,\d{1,2})?|\d+(?:[.,]\d{1,2})?)(?:\s*(?:reais|real|conto|contos|pila))?/g;
  let m, melhor = null;
  while ((m = re.exec(limpo))) {
    const bruto = m[1];
    let n;
    if (/\.\d{3}/.test(bruto) && !/\.\d{1,2}$/.test(bruto)) n = Number(bruto.replace(/\./g, '').replace(',', '.'));
    else n = Number(bruto.replace(',', '.'));
    if (isNaN(n)) continue;
    const forte = /r\$|reais|real|conto|pila/.test(m[0]) || /[.,]\d{1,2}$/.test(bruto);
    // "2 marmita": número pequeno sem centavos colado numa palavra pode ser quantidade.
    if (!melhor || (forte && !melhor.forte) || (forte === melhor.forte && n > melhor.n)) {
      melhor = { n, forte, trecho: m[0] };
    }
  }
  return melhor ? { valor: Math.round(melhor.n * 100) / 100, trecho: melhor.trecho } : { valor: 0, trecho: null };
}

function acharCategoria(t, palavras, categorias) {
  // palavras: { 'mercado': 'Supermercado', ... }; categorias: ['Bebidas', ...]
  const chaves = Object.keys(palavras).sort((a, b) => b.length - a.length);
  for (const k of chaves) {
    const re = new RegExp(`\\b${escapar(k)}s?\\b`);
    if (re.test(t)) return { categoria: palavras[k], palavra: k };
  }
  for (const c of categorias) {
    for (const parte of normalizar(c).split('/')) {
      if (parte.length >= 3 && new RegExp(`\\b${escapar(parte)}s?\\b`).test(t)) return { categoria: c, palavra: parte };
    }
  }
  return { categoria: '', palavra: '' };
}

function escapar(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

function tirar(t, trecho) {
  if (!trecho) return t;
  if (trecho instanceof RegExp) return t.replace(new RegExp(trecho.source, 'g'), ' ');
  return t.split(trecho).join(' ');
}

/**
 * @param {string} frase
 * @param {{formas:string[], palavras:Object, categorias:string[], hoje?:Date}} ctx
 */
export function interpretar(frase, ctx) {
  const hoje = ctx.hoje || new Date();
  const t = normalizar(frase).replace(/[!?;]+/g, ' ').replace(/\s+/g, ' ');
  if (!t) return null;

  let tipo = 'variavel';
  if (/\b(recebi|salario|pagamento recebido|renda|freela|reembolso)\b/.test(t)) tipo = 'entrada';
  else if (/\b(investi|guardei|apliquei|caixinha|aporte|poupanca|cdb|tesouro)\b/.test(t)) tipo = 'investimento';

  const { valor, trecho: tValor } = acharValor(t);
  const { parcelas, trecho: tParc } = acharParcelas(t);
  const { forma, trechos: tForma } = acharForma(t, ctx.formas || []);
  const { data, trechos: tData } = acharData(t, hoje);

  // Categoria: procura sem a forma de pagamento (evita "mercado pago" virar Supermercado).
  let semForma = t;
  tForma.forEach((x) => { semForma = tirar(semForma, x); });
  const { categoria, palavra } = tipo === 'variavel'
    ? acharCategoria(semForma, ctx.palavras || {}, ctx.categorias || [])
    : { categoria: '', palavra: '' };

  let resto = semForma;
  [tValor, tParc, ...tData].forEach((x) => { resto = tirar(resto, x); });
  resto = resto.replace(/r\$/g, ' ').replace(/[^\p{L}\p{N}\s/+-]/gu, ' ');
  const original = frase.trim().split(/\s+/);
  const palavrasResto = resto.split(/\s+/).filter((w) => w && !PALAVRAS_VAZIAS.has(w) && !/^\d+([.,]\d+)?$/.test(w));
  // Recupera a grafia original (com acento) das palavras que sobraram.
  const desc = palavrasResto.map((w) => original.find((o) => normalizar(o).replace(/[^\p{L}\p{N}]/gu, '') === w) || w);
  let descricao = desc.join(' ').trim();
  if (descricao) descricao = descricao.charAt(0).toUpperCase() + descricao.slice(1);

  return {
    tipo, valor, data: iso(data), forma, categoria, descricao, parcelas,
    palavraChave: palavra || (palavrasResto[0] || ''),
  };
}
