'use strict';
// Odds das casas: conversão para os nossos mercados e cache. Correr: node test/odds.test.js
const assert = require('assert');
process.env.STATSAPI_KEY = 'k'; process.env.LINEUPS = '1'; // liga o onze confirmado só neste teste
const S = require('../lib/providers/statsapi');

const resp = { data: { match_id: 1, bookmakers: [
  { bookmaker: 'Bet365', markets: { match_odds: { home: { opening: '2.00', last_seen: '2.10' }, draw: { last_seen: '3.40' }, away: { last_seen: '3.60' } } } },
  { bookmaker: 'Pinnacle', markets: {
    match_odds: { home: { opening: '1.90', last_seen: '1.95' }, draw: { last_seen: '3.50' }, away: { last_seen: '4.10' } },
    total_goals: { '2.5': { over: { last_seen: '1.85' }, under: { last_seen: '2.05' } }, '7.5': { over: { last_seen: '9.9' } } },
    btts: { yes: { last_seen: '1.80' }, no: { last_seen: '2.00' } },
    double_chance: { home_draw: { last_seen: '1.30' }, home_away: { last_seen: '1.28' }, draw_away: { last_seen: '1.90' } },
    match_corners: { '9.5': { over: { last_seen: '1.91' }, under: { last_seen: '1.95' } } } } },
] } };
const o = S.parseOdds(resp);
assert.strictEqual(o.bk, 'Pinnacle', 'prefere a Pinnacle');
assert.strictEqual(o.m['1x2:1'], 1.95); assert.strictEqual(o.m['1x2:X'], 3.5);
assert.strictEqual(o.m['ou:o2.5'], 1.85); assert.strictEqual(o.m['ou:u2.5'], 2.05);
assert.ok(!('ou:o7.5' in o.m), 'linhas fora da lista são ignoradas');
assert.strictEqual(o.m['btts:Y'], 1.8); assert.strictEqual(o.m['dc:1X'], 1.3); assert.strictEqual(o.m['ck:o9.5'], 1.91);
assert.strictEqual(S.parseOdds({ data: { bookmakers: [] } }), null);
assert.strictEqual(S.parseOdds({ data: { bookmakers: [{ bookmaker: 'Bet365', markets: { match_odds: { home: { last_seen: 'x' } } } }] } }), null, 'preços inválidos');
// formato em lista também funciona
const l = S.parseOdds({ data: { bookmakers: [{ bookmaker: 'Bet365', markets: { total_goals: [{ line: '1.5', over: { last_seen: '1.3' }, under: { last_seen: '3.4' } }] } }] } });
assert.strictEqual(l.m['ou:o1.5'], 1.3);
console.log('ok - odds convertidas para os nossos mercados');

(async () => {
  let calls = 0;
  global.fetch = async (url) => {
    calls++;
    if (/\/99\/odds/.test(url)) return { ok: false, status: 404, headers: { get: () => null }, text: async () => 'not found', json: async () => ({}) };
    return { ok: true, status: 200, headers: { get: () => null }, json: async () => resp, text: async () => '' };
  };
  const a = await S.matchOdds(1), b = await S.matchOdds(1);
  assert.deepStrictEqual(a, b); assert.strictEqual(calls, 1, 'segunda chamada vem da cache');
  assert.strictEqual(await S.matchOdds(99), null, '404 = sem odds');
  assert.strictEqual(await S.matchOdds(99), null); assert.strictEqual(calls, 2, 'sem odds também fica em cache');
  const dump = S.dumpOddsCache(); assert.ok(dump['1'] && dump['99'].none);
  console.log('ok - odds em cache e jogos sem odds');
  global.fetch = async (url) => ({ ok: true, status: 200, headers: { get: () => null }, text: async () => '', json: async () => ({ data: [
    { team: { id: 't1', name: 'Alfa' }, position: 1, matches_played: 10, wins: 7, draws: 2, losses: 1, goals_for: 20, goals_against: 8, goal_difference: 12, points: 23, group_label: null },
    { team: { id: 't2', name: 'Beta' }, position: 2, matches_played: 10, wins: 6, draws: 2, losses: 2, goals_for: 18, goals_against: 9, goal_difference: 9, points: 20, group_label: 'A' }] }) });
  await S.standings('comp_1', 'sn_1', 'Liga X');
  const cd = S.dumpStandingsCache();
  assert.strictEqual(cd.comp_1.rows.length, 2); assert.deepStrictEqual(cd.comp_1.rows[0], { p: 1, id: 't1', n: 'Alfa', mp: 10, w: 7, d: 2, l: 1, gf: 20, ga: 8, pts: 23 });
  assert.strictEqual(cd.comp_1.rows[1].g, 'A');
  console.log('ok - classificação convertida e em cache');
  global.fetch = async (url) => ({ ok: true, status: 200, headers: { get: () => null }, text: async () => '', json: async () => ({ data: { match_id: 'm1', referee: { id: 'ref_1', name: 'Chris K', career: { games: 322, yellow_cards: 1176, red_cards: 28, yellow_red_cards: 12 } } } }) });
  const rf = await S.referee('m1');
  assert.strictEqual(rf.n, 'Chris K'); assert.strictEqual(rf.g, 322); assert.strictEqual(rf.a, 3.74); // (1176+28)/322
  assert.strictEqual(S.parseReferee({ data: { referee: null } }), null);
  assert.strictEqual(S.parseReferee({ data: { referee: { id: 'r', name: 'Novo', career: { games: 3, yellow_cards: 9, red_cards: 0 } } } }).a, undefined, 'poucos jogos: sem média');
  console.log('ok - árbitro lido e em cache');
  // contexto: plantel, ausências e onze confirmado
  assert.strictEqual(S.parseValue('€12.5m'), 12.5e6); assert.strictEqual(S.parseValue('800k'), 8e5); assert.strictEqual(S.parseValue(3e6), 3e6); assert.strictEqual(S.parseValue(null), 0);
  const pl = Array.from({ length: 16 }, (_, i) => ({ id: 'p' + i, name: 'J' + i, position: i < 2 ? 'G' : i < 7 ? 'D' : 'F', market_value: (20 - i) * 1e6 }));
  global.fetch = async (url) => {
    const j = /players/.test(url) ? { data: pl } : /injuries/.test(url) ? { data: { injuries: [{ player_id: 'p0', active: true }, { player_id: 'p9', active: false }], suspensions: [{ player_id: 'p8', active: true }] } }
      : /lineups/.test(url) ? { data: { confirmed: /mt_ok/.test(url), type: /mt_ok/.test(url) ? 'team_sheet' : 'predicted', home: { starting_xi: pl.slice(0, 11).map((x) => ({ id: x.id })) }, away: { starting_xi: pl.slice(1, 12).map((x) => ({ id: x.id })) } } } : {};
    return { ok: true, status: 200, headers: { get: () => null }, text: async () => '', json: async () => j };
  };
  const sq = await S.squad('t9'); assert.strictEqual(sq.length, 16); assert.deepStrictEqual(sq[0], ['p0', 'G', 20e6, 'J0']);
  const inj = await S.injured('t9'); assert.deepStrictEqual(inj, ['p0', 'p8'], 'só os ativos (lesão e suspensão)');
  assert.strictEqual(await S.lineup('mt_pred'), null, 'onze previsto não conta');
  const lu = await S.lineup('mt_ok'); assert.strictEqual(lu.home.length, 11);
  const E5 = require('../lib/engine');
  const ab = E5.absence(sq, inj, null);
  assert.ok(ab.sD > 0 && ab.sA > 0 && ab.names.includes('J0'), 'guarda-redes ausente conta na defesa, avançado no ataque');
  const abx = E5.absence(sq, null, lu.home); assert.ok(abx.ids.length > 0 && abx.ids.length <= 3, 'jogadores valiosos fora do onze');
  assert.strictEqual(E5.absence(sq.slice(0, 5), [], null), null, 'plantel curto: sem dados');
  console.log('ok - plantel, ausências e onze confirmado');
  console.log('5 testes passaram');
})().catch((e) => { console.error(e); process.exit(1); });
