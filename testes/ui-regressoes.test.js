/** Tela: falhas já corrigidas que não podem voltar, pagamento pendente e botão do WhatsApp. */
'use strict';
const assert = require('node:assert/strict');
const { rodar } = require('./ui-comum');

rodar('UI regressões', async ({ backend, TK, DONO, abrir, login, shot }) => {
  const pausa = (ms) => new Promise((ok) => setTimeout(ok, ms));
  let lento = false;
  const semTravaDeEnvio = () => backend._cache.delete('envio:' + DONO);
  semTravaDeEnvio();
  const page = await abrir({ manual: true, atraso: (fn) => (lento && fn === 'obterEstado' ? 1000 : 0) });
  await login(page, DONO);
  const vendido = (n) => page.locator('#grade-cadastro .num.vendido[data-n="' + n + '"]').count();

  // Leitura antiga que chega depois da venda não pode "devolver" o número
  await page.fill('#campo-comprador', 'Maria Aparecida Souza');
  await page.fill('#campo-telefone', '(47) 99999-1111');
  await page.click('#grade-cadastro .num[data-n="42"]');
  lento = true;
  await page.evaluate(() => { window.__atualizar(); });
  await page.click('#btn-registrar');
  assert.match(await page.textContent('#dialogo-texto'), /pendente/);
  await page.click('#dialogo-ok');
  await page.waitForSelector('.toast--ok:has-text("Venda registrada")');
  assert.equal(await vendido(42), 1);
  await pausa(1300);
  assert.equal(await vendido(42), 1, 'resposta atrasada sobrescreveu a venda');
  lento = false;

  // Venda sem pagamento: número reservado, fora do arrecadado, sorteio bloqueado
  assert.equal(await page.textContent('#kpi-vendidos'), '0');
  assert.equal(await page.textContent('#kpi-reservados'), '+ 1 reservado');
  assert.equal(await page.textContent('#kpi-disponiveis'), '199');
  await page.click('.aba[data-aba="sorteio"]');
  assert.equal(await page.isDisabled('#btn-sortear'), true);
  assert.match(await page.textContent('#sorteio-info'), /1 venda com pagamento pendente \(1 número\)/);
  await shot(page, '8-pendente-sorteio');

  // Público: vê "Reservado" e o botão do WhatsApp só quando configurado
  const pub = await abrir({ manual: true });
  assert.equal(await pub.isVisible('#btn-whatsapp'), false);
  assert.match(await pub.textContent('#lista-vendas'), /Maria S\. Reservado/);
  assert.equal(await pub.locator('#grade-mapa .num.reservado').count(), 1);
  backend.definirConfig('WHATSAPP', '(47) 98888-0000');
  await pub.evaluate(() => window.__atualizar());
  await pub.waitForSelector('#btn-whatsapp:not([hidden])');
  const link = new URL(await pub.getAttribute('#btn-whatsapp', 'href'));
  assert.equal(link.origin + link.pathname, 'https://wa.me/5547988880000');
  assert.match(link.searchParams.get('text'), /Rifa da Festa Junina/);
  await shot(pub, '9-publico-reservado');

  // Confirma o pagamento pela tela
  await page.click('.aba[data-aba="conferir"]');
  assert.equal(await page.isVisible('#btn-whatsapp'), false);
  await page.fill('#campo-busca', 'pendente');
  assert.equal(await page.locator('#lista-vendas .venda').count(), 1);
  await page.click('#lista-vendas [data-pagar]');
  await page.click('#dialogo-ok');
  await page.waitForFunction(() => document.querySelector('#kpi-vendidos').textContent === '1');
  assert.equal(backend.obterEstado(TK).vendas[0].pago, true);

  // Tela do sorteio (projetada ao vivo): nem telefone nem nome completo, durante e depois
  await page.click('.aba[data-aba="sorteio"]');
  await page.click('#btn-sortear');
  await page.click('#dialogo-ok');
  await page.waitForSelector('#display.revelado');
  await page.waitForSelector('.premio.feito');
  const exposto = await page.evaluate(() => document.querySelector('#painel-sorteio').innerHTML + document.querySelector('#toasts').innerHTML);
  assert.match(exposto, /Maria S\./);
  assert.doesNotMatch(exposto, /99999|Aparecida|Souza/);
  await page.evaluate(() => window.__atualizar());
  await pausa(200);
  assert.doesNotMatch(await page.innerHTML('#painel-sorteio'), /99999|Aparecida|Souza/);
  await shot(page, '10-sorteio-sem-telefone');

  // O contato do ganhador continua a um clique, na aba Números; vendas encerradas escondem o WhatsApp
  await page.click('[data-contato="42"]');
  assert.equal(await page.isVisible('#painel-conferir'), true);
  assert.match(await page.textContent('.venda.destaque'), /Maria Aparecida Souza.*99999-1111/);
  await pub.evaluate(() => window.__atualizar());
  await pub.waitForSelector('#btn-whatsapp', { state: 'hidden' });
  await pub.click('.aba[data-aba="sorteio"]');
  assert.equal(await pub.isVisible('[data-contato]'), false);

  // Sessão vencida: a atualização automática avisa e volta ao modo público
  for (const k of [...backend._cache.keys()]) if (k.startsWith('sessao:')) backend._cache.delete(k);
  await page.evaluate(() => window.__atualizar());
  await page.waitForFunction(() => !document.body.classList.contains('admin'));
  await page.waitForFunction(() => !document.querySelector('#lista-vendas').textContent.includes('99999'));
  assert.match(await page.textContent('.toast--erro'), /expirou/);

  // 1000 números cabem no celular
  backend.definirConfig('TOTAL_NUMEROS', 1000);
  const cel = await abrir({ manual: true, viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  assert.equal(await cel.locator('#grade-mapa .num').count(), 1000);
  assert.ok(await cel.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'rolagem horizontal no celular');
}).catch((e) => { console.error(e); process.exit(1); });
