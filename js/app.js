import { interpretar, normalizar, iso } from './parser.js';
import * as api from './api.js';
import { lerExtrato, cruzar } from './extrato.js';
import { colunasAgrupadas, barrasHorizontais, progresso } from './charts.js';

// Trocada automaticamente pelo tools/publicar.mjs a cada publicação.
const VERSAO_APP = '2026-12-09-0026';

const MESES = ['Jan', 'Fev', 'Mar', 'Abr', 'Mai', 'Jun', 'Jul', 'Ago', 'Set', 'Out', 'Nov', 'Dez'];
const NOMES = ['Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho', 'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro'];
const brl = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
const R = (v) => brl.format(v || 0);

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const dataBR = (isoS) => (isoS ? isoS.slice(8, 10) + '/' + isoS.slice(5, 7) : '');

/* ---------- ciclo do salário: o mês só vira no dia do salário ---------- */
function diaSalario() { return estado.config?.prefs?.diaSalario || 10; }
/** Índice (0-11) da aba a que uma data pertence. */
function idxCiclo(isoS) {
  const [a, m, d] = isoS.split('-').map(Number);
  let ano = a, mi = m - 1;
  if (d < diaSalario()) { mi--; if (mi < 0) { mi = 11; ano--; } }
  const ref = estado.config?.ano || ano;
  if (ano < ref) return 0;
  if (ano > ref) return 11;
  return mi;
}
function periodoCiclo(i) {
  const ano = estado.config?.ano || new Date().getFullYear(), ds = diaSalario();
  return { de: new Date(ano, i, ds, 12), ate: new Date(ano, i + 1, ds - 1, 12) };
}
const ddmm = (d) => `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}`;
const mesDoItem = (x) => x.dados.mes || MESES[idxCiclo(x.dados.data || iso(new Date()))];

const estado = {
  config: api.lerCache('config'),
  ano: api.lerCache('ano'),
  meses: {},
  mes: 0, // 0-11, definido pelo ciclo do salário em iniciar()
  mesEscolhido: false,
  view: 'inicio',
  carregando: false,
  graficoEscopo: 'mes',
  anoGrafico: null,   // null = ano atual; número = ano arquivado
  arquivos: {},       // dados dos anos arquivados já baixados
};
MESES.forEach((m) => { const c = api.lerCache('mes_' + m); if (c) estado.meses[m] = c; });

/* ============================== util UI ============================== */

function toast(msg, { acao, onAcao, erro, tempo = 3500 } = {}) {
  const t = $('#toast');
  t.className = 'toast' + (erro ? ' erro' : '');
  t.innerHTML = `<span>${esc(msg)}</span>${acao ? `<button>${esc(acao)}</button>` : ''}`;
  t.hidden = false;
  if (acao) $('button', t).onclick = () => { t.hidden = true; onAcao(); };
  clearTimeout(toast._t);
  toast._t = setTimeout(() => { t.hidden = true; }, tempo);
}

function setCarregando(sim) {
  estado.carregando = sim;
  $('#barra-carregando').hidden = !sim;
}

function mesNome() { return MESES[estado.mes]; }
function dadosMes(m = mesNome()) { return estado.meses[m]; }
function categoriasNomes() { return (estado.config?.categorias || []).map((c) => c.nome); }
function grupoDe(cat) { return (estado.config?.categorias || []).find((c) => c.nome === cat)?.grupo || ''; }

function atualizarBadgeFila() {
  const f = api.fila();
  const pend = f.filter((x) => !x.erro).length, erros = f.filter((x) => x.erro).length;
  const b = $('#fila-badge');
  b.hidden = !(pend || erros);
  b.textContent = erros ? `${erros} com erro` : `${pend} enviando…`;
  b.classList.toggle('erro', !!erros);
}

/* ============================== dados ============================== */

async function carregarInicio(forcar = false) {
  const r = await api.chamar('inicio', { forcar });
  estado.config = r.config; estado.ano = r.ano;
  api.gravarCache('config', r.config); api.gravarCache('ano', r.ano);
  // Primeira carga: abre no mês do ciclo atual (o dia do salário pode ter mudado).
  if (!estado.mesEscolhido) {
    const certo = idxCiclo(iso(new Date()));
    if (certo !== estado.mes) { estado.mes = certo; await carregarMes(); }
  }
}

async function carregarMes(m = mesNome()) {
  const d = await api.chamar('mes', { mes: m });
  estado.meses[m] = d;
  api.gravarCache('mes_' + m, d);
  return d;
}

async function atualizarTudo(forcar = false) {
  if (!api.conectado()) return;
  setCarregando(true);
  try {
    await sincronizar(false);
    await Promise.all([carregarInicio(forcar), carregarMes()]);
    render();
  } catch (e) {
    toast(e instanceof api.ErroRede ? 'Sem conexão. Mostrando os últimos dados salvos.' : e.message, { erro: true });
  } finally { setCarregando(false); }
}

/** Envia a fila e recarrega os meses afetados. */
async function sincronizar(recarregar = true) {
  atualizarBadgeFila();
  if (!api.fila().some((x) => !x.erro)) return;
  try {
    const { enviados, recusados } = await api.enviarFila();
    recusados.forEach((x) => toast(`Não salvou "${x.resumo || x.acao}": ${x.erro}`, { erro: true, tempo: 6000 }));
    if (recarregar && enviados.length) {
      const meses = new Set(enviados.map((e) => e.resultado?.mes).filter(Boolean));
      meses.add(mesNome());
      await Promise.all([...meses].map((m) => carregarMes(m).catch(() => null)));
      carregarInicio().then(() => { if (estado.view === 'graficos' || estado.view === 'metas') render(); }).catch(() => null);
      render();
    }
  } catch (e) {
    if (!(e instanceof api.ErroRede)) toast(e.message, { erro: true });
  } finally { atualizarBadgeFila(); }
}

/** Grava (fila) e mostra na tela na hora, antes da planilha confirmar. */
function gravar(acao, dados, resumo, otimista) {
  api.enfileirar(acao, dados, resumo);
  if (otimista) otimista();
  render();
  sincronizar();
}

/* ============================== navegação ============================== */

const VIEWS = {
  inicio: { titulo: 'Início', render: viewInicio },
  mes: { titulo: 'Lançamentos', render: viewMes },
  graficos: { titulo: 'Gráficos', render: viewGraficos },
  cartoes: { titulo: 'Cartões e parcelas', render: viewCartoes },
  metas: { titulo: 'Metas', render: viewMetas },
  importar: { titulo: 'Importar extrato', render: viewImportar },
  config: { titulo: 'Configurações', render: viewConfig },
};

function irPara(v) {
  if (!VIEWS[v]) v = 'inicio';
  estado.view = v;
  if (location.hash !== '#' + v) history.replaceState(null, '', '#' + v);
  render();
  window.scrollTo({ top: 0 });
}

function render() {
  if (!api.conectado() && estado.view !== 'config') estado.view = 'config';
  $$('[data-view]').forEach((b) => b.classList.toggle('ativo', b.dataset.view === estado.view));
  $('#titulo').textContent = VIEWS[estado.view].titulo;
  $('#seletor-mes').hidden = ['config', 'metas', 'importar'].includes(estado.view);
  const per = periodoCiclo(estado.mes);
  $('#mes-atual').innerHTML = `${NOMES[estado.mes]} ${estado.config?.ano || ''}<small>${ddmm(per.de)} a ${ddmm(per.ate)}</small>`;
  const c = $('#conteudo');
  c.innerHTML = '';
  VIEWS[estado.view].render(c);
  atualizarBadgeFila();
}

async function trocarMes(delta) {
  estado.mes = (estado.mes + delta + 12) % 12;
  estado.mesEscolhido = true;
  render();
  if (!api.conectado()) return;
  setCarregando(true);
  try { await carregarMes(); render(); } catch (e) { toast(e.message, { erro: true }); } finally { setCarregando(false); }
}

/* ============================== Início ============================== */

function itemPendente(acao) {
  // Lançamentos ainda na fila, para aparecerem na lista na hora.
  return api.fila().filter((x) => x.acao === acao && !x.erro);
}

function totaisMes(d) {
  if (!d) return null;
  const r = d.resumo || {};
  const pend = itemPendente('addVariavel').filter((x) => mesDoItem(x) === d.mes);
  const somaPend = pend.reduce((a, x) => a + Number(x.dados.valor || 0), 0);
  return {
    entradas: r.entradas || 0,
    saidas: (r.saidas || 0) + somaPend,
    investido: r.investido || 0,
    saldo: (r.saldo || 0) - somaPend,
  };
}

function viewInicio(c) {
  const d = dadosMes();
  c.innerHTML = `
    <form class="rapido" id="form-rapido" autocomplete="off">
      <input id="txt-rapido" type="text" enterkeyhint="send" placeholder="Lançar: mercado 52,90 pix ontem" aria-label="Lançamento rápido">
      <button class="btn-primario" aria-label="Lançar">+</button>
    </form>
    <div id="inicio-corpo"></div>`;
  $('#form-rapido', c).onsubmit = (e) => {
    e.preventDefault();
    const t = $('#txt-rapido').value.trim();
    abrirLancar({ texto: t });
    $('#txt-rapido').value = '';
  };
  const corpo = $('#inicio-corpo', c);
  if (!d) { corpo.innerHTML = vazioCarregando(); return; }
  const t = totaisMes(d);
  const hoje = new Date();
  const ehMesCorrente = estado.mes === idxCiclo(iso(hoje));
  const hojeMeio = new Date(hoje.getFullYear(), hoje.getMonth(), hoje.getDate(), 12);
  const diasRestantes = ehMesCorrente ? Math.max(1, Math.round((periodoCiclo(estado.mes).ate - hojeMeio) / 864e5) + 1) : 0;
  const pctRenda = t.entradas ? (t.saidas / t.entradas) * 100 : 0;
  const fixosAPagar = d.fixos.filter((f) => !f.pago && f.valor);
  const meta = estado.config?.metas?.[estado.mes];

  corpo.innerHTML = `
    ${!d.layoutNovo ? `<div class="aviso">A aba <b>${d.mes}</b> está no layout antigo. ${d.mes === 'Dez' ? 'Peça para prepará-la a partir de Novembro.' : ''}</div>` : ''}
    <section class="tiles">
      ${tile('Entradas', t.entradas)}
      ${tile('Saídas', t.saidas)}
      ${tile('Investido', t.investido)}
      ${tile('Saldo do mês', t.saldo, t.saldo < 0 ? 'neg' : 'pos')}
    </section>
    <section class="card">
      <div class="linha-entre"><h3>Quanto da renda já foi</h3><b>${pctRenda.toLocaleString('pt-BR', { maximumFractionDigits: 0 })}%</b></div>
      ${progresso(t.saidas, t.entradas)}
      ${ehMesCorrente && t.saldo > 0 ? `<p class="dica">Dá para gastar <b>${R(t.saldo / diasRestantes)}</b> por dia até o próximo salário (${diasRestantes} ${diasRestantes === 1 ? 'dia' : 'dias'}).</p>` : ''}
      ${ehMesCorrente && t.saldo < 0 ? `<p class="dica neg">⚠ Saídas passaram das entradas em ${R(-t.saldo)}.</p>` : ''}
      ${meta && meta.meta ? `<div class="linha-entre mt"><span>Meta de investimento</span><span>${R(meta.investido || t.investido)} de ${R(meta.meta)}</span></div>${progresso(meta.investido || t.investido, meta.meta)}` : ''}
    </section>
    <div class="grade-inicio">
      <section class="card">
        <div class="linha-entre"><h3>Fixos a pagar</h3><span class="muted">${fixosAPagar.length ? R(fixosAPagar.reduce((a, f) => a + f.valor, 0)) : ''}</span></div>
        ${fixosAPagar.length ? `<ul class="lista">${fixosAPagar.map(liFixo).join('')}</ul>` : '<p class="vazio">✓ Tudo pago neste mês.</p>'}
      </section>
      <section class="card">
        <div class="linha-entre"><h3>Faturas</h3><a href="#cartoes" class="link">ver</a></div>
        ${d.faturas.length ? `<ul class="lista">${d.faturas.map((f) => `
          <li class="item"><div class="item-txt"><b>${esc(f.cartao)}</b><small>vence ${dataBR(f.vencimento)} · ${f.pago ? 'paga ✓' : 'aberta'}</small></div>
          <div class="item-valor">${R(f.real || f.prevista)}</div></li>`).join('')}</ul>` : '<p class="vazio">Sem faturas nesta aba.</p>'}
      </section>
    </div>
    <section class="card">
      <div class="linha-entre"><h3>Últimos lançamentos</h3><a href="#mes" class="link">todos</a></div>
      <ul class="lista">${ultimos(d, 8)}</ul>
    </section>
    <section class="card so-desktop"><h3>Para onde foi o dinheiro</h3><div id="g-grupos-inicio"></div></section>
    <section class="card so-desktop"><h3>Entradas e saídas no ano</h3><div id="g-ano-inicio"></div></section>`;

  ligarListas(corpo);
  if (matchMedia('(min-width: 900px)').matches) {
    desenharGrupos($('#g-grupos-inicio', corpo), 'mes');
    desenharAno($('#g-ano-inicio', corpo));
  }
}

function tile(rotulo, valor, classe = '') {
  return `<div class="tile ${classe}"><span>${rotulo}</span><b>${R(valor)}</b></div>`;
}

function vazioCarregando() {
  return api.conectado() ? '<p class="vazio">Carregando a planilha…</p>' : '<p class="vazio">Configure a conexão primeiro.</p>';
}

function ultimos(d, n) {
  const pend = itemPendente('addVariavel').filter((x) => mesDoItem(x) === d.mes)
    .map((x) => ({ ...x.dados, pendente: true }));
  const itens = [...pend, ...[...d.variaveis].sort((a, b) => (b.data || '').localeCompare(a.data || '') || b.linha - a.linha)];
  if (!itens.length) return '<p class="vazio">Nenhum gasto variável ainda.</p>';
  return itens.slice(0, n).map((v) => liVariavel(v)).join('');
}

function liVariavel(v) {
  return `<li class="item ${v.pendente ? 'pendente' : ''}" ${v.linha ? `data-editar="variaveis" data-linha="${v.linha}"` : ''}>
    <span class="avatar">${esc((v.categoria || '?').slice(0, 2))}</span>
    <div class="item-txt"><b>${esc(v.descricao || v.categoria || 'Sem descrição')}</b>
      <small>${esc(v.categoria || 'sem categoria')} · ${dataBR(v.data)} · ${esc(v.forma || '—')}${v.pendente ? ' · enviando…' : ''}</small></div>
    <div class="item-valor">${R(v.valor)}</div></li>`;
}

function liFixo(f) {
  return `<li class="item">
    <label class="check"><input type="checkbox" data-pago="fixos" data-linha="${f.linha}" ${f.pago ? 'checked' : ''} aria-label="Pago"><span></span></label>
    <div class="item-txt" data-editar="fixos" data-linha="${f.linha}"><b>${esc(f.descricao)}</b><small>${esc(f.categoria)} · ${esc(f.forma)}</small></div>
    <div class="item-valor">${R(f.valor)}</div></li>`;
}

function ligarListas(raiz) {
  $$('[data-pago]', raiz).forEach((cb) => {
    cb.onchange = () => {
      const bloco = cb.dataset.pago, linha = Number(cb.dataset.linha), pago = cb.checked;
      const d = dadosMes();
      gravar('marcarPago', { mes: d.mes, bloco, linha, pago }, `Pago: ${pago ? 'sim' : 'não'}`, () => {
        const lista = bloco === 'parcelas' ? d.parcelas : d.fixos;
        const it = lista.find((x) => x.linha === linha);
        if (it) {
          it.pago = pago;
          if (d.resumo) { d.resumo.saidas += pago ? it.valor : -it.valor; d.resumo.saldo -= pago ? it.valor : -it.valor; }
        }
      });
    };
  });
  $$('[data-editar]', raiz).forEach((li) => {
    li.onclick = () => {
      const d = dadosMes(), bloco = li.dataset.editar, linha = Number(li.dataset.linha);
      const lista = { variaveis: d.variaveis, fixos: d.fixos, entradas: d.entradas, invest: d.investimentos }[bloco];
      const it = lista.find((x) => x.linha === linha);
      if (it) abrirLancar({ editar: { bloco, item: it } });
    };
  });
}

/* ============================== Lançamentos do mês ============================== */

function viewMes(c) {
  const d = dadosMes();
  if (!d) { c.innerHTML = vazioCarregando(); return; }
  const aba = viewMes.aba || 'variaveis';
  const abas = [['variaveis', 'Variáveis', d.variaveis.length], ['fixos', 'Fixos', d.fixos.length],
    ['parcelas', 'Parcelas', d.parcelas.length], ['entradas', 'Entradas', d.entradas.length],
    ['invest', 'Investimentos', d.investimentos.length]];
  c.innerHTML = `
    <div class="abas" role="tablist">${abas.map(([k, n, q]) => `<button role="tab" data-aba="${k}" class="${k === aba ? 'ativo' : ''}">${n} <small>${q}</small></button>`).join('')}</div>
    <div class="filtro"><input type="search" id="busca" placeholder="Buscar descrição ou categoria" value="${esc(viewMes.busca || '')}"></div>
    <section class="card" id="lista-mes"></section>`;
  $$('[data-aba]', c).forEach((b) => { b.onclick = () => { viewMes.aba = b.dataset.aba; render(); }; });
  $('#busca', c).oninput = (e) => { viewMes.busca = e.target.value; desenharListaMes(); };
  desenharListaMes();
}

function desenharListaMes() {
  const d = dadosMes(), aba = viewMes.aba || 'variaveis';
  const q = normalizar(viewMes.busca || '');
  const filtra = (arr, campos) => (q ? arr.filter((x) => campos.some((k) => normalizar(x[k]).includes(q))) : arr);
  const host = $('#lista-mes');
  let html = '', total = 0;
  if (aba === 'variaveis') {
    const pend = itemPendente('addVariavel').filter((x) => mesDoItem(x) === d.mes).map((x) => ({ ...x.dados, pendente: true }));
    const itens = filtra([...pend, ...[...d.variaveis].sort((a, b) => (b.data || '').localeCompare(a.data || '') || b.linha - a.linha)], ['descricao', 'categoria', 'forma']);
    total = itens.reduce((a, x) => a + x.valor, 0);
    html = itens.length ? agruparPorDia(itens) : '<p class="vazio">Nenhum gasto variável.</p>';
  } else if (aba === 'fixos') {
    const itens = filtra(d.fixos, ['descricao', 'categoria']);
    total = itens.reduce((a, x) => a + x.valor, 0);
    html = `<ul class="lista">${itens.map(liFixo).join('') || '<p class="vazio">Nenhum gasto fixo.</p>'}</ul>
      <div class="acoes"><button class="btn" id="btn-copiar-fixos">Copiar fixos de ${MESES[(estado.mes + 11) % 12]}</button>
      <button class="btn" id="btn-novo-fixo">+ Novo fixo</button></div>`;
  } else if (aba === 'parcelas') {
    const itens = filtra(d.parcelas, ['descricao', 'categoria']);
    total = itens.reduce((a, x) => a + x.valor, 0);
    html = `<ul class="lista">${itens.map(liParcela).join('') || '<p class="vazio">Nenhuma parcela neste mês.</p>'}</ul>
      <div class="acoes"><button class="btn" id="btn-novo-parc">+ Nova compra parcelada</button></div>`;
  } else if (aba === 'entradas') {
    const itens = filtra(d.entradas, ['descricao', 'tipo']);
    total = itens.reduce((a, x) => a + x.valor, 0);
    html = `<ul class="lista">${itens.map((e) => `<li class="item" data-editar="entradas" data-linha="${e.linha}">
      <span class="avatar">R$</span><div class="item-txt"><b>${esc(e.descricao || e.tipo)}</b><small>${esc(e.tipo)} · ${dataBR(e.data)}</small></div>
      <div class="item-valor pos">${R(e.valor)}</div></li>`).join('') || '<p class="vazio">Nenhuma entrada.</p>'}</ul>
      <div class="acoes"><button class="btn" data-novo="entrada">+ Nova entrada</button></div>`;
  } else if (aba === 'invest') {
    const itens = filtra(d.investimentos, ['local']);
    total = itens.reduce((a, x) => a + x.valor, 0);
    html = `<ul class="lista">${itens.map((e) => `<li class="item" data-editar="invest" data-linha="${e.linha}">
      <span class="avatar">↗</span><div class="item-txt"><b>${esc(e.local || 'Investimento')}</b></div>
      <div class="item-valor">${R(e.valor)}</div></li>`).join('') || '<p class="vazio">Nenhum investimento.</p>'}</ul>
      <div class="acoes"><button class="btn" data-novo="investimento">+ Novo investimento</button></div>`;
  }
  host.innerHTML = `<div class="linha-entre total"><span>Total</span><b>${R(total)}</b></div>${html}`;
  ligarListas(host);
  const bc = $('#btn-copiar-fixos', host);
  if (bc) bc.onclick = () => {
    const de = MESES[(estado.mes + 11) % 12];
    if (!confirm(`Copiar os gastos fixos de ${de} para ${d.mes} (como não pagos)? Os que já existem aqui não serão duplicados.`)) return;
    gravar('copiarFixos', { de, para: d.mes }, `Copiar fixos de ${de}`);
  };
  const bn = $('#btn-novo-fixo', host); if (bn) bn.onclick = () => abrirLancar({ tipo: 'fixo' });
  const bp = $('#btn-novo-parc', host); if (bp) bp.onclick = () => abrirLancar({ tipo: 'parcelado' });
  $$('[data-novo]', host).forEach((b) => { b.onclick = () => abrirLancar({ tipo: b.dataset.novo }); });
}

function agruparPorDia(itens) {
  const grupos = {};
  itens.forEach((x) => { (grupos[x.data || ''] ||= []).push(x); });
  return Object.keys(grupos).sort().reverse().map((dia) => {
    const soma = grupos[dia].reduce((a, x) => a + x.valor, 0);
    return `<div class="dia"><span>${dia ? new Date(dia + 'T12:00').toLocaleDateString('pt-BR', { weekday: 'short', day: '2-digit', month: '2-digit' }) : 'Sem data'}</span><span>${R(soma)}</span></div>
      <ul class="lista">${grupos[dia].map(liVariavel).join('')}</ul>`;
  }).join('');
}

function liParcela(p) {
  return `<li class="item">
    <label class="check"><input type="checkbox" data-pago="parcelas" data-linha="${p.linha}" ${p.pago ? 'checked' : ''} aria-label="Pago"><span></span></label>
    <div class="item-txt"><b>${esc(p.descricao)}</b><small>${p.atual}/${p.qtd} · ${esc(p.categoria || '')} · ${esc(p.forma)}</small></div>
    <div class="item-valor">${R(p.valor)}</div></li>`;
}

/* ============================== Gráficos ============================== */

/** Dados do ano mostrado nos gráficos: o atual ou um ano arquivado. */
function anoAtivo() {
  if (estado.view === 'graficos' && estado.anoGrafico) return estado.arquivos[estado.anoGrafico] || null;
  return estado.ano;
}

function viewGraficos(c) {
  const escopo = estado.graficoEscopo;
  const arquivados = estado.config?.arquivos || [];
  const anoSel = estado.anoGrafico;
  if (anoSel && !estado.arquivos[anoSel]) {
    c.innerHTML = '<p class="vazio">Carregando o arquivo de ' + anoSel + '…</p>';
    api.chamar('arquivo', { ano: anoSel })
      .then((d) => { estado.arquivos[anoSel] = d; render(); })
      .catch((e) => { toast(e.message, { erro: true }); estado.anoGrafico = null; render(); });
    return;
  }
  const anos = arquivados.length ? `<div class="seg" role="group" aria-label="Ano">
      <button data-ano="" class="${!anoSel ? 'ativo' : ''}">${estado.config.ano}</button>
      ${[...arquivados].reverse().map((a) => `<button data-ano="${a}" class="${anoSel === a ? 'ativo' : ''}">${a}</button>`).join('')}</div>` : '';
  c.innerHTML = `${anos}
    <section class="card"><h3>Entradas e saídas em ${anoSel || estado.config?.ano || 'no ano'}</h3><div id="g-ano"></div>
      <details class="tabela"><summary>Ver tabela</summary><div id="t-ano"></div></details></section>
    <div class="seg" role="group" aria-label="Período">
      <button data-escopo="mes" class="${escopo === 'mes' ? 'ativo' : ''}">${NOMES[estado.mes]}</button>
      <button data-escopo="ano" class="${escopo === 'ano' ? 'ativo' : ''}">Ano todo</button></div>
    <div class="grade-inicio">
      <section class="card"><h3>Por grupo</h3><p class="muted">Toque num grupo para ver as categorias.</p><div id="g-grupos"></div></section>
      <section class="card"><h3>Por forma de pagamento</h3><div id="g-formas"></div></section>
    </div>
    <section class="card"><h3>Maiores gastos de ${NOMES[estado.mes]}</h3><ul class="lista" id="top"></ul></section>`;
  $$('[data-escopo]', c).forEach((b) => { b.onclick = () => { estado.graficoEscopo = b.dataset.escopo; render(); }; });
  $$('[data-ano]', c).forEach((b) => { b.onclick = () => { estado.anoGrafico = b.dataset.ano ? Number(b.dataset.ano) : null; desenharGrupos.sel = null; render(); }; });
  desenharAno($('#g-ano', c), $('#t-ano', c));
  desenharGrupos($('#g-grupos', c), escopo);
  desenharFormas($('#g-formas', c), escopo);
  const d = anoSel ? null : dadosMes();
  const top = anoSel
    ? (estado.arquivos[anoSel].maiores || []).filter((x) => x.mes === MESES[estado.mes])
    : (d ? [...d.variaveis].sort((a, b) => b.valor - a.valor) : []);
  $('#top', c).innerHTML = top.slice(0, 5).map(liVariavel).join('') || '<p class="vazio">Nada ainda.</p>';
  ligarListas(c);
}

function desenharAno(host, tabela) {
  const meses = anoAtivo()?.meses;
  if (!meses) { host.innerHTML = vazioCarregando(); return; }
  const ent = meses.map((m) => m.resumo?.entradas || 0);
  const sai = meses.map((m) => m.resumo?.saidas || 0);
  colunasAgrupadas(host, {
    rotulos: MESES, destaque: estado.mes,
    series: [{ nome: 'Entradas', cor: 'var(--s1)', valores: ent }, { nome: 'Saídas', cor: 'var(--s2)', valores: sai }],
  });
  if (tabela) {
    tabela.innerHTML = `<table><thead><tr><th>Mês</th><th>Entradas</th><th>Saídas</th><th>Investido</th><th>Saldo</th></tr></thead><tbody>
      ${meses.map((m, i) => `<tr><td>${MESES[i]}</td><td>${R(ent[i])}</td><td>${R(sai[i])}</td><td>${R(m.resumo?.investido)}</td><td class="${(m.resumo?.saldo || 0) < 0 ? 'neg' : ''}">${R(m.resumo?.saldo)}</td></tr>`).join('')}
      <tr class="soma"><td>Total</td><td>${R(ent.reduce((a, b) => a + b, 0))}</td><td>${R(sai.reduce((a, b) => a + b, 0))}</td>
      <td>${R(meses.reduce((a, m) => a + (m.resumo?.investido || 0), 0))}</td><td>${R(meses.reduce((a, m) => a + (m.resumo?.saldo || 0), 0))}</td></tr></tbody></table>`;
  }
}

function somarMeses(escopo, campo) {
  const meses = anoAtivo()?.meses || [];
  const lista = escopo === 'ano' ? meses : meses.filter((m) => m.indice === estado.mes + 1);
  const out = {};
  lista.forEach((m) => Object.entries(m[campo] || {}).forEach(([k, v]) => { out[k] = (out[k] || 0) + v; }));
  return out;
}

function desenharGrupos(host, escopo) {
  if (!anoAtivo()) { host.innerHTML = vazioCarregando(); return; }
  const porGrupo = somarMeses(escopo, 'porGrupo');
  const grupoSel = desenharGrupos.sel;
  if (grupoSel && porGrupo[grupoSel]) {
    const meses = anoAtivo()?.meses || [];
    const lista = escopo === 'ano' ? meses : meses.filter((m) => m.indice === estado.mes + 1);
    const soma = {};
    lista.forEach((m) => Object.entries(m.porGrupoCat?.[grupoSel] || {}).forEach(([k, v]) => { soma[k] = (soma[k] || 0) + v; }));
    const cats = Object.entries(soma);
    host.innerHTML = `<button class="link voltar">‹ todos os grupos</button><div></div>`;
    $('.voltar', host).onclick = () => { desenharGrupos.sel = null; desenharGrupos(host, escopo); };
    barrasHorizontais(host.lastElementChild, { itens: cats.map(([k, v]) => ({ rotulo: esc(k), valor: v })), cor: 'var(--s1)' });
    return;
  }
  barrasHorizontais(host, {
    itens: Object.entries(porGrupo).map(([k, v]) => ({ rotulo: esc(k), valor: v, chave: k })),
    onClick: (it) => { desenharGrupos.sel = it.chave; desenharGrupos(host, escopo); },
  });
}

function desenharFormas(host, escopo) {
  if (!anoAtivo()) { host.innerHTML = vazioCarregando(); return; }
  const porForma = somarMeses(escopo, 'porForma');
  barrasHorizontais(host, { itens: Object.entries(porForma).map(([k, v]) => ({ rotulo: esc(k), valor: v })), cor: 'var(--s1)' });
}

/* ============================== Importar extrato ============================== */

const K_IMPORTADOS = 'fin_importados';   // ids do banco já enviados deste aparelho
const K_MEMORIA = 'fin_imp_memoria';     // como você lançou cada loja/pessoa da última vez
const lerJSON = (k, padrao) => { try { return JSON.parse(localStorage.getItem(k)) ?? padrao; } catch { return padrao; } };

function viewImportar(c) {
  const st = viewImportar.st;
  c.innerHTML = `
    <section class="card" id="imp-arquivo">
      <h3>Extrato do banco</h3>
      <p class="muted">Envie o CSV do Nubank (conta ou cartão). O app mostra o que ainda não está na planilha; você marca o que entra e como entra.</p>
      <label class="btn imp-escolher">Escolher arquivo CSV<input type="file" id="imp-file" accept=".csv,text/csv" hidden></label>
      <p class="dica">No computador, também dá para arrastar o arquivo para cá.</p>
    </section>
    <div id="imp-lista"></div>`;
  const abrir = async (file) => {
    if (!file) return;
    try {
      await prepararImportacao(lerExtrato(await file.text()), file.name);
    } catch (e) { toast(e.message, { erro: true, tempo: 6000 }); }
  };
  $('#imp-file', c).onchange = (e) => abrir(e.target.files[0]);
  const box = $('#imp-arquivo', c);
  box.ondragover = (e) => { e.preventDefault(); box.classList.add('arrastando'); };
  box.ondragleave = () => box.classList.remove('arrastando');
  box.ondrop = (e) => { e.preventDefault(); box.classList.remove('arrastando'); abrir(e.dataTransfer.files[0]); };
  if (st) desenharImportacao();
}

async function prepararImportacao({ banco, itens }, arquivo) {
  if (!estado.config) throw new Error('Carregue a planilha primeiro.');
  const ano = estado.config.ano;
  // Abas que podem ter esses lançamentos: a do ciclo de cada data e as vizinhas.
  const idx = new Set();
  itens.forEach((x) => { if (Number(x.data.slice(0, 4)) === ano) { const i = idxCiclo(x.data); [i - 1, i, i + 1].forEach((k) => { if (k >= 0 && k < 12) idx.add(k); }); } });
  setCarregando(true);
  try {
    await Promise.all([...idx].map((k) => carregarMes(MESES[k]).catch(() => null)));
  } finally { setCarregando(false); }

  const lancados = [];
  [...idx].forEach((k) => {
    const d = estado.meses[MESES[k]];
    if (!d) return;
    d.variaveis.forEach((x) => lancados.push({ valor: x.valor, data: x.data, descricao: x.descricao, onde: `${d.mes} · variável` }));
    d.fixos.forEach((x) => lancados.push({ valor: x.valor, data: x.data, descricao: x.descricao, onde: `${d.mes} · fixo` }));
    d.entradas.forEach((x) => lancados.push({ valor: x.valor, data: x.data, descricao: x.descricao || x.tipo, onde: `${d.mes} · entrada` }));
  });
  // O que ainda está na fila do aparelho também conta.
  api.fila().filter((x) => x.acao.startsWith('add') && x.dados?.valor).forEach((x) => {
    lancados.push({ valor: Number(x.dados.valor), data: x.dados.data, descricao: x.dados.descricao, onde: 'na fila' });
  });

  const importados = new Set(lerJSON(K_IMPORTADOS, []));
  const memoria = lerJSON(K_MEMORIA, {});
  const ctx = { formas: estado.config.formas, palavras: estado.config.palavras, categorias: categoriasNomes() };
  const linhas = cruzar(itens, lancados).map((x) => {
    const lembra = memoria[x.contraparte] || {};
    let motivo = x.ignorar;
    if (Number(x.data.slice(0, 4)) !== ano) motivo = `Fora de ${ano}`;
    if (importados.has(x.id)) motivo = 'Já importado deste aparelho';
    if (x.lancado) motivo = `Já lançado: ${x.lancado.descricao || ''} (${x.lancado.onde})`;
    const sugestao = x.saida ? (interpretar(x.nome, ctx) || {}) : {};
    return {
      ...x, motivo,
      sel: !motivo && x.saida,
      tipo: lembra.tipo || (x.saida ? 'variavel' : 'entrada'),
      descricao: lembra.descricao || x.nome,
      categoria: lembra.categoria || sugestao.categoria || '',
      forma: x.forma === 'Crédito Nubank' ? x.forma : (lembra.forma || x.forma),
    };
  });
  viewImportar.st = { banco, arquivo, linhas, verTodos: false };
  desenharImportacao();
}

function desenharImportacao() {
  const st = viewImportar.st, host = $('#imp-lista');
  if (!st || !host) return;
  const novos = st.linhas.filter((x) => !x.motivo);
  const visiveis = st.verTodos ? st.linhas : novos;
  const sel = st.linhas.filter((x) => x.sel);
  const formas = estado.config.formas;
  host.innerHTML = `
    <section class="card">
      <div class="linha-entre"><h3>${esc(st.banco)}</h3><span class="muted">${esc(st.arquivo)}</span></div>
      <p class="muted">${st.linhas.length} movimentações · <b>${novos.length} não encontradas na planilha</b> · ${st.linhas.length - novos.length} já lançadas ou ignoradas</p>
      <label class="check-txt"><input type="checkbox" id="imp-todos" ${st.verTodos ? 'checked' : ''}> Mostrar também as já lançadas e ignoradas</label>
      <ul class="lista imp">${visiveis.map((x) => {
        const i = st.linhas.indexOf(x);
        return `<li class="imp-item ${x.sel ? 'sel' : ''} ${x.motivo ? 'off' : ''}">
          <input type="checkbox" class="imp-check" data-sel="${i}" ${x.sel ? 'checked' : ''} aria-label="Lançar">
          <div class="imp-corpo">
            <div class="linha-entre"><b>${dataBR(x.data)} · ${esc(x.nome)}</b><b class="${x.saida ? '' : 'pos'}">${x.saida ? '' : '+'}${R(x.valor)}</b></div>
            <small class="muted">${esc(x.original.slice(0, 70))}${x.motivo ? ` · <i>${esc(x.motivo)}</i>` : ''}</small>
            ${x.sel ? `<div class="imp-campos">
              <input type="text" data-campo="descricao" data-i="${i}" value="${esc(x.descricao)}" maxlength="80" placeholder="Descrição">
              <select data-campo="tipo" data-i="${i}">
                <option value="variavel" ${x.tipo === 'variavel' ? 'selected' : ''}>Gasto variável</option>
                <option value="fixo" ${x.tipo === 'fixo' ? 'selected' : ''}>Gasto fixo</option>
                <option value="entrada" ${x.tipo === 'entrada' ? 'selected' : ''}>Entrada</option>
              </select>
              ${x.tipo === 'entrada' ? '' : `<select data-campo="categoria" data-i="${i}">${opcoesCategorias(x.categoria)}</select>
              <select data-campo="forma" data-i="${i}">${formas.map((f) => `<option ${f === x.forma ? 'selected' : ''}>${esc(f)}</option>`).join('')}</select>`}
              <small class="muted">Vai para a aba ${MESES[idxCiclo(x.data)]}</small>
            </div>` : ''}
          </div></li>`;
      }).join('') || '<p class="vazio">Tudo deste extrato já está na planilha.</p>'}</ul>
      <div class="acoes"><button class="btn-primario" id="imp-lancar" ${sel.length ? '' : 'disabled'}>Lançar ${sel.length} selecionado(s) · ${R(sel.reduce((a, x) => a + x.valor, 0))}</button></div>
    </section>`;
  $('#imp-todos', host).onchange = (e) => { st.verTodos = e.target.checked; desenharImportacao(); };
  $$('[data-sel]', host).forEach((cb) => { cb.onchange = () => { st.linhas[Number(cb.dataset.sel)].sel = cb.checked; desenharImportacao(); }; });
  $$('[data-campo]', host).forEach((el) => {
    el.onchange = () => {
      const x = st.linhas[Number(el.dataset.i)];
      x[el.dataset.campo] = el.value;
      if (el.dataset.campo === 'tipo') desenharImportacao();
    };
  });
  $('#imp-lancar', host).onclick = lancarImportacao;
}

function lancarImportacao() {
  const st = viewImportar.st;
  const sel = st.linhas.filter((x) => x.sel);
  const semCat = sel.filter((x) => x.tipo !== 'entrada' && !x.categoria);
  if (semCat.length && !confirm(`${semCat.length} item(ns) sem categoria. Lançar mesmo assim?`)) return;
  const importados = lerJSON(K_IMPORTADOS, []);
  const memoria = lerJSON(K_MEMORIA, {});
  sel.forEach((x) => {
    const mes = MESES[idxCiclo(x.data)];
    const base = { mes, data: x.data, descricao: x.descricao.trim() || x.nome, valor: x.valor };
    const resumo = `${base.descricao} ${R(x.valor)}`;
    if (x.tipo === 'entrada') api.enfileirar('addEntrada', { ...base, tipo: 'Renda variável' }, resumo, x.id);
    else if (x.tipo === 'fixo') api.enfileirar('addFixo', { ...base, categoria: x.categoria, forma: x.forma, pago: true }, resumo, x.id);
    else api.enfileirar('addVariavel', { ...base, categoria: x.categoria, forma: x.forma }, resumo, x.id);
    importados.push(x.id);
    memoria[x.contraparte] = { tipo: x.tipo, descricao: x.descricao, categoria: x.categoria, forma: x.forma };
    x.sel = false;
    x.motivo = 'Enviado agora';
  });
  localStorage.setItem(K_IMPORTADOS, JSON.stringify(importados.slice(-3000)));
  localStorage.setItem(K_MEMORIA, JSON.stringify(memoria));
  toast(`${sel.length} lançamento(s) enviados para a planilha.`);
  desenharImportacao();
  sincronizar();
}

/* ============================== Cartões ============================== */

function viewCartoes(c) {
  const d = dadosMes();
  if (!d) { c.innerHTML = vazioCarregando(); return; }
  const parc = estado.config?.parcelamentos || [];
  c.innerHTML = `
    <section class="card"><h3>Faturas de ${NOMES[estado.mes]}</h3>
      ${d.faturas.length ? d.faturas.map((f) => `
        <div class="fatura" data-linha="${f.linha}">
          <div class="linha-entre"><b>${esc(f.cartao)}</b><span class="muted">vence ${dataBR(f.vencimento)}</span></div>
          ${f.periodo ? `<small class="muted">Compras de ${dataBR(f.periodo.de)} a ${dataBR(f.periodo.ate)} + fixos e parcelas do mês · ${f.qtdCompras} lançamento(s)</small>` : ''}
          <div class="fatura-nums">
            <div><small>Prevista (lançada)</small><b>${R(f.prevista)}</b></div>
            <label><small>Fatura real</small><input type="number" step="0.01" inputmode="decimal" value="${f.real || ''}" data-real></label>
            <label class="check-txt"><input type="checkbox" data-fpago ${f.pago ? 'checked' : ''}> Paga</label>
          </div>
          ${f.aberta ? `<p class="dica">Fatura aberta (próximo mês): ${R(f.aberta.valor)} em ${f.aberta.qtd} compra(s) de ${dataBR(f.aberta.de)} a ${dataBR(f.aberta.ate)}.</p>` : ''}
          ${f.real && Math.abs(f.real - f.prevista) > 0.009 ? `<p class="dica">${f.real > f.prevista ? `Faltam ${R(f.real - f.prevista)} em gastos não lançados neste cartão.` : `Lançado ${R(f.prevista - f.real)} a mais que a fatura.`}</p>` : ''}
        </div>`).join('') : `<p class="vazio">A aba ${d.mes} não tem o quadro de faturas por cartão (layout antigo).</p>`}
    </section>
    <section class="card"><div class="linha-entre"><h3>Parcelas deste mês</h3><span class="muted">${R(d.parcelas.reduce((a, p) => a + p.valor, 0))}</span></div>
      <ul class="lista">${d.parcelas.map(liParcela).join('') || '<p class="vazio">Nenhuma.</p>'}</ul></section>
    <section class="card"><h3>Compromissos dos próximos meses</h3><p class="muted">Soma das parcelas já cadastradas na aba Parcelas.</p><div id="futuro"></div></section>
    <section class="card"><div class="linha-entre"><h3>Compras parceladas</h3><button class="btn" id="btn-novo-parc">+ Nova</button></div>
      <p class="muted">Toque numa compra para trocar o cartão. Vale para todos os meses dela.</p>
      <ul class="lista">${parc.map((p, i) => `<li class="item" data-parc="${i}"><div class="item-txt"><b>${esc(p.descricao)}</b>
        <small>${p.qtd}x de ${R(p.parcela)} · ${esc(p.forma)} · até ${p.ultima ? p.ultima.slice(5, 7) + '/' + p.ultima.slice(0, 4) : '?'}</small></div>
        <div class="item-valor">${R(p.total)}</div></li>`).join('') || '<p class="vazio">Nenhuma cadastrada.</p>'}</ul></section>`;

  $$('.fatura', c).forEach((box) => {
    const linha = Number(box.dataset.linha);
    $('[data-real]', box).onchange = (e) => gravar('setFatura', { mes: d.mes, linha, real: Number(e.target.value || 0) }, 'Fatura real');
    $('[data-fpago]', box).onchange = (e) => gravar('setFatura', { mes: d.mes, linha, pago: e.target.checked }, 'Fatura paga');
  });
  $('#btn-novo-parc', c).onclick = () => abrirLancar({ tipo: 'parcelado' });
  $$('[data-parc]', c).forEach((li) => { li.onclick = () => abrirParcelamento(parc[Number(li.dataset.parc)]); });
  ligarListas(c);

  // Próximos 6 meses
  const ano = estado.config?.ano || new Date().getFullYear();
  const itens = [];
  for (let k = 1; k <= 6; k++) {
    const alvo = new Date(ano, estado.mes + k, 1);
    const chave = alvo.getFullYear() * 12 + alvo.getMonth();
    let soma = 0; const quais = [];
    parc.forEach((p) => {
      if (!p.primeira || !p.ultima) return;
      const ini = Number(p.primeira.slice(0, 4)) * 12 + Number(p.primeira.slice(5, 7)) - 1;
      const fim = Number(p.ultima.slice(0, 4)) * 12 + Number(p.ultima.slice(5, 7)) - 1;
      if (chave >= ini && chave <= fim) {
        const v = chave === fim ? p.ultimaValor : p.parcela;
        soma += v; quais.push(`${esc(p.descricao)} ${chave - ini + 1}/${p.qtd}`);
      }
    });
    itens.push({ rotulo: `${MESES[alvo.getMonth()]}/${String(alvo.getFullYear()).slice(2)}`, valor: soma, sub: quais.join(' · ') });
  }
  const host = $('#futuro', c);
  host.innerHTML = '';
  if (!itens.some((x) => x.valor)) { host.innerHTML = '<p class="vazio">Nenhuma parcela futura.</p>'; return; }
  const max = Math.max(...itens.map((x) => x.valor));
  host.innerHTML = `<div class="hbars">${itens.map((x) => `<div class="hbar"><div class="hbar-top"><span class="hbar-nome">${x.rotulo}</span><span class="hbar-valor">${R(x.valor)}</span></div>
    <div class="trilho"><div style="width:${max ? (x.valor / max) * 100 : 0}%"></div></div>${x.sub ? `<div class="hbar-sub">${x.sub}</div>` : ''}</div>`).join('')}</div>`;
}

/* ============================== Metas ============================== */

function viewMetas(c) {
  const metas = estado.config?.metas || [];
  const d = dadosMes();
  const totalMeta = metas.reduce((a, m) => a + m.meta, 0), totalInv = metas.reduce((a, m) => a + m.investido, 0);
  c.innerHTML = `
    <section class="card"><div class="linha-entre"><h3>Investimentos no ano</h3><b>${R(totalInv)} de ${R(totalMeta)}</b></div>${progresso(totalInv, totalMeta)}</section>
    <section class="card"><h3>Meta por mês</h3><p class="muted">Toque no valor da meta para alterar.</p>
      <ul class="lista metas">${metas.map((m, i) => `<li class="item ${i === estado.mes ? 'atual' : ''}">
        <div class="item-txt"><b>${NOMES[i]}</b>${progresso(m.investido, m.meta)}<small>${R(m.investido)} investido</small></div>
        <button class="meta-valor" data-meta="${i}">${R(m.meta)}</button></li>`).join('')}</ul></section>
    <section class="card"><div class="linha-entre"><h3>Investimentos de ${NOMES[estado.mes]}</h3><button class="btn" data-novo="investimento">+ Novo</button></div>
      <ul class="lista">${(d?.investimentos || []).map((e) => `<li class="item" data-editar="invest" data-linha="${e.linha}"><div class="item-txt"><b>${esc(e.local)}</b></div><div class="item-valor">${R(e.valor)}</div></li>`).join('') || '<p class="vazio">Nenhum.</p>'}</ul></section>`;
  $$('[data-meta]', c).forEach((b) => {
    b.onclick = () => {
      const i = Number(b.dataset.meta);
      const v = prompt(`Meta de investimento de ${NOMES[i]} (R$):`, String(metas[i].meta).replace('.', ','));
      if (v === null) return;
      const n = Number(v.replace(/\./g, '').replace(',', '.'));
      if (isNaN(n)) return toast('Valor inválido', { erro: true });
      gravar('setMeta', { mes: i + 1, valor: n }, `Meta ${MESES[i]}`, () => { metas[i].meta = n; });
    };
  });
  $$('[data-novo]', c).forEach((b) => { b.onclick = () => abrirLancar({ tipo: b.dataset.novo }); });
  ligarListas(c);
}

/* ============================== Configurações ============================== */

function viewConfig(c) {
  const cx = api.conexao();
  const f = api.fila();
  c.innerHTML = `
    <section class="card">
      <h3>Conexão com a planilha</h3>
      <p class="muted">Cole o endereço da implantação do Apps Script (termina em <code>/exec</code>) e o token gerado pela função <code>configurarToken</code>.</p>
      <form id="form-cx" class="form">
        <label>Endereço da API<input name="url" type="url" required placeholder="https://script.google.com/macros/s/…/exec" value="${esc(cx.url || '')}"></label>
        <label>Token<input name="token" type="password" required autocomplete="off" value="${esc(cx.token || '')}"></label>
        <div class="acoes"><button class="btn-primario">Salvar e testar</button></div>
      </form>
    </section>
    <section class="card">
      <h3>Fila de envio</h3>
      ${f.length ? `<ul class="lista">${f.map((x) => `<li class="item"><div class="item-txt"><b>${esc(x.resumo || x.acao)}</b>
        <small>${x.erro ? `<span class="neg">Erro: ${esc(x.erro)}</span>` : 'aguardando envio'}</small></div>
        <button class="btn" data-desc="${x.id}">Descartar</button></li>`).join('')}</ul>
        <div class="acoes"><button class="btn" id="btn-reenviar">Tentar enviar agora</button></div>` : '<p class="vazio">Nada pendente. Tudo salvo na planilha.</p>'}
    </section>
    <section class="card">
      <h3>Dados</h3>
      <form id="form-prefs" class="form duas">
        <label>Dia do salário (o mês vira nesse dia)<input name="dia" type="number" min="1" max="28" inputmode="numeric" value="${diaSalario()}"></label>
        <div class="acoes"><button class="btn">Salvar dia</button></div>
      </form>
      <div class="acoes"><button class="btn" id="btn-forcar">Recarregar tudo da planilha</button></div>
      <p class="muted">${estado.config ? `Planilha: <b>${esc(estado.config.titulo)}</b> · ${estado.config.categorias.length} categorias · ${Object.keys(estado.config.palavras).length} palavras-chave` : ''}</p>
    </section>
    <section class="card">
      <h3>Virar o ano</h3>
      <p class="muted">Use depois do salário de janeiro, quando fecha o ciclo de dezembro. A planilha guarda uma cópia de segurança no seu Drive,
        cria a aba <b>${estado.config?.ano || 'do ano'}</b> com todos os lançamentos, zera Jan a Dez (mantendo os fixos) e passa as parcelas para o ano novo.
        O endereço e o token do app continuam os mesmos.</p>
      <button class="btn perigo" id="btn-virar" ${estado.config ? '' : 'disabled'}>Arquivar ${estado.config?.ano || ''} e começar ${estado.config ? estado.config.ano + 1 : ''}</button>
    </section>
    <section class="card">
      <h3>Instalar no celular</h3>
      <p class="muted">No Chrome do Android: menu ⋮ → <b>Adicionar à tela inicial</b> (ou <b>Instalar app</b>). Ele abre em tela cheia, como um app.</p>
      <button class="btn" id="btn-instalar" hidden>Instalar agora</button>
      <p class="muted">Versão do app: <span id="versao"></span>. Ele se atualiza sozinho quando há versão nova.</p>
    </section>`;
  $('#form-cx', c).onsubmit = async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    api.salvarConexao(fd.get('url'), fd.get('token'));
    setCarregando(true);
    try {
      await api.chamar('ping');
      toast('Conectado à planilha ✓');
      await Promise.all([carregarInicio(true), carregarMes()]);
      irPara('inicio');
    } catch (err) { toast(err.message, { erro: true, tempo: 7000 }); } finally { setCarregando(false); }
  };
  $$('[data-desc]', c).forEach((b) => { b.onclick = () => { api.descartar(b.dataset.desc); render(); }; });
  const br = $('#btn-reenviar', c);
  if (br) br.onclick = async () => {
    // recolocar itens com erro para nova tentativa
    const fila = api.fila().map((x) => ({ ...x, erro: undefined }));
    localStorage.setItem('fin_fila', JSON.stringify(fila));
    await sincronizar(); render();
  };
  $('#btn-forcar', c).onclick = () => atualizarTudo(true);
  $('#form-prefs', c).onsubmit = (e) => {
    e.preventDefault();
    const n = Number(new FormData(e.target).get('dia'));
    if (!(n >= 1 && n <= 28)) return toast('Dia precisa ser entre 1 e 28.', { erro: true });
    gravar('setPrefs', { diaSalario: n }, `Dia do salário: ${n}`, () => { estado.config.prefs = { ...(estado.config.prefs || {}), diaSalario: n }; });
    toast(`Dia do salário: ${n}`);
  };
  $('#versao', c).textContent = VERSAO_APP;
  $('#btn-virar', c).onclick = async () => {
    const ano = estado.config.ano;
    const txt = prompt(`Isto arquiva ${ano} e zera os 12 meses para ${ano + 1}.\nDigite VIRAR para confirmar:`);
    if (txt === null) return;
    if (txt.trim().toUpperCase() !== 'VIRAR') return toast('Não confirmado. Nada foi alterado.');
    setCarregando(true);
    toast('Virando o ano… pode levar até 2 minutos. Não feche o app.', { tempo: 120000 });
    try {
      await sincronizar(false);
      const r = await api.chamar('virarAno', { confirmar: 'SIM' });
      estado.mesEscolhido = false;
      estado.meses = {};
      await atualizarTudo(true);
      toast(`Pronto: ${r.lancamentos} lançamentos de ${r.arquivado} arquivados. Backup: ${r.backup}.`, { tempo: 10000 });
    } catch (e) { toast(e.message, { erro: true, tempo: 10000 }); } finally { setCarregando(false); }
  };
  if (instalarEvt) { const bi = $('#btn-instalar', c); bi.hidden = false; bi.onclick = () => instalarEvt.prompt(); }
}

/* ============================== Folha de lançamento ============================== */

const TIPOS = [['variavel', 'Gasto'], ['fixo', 'Fixo'], ['parcelado', 'Parcelado'], ['entrada', 'Entrada'], ['investimento', 'Investir']];

function opcoesCategorias(sel) {
  const porGrupo = {};
  (estado.config?.categorias || []).forEach((c) => { (porGrupo[c.grupo] ||= []).push(c.nome); });
  return `<option value="">Escolha a categoria</option>` + Object.entries(porGrupo).map(([g, cs]) =>
    `<optgroup label="${esc(g)}">${cs.map((n) => `<option ${n === sel ? 'selected' : ''}>${esc(n)}</option>`).join('')}</optgroup>`).join('')
    + (sel && !categoriasNomes().includes(sel) ? `<option selected>${esc(sel)}</option>` : '');
}

function abrirLancar({ texto = '', tipo, editar } = {}) {
  if (!estado.config) { toast('Carregue a planilha primeiro (Configurações).', { erro: true }); return; }
  const dlg = $('#lancar');
  const ctx = { formas: estado.config.formas, palavras: estado.config.palavras, categorias: categoriasNomes() };
  const hoje = iso(new Date());
  const mesPadrao = estado.mes;
  const f = {
    tipo: tipo || 'variavel', valor: '', descricao: '', categoria: '', forma: '', data: dataPadrao(), parcelas: 3,
    tipoEntrada: 'Renda fixa', pago: false, mesManual: '', primeira: `${estado.config.ano}-${String(mesPadrao + 1).padStart(2, '0')}`,
  };
  let tocados = new Set();
  let palavraSugerida = '';
  let catAuto = false;

  function dataPadrao() {
    // Vendo outro mês: sugere o primeiro dia do ciclo dele.
    if (estado.mes === idxCiclo(hoje)) return hoje;
    return iso(periodoCiclo(estado.mes).de);
  }

  if (editar) {
    const it = editar.item;
    f.tipo = { variaveis: 'variavel', fixos: 'fixo', entradas: 'entrada', invest: 'investimento' }[editar.bloco];
    Object.assign(f, {
      valor: it.valor, descricao: it.descricao || it.local || '', categoria: it.categoria || '', forma: it.forma || '',
      data: it.data || '', tipoEntrada: it.tipo || 'Renda fixa', pago: !!it.pago,
    });
  }

  function aplicarTexto(t) {
    const r = interpretar(t, ctx);
    if (!r) return;
    if (!tocados.has('tipo') && !editar && r.tipo !== 'variavel') f.tipo = r.tipo;
    if (!tocados.has('tipo') && !editar && r.parcelas > 1) f.tipo = 'parcelado';
    if (r.parcelas > 1) f.parcelas = r.parcelas;
    if (!tocados.has('valor') && r.valor) f.valor = r.valor;
    if (!tocados.has('descricao')) f.descricao = r.descricao;
    if (!tocados.has('categoria')) { f.categoria = r.categoria; catAuto = !!r.categoria; }
    if (!tocados.has('forma') && r.forma) f.forma = r.forma;
    if (!tocados.has('data')) f.data = r.data;
    palavraSugerida = r.palavraChave;
    preencher();
  }

  function mesDestino() {
    if (f.mesManual) return f.mesManual;
    if (f.tipo === 'variavel' || f.tipo === 'entrada') return f.data ? MESES[idxCiclo(f.data)] : mesNome();
    return mesNome();
  }

  dlg.innerHTML = `
    <form method="dialog" class="folha" id="form-lancar" autocomplete="off">
      <div class="folha-topo"><h2>${editar ? 'Editar' : 'Novo lançamento'}</h2><button type="button" class="fechar" aria-label="Fechar">✕</button></div>
      ${editar ? '' : `<div class="seg tipos" role="group">${TIPOS.map(([k, n]) => `<button type="button" data-tipo="${k}">${n}</button>`).join('')}</div>
      <input id="l-texto" class="texto-livre" type="text" placeholder="Escreva do seu jeito: uber 10 débito ontem" value="${esc(texto)}">`}
      <label class="valor-grande"><span>R$</span><input id="l-valor" type="text" inputmode="decimal" placeholder="0,00" required></label>
      <div class="campo" data-p="descricao"><label>Descrição<input id="l-desc" type="text" maxlength="80"></label></div>
      <div class="campo" data-p="categoria"><label>Categoria<select id="l-cat"></select></label>
        <label class="check-txt" id="l-aprender-box" hidden><input type="checkbox" id="l-aprender" checked> <span id="l-aprender-txt"></span></label></div>
      <div class="campo" data-p="forma"><span class="rotulo">Forma de pagamento</span><div class="chips" id="l-formas"></div></div>
      <div class="campo" data-p="data"><label>Data<input id="l-data" type="date"></label></div>
      <div class="campo" data-p="parcelas"><div class="duas">
        <label>Nº de parcelas<input id="l-parc" type="number" min="2" max="48" inputmode="numeric"></label>
        <label>1ª parcela em<input id="l-primeira" type="month"></label></div>
        <p class="dica" id="l-parc-info"></p></div>
      <div class="campo" data-p="tipoEntrada"><label>Tipo<select id="l-tipoent"><option>Renda fixa</option><option>Renda variável</option></select></label></div>
      <div class="campo" data-p="pago"><label class="check-txt"><input type="checkbox" id="l-pago"> Já está pago</label></div>
      <p class="destino" id="l-destino"></p>
      <div class="acoes folha-acoes">
        ${editar ? '<button type="button" class="btn perigo" id="l-apagar">Apagar</button>' : '<button type="button" class="btn" id="l-outro">Salvar e lançar outro</button>'}
        <button class="btn-primario" id="l-salvar">Salvar</button>
      </div>
    </form>`;

  const CAMPOS = {
    variavel: ['descricao', 'categoria', 'forma', 'data'],
    fixo: ['descricao', 'categoria', 'forma', 'pago'],
    parcelado: ['descricao', 'categoria', 'forma', 'parcelas'],
    entrada: ['descricao', 'tipoEntrada', 'data'],
    investimento: ['descricao'],
  };

  function preencher() {
    $$('[data-tipo]', dlg).forEach((b) => b.classList.toggle('ativo', b.dataset.tipo === f.tipo));
    $$('.campo', dlg).forEach((el) => { el.hidden = !CAMPOS[f.tipo].includes(el.dataset.p); });
    $('#l-valor').value = f.valor ? String(f.valor).replace('.', ',') : '';
    $('#l-valor').closest('label').querySelector('span').textContent = f.tipo === 'parcelado' ? 'Total R$' : 'R$';
    $('#l-desc').value = f.descricao;
    $('#l-desc').placeholder = f.tipo === 'investimento' ? 'Onde (ex.: caixinha)' : '';
    $('#l-cat').innerHTML = opcoesCategorias(f.categoria);
    const formas = f.tipo === 'parcelado' ? estado.config.formas.filter((x) => /cr[eé]dito/i.test(x)) : estado.config.formas;
    $('#l-formas').innerHTML = formas.map((x) => `<button type="button" class="chip ${x === f.forma ? 'ativo' : ''}" data-forma="${esc(x)}">${esc(x)}</button>`).join('');
    $$('[data-forma]', dlg).forEach((b) => { b.onclick = () => { f.forma = f.forma === b.dataset.forma ? '' : b.dataset.forma; tocados.add('forma'); preencher(); }; });
    $('#l-data').value = f.data || '';
    $('#l-parc').value = f.parcelas;
    $('#l-primeira').value = f.primeira;
    const v = Number(String(f.valor).replace(',', '.')) || 0;
    $('#l-parc-info').textContent = f.parcelas > 1 && v ? `${f.parcelas}x de ${R(Math.round((v / f.parcelas) * 100) / 100)}` : '';
    $('#l-tipoent').value = f.tipoEntrada;
    $('#l-pago').checked = f.pago;
    // Aprender palavra: só quando a categoria foi escolhida à mão e o texto tinha uma palavra.
    const mostraAprender = !editar && f.tipo === 'variavel' && f.categoria && !catAuto && palavraSugerida
      && !estado.config.palavras[palavraSugerida] && $('#l-texto')?.value;
    $('#l-aprender-box').hidden = !mostraAprender;
    if (mostraAprender) $('#l-aprender-txt').textContent = `Lembrar que "${palavraSugerida}" é ${f.categoria}`;
    const dest = $('#l-destino');
    if (editar) dest.textContent = `Aba ${dadosMes().mes}, linha ${editar.item.linha}`;
    else if (f.tipo === 'parcelado') dest.textContent = 'Vai para a aba Parcelas (os meses puxam sozinhos).';
    else {
      const atual = mesDestino();
      dest.innerHTML = `Vai para a aba <select id="l-mes" aria-label="Aba de destino">${MESES.map((m) => `<option ${m === atual ? 'selected' : ''}>${m}</option>`).join('')}</select>
        ${!f.mesManual && (f.tipo === 'variavel' || f.tipo === 'entrada') ? `<small>(ciclo do salário, dia ${diaSalario()})</small>` : ''}`;
      $('#l-mes').onchange = (e) => { f.mesManual = e.target.value; preencher(); };
    }
  }

  $$('[data-tipo]', dlg).forEach((b) => { b.onclick = () => { f.tipo = b.dataset.tipo; tocados.add('tipo'); preencher(); }; });
  const txt = $('#l-texto');
  if (txt) txt.oninput = () => aplicarTexto(txt.value);
  $('#l-valor').oninput = (e) => { f.valor = e.target.value; tocados.add('valor'); $('#l-parc-info').textContent = ''; };
  $('#l-desc').oninput = (e) => { f.descricao = e.target.value; tocados.add('descricao'); };
  $('#l-cat').onchange = (e) => { f.categoria = e.target.value; catAuto = false; tocados.add('categoria'); preencher(); };
  $('#l-data').onchange = (e) => { f.data = e.target.value; tocados.add('data'); preencher(); };
  $('#l-parc').oninput = (e) => { f.parcelas = Number(e.target.value); preencher(); };
  $('#l-primeira').onchange = (e) => { f.primeira = e.target.value; };
  $('#l-tipoent').onchange = (e) => { f.tipoEntrada = e.target.value; };
  $('#l-pago').onchange = (e) => { f.pago = e.target.checked; };
  $('.fechar', dlg).onclick = () => dlg.close();

  let salvando = false;
  function salvar() {
    if (salvando) return false;
    salvando = true;
    setTimeout(() => { salvando = false; }, 1200);
    const valor = Number(String(f.valor).replace(/\s/g, '').replace(/\.(?=\d{3}(\D|$))/g, '').replace(',', '.'));
    if (!(valor > 0)) { toast('Informe o valor.', { erro: true }); $('#l-valor').focus(); return false; }
    const d = dadosMes();
    const resumo = `${f.descricao || f.categoria || f.tipo} ${R(valor)}`;

    if (editar) {
      const campos = { valor, descricao: f.descricao };
      if (editar.bloco === 'invest') { delete campos.descricao; campos.local = f.descricao; }
      if (['variaveis', 'fixos'].includes(editar.bloco)) Object.assign(campos, { categoria: f.categoria, forma: f.forma });
      if (['variaveis', 'entradas'].includes(editar.bloco)) campos.data = f.data;
      if (editar.bloco === 'fixos') campos.pago = f.pago;
      if (editar.bloco === 'entradas') campos.tipo = f.tipoEntrada;
      const desc = editar.item.descricao ?? editar.item.local;
      gravar('editar', { mes: d.mes, bloco: editar.bloco, linha: editar.item.linha, descricaoAtual: desc, campos }, resumo,
        () => Object.assign(editar.item, campos));
      return true;
    }

    if (f.tipo === 'variavel') {
      const dados = { categoria: f.categoria, data: f.data || hoje, descricao: f.descricao, forma: f.forma, valor, mes: mesDestino() };
      gravar('addVariavel', dados, resumo);
      if (!$('#l-aprender-box').hidden && $('#l-aprender').checked) {
        estado.config.palavras[palavraSugerida] = f.categoria;
        gravar('addPalavra', { palavra: palavraSugerida, categoria: f.categoria }, `Palavra "${palavraSugerida}"`);
      }
    } else if (f.tipo === 'fixo') {
      gravar('addFixo', { mes: d?.mes || mesNome(), categoria: f.categoria, descricao: f.descricao, forma: f.forma, valor, pago: f.pago }, resumo);
    } else if (f.tipo === 'parcelado') {
      if (!(f.parcelas >= 2)) { toast('Informe o número de parcelas.', { erro: true }); return false; }
      gravar('addParcelamento', { forma: f.forma || 'Crédito', categoria: f.categoria, descricao: f.descricao, qtd: f.parcelas, total: valor, primeira: f.primeira + '-01' }, resumo);
    } else if (f.tipo === 'entrada') {
      gravar('addEntrada', { data: f.data || hoje, tipo: f.tipoEntrada, descricao: f.descricao, valor, mes: mesDestino() }, resumo);
    } else if (f.tipo === 'investimento') {
      gravar('addInvestimento', { mes: mesNome(), local: f.descricao || 'Investimento', valor }, resumo);
    }
    toast(`Lançado: ${resumo}`);
    return true;
  }

  $('#form-lancar').onsubmit = (e) => { e.preventDefault(); if (salvar()) dlg.close(); };
  const outro = $('#l-outro');
  if (outro) outro.onclick = () => {
    if (!salvar()) return;
    Object.assign(f, { valor: '', descricao: '', categoria: '' });
    tocados = new Set(['tipo', 'forma']);
    if (txt) txt.value = '';
    preencher();
    (txt || $('#l-valor')).focus();
  };
  const apagar = $('#l-apagar');
  if (apagar) apagar.onclick = () => {
    if (!confirm('Apagar este lançamento da planilha?')) return;
    const d = dadosMes();
    const desc = editar.item.descricao ?? editar.item.local;
    gravar('apagar', { mes: d.mes, bloco: editar.bloco, linha: editar.item.linha, descricaoAtual: desc }, `Apagar ${desc}`, () => {
      const lista = { variaveis: d.variaveis, fixos: d.fixos, entradas: d.entradas, invest: d.investimentos }[editar.bloco];
      const i = lista.indexOf(editar.item); if (i >= 0) lista.splice(i, 1);
    });
    dlg.close();
  };

  preencher();
  if (texto) aplicarTexto(texto);
  dlg.showModal();
  setTimeout(() => (txt && !texto ? txt : $('#l-valor')).focus(), 50);
}

/** Edita uma compra parcelada da aba Parcelas (forma, categoria, descrição). */
function abrirParcelamento(p) {
  if (!p) return;
  const dlg = $('#lancar');
  const f = { forma: p.forma };
  const formas = estado.config.formas.filter((x) => /cr[eé]dito/i.test(x));
  if (f.forma && !formas.includes(f.forma)) formas.push(f.forma);
  dlg.innerHTML = `
    <form method="dialog" class="folha" autocomplete="off">
      <div class="folha-topo"><h2>Compra parcelada</h2><button type="button" class="fechar" aria-label="Fechar">✕</button></div>
      <p class="muted">${p.qtd}x de ${R(p.parcela)} · total ${R(p.total)}</p>
      <div class="campo"><label>Descrição<input id="p-desc" type="text" maxlength="80"></label></div>
      <div class="campo"><label>Categoria<select id="p-cat">${opcoesCategorias(p.categoria)}</select></label></div>
      <div class="campo"><span class="rotulo">Cartão / forma de pagamento</span><div class="chips" id="p-formas"></div></div>
      <p class="dica">A troca vale para todas as parcelas, em todos os meses, e entra na fatura do cartão escolhido.</p>
      <div class="acoes folha-acoes"><button class="btn-primario" id="p-salvar">Salvar</button></div>
    </form>`;
  $('#p-desc').value = p.descricao;
  function chips() {
    $('#p-formas').innerHTML = formas.map((x) => `<button type="button" class="chip ${x === f.forma ? 'ativo' : ''}" data-forma="${esc(x)}">${esc(x)}</button>`).join('');
    $$('[data-forma]', dlg).forEach((b) => { b.onclick = () => { f.forma = b.dataset.forma; chips(); }; });
  }
  chips();
  $('.fechar', dlg).onclick = () => dlg.close();
  $('#p-salvar').onclick = (e) => {
    e.preventDefault();
    const campos = {};
    const desc = $('#p-desc').value.trim(), cat = $('#p-cat').value;
    if (!desc) { toast('Informe a descrição.', { erro: true }); return; }
    if (f.forma !== p.forma) campos.forma = f.forma;
    if (cat && cat !== p.categoria) campos.categoria = cat;
    if (desc !== p.descricao) campos.descricao = desc;
    if (!Object.keys(campos).length) { dlg.close(); return; }
    const descAtual = p.descricao;
    gravar('editarParcelamento', { linha: p.linha, descricaoAtual: descAtual, campos }, `${descAtual}: ${campos.forma || 'editado'}`, () => {
      Object.assign(p, campos);
      const d = dadosMes();
      (d?.parcelas || []).forEach((x) => { if (x.descricao === descAtual) Object.assign(x, campos); });
    });
    dlg.close();
  };
  dlg.showModal();
}

/* ============================== início do app ============================== */

let instalarEvt = null;
window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); instalarEvt = e; });

/** Se publiquei uma versão nova, recarrega para usá-la (no máximo 1x por versão). */
async function verificarVersao() {
  if (VERSAO_APP === 'dev') return;
  try {
    const r = await fetch('version.json', { cache: 'no-store' });
    const { versao } = await r.json();
    if (versao && versao !== VERSAO_APP && sessionStorage.getItem('fin_recarregou') !== versao) {
      sessionStorage.setItem('fin_recarregou', versao);
      if (api.fila().some((x) => !x.erro)) await sincronizar(false).catch(() => null);
      location.reload();
    }
  } catch { /* offline */ }
}

function iniciar() {
  $$('[data-view]').forEach((b) => { b.onclick = (e) => { e.preventDefault(); irPara(b.dataset.view); }; });
  $('#btn-lancar').onclick = () => abrirLancar();
  $('#mes-ant').onclick = () => trocarMes(-1);
  $('#mes-prox').onclick = () => trocarMes(1);
  $('#btn-atualizar').onclick = () => atualizarTudo(true);
  $('#fila-badge').onclick = () => irPara('config');
  window.addEventListener('hashchange', () => irPara(location.hash.slice(1)));
  window.addEventListener('online', () => sincronizar());
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') { sincronizar(); verificarVersao(); }
  });
  // Atalho de teclado no PC: "n" abre novo lançamento.
  document.addEventListener('keydown', (e) => {
    if (e.key === 'n' && !e.ctrlKey && !e.metaKey && !['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement.tagName) && !$('#lancar').open) {
      e.preventDefault(); abrirLancar();
    }
  });
  // Atalho do Android (manifest shortcuts): ?lancar=1
  const params = new URLSearchParams(location.search);
  estado.view = location.hash.slice(1) || 'inicio';
  estado.mes = idxCiclo(iso(new Date()));
  verificarVersao();
  render();
  if (params.has('lancar')) setTimeout(() => abrirLancar(), 300);
  atualizarTudo();
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => null);
}

iniciar();
