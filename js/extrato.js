// Lê o extrato CSV do banco e cruza com o que já está na planilha.
// Formatos aceitos:
//   Nubank conta:  Data,Valor,Identificador,Descrição   (01/11/2026,-5.90,uuid,Compra no débito - LOJA)
//   Nubank cartão: date,title,amount                    (2026-11-01,Loja,59.90)

import { normalizar } from './parser.js';

/** Divide uma linha CSV respeitando aspas. */
function campos(linha) {
  const out = [];
  let atual = '', aspas = false;
  for (let i = 0; i < linha.length; i++) {
    const c = linha[i];
    if (aspas) {
      if (c === '"' && linha[i + 1] === '"') { atual += '"'; i++; }
      else if (c === '"') aspas = false;
      else atual += c;
    } else if (c === '"') aspas = true;
    else if (c === ',') { out.push(atual); atual = ''; }
    else atual += c;
  }
  out.push(atual);
  return out.map((x) => x.trim());
}

/** "LOJA DO JOAO LTDA" vira "Loja do Joao". */
function bonito(s) {
  const minusculas = new Set(['de', 'da', 'do', 'das', 'dos', 'e']);
  return s.replace(/\b(LTDA|ME|EIRELI|S\.?A\.?)\b\.?/gi, '').replace(/\s+/g, ' ').trim().toLowerCase()
    .split(' ').map((w, i) => (i && minusculas.has(w) ? w : w.charAt(0).toUpperCase() + w.slice(1))).join(' ');
}

/** Extrai nome da loja/pessoa, forma e tipo da descrição do Nubank conta. */
function lerDescricaoConta(desc) {
  const partes = desc.split(' - ');
  const cab = normalizar(partes[0] || '');
  let forma = '', nome = partes[1] || partes[0] || '', ignorar = '';
  if (cab.startsWith('compra no debito')) forma = 'Débito';
  else if (cab.includes('pix')) forma = 'Pix';
  else if (cab.startsWith('pagamento de boleto')) forma = 'Débito';
  else if (cab.startsWith('pagamento de fatura')) ignorar = 'Pagamento da fatura do cartão';
  else if (/^(resgate|aplicacao) rdb/.test(cab)) ignorar = 'Movimentação da caixinha (RDB)';
  else if (cab.startsWith('valor adicionado na conta por cartao')) ignorar = 'Parte do Pix no crédito';
  // "60.236.159 NOME" (MEI): tira o CNPJ da frente.
  nome = nome.replace(/^(\d{2}\.\d{3}\.\d{3}|\d{8,14})\s+/, '');
  return { forma, nome: bonito(nome), contraparte: normalizar(nome), recebido: cab.includes('recebida'), ignorar };
}

/**
 * Lê o CSV. Devolve { banco, itens: [{ id, data, valor, saida, nome, original, forma, ignorar }] }.
 * `valor` é sempre positivo; `saida` diz se saiu dinheiro.
 */
export function lerExtrato(texto) {
  const linhas = texto.replace(/^﻿/, '').split(/\r?\n/).filter((l) => l.trim());
  if (!linhas.length) throw new Error('Arquivo vazio.');
  const cab = campos(linhas[0]).map(normalizar);
  const itens = [];

  if (cab[0] === 'data' && cab[1] === 'valor' && cab[2] === 'identificador') {
    const brutos = linhas.slice(1).map(campos).filter((c) => c.length >= 4).map((c) => {
      const [d, m, a] = c[0].split('/');
      return { data: `${a}-${m}-${d}`, valorBruto: Number(c[1]), id: c[2], original: c.slice(3).join(',') };
    });
    // Pix no crédito: o mesmo identificador aparece no "valor adicionado" e no Pix enviado.
    const viaCredito = new Set(brutos.filter((b) => normalizar(b.original).startsWith('valor adicionado na conta por cartao')).map((b) => b.id));
    brutos.forEach((b) => {
      const info = lerDescricaoConta(b.original);
      const saida = b.valorBruto < 0;
      let forma = info.forma;
      if (saida && viaCredito.has(b.id) && !info.ignorar) forma = 'Crédito Nubank';
      itens.push({
        // O id do banco vira o código do lançamento: a planilha não grava o mesmo duas vezes.
        id: `nu-${b.id}`,
        data: b.data, valor: Math.abs(b.valorBruto), saida, nome: info.nome, original: b.original,
        forma, contraparte: info.contraparte, recebido: info.recebido, ignorar: info.ignorar,
      });
    });
    // Mesmo nome enviando e recebendo no arquivo: provável transferência entre suas contas.
    const enviou = new Set(itens.filter((x) => x.saida && x.forma === 'Pix').map((x) => x.contraparte));
    const recebeu = new Set(itens.filter((x) => !x.saida).map((x) => x.contraparte));
    itens.forEach((x) => {
      if (!x.ignorar && x.contraparte && enviou.has(x.contraparte) && recebeu.has(x.contraparte)) {
        x.ignorar = 'Transferência entre suas contas?';
      }
    });
    return { banco: 'Nubank (conta)', itens };
  }

  if (cab[0] === 'date' && cab[1] === 'title' && cab[2] === 'amount') {
    linhas.slice(1).map(campos).filter((c) => c.length >= 3).forEach((c, i) => {
      const v = Number(c[2]);
      const titulo = c[1];
      itens.push({
        id: `nuc-${c[0]}-${i}-${Math.round(Math.abs(v) * 100)}`.slice(0, 40),
        data: c[0], valor: Math.abs(v), saida: v > 0, nome: bonito(titulo.replace(/\s*-\s*parcela\s*\d+\/\d+/i, '')),
        original: titulo, forma: 'Crédito Nubank', contraparte: normalizar(titulo), recebido: v < 0,
        ignorar: v < 0 ? (normalizar(titulo).includes('pagamento recebido') ? 'Pagamento da fatura' : 'Estorno/crédito no cartão') : '',
      });
    });
    return { banco: 'Nubank (cartão)', itens };
  }

  throw new Error('Formato de extrato não reconhecido. Use o CSV do Nubank (conta ou cartão).');
}

const dias = (a, b) => Math.abs((new Date(a + 'T12:00') - new Date(b + 'T12:00')) / 86400000);

/**
 * Marca o que já está lançado. `lancados`: [{ valor, data?, descricao, onde }].
 * Mesmo valor e data a até 3 dias (ou sem data, para fixos) conta como lançado.
 * Cada lançamento da planilha só "casa" com um item do extrato.
 */
export function cruzar(itens, lancados) {
  const livres = lancados.map((l) => ({ ...l, usado: false }));
  // Primeiro os com data mais próxima, para não roubar o par de outro item.
  const candidatos = [];
  itens.forEach((x, i) => {
    livres.forEach((l, j) => {
      if (Math.abs(l.valor - x.valor) > 0.009) return;
      const dist = l.data ? dias(l.data, x.data) : 2.5;
      if (dist <= 3) candidatos.push({ i, j, dist });
    });
  });
  candidatos.sort((a, b) => a.dist - b.dist);
  const casado = {};
  candidatos.forEach(({ i, j }) => {
    if (casado[i] !== undefined || livres[j].usado) return;
    livres[j].usado = true;
    casado[i] = j;
  });
  return itens.map((x, i) => ({ ...x, lancado: casado[i] !== undefined ? livres[casado[i]] : null }));
}
