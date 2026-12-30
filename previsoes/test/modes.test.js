'use strict';
const assert = require('assert');
const Modes = require('../lib/modes');
const opt = (id, label, prob, hit) => ({ id, label, prob, hit });
const pred = (hits) => ({ v: 2, xg: [1.5, 1.1], groups: [
  { key: 'ou', label: 'Golos', options: [opt('ou:o0.5', 'Mais de 0,5', 0.93, true), opt('ou:o1.5', 'Mais de 1,5', 0.8, hits), opt('ou:u3.5', 'Menos de 3,5', 0.7, true)] },
  { key: 'ta', label: 'Visitante', short: 'Golos do visitante', options: [opt('ta:o0.5', 'Mais de 0,5', 0.71, true)] },
  { key: 'h2ou', label: '2.ª parte', short: '2.ª parte', options: [opt('h2ou:u1.5', 'Menos de 1,5', 0.6, hits), opt('h2ou:o1.5', 'Mais de 1,5', 0.4, false)] },
] });
const M = Modes.make((p) => p);
const sf = M.safeBest(pred(true));
assert.strictEqual(sf.id, 'ou:o1.5', 'seguro: a mais provável abaixo de 90%, sem os "mais de 0,5"');
const tt = M.totalPick(pred(true));
assert.ok(tt && tt.key !== 'ou', 'total: nunca no mesmo mercado que o seguro');
assert.ok(!/:o0\.5$/.test(tt.id), 'total: sem "mais de 0,5"');
// calibrador: usa a taxa real da faixa quando há 100+ jogos, e fica sempre com o mais baixo
const cal = Modes.calibrator([{ from: 0.7, to: 0.8, n: 200, hits: 120 }, { from: 0.8, to: 0.9, n: 50, hits: 10 }]);
assert.strictEqual(cal(0.75), 0.6); assert.strictEqual(cal(0.85), 0.85, 'faixa com menos de 100 jogos não conta'); assert.strictEqual(cal(0.5), 0.5);
// build: só jogos terminados com previsão registada antes do jogo
const rows = Modes.build([{ date: '2026-12-01', matches: [
  { finished: true, preGame: true, league: 'L', home: { name: 'A' }, away: { name: 'B' }, prediction: pred(true) },
  { finished: true, preGame: false, league: 'L', home: { name: 'C' }, away: { name: 'D' }, prediction: pred(true) },
  { finished: false, preGame: true, league: 'L', home: { name: 'E' }, away: { name: 'F' }, prediction: pred(true) },
] }], []);
assert.strictEqual(rows.length, 1); assert.deepStrictEqual(rows[0].slice(0, 3), ['2026-12-01', 'A', 'B']);
assert.strictEqual(rows[0][4][0][2], 1, 'seguro entrou');
console.log('ok modes');
