# Rifa com sorteio auditável

[![Testes](https://github.com/ricxJr/rifa/actions/workflows/testes.yml/badge.svg)](https://github.com/ricxJr/rifa/actions/workflows/testes.yml)

App web de rifa (números de 1 a 200 por padrão, 5 prêmios). Os dados ficam numa planilha Google, e todo o código está aqui para qualquer pessoa conferir.

- **Público (sem login):** mapa dos números vendidos e reservados, nomes abreviados ("Maria S."), resultados ao vivo, histórico do sorteio e, se configurado, um botão para comprar pelo WhatsApp. Telefones e observações dos compradores **nunca** aparecem.
- **Administrador (login por e-mail):** cadastrar vendas, confirmar pagamentos, excluir vendas, sortear e reiniciar. Entra digitando o e-mail e o código de 6 dígitos que chega nele. Só e-mails da lista de administradores recebem código.
- **Dono:** quem instalou a planilha. Além de administrar, é o único que cadastra e remove administradores (aba **Admins**).

## Como auditar

| O que verificar | Onde |
|---|---|
| Só números **vendidos** concorrem; número sorteado não concorre de novo | `apps-script/Codigo.gs` → `sortear` |
| Aleatoriedade criptográfica, sem viés (todos com a mesma chance) | `Codigo.gs` → `inteiroAleatorio_` |
| O sorteio não roda com pagamento pendente: a venda é confirmada ou excluída antes | `sortear`, `marcarPago` |
| Depois do 1º sorteio ninguém vende, exclui nem altera pagamento | `registrarVenda`, `excluirVenda`, `marcarPago` |
| Um número não pode ser vendido duas vezes, nem com dois vendedores ao mesmo tempo | `registrarVenda` + `comTrava_` (LockService) |
| Todo sorteio e todo reinício ficam no histórico público | `auditar_`, `lerHistoricoPublico_` |
| O que o público recebe (sem telefone, sem sobrenome) | `montarEstadoPublico_` |
| Escrita só por administrador logado (sessão de 6 h; remover o admin corta o acesso na hora) | `exigirAdmin_`, `confirmarCodigo` |
| Só o dono gerencia administradores | `exigirDono_`, `adicionarAdmin`, `removerAdmin` |
| Código de login: 6 dígitos, vale 10 min, uso único, 5 tentativas (mesmo simultâneas) | `solicitarCodigo`, `confirmarCodigo` |

**Sorteio:** a lista de concorrentes é formada pelos números vendidos e ainda não sorteados, em ordem crescente. O índice é escolhido com 48 bits de `Utilities.getUuid()` (UUID v4, gerado por `java.util.UUID.randomUUID()` → `SecureRandom`) e **amostragem por rejeição**, que elimina o viés do operador módulo. A animação na tela é só visual: o número já vem definido pelo servidor.

**Testes automatizados** (rodam no GitHub Actions a cada alteração, resultado público no selo acima):

- `testes/servidor.test.js`: roda o `Codigo.gs` real sobre uma simulação dos serviços do Google: vendas, conflitos, validações, login por código, permissões de dono/admin, visão pública sem dados pessoais, 5 sorteios, bloqueios, auditoria e teste estatístico (qui-quadrado) de uniformidade.
- `testes/ui*.test.js`: testes ponta a ponta no navegador (Playwright) com a interface real: visitante, login, vendas, pagamento, sorteio, administradores, celular e falhas já corrigidas.

```
npm ci
npx playwright install chromium
npm test
```

**Limite honesto:** o Google não permite ao público ver o código que está rodando dentro do Apps Script. O app mostra a versão em uso (aba Auditoria e rodapé), que deve corresponder a uma versão deste repositório. Para uma conferência extra, o organizador pode compartilhar o projeto do Apps Script como "leitor" com quem quiser auditar.

## Arquitetura

```
Navegador (Index / Estilos / App .html)
        │  google.script.run
        ▼
Apps Script (Codigo.gs) ── LockService · CacheService (sessões, códigos, visão pública) · MailApp (código de login)
        │
        ▼
Planilha Google (privada)
  Config           nome, total de números, valor, prêmios, WhatsApp, link do código
  Administradores  e-mails com acesso (DONO / ADMIN)
  Vendas     1 linha por venda, com pagamento Pago ou Pendente
  Números    1 linha por número (gerada automaticamente, para apuração)
  Sorteios   resultado de cada prêmio
  Auditoria  histórico de vendas, pagamentos, exclusões, sorteios e reinícios
```

## Antes de publicar: a rifa precisa de autorização

No Brasil, a venda de números com sorteio depende de autorização do Ministério da Fazenda (Secretaria de Prêmios e Apostas), concedida a entidades sem fins lucrativos. Confirme a sua situação com a [Secretaria](https://www.gov.br/fazenda/pt-br/composicao/orgaos/secretaria-de-premios-e-apostas) antes de vender. A autorização pode impor regras próprias de sorteio (por exemplo, usar a Loteria Federal), que este app não implementa.

## Publicação (organizador, ≈10 min)

1. Crie uma planilha nova no Google Sheets (ela continua **privada**).
2. **Extensões → Apps Script**. No editor:
   - Renomeie `Código.gs` para `Codigo` e cole `apps-script/Codigo.gs`.
   - Crie os arquivos HTML `Index`, `Estilos` e `App` (botão **+ → HTML**) e cole cada conteúdo.
   - Em **Configurações do projeto**, marque "Mostrar arquivo de manifesto appsscript.json" e cole `apps-script/appsscript.json`.
3. **Logado na conta Google que será a dona da rifa**, selecione a função `prepararPlanilha` e clique em **Executar** (autorize, inclusive o envio de e-mail). As abas são criadas e o seu e-mail é cadastrado como **DONO** na aba **Administradores**.
   - Se aparecer "O Google não verificou este app", clique em **Avançado → Acessar (nome do projeto)**. O aviso é esperado: o app é seu e não passou por revisão do Google.
4. Na aba **Config**, ajuste `NOME_RIFA`, `TOTAL_NUMEROS`, `VALOR_NUMERO`, `PREMIO_1`…`PREMIO_5` (deixe vazio o que não usar) e `WHATSAPP` (com DDD; vazio esconde o botão de compra).
5. **Implantar → Nova implantação → App da Web**:
   - Executar como: **Eu**
   - Quem pode acessar: **Qualquer pessoa**
6. Abra a URL gerada no celular, em aba anônima, e ensaie: **🔒 Admin** → seu e-mail → código recebido; uma venda, um sorteio e um reinício.
7. Para apagar o ensaio **antes de divulgar**: exclua as abas **Vendas**, **Números**, **Sorteios** e **Auditoria** e, na planilha, use o menu **Rifa → Preparar planilha**. Elas voltam vazias.
8. Divulgue a URL. Visitantes só veem a rifa.
9. Para dar acesso a outra pessoa: entre como dono → aba **Admins** → digite o e-mail → **Adicionar**. Para tirar, **Remover**.

> Não compartilhe a planilha: ela contém nomes completos e telefones. Só o app é público.
> Os códigos são enviados pela própria conta Google do dono (limite do Google: 100 e-mails/dia em contas gratuitas).
> Se um visitante vir "Não foi possível abrir o arquivo", peça para abrir em aba anônima: costuma acontecer com quem tem várias contas Google abertas no navegador.

Alternativa com [clasp](https://github.com/google/clasp): `clasp create --type sheets --rootDir apps-script`, `git checkout apps-script/appsscript.json` (o clasp pode sobrescrever o manifesto) e `clasp push`.

Para atualizar o código depois: cole os arquivos novos, rode `prepararPlanilha` (acrescenta colunas e configurações novas sem mexer nos dados) e use **Implantar → Gerenciar implantações → Editar → Nova versão** (a URL continua a mesma).

## No dia do sorteio

- Entre como administrador com antecedência e não feche a aba: a sessão vale 6 h e só naquela aba.
- Resolva as vendas pendentes na aba **Números** (busque por "pendente"). Enquanto houver alguma, o sorteio fica bloqueado.
- Projete ou transmita só a aba **Sorteio**: ela mostra nomes abreviados e nenhum telefone. As abas **Cadastrar** e **Números** do administrador mostram dados pessoais.
- Código não chegou por e-mail? Na planilha: **Rifa → Gerar código de acesso (sem e-mail)**.

## Licença

MIT
