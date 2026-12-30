/**
 * Apoio aos testes de tela: renderiza Index.html como o HtmlService faria e liga
 * google.script.run ao backend real (Codigo.gs) rodando no mock.
 * Cada arquivo ui*.test.js é independente. TELAS=pasta grava capturas de tela.
 */
'use strict';
const fs = require('fs');
const path = require('path');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { carregarBackend } = require('./gas-mock');

const DIR = path.join(__dirname, '..', 'apps-script');
const DONO = 'dono@exemplo.com';

function renderizarIndex() {
  const ler = (n) => fs.readFileSync(path.join(DIR, n + '.html'), 'utf8');
  const shim = `<script>
    window.google = { script: { run: (function criar(ok, falha) {
      return new Proxy({}, { get(_, fn) {
        if (fn === 'withSuccessHandler') return (h) => criar(h, falha);
        if (fn === 'withFailureHandler') return (h) => criar(ok, h);
        return (...args) => window.__gas(fn, args).then((r) => r.erro ? falha && falha(new Error(r.erro)) : ok && ok(r.valor));
      } });
    })() } };
  </script>`;
  return ler('Index').replace(/<\?!=\s*incluir\('(\w+)'\);\s*\?>/g, (_, n) => (n === 'App' ? shim : '') + ler(n));
}

/** Prepara backend + navegador, roda o teste e confere que não houve erro no console. */
async function rodar(nome, teste) {
  const backend = carregarBackend();
  backend.prepararPlanilha();
  backend.definirConfig('NOME_RIFA', 'Rifa da Festa Junina');
  backend.definirConfig('PREMIO_1', 'TV 50"');
  backend.definirConfig('PREMIO_2', 'Bicicleta');
  backend.definirConfig('PREMIO_3', 'Cesta de chocolates');
  backend.definirConfig('PREMIO_4', 'Vale-compras R$ 200');
  backend.definirConfig('PREMIO_5', 'Kit churrasco');
  const TK = backend.entrar(DONO); // sessão "do servidor" para conferências do teste
  const erros = [];
  const browser = await chromium.launch();

  /** opcoes.atraso(fn): ms a esperar para entregar a resposta; opcoes.manual: window.__atualizar() no lugar do relógio. */
  async function abrir(opcoes = {}) {
    const { atraso, manual, ...contexto } = opcoes;
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 1, ...contexto });
    const page = await ctx.newPage();
    page.on('pageerror', (e) => erros.push(e.message));
    page.on('console', (m) => { if (m.type() === 'error' && !/fonts|ERR_/.test(m.text())) erros.push(m.text()); });
    await page.route(/fonts\.(googleapis|gstatic)/, (r) => r.abort());
    await page.exposeFunction('__gas', async (fn, args) => {
      let r;
      try { r = { valor: backend[fn](...args) }; } catch (e) { r = { erro: e.message }; }
      const ms = atraso ? atraso(fn) : 0;
      if (ms) await new Promise((ok) => setTimeout(ok, ms));
      return r;
    });
    let html = renderizarIndex();
    if (manual) html = html.replace('<head>', '<head><script>window.setInterval = (f) => { window.__atualizar = f; return 0; };</script>');
    await page.setContent(html, { waitUntil: 'load' });
    await page.waitForSelector('#app:not([hidden])');
    return page;
  }

  async function login(pg, email, codigoErrado) {
    await pg.click('#btn-entrar');
    await pg.fill('#login-email', email);
    await pg.click('#login-ok');
    await pg.waitForSelector('#login-passo-codigo:not([hidden])');
    const codigo = /(\d{6})/.exec(backend._emails.filter((m) => m.to === email).pop().subject)[1];
    if (codigoErrado) {
      await pg.fill('#login-codigo', codigo === '000000' ? '111111' : '000000');
      await pg.click('#login-ok');
      await pg.waitForSelector('#login-erro:not([hidden])');
      assert.match(await pg.textContent('#login-erro'), /incorreto/);
    }
    await pg.fill('#login-codigo', codigo);
    await pg.click('#login-ok');
    await pg.waitForSelector('body.admin');
  }

  const shot = async (page, arquivo) => {
    if (process.env.TELAS) await page.screenshot({ path: path.join(process.env.TELAS, arquivo + '.png'), fullPage: true });
  };

  try {
    await teste({ backend, TK, DONO, abrir, login, shot });
    assert.deepEqual(erros, [], 'erros no console: ' + erros.join('\n'));
    console.log(nome + ' OK');
  } finally {
    await browser.close();
  }
}

module.exports = { rodar };
