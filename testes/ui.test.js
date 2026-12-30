/** Tela, ponta a ponta: visitante, login do dono, vendas, sorteio e reinício. */
'use strict';
const assert = require('node:assert/strict');
const { rodar } = require('./ui-comum');

rodar('UI vendas e sorteio', async ({ backend, TK, DONO, abrir, login, shot }) => {
  const page = await abrir();

  // Visitante: abre no modo público
  assert.equal(await page.isVisible('.aba[data-aba="cadastro"]'), false);
  assert.equal(await page.isVisible('#painel-conferir'), true);
  assert.equal(await page.isVisible('#btn-entrar'), true);
  await page.click('.aba[data-aba="sorteio"]');
  assert.equal(await page.isVisible('#btn-sortear'), false);
  assert.equal(await page.isVisible('#btn-reiniciar'), false);
  await shot(page, '0-publico');

  // Quem não é admin: recebe a mesma mensagem, mas nenhum e-mail é enviado
  const enviadosAntes = backend._emails.length;
  await page.click('#btn-entrar');
  await page.fill('#login-email', 'curioso@exemplo.com');
  await page.click('#login-ok');
  await page.waitForSelector('#login-passo-codigo:not([hidden])');
  assert.equal(backend._emails.length, enviadosAntes);
  await page.click('#login-cancelar');

  // Dono entra (código errado primeiro)
  await login(page, DONO, true);
  assert.match(await page.textContent('#selo-admin'), /Dono · dono@exemplo.com/);
  assert.equal(await page.isVisible('.aba[data-aba="admins"]'), true);
  assert.equal(await page.isVisible('#painel-cadastro'), true);
  assert.equal(await page.locator('#grade-cadastro .num').count(), 200);
  assert.equal(await page.textContent('#titulo-rifa'), 'Rifa da Festa Junina');

  // Venda 1: clicando nos números
  await page.fill('#campo-comprador', 'Maria Souza');
  await page.fill('#campo-telefone', '(47) 99999-1111');
  await page.check('#campo-pago');
  for (const n of [7, 8, 9, 42]) await page.click(`#grade-cadastro .num[data-n="${n}"]`);
  assert.equal(await page.inputValue('#campo-numeros'), '7-9, 42');
  await page.click('#btn-registrar');
  await page.click('#dialogo-ok');
  await page.waitForSelector('.toast--ok');
  assert.equal(backend.obterEstado(TK).vendas.length, 1);
  assert.equal(await page.getAttribute('#grade-cadastro .num[data-n="42"]', 'disabled'), '');

  // Venda 2: digitando faixa + número já vendido (deve avisar e ignorar)
  assert.equal(await page.isChecked('#campo-pago'), false, 'o pagamento é marcado venda a venda');
  await page.check('#campo-pago');
  await page.fill('#campo-comprador', 'João Pereira');
  await page.fill('#campo-numeros', '100-104, 42, 999');
  const aviso = await page.textContent('#aviso-numeros');
  assert.match(aviso, /999/);
  assert.match(aviso, /042/);
  assert.match(await page.textContent('#resumo-qtd'), /5 números · R\$\s?50,00/);
  await page.click('#btn-registrar');
  await page.click('#dialogo-ok');
  await page.waitForFunction(() => document.querySelectorAll('#grade-cadastro .num.vendido').length === 9);

  // Venda 3: aleatórios
  await page.fill('#campo-comprador', 'Ana Lima');
  await page.check('#campo-pago');
  await page.fill('#campo-qtd-aleatoria', '6');
  await page.click('#btn-aleatorio');
  assert.equal(await page.locator('#grade-cadastro .num.sel').count(), 6);
  await page.click('#btn-registrar');
  await page.click('#dialogo-ok');
  await page.waitForFunction(() => document.querySelectorAll('#grade-cadastro .num.vendido').length === 15);
  assert.equal(await page.textContent('#kpi-vendidos'), '15');
  assert.equal(await page.textContent('#kpi-compradores'), '3');

  // Conflito: outro vendedor vende o 150 por fora; esta tela tenta vender o 150
  await page.fill('#campo-comprador', 'Carlos');
  await page.click('#grade-cadastro .num[data-n="150"]').catch(() => {});
  const livre150 = !backend.obterEstado(TK).vendas.some((v) => v.numeros.includes(150));
  if (livre150) {
    backend.registrarVenda(TK, { comprador: 'Outro vendedor', numeros: [150] });
    await page.click('#btn-registrar');
    await page.click('#dialogo-ok');
    await page.waitForSelector('.toast--erro');
    assert.match(await page.textContent('.toast--erro'), /já vendido/);
    await page.waitForFunction(() => document.querySelector('#grade-cadastro .num[data-n="150"]').classList.contains('vendido'));
  }
  assert.equal(await page.inputValue('#campo-numeros'), '');
  await shot(page, '1-cadastro');

  // Conferir
  await page.click('.aba[data-aba="conferir"]');
  await page.fill('#campo-busca', '42');
  assert.equal(await page.locator('#lista-vendas .venda').count(), 1);
  assert.match(await page.textContent('#lista-vendas .venda'), /Maria Souza/);
  await page.fill('#campo-busca', 'joao');
  assert.match(await page.textContent('#lista-vendas .venda'), /João Pereira/);
  await page.fill('#campo-busca', '');
  await shot(page, '2-conferir');

  // Excluir venda do João
  const qtdAntes = backend.obterEstado(TK).vendas.length;
  await page.fill('#campo-busca', 'João');
  await page.click('#lista-vendas .venda [data-excluir]');
  await page.click('#dialogo-ok');
  await page.waitForFunction((n) => document.querySelector('#contagem-vendas').textContent === String(n), qtdAntes - 1);

  // Sorteio
  await page.click('.aba[data-aba="sorteio"]');
  const vendidos = new Set(backend.obterEstado(TK).vendas.flatMap((v) => v.numeros));
  for (let i = 1; i <= 5; i++) {
    await page.click('#btn-sortear');
    await page.click('#dialogo-ok');
    await page.waitForFunction((i) => document.querySelectorAll('.premio.feito').length === i, i, { timeout: 10000 });
    await page.waitForSelector('#display.revelado');
    await page.waitForFunction(() => !document.querySelector('#display').classList.contains('girando'));
    const s = backend.obterEstado(TK).sorteios[i - 1];
    assert.ok(vendidos.has(s.numero));
    assert.equal(Number(await page.textContent('#display-numero')), s.numero);
    if (i === 2) await shot(page, '3-sorteio');
  }
  assert.equal(await page.isDisabled('#btn-sortear'), true);
  assert.match(await page.textContent('#sorteio-premio'), /Todos os prêmios/);
  await shot(page, '4-sorteio-final');

  // Vendas bloqueadas após sorteio
  await page.click('.aba[data-aba="cadastro"]');
  assert.equal(await page.isVisible('#aviso-encerrado'), true);
  assert.equal(await page.isDisabled('#btn-registrar'), true);

  // Reinício exige digitar REINICIAR
  await page.click('.aba[data-aba="sorteio"]');
  await page.click('#btn-reiniciar');
  assert.equal(await page.isDisabled('#dialogo-ok'), true);
  await page.fill('#dialogo-campo', 'reiniciar');
  await page.click('#dialogo-ok');
  await page.waitForFunction(() => document.querySelectorAll('.premio.feito').length === 0);
  assert.equal(backend.obterEstado(TK).sorteios.length, 0);
}).catch((e) => { console.error(e); process.exit(1); });
