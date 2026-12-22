# Moljud Edge Send

Orquestrador de disparos HTTPS agendados. Você cadastra uma requisição (endereço, headers, corpo) e o Edge Send a envia no horário definido, tenta de novo se falhar e, se for recorrente, repete de tempos em tempos (a cada 2 horas, todos os dias, toda semana).

Este sistema **não guarda usuários, senhas, sessões nem tokens**. Tudo isso vem do [Chancela](https://github.com/Moljud-Open-Source/Chancela): a cada requisição o Edge Send pergunta ao Chancela quem está chamando, então desativar alguém, mudar uma permissão ou revogar um token vale na hora.

## Quem pode o quê

O Edge Send segue o [padrão de autorização da Moljud](https://github.com/Moljud-Open-Source/Moljud-Auth-Specs). Do Chancela, lê se a pessoa é **administradora ou root de lá** e as duas permissões (props) deste app, **`readAll`** e **`writeAll`**. O próprio sistema as define no Chancela: ele envia o seu schema antes da primeira pergunta. Nada mais é escrito lá.

| Ação | Administrador ou root do Chancela | `writeAll` | `readAll` | sem permissão |
|---|---|---|---|---|
| Ver os disparos, o histórico e os nomes das credenciais | sim | sim | sim | não |
| Cadastrar, editar, pausar, retomar e excluir disparos | sim | sim | não | não |
| Cadastrar, trocar e excluir credenciais | sim | sim | não | não |

- Uma permissão só vale marcada como **sim** (o booleano `true`). O texto `"true"` e o número `1` não valem.
- `writeAll` inclui `readAll`. Não há outro nível: nada é só de administrador.
- Quem não se identificou recebe 401; quem não tem a permissão, 403, com o nome do que falta; com o Chancela fora do ar, a resposta é 503.
- Todo autenticado com acesso vê todos os disparos: não há separação por dono. Cada disparo registra quem o cadastrou (`created_by`).
- O valor de um header ou de uma credencial nunca volta, para ninguém: a API e a tela mostram `********`.

### O que é público

Sem login respondem só os arquivos estáticos (`/assets/` e `/label/`), a página de saída (`/saiu`) e a página inicial, que manda para o login do Chancela ou mostra os passos de configuração (os nomes do que falta, nunca os valores). Todo o resto exige identificação.

### Vindo da versão anterior (`role` e `edge-send.*`)

As props antigas não valem mais nada aqui. Para cada pessoa ou conta de serviço manter o que fazia:

| Antes | Depois |
|---|---|
| `role` = `administrador` | Administrador do Chancela, ou `writeAll` neste app |
| `edge-send.editAll` | `writeAll` |
| `edge-send.readAll` | `readAll` |

## Como configurar

Quem administra o Chancela faz os passos 1 e 3. Quem publica este sistema faz o passo 2. Enquanto faltar algo, a página inicial mostra estes mesmos passos.

1. **Cadastre este sistema como app** no Chancela, em **Apps → Criar app**. O painel mostra a credencial (`chk_…`) **uma única vez**: guarde-a para o passo 2. Na tela do app:
   - Em *Sites deste app*, escreva o endereço deste sistema. Sem isso o Chancela não devolve ninguém para cá.
   - Marque **Permitir tokens de API pessoais**. É com eles que os serviços chamam a API.
2. **Cadastre os secrets deste sistema**, no painel da Cloudflare: **Workers & Pages** → o Worker → **Settings** → **Variables and Secrets** → **Add** → tipo **Secret**.

| Nome | Obrigatório | Para que serve |
|---|---|---|
| `CHANCELA_URL` | Sim | O endereço do Chancela, como `https://chancela.suaempresa.com` |
| `CHANCELA_API_KEY` | Sim | A credencial `chk_…` do passo 1 |
| `PUBLIC_ORIGIN` | Não | Só se as pessoas abrem o sistema por um domínio que apenas **encaminha** para o Worker: o endereço que aparece no navegador, como `https://send.suaempresa.com` |

   Para rodar no seu computador (`npm run dev`), use `npm run secret set NOME`, uma vez para cada nome: o comando pede o valor em um prompt oculto. Nunca coloque esses valores em arquivos do repositório nem em conversas.

3. **Marque as permissões de cada pessoa e de cada conta de serviço**, em **Usuários**. `readAll` e `writeAll` aparecem dentro deste app depois que alguém o abre com os secrets cadastrados. Administradores e o root do Chancela não precisam de nada marcado.

### Tokens para serviços

As credenciais da API são **tokens pessoais do Chancela** (`cht_…`); o Edge Send não cria nem guarda nenhuma. Para um serviço, crie no Chancela uma conta só dele, com `writeAll` neste app, entre com essa conta e gere o token no perfil (`/me`, em **Tokens de API**, escolhendo este app). O token vale até 365 dias: lembre de renová-lo.

## O disparo

```bash
curl -X POST https://SEU-EDGE-SEND/sends \
  -H "Authorization: Bearer $EDGE_SEND_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "id": "mensagem-caso-3",
    "url": "https://app-de-envio.com.br/send/",
    "method": "POST",
    "headers": { "Authorization": "Bearer token-do-destino" },
    "body": "{\"mensagem\":\"o seu processo teve um novo andamento\"}",
    "time": 1798761600,
    "recurrence": { "every": 2, "unit": "hours" },
    "timeout": 30,
    "retry": { "max_trys": 3, "delay": 30, "backoff": "exponential" },
    "on_failure_url": "https://app-de-envio.com.br/falhas/",
    "comment": "Avisa o cliente do caso 3 a cada andamento"
  }'
```

| Campo | Obrigatório | Regra |
|---|---|---|
| `id` | sim | Único. Repetido retorna **409**. Caracteres `a-z 0-9 - _`, até 128 |
| `url` | sim | Apenas `https://` em endereço público. `localhost`, IPs de rede interna e endereços com usuário e senha são recusados |
| `method` | não | `GET`, `POST`, `PUT`, `PATCH` ou `DELETE`. Padrão `POST` |
| `headers` | não | Objeto texto → texto. Até 50 headers e 16 KB |
| `body` | não | Texto, enviado como está. Até 64 KB. Não vale com `GET` |
| `time` | não | Unix em segundos (UTC): o momento do primeiro disparo. Ausente = imediatamente |
| `recurrence` | não | Ausente = disparo único. Veja abaixo |
| `timeout` | não | Segundos, de 1 a 300. Padrão 30 |
| `retry.max_trys` | não | Total de tentativas por execução, de 1 a 20. Padrão 1 (sem nova tentativa) |
| `retry.delay` | não | Segundos até a próxima tentativa. Padrão 30 |
| `retry.backoff` | não | `fixed` ou `exponential` (a espera dobra a cada tentativa). Padrão `fixed` |
| `on_failure_url` | não | Recebe um `POST` quando uma execução esgota as tentativas |
| `comment` | não | Texto livre dizendo o que é este id, até 500 caracteres. Aparece na lista e no detalhe, e a busca o encontra |

Campos desconhecidos são recusados, para um erro de digitação não passar em silêncio.

### Recorrência

| Campo | Obrigatório | Regra |
|---|---|---|
| `recurrence.every` | sim | Inteiro a partir de 1 |
| `recurrence.unit` | sim | `minutes`, `hours`, `days` ou `weeks` |
| `recurrence.end_time` | não | Unix em segundos. Depois dele o disparo vira `concluido` |
| `recurrence.max_runs` | não | Número máximo de execuções. Atingido, o disparo vira `concluido` |

| Quero | Cadastro |
|---|---|
| A cada 2 horas | `{"every": 2, "unit": "hours"}` |
| Todos os dias às 9h (Brasília) | `time` = próximo dia às 12:00 UTC + `{"every": 1, "unit": "days"}` |
| Toda terça às 9h | `time` = próxima terça às 12:00 UTC + `{"every": 1, "unit": "weeks"}` |
| A cada 30 minutos, 10 vezes | `{"every": 30, "unit": "minutes", "max_runs": 10}` |

- O `time` é a âncora: a execução N acontece em `time + N × intervalo`, com N a partir de 0. O horário não escorrega com atraso nem com novas tentativas.
- Cada execução tem as suas próprias tentativas. Se esgotá-las, a execução é registrada como falha, o `on_failure_url` é chamado e a recorrência **continua** no próximo horário.
- Uma nova tentativa que cairia no horário da execução seguinte, ou depois dele, não é feita: a execução atrasada termina como falha e a seguinte roda no horário.
- Um recorrente cadastrado com `time` no passado começa no próximo horário da grade; as execuções anteriores não são feitas. (Um horário perdido por menos de 1 minuto ainda é feito, atrasado.) Um disparo único com `time` no passado sai na hora.
- Pausar remove o agendamento. Retomar agenda o próximo horário futuro da grade: o que foi perdido durante a pausa não é recuperado.

### Credenciais

Em vez de escrever um token dentro de cada disparo, cadastre-o uma vez em **Credenciais** (na tela, ou `PUT /credentials/NOME`) e use o nome entre chaves duplas no valor de um header ou no corpo:

```json
{
  "headers": { "Authorization": "Bearer {{TOKEN_DO_APP}}" },
  "body": "{\"chave\":\"{{CHAVE_DO_PARCEIRO}}\"}"
}
```

- O nome é trocado pelo valor **na hora de cada envio**. Trocar o valor de uma credencial vale no próximo envio de todos os disparos que a usam, sem editar nenhum.
- O disparo guarda só o nome. O valor fica em um banco à parte e **nunca é devolvido**, por nenhuma rota, para ninguém.
- Nomes: letras maiúsculas, números e `_`, começando por letra, até 64 caracteres. Um texto que não tem essa forma, como `{{nome}}`, é enviado como está.
- Cadastrar ou editar um disparo que usa uma credencial inexistente é recusado (400).
- Se a credencial for excluída depois, a tentativa falha **sem fazer a requisição**, e o histórico diz qual credencial falta. As regras de nova tentativa valem normalmente.
- A troca vale em `headers` e `body`; no endereço (`url`) não.
- O valor entra no corpo como está: dentro de um JSON, um valor com aspas ou barras quebraria o JSON. Tokens comuns não têm esses caracteres.

### O que o destino recebe

- A requisição cadastrada, mais três headers: `X-Edge-Send-Id`, `X-Edge-Send-Run` (o número da execução, a partir de 0) e `X-Edge-Send-Attempt` (a tentativa, a partir de 1).
- **Entrega ao menos uma vez**: em casos raros a mesma tentativa pode chegar duas vezes. Use esses três headers para reconhecer a repetição.
- **Sucesso** é qualquer resposta 2xx. Outro status, erro de rede ou tempo esgotado conta como falha. Um redirecionamento (3xx) não é seguido e conta como falha.
- O `on_failure_url` recebe `{"id", "attempts", "last_status_code", "failed_at"}`, uma vez por execução que falhou. Se ele próprio falhar, não há nova tentativa.

### Estados

`agendado`, `executando`, `concluido`, `falho` e `pausado`. Um recorrente fica `agendado` entre as execuções; `falho` só existe para disparo único.

## API

Todas as rotas exigem `Authorization: Bearer cht_…`. Ler pede `readAll`; o resto pede `writeAll`. Datas entram e saem em Unix, em segundos. Todo erro tem o formato `{"error": {"code": "…", "message": "…", "fields": {…}}}`: decida pelo `code`; `fields`, quando vem, diz o que há de errado em cada campo.

| Rota | Ação |
|---|---|
| `POST /sends` | Cadastra. 201, ou 409 se o `id` já existe |
| `GET /sends?q=&status=&recurring=&limit=&cursor=` | Lista, do mais novo para o mais antigo |
| `GET /sends/:id` | Detalhe (headers mascarados) |
| `PATCH /sends/:id` | Edita. Só em `agendado` ou `pausado` |
| `DELETE /sends/:id` | Remove o disparo, o agendamento e o histórico |
| `POST /sends/:id/pause` | Remove o agendamento; estado `pausado` |
| `POST /sends/:id/resume` | Reagenda para o próximo horário futuro |
| `GET /sends/:id/executions?limit=&cursor=` | As tentativas dos últimos 30 dias, da mais nova para a mais antiga |
| `GET /credentials` | Os nomes das credenciais, quem alterou e quando. Nunca os valores |
| `PUT /credentials/:name` | Cria a credencial ou troca o valor: `{"value": "…"}` (uma linha, até 8 KB) |
| `DELETE /credentials/:name` | Exclui a credencial |
| `GET /me` | Quem está chamando e o que pode |

- **Busca** (`q`): um trecho do `id`, do endereço ou do comentário, com 3 letras ou mais (`q=envio` encontra `app-de-envio.com.br`). Com 1 ou 2 letras, encontra os ids que começam com elas.
- **Filtros**: `status` é um dos estados; `recurring` é `true` ou `false`.
- **Paginação**: `limit` de 1 a 200 (padrão 50). Quando há mais, a resposta traz `next_cursor`: mande-o em `cursor` para a página seguinte. Não há total nem "ir para a página N", de propósito: contar ou pular milhões de linhas é o que deixaria a lista lenta.
- **Editar** (`PATCH`): mande só o que muda. Mandar `time` ou `recurrence` recomeça a agenda do zero; sem eles, o disparo continua esperando a execução que já esperava. Em `headers`, o objeto enviado substitui o anterior; para manter um valor guardado sem digitá-lo de novo, mande `"********"` nele.
- Cada tentativa do histórico tem `send_id`, `run`, `attempt`, `scheduled_at`, `started_at`, `duration_ms`, `status_code`, `error` e `response_body` (os primeiros 4 KB da resposta).

## Retenção

- O histórico guarda 30 dias de tentativas.
- Um disparo em estado final (`concluido` ou `falho`) apaga a si mesmo, com o histórico, 30 dias depois de terminar.
- Recorrentes ativos e disparos pausados nunca são apagados sozinhos; só o histórico deles expira.

## A tela

A página inicial é o painel: a lista com busca e filtros, as credenciais, o formulário de cadastro e edição (com as mesmas regras da API; a data é digitada no fuso do navegador) e a página de cada disparo, com pausar, retomar, editar, excluir e o histórico. Quem só tem `readAll` vê tudo e não altera nada.

## Marca

O nome, as cores, os logotipos e o ícone ficam em `sandbox/public/label/`, e só ali. Para usar a sua marca, troque os arquivos dessa pasta; nenhum código muda. A marca que vem no repositório é da Moljud e não é coberta pela licença MIT: veja [LICENSE-BRAND.md](../LICENSE-BRAND.md).

## Atualizar

```bash
npm run update
```

Traz a versão mais nova do Edge Send e mantém a sua marca (`sandbox/public/label/`) e o que estiver listado em `package.json` → `edge-send.keep`. O resto é substituído. Mostra o que vai mudar e pede confirmação; exige o repositório sem alterações pendentes. Para trazer só o motor Redoma mais novo, use `npm run update-redoma`.

## Como funciona por dentro

- **Um banco por disparo** é a fonte da verdade: guarda a requisição inteira (headers e corpo), o estado e o histórico. Na Cloudflare cada banco é um Durable Object.
- **Um alarm por disparo** (`deps.alarms` do Redoma, sobre os alarms de Durable Objects) é a próxima coisa que ele tem a fazer: uma tentativa ou, depois de terminado, a própria exclusão.
- **O índice** é um banco só, com uma linha por disparo para a lista e os filtros, e a busca por trecho (FTS5 com tokenizer `trigram`). Ele nunca recebe headers nem corpo.
- A cada mudança o disparo grava primeiro o próprio banco e depois o índice. Se o índice falhar, o disparo segue correto e o índice é atualizado na próxima vez que ele acordar.

## Decisões e limites

- **Se o Chancela estiver fora do ar, ninguém entra e a API responde 503.** Os disparos já cadastrados continuam saindo: eles não dependem do Chancela.
- **O histórico fica no banco de cada disparo**, não em uma tabela única. Assim um recorrente de alta frequência não ocupa o espaço dos outros, e não existe rotina diária de limpeza: as linhas com mais de 30 dias são apagadas quando o disparo grava a tentativa seguinte.
- **O índice é um banco de até 10 GB.** Cabem alguns milhões de disparos ao mesmo tempo (os finalizados saem em 30 dias). Passando disso, o índice precisa ser dividido em vários bancos.
- A proteção contra destinos internos olha o endereço escrito. Um nome público que aponte para um IP interno não é detectado; na Cloudflare isso não alcança rede nenhuma sua.
- O `response_body` do histórico é o que o destino respondeu. Se o destino devolver na resposta um token que recebeu, ele aparece ali para quem tem acesso de leitura.
- As credenciais ficam em um banco do próprio sistema, sem criptografia própria além da que a Cloudflare aplica ao armazenamento.
- Pausar ou excluir enquanto uma requisição está em andamento não a interrompe: ela termina, o resultado vai para o histórico, e nada mais é agendado.
- Fora do escopo desta versão: recorrência por expressão cron ou por fuso horário ("todo dia útil", "dia 5 de cada mês") e separação dos disparos por dono.

## Onde está cada coisa

`main.ts` liga tudo. `validate.ts` é o contrato do disparo. `store.ts` é onde ele mora (o banco de cada disparo e o índice). `runner.ts` é o que acontece quando o alarm toca: enviar, tentar de novo, repetir. `routes.ts` é a API dos disparos e `credentials.ts` a das credenciais, com a troca de `{{NOME}}`. `chancela.ts` é o único arquivo que fala com o Chancela e `auth.ts` descobre quem faz cada requisição. `label.ts` lê a marca de `public/label/`. `pages.ts` serve as páginas, e `public/assets/` tem o script e o estilo do painel. `app.test.ts` são os testes.
