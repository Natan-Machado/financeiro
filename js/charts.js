// Gráficos em SVG puro (sem biblioteca). Cores vêm de variáveis CSS (--s1, --s2...).

const NS = 'http://www.w3.org/2000/svg';
const fmt = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
const fmtCurto = (v) => {
  const a = Math.abs(v);
  if (a >= 1000) return `${(v / 1000).toLocaleString('pt-BR', { maximumFractionDigits: 1 })} mil`;
  return v.toLocaleString('pt-BR', { maximumFractionDigits: 0 });
};

function el(tag, attrs = {}, pai) {
  const e = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  if (pai) pai.appendChild(e);
  return e;
}

function passoBonito(max, alvo = 4) {
  if (max <= 0) return 1;
  const bruto = max / alvo;
  const pot = 10 ** Math.floor(Math.log10(bruto));
  const n = bruto / pot;
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10) * pot;
}

/** Retângulo com só o topo arredondado (4px), base reta. */
function colunaPath(x, y, w, h, r = 4) {
  if (h <= 0) return '';
  r = Math.min(r, w / 2, h);
  return `M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h}Z`;
}
function tooltip(host) {
  let t = host.querySelector('.tt');
  if (!t) { t = document.createElement('div'); t.className = 'tt'; t.hidden = true; host.appendChild(t); }
  return {
    mostrar(html, x, y) {
      t.innerHTML = html; t.hidden = false;
      const hw = host.clientWidth, tw = t.offsetWidth;
      t.style.left = `${Math.max(4, Math.min(hw - tw - 4, x - tw / 2))}px`;
      t.style.top = `${Math.max(0, y - t.offsetHeight - 10)}px`;
    },
    esconder() { t.hidden = true; },
  };
}

/**
 * Colunas agrupadas por mês (ex.: Entradas x Saídas).
 * series: [{nome, cor:'var(--s1)', valores:[...]}]; rotulos: ['Jan', ...]
 */
export function colunasAgrupadas(host, { rotulos, series, destaque = -1, altura = 220 }) {
  host.innerHTML = '';
  host.classList.add('grafico');
  const legenda = document.createElement('div');
  legenda.className = 'legenda';
  legenda.innerHTML = series.map((s) => `<span><i style="background:${s.cor}"></i>${s.nome}</span>`).join('');
  host.appendChild(legenda);

  const W = Math.max(host.clientWidth || 320, 280), H = altura;
  const m = { t: 10, r: 8, b: 24, l: 44 };
  const svg = el('svg', { viewBox: `0 0 ${W} ${H}`, width: '100%', height: H, role: 'img' }, host);
  const max = Math.max(1, ...series.flatMap((s) => s.valores));
  const passo = passoBonito(max);
  const topo = Math.ceil(max / passo) * passo;
  const y = (v) => m.t + (H - m.t - m.b) * (1 - v / topo);

  for (let v = 0; v <= topo + 1e-6; v += passo) {
    el('line', { x1: m.l, x2: W - m.r, y1: y(v), y2: y(v), class: v === 0 ? 'eixo' : 'grade' }, svg);
    const t = el('text', { x: m.l - 6, y: y(v) + 4, 'text-anchor': 'end', class: 'tick' }, svg);
    t.textContent = fmtCurto(v);
  }
  const banda = (W - m.l - m.r) / rotulos.length;
  const gap = 2;
  const bw = Math.min(12, (banda * 0.7 - gap * (series.length - 1)) / series.length);
  const tt = tooltip(host);

  rotulos.forEach((r, i) => {
    const cx = m.l + banda * i + banda / 2;
    const grupoW = bw * series.length + gap * (series.length - 1);
    if (i === destaque) el('rect', { x: m.l + banda * i + 1, y: m.t, width: banda - 2, height: H - m.t - m.b, class: 'destaque', rx: 4 }, svg);
    series.forEach((s, j) => {
      const v = s.valores[i] || 0;
      const x = cx - grupoW / 2 + j * (bw + gap);
      el('path', { d: colunaPath(x, y(v), bw, y(0) - y(v)), fill: s.cor }, svg);
    });
    const tx = el('text', { x: cx, y: H - 6, 'text-anchor': 'middle', class: 'tick' + (i === destaque ? ' forte' : '') }, svg);
    tx.textContent = r;
    const alvo = el('rect', { x: m.l + banda * i, y: m.t, width: banda, height: H - m.t - m.b, fill: 'transparent' }, svg);
    const mostrar = () => {
      const html = `<b>${r}</b>` + series.map((s) => `<div><i style="background:${s.cor}"></i>${s.nome}: ${fmt.format(s.valores[i] || 0)}</div>`).join('');
      tt.mostrar(html, (cx / W) * host.clientWidth, (m.t / H) * H + legenda.offsetHeight + 20);
    };
    alvo.addEventListener('pointerenter', mostrar);
    alvo.addEventListener('click', mostrar);
    alvo.addEventListener('pointerleave', () => tt.esconder());
  });
}

/**
 * Barras horizontais ordenadas (uma série). itens: [{rotulo, valor, sub}]
 * total: para mostrar % ; onClick(item)
 */
export function barrasHorizontais(host, { itens, total, cor = 'var(--s1)', onClick, vazio = 'Nada por aqui ainda.' }) {
  host.innerHTML = '';
  host.classList.add('grafico');
  const lista = itens.filter((x) => x.valor > 0).sort((a, b) => b.valor - a.valor);
  if (!lista.length) { host.innerHTML = `<p class="vazio">${vazio}</p>`; return; }
  const max = lista[0].valor;
  const soma = total || lista.reduce((a, b) => a + b.valor, 0);
  const wrap = document.createElement('div');
  wrap.className = 'hbars';
  lista.forEach((it) => {
    const pct = soma ? (it.valor / soma) * 100 : 0;
    const linha = document.createElement(onClick ? 'button' : 'div');
    linha.className = 'hbar';
    linha.innerHTML = `
      <div class="hbar-top"><span class="hbar-nome">${it.rotulo}</span>
        <span class="hbar-valor">${fmt.format(it.valor)} <small>${pct.toLocaleString('pt-BR', { maximumFractionDigits: 1 })}%</small></span></div>
      <div class="trilho" aria-hidden="true"><div style="width:${Math.max(1, (it.valor / max) * 100)}%;background:${cor}"></div></div>
      ${it.sub ? `<div class="hbar-sub">${it.sub}</div>` : ''}`;
    if (onClick) linha.addEventListener('click', () => onClick(it));
    wrap.appendChild(linha);
  });
  host.appendChild(wrap);
}

/** Barra de progresso (meta). */
export function progresso(valor, meta) {
  const p = meta > 0 ? Math.min(100, (valor / meta) * 100) : 0;
  return `<div class="meter" role="progressbar" aria-valuenow="${Math.round(p)}" aria-valuemin="0" aria-valuemax="100">
    <div style="width:${p}%"></div></div>`;
}
