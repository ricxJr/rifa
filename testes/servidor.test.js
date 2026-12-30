'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { carregarBackend } = require('./gas-mock');

const DONO = 'dono@exemplo.com';
let S; // token de sessão do dono

function novo() {
  const b = carregarBackend();
  b.prepararPlanilha();
  S = b.entrar(DONO);
  return b;
}

test('estrutura inicial: config padrão, 200 números, 5 prêmios', () => {
  const b = novo();
  const e = b.obterEstado(S);
  assert.equal(e.config.totalNumeros, 200);
  assert.equal(e.config.premios.length, 5);
  assert.deepEqual(e.vendas, []);
  assert.deepEqual(e.sorteios, []);
  const abaNumeros = b._ss.getSheetByName('Números');
  assert.equal(abaNumeros.getLastRow(), 201);
});

test('registra venda e grava na planilha', () => {
  const b = novo();
  const e = b.registrarVenda(S, { comprador: '  Maria  Silva ', telefone: '+55 47 99999-0000', numeros: [7, '12', 3, 7] });
  assert.equal(e.vendas.length, 1);
  assert.deepEqual(e.vendas[0].numeros, [3, 7, 12]);
  assert.equal(e.vendas[0].comprador, 'Maria Silva');
  assert.equal(e.vendas[0].telefone, '+55 47 99999-0000');
  const linha = b._ss.getSheetByName('Vendas')._linhas[1];
  assert.equal(linha[4], '3, 7, 12');
  assert.equal(linha[5], 3);
  assert.equal(linha[6], 30);
  const n7 = b._ss.getSheetByName('Números')._linhas[7];
  assert.deepEqual(n7.slice(0, 3), [7, 'Vendido', 'Maria Silva']);
});

test('não permite vender número já vendido', () => {
  const b = novo();
  b.registrarVenda(S, { comprador: 'Ana', numeros: [10, 11] });
  assert.throws(() => b.registrarVenda(S, { comprador: 'João', numeros: [9, 11] }), /já vendido.*11 \(Ana\)/);
  assert.equal(b.obterEstado(S).vendas.length, 1);
});

test('valida nome, faixa e formato dos números', () => {
  const b = novo();
  assert.throws(() => b.registrarVenda(S, { comprador: '', numeros: [1] }), /nome do comprador/);
  assert.throws(() => b.registrarVenda(S, { comprador: 'X', numeros: [] }), /ao menos um/);
  assert.throws(() => b.registrarVenda(S, { comprador: 'X', numeros: [0] }), /fora da faixa/);
  assert.throws(() => b.registrarVenda(S, { comprador: 'X', numeros: [201] }), /fora da faixa/);
  assert.throws(() => b.registrarVenda(S, { comprador: 'X', numeros: ['1.5'] }), /inválido/);
  assert.throws(() => b.registrarVenda(S, { comprador: 'X', numeros: 'abc' }), /inválida/);
});

test('texto que parece fórmula é protegido', () => {
  const b = novo();
  const e = b.registrarVenda(S, { comprador: '=IMPORTXML("x")', telefone: '-1', numeros: [1] });
  assert.equal(e.vendas[0].comprador, '=IMPORTXML("x")');
});

test('exclui venda e libera números', () => {
  const b = novo();
  let e = b.registrarVenda(S, { comprador: 'Ana', numeros: [1, 2] });
  b.registrarVenda(S, { comprador: 'Bia', numeros: [3] });
  e = b.excluirVenda(S, e.vendas[0].id);
  assert.equal(e.vendas.length, 1);
  assert.equal(e.vendas[0].comprador, 'Bia');
  e = b.registrarVenda(S, { comprador: 'Caio', numeros: [1] });
  assert.equal(e.vendas.length, 2);
});

test('sorteio: 5 prêmios, só números vendidos, sem repetir', () => {
  const b = novo();
  b.registrarVenda(S, { comprador: 'Ana', numeros: [5, 50, 150] });
  b.registrarVenda(S, { comprador: 'Bia', numeros: [77, 100, 199, 200] });
  const vendidos = new Set([5, 50, 150, 77, 100, 199, 200]);
  const sorteados = [];
  for (let i = 1; i <= 5; i++) {
    const r = b.sortear(S);
    assert.equal(r.resultado.ordem, i);
    assert.ok(vendidos.has(r.resultado.numero), 'número não vendido sorteado');
    assert.equal(r.resultado.concorrentes, 7 - (i - 1));
    sorteados.push(r.resultado.numero);
  }
  assert.equal(new Set(sorteados).size, 5);
  assert.throws(() => b.sortear(S), /Todos os prêmios/);
  const e = b.obterEstado(S);
  assert.equal(e.sorteios.length, 5);
  assert.deepEqual(e.sorteios.map((s) => s.numero), sorteados);
});

test('após o início do sorteio, vendas e exclusões ficam bloqueadas', () => {
  const b = novo();
  const e = b.registrarVenda(S, { comprador: 'Ana', numeros: [1] });
  b.sortear(S);
  assert.throws(() => b.registrarVenda(S, { comprador: 'Bia', numeros: [2] }), /encerradas/);
  assert.throws(() => b.excluirVenda(S, e.vendas[0].id), /sorteio começou/);
});

test('sem números vendidos não sorteia; esgotados os concorrentes também não', () => {
  const b = novo();
  assert.throws(() => b.sortear(S), /Não há números vendidos/);
  b.registrarVenda(S, { comprador: 'Ana', numeros: [1, 2] });
  b.sortear(S);
  b.sortear(S);
  assert.throws(() => b.sortear(S), /Não há números vendidos/);
});

test('reiniciar sorteios limpa resultados e registra auditoria', () => {
  const b = novo();
  b.registrarVenda(S, { comprador: 'Ana', numeros: [1, 2, 3] });
  b.sortear(S);
  b.sortear(S);
  const e = b.reiniciarSorteios(S);
  assert.equal(e.sorteios.length, 0);
  const acoes = b._ss.getSheetByName('Auditoria')._linhas.slice(1).map((l) => l[2]);
  assert.deepEqual(acoes, ['LOGIN', 'VENDA', 'SORTEIO', 'SORTEIO', 'REINÍCIO DOS SORTEIOS']);
  assert.equal(b.sortear(S).resultado.ordem, 1);
});

test('prepararPlanilha cadastra quem instalou como DONO (sem e-mail fixo no código)', () => {
  const b = carregarBackend({ dono: 'Fulano@Gmail.com' });
  b.prepararPlanilha();
  b.prepararPlanilha(); // idempotente
  const linhas = b._ss.getSheetByName('Administradores')._linhas.slice(1).filter((l) => l[0]);
  assert.equal(linhas.length, 1);
  assert.deepEqual(linhas[0].slice(0, 2), ['fulano@gmail.com', 'DONO']);
});

test('login: código vai só para administradores e não revela quem é admin', () => {
  const b = novo();
  const antes = b._emails.length;
  const r = b.solicitarCodigo('estranho@exemplo.com');
  assert.equal(r.enviado, true);
  assert.equal(b._emails.length, antes, 'enviou e-mail para quem não é admin');
  assert.equal(b.solicitarCodigo(' DONO@exemplo.com ').mensagem, r.mensagem);
  assert.equal(b._emails.length, antes + 1);
  // Pedido repetido antes de 1 minuto: mesma resposta (não denuncia quem é admin), sem novo envio.
  assert.deepEqual(b.solicitarCodigo(DONO), r);
  assert.equal(b._emails.length, antes + 1);
  assert.throws(() => b.solicitarCodigo('invalido'), /e-mail válido/);
});

test('login: código errado, tentativas limitadas e uso único', () => {
  const b = novo();
  b._cache.delete('envio:' + DONO);
  b.solicitarCodigo(DONO);
  const codigo = /(\d{6})/.exec(b._emails[b._emails.length - 1].subject)[1];
  const errado = codigo === '000000' ? '111111' : '000000';
  for (let i = 1; i <= 4; i++) assert.throws(() => b.confirmarCodigo(DONO, errado), /Restam/);
  assert.throws(() => b.confirmarCodigo(DONO, errado), /esgotadas/);
  assert.throws(() => b.confirmarCodigo(DONO, codigo), /expirado/, 'código continuou válido após esgotar');
  b._cache.delete('envio:' + DONO);
  b.solicitarCodigo(DONO);
  const novoCodigo = /(\d{6})/.exec(b._emails[b._emails.length - 1].subject)[1];
  const r = b.confirmarCodigo(DONO, novoCodigo);
  assert.match(r.token, /^[0-9a-f]{64}$/);
  assert.equal(r.estado.usuario.papel, 'DONO');
  assert.throws(() => b.confirmarCodigo(DONO, novoCodigo), /expirado/, 'código reutilizado');
});

test('admin: toda operação de escrita exige sessão válida', () => {
  const b = novo();
  for (const t of ['', undefined, 'token-falso', S + 'x']) {
    assert.throws(() => b.obterEstado(t), /SESSAO_INVALIDA/);
    assert.throws(() => b.registrarVenda(t, { comprador: 'A', numeros: [1] }), /SESSAO_INVALIDA/);
    assert.throws(() => b.excluirVenda(t, 'ID'), /SESSAO_INVALIDA/);
    assert.throws(() => b.marcarPago(t, 'ID'), /SESSAO_INVALIDA/);
    assert.throws(() => b.sortear(t), /SESSAO_INVALIDA/);
    assert.throws(() => b.reiniciarSorteios(t), /SESSAO_INVALIDA/);
    assert.throws(() => b.adicionarAdmin(t, 'x@y.com'), /SESSAO_INVALIDA/);
  }
  assert.equal(b.obterEstadoPublico().vendas.length, 0);
  b.sair(S);
  assert.throws(() => b.obterEstado(S), /SESSAO_INVALIDA/);
});

test('dono adiciona admin; admin opera mas não gerencia admins; remoção corta acesso na hora', () => {
  const b = novo();
  let e = b.adicionarAdmin(S, ' Ajudante@Gmail.com ');
  assert.deepEqual(e.administradores.map((a) => [a.email, a.papel]), [[DONO, 'DONO'], ['ajudante@gmail.com', 'ADMIN']]);
  assert.throws(() => b.adicionarAdmin(S, 'ajudante@gmail.com'), /já é administrador/);
  assert.throws(() => b.adicionarAdmin(S, 'sem-arroba'), /e-mail válido/);

  const t = b.entrar('ajudante@gmail.com');
  e = b.registrarVenda(t, { comprador: 'Ana', numeros: [1] });
  assert.equal(e.usuario.papel, 'ADMIN');
  assert.deepEqual(e.administradores, [], 'admin comum não deve ver a lista de admins');
  assert.throws(() => b.adicionarAdmin(t, 'outro@x.com'), /Só o dono/);
  assert.throws(() => b.removerAdmin(t, DONO), /Só o dono/);

  assert.throws(() => b.removerAdmin(S, DONO), /dono não pode ser removido/);
  b.removerAdmin(S, 'ajudante@gmail.com');
  assert.throws(() => b.registrarVenda(t, { comprador: 'Bia', numeros: [2] }), /SESSAO_INVALIDA/);

  const aud = b._ss.getSheetByName('Auditoria')._linhas.slice(1);
  const venda = aud.find((l) => l[2] === 'VENDA');
  assert.equal(venda[1], 'ajudante@gmail.com', 'auditoria deve registrar quem vendeu');
  assert.ok(aud.some((l) => l[2] === 'ADMIN REMOVIDO'));
  assert.ok(!JSON.stringify(b.obterEstadoPublico().historico).includes('@'), 'histórico público expôs e-mail');
});

test('visão pública: sem telefone, observação nem sobrenome completo', () => {
  const b = novo();
  b.registrarVenda(S, { comprador: 'Maria da Silva Souza', telefone: '47 99999-0000', observacao: 'pix', numeros: [5, 6] });
  b.registrarVenda(S, { comprador: 'Zé', numeros: [9] });
  b.sortear(S);
  const p = b.obterEstadoPublico();
  assert.equal(p.admin, false);
  assert.equal(p.usuario, undefined);
  assert.deepEqual(p.vendas.map((v) => v.comprador).sort(), ['Maria S.', 'Zé']);
  const json = JSON.stringify(p);
  assert.ok(!json.includes(DONO), 'vazou e-mail de admin');
  assert.ok(!json.includes('99999'), 'vazou telefone');
  assert.ok(!json.includes('pix'), 'vazou observação');
  assert.ok(!json.includes('Souza'), 'vazou sobrenome');
  assert.equal(p.sorteios.length, 1);
  assert.equal(p.historico.length, 1);
  assert.match(p.historico[0].detalhes, /1º prêmio .* nº \d+ entre 3 números/);
  assert.equal(p.config.urlCodigo, 'https://github.com/ricxJr/rifa');
  assert.ok(p.config.versao);
});

test('visão pública: cache é invalidado após escrita', () => {
  const b = novo();
  assert.equal(b.obterEstadoPublico().vendas.length, 0);
  assert.ok(b._cache.size > 0);
  b.registrarVenda(S, { comprador: 'Ana', numeros: [1] });
  assert.equal(b.obterEstadoPublico().vendas.length, 1);
});

test('histórico público mostra reinícios (não dá para sortear escondido)', () => {
  const b = novo();
  b.registrarVenda(S, { comprador: 'Ana', numeros: [1, 2, 3] });
  b.sortear(S);
  b.reiniciarSorteios(S);
  b.sortear(S);
  const h = b.obterEstadoPublico().historico.map((x) => x.acao);
  assert.deepEqual(h, ['SORTEIO', 'REINÍCIO DOS SORTEIOS', 'SORTEIO']);
});

test('config personalizada: total, valor com vírgula e prêmios', () => {
  const b = novo();
  b.definirConfig('TOTAL_NUMEROS', 50);
  b.definirConfig('VALOR_NUMERO', '2,50');
  b.definirConfig('PREMIO_3', '');
  b.definirConfig('PREMIO_6', 'Bônus');
  const e = b.obterEstado(S);
  assert.equal(e.config.totalNumeros, 50);
  assert.equal(e.config.valorNumero, 2.5);
  assert.deepEqual(e.config.premios, ['1º prêmio', '2º prêmio', '4º prêmio', '5º prêmio', 'Bônus']);
  assert.throws(() => b.registrarVenda(S, { comprador: 'A', numeros: [51] }), /fora da faixa/);
});

test('trava concorrente: operação falha com mensagem amigável se ocupado', () => {
  const b = novo();
  const trava = b._ctx.LockService.getScriptLock();
  trava.tryLock();
  assert.throws(() => b.registrarVenda(S, { comprador: 'A', numeros: [1] }), /ocupado/);
  trava.releaseLock();
});

const auditoria = (b) => b._ss.getSheetByName('Auditoria')._linhas.slice(1).map((l) => l[2]);
const ultimoCodigo = (b) => /(\d{6})/.exec(b._emails[b._emails.length - 1].subject)[1];

test('rifa com 1000 números ou mais: a planilha cresce e tudo fica registrado', () => {
  for (const total of [1000, 2500]) {
    const b = novo();
    b.definirConfig('TOTAL_NUMEROS', total);
    const e = b.registrarVenda(S, { comprador: 'Ana', numeros: [1, total] });
    assert.deepEqual(e.vendas[0].numeros, [1, total]);
    assert.equal(b._ss.getSheetByName('Números').getLastRow(), total + 1);
    assert.equal(b.sortear(S).resultado.concorrentes, 2);
    assert.deepEqual(auditoria(b), ['LOGIN', 'VENDA', 'SORTEIO']);
  }
});

test('auditoria passa de 1000 linhas sem travar vendas nem sorteio', () => {
  const b = novo();
  for (let i = 0; i < 600; i++) {
    const e = b.registrarVenda(S, { comprador: 'Ana', numeros: [1] });
    b.excluirVenda(S, e.vendas[0].id);
  }
  b.registrarVenda(S, { comprador: 'Ana', numeros: [1] });
  assert.equal(b.sortear(S).resultado.numero, 1);
  assert.equal(auditoria(b).length, 1 + 1200 + 2);
  assert.equal(b.obterEstadoPublico().historico.length, 1);
});

test('login simultâneo a um sorteio não apaga o registro do sorteio', () => {
  const b = novo();
  b.registrarVenda(S, { comprador: 'Ana', numeros: [1, 2, 3] });
  b._cache.delete('envio:' + DONO);
  b.solicitarCodigo(DONO);
  // No instante em que o login vai gravar na Auditoria, outra pessoa tenta sortear.
  const aba = b._ss.getSheetByName('Auditoria');
  const original = aba.getLastRow;
  let resultado = null;
  aba.getLastRow = () => {
    const linha = original();
    aba.getLastRow = original;
    try { b.sortear(S); resultado = 'sorteou'; } catch (e) { resultado = e.message; }
    return linha;
  };
  b.confirmarCodigo(DONO, ultimoCodigo(b));
  assert.match(resultado, /ocupado/, 'o sorteio deveria esperar a trava do login');
  b.sortear(S);
  assert.deepEqual(auditoria(b), ['LOGIN', 'VENDA', 'LOGIN', 'SORTEIO']);
});

test('login: tentativas simultâneas também contam no limite de 5', () => {
  const b = novo();
  b._cache.delete('envio:' + DONO);
  b.solicitarCodigo(DONO);
  const codigo = ultimoCodigo(b);
  const errado = codigo === '000000' ? '111111' : '000000';
  let chutes = 0;
  let conferidos = 0;
  const chutar = () => {
    chutes++;
    try { b.confirmarCodigo(DONO, errado); } catch (e) { if (/incorreto/.test(e.message)) conferidos++; }
  };
  b._ctx.Utilities.sleep = () => { if (chutes < 30) chutar(); }; // próximo chute antes de o anterior terminar
  while (chutes < 30) chutar();
  assert.equal(conferidos, 5);
  assert.throws(() => b.confirmarCodigo(DONO, codigo), /expirado/);
});

test('login: código vence em 10 minutos mesmo com tentativas erradas no meio', () => {
  const b = novo();
  b._cache.delete('envio:' + DONO);
  b.solicitarCodigo(DONO);
  const codigo = ultimoCodigo(b);
  assert.throws(() => b.confirmarCodigo(DONO, codigo === '000000' ? '111111' : '000000'), /Restam 4/);
  const dados = JSON.parse(b._cache.get('codigo:' + DONO));
  const restante = dados.expiraEm - Date.now();
  assert.ok(restante > 0 && restante <= 600000);
  b._cache.set('codigo:' + DONO, JSON.stringify({ ...dados, expiraEm: Date.now() - 1 }));
  assert.throws(() => b.confirmarCodigo(DONO, codigo), /expirado/);
});

test('login: limite de envios protege a cota e não denuncia quem é admin', () => {
  const b = novo(); // o login do novo() já usou 1 envio
  const neutra = b.solicitarCodigo('estranho@exemplo.com');
  for (let i = 0; i < 40; i++) {
    b._cache.delete('envio:' + DONO);
    assert.deepEqual(b.solicitarCodigo(DONO), neutra);
  }
  assert.equal(b._emails.length, 10);
});

test('login: falha no envio do e-mail não vira erro técnico; planilha gera o código', () => {
  const telas = [];
  let digitado = 'intruso@x.com';
  const ui = {
    ButtonSet: { OK_CANCEL: 1 }, Button: { OK: 'ok' },
    prompt: () => ({ getSelectedButton: () => 'ok', getResponseText: () => digitado }),
    alert: (m) => { telas.push(m); },
  };
  const b = carregarBackend({ ui });
  b.prepararPlanilha();
  b._ctx.console = { error() {} };
  b._ctx.MailApp.sendEmail = () => { throw new Error('Service invoked too many times for one day: email.'); };
  assert.match(b.solicitarCodigo(DONO).mensagem, /Gerar código de acesso/);

  b._ctx.gerarCodigoAcesso();
  assert.match(telas.pop(), /não está na aba Administradores/);
  digitado = ' DONO@exemplo.com ';
  b._ctx.gerarCodigoAcesso();
  const codigo = /: (\d{6})/.exec(telas.pop())[1];
  assert.equal(b.confirmarCodigo(DONO, codigo).estado.usuario.papel, 'DONO');
});

test('funções do menu não funcionam pela web', () => {
  const b = novo();
  const antes = b._cache.get('codigo:' + DONO);
  assert.throws(() => b._ctx.gerarCodigoAcesso(), /getUi/);
  assert.throws(() => b._ctx.atualizarApuracao(), /getUi/);
  assert.equal(b._cache.get('codigo:' + DONO), antes);
});

test('prêmio em dinheiro aparece como foi digitado', () => {
  const b = novo();
  b.definirConfig('PREMIO_1', 500, 'R$ 500,00');
  assert.equal(b.obterEstadoPublico().config.premios[0], 'R$ 500,00');
});

test('config: valores em texto no padrão brasileiro', () => {
  const b = novo();
  for (const [texto, esperado] of [['R$ 10,00', 10], ['2,50', 2.5], ['1.250,75', 1250.75], ['7.5', 7.5], [12, 12], ['', 0], ['grátis', 0]]) {
    b.definirConfig('VALOR_NUMERO', texto);
    assert.equal(b.obterEstadoPublico().config.valorNumero, esperado, String(texto));
  }
  b.definirConfig('TOTAL_NUMEROS', '1.000');
  assert.equal(b.obterEstadoPublico().config.totalNumeros, 1000);
});

test('config: WhatsApp aceita formatos comuns e ignora o que não é telefone', () => {
  const b = novo();
  assert.equal(b.obterEstadoPublico().config.whatsapp, '');
  for (const [texto, esperado] of [['(47) 99999-0000', '5547999990000'], ['+55 47 99999-0000', '5547999990000'], ['047 3333-0000', '554733330000'], ['99999', ''], ['a definir', '']]) {
    b.definirConfig('WHATSAPP', texto);
    assert.equal(b.obterEstadoPublico().config.whatsapp, esperado, texto);
  }
});

test('ID da venda e telefone não são convertidos em número pela planilha', () => {
  let fixo = false;
  const b = carregarBackend({ getUuid: () => (fixo ? '12345e67-0000-4000-8000-000000000000' : require('crypto').randomUUID()) });
  b.prepararPlanilha();
  const t = b.entrar(DONO);
  fixo = true;
  const e = b.registrarVenda(t, { comprador: 'Ana', telefone: '047999990000', numeros: [1] });
  assert.equal(e.vendas[0].id, 'V12345E6');
  assert.equal(e.vendas[0].telefone, '047999990000');
  const r = b.sortear(t);
  assert.equal(r.estado.sorteios[0].telefone, '047999990000');
  assert.equal(r.estado.sorteios[0].idVenda, 'V12345E6');
});

test('pagamento pendente reserva o número e impede o sorteio até confirmar ou excluir', () => {
  const b = novo();
  b.registrarVenda(S, { comprador: 'Ana', numeros: [1], pago: true });
  let e = b.registrarVenda(S, { comprador: 'Bia Lima', numeros: [2, 3], pago: false });
  e = b.registrarVenda(S, { comprador: 'Caio', numeros: [4], pago: false });
  const [ana, bia, caio] = e.vendas;
  assert.deepEqual([ana.pago, bia.pago, caio.pago], [true, false, false]);
  assert.equal(b._ss.getSheetByName('Números')._linhas[2][1], 'Reservado');
  assert.deepEqual(b.obterEstadoPublico().vendas.map((v) => v.pago), [true, false, false]);
  assert.throws(() => b.registrarVenda(S, { comprador: 'Davi', numeros: [3] }), /já vendido/);
  assert.throws(() => b.sortear(S), /2 venda\(s\) com pagamento pendente/);

  e = b.marcarPago(S, bia.id);
  assert.equal(e.vendas[1].pago, true);
  assert.equal(b._ss.getSheetByName('Números')._linhas[2][1], 'Vendido');
  b.marcarPago(S, bia.id); // repetir não gera novo registro
  assert.throws(() => b.sortear(S), /1 venda/);
  b.excluirVenda(S, caio.id);
  assert.equal(b.sortear(S).resultado.concorrentes, 3);
  assert.throws(() => b.marcarPago(S, ana.id), /sorteio começou/);
  assert.throws(() => b.marcarPago(S, 'X'), /sorteio começou/);
  assert.deepEqual(auditoria(b), ['LOGIN', 'VENDA', 'VENDA', 'VENDA', 'PAGAMENTO', 'EXCLUSÃO', 'SORTEIO']);
});

test('planilha de versão anterior é atualizada sem perder dados', () => {
  const b = novo();
  b.registrarVenda(S, { comprador: 'Ana', numeros: [1] });
  const vendas = b._ss.getSheetByName('Vendas')._linhas;
  vendas[0].length = 8; vendas[1].length = 8; // sem a coluna Pagamento
  const config = b._ss.getSheetByName('Config')._linhas;
  config.splice(config.findIndex((l) => l[0] === 'WHATSAPP'), 1);
  config.splice(config.findIndex((l) => l[0] === 'PREMIO_5'), 1); // removido de propósito pelo dono
  b.prepararPlanilha();
  assert.equal(vendas[0][8], 'Pagamento');
  assert.equal(config.filter((l) => l[0] === 'WHATSAPP').length, 1);
  const e = b.obterEstado(S);
  assert.equal(e.config.premios.length, 4);
  assert.equal(e.vendas[0].pago, true);
});

test('gerador aleatório: rejeição elimina viés (UUID controlado)', () => {
  // 2^48 = 281474976710656. Para max = 3, limite = 2^48 - 1. O valor 0xffffffffffff
  // (>= limite) deve ser rejeitado e o próximo aceito.
  const uuids = ['ffffffff-ffff-4fff-8fff-ffffffffffff', '00000000-0005-4000-8000-000000000000'];
  const b = carregarBackend({ getUuid: () => uuids.shift() || '00000000-0000-4000-8000-000000000000' });
  assert.equal(b._ctx.inteiroAleatorio_(3), 5 % 3);
});

test('distribuição do sorteio é uniforme (qui-quadrado)', () => {
  const b = carregarBackend();
  const k = 7;
  const n = 70000;
  const cont = new Array(k).fill(0);
  for (let i = 0; i < n; i++) cont[b._ctx.inteiroAleatorio_(k)]++;
  const esperado = n / k;
  const qui2 = cont.reduce((s, c) => s + ((c - esperado) ** 2) / esperado, 0);
  // gl = 6; valor crítico p=0.001 ≈ 22.46
  assert.ok(qui2 < 22.46, 'qui² = ' + qui2 + ' contagens ' + cont);
});

test('sorteio cobre todos os números vendidos ao longo de várias rodadas', () => {
  const vistos = new Set();
  for (let rodada = 0; rodada < 200; rodada++) {
    const b = novo();
    b.registrarVenda(S, { comprador: 'A', numeros: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10] });
    vistos.add(b.sortear(S).resultado.numero);
  }
  assert.equal(vistos.size, 10);
});
