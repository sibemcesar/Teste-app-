'use strict';
// Gera data/AAAA-MM-DD.json (hoje, 2 dias à frente e 7 dias atrás). Corre no GitHub Actions com o segredo
// SPORTMONKS_API_TOKEN. Regra importante: uma previsão já registada (formato v2) nunca é recalculada.
// Só se atualizam o estado, o resultado e os acertos. Assim o histórico é um registo verdadeiro.
const fs = require('fs');
const path = require('path');
const E = require('../lib/engine');
const S = require('../lib/stats');
const L = require('../lib/learn');
const Modes = require('../lib/modes');
const { sameGame } = require('../lib/same');

const DATA = path.join(__dirname, '..', 'data');
const DAY = 86400000;
const iso = (ts) => new Date(ts).toISOString().slice(0, 10);

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { return null; }
}

// Junta o que veio da API com o que já estava guardado
let reverted = 0;
function merge(fresh, old) {
  const oldList = (old && old.matches) || [];
  const oldById = new Map(oldList.map((m) => [m.id, m]));
  const diffSource = !!old && (old.fonte || 'statsapi') !== fresh.fonte; // a fonte mudou: os ids e os nomes das equipas já não coincidem
  const used = new Set();
  const merged = fresh.matches.map((m) => {
    let o = oldById.get(m.id);
    if (!o && diffSource) { o = oldList.find((x) => !used.has(x.id) && sameGame(x, m)); if (o) m.id = o.id; } // mesmo jogo, outra fonte: mantém o id antigo
    if (o) used.add(o.id);
    if (o && o.finished && !m.finished && o.score) { reverted++; return o; } // um jogo terminado nunca volta a "por jogar" (a fonte grátis às vezes devolve estados antigos)
    if (!m.absent && o && o.absent && !m.finished) m.absent = o.absent;
    if (!m.referee && o && o.referee) m.referee = o.referee;
    if (!m.value && o && o.value && !m.finished) m.value = o.value;
    if (!m.odds && o && o.odds) m.odds = o.odds; // odds já guardadas (também as de fecho, depois do apito)
    const started = m.finished || Date.parse(m.startingAt) <= Date.parse(fresh.generatedAt);
    if (o && o.prediction && o.prediction.v === 2 && (!m.prediction || started)) {
      // previsão já registada: congelada (só se atualizam os acertos). Antes do apito, uma previsão nova (modelo mais recente) substitui a antiga.
      if (!m.extra && o.extra) m.extra = o.extra; // não perder estatísticas já guardadas
      m.prediction = E.rescore(o.prediction, E.toResult(m.score, m.ht, m.extra));
      m.home.form = o.home.form;
      m.away.form = o.away.form;
      if (o.home.last) m.home.last = o.home.last;
      if (o.away.last) m.away.last = o.away.last;
      m.preGame = !!o.preGame;
    } else {
      // primeira vez que vemos este jogo (ou formato antigo): só conta como "antes do jogo" se ainda não começou
      m.preGame = !!m.prediction && Date.parse(fresh.generatedAt) < Date.parse(m.startingAt);
    }
    return m;
  });
  if (diffSource) {
    // jogos de ligas que a nova fonte não cobre: guarda os já terminados (histórico) e os que ainda não começaram
    for (const o of oldList) if (!used.has(o.id) && (o.finished || Date.parse(o.startingAt) > Date.parse(fresh.generatedAt))) merged.push(o);
    merged.sort((a, b) => a.startingAt.localeCompare(b.startingAt));
  }
  if (reverted) { console.log('estado "terminado" mantido em', reverted, 'jogos (a fonte devolveu "por jogar")'); reverted = 0; }
  return merged;
}

const upToDate = (day) => day.matches.every((m) => !m.prediction || (m.prediction.v === 2 && (m.finished || m.prediction.rev === E.REV)));

async function main() {
  if (!process.env.STATSAPI_KEY && !process.env.FOOTBALLDATA_TOKEN && !process.env.SPORTMONKS_API_TOKEN) {
    console.error('Falta um segredo: STATSAPI_KEY (TheStatsAPI), FOOTBALLDATA_TOKEN (football-data.org) ou SPORTMONKS_API_TOKEN (Sportmonks).');
    process.exit(1);
  }
  console.log('Fonte de dados:', process.env.STATSAPI_KEY ? 'TheStatsAPI' : process.env.FOOTBALLDATA_TOKEN ? 'football-data.org' : 'Sportmonks');
  const { buildDay } = require('../lib/day');
  // cache do xG por equipa (evita pedidos repetidos à API entre execuções)
  const xgFile = path.join(DATA, 'xg-equipas.json');
  const prov = process.env.STATSAPI_KEY ? require('../lib/providers/statsapi') : null;
  const stFile = path.join(DATA, 'stats-jogos.json');
  const odFile = path.join(DATA, 'odds-jogos.json');
  const clFile = path.join(DATA, 'classificacoes.json'), arFile = path.join(DATA, 'arbitros.json'), ctxFile = path.join(DATA, 'contexto.json');
  if (prov) { prov.loadXgCache(readJson(xgFile)); prov.loadStatsCache(readJson(stFile)); if (prov.loadOddsCache) prov.loadOddsCache(readJson(odFile)); if (prov.loadStandingsCache) prov.loadStandingsCache(readJson(clFile)); if (prov.loadRefereeCache) prov.loadRefereeCache(readJson(arFile)); if (prov.loadCtxCache) prov.loadCtxCache(readJson(ctxFile)); }
  let srcUsed = '';
  const upcoming = [];
  const leaguesSeen = new Map(); // ligas com jogos por acontecer (hoje e seguintes): classificação
  // parâmetros aprendidos (se já houver e tiverem passado a validação)
  const modelFile = path.join(DATA, 'modelo.json');
  const prevModel = readJson(modelFile);
  if (prevModel && prevModel.status === 'ativo' && prevModel.params) {
    E.setParams({ ...prevModel.params, version: prevModel.version });
    console.log('Modelo: parâmetros aprendidos v' + prevModel.version + ' (' + prevModel.games + ' jogos)');
  } else {
    console.log('Modelo: parâmetros por defeito' + (prevModel ? ' (a aprender: ' + prevModel.games + '/' + prevModel.minGames + ' jogos)' : ''));
  }
  fs.mkdirSync(DATA, { recursive: true });
  const now = Date.now();
  let ok = 0, falhas = 0;

  // i negativo = dias futuros: amanhã (-1) e depois de amanhã (-2). i = 0 é hoje, 1..7 são os dias passados.
  // Mais para trás (8..7+BACKFILL_DAYS) preenche-se aos poucos, no máximo BACKFILL_PER_RUN dias por execução: mais jogos terminados
  // = mais dados para o modelo aprender. São previsões calculadas depois dos jogos (sem espreitar o resultado) e não contam como "antes do jogo".
  const backDays = process.env.BACKFILL_DAYS === undefined ? 21 : Number(process.env.BACKFILL_DAYS) || 0;
  const perRun = process.env.BACKFILL_PER_RUN === undefined ? 2 : Number(process.env.BACKFILL_PER_RUN) || 0;
  let filled = 0;
  // Proteção da quota mensal da API: o preenchimento só corre com a quota folgada e tem um teto de pedidos por execução;
  // com a quota quase no fim, só se atualizam hoje, amanhã e depois de amanhã.
  const backMaxReq = process.env.BACKFILL_MAX_REQUESTS === undefined ? 400 : Number(process.env.BACKFILL_MAX_REQUESTS) || 0;
  const backMinQuota = Number(process.env.BACKFILL_MIN_QUOTA) || 50000; // pedidos que têm de sobrar para se preencher
  const reqs = () => (prov && prov.requestsUsed ? prov.requestsUsed() : 0);
  const startReqs = reqs();
  let backStart = null;
  const LIGHT = process.env.MODO === 'resultados'; // execução leve: só ontem e hoje (marcadores, ✔/✖, resumo e desempenho)
  if (LIGHT) console.log('Modo leve: só resultados de ontem e de hoje.');
  for (let i = LIGHT ? 0 : -6; i <= (LIGHT ? 1 : 7 + backDays); i++) {
    const q = prov && prov.quotaInfo && prov.quotaInfo();
    if (q && q.limit && q.remaining < 0.1 * q.limit && i > 0) { if (i === 1) console.warn('Quota mensal quase no fim (' + q.remaining + '): só hoje e os dias seguintes.'); continue; }
    const date = iso(now - i * DAY);
    const file = path.join(DATA, date + '.json');
    const old = readJson(file);
    if (i >= 2 && old && upToDate(old)) { ok++; continue; } // dias fechados não se mexem (poupa pedidos à API)
    if (i > 7) { // preenchimento gradual; dias vazios ficam como estão
      if (filled >= perRun || (old && old.matches && old.matches.length === 0)) continue;
      if (!q || q.remaining < backMinQuota || (backStart !== null && reqs() - backStart >= backMaxReq)) continue; // quota desconhecida/baixa ou teto desta execução
      if (backStart === null) backStart = reqs();
      filled++;
    }
    try {
      const fresh = await buildDay(date, old);
      if (fresh.fonte !== srcUsed) { srcUsed = fresh.fonte; console.log('Fonte usada:', srcUsed); }
      fresh.matches = merge(fresh, old);
      if (i >= 0) for (const m of fresh.matches) if (!m.finished && Date.parse(m.startingAt) > Date.now()) upcoming.push({ id: m.id, startingAt: m.startingAt, home: m.home.name, away: m.away.name, league: m.league });
      if (i <= 0) for (const m of fresh.matches) if (!m.finished && m.leagueId && m.seasonId) leaguesSeen.set(m.leagueId, { sid: m.seasonId, name: m.league });
      if (old && JSON.stringify(old.matches) === JSON.stringify(fresh.matches)) {
        console.log(date, 'sem alterações');
      } else {
        fs.writeFileSync(file, JSON.stringify({ date, generatedAt: fresh.generatedAt, fonte: fresh.fonte, matches: fresh.matches }) + '\n');
        console.log(date, 'atualizado:', fresh.matches.length, 'jogos');
      }
      ok++;
    } catch (e) {
      falhas++;
      console.error(date, 'erro:', e.message);
    }
  }
  if (srcUsed === 'footballdata' && !LIGHT) { // classificação e melhores marcadores da fonte gratuita (cache 12 h)
    try {
      const fdp = require('../lib/providers/footballdata');
      const mkFile = path.join(DATA, 'marcadores.json');
      const r = await fdp.refreshTables(readJson(clFile), readJson(mkFile));
      try {
        const h2f = path.join(DATA, 'h2h.json');
        await new Promise((res) => setTimeout(res, 6500));
        const h = await fdp.collectH2h(readJson(h2f), upcoming.filter((u) => typeof u.id === 'number'), 25);
        if (h.changed) { fs.writeFileSync(h2f, JSON.stringify(h.cache) + '\n'); console.log('confrontos diretos recolhidos:', h.n, 'pedidos'); }
      } catch (e) { console.warn('confrontos diretos:', e.message); }
      if (r.changed) { fs.writeFileSync(clFile, JSON.stringify(r.stand) + '\n'); fs.writeFileSync(mkFile, JSON.stringify(r.scor) + '\n'); console.log('classificações e marcadores atualizados'); }
    } catch (e) { console.warn('classificações (football-data):', e.message); }
  }
  if (prov) {
    const sdump = prov.dumpStatsCache();
    if (sdump && JSON.stringify(sdump) !== JSON.stringify(readJson(stFile))) fs.writeFileSync(stFile, JSON.stringify(sdump) + '\n');
    if (prov.standings && !LIGHT && srcUsed === 'statsapi') {
      const q0 = prov.quotaInfo();
      if (!(q0 && q0.limit && q0.remaining < 0.4 * q0.limit)) {
        try { for (const [cid, v] of leaguesSeen) await prov.standings(cid, v.sid, v.name); } catch (e) { console.warn('classificações:', e.message); }
      }
      const cdump = prov.dumpStandingsCache();
      if (cdump && JSON.stringify(cdump) !== JSON.stringify(readJson(clFile))) fs.writeFileSync(clFile, JSON.stringify(cdump) + '\n');
    }
    const kdump = prov.dumpCtxCache && prov.dumpCtxCache();
    if (kdump && JSON.stringify(kdump) !== JSON.stringify(readJson(ctxFile))) fs.writeFileSync(ctxFile, JSON.stringify(kdump) + '\n');
    const adump = prov.dumpRefereeCache && prov.dumpRefereeCache();
    if (adump && JSON.stringify(adump) !== JSON.stringify(readJson(arFile))) fs.writeFileSync(arFile, JSON.stringify(adump) + '\n');
    const odump = prov.dumpOddsCache && prov.dumpOddsCache();
    if (odump && JSON.stringify(odump) !== JSON.stringify(readJson(odFile))) fs.writeFileSync(odFile, JSON.stringify(odump) + '\n');
    const q = prov.quotaInfo();
    console.log('Pedidos nesta execução: ' + (reqs() - startReqs));
    if (q) console.log('Quota mensal TheStatsAPI: restam ' + q.remaining + ' de ' + q.limit + ' pedidos');
    const dump = prov.dumpXgCache();
    if (dump) {
      const keep = Date.now() - 7 * 86400000; // esquece equipas que não aparecem há uma semana
      for (const k of Object.keys(dump)) if (dump[k].t < keep) delete dump[k];
      if (JSON.stringify(dump) !== JSON.stringify(readJson(xgFile))) fs.writeFileSync(xgFile, JSON.stringify(dump) + '\n');
    }
  }
  // estatísticas de desempenho (só se mudaram, para não criar commits à toa)
  try {
    const days = fs.readdirSync(DATA).filter((f) => /^\d{4}-\d\d-\d\d\.json$/.test(f)).map((f) => readJson(path.join(DATA, f))).filter(Boolean);
    const stats = S.compute(days);
    const file = path.join(DATA, 'desempenho.json');
    const prev = readJson(file);
    if (!prev || JSON.stringify({ ...prev, generatedAt: 0 }) !== JSON.stringify({ ...stats, generatedAt: 0 })) {
      fs.writeFileSync(file, JSON.stringify({ generatedAt: new Date().toISOString(), ...stats }) + '\n');
      console.log('desempenho atualizado:', stats.all.games, 'jogos analisados');
    }
  } catch (e) { console.error('desempenho: erro', e.message); }
  // o que cada modo (seguro, total, arriscado) teria escolhido nos jogos já terminados: alimenta o resumo por período no separador Desempenho
  try {
    const days = fs.readdirSync(DATA).filter((f) => /^\d{4}-\d\d-\d\d\.json$/.test(f)).sort().map((f) => readJson(path.join(DATA, f))).filter(Boolean);
    const bins = ((readJson(path.join(DATA, 'desempenho.json')) || {}).all || {}).bins || [];
    const rows = Modes.build(days, bins);
    const file = path.join(DATA, 'modos.json'), txt = JSON.stringify({ v: 1, rows }) + '\n';
    let old = ''; try { old = fs.readFileSync(file, 'utf8'); } catch (e) { /* ainda não existe */ }
    if (old !== txt) { fs.writeFileSync(file, txt); console.log('modos atualizados:', rows.length, 'jogos'); }
  } catch (e) { console.error('modos: erro', e.message); }
  // aprendizagem: reajusta o modelo se houver jogos suficientes e o ganho for confirmado em jogos não vistos
  try {
    const days = fs.readdirSync(DATA).filter((f) => /^\d{4}-\d\d-\d\d\.json$/.test(f)).map((f) => readJson(path.join(DATA, f))).filter(Boolean);
    const model = L.learn(days, prevModel);
    const strip = (m) => JSON.stringify({ ...(m || {}), trainedAt: 0 });
    if (strip(prevModel) !== strip(model)) {
      fs.writeFileSync(modelFile, JSON.stringify({ trainedAt: new Date().toISOString(), ...model }) + '\n');
      console.log('modelo atualizado:', model.status, '-', model.reason);
    }
  } catch (e) { console.error('aprendizagem: erro', e.message); }
  try { // índice dos dias com jogos (o site só mostra esses na barra de dias)
    const idx = {};
    for (const f of fs.readdirSync(DATA).filter((x) => /^\d{4}-\d\d-\d\d\.json$/.test(x)).sort()) { const d = readJson(path.join(DATA, f)); if (d) idx[f.slice(0, 10)] = (d.matches || []).length; }
    const file = path.join(DATA, 'dias.json'), txt = JSON.stringify(idx) + '\n';
    if (!fs.existsSync(file) || fs.readFileSync(file, 'utf8') !== txt) fs.writeFileSync(file, txt);
  } catch (e) { console.warn('índice de dias:', e.message); }
  if (!ok) process.exit(1); // tudo falhou: o workflow fica vermelho
  if (falhas) console.warn(falhas + ' dia(s) falharam, os outros ficaram atualizados.');
}

if (require.main === module) main();
module.exports = { merge };
