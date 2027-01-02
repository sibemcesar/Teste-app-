# Previsões (automático, no GitHub)

Previsões de futebol que se atualizam sozinhas, sem servidor.

- `index.html`: o site (separadores Hoje / Anteriores, estilo escuro). Lê os dados de `data/`.
- `data/AAAA-MM-DD.json`: previsões de cada dia. São geradas e guardadas automaticamente.
- `scripts/gerar.js`: gera os ficheiros de `data/` com os dados da Sportmonks.
- `lib/engine.js`: o modelo (Poisson sobre golos recentes, em duas partes). Calcula cerca de 70 probabilidades por jogo: 1X2, dupla hipótese, empate anula aposta, total de golos (0,5 a 4,5), golos de cada equipa, ambas marcam, vitória sem sofrer, margem de vitória, número exato de golos, par/ímpar, resultados exatos mais prováveis, 1.ª parte, parte com mais golos e HT/FT. Todas saem da mesma distribuição, por isso são coerentes entre si.
- `lib/day.js`: pede à Sportmonks os jogos do dia e o histórico das equipas.
- `.github/workflows/previsoes.yml` (na raiz do repositório): corre o gerador de 30 em 30 minutos.
- `api/previsoes.js`: opcional, só se quiseres usar a Vercel em vez do GitHub.

## Fonte de dados (escolhe uma)

O gerador usa, por esta ordem, a primeira que tiver segredo: **TheStatsAPI** (`STATSAPI_KEY`), **football-data.org** (`FOOTBALLDATA_TOKEN`) ou **Sportmonks** (`SPORTMONKS_API_TOKEN`).

**TheStatsAPI:** chave enviada como `Authorization: Bearer`. Só vão para o site as competições da lista `DEFAULT_COMPS` em `lib/providers/statsapi.js` (as grandes ligas europeias, Brasileirão, MLS, Liga MX, Saudi Pro League, Liga Portugal, taças, competições continentais como Champions, Europa League, Libertadores e CAF, e seleções). Cada item é `[=][PAÍS:]nome`: `=` quer dizer nome exato, e o país evita apanhar ligas com o mesmo nome. `STATS_COMPETITIONS` (separado por vírgulas) substitui a lista; `*` = todas. Máximo de `STATS_MAX_MATCHES` jogos por dia (100). Jogos com previsão já registada não gastam pedidos de histórico, e jogos terminados já guardados não repetem o pedido do intervalo. Isto mantém o consumo baixo face à quota mensal. O Girabola não existe nesta API.

**football-data.org (recomendada):** plano grátis com 10 pedidos por minuto, sem limite diário. Faz 1 pedido por competição por execução (a época inteira), e inclui estas competições: Premier League, Championship, Bundesliga, Serie A, La Liga, Ligue 1, Eredivisie, Primeira Liga, Brasileirão Série A e Champions League. Não tem a National League inglesa nem a Serie B italiana.
1. Regista-te em https://www.football-data.org/client/register e copia o token que chega por email.
2. No GitHub, no mesmo sítio onde puseste a chave da Sportmonks (Settings > Secrets and variables > Actions, ou dentro do ambiente `SPORTMONKS_API_TOKEN`), cria o segredo `FOOTBALLDATA_TOKEN` com o token.
3. Corre o workflow (Actions > Atualizar previsões > Run workflow). No registo da execução aparece "Fonte de dados: football-data.org".
4. Se quiseres outras competições do teu plano, define a variável `FD_COMPETITIONS` (códigos separados por vírgula, por exemplo `PL,SA,PD`) no passo "Gerar previsões" do workflow. Competições que o plano não permite são ignoradas com um aviso.

Os dados de cada jogo passam a vir da fonte nova. Os dias já fechados que foram gerados com a Sportmonks ficam como estão.

## Como funciona

1. O workflow corre de 30 em 30 minutos com o segredo `SPORTMONKS_API_TOKEN`.
2. Para hoje e os 7 dias anteriores, calcula as previsões e grava os ficheiros em `previsoes/data/`.
3. **Uma previsão já registada nunca é recalculada.** Só se atualizam o resultado e os acertos. Por isso o separador "Anteriores" é um registo verdadeiro: as dicas marcadas "registada antes do jogo" foram guardadas antes do apito.
4. A página lê os ficheiros diretamente do repositório. Não precisa de servidor nem de chave.

## Configurar (uma vez)

1. No repositório, vai a **Settings > Secrets and variables > Actions > Repository secrets > New repository secret**.
   Nome: `SPORTMONKS_API_TOKEN`. Valor: a tua chave da Sportmonks.
   (Neste projeto o segredo está num *Environment* chamado `SPORTMONKS_API_TOKEN` e o workflow já declara `environment: SPORTMONKS_API_TOKEN`, por isso também funciona assim. Se o ambiente tiver revisores obrigatórios, cada execução fica à espera de aprovação.)
2. Vai a **Actions > Atualizar previsões > Run workflow** para correr a primeira vez. Depois corre sozinho.
3. Confirma que apareceram ficheiros em `previsoes/data/`.
4. Em **Settings > Actions > General > Workflow permissions**, confirma "Read and write permissions".

Para ver só o visual, abre a página com `?demo=1` no fim do endereço (dados fictícios).

## O que verificar no primeiro teste real

Escrevi a integração a partir da documentação da Sportmonks, mas só a testei com respostas simuladas.

- Que as ligas que queres (National League, Serie B) estão no teu plano. No plano grátis só entram 2 ligas.
- Que a API devolve `participants`, `scores` e `state`. Se algum nome for diferente, ajusta `goalsFrom` em `lib/engine.js`.
- Se o workflow falhar, abre o registo da execução em Actions: a mensagem de erro diz o que foi.

## Estatísticas dos jogos (xG) e "ambas marcam"

Com a TheStatsAPI, o modelo mistura o **xG da época** de cada equipa (golos esperados a favor e sofridos por jogo, 1 pedido por equipa, em cache 24 h em `data/xg-equipas.json`) com os golos recentes. O peso é `xgWeight` (0,5), reduzido quando há poucos jogos com xG; com menos de 4 jogos o xG é ignorado. O cartão mostra o xG usado.

O modelo exagerava "ambas marcam". A aprendizagem mede a diferença entre o previsto e o que aconteceu (teste z, ≥ 100 jogos) e aplica uma correção em logit (`bttsShift`) a toda a distribuição, por isso o construtor de aposta fica coerente.

Previsões de jogos que **ainda não começaram** são recalculadas quando o modelo muda (`REV` em `lib/engine.js`), mas ficam sempre congeladas a partir do apito.

## Escanteios e cartões

Com a TheStatsAPI, cada jogo por acontecer ganha mercados de **escanteios** (total, de cada equipa, quem tem mais) e de **cartões** (amarelos + vermelhos: total, de cada equipa, quem leva mais). O modelo usa os últimos jogos de cada equipa (precisa de pelo menos 3 com estatísticas) e uma distribuição binomial negativa, que varia mais do que a Poisson. Depois do jogo, os acertos são avaliados com os valores reais.

As estatísticas de cada jogo terminado custam 1 pedido e ficam em cache permanente em `data/stats-jogos.json`; por isso o gasto de pedidos é alto só nas primeiras execuções (`STATS_BUDGET`, 400 por execução) e depois baixo. O registo da execução mostra a quota mensal restante. Escanteios e cartões são tratados como independentes dos golos no construtor de aposta, o que é uma aproximação.

## Construtor de aposta

Em cada jogo por acontecer há o botão "Construtor de aposta". Escolhes seleções de vários mercados e o site calcula a probabilidade de acontecerem todas no mesmo jogo, com a mesma distribuição de golos do modelo (o site carrega `lib/engine.js` e recria-a a partir do xG guardado). Por isso respeita as ligações entre mercados, ao contrário de multiplicar probabilidades. Também sugere combinações por nível de risco (mais segura, equilibrada, mais arriscada), com quase todos os mercados (golos de cada equipa, vitória sem sofrer, margem, 1.ª parte…): só seleções que se reforçam entre si e sem redundâncias. A odd é "justa", não a da casa.

## Aprendizagem (fase 2)

`lib/learn.js` ajusta sozinho, a cada execução, os valores que antes eram fixos: vantagem de jogar em casa e fora, peso da forma recente, parte dos golos na 1.ª parte e média de golos (global e por liga). O resultado fica em `data/modelo.json` e o painel "Desempenho" mostra o estado.

Regras de segurança:
- só aprende com pelo menos 150 jogos terminados (`LEARN_MIN_GAMES` para mudar);
- cada valor é puxado para o valor por defeito quando há poucos dados e fica dentro de limites;
- validação: ajusta nos 70% de jogos mais antigos e testa nos 30% mais recentes. Os parâmetros só são adotados se previrem melhor do que os atuais, com ganho maior do que 2 erros-padrão (para não confundir sorte com melhoria);
- previsões já registadas nunca mudam: os parâmetros novos só valem para jogos novos. Cada previsão guarda `pv` (versão dos parâmetros) e `base` (forma bruta), que servem para o treino seguinte.

Não corrige tudo: só afina médias de golos. Se o modelo for otimista por causa de empates ou de golos que não são independentes, isso não se resolve aqui.

## Limites do modelo (para seres honesto com os utilizadores)

- É estatística simples: não sabe de lesões, suspensões, motivação, meteorologia nem treinadores.
- Os mercados da 1.ª parte e o HT/FT usam uma divisão fixa (45% dos golos na 1.ª parte), não a forma real de cada equipa. São os menos fiáveis.
- A "odd justa" é 1 / probabilidade do modelo. Só há valor se a casa pagar mais do que isso, e o modelo pode estar errado.
- Mostra sempre a taxa de acertos real, incluindo as falhas. Não prometas "100% certo".

## Força das equipas e Dixon-Coles
- **Ratings por adversário** (`teamRatings` / `adjustForm` em `lib/engine.js`): com os históricos já carregados na execução, calcula-se um rating de ataque e de defesa de cada equipa (encolhido para 1 com poucos jogos). Os golos de cada jogo recente são ajustados pela qualidade do adversário antes de entrarem na forma (marcar a uma defesa fraca vale menos). `adjStrength` = 0 desliga.
- **Dixon-Coles** (`dcRho`): corrige a probabilidade de 0-0, 1-0, 0-1 e 1-1. Fica em 0 até o modelo provar com os resultados reais (≥ 150 jogos, ganho > 2 erros-padrão) que um valor negativo ajuda; aí passa a usá-lo e regista-o em `data/modelo.json` (`dc`).
- `REV` subiu para 5: os jogos por acontecer são recalculados na próxima execução.

## Calibração e mais histórico
- **Calibração das chances** (`calAdj` em `index.html`): usa as faixas de `data/desempenho.json`. Só corrige uma faixa de probabilidade quando a amostra é grande (≥ 300) e o desvio é claro (|z| ≥ 3), por isso com o modelo bem calibrado quase nada muda. O Modo seguro é mais conservador: usa sempre o mais baixo entre a chance do modelo e a taxa real da faixa.

**Modo seguro:** só mercados de golos e resultado, sem os "mais de 0,5" (quase sempre acertam mas pagam cerca de 1,06) e com chance calibrada até 90% (`SAFE_CAP`). Nos 636 jogos terminados: previsto 86%, real 86%, odd justa média 1,17.
- **Preenchimento de dias antigos** (`BACKFILL_DAYS`, por defeito 30, e `BACKFILL_PER_RUN`, por defeito 2): cada execução acrescenta até 2 dias para trás, além dos 7 normais, para o modelo ter mais jogos terminados para aprender. São previsões calculadas depois dos jogos (sem espreitar o resultado, e sem xG da época) e não contam como "antes do jogo". `BACKFILL_DAYS=0` desliga.

## Proteção da quota da API
- `MAX_REQUESTS` (2000 por defeito): teto duro de pedidos por execução; ao atingi-lo a execução pára de pedir.
- O preenchimento de dias antigos só corre se sobrarem pelo menos `BACKFILL_MIN_QUOTA` pedidos no mês (50 000) e gasta no máximo `BACKFILL_MAX_REQUESTS` (600) por execução.
- Com menos de 10% da quota mensal, só se atualizam hoje, amanhã e depois de amanhã.
- Cada execução regista no log quantos pedidos fez e quantos restam no mês.

## Escanteios e cartões que aprendem
- Cada previsão guarda as bases brutas (`cb`) de escanteios e cartões. Com ≥ 150 jogos terminados com estatísticas (`LEARN_MIN_COUNT`), `lib/learn.js` ajusta, para cada um: o peso da forma recente, a vantagem de casa/fora e a dispersão (binomial negativa).
- Só adota o ajuste se previr melhor, em jogos que não viu, do que os valores atuais (ganho > 0,002 e > 2 erros-padrão). Os valores ficam em `data/modelo.json` (`params.counts`) e aparecem na caixa "Aprendizagem do modelo".
- `REV` subiu para 6: os jogos por acontecer são recalculados para passarem a guardar as bases.

## Odds das casas de apostas
- Para cada jogo por acontecer (e só com a quota mensal acima de 30%), o gerador pede `/football/matches/{id}/odds` (Pinnacle de preferência, senão Bet365) e guarda no jogo `odds: { bk, m: { "1x2:1": 1.95, ... } }`: 1X2, mais/menos golos, ambas marcam, dupla hipótese e escanteios.
- Cache em `data/odds-jogos.json` (`ODDS_TTL_HOURS`, 6 por defeito); `ODDS_BUDGET` (60 por defeito) limita os pedidos de odds por execução.
- No app, a odd da casa aparece junto da odd justa; a verde quando chance do modelo × odd da casa ≥ 1,05. Não altera as previsões: serve para comparar. Uma diferença grande costuma ser erro do modelo (as casas sabem de lesões e escalações).

## Classificações
- Para cada liga com jogos por acontecer, o gerador pede `/football/competitions/{id}/seasons/{season}/standings` (cache de 12 h, `STANDINGS_BUDGET` = 40 pedidos por execução, só com a quota mensal acima de 30%) e guarda em `data/classificacoes.json`.
- No app, cada liga tem o botão "Classificação" (J, V, E, D, saldo de golos, pontos), com as equipas que jogam nesse dia destacadas. Taças sem tabela mostram "indisponível".

## Árbitro e cartões
- Para cada jogo por acontecer o gerador pede `/football/matches/{id}/referee` (cache em `data/arbitros.json`: 12 h se há árbitro, 3 h se ainda não foi nomeado; `REFEREE_BUDGET` = 60 pedidos por execução; só com a quota acima de 30%). O árbitro aparece no cartão do jogo, com a média de cartões por jogo da carreira.
- Quando o árbitro é nomeado depois da previsão, o jogo (que ainda não começou) é recalculado uma vez.
- No modelo dos cartões, `refW` mistura a média do árbitro (encolhida com poucos jogos) com o esperado das equipas. Fica a 0 até a aprendizagem provar, em jogos que não viu, que ajuda (precisa de ≥ 100 jogos com árbitro e ganho > 2 erros-padrão).

## Lesões, suspensões e onze confirmado
- Para jogos que começam nas próximas 36 h, o gerador lê o plantel de cada equipa (`/teams/{id}/players`, valor de mercado; cache 7 dias), as lesões e suspensões atuais (`/teams/{id}/injuries-suspensions`; cache 12 h) e, a menos de 100 minutos do jogo, o onze confirmado (`/matches/{id}/lineups`). Tudo em `data/contexto.json`. Orçamentos por execução: `SQUAD_BUDGET` 60, `INJURY_BUDGET` 80, `LINEUP_BUDGET` 30; só com a quota mensal acima de 30%.
- A importância de cada jogador é medida pelo valor de mercado dentro dos 14 mais valiosos do plantel: a fatia que falta no ataque (avançados e médios) e na defesa (defesas e guarda-redes). Com o onze confirmado, conta quem dos 14 mais valiosos não está no onze.
- No modelo (`absAtt`, `absDef`, em `engine.applyAbs`): ataque que falta reduz os golos esperados da equipa; defesa que falta aumenta os do adversário. Os pesos ficam em 0 até a aprendizagem (≥ 150 jogos com ausências, ganho > 2 erros-padrão) provar que ajuda. Cada previsão guarda as ausências (`ab`) e as médias antes delas (`ab.l0`).
- O jogo por acontecer é recalculado quando a lista de ausentes muda ou quando o onze é confirmado. No cartão aparece quem falta.
- Limite: só ligas com valor de mercado no plantel têm efeito; sem esses dados nada muda.

## Gasto de pedidos (resumo e limites atuais)
Estimativa em regime normal: cerca de 40 000 pedidos por mês (limite do plano: 100 000). Por função:
- **Essencial** (sempre): lista de jogos, histórico das equipas, xG (cache 3 dias), escanteios/cartões dos jogos (cache permanente).
- **Opcional** (só com a quota mensal acima de 40%): odds (≤ 50/execução, cache 8 h, só jogos nas próximas 24 h), árbitro (≤ 40, cache 24 h, próximas 24 h), lesões/suspensões (≤ 60, cache 24 h, próximas 24 h), plantéis (≤ 40, cache 7 dias), classificações (≤ 40, cache 24 h).
- **Onze confirmado:** ligado (`LINEUPS=0` desliga; ≤ 40 pedidos por execução). Só pede nos 100 minutos antes do jogo; cada onze confirmado custa 1 pedido (+ o recálculo da previsão). Precisa de execuções frequentes: o GitHub tem corrido a Action de 6 em 6 a 8 horas, por isso o `cron` usa minutos fora de hora (17 e 47). Para execuções fiáveis de 30 em 30 minutos é preciso um disparador externo (ex.: cron-job.org a chamar `workflow_dispatch`).
- **Preenchimento de dias antigos:** 21 dias, 2 por execução, ≤ 400 pedidos por execução e só com mais de 50 000 pedidos sobrando.
- **Teto por execução:** `MAX_REQUESTS` = 1200.

## Favoritos e partilha
- **Favoritos:** a estrela ao lado de cada liga e de cada equipa guarda-a no telemóvel (`localStorage`, chave `prev_fav`). Os jogos das equipas favoritas aparecem num grupo "⭐ Os meus jogos" no topo; as ligas favoritas ficam primeiro.
- **Partilhar:** o botão "Partilhar" de cada jogo por acontecer abre a folha de partilha do telemóvel (WhatsApp incluído) com o jogo, a hora, a dica, as chances 1X2 e o aviso de que não há garantias; sem folha de partilha, abre o WhatsApp Web.

## Topo da página (telemóvel)
A barra dos dias fica fixa ao rolar. A pesquisa ocupa uma só linha com o botão **Filtros**, que abre o painel com o filtro por horas e o Modo seguro; o botão mostra quantos filtros estão ativos e, com o painel fechado, uma linha resume quais.

## Boletim
Em cada jogo, **+ Boletim** junta a dica principal (ou a do Modo seguro) ao boletim; no Construtor de aposta, **Adicionar ao boletim** junta a combinação montada. Fica uma escolha por jogo. A barra fixa em baixo mostra a chance de acertar tudo (produto das chances, porque jogos diferentes são independentes) e a odd justa, e permite remover, copiar, partilhar (WhatsApp) e limpar. Guarda-se no telemóvel (`prev_slip`) e os jogos já começados são descartados.

## Ajuda e boas-vindas
O botão **?** no topo abre uma folha com o significado de cada termo (chance, odd justa, odd da casa e valor, confiança, Modo seguro, boletim, mercados, ✓/✗). Tocar na chance, na odd ou na etiqueta de confiança de um jogo abre a mesma folha já no termo certo. Na primeira visita aparece uma mensagem curta de boas-vindas (guardada em `prev_wel`).

## Resumo do dia
No separador de hoje aparece "Hoje: X de Y dicas certas" (só dicas registadas antes do jogo) e quantos jogos ainda faltam; nos dias passados mantém-se o resumo anterior. Cada jogo terminado mostra ✔ acertou / ✖ falhou.

## Construtor de aposta: mais mercados e sugestões variadas
Novos mercados: **2.ª parte** (total de golos, quem ganha a 2.ª parte), ambas marcam por parte e equipa que marca nas duas partes. O construtor passou a usar todos os mercados do motor, também nos jogos antigos. As sugestões já não repetem sempre as mesmas: a escolha castiga famílias e seleções já usadas, e há grupos próprios ("Com a 2.ª parte", "Com a 1.ª parte", "Golos de cada equipa", "Escanteios e cartões") além dos três níveis de risco, agora com mais linhas (por exemplo 0,5 a 4,5 golos) e mercados como golos pares/ímpares e número exato de golos.

## Previsão ligada às odds da casa
Quando há odds (Pinnacle, jogos nas próximas 24 h), `marketGoals` tira a margem da casa e calcula os golos esperados que melhor explicam o 1X2, as linhas de mais/menos golos e ambas marcam. A previsão mistura (média geométrica) os golos do modelo com estes, com o peso `mktWeight` (0,6). Todos os mercados, o Construtor e o Boletim passam a partir da mesma distribuição, por isso deixam de contradizer a casa (por exemplo, pedir "menos de 2,5" quando a casa paga muito por isso). Se as odds mudarem de forma relevante, a previsão é recalculada antes do jogo (`mk.sig`). Num teste com os 54 jogos terminados que tinham odds, a mistura baixou o erro do 1X2 e de ambas marcam e ficou igual nas linhas de golos; é uma amostra pequena e cresce com o tempo.

A **dica principal** deixou de escolher só entre 1X2, ambas marcam e mais/menos de 2,5: considera também dupla hipótese, linhas 1,5/3,5/4,5 e golos de cada equipa, e fica com a mais provável **abaixo de 72%** (acima disso é quase sempre óbvia e paga pouco). Nos 170 jogos guardados, a regra antiga dava 75% das dicas em "golos"; a nova distribui-se por 5 famílias de mercados e acerta no nível que anuncia (probabilidade média 69%, acertos 65%).

## Filtro por cor da confiança
Em **Filtros**, os botões Verde, Amarelo e Vermelho (confiança alta, média e baixa da dica; com o Modo seguro ligado conta a dica do Modo seguro) escondem ou mostram jogos em todas as ligas. Estão todos ligados por padrão e fica sempre pelo menos um ligado.

Cada liga com 2 ou mais jogos tem também a sua própria fila de cores (círculos verde, amarelo e vermelho com o número de jogos de cada cor), para esconder ou mostrar jogos só nessa liga. Conta junto com o filtro geral de Filtros e fica sempre pelo menos uma cor ligada.

## Animações e carregamento
Os cartões, o resumo e as ligas entram com um deslize suave ao mudar de dia, as barras de probabilidade crescem, e painéis (Filtros, ajuda, boletim, detalhes) abrem com transição. Os botões têm resposta ao toque. Ao tocar num botão que demora (dias, filtro de horas, Desempenho, Modo seguro), aparece logo um **spinner no próprio botão**, uma barra fina de progresso no topo e cartões de espera; o construtor de aposta e a classificação mostram "A calcular…/A carregar…". Quem tem "reduzir animações" ativo no telemóvel não vê os movimentos (os spinners ficam).

## Área "Grandes"
O botão **Grandes** (no topo) mistura as ligas e mostra, para os próximos 3 dias, os jogos de equipas **grandes em boa fase**: plantel de valor alto (soma dos 14 jogadores mais valiosos, em M€; três níveis: ≥600, ≥300 e ≥150) e pelo menos 3 vitórias nos últimos 5 jogos. A escolha é a vitória dessa equipa ou, se a vitória tiver menos de 55%, "ela ou empate"; só entra com chance ≥ 60%. A lista vem ordenada da mais segura para a menos. O botão **−/+** escolhe quantos jogos (de 1 a 30) e mostra a chance de acertar todos (produto das chances) e a odd justa; **Adicionar os N melhores ao boletim** junta-os ao boletim. O valor das equipas (`value` em cada jogo) é preenchido pelo gerador completo (1 pedido por equipa, guardado 7 dias; o orçamento de plantéis passou a 80 por execução); a execução leve não faz pedidos novos.

## Troca automática de fonte de dados

A ordem de preferência é TheStatsAPI → football-data.org → Sportmonks (só se o respetivo segredo existir). Se a fonte recusar a chave (subscrição acabada, chave revogada: erro 401 ou 403 `KEY_REVOKED`), a app passa sozinha à seguinte e regista `Fonte usada:` no log; cada ficheiro de dia guarda `fonte`.
Ao mudar de fonte, os ids e os nomes das equipas diferem: `lib/same.js` reconhece o mesmo jogo (hora ±5 min + nomes parecidos) e mantém o id e a previsão já registada. Jogos de ligas que a nova fonte não cobre ficam como estavam (terminados ou futuros).
Com o football-data.org há só 10 ligas e não há odds, onze inicial, lesões, árbitro, valor de plantel nem classificação (a área "Grandes" não recebe valores novos). Se a TheStatsAPI voltar a ter plano ativo, é usada de novo automaticamente.

### Classificação e melhores marcadores (football-data.org)
Quando a fonte é o football-data.org, cada execução completa (não a leve) atualiza, no máximo de 12 em 12 horas, a classificação (`data/classificacoes.json`) e os 20 melhores marcadores (`data/marcadores.json`) das 10 ligas, com chaves `fd_PL`, `fd_PD`, etc. (cerca de 20 pedidos, 6,5 s entre cada). No site, em cada liga, aparecem "Classificação" e "Melhores marcadores".

### Confrontos diretos (só recolha)
Nas execuções completas com football-data.org, para cada jogo futuro ainda sem registo (máx. 25 por execução) guarda-se o histórico entre as duas equipas em `data/h2h.json`. **Ainda não entra no modelo**: serve para, com algumas semanas de jogos terminados, medir se melhora o acerto antes de o ligar.

### Grandes sem valores de plantel
Como o football-data.org não dá valores de plantel, a área "Grandes" usa uma lista de equipas famosas por escalão (`BIG_TIERS` em `lib/engine.js`: ~900 muito grandes, ~400 grandes, ~200 médias). Se alguma equipa não for reconhecida, acrescenta-se o nome aí. Quando há valor real de plantel (TheStatsAPI), usa-se esse.

### Resultado de cada jogo da forma
Cada equipa guarda em `last` os seus últimos 5 jogos (data, adversário, casa/fora, resultado e intervalo). No site, tocar numa letra V/E/D da forma abre uma janela com esse resultado. Jogos antigos, gerados antes desta função, mostram as letras sem toque.

### Equipas que o modelo mais acerta
No Desempenho, a lista "Equipas que o modelo mais acerta" (e as 8 mais difíceis) usa o acerto da dica principal nos jogos de cada equipa, só com dicas registadas antes do jogo e equipas com 4 ou mais jogos.

### Jogos com muitos golos (caudas)
O modelo aprende `goalVar` (jogos com golos a mais ou a menos do que a Poisson) e `goalMul` (escala dos golos esperados) em `lib/learn.js` (`fitTail`). São ajustes pequenos, adotados quando o ganho nos golos reais passa 1 erro-padrão e reavaliados em cada execução. Com os dados de 13/12: `goalVar` ≈ 0,04 e `goalMul` ≈ 1,02, o que baixa o "menos de 3,5" de um jogo típico em cerca de 1,5 pontos.

### "Menos de 1,5" de uma equipa
Deixou de poder ser a dica principal (`PICK_RE`; REV 9): como dica principal acertou 55% contra 70% previsto (ta:u1.5, 22 jogos). Continua nas listas de mercados e no construtor de apostas.

### Quantos jogos passados usar (teste de 13/12)
`scripts/janela.js` (workflow manual "Teste de janela de jogos") compara, com a época inteira das 10 ligas (753 jogos avaliados), quantos jogos passados e que ritmo de esquecimento prevêem melhor os golos. Resultado: 6 jogos com decaimento 0,85 era o pior da zona boa; **16 jogos com decaimento 0,95** ganha +0,036 ± 0,007 por jogo (cerca de 5 erros-padrão), e acima de ~18 jogos o ganho estabiliza. Adotado: `FORM_N = 16`, `formDecay = 0.95`, REV 10. No ecrã continuam a aparecer os 5 últimos jogos.

### Barra de dias só com jogos
`gerar.js` escreve `data/dias.json` (nº de jogos de cada dia). O site mostra na barra o dia de hoje (sempre) e só os outros dias que têm jogos. Se o ficheiro não existir, mostra todos.

### Dia sem jogos
Quando um dia não tem jogos, o site mostra uma bola-avatar a flutuar (SVG próprio, animação desligada com "reduzir movimento") e o texto "Não há jogos hoje" (ou "neste dia").

### Construtor de aposta mais realista (16/12)
Teste com 550 jogos terminados (golos, sem escanteios/cartões): as probabilidades das sugestões estavam bem calibradas, mas os níveis "arriscada" (12–28%) e os grupos temáticos (a partir de 15%) acertavam só 1 em 6 ou 7. Agora só se sugerem combinações com chance ≥ 30%: "Mais segura" 62–88% (real ≈ 67%), "Equilibrada" 45–62% (≈ 52%), "Mais arriscada" 30–45% (≈ 36%); 2.ª parte, 1.ª parte, golos por equipa e escanteios/cartões, só a partir de 40% (≈ 43–46%).

### Jogo a decorrer

Nos jogos sem resultado final aparece, por cima do cartão, **A decorrer** (quando a API já diz que está a jogar; **Intervalo** se estiver parado), **A decorrer (estimado)** (pelo relógio: do início até 2 h 15 depois) ou **A aguardar resultado** (passou esse tempo e o resultado final ainda não chegou, até 8 h). Jogos adiados, cancelados ou suspensos não mostram nada. Junto ao aviso há o botão **Ver resultados**, que abre no navegador a pesquisa do Google com o nome das duas equipas (o Google mostra o placar ao vivo no topo). O aviso é redesenhado de minuto a minuto. Limite: no plano gratuito da football-data o estado chega com atraso e os dados só atualizam de hora em hora, por isso não há placar ao vivo.

### Tema

Botão **◐** no cabeçalho (ao lado do "?") alterna entre o tema atual (escuro) e o tema **Android 16** (estilo Material 3 Expressive, claro: tons suaves em camadas, cantos muito redondos, botões em pílula, texto maior). A escolha fica guardada no telemóvel (`localStorage`, chave `tema`) e é aplicada antes de a página desenhar, para não piscar. Todas as cores passam por variáveis CSS (`--sel`, `--pbar`, `--okfg`... em `:root`); o tema novo é `html[data-theme="a16"]`, que troca essas variáveis e acrescenta os cantos/tamanhos. Para mudar as cores do tema, basta editar esse bloco. A cor dinâmica do Android (que segue o papel de parede) não existe na web: usa-se uma cor fixa parecida.

### Resultado de cada modo por período

No separador **Desempenho**, a caixa "Resultado de cada modo" mostra, para Hoje, 7 dias, 30 dias ou Tudo, quantos jogos cada modo (seguro, total, arriscado) teria acertado, a chance prevista e o saldo (1 em cada jogo, odd justa do modelo). Há também um seletor de **dia** (só dias com jogos terminados). Tocar num modo abre a lista dos jogos com ✔/✖ (os 80 mais recentes). Vem de `data/modos.json`, que o gerador refaz a cada execução com `lib/modes.js`, o mesmo código que o site usa para escolher a dica de cada modo. Só entram jogos com previsão registada antes do início. Nota: a chance de cada escolha é corrigida com o histórico (o mesmo que contém esses jogos), por isso os números do passado são um pouco otimistas, sobretudo no modo arriscado.

### Os modos nos jogos terminados

Com Modo seguro, arriscado ou total ligado, os jogos já terminados mostram a opção que **esse modo** teria escolhido (com a previsão registada antes do jogo) e se entrou (✔/✖). No topo do dia aparece o resumo: quantas entraram e o saldo apostando 1 em cada jogo com a odd justa do modelo (as odds das casas costumam ser mais baixas, por isso é só uma indicação). Só contam os jogos com previsão registada antes do início.

### Modo total

Terceiro botão em Filtros, ao lado de Modo seguro e Modo arriscado (só um de cada vez). Usa **todos** os mercados (golos, partes, margem, intervalo/final, escanteios, cartões...), sem resultado exato, sem "empate anula" e sem os "mais de 0,5", com chance (calibrada) até 85%. Nunca repete a opção nem o mercado que o Modo seguro escolheria nesse jogo. Para dar variedade (sem isto saía quase sempre "2.ª parte menos de 2,5"), entre os mercados até 8 pontos abaixo do melhor escolhe um de forma estável por jogo (`TOTAL_BAND`). Teste nos jogos já terminados (637): previsto 79%, real 77%, odd justa média 1,26, com 12 mercados diferentes.

### Modo arriscado
Em Filtros, ao lado do "Modo seguro": cada jogo mostra a opção de qualquer mercado (golos, resultado, 1.ª/2.ª parte, margem, intervalo/final, escanteios, cartões; sem resultado exato nem "empate anula") com chance entre 30% e 45% (a maior dentro dessa faixa), odd justa de cerca de 2,2 a 3,3. Teste com 619 jogos: previsto 42%, real 40%, odd média 2,4. Liga um e desliga o outro. É uma odd alta por falhar mais: não é "valor" garantido, porque a app não tem as odds das casas.

### Aviso de jogo a decorrer (ajuste)
O aviso só aparece depois da hora marcada do jogo (nunca antes) e nunca no modo demonstração. Como a API gratuita atrasa os estados, passou a dizer "Deve estar a decorrer" e, passadas ~2 h 15, "Resultado por confirmar" (um jogo adiado ou atrasado pode ficar assim até a API o atualizar).

O tema "Android 16" mantém agora as cores do tema original (escuro); só muda a forma: cantos mais redondos, botões em pílula e letra maior.

### Layout Android 16 (botão ◐)
O tema agora muda o layout todo: barra de topo grande (título, data, ajuda e tema), barra de navegação em baixo (Jogos, Grandes, Desempenho) com indicador em pílula, dias e botões em formato de pílula, cartões de 28 px e folhas de baixo arredondadas. O boletim e os avisos ficam acima da barra. Animações com efeito de mola: entrada dos cartões em cascata, indicador da barra, dia selecionado, painel de filtros e folhas. Quem tem "reduzir movimento" no telemóvel fica sem animações. As cores são as do tema original.

Os cartões dos jogos também seguem o Android 16: hora numa pílula, escudos maiores, resultado em destaque numa pílula, a dica num contentor arredondado com um ponto de cor da confiança (verde, amarelo, vermelho), chance e odd em pílulas, barra 1X2 arredondada e as notas do jogo em pílulas.

No tema Android 16, o botão "Detalhes e todas as probabilidades" abre um ecrã inteiro: em cima o botão de voltar e "Casa vs Fora" com a hora, depois a barra 1X2 e todas as probabilidades. Fecha com a seta, com o botão voltar do telemóvel ou com Esc. No tema original continua a abrir no próprio cartão.

O "Construtor de aposta" também abre em ecrã inteiro no tema Android 16, com o mesmo cabeçalho (título, dia e hora, e as equipas). O construtor continua a ser o mesmo: ao fechar volta ao cartão com as seleções guardadas.

O conteúdo do ecrã de detalhes também segue o Android 16: cada mercado é um cartão arredondado com a chance numa pílula, a odd justa ao lado e a opção mais provável realçada; as notas e a forma das equipas vão em cartões próprios.

O construtor de aposta (no ecrã inteiro) também tem o estilo Android 16: sugestões em cartões com "Usar" preenchido, seleções em pílulas e o resultado da combinação num cartão grande.

Em "Grandes", no tema Android 16 cada jogo é um cartão com o número da posição, os escudos das duas equipas, a dica, a chance numa pílula e o botão do boletim em baixo. Tocar no cartão (fora do botão) abre o ecrã de detalhes desse jogo.

Em "Grandes" (Android 16), o escudo é só o da equipa da dica (em "Barça ou empate", o do Barça). O separador Desempenho também segue o Android 16: cartões arredondados, número grande em destaque, barras em pílula e percentagens em pílulas.

O aviso legal e a explicação do modelo saíram do fundo da página e passaram para o "?" (secção "Aviso importante", no fim da lista).

O aviso também aparece na caixa de boas-vindas, e o nome do desenvolvedor (Sibem César) aparece nela e no "?".

Os jogos terminados têm agora o botão "Detalhes" (ecrã inteiro no tema Android 16, dentro do cartão no original): mostra o resultado e todos os mercados, com a verde cada opção que aconteceu no jogo (✔) e ✖ nas que falharam.

Nos jogos terminados, o ecrã "Detalhes" tem dois botões na mesma linha: "Probabilidades" (mercados com os que entraram a verde) e "Construção" (as combinações que o construtor sugeriria para o jogo, a verde as que acertaram todas as seleções, com a contagem "x de y entraram").

### Dias passados mais rápidos
Os dias já terminados não mudam, por isso ficam guardados no telemóvel (6 horas) e na memória: só a primeira visita descarrega. Depois de mostrar um dia, o aplicativo vai buscar em segundo plano os dois dias anteriores e o seguinte (não o faz com a poupança de dados ligada). Enquanto carrega, aparecem cartões de espaço reservado com animação. Os dias de hoje e futuros carregam sempre do servidor, porque mudam.

As construções dos jogos terminados só são calculadas quando tocas em "Construção" dentro dos detalhes (com um "A calcular…" curto), e não ao abrir o dia.

`scripts/construcao.js` testa as construções sugeridas contra os jogos terminados (só previsões guardadas antes do jogo): compara a chance prevista com a real por faixa, por número de seleções e por mercado. Demora cerca de 4 minutos.

`scripts/detalhes_vies.js [janela] [encolhimento]` testa se olhar para os detalhes dos jogos passados de cada equipa (o que entrou e o que não, em relação ao previsto) melhora a previsão seguinte. Resultado (2027-01-02): não ajuda; com resíduos recentes das equipas a previsão piora ou fica igual.

### Dividir em grupos (Filtros)
Em Filtros, "Dividir em grupos": 2 a 2, 3 a 3, 4 a 4 ou 5 a 5. Os jogos do dia (com a dica do modo escolhido, ou a dica normal) são divididos em grupos do mesmo tamanho, equilibrados (cada grupo leva dicas mais fortes e mais fracas, por isso as chances dos grupos ficam parecidas). Cada grupo mostra a chance de acertar tudo e a odd justa, e tem o botão "+ Grupo ao boletim". Os jogos que sobram (dicas mais fracas) ficam de fora e são listados. Nos dias passados mostra quais grupos entraram (✔/✖). "Sem grupos" volta à lista normal.
