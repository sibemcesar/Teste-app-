'use strict';
// Testes do adaptador da football-data.org (sem rede). Correr: node test/footballdata.test.js
const assert = require('assert');
const { toFixture } = require('../lib/providers/footballdata');
const E = require('../lib/engine');

let n = 0;
const test = (name, fn) => { fn(); n++; console.log('ok -', name); };

const base = (over) => ({
  id: 10, utcDate: '2026-11-21T15:00:00Z', status: 'FINISHED',
  homeTeam: { id: 1, name: 'Arsenal FC', shortName: 'Arsenal', crest: 'https://x/a.png' },
  awayTeam: { id: 2, name: 'Chelsea FC', shortName: null, crest: null },
  competition: { name: 'Premier League' },
  score: { winner: 'HOME_TEAM', duration: 'REGULAR', fullTime: { home: 2, away: 1 }, halfTime: { home: 1, away: 0 } },
  ...over,
});

test('jogo terminado: resultado, intervalo, equipas, liga e hora', () => {
  const f = toFixture(base());
  assert.deepStrictEqual(E.goalsFrom(f), { home: 2, away: 1 });
  assert.deepStrictEqual(E.goalsFrom(f, '1ST_HALF'), { home: 1, away: 0 });
  assert.strictEqual(E.isFinished(f), true);
  const s = E.sides(f);
  assert.strictEqual(s.home.name, 'Arsenal'); assert.strictEqual(s.away.name, 'Chelsea FC');
  assert.strictEqual(s.home.image_path, 'https://x/a.png');
  assert.strictEqual(f.league.name, 'Premier League');
  assert.strictEqual(new Date(E.kickoffTs(f)).toISOString(), '2026-11-21T15:00:00.000Z');
});

test('jogo por acontecer: sem resultado e não terminado', () => {
  const f = toFixture(base({ status: 'TIMED', score: { duration: 'REGULAR', fullTime: { home: null, away: null }, halfTime: { home: null, away: null } } }));
  assert.strictEqual(E.isFinished(f), false);
  assert.strictEqual(E.goalsFrom(f), null);
  assert.strictEqual(f.state.short_name, 'TIMED');
});

test('prolongamento: usa o resultado dos 90 minutos (regularTime)', () => {
  const f = toFixture(base({ score: { duration: 'EXTRA_TIME', fullTime: { home: 3, away: 2 }, regularTime: { home: 2, away: 2 }, halfTime: { home: 1, away: 1 } } }));
  assert.deepStrictEqual(E.goalsFrom(f), { home: 2, away: 2 });
});

test('penáltis sem regularTime: sem resultado (não arrisca um valor errado)', () => {
  const f = toFixture(base({ score: { duration: 'PENALTY_SHOOTOUT', fullTime: { home: 5, away: 4 }, halfTime: { home: 0, away: 0 } } }));
  assert.strictEqual(E.isFinished(f), true);
  assert.strictEqual(E.goalsFrom(f), null);
});

test('sem halfTime: resultado final existe, intervalo não', () => {
  const f = toFixture(base({ score: { duration: 'REGULAR', fullTime: { home: 0, away: 0 } } }));
  assert.deepStrictEqual(E.goalsFrom(f), { home: 0, away: 0 });
  assert.strictEqual(E.goalsFrom(f, '1ST_HALF'), null);
});

test('classificação e marcadores', () => {
  const { parseStandings, parseScorers } = require('../lib/providers/footballdata');
  const rows = parseStandings({ standings: [{ type: 'TOTAL', table: [{ position: 1, team: { id: 5, shortName: 'Arsenal' }, playedGames: 10, won: 8, draw: 1, lost: 1, goalsFor: 20, goalsAgainst: 5, points: 25 }] }, { type: 'HOME', table: [{ position: 1, team: { id: 9, shortName: 'X' } }] }] });
  assert.deepStrictEqual(rows, [{ p: 1, id: 5, n: 'Arsenal', mp: 10, w: 8, d: 1, l: 1, gf: 20, ga: 5, pts: 25 }]);
  const g = parseStandings({ standings: [{ type: 'TOTAL', group: 'GROUP_A', table: [{ position: 1, team: { id: 1, name: 'A' } }] }, { type: 'TOTAL', group: 'GROUP_B', table: [{ position: 1, team: { id: 2, name: 'B' } }] }] });
  assert.deepStrictEqual(g.map((r) => r.g), ['A', 'B']);
  const sc = parseScorers({ scorers: [{ player: { name: 'Haaland' }, team: { shortName: 'Man City' }, goals: 12, assists: 3, penalties: null, playedMatches: 14 }] });
  assert.deepStrictEqual(sc, [{ p: 1, n: 'Haaland', t: 'Man City', g: 12, a: 3, pen: null, mp: 14 }]);
  assert.strictEqual(toFixture({ id: 1, utcDate: '2026-12-10T15:00:00Z', status: 'TIMED', competition: { code: 'PL', name: 'Premier League' }, season: { id: 2400 }, homeTeam: { id: 1, name: 'A' }, awayTeam: { id: 2, name: 'B' } }).league.id, 'fd_PL');
});

test('confrontos diretos (recolha)', () => {
  const { parseH2h } = require('../lib/providers/footballdata');
  const r = parseH2h({ aggregates: { numberOfMatches: 2, totalGoals: 5, homeTeam: { wins: 1, draws: 0 }, awayTeam: { wins: 1 } }, matches: [{ utcDate: '2026-01-05T15:00:00Z', homeTeam: { shortName: 'A' }, awayTeam: { shortName: 'B' }, score: { fullTime: { home: 2, away: 1 } } }, { utcDate: '2025-05-05T15:00:00Z', homeTeam: { shortName: 'B' }, awayTeam: { shortName: 'A' }, score: { fullTime: { home: null, away: null } } }] });
  assert.deepStrictEqual(r, { n: 2, hw: 1, d: 0, aw: 1, goals: 5, games: [{ d: '2026-01-05', h: 'A', a: 'B', sh: 2, sa: 1 }] });
});

console.log('\n' + n + ' testes passaram');
