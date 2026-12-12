'use strict';
// Testes da lógica de congelar previsões (sem rede). Correr: node test/gerar.test.js
const assert = require('assert');
const { merge } = require('../scripts/gerar');
const E = require('../lib/engine');

let n = 0;
const test = (name, fn) => { fn(); n++; console.log('ok -', name); };

const form = [3, 2, 4, 2, 3, 1].map((g, i) => ({ ts: i, gf: g, ga: 0 }));
const weak = [0, 1, 0, 0, 1, 0].map((g, i) => ({ ts: i, gf: g, ga: 2 }));
const probs = (p) => p.groups.flatMap((g) => g.options.map((o) => o.prob));

const mkMatch = (id, startingAt, score, pred) => ({
  id, league: 'L', startingAt, state: score ? 'FT' : 'NS', finished: !!score, score, ht: score ? { home: 1, away: 0 } : null,
  home: { name: 'A', logo: '', form: ['V', 'V'] }, away: { name: 'B', logo: '', form: ['D', 'D'] }, prediction: pred,
});

test('merge: previsão v2 já registada fica congelada, mesmo que a API devolva outra', () => {
  const kick = '2026-11-25T20:00:00.000Z';
  const frozen = E.buildPrediction(form, weak, null);
  const old = { generatedAt: '2026-11-25T10:00:00.000Z', matches: [{ ...mkMatch(1, kick, null, frozen), preGame: true }] };
  const different = E.buildPrediction(weak, form, E.toResult({ home: 0, away: 2 }, { home: 0, away: 1 }));
  const fresh = { generatedAt: '2026-11-25T23:00:00.000Z', matches: [mkMatch(1, kick, { home: 0, away: 2 }, different)] };
  const out = merge(fresh, old)[0];
  assert.deepStrictEqual(probs(out.prediction), probs(frozen));
  assert.strictEqual(out.preGame, true);
  assert.deepStrictEqual(out.score, { home: 0, away: 2 });
  assert.strictEqual(typeof out.prediction.best.hit, 'boolean'); // acertos atualizados com o resultado
});

test('merge: previsão em formato antigo (sem v) é recalculada', () => {
  const kick = '2026-11-25T20:00:00.000Z';
  const oldPred = { xg: [1, 1], markets: [], best: { label: 'x' } }; // formato v1
  const old = { generatedAt: '2026-11-25T08:00:00.000Z', matches: [{ ...mkMatch(5, kick, null, oldPred), preGame: true }] };
  const pred = E.buildPrediction(form, weak, null);
  const fresh = { generatedAt: '2026-11-25T10:00:00.000Z', matches: [mkMatch(5, kick, null, pred)] };
  const out = merge(fresh, old)[0];
  assert.strictEqual(out.prediction.v, 2);
  assert.strictEqual(out.preGame, true); // ainda não começou: conta como registada antes
});

test('merge: jogo visto pela primeira vez antes do apito conta como registado antes', () => {
  const pred = E.buildPrediction(form, weak, null);
  const fresh = { generatedAt: '2026-11-25T10:00:00.000Z', matches: [mkMatch(2, '2026-11-25T20:00:00.000Z', null, pred)] };
  assert.strictEqual(merge(fresh, null)[0].preGame, true);
});

test('merge: jogo visto pela primeira vez depois de começar NÃO conta como registado antes', () => {
  const pred = E.buildPrediction(form, weak, E.toResult({ home: 1, away: 0 }, { home: 0, away: 0 }));
  const fresh = { generatedAt: '2026-11-25T23:00:00.000Z', matches: [mkMatch(3, '2026-11-25T20:00:00.000Z', { home: 1, away: 0 }, pred)] };
  assert.strictEqual(merge(fresh, null)[0].preGame, false);
});

test('merge: jogo sem previsão (poucos dados) nunca conta como registado antes', () => {
  const fresh = { generatedAt: '2026-11-25T10:00:00.000Z', matches: [mkMatch(4, '2026-11-25T20:00:00.000Z', null, null)] };
  assert.strictEqual(merge(fresh, null)[0].preGame, false);
});

console.log('\n' + n + ' testes passaram');

// mudança de fonte: mesmo jogo com outro id e outro nome de equipa mantém a previsão congelada; ligas não cobertas ficam
{
  const { merge } = require('../scripts/gerar');
  const t0 = '2026-12-10T15:00:00Z';
  const pred = { v: 2, rev: 1, best: { pick: 'x' }, scored: null };
  const old = { date: '2026-12-10', fonte: 'statsapi', matches: [
    { id: 'mt_1', startingAt: t0, home: { name: 'Tottenham Hotspur', form: ['W'] }, away: { name: 'Manchester City', form: ['L'] }, prediction: pred, preGame: true, finished: false },
    { id: 'mt_2', startingAt: '2026-12-10T18:00:00Z', home: { name: 'Girabola A' }, away: { name: 'Girabola B' }, finished: false },
    { id: 'mt_3', startingAt: '2026-12-10T08:00:00Z', home: { name: 'Liga X' }, away: { name: 'Liga Y' }, finished: true } ] };
  const fresh = { generatedAt: '2026-12-10T12:00:00Z', fonte: 'footballdata', matches: [
    { id: 77, startingAt: t0, home: { name: 'Tottenham', form: [] }, away: { name: 'Man City', form: [] }, prediction: { v: 2, rev: 8, best: { pick: 'novo' } }, finished: false } ] };
  const out = merge(fresh, old);
  assert.strictEqual(out.length, 3);
  const g = out.find((m) => m.startingAt === t0);
  assert.strictEqual(g.id, 'mt_1');
  assert.strictEqual(g.prediction.best.pick, 'novo'); // ainda não começou: a previsão nova substitui
  assert(out.some((m) => m.id === 'mt_2') && out.some((m) => m.id === 'mt_3'));
  console.log('ok  merge com mudança de fonte');
}
{
  process.env.STATSAPI_KEY = 'x'; process.env.FOOTBALLDATA_TOKEN = 'y';
  const day = require('../lib/day');
  assert(day.keyRefused(Object.assign(new Error('TheStatsAPI respondeu 403 ({"error":{"code":"KEY_REVOKED"}})'), { status: 502, http: 403 })));
  assert(!day.keyRefused(Object.assign(new Error('TheStatsAPI respondeu 403 (forbidden path)'), { status: 502, http: 403 })));
  assert(!day.keyRefused(Object.assign(new Error('x'), { status: 502, http: 500 })));
  console.log('ok  deteção de chave recusada');
}

// um jogo já terminado não volta a "por jogar"
{
  const { merge } = require('../scripts/gerar');
  const t0 = '2026-12-11T19:30:00Z';
  const old = { fonte: 'footballdata', matches: [{ id: 5, startingAt: t0, home: { name: 'A', form: [] }, away: { name: 'B', form: [] }, finished: true, score: { home: 2, away: 1 }, prediction: { v: 2, rev: 8 } }] };
  const fresh = { generatedAt: '2026-12-12T14:00:00Z', fonte: 'footballdata', matches: [{ id: 5, startingAt: t0, home: { name: 'A', form: [] }, away: { name: 'B', form: [] }, finished: false, score: null }] };
  const out = merge(fresh, old);
  assert.strictEqual(out[0].finished, true); assert.deepStrictEqual(out[0].score, { home: 2, away: 1 });
  console.log('ok  jogo terminado não regride');
}
