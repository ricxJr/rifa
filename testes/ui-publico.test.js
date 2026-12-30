/** Tela, ponta a ponta: celular, visão pública, atualização automática e administradores. */
'use strict';
const assert = require('node:assert/strict');
const { rodar } = require('./ui-comum');

rodar('UI público e admins', async ({ backend, TK, DONO, abrir, login, shot }) => {
  // Situação de partida: vendas feitas, 5 prêmios sorteados e sorteio reiniciado.
  backend.registrarVenda(TK, { comprador: 'Maria Souza', telefone: '(47) 99999-1111', numeros: [7, 8, 9, 42] });
  backend.registrarVenda(TK, { comprador: 'Ana Lima', numeros: [13, 90, 91, 182, 183, 191] });
  for (let i = 0; i < 5; i++) backend.sortear(TK);
  backend.reiniciarSorteios(TK);

  // Celular
  const cel = await abrir({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const larguras = await cel.evaluate(() => [document.documentElement.scrollWidth, window.innerWidth]);
  assert.ok(larguras[0] <= larguras[1], 'rolagem horizontal no celular: ' + larguras);
  await shot(cel, '5-celular');

  // Visitante depois do sorteio: vê resultados, histórico e link do código, sem dados pessoais
  backend.sortear(TK);
  const pub = await abrir();
  const corpo = await pub.textContent('body');
  assert.ok(!corpo.includes('99999-1111'), 'telefone visível ao público');
  assert.ok(!corpo.includes('Souza'), 'sobrenome visível ao público');
  assert.ok(corpo.includes('Maria S.'));
  await pub.click('.aba[data-aba="sorteio"]');
  assert.equal(await pub.locator('.premio.feito').count(), 1);
  await pub.click('.aba[data-aba="auditoria"]');
  assert.equal(await pub.getAttribute('#link-codigo', 'href'), 'https://github.com/ricxJr/rifa');
  assert.equal(await pub.locator('#lista-historico li').count(), 7); // 5 sorteios + reinício + 1 sorteio
  assert.equal(await pub.locator('#lista-historico li.reinicio').count(), 1);
  await shot(pub, '6-publico-auditoria');

  // Atualização automática: admin sorteia, visitante vê sem recarregar
  await pub.click('.aba[data-aba="sorteio"]');
  backend.sortear(TK);
  await pub.waitForFunction(() => document.querySelectorAll('.premio.feito').length === 2, null, { timeout: 25000 });

  // Dono cadastra um administrador pela tela
  backend._cache.delete('envio:' + DONO); // o login do servidor acabou de usar o envio deste minuto
  const page = await abrir();
  await login(page, DONO);
  await page.click('.aba[data-aba="admins"]');
  await page.fill('#campo-admin-email', 'Ajudante@Gmail.com');
  await page.click('#form-admin button[type="submit"]');
  await page.click('#dialogo-ok');
  await page.waitForFunction(() => document.querySelectorAll('#lista-admins .venda').length === 2);
  await shot(page, '7-admins');

  // O novo admin entra: pode cadastrar, mas não vê a aba Admins
  const aj = await abrir();
  await login(aj, 'ajudante@gmail.com');
  assert.equal(await aj.isVisible('.aba[data-aba="cadastro"]'), true);
  assert.equal(await aj.isVisible('.aba[data-aba="admins"]'), false);
  assert.match(await aj.textContent('#selo-admin'), /Admin · ajudante@gmail.com/);

  // Dono remove: o ajudante perde o acesso na próxima ação
  await page.click('#lista-admins [data-remover-admin="ajudante@gmail.com"]');
  await page.click('#dialogo-ok');
  await page.waitForFunction(() => document.querySelectorAll('#lista-admins .venda').length === 1);
  await aj.click('#btn-atualizar');
  await aj.waitForFunction(() => !document.body.classList.contains('admin'));
  assert.equal(await aj.isVisible('.aba[data-aba="cadastro"]'), false);

  // Admin sai
  await page.click('#btn-sair');
  await page.waitForFunction(() => !document.body.classList.contains('admin'));
  assert.equal(await page.isVisible('.aba[data-aba="cadastro"]'), false);

  // Utilitários do cliente
  const r = await pub.evaluate(() => [window.__rifa.interpretarNumeros('5 - 3, 10;x 0 201', 200), window.__rifa.compactar([1, 2, 3, 5, 7, 8])]);
  assert.deepEqual(r[0], { numeros: [3, 4, 5, 10], invalidos: ['x', '0', '201'] });
  assert.equal(r[1], '1-3, 5, 7-8');
}).catch((e) => { console.error(e); process.exit(1); });
