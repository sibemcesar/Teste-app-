'use strict';
// Ausências e onze confirmado dentro do fluxo completo de um dia. Correr: node test/contexto.test.js
const assert = require('assert');
process.env.STATSAPI_KEY = 'k';
const kick = new Date(Date.now() + 3 * 3600000).toISOString(), date = kick.slice(0, 10);
let injured = ['p0'], lineupConfirmed = false, calls = [];
const mk = (id, h, a, status, d, sc) => ({ id, season_id: 'sn_1', competition_id: 'comp_1', status, utc_date: d,
  home_team: { id: h, name: 'T' + h }, away_team: { id: a, name: 'T' + a }, score: sc || { home: null, away: null, regulation: null } });
const squad = Array.from({ length: 16 }, (_, i) => ({ id: 'p' + i, name: 'J' + i, position: i < 2 ? 'G' : i < 7 ? 'D' : 'F', market_value: (20 - i) * 1e6 }));
global.fetch = async (url) => {
  calls.push(url);
  const u = new URL(url), q = u.searchParams; let body;
  if (u.pathname.endsWith('/competitions')) body = { data: [{ id: 'comp_1', name: 'Premier League', country_code: 'GB', subdivision_code: 'GB-ENG' }], meta: { total_pages: 1 } };
  else if (/\/teams\/[^/]+\/players$/.test(u.pathname)) body = { data: squad };
  else if (/injuries-suspensions$/.test(u.pathname)) body = { data: { injuries: injured.map((p) => ({ player_id: p, active: true })), suspensions: [] } };
  else if (/\/lineups$/.test(u.pathname)) body = lineupConfirmed ? { data: { confirmed: true, type: 'team_sheet', home: { starting_xi: squad.slice(1, 12).map((x) => ({ id: x.id })) }, away: { starting_xi: squad.slice(0, 11).map((x) => ({ id: x.id })) } } } : { data: { confirmed: false, type: 'predicted', home: { starting_xi: [] }, away: { starting_xi: [] } } };
  else if (/\/referee$/.test(u.pathname)) body = { data: { referee: null } };
  else if (/\/odds$/.test(u.pathname)) body = { data: { bookmakers: [] } };
  else if (/\/stats$/.test(u.pathname)) body = { data: {} };
  else if (q.get('team_id')) body = { data: [1, 2, 3, 4, 5, 6].map((i) => mk('mt_h' + q.get('team_id') + i, q.get('team_id'), 'tm_x', 'finished', '2026-11-0' + i + 'T15:00:00.000Z', { home: 2, away: 0, regulation: { home: 2, away: 0 } })) };
  else body = { data: [mk('mt_n1', 'tm_3', 'tm_4', 'scheduled', kick)], meta: { total_pages: 1 } };
  return { ok: true, status: 200, headers: { get: () => null }, json: async () => body, text: async () => '' };
};
(async () => {
  const E = require('../lib/engine'), { buildDay } = require('../lib/day');
  const clone = (x) => JSON.parse(JSON.stringify(x));
  E.setParams({ absAtt: 0.8, absDef: 0.8 });
  const d1 = await buildDay(date), m1 = d1.matches[0];
  assert.ok(m1.prediction.ab && m1.prediction.ab.src === 'inj' && m1.prediction.ab.l0, 'previsão guarda as ausências');
  assert.ok(m1.absent && m1.absent.h.includes('J0') && m1.absent.src === 'inj', 'mostra quem falta');
  const xgWith = m1.prediction.xg;
  E.setParams(null);
  const d0 = await buildDay(date); // sem pesos aprendidos: ausências guardadas mas sem efeito
  d0.matches[0].prediction.xg.forEach((x, i) => assert.ok(Math.abs(x - m1.prediction.ab.l0[i]) <= 0.011, 'pesos 0: golos esperados = antes das ausências'));
  assert.notDeepStrictEqual(xgWith, d0.matches[0].prediction.xg, 'com pesos, as ausências mexem nos golos esperados');
  console.log('ok - ausências guardadas, mostradas e usadas só com peso aprendido');

  // nada mudou: previsão mantém-se (sem recalcular)
  calls.length = 0;
  const d2 = await buildDay(date, clone(d0));
  assert.ok(!calls.some((c) => /injuries-suspensions/.test(c)), 'sem mudanças e com cache: não volta a pedir'); assert.strictEqual(d2.matches[0].prediction, null, 'previsão congelada (a guardada continua válida)');
  // nova lesão: recalcula; onze confirmado: recalcula com fonte "xi"
  injured = ['p0', 'p3']; calls.length = 0;
  require('../lib/providers/statsapi').loadCtxCache({ inj: { tm_3: { t: 0, ids: [] }, tm_4: { t: 0, ids: [] } } }); // passam-se mais de 12 h: a cache das lesões expira
  const d3 = await buildDay(date, clone(d0));
  assert.ok(calls.some((c) => /injuries-suspensions/.test(c)), 'cache expirada: volta a pedir as lesões'); assert.ok(d3.matches[0].prediction && d3.matches[0].prediction.ab.sig !== d0.matches[0].prediction.ab.sig, 'ausências mudaram: previsão recalculada');
  lineupConfirmed = true;
  const d4 = await buildDay(date, clone({ matches: [{ ...d3.matches[0] }] }));
  // só entra o onze a menos de 100 min do jogo: aqui faltam 3 h, por isso continua nas lesões
  assert.ok(d4.matches[0].prediction === null || d4.matches[0].prediction.ab.src === 'inj');
  console.log('ok - recalcula só quando as ausências mudam');
  console.log('2 testes passaram');
})().catch((e) => { console.error(e); process.exit(1); });
