'use strict';
// extras opcionais (odds, árbitro, ausências, classificações) só correm com a quota mensal acima de 40%; o essencial (jogos, histórico, xG) continua sempre
const OPT_QUOTA = 0.4;
// Constrói as previsões de um dia. Usado pelo gerador (GitHub Actions) e, opcionalmente, pela função da Vercel.
// A fonte de dados escolhe-se pelas variáveis de ambiente: FOOTBALLDATA_TOKEN (football-data.org) tem prioridade;
// se não existir, usa SPORTMONKS_API_TOKEN (Sportmonks).
const E = require('./engine');

// Ordem de preferência das fontes. Se a primeira recusar a chave (subscrição acabada, chave revogada), passa à seguinte
// sozinha, sem parar a app. A TheStatsAPI tem tudo (odds, plantéis, onze); as outras só dão jogos, resultados e forma.
const SOURCES = [['STATSAPI_KEY', './providers/statsapi'], ['FOOTBALLDATA_TOKEN', './providers/footballdata'], ['SPORTMONKS_API_TOKEN', './providers/sportmonks']];
const off = new Set();
function provider() {
  for (const [env, mod] of SOURCES) if (process.env[env] && !off.has(mod)) return require(mod);
  throw Object.assign(new Error('Falta STATSAPI_KEY, FOOTBALLDATA_TOKEN ou SPORTMONKS_API_TOKEN (ou todas recusaram a chave)'), { status: 500 });
}
const keyRefused = (e) => { const h = e && (e.http || e.status); return h === 401 || (h === 403 && /KEY_REVOKED|subscription|invalid.*key|unauthori[sz]ed/i.test(String(e.message))); };
async function buildDay(date, old) {
  for (;;) {
    const P = provider();
    try { return await buildDayWith(P, date, old); } catch (e) {
      const mod = (SOURCES.find(([env, m]) => process.env[env] && !off.has(m)) || [])[1];
      if (!keyRefused(e) || !mod || !SOURCES.some(([env, m]) => m !== mod && process.env[env] && !off.has(m))) throw e;
      off.add(mod); console.warn(P.name + ' recusou a chave (' + String(e.message).slice(0, 120) + '). A usar a fonte seguinte.');
    }
  }
}
function sourceName() { try { return provider().name; } catch (e) { return ''; }
}

const SKIP = new Set(['POSTPONED', 'CANCELLED', 'SUSPENDED', 'POSTP', 'CANCL', 'CANC', 'ABAN', 'PST']);

// old (opcional): dia já guardado. Jogos com previsão v2 não precisam de histórico (a previsão está congelada).
async function buildDayWith(P, date, old) {
  const oldById = new Map(((old && old.matches) || []).map((m) => [m.id, m]));
  const fixtures = await P.listFixtures(date, { old: oldById });
  const out = [];

  // jogos cuja previsão vai ser (re)calculada: carrega primeiro o histórico de todos, para calcular os ratings das equipas
  // árbitro dos jogos por acontecer (a nomeação costuma sair perto do jogo: quando aparece, a previsão é recalculada uma vez)
  const refMap = new Map();
  if (P.referee) {
    const q = P.quotaInfo && P.quotaInfo();
    if (!(q && q.limit && q.remaining < OPT_QUOTA * q.limit)) {
      const up = fixtures.filter((f) => !(f.state && SKIP.has(f.state.short_name)) && !E.isFinished(f) && E.kickoffTs(f) > Date.now() && E.kickoffTs(f) <= Date.now() + 24 * 3600000);
      for (let i = 0; i < up.length; i += 6) {
        await Promise.allSettled(up.slice(i, i + 6).map(async (f) => { const r = await P.referee(f.id); if (r) refMap.set(f.id, r); }));
      }
    }
  }
  // ausências (lesões, suspensões) e onze confirmado, para jogos que começam nas próximas 36 h
  const abMap = new Map();
  if (P.squad && P.injured) {
    const q = P.quotaInfo && P.quotaInfo();
    if (!(q && q.limit && q.remaining < OPT_QUOTA * q.limit)) {
      const up = fixtures.filter((f) => !(f.state && SKIP.has(f.state.short_name)) && !E.isFinished(f) && E.kickoffTs(f) > Date.now() && E.kickoffTs(f) <= Date.now() + 24 * 3600000);
      for (let i = 0; i < up.length; i += 4) {
        await Promise.allSettled(up.slice(i, i + 4).map(async (f) => {
          const { home, away } = E.sides(f);
          const [sqH, sqA] = await Promise.all([P.squad(home.id), P.squad(away.id)]);
          if (!sqH || !sqA) return;
          const lu = P.lineup && process.env.LINEUPS !== '0' && E.kickoffTs(f) - Date.now() <= 100 * 60000 ? await P.lineup(f.id) : null;
          const [iH, iA] = lu ? [null, null] : await Promise.all([P.injured(home.id), P.injured(away.id)]);
          if (!lu && (iH === undefined || iA === undefined)) return; // sem dados de ausências
          const h = E.absence(sqH, iH, lu && lu.home), a = E.absence(sqA, iA, lu && lu.away);
          if (!h || !a) return;
          const src = lu ? 'xi' : 'inj';
          abMap.set(f.id, { h: [h.sA, h.sD], a: [a.sA, a.sD], src, sig: [src, h.ids.join(','), a.ids.join(',')].join('|'), names: { h: h.names, a: a.names } });
        }));
      }
    }
  }
  // valor de mercado das equipas dos jogos das próximas 72 h (alimenta a lista "Grandes"): 1 pedido por equipa, guardado 7 dias
  const valMap = new Map();
  if (P.squad) {
    const q = P.quotaInfo && P.quotaInfo();
    if (!(q && q.limit && q.remaining < OPT_QUOTA * q.limit)) {
      const up = fixtures.filter((f) => !(f.state && SKIP.has(f.state.short_name)) && !E.isFinished(f) && E.kickoffTs(f) > Date.now() && E.kickoffTs(f) <= Date.now() + 72 * 3600000);
      for (let i = 0; i < up.length; i += 4) {
        await Promise.allSettled(up.slice(i, i + 4).map(async (f) => {
          const { home, away } = E.sides(f);
          const [sqH, sqA] = await Promise.all([P.squad(home.id), P.squad(away.id)]);
          const vh = E.teamValue(sqH), va = E.teamValue(sqA);
          if (vh != null || va != null) valMap.set(f.id, [vh, va]);
        }));
      }
    }
  }
  const needAb = (f, op) => { const a = abMap.get(f.id); return !!(op && a && (!op.ab || op.ab.sig !== a.sig)); };
  const needRef = (f, op) => !!(op && !op.rf && refMap.get(f.id) && refMap.get(f.id).a);
  const isFrozen = (f) => {
    const o = oldById.get(f.id), op = o && o.prediction;
    const moreStats = !!(P.matchStats && op && op.cn === 2 && P.statsBudgetLeft && P.statsBudgetLeft() > 30) || needRef(f, op) || needAb(f, op);
    return !!(op && op.v === 2 && (E.isFinished(f) || E.kickoffTs(f) <= Date.now() || (op.rev === E.REV && op.pv === (E.getParams().version || 0) && !moreStats)));
  };
  let ratings = null;
  if (P.pool) {
    const todo = fixtures.filter((f) => !(f.state && SKIP.has(f.state.short_name)) && !isFrozen(f));
    for (let i = 0; i < todo.length; i += 6) {
      await Promise.allSettled(todo.slice(i, i + 6).flatMap((f) => { const { home, away } = E.sides(f); return home && away ? [P.history(home.id, date), P.history(away.id, date)] : []; }));
    }
    // só jogos anteriores a este dia (os históricos carregados incluem jogos mais recentes, usados noutros dias)
    const dayStart = Date.parse(date + 'T00:00:00Z');
    if (todo.length) ratings = E.teamRatings((await P.pool()).filter((x) => E.kickoffTs(x) < dayStart));
  }

  for (const f of fixtures) {
    if (f.state && SKIP.has(f.state.short_name)) continue; // jogos adiados/cancelados não entram
    const { home, away } = E.sides(f);
    if (!home || !away) continue;
    const kick = E.kickoffTs(f);
    const o = oldById.get(f.id);
    const finished = E.isFinished(f);
    // previsão congelada: jogo já começado/terminado, ou já calculada com o modelo atual.
    // Jogos que ainda não começaram são recalculados quando o modelo muda (continua a ser antes do apito).
    const op = o && o.prediction;
    // odds das casas (só jogos que ainda não começaram, e só com a quota mensal folgada): entram na previsão (mk)
    let odds = null;
    if (P.matchOdds && !finished && kick > Date.now() && kick <= Date.now() + 24 * 3600000) {
      const q = P.quotaInfo && P.quotaInfo();
      if (!(q && q.limit && q.remaining < OPT_QUOTA * q.limit)) odds = await P.matchOdds(f.id);
    }
    const mk = odds ? E.marketGoals(odds) : null;
    const needMk = !!(op && mk && E.getParams().mktWeight > 0 && (!op.mk || op.mk.sig !== mk.sig));
    const moreStats = !!(P.matchStats && op && op.cn === 2 && P.statsBudgetLeft && P.statsBudgetLeft() > 30) || needRef(f, op) || needAb(f, op) || needMk; // faltavam estatísticas (orçamento), o árbitro acabou de ser nomeado ou as odds mudaram
    const frozen = !!(op && op.v === 2 && (finished || kick <= Date.now() || (op.rev === E.REV && op.pv === (E.getParams().version || 0) && !moreStats)));
    const [hh, ah] = frozen ? [[], []] : await Promise.all([P.history(home.id, date), P.history(away.id, date)]);
    let xs = null; // estatísticas dos jogos (xG da época), se a fonte as tiver
    if (!frozen && !finished && P.teamXg) {
      const [xh, xa] = await Promise.all([P.teamXg(home.id, f.season_id), P.teamXg(away.id, f.season_id)]);
      if (xh && xa) xs = { h: xh, a: xa };
    }
    // só jogos anteriores a este (evita "espreitar" o resultado), sem o próprio jogo
    const before = (h) => h.filter((x) => x.id !== f.id && E.kickoffTs(x) < kick);
    const fh = E.formOf(home.id, before(hh), E.FORM_N);
    const fa = E.formOf(away.id, before(ah), E.FORM_N);
    const final = finished ? E.goalsFrom(f) : null;
    const ht = finished ? E.goalsFrom(f, '1ST_HALF') : null;
    // escanteios e cartões: resultado real (jogos terminados) e forma recente das equipas (jogos por acontecer)
    let extra, cs = null, incomplete = false;
    if (finished && P.matchStats) {
      const ms = await P.matchStats(f.id);
      if (ms) extra = { c: ms.c, k: ms.k };
    }
    if (!frozen && !finished && P.matchStats) {
      const teamRows = async (teamId, form) => {
        const C = [], K = [];
        for (const r of form) {
          const ms = await P.matchStats(r.id);
          if (ms === undefined) { incomplete = true; continue; }
          if (!ms) continue;
          const i = r.home ? 0 : 1;
          if (ms.c) C.push({ f: ms.c[i], a: ms.c[1 - i] });
          if (ms.k) K.push({ f: ms.k[i], a: ms.k[1 - i] });
        }
        return { C, K };
      };
      const [th, ta] = await Promise.all([teamRows(home.id, fh), teamRows(away.id, fa)]);
      cs = { C: { h: th.C, a: ta.C }, K: { h: th.K, a: ta.K } };
    }
    const formStr = (rows) => rows.slice(0, 5).map((r) => (r.gf > r.ga ? 'V' : r.gf === r.ga ? 'E' : 'D'));

    const prediction = frozen ? null : E.buildPrediction(E.adjustForm(fh, ratings), E.adjustForm(fa, ratings), E.toResult(final, ht, extra), f.league && f.league.name, xs, cs, refMap.get(f.id) && refMap.get(f.id).a ? { avg: refMap.get(f.id).a, g: refMap.get(f.id).g } : null, abMap.get(f.id) || null, mk);
    const abn = abMap.get(f.id);
    const ref = refMap.get(f.id);
    if (prediction) prediction.cn = prediction.cx || prediction.kx ? 1 : incomplete ? 2 : 0; // 1 = com estatísticas, 2 = faltaram (orçamento), 0 = sem estatísticas
    out.push({
      id: f.id,
      league: f.league ? f.league.name : '',
      leagueCc: (f.league && f.league.cc) || '',
      ...(f.league && f.league.id ? { leagueId: f.league.id } : {}),
      ...(f.season_id ? { seasonId: f.season_id } : {}),
      startingAt: new Date(kick).toISOString(),
      state: f.state ? f.state.short_name : '',
      finished,
      score: final,
      ht,
      ...(extra ? { extra } : {}),
      ...(odds ? { odds } : {}),
      ...(abn && (abn.names.h.length || abn.names.a.length) ? { absent: { src: abn.src, h: abn.names.h, a: abn.names.a } } : {}),
      ...(valMap.get(f.id) ? { value: valMap.get(f.id) } : {}),
      ...(ref ? { referee: { n: ref.n, g: ref.g, ...(ref.a ? { a: ref.a } : {}) } } : {}),
      home: { name: home.name, logo: home.image_path || '', form: formStr(fh), last: E.lastGames(home.id, before(hh)), id: home.id },
      away: { name: away.name, logo: away.image_path || '', form: formStr(fa), last: E.lastGames(away.id, before(ah)), id: away.id },
      prediction,
    });
  }

  out.sort((a, b) => a.startingAt.localeCompare(b.startingAt));
  return { date, generatedAt: new Date().toISOString(), fonte: P.name, matches: out };
}

module.exports = { buildDay, sourceName, keyRefused };
