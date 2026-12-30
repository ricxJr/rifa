/**
 * Rifa — backend em Google Apps Script.
 *
 * A planilha Google é o banco de dados:
 *   Config    → parâmetros da rifa (nome, total de números, valor, prêmios)
 *   Administradores → e-mails que podem administrar (DONO ou ADMIN)
 *   Vendas    → uma linha por venda (comprador + números comprados)
 *   Números   → visão de apuração, uma linha por número (gerada automaticamente)
 *   Sorteios  → resultado de cada prêmio sorteado
 *   Auditoria → histórico de todas as operações
 *
 * Acesso:
 *   - Público (sem login): vê números vendidos, nomes abreviados, resultados e histórico.
 *   - Administrador: entra com o e-mail + código de 6 dígitos enviado para esse e-mail.
 *     Só e-mails da aba Administradores entram. Vende, confirma pagamento, exclui e sorteia.
 *   - Dono: além disso, cadastra e remove administradores.
 *
 * Toda operação de escrita roda sob LockService, então dois vendedores
 * usando o app ao mesmo tempo nunca vendem o mesmo número.
 *
 * Código-fonte aberto para auditoria: https://github.com/ricxJr/rifa
 */

const LIMITE_NUMEROS = 10000;
const VERSAO = '1.3.0';
const SESSAO_SEGUNDOS = 6 * 60 * 60;   // login vale 6 h
const CODIGO_SEGUNDOS = 10 * 60;       // código de e-mail vale 10 min
const CODIGO_TENTATIVAS = 5;
const ENVIO_INTERVALO_SEGUNDOS = 60;   // 1 código por minuto por e-mail
const ENVIOS_POR_HORA = 30;            // proteção da cota de e-mails (todos os admins somados)
const ENVIOS_POR_EMAIL = 10;           // idem, por e-mail, a cada 6 h
const PAPEL = { DONO: 'DONO', ADMIN: 'ADMIN' };
const PAGAMENTO = { PAGO: 'Pago', PENDENTE: 'Pendente' };
const URL_CODIGO_PADRAO = 'https://github.com/ricxJr/rifa';
const CHAVE_CACHE_PUBLICO = 'estadoPublico';

const ABA = {
  CONFIG: 'Config',
  ADMINS: 'Administradores',
  VENDAS: 'Vendas',
  NUMEROS: 'Números',
  SORTEIOS: 'Sorteios',
  AUDITORIA: 'Auditoria',
};

const CABECALHOS = {
  Config: ['Chave', 'Valor', 'Descrição'],
  Administradores: ['E-mail', 'Papel', 'Adicionado por', 'Data/hora'],
  Vendas: ['ID', 'Data/hora', 'Comprador', 'Telefone', 'Números', 'Qtd', 'Valor (R$)', 'Observação', 'Pagamento'],
  'Números': ['Número', 'Situação', 'Comprador', 'Telefone', 'ID venda', 'Prêmio'],
  Sorteios: ['Ordem', 'Prêmio', 'Número', 'Comprador', 'Telefone', 'ID venda', 'Data/hora', 'Números concorrendo'],
  Auditoria: ['Data/hora', 'Usuário', 'Ação', 'Detalhes'],
};

/** Colunas de texto: sem isto o Sheets converteria "047…" ou "12345E67" em número. */
const COLUNAS_TEXTO = {
  Administradores: ['A:A', 'C:C'],
  Vendas: ['A:A', 'C:E', 'H:I'],
  'Números': ['C:F'],
  Sorteios: ['B:B', 'D:F'],
  Auditoria: ['B:D'],
};
const CONFIG_NUMERICA = ['TOTAL_NUMEROS', 'VALOR_NUMERO'];

const CONFIG_PADRAO = [
  ['NOME_RIFA', 'Rifa Solidária', 'Nome exibido no app'],
  ['TOTAL_NUMEROS', 200, 'Quantidade de números (de 1 até este valor)'],
  ['VALOR_NUMERO', 10, 'Valor de cada número em R$ (0 = não exibir valores)'],
  ['WHATSAPP', '', 'WhatsApp de quem vende, com DDD (vazio = não exibir o botão de compra)'],
  ['URL_CODIGO', URL_CODIGO_PADRAO, 'Link público do código-fonte (auditoria)'],
  ['PREMIO_1', '1º prêmio', 'Descrição do 1º prêmio'],
  ['PREMIO_2', '2º prêmio', 'Descrição do 2º prêmio'],
  ['PREMIO_3', '3º prêmio', 'Descrição do 3º prêmio'],
  ['PREMIO_4', '4º prêmio', 'Descrição do 4º prêmio'],
  ['PREMIO_5', '5º prêmio', 'Descrição do 5º prêmio'],
];


/* ------------------------------------------------------------------ */
/* Web app e menu                                                      */
/* ------------------------------------------------------------------ */

function doGet() {
  return HtmlService.createTemplateFromFile('Index')
    .evaluate()
    .setTitle('Rifa')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

/** Inclui um arquivo HTML dentro de outro (usado no template Index). */
function incluir(nome) {
  return HtmlService.createHtmlOutputFromFile(nome).getContent();
}

function onOpen() {
  SpreadsheetApp.getUi()
    .createMenu('Rifa')
    .addItem('Preparar planilha', 'prepararPlanilha')
    .addItem('Atualizar aba Números', 'atualizarApuracao')
    .addItem('Gerar código de acesso (sem e-mail)', 'gerarCodigoAcesso')
    .addToUi();
}

/** Cria/ajusta as abas e a configuração padrão. Pode ser executada várias vezes. */
function prepararPlanilha() {
  const ss = planilha_();
  PropertiesService.getScriptProperties().setProperty('PLANILHA_ID', ss.getId());
  const donoAtual = comTrava_(() => {
    if (!ss.getSheetByName(ABA.CONFIG)) {
      // Planilha nova: datas, moeda e vírgula decimal no padrão brasileiro.
      ss.setSpreadsheetLocale('pt_BR');
      ss.setSpreadsheetTimeZone('America/Sao_Paulo');
    }
    garantirEstrutura_(ss);
    atualizarEstrutura_(ss);
    atualizarAbaNumeros_(ss);
    // Quem roda esta função (o dono da planilha) vira o DONO da rifa.
    const dono = normalizarEmail_(Session.getEffectiveUser().getEmail());
    if (dono && !lerAdmins_(ss).some((a) => a.papel === PAPEL.DONO)) {
      gravarAdmin_(ss, dono, PAPEL.DONO, '(instalação)');
    }
    return lerAdmins_(ss).find((a) => a.papel === PAPEL.DONO);
  });
  const msg = 'Planilha pronta. Ajuste a aba "Config" e publique o app (Implantar → Nova implantação → App da Web). ' +
    'Dono da rifa: ' + (donoAtual ? donoAtual.email : '(nenhum — rode de novo logado na conta do dono)');
  Logger.log(msg);
  // toast não trava a execução esperando um clique, como faria um alert.
  ss.toast(msg, 'Rifa', 20);
}

function atualizarApuracao() {
  SpreadsheetApp.getUi(); // só pela planilha: chamada pela web, falha aqui
  comTrava_(() => atualizarAbaNumeros_(planilha_()));
}

/**
 * Plano B do login: gera o código pela planilha (que só o dono abre), para quando
 * o e-mail não chega ou a cota diária do Google acabou.
 */
function gerarCodigoAcesso() {
  const ui = SpreadsheetApp.getUi(); // só pela planilha: chamada pela web, falha aqui
  const r = ui.prompt('Código de acesso', 'E-mail do administrador que vai entrar:', ui.ButtonSet.OK_CANCEL);
  if (r.getSelectedButton() !== ui.Button.OK) return;
  const email = normalizarEmail_(r.getResponseText());
  if (!buscarAdmin_(planilha_(), email)) {
    ui.alert('Este e-mail não está na aba Administradores.');
    return;
  }
  const codigo = travar_(() => criarCodigo_(email));
  ui.alert('Código para ' + email + ': ' + codigo + '\n\nNo app: Admin → digite o e-mail → digite este código. ' +
    'Vale por 10 minutos e só pode ser usado uma vez.\nSe chegar outro código por e-mail, vale o mais recente.');
}

/* ------------------------------------------------------------------ */
/* API chamada pelo app (google.script.run)                            */
/* ------------------------------------------------------------------ */

/**
 * Visão PÚBLICA (sem login): números vendidos, nomes abreviados, resultados e histórico
 * do sorteio. Nunca inclui telefone, observação ou nome completo.
 * Fica em cache por alguns segundos para aguentar muitos visitantes.
 */
function obterEstadoPublico() {
  const cache = CacheService.getScriptCache();
  const emCache = cache.get(CHAVE_CACHE_PUBLICO);
  if (emCache) return JSON.parse(emCache);

  const ss = planilha_();
  garantirEstrutura_(ss);
  const publico = montarEstadoPublico_(ss);
  try {
    cache.put(CHAVE_CACHE_PUBLICO, JSON.stringify(publico), 10);
  } catch (e) {
    // Cache é só otimização.
  }
  return publico;
}

/**
 * Login, passo 1: envia um código de 6 dígitos para o e-mail, SE ele for administrador.
 * A resposta é sempre a mesma (inclusive no limite de envios), para não revelar quem é
 * administrador.
 */
function solicitarCodigo(email) {
  email = normalizarEmail_(email);
  if (!emailValido_(email)) throw new Error('Informe um e-mail válido.');
  const ss = planilha_();
  garantirEstrutura_(ss);
  const resposta = {
    enviado: true,
    mensagem: 'Se este e-mail for de um administrador, o código chega em instantes (no máximo um por minuto). ' +
      'Confira também o spam. Não chegou? O dono pode gerar um código na planilha: menu Rifa → Gerar código de acesso.',
  };

  if (!buscarAdmin_(ss, email)) return resposta;
  const codigo = travar_(() => (reservarEnvio_(email) ? criarCodigo_(email) : null));
  if (!codigo) return resposta;

  const nome = lerConfig_(ss).nome;
  try {
    MailApp.sendEmail({
      to: email,
      subject: codigo + ' é o seu código de acesso — ' + nome,
      body: 'Seu código para entrar como administrador em "' + nome + '" é:\n\n    ' + codigo +
        '\n\nEle vale por 10 minutos. Se você não pediu este código, ignore este e-mail.',
      name: nome,
    });
  } catch (e) {
    // Ex.: cota diária esgotada. Fica no registro de execuções; a mensagem já indica o plano B.
    console.error('Falha ao enviar o código de acesso: ' + e.message);
  }
  return resposta;
}

/** Limita os envios para ninguém esgotar a cota de e-mails do dono. Chamar com a trava. */
function reservarEnvio_(email) {
  const cache = CacheService.getScriptCache();
  const naHora = Number(cache.get('envios-hora') || 0);
  const doEmail = Number(cache.get('envios:' + email) || 0);
  if (cache.get('envio:' + email) || naHora >= ENVIOS_POR_HORA || doEmail >= ENVIOS_POR_EMAIL) return false;
  cache.put('envio:' + email, '1', ENVIO_INTERVALO_SEGUNDOS);
  cache.put('envios-hora', String(naHora + 1), 3600);
  cache.put('envios:' + email, String(doEmail + 1), 6 * 3600);
  return true;
}

function criarCodigo_(email) {
  const codigo = String(inteiroAleatorio_(1000000)).padStart(6, '0');
  CacheService.getScriptCache().put('codigo:' + email, JSON.stringify({
    codigo: codigo,
    tentativas: 0,
    expiraEm: Date.now() + CODIGO_SEGUNDOS * 1000,
  }), CODIGO_SEGUNDOS);
  return codigo;
}

/**
 * Login, passo 2: confere o código e devolve um token de sessão + estado completo.
 * A conferência roda sob a trava: tentativas simultâneas são contadas uma a uma, e o
 * registro do LOGIN na Auditoria nunca sobrescreve o de um sorteio.
 */
function confirmarCodigo(email, codigo) {
  email = normalizarEmail_(email);
  codigo = String(codigo || '').replace(/\D/g, '');
  const EXPIRADO = 'Código expirado ou não solicitado. Peça um novo código.';
  const cache = CacheService.getScriptCache();
  const chave = 'codigo:' + email;
  if (!emailValido_(email) || !cache.get(chave)) throw new Error(EXPIRADO);

  const r = comTrava_(() => {
    const dados = JSON.parse(cache.get(chave) || 'null');
    if (!dados || Date.now() > dados.expiraEm) return { erro: EXPIRADO };
    if (!iguaisTempoConstante_(codigo, dados.codigo)) {
      dados.tentativas++;
      if (dados.tentativas >= CODIGO_TENTATIVAS) {
        cache.remove(chave);
        return { erro: 'Código incorreto. Tentativas esgotadas: peça um novo código.' };
      }
      cache.put(chave, JSON.stringify(dados), CODIGO_SEGUNDOS);
      return { erro: 'Código incorreto. Restam ' + (CODIGO_TENTATIVAS - dados.tentativas) + ' tentativa(s).' };
    }
    cache.remove(chave);
    const ss = planilha_();
    garantirEstrutura_(ss);
    const admin = buscarAdmin_(ss, email);
    if (!admin) return { erro: 'Este e-mail não é mais administrador.' };

    const token = Utilities.getUuid().replace(/-/g, '') + Utilities.getUuid().replace(/-/g, '');
    cache.put('sessao:' + token, email, SESSAO_SEGUNDOS);
    auditar_(ss, 'LOGIN', email, email);
    return { token: token, estado: montarEstado_(ss, admin) };
  });
  if (r.erro) {
    Utilities.sleep(1000); // fora da trava, para não segurar as vendas
    throw new Error(r.erro);
  }
  return r;
}

function sair(token) {
  if (token) CacheService.getScriptCache().remove('sessao:' + String(token));
  return true;
}

/** Dono: cadastra um novo administrador. */
function adicionarAdmin(token, email) {
  return comTrava_(() => {
    const ss = planilha_();
    garantirEstrutura_(ss);
    const eu = exigirDono_(ss, token);
    email = normalizarEmail_(email);
    if (!emailValido_(email)) throw new Error('Informe um e-mail válido.');
    if (buscarAdmin_(ss, email)) throw new Error('Este e-mail já é administrador.');
    gravarAdmin_(ss, email, PAPEL.ADMIN, eu.email);
    auditar_(ss, 'ADMIN ADICIONADO', email, eu.email);
    return montarEstado_(ss, eu);
  });
}

/** Dono: remove um administrador (o acesso dele acaba na hora). */
function removerAdmin(token, email) {
  return comTrava_(() => {
    const ss = planilha_();
    garantirEstrutura_(ss);
    const eu = exigirDono_(ss, token);
    const alvo = buscarAdmin_(ss, email);
    if (!alvo) throw new Error('Administrador não encontrado.');
    if (alvo.papel === PAPEL.DONO) throw new Error('O dono não pode ser removido.');
    ss.getSheetByName(ABA.ADMINS).deleteRow(alvo.linha);
    auditar_(ss, 'ADMIN REMOVIDO', alvo.email, eu.email);
    return montarEstado_(ss, eu);
  });
}

function obterEstado(token) {
  const ss = planilha_();
  garantirEstrutura_(ss);
  return montarEstado_(ss, exigirAdmin_(ss, token));
}

/**
 * @param {string} token
 * @param {{comprador:string, telefone?:string, observacao?:string, pago?:boolean, numeros:Array<number|string>}} dados
 *   pago: false deixa os números reservados; o sorteio só roda sem vendas pendentes.
 */
function registrarVenda(token, dados) {
  return comTrava_(() => {
    const ss = planilha_();
    garantirEstrutura_(ss);
    const admin = exigirAdmin_(ss, token);
    dados = dados || {};

    const cfg = lerConfig_(ss);
    const comprador = limparTexto_(dados.comprador, 80);
    const telefone = limparTexto_(dados.telefone, 30);
    const observacao = limparTexto_(dados.observacao, 200);
    if (!comprador) throw new Error('Informe o nome do comprador.');

    const numeros = normalizarNumeros_(dados.numeros, cfg.totalNumeros);
    if (!numeros.length) throw new Error('Selecione ao menos um número.');

    if (lerSorteios_(ss).length) {
      throw new Error('Vendas encerradas: o sorteio já começou.');
    }

    const donos = mapaDonos_(lerVendas_(ss));
    const conflitos = numeros.filter((n) => donos[n]);
    if (conflitos.length) {
      const lista = conflitos.map((n) => n + ' (' + donos[n].comprador + ')').join(', ');
      throw new Error('Número(s) já vendido(s): ' + lista + '.');
    }

    const pago = dados.pago !== false;
    // A letra inicial impede que um ID como "12345E67" seja lido como número.
    const id = 'V' + Utilities.getUuid().replace(/-/g, '').slice(0, 7).toUpperCase();
    anexarLinha_(ss.getSheetByName(ABA.VENDAS), [
      id,
      new Date(),
      protegerCelula_(comprador),
      protegerCelula_(telefone),
      numeros.join(', '),
      numeros.length,
      numeros.length * cfg.valorNumero,
      protegerCelula_(observacao),
      pago ? PAGAMENTO.PAGO : PAGAMENTO.PENDENTE,
    ]);

    auditar_(ss, 'VENDA', id + ' — ' + comprador + ' — ' + numeros.join(', ') +
      (pago ? '' : ' — pagamento pendente'), admin.email);
    atualizarAbaNumeros_(ss);
    return montarEstado_(ss, admin);
  });
}

/** Confirma o pagamento de uma venda pendente. */
function marcarPago(token, id) {
  return comTrava_(() => {
    const ss = planilha_();
    garantirEstrutura_(ss);
    const admin = exigirAdmin_(ss, token);

    if (lerSorteios_(ss).length) throw new Error('Não é possível alterar vendas depois que o sorteio começou.');
    const venda = lerVendas_(ss).find((v) => v.id === String(id));
    if (!venda) throw new Error('Venda não encontrada. Atualize a tela.');

    if (!venda.pago) {
      ss.getSheetByName(ABA.VENDAS).getRange(venda.linha, CABECALHOS.Vendas.indexOf('Pagamento') + 1)
        .setValues([[PAGAMENTO.PAGO]]);
      auditar_(ss, 'PAGAMENTO', venda.id + ' — ' + venda.comprador + ' — ' + venda.numeros.join(', '), admin.email);
      atualizarAbaNumeros_(ss);
    }
    return montarEstado_(ss, admin);
  });
}

function excluirVenda(token, id) {
  return comTrava_(() => {
    const ss = planilha_();
    garantirEstrutura_(ss);
    const admin = exigirAdmin_(ss, token);

    if (lerSorteios_(ss).length) {
      throw new Error('Não é possível excluir vendas depois que o sorteio começou.');
    }
    const venda = lerVendas_(ss).find((v) => v.id === String(id));
    if (!venda) throw new Error('Venda não encontrada. Atualize a tela.');

    ss.getSheetByName(ABA.VENDAS).deleteRow(venda.linha);
    auditar_(ss, 'EXCLUSÃO', venda.id + ' — ' + venda.comprador + ' — ' + venda.numeros.join(', '), admin.email);
    atualizarAbaNumeros_(ss);
    return montarEstado_(ss, admin);
  });
}

/**
 * Sorteia o próximo prêmio entre os números VENDIDOS que ainda não foram sorteados.
 * Não roda enquanto houver venda com pagamento pendente: ou ela é confirmada, ou excluída.
 * Usa fonte criptográfica (UUID v4 → SecureRandom) com amostragem por rejeição,
 * garantindo a mesma probabilidade para todos os números concorrentes.
 */
function sortear(token) {
  return comTrava_(() => {
    const ss = planilha_();
    garantirEstrutura_(ss);
    const admin = exigirAdmin_(ss, token);

    const cfg = lerConfig_(ss);
    const sorteios = lerSorteios_(ss);
    if (sorteios.length >= cfg.premios.length) {
      throw new Error('Todos os prêmios já foram sorteados.');
    }

    const vendas = lerVendas_(ss);
    const pendentes = vendas.filter((v) => !v.pago).length;
    if (pendentes) {
      throw new Error('Há ' + pendentes + ' venda(s) com pagamento pendente. Confirme o pagamento ou exclua antes de sortear.');
    }

    const jaSorteados = {};
    sorteios.forEach((s) => { jaSorteados[s.numero] = true; });

    const concorrentes = [];
    vendas.forEach((v) => {
      v.numeros.forEach((n) => {
        if (n <= cfg.totalNumeros && !jaSorteados[n]) concorrentes.push({ numero: n, venda: v });
      });
    });
    if (!concorrentes.length) {
      throw new Error('Não há números vendidos disponíveis para o sorteio.');
    }
    concorrentes.sort((a, b) => a.numero - b.numero);

    const escolhido = concorrentes[inteiroAleatorio_(concorrentes.length)];
    const ordem = sorteios.length + 1;
    const premio = cfg.premios[ordem - 1];
    const agora = new Date();

    anexarLinha_(ss.getSheetByName(ABA.SORTEIOS), [
      ordem,
      protegerCelula_(premio),
      escolhido.numero,
      protegerCelula_(escolhido.venda.comprador),
      protegerCelula_(escolhido.venda.telefone),
      escolhido.venda.id,
      agora,
      concorrentes.length,
    ]);
    auditar_(ss, 'SORTEIO', ordem + 'º prêmio (' + premio + ') → nº ' + escolhido.numero +
      ' entre ' + concorrentes.length + ' números', admin.email);
    atualizarAbaNumeros_(ss);

    return {
      resultado: {
        ordem: ordem,
        premio: premio,
        numero: escolhido.numero,
        comprador: escolhido.venda.comprador,
        telefone: escolhido.venda.telefone,
        concorrentes: concorrentes.length,
      },
      estado: montarEstado_(ss, admin),
    };
  });
}

/** Apaga os resultados dos sorteios (fica registrado na Auditoria). */
function reiniciarSorteios(token) {
  return comTrava_(() => {
    const ss = planilha_();
    garantirEstrutura_(ss);
    const admin = exigirAdmin_(ss, token);

    const sorteios = lerSorteios_(ss);
    if (sorteios.length) {
      const aba = ss.getSheetByName(ABA.SORTEIOS);
      aba.getRange(2, 1, aba.getLastRow() - 1, CABECALHOS.Sorteios.length).clearContent();
      auditar_(ss, 'REINÍCIO DOS SORTEIOS', sorteios.map((s) => s.premio + ': nº ' + s.numero).join(' | '), admin.email);
    }
    atualizarAbaNumeros_(ss);
    return montarEstado_(ss, admin);
  });
}

/* ------------------------------------------------------------------ */
/* Leitura                                                             */
/* ------------------------------------------------------------------ */

function montarEstado_(ss, admin) {
  const cfg = lerConfig_(ss);
  return {
    usuario: { email: admin.email, papel: admin.papel },
    administradores: admin.papel === PAPEL.DONO
      ? lerAdmins_(ss).map((a) => ({ email: a.email, papel: a.papel, adicionadoPor: a.adicionadoPor, dataHora: a.dataHora }))
      : [],
    config: configDoApp_(cfg),
    admin: true,
    historico: lerHistoricoPublico_(ss),
    vendas: lerVendas_(ss).map((v) => ({
      id: v.id,
      dataHora: v.dataHora,
      comprador: v.comprador,
      telefone: v.telefone,
      observacao: v.observacao,
      numeros: v.numeros,
      pago: v.pago,
    })),
    sorteios: lerSorteios_(ss),
    atualizadoEm: new Date().toISOString(),
  };
}

function montarEstadoPublico_(ss) {
  const cfg = lerConfig_(ss);
  return {
    config: configDoApp_(cfg),
    admin: false,
    historico: lerHistoricoPublico_(ss),
    vendas: lerVendas_(ss).map((v) => ({
      id: v.id,
      dataHora: v.dataHora,
      comprador: abreviarNome_(v.comprador),
      telefone: '',
      observacao: '',
      numeros: v.numeros,
      pago: v.pago,
    })),
    sorteios: lerSorteios_(ss).map((s) => ({
      ordem: s.ordem,
      premio: s.premio,
      numero: s.numero,
      comprador: abreviarNome_(s.comprador),
      telefone: '',
      idVenda: s.idVenda,
      dataHora: s.dataHora,
      concorrentes: s.concorrentes,
    })),
    atualizadoEm: new Date().toISOString(),
  };
}

/** Configuração enviada à tela (tudo aqui é público). */
function configDoApp_(cfg) {
  return {
    nome: cfg.nome,
    totalNumeros: cfg.totalNumeros,
    valorNumero: cfg.valorNumero,
    premios: cfg.premios,
    whatsapp: cfg.whatsapp,
    urlCodigo: cfg.urlCodigo,
    versao: VERSAO,
  };
}

/** Eventos de sorteio e reinício (sem dados pessoais) para transparência. */
function lerHistoricoPublico_(ss) {
  return linhasDados_(ss.getSheetByName(ABA.AUDITORIA), 4)
    .filter((l) => l[2] === 'SORTEIO' || l[2] === 'REINÍCIO DOS SORTEIOS')
    .map((l) => ({ dataHora: paraIso_(l[0]), acao: String(l[2]), detalhes: textoCelula_(l[3]) }));
}

/** "Maria da Silva" → "Maria S." */
function abreviarNome_(nome) {
  const partes = String(nome || '').trim().split(/\s+/).filter(Boolean);
  if (partes.length <= 1) return partes[0] || '';
  const ultimo = partes[partes.length - 1];
  return partes[0] + ' ' + ultimo.charAt(0).toUpperCase() + '.';
}

function lerConfig_(ss) {
  const aba = ss.getSheetByName(ABA.CONFIG);
  const valores = linhasDados_(aba, 2);
  // Textos saem como aparecem na célula: um prêmio "R$ 500,00" é guardado como o número 500.
  const exibidos = valores.length ? aba.getRange(2, 2, valores.length, 1).getDisplayValues() : [];
  const mapa = {};
  const texto = {};
  valores.forEach((l, i) => {
    const chave = String(l[0]).trim().toUpperCase();
    if (!chave) return;
    mapa[chave] = l[1];
    texto[chave] = textoCelula_(exibidos[i][0]);
  });

  const total = Math.floor(numeroConfig_(mapa.TOTAL_NUMEROS));
  const valor = numeroConfig_(mapa.VALOR_NUMERO);

  const premios = Object.keys(texto)
    .map((k) => ({ k: k, m: /^PREMIO_(\d+)$/.exec(k) }))
    .filter((x) => x.m && texto[x.k] !== '')
    .sort((a, b) => Number(a.m[1]) - Number(b.m[1]))
    .map((x) => texto[x.k]);

  return {
    nome: texto.NOME_RIFA || 'Rifa',
    totalNumeros: total >= 1 && total <= LIMITE_NUMEROS ? total : 200,
    valorNumero: isFinite(valor) && valor > 0 ? Math.round(valor * 100) / 100 : 0,
    whatsapp: numeroWhatsapp_(texto.WHATSAPP),
    urlCodigo: /^https:\/\//.test(texto.URL_CODIGO || '') ? texto.URL_CODIGO : URL_CODIGO_PADRAO,
    premios: premios.length ? premios : ['Prêmio único'],
  };
}

/** Aceita número ou texto no padrão brasileiro: "R$ 1.000,50", "2,50", "1.000". */
function numeroConfig_(valor) {
  if (typeof valor === 'number') return valor;
  let t = String(valor === null || valor === undefined ? '' : valor).replace(/[^\d.,]/g, '');
  if (t.indexOf(',') >= 0) t = t.replace(/\./g, '').replace(',', '.');
  else if (/^\d{1,3}(\.\d{3})+$/.test(t)) t = t.replace(/\./g, '');
  return parseFloat(t);
}

/** "(47) 99999-0000" → "5547999990000"; vazio se não parecer um telefone. */
function numeroWhatsapp_(texto) {
  let d = String(texto || '').replace(/\D/g, '').replace(/^0+/, '');
  if (d.length === 10 || d.length === 11) d = '55' + d;
  return d.length >= 12 && d.length <= 15 ? d : '';
}

function lerVendas_(ss) {
  return linhasDados_(ss.getSheetByName(ABA.VENDAS), CABECALHOS.Vendas.length)
    .map((l, i) => ({
      linha: i + 2,
      id: String(l[0]).trim(),
      dataHora: paraIso_(l[1]),
      comprador: textoCelula_(l[2]),
      telefone: textoCelula_(l[3]),
      numeros: extrairNumeros_(l[4]),
      observacao: textoCelula_(l[7]),
      pago: textoCelula_(l[8]).toLowerCase() !== PAGAMENTO.PENDENTE.toLowerCase(),
    }))
    .filter((v) => v.id);
}

function lerSorteios_(ss) {
  return linhasDados_(ss.getSheetByName(ABA.SORTEIOS), CABECALHOS.Sorteios.length)
    .filter((l) => String(l[0]).trim() !== '' && String(l[2]).trim() !== '')
    .map((l) => ({
      ordem: Number(l[0]),
      premio: textoCelula_(l[1]),
      numero: Number(l[2]),
      comprador: textoCelula_(l[3]),
      telefone: textoCelula_(l[4]),
      idVenda: String(l[5]),
      dataHora: paraIso_(l[6]),
      concorrentes: Number(l[7]),
    }))
    .sort((a, b) => a.ordem - b.ordem);
}

function linhasDados_(aba, colunas) {
  const ultima = aba.getLastRow();
  if (ultima < 2) return [];
  return aba.getRange(2, 1, ultima - 1, colunas).getValues();
}

function mapaDonos_(vendas) {
  const donos = {};
  vendas.forEach((v) => v.numeros.forEach((n) => { donos[n] = v; }));
  return donos;
}

/* ------------------------------------------------------------------ */
/* Escrita / estrutura                                                 */
/* ------------------------------------------------------------------ */

function garantirEstrutura_(ss) {
  Object.keys(CABECALHOS).forEach((nome) => {
    let aba = ss.getSheetByName(nome);
    if (!aba) {
      aba = ss.insertSheet(nome);
      formatarAba_(aba, nome);
      if (nome === ABA.VENDAS) {
        aba.getRange('B:B').setNumberFormat('dd/MM/yyyy HH:mm');
        aba.getRange('G:G').setNumberFormat('R$ #,##0.00');
      }
      if (nome === ABA.SORTEIOS) aba.getRange('G:G').setNumberFormat('dd/MM/yyyy HH:mm:ss');
      if (nome === ABA.AUDITORIA) aba.getRange('A:A').setNumberFormat('dd/MM/yyyy HH:mm:ss');
      if (nome === ABA.CONFIG) CONFIG_PADRAO.forEach((l) => anexarConfig_(aba, l));
    }
  });
}

/** Leva planilhas criadas por versões anteriores para o formato atual, sem mexer nos dados. */
function atualizarEstrutura_(ss) {
  Object.keys(CABECALHOS).forEach((nome) => formatarAba_(ss.getSheetByName(nome), nome));
  const aba = ss.getSheetByName(ABA.CONFIG);
  const chaves = linhasDados_(aba, 1).map((l) => String(l[0]).trim().toUpperCase());
  CONFIG_PADRAO
    .filter((l) => !/^PREMIO_/.test(l[0]) && chaves.indexOf(l[0]) < 0)
    .forEach((l) => anexarConfig_(aba, l));
}

function formatarAba_(aba, nome) {
  const cab = CABECALHOS[nome];
  aba.getRange(1, 1, 1, cab.length).setValues([cab])
    .setFontWeight('bold').setBackground('#1f2937').setFontColor('#ffffff');
  aba.setFrozenRows(1);
  (COLUNAS_TEXTO[nome] || []).forEach((c) => aba.getRange(c).setNumberFormat('@'));
}

function anexarConfig_(aba, valores) {
  if (CONFIG_NUMERICA.indexOf(valores[0]) < 0) aba.getRange(aba.getLastRow() + 1, 2).setNumberFormat('@');
  anexarLinha_(aba, valores);
}

/** Grava uma linha no fim da aba. Sempre sob a trava, para duas gravações não disputarem a mesma linha. */
function anexarLinha_(aba, valores) {
  const linha = aba.getLastRow() + 1;
  garantirLinhas_(aba, linha);
  aba.getRange(linha, 1, 1, valores.length).setValues([valores]);
}

/** Uma aba nasce com 1000 linhas; escrever além disso dá erro se ela não for ampliada. */
function garantirLinhas_(aba, necessarias) {
  const atuais = aba.getMaxRows();
  if (necessarias > atuais) aba.insertRowsAfter(atuais, Math.max(necessarias - atuais, 200));
}

function limparCachePublico_() {
  try {
    CacheService.getScriptCache().remove(CHAVE_CACHE_PUBLICO);
  } catch (e) {
    // ignora
  }
}

/** Reescreve a aba "Números" (uma linha por número) para facilitar a apuração. */
function atualizarAbaNumeros_(ss) {
  const cfg = lerConfig_(ss);
  const donos = mapaDonos_(lerVendas_(ss));
  const premios = {};
  lerSorteios_(ss).forEach((s) => { premios[s.numero] = s.premio; });

  const linhas = [];
  for (let n = 1; n <= cfg.totalNumeros; n++) {
    const v = donos[n];
    linhas.push([
      n,
      premios[n] ? 'Sorteado' : (v ? (v.pago ? 'Vendido' : 'Reservado') : 'Disponível'),
      v ? protegerCelula_(v.comprador) : '',
      v ? protegerCelula_(v.telefone) : '',
      v ? v.id : '',
      premios[n] ? protegerCelula_(premios[n]) : '',
    ]);
  }

  const aba = ss.getSheetByName(ABA.NUMEROS);
  const ultima = aba.getLastRow();
  if (ultima > 1) aba.getRange(2, 1, ultima - 1, CABECALHOS['Números'].length).clearContent();
  garantirLinhas_(aba, linhas.length + 1);
  aba.getRange(2, 1, linhas.length, CABECALHOS['Números'].length).setValues(linhas);
}

function auditar_(ss, acao, detalhes, usuario) {
  anexarLinha_(ss.getSheetByName(ABA.AUDITORIA), [new Date(), usuario || '(sistema)', acao, protegerCelula_(detalhes)]);
}

/* ------------------------------------------------------------------ */
/* Administradores e sessões                                           */
/* ------------------------------------------------------------------ */

function lerAdmins_(ss) {
  return linhasDados_(ss.getSheetByName(ABA.ADMINS), 4)
    .map((l, i) => ({
      linha: i + 2,
      email: normalizarEmail_(l[0]),
      papel: String(l[1]).trim().toUpperCase() === PAPEL.DONO ? PAPEL.DONO : PAPEL.ADMIN,
      adicionadoPor: textoCelula_(l[2]),
      dataHora: paraIso_(l[3]),
    }))
    .filter((a) => a.email);
}

function buscarAdmin_(ss, email) {
  email = normalizarEmail_(email);
  return email ? lerAdmins_(ss).find((a) => a.email === email) || null : null;
}

function gravarAdmin_(ss, email, papel, por) {
  anexarLinha_(ss.getSheetByName(ABA.ADMINS), [email, papel, protegerCelula_(por), new Date()]);
}

/**
 * Toda operação de administrador exige um token de sessão válido E que o e-mail
 * continue na aba Administradores (remover alguém corta o acesso na hora).
 */
function exigirAdmin_(ss, token) {
  const email = token ? CacheService.getScriptCache().get('sessao:' + String(token)) : null;
  const admin = email ? buscarAdmin_(ss, email) : null;
  if (!admin) throw new Error('SESSAO_INVALIDA');
  return admin;
}

function exigirDono_(ss, token) {
  const admin = exigirAdmin_(ss, token);
  if (admin.papel !== PAPEL.DONO) throw new Error('Só o dono da rifa pode gerenciar administradores.');
  return admin;
}

function normalizarEmail_(email) {
  return String(email || '').trim().toLowerCase();
}

function emailValido_(email) {
  return email.length <= 200 && // a chave do cache aceita até 250 caracteres
    /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

/* ------------------------------------------------------------------ */
/* Utilitários                                                         */
/* ------------------------------------------------------------------ */

function planilha_() {
  const ativa = SpreadsheetApp.getActiveSpreadsheet();
  if (ativa) return ativa;
  const id = PropertiesService.getScriptProperties().getProperty('PLANILHA_ID');
  if (!id) throw new Error('Planilha não encontrada. Rode "Preparar planilha" no editor do Apps Script.');
  return SpreadsheetApp.openById(id);
}

/** Escrita na planilha: uma por vez, com a visão pública renovada em seguida. */
function comTrava_(fn) {
  return travar_(() => {
    const resultado = fn();
    SpreadsheetApp.flush();
    limparCachePublico_();
    return resultado;
  });
}

function travar_(fn) {
  const trava = LockService.getScriptLock();
  if (!trava.tryLock(20000)) {
    throw new Error('Sistema ocupado por outro usuário. Tente novamente em alguns segundos.');
  }
  try {
    return fn();
  } finally {
    trava.releaseLock();
  }
}

function iguaisTempoConstante_(a, b) {
  let dif = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    dif |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  }
  return dif === 0;
}


/**
 * Inteiro uniforme em [0, max) usando 48 bits aleatórios de um UUID v4
 * (java.util.UUID.randomUUID → SecureRandom) e amostragem por rejeição,
 * eliminando o viés do operador módulo.
 */
function inteiroAleatorio_(max) {
  if (!(max >= 1) || max > 1e9) throw new Error('Intervalo inválido para sorteio.');
  const ESPACO = 281474976710656; // 2^48
  const limite = ESPACO - (ESPACO % max);
  for (let tentativa = 0; tentativa < 1000; tentativa++) {
    // Os 12 primeiros dígitos hexadecimais do UUID v4 são todos aleatórios.
    const r = parseInt(Utilities.getUuid().replace(/-/g, '').slice(0, 12), 16);
    if (r < limite) return r % max;
  }
  throw new Error('Falha ao gerar número aleatório.');
}

/** Aceita array de números/strings; valida faixa e remove duplicados. */
function normalizarNumeros_(entrada, total) {
  if (!Array.isArray(entrada)) throw new Error('Lista de números inválida.');
  if (entrada.length > total) throw new Error('Quantidade de números inválida.');
  const vistos = {};
  const saida = [];
  entrada.forEach((item) => {
    const texto = String(item).trim();
    if (!/^\d+$/.test(texto)) throw new Error('Número inválido: "' + texto + '".');
    const n = Number(texto);
    if (n < 1 || n > total) throw new Error('Número fora da faixa (1 a ' + total + '): ' + n + '.');
    if (!vistos[n]) {
      vistos[n] = true;
      saida.push(n);
    }
  });
  return saida.sort((a, b) => a - b);
}

function extrairNumeros_(valor) {
  return String(valor === null || valor === undefined ? '' : valor)
    .split(/[^0-9]+/)
    .filter((p) => p !== '')
    .map(Number)
    .filter((n) => n >= 1);
}

function limparTexto_(valor, max) {
  return String(valor === null || valor === undefined ? '' : valor)
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}

/** Evita que texto digitado vire fórmula na planilha. */
function protegerCelula_(texto) {
  const t = String(texto === null || texto === undefined ? '' : texto);
  return /^[=+\-@]/.test(t) ? "'" + t : t;
}

function textoCelula_(valor) {
  const t = String(valor === null || valor === undefined ? '' : valor).trim();
  return t.charAt(0) === "'" ? t.slice(1) : t;
}

function paraIso_(valor) {
  if (valor instanceof Date) return valor.toISOString();
  return valor ? String(valor) : '';
}
