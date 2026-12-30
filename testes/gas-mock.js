/**
 * Simulação mínima dos serviços do Google Apps Script usados por Codigo.gs,
 * para testar o backend real em Node (sem acessar o Google).
 */
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const crypto = require('crypto');

function criarPlanilha() {
  const abas = new Map();

  function criarAba(nome) {
    const linhas = []; // linhas[r][c], base 0
    let maxLinhas = 1000; // como no Sheets: a aba nasce com 1000 linhas e escrever além disso dá erro
    const texto = new Set(); // colunas ("3") e células ("5,2") com formato de texto (@)
    const exibidos = new Map(); // "linha,coluna" → texto exibido, quando difere do valor guardado
    const ehTexto = (r, c) => texto.has(String(c)) || texto.has(r + ',' + c);

    const ultimaLinha = () => {
      for (let r = linhas.length - 1; r >= 0; r--) {
        if ((linhas[r] || []).some((v) => v !== '' && v !== null && v !== undefined)) return r + 1;
      }
      return 0;
    };

    function intervalo(r, c, nr, nc) {
      if (r < 1 || nr < 1 || r + nr - 1 > maxLinhas) {
        throw new Error('The coordinates of the range are outside the dimensions of the sheet.');
      }
      const enfeite = () => api;
      const api = {
        getValues() {
          const out = [];
          for (let i = 0; i < nr; i++) {
            const linha = linhas[r - 1 + i] || [];
            const l = [];
            for (let j = 0; j < nc; j++) {
              const v = linha[c - 1 + j];
              l.push(v === undefined || v === null ? '' : v);
            }
            out.push(l);
          }
          return out;
        },
        getDisplayValues() {
          return api.getValues().map((l, i) => l.map((v, j) => {
            const k = (r + i) + ',' + (c + j);
            return exibidos.has(k) ? exibidos.get(k) : String(v);
          }));
        },
        setValues(vals) {
          if (vals.length !== nr || vals.some((l) => l.length !== nc)) throw new Error('Dimensões incompatíveis');
          vals.forEach((l, i) => {
            const idx = r - 1 + i;
            linhas[idx] = linhas[idx] || [];
            l.forEach((v, j) => {
              // Como no Sheets: apóstrofo inicial força texto e não é armazenado.
              if (typeof v === 'string' && v.startsWith("'")) v = v.slice(1);
              else if (typeof v === 'string' && /^=/.test(v)) throw new Error('Fórmula gravada sem proteção: ' + v);
              // Como no Sheets: texto com cara de número vira número, salvo em célula de texto.
              else if (typeof v === 'string' && !ehTexto(r + i, c + j) && /^\d+(\.\d+)?(E\d+)?$/i.test(v) && isFinite(Number(v))) v = Number(v);
              exibidos.delete((r + i) + ',' + (c + j));
              linhas[idx][c - 1 + j] = v;
            });
          });
          return api;
        },
        clearContent() {
          for (let i = 0; i < nr; i++) {
            const linha = linhas[r - 1 + i];
            if (linha) for (let j = 0; j < nc; j++) linha[c - 1 + j] = '';
          }
          return api;
        },
        setNumberFormat(f) { if (f === '@') texto.add(r + ',' + c); return api; },
        setFontWeight: enfeite, setBackground: enfeite, setFontColor: enfeite,
      };
      return api;
    }

    const aba = {
      getName: () => nome,
      getLastRow: ultimaLinha,
      getRange(a, b, c, d) {
        if (typeof a === 'string') { // notação A1 só usada p/ formatar colunas inteiras ("C:E")
          const [ini, fim] = a.split(':').map((l) => l.charCodeAt(0) - 64);
          return { setNumberFormat(f) { for (let k = ini; k <= fim; k++) if (f === '@') texto.add(String(k)); return this; } };
        }
        return intervalo(a, b, c === undefined ? 1 : c, d === undefined ? 1 : d);
      },
      getMaxRows: () => maxLinhas,
      insertRowsAfter(_, qtd) { maxLinhas += qtd; return aba; },
      deleteRow(r) { linhas.splice(r - 1, 1); maxLinhas--; },
      setFrozenRows() {},
      _linhas: linhas,
      _exibidos: exibidos,
    };
    return aba;
  }

  return {
    getId: () => 'planilha-teste',
    setSpreadsheetLocale() {}, setSpreadsheetTimeZone() {}, toast() {},
    getSheetByName: (n) => abas.get(n) || null,
    insertSheet(n) {
      if (abas.has(n)) throw new Error('Aba já existe');
      const a = criarAba(n);
      abas.set(n, a);
      return a;
    },
    _abas: abas,
  };
}

function carregarBackend(opcoes = {}) {
  const ss = criarPlanilha();
  const props = {};
  let travado = false;
  const cache = new Map();
  const emails = [];
  const contexto = {
    console,
    Logger: { log() {} },
    SpreadsheetApp: {
      getActiveSpreadsheet: () => ss,
      openById: () => ss,
      flush() {},
      getUi() { if (!opcoes.ui) throw new Error('Cannot call SpreadsheetApp.getUi() from this context.'); return opcoes.ui; },
    },
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: (k) => props[k] || null,
        setProperty: (k, v) => { props[k] = v; },
      }),
    },
    LockService: {
      getScriptLock: () => ({
        tryLock() { if (travado) return false; travado = true; return true; },
        releaseLock() { travado = false; },
      }),
    },
    Utilities: { getUuid: opcoes.getUuid || (() => crypto.randomUUID()), sleep() {} },
    CacheService: {
      getScriptCache: () => ({
        get: (k) => (cache.has(k) ? cache.get(k) : null),
        put: (k, v) => { cache.set(k, v); },
        remove: (k) => { cache.delete(k); },
      }),
    },
    Session: {
      getActiveUser: () => ({ getEmail: () => '' }),
      getEffectiveUser: () => ({ getEmail: () => opcoes.dono || 'Dono@Exemplo.com' }),
    },
    MailApp: { sendEmail: (m) => { emails.push(m); } },
    HtmlService: {},
  };
  vm.createContext(contexto);
  const codigo = fs.readFileSync(path.join(__dirname, '..', 'apps-script', 'Codigo.gs'), 'utf8');
  vm.runInContext(codigo, contexto, { filename: 'Codigo.gs' });
  // Converte resultado para JSON puro, como faz o google.script.run.
  const api = {};
  ['obterEstadoPublico', 'solicitarCodigo', 'confirmarCodigo', 'sair', 'adicionarAdmin', 'removerAdmin', 'obterEstado', 'registrarVenda', 'marcarPago', 'excluirVenda', 'sortear', 'reiniciarSorteios', 'prepararPlanilha']
    .forEach((fn) => {
      api[fn] = (...args) => {
        const r = contexto[fn](...JSON.parse(JSON.stringify(args)));
        return r === undefined ? undefined : JSON.parse(JSON.stringify(r));
      };
    });
  api._ss = ss;
  api._ctx = contexto;
  api._cache = cache;
  api._emails = emails;
  /** Faz o login completo (pede o código, lê o "e-mail" enviado e confirma). */
  api.entrar = (email) => {
    api.solicitarCodigo(email);
    const msg = emails.filter((m) => m.to === email.toLowerCase()).pop();
    if (!msg) throw new Error('nenhum código enviado para ' + email);
    cache.delete('envio:' + email.toLowerCase()); // ignora o intervalo de 1 min nos testes
    return api.confirmarCodigo(email, /(\d{6})/.exec(msg.subject)[1]).token;
  };
  /** exibido: como a célula aparece, quando difere do valor (ex.: 500 → "R$ 500,00"). */
  api.definirConfig = (chave, valor, exibido) => {
    const aba = ss.getSheetByName('Config');
    const linha = aba._linhas.findIndex((l) => l && l[0] === chave);
    if (linha >= 0) aba._linhas[linha][1] = valor;
    else aba._linhas.push([chave, valor, '']);
    const k = ((linha >= 0 ? linha : aba._linhas.length - 1) + 1) + ',2';
    if (exibido === undefined) aba._exibidos.delete(k); else aba._exibidos.set(k, exibido);
    cache.delete('estadoPublico'); // na vida real o cache público expira em 10 s
  };
  return api;
}

module.exports = { carregarBackend };
