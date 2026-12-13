'use strict';
// Testes do motor com dados sintéticos (sem rede). Correr: node test/engine.test.js
const assert = require('assert');
const E = require('../lib/engine');

let n = 0;
const test = (name, fn) => { fn(); n++; console.log('ok -', name); };
const near = (a, b, eps = 0.002) => assert.ok(Math.abs(a - b) < eps, `${a} != ${b}`);

const mkFix = (id, ts, homeId, awayId, gh, ga, state = 'FT') => ({
  id,
  starting_at: new Date(ts).toISOString().slice(0, 19).replace('T', ' '),
  state: { short_name: state },
  participants: [
    { id: homeId, name: 'H' + homeId, meta: { location: 'home' } },
    { id: awayId, name: 'A' + awayId, meta: { location: 'away' } },
  ],
  scores: [
    { description: 'CURRENT', score: { goals: gh, participant: 'home' } },
    { description: 'CURRENT', score: { goals: ga, participant: 'away' } },
    { description: '1ST_HALF', score: { goals: 1, participant: 'home' } },
    { description: '1ST_HALF', score: { goals: 0, participant: 'away' } },
  ],
});

const D = 86400000, t0 = Date.parse('2026-10-01T15:00:00Z');
const strong = [3, 2, 4, 2, 3, 1].map((g, i) => ({ ts: i, gf: g, ga: 0 }));
const weak = [0, 1, 0, 0, 1, 0].map((g, i) => ({ ts: i, gf: g, ga: 2 }));
const grp = (p, key) => p.groups.find((g) => g.key === key);
const prob = (p, id) => { for (const g of p.groups) for (const o of g.options) if (o.id === id) return o.prob; throw new Error('sem ' + id); };

test('goalsFrom lê o resultado final e o do intervalo', () => {
  const f = mkFix(1, t0, 1, 2, 3, 1);
  assert.deepStrictEqual(E.goalsFrom(f), { home: 3, away: 1 });
  assert.deepStrictEqual(E.goalsFrom(f, '1ST_HALF'), { home: 1, away: 0 });
});

test('formOf: ordena do mais recente, vê golos do ponto de vista da equipa, ignora jogos por jogar', () => {
  const fx = [
    mkFix(1, t0, 1, 9, 2, 0),
    mkFix(2, t0 + 7 * D, 8, 1, 1, 1),
    mkFix(3, t0 + 14 * D, 1, 7, 0, 3),
    mkFix(4, t0 + 21 * D, 1, 6, 0, 0, 'NS'),
  ];
  const f = E.formOf(1, fx);
  assert.strictEqual(f.length, 3);
  assert.deepStrictEqual([f[0].gf, f[0].ga], [0, 3]);
  assert.deepStrictEqual([f[2].gf, f[2].ga], [2, 0]);
});

test('expectedGoals: sem dados suficientes devolve null; favorito marca mais', () => {
  assert.strictEqual(E.expectedGoals(strong.slice(0, 2), weak), null);
  const x = E.expectedGoals(strong, weak);
  assert.ok(x.lh > x.la);
  assert.ok(x.lh < 3.5 && x.la > 0.3); // encolhido para a média
});

test('joint: probabilidades somam 1', () => {
  const x = E.expectedGoals(strong, weak);
  const J = E.joint(x.lh, x.la);
  near(J.reduce((s, r) => s + r.p, 0), 1, 1e-9);
});

const p = E.buildPrediction(strong, weak, null);

test('buildPrediction: v2, mercados em falta não existem, tudo entre 0 e 1', () => {
  assert.strictEqual(p.v, 2);
  assert.ok(p.groups.length >= 14);
  for (const g of p.groups) for (const o of g.options) assert.ok(o.prob >= 0 && o.prob <= 1, o.id);
  assert.strictEqual(E.buildPrediction(strong.slice(0, 2), weak, null), null);
});

test('coerência: 1X2, over/under, btts, HT/FT, intervalo e golos exatos somam 1', () => {
  const sum = (key) => grp(p, key).options.reduce((s, o) => s + o.prob, 0);
  near(sum('1x2'), 1); near(sum('btts'), 1); near(sum('par'), 1);
  near(sum('htft'), 1); near(sum('h1x2'), 1); near(sum('half'), 1); near(sum('tg'), 1);
  near(prob(p, 'ou:o2.5') + prob(p, 'ou:u2.5'), 1);
  near(prob(p, 'th:o1.5') + prob(p, 'th:u1.5'), 1);
  near(prob(p, 'dc:1X'), prob(p, '1x2:1') + prob(p, '1x2:X'));
  near(prob(p, 'dc:12'), prob(p, '1x2:1') + prob(p, '1x2:2'));
});

test('coerência: linhas de golos são monótonas e o HT/FT soma o resultado final', () => {
  assert.ok(prob(p, 'ou:o0.5') >= prob(p, 'ou:o1.5') && prob(p, 'ou:o1.5') >= prob(p, 'ou:o2.5'));
  assert.ok(prob(p, 'ou:o2.5') >= prob(p, 'ou:o3.5') && prob(p, 'ou:o3.5') >= prob(p, 'ou:o4.5'));
  near(prob(p, 'htft:1/1') + prob(p, 'htft:X/1') + prob(p, 'htft:2/1'), prob(p, '1x2:1'));
  near(prob(p, 'htft:1/1') + prob(p, 'htft:1/X') + prob(p, 'htft:1/2'), prob(p, 'h1:1'));
});

test('favorito: casa forte tem mais probabilidade de ganhar, empate anula aposta (DNB) é condicional', () => {
  assert.ok(prob(p, '1x2:1') > 0.5 && prob(p, '1x2:1') > prob(p, '1x2:2'));
  near(prob(p, 'dnb:1'), prob(p, '1x2:1') / (prob(p, '1x2:1') + prob(p, '1x2:2')), 0.003);
  near(prob(p, 'dnb:1') + prob(p, 'dnb:2'), 1);
});

test('resultados exatos: 6, ordenados do mais para o menos provável', () => {
  const cs = grp(p, 'cs').options;
  assert.strictEqual(cs.length, 6);
  for (let i = 1; i < cs.length; i++) assert.ok(cs[i - 1].prob >= cs[i].prob);
});

test('dica principal vem dos mercados principais e tem confiança', () => {
  assert.ok(['1x2:1', '1x2:X', '1x2:2', 'ou:o2.5', 'ou:u2.5', 'btts:Y', 'btts:N'].includes(p.best.id));
  assert.ok(['alta', 'média', 'baixa'].includes(p.best.confidence));
});

test('evaluate: resultado 3-1 (intervalo 1-0)', () => {
  const r = { h: 3, a: 1, h1: 1, a1: 0 };
  const t = (id) => E.evaluate(id, r);
  assert.strictEqual(t('1x2:1'), true); assert.strictEqual(t('1x2:X'), false);
  assert.strictEqual(t('ou:o3.5'), true); assert.strictEqual(t('ou:u3.5'), false);
  assert.strictEqual(t('btts:Y'), true);
  assert.strictEqual(t('th:o2.5'), true); assert.strictEqual(t('ta:o1.5'), false);
  assert.strictEqual(t('wtn:1'), false); assert.strictEqual(t('cs0:1'), false);
  assert.strictEqual(t('mg:1++'), true); assert.strictEqual(t('mg:1+'), false);
  assert.strictEqual(t('tg:4'), true); assert.strictEqual(t('par:P'), true);
  assert.strictEqual(t('h1:1'), true); assert.strictEqual(t('hou:o0.5'), true); assert.strictEqual(t('hou:o1.5'), false);
  assert.strictEqual(t('htft:1/1'), true); assert.strictEqual(t('htft:X/1'), false);
  assert.strictEqual(t('half:2'), true); // 1 golo na 1.ª, 3 na 2.ª
  assert.strictEqual(t('cs:3-1'), true); assert.strictEqual(t('cs:2-1'), false);
  assert.strictEqual(t('dnb:1'), true);
});

test('evaluate: empate anula (void), sem intervalo dá null, sem resultado dá null', () => {
  assert.strictEqual(E.evaluate('dnb:1', { h: 1, a: 1, h1: 0, a1: 0 }), 'void');
  assert.strictEqual(E.evaluate('htft:1/1', { h: 2, a: 0, h1: null, a1: null }), null);
  assert.strictEqual(E.evaluate('1x2:1', { h: 2, a: 0, h1: null, a1: null }), true); // não precisa do intervalo
  assert.strictEqual(E.evaluate('1x2:1', null), null);
  assert.strictEqual(E.evaluate('nao-existe', { h: 1, a: 0, h1: 0, a1: 0 }), null);
});

test('toResult e rescore: mantêm as probabilidades e preenchem os acertos', () => {
  const r = E.toResult({ home: 3, away: 0 }, { home: 2, away: 0 });
  assert.deepStrictEqual(r, { h: 3, a: 0, h1: 2, a1: 0 });
  const after = E.rescore(p, r);
  assert.strictEqual(prob(after, 'ou:o2.5'), prob(p, 'ou:o2.5'));
  assert.strictEqual(grp(after, '1x2').options[0].hit, true);
  assert.strictEqual(after.best.hit, E.evaluate(p.best.id, r));
  assert.strictEqual(E.rescore(p, null).best.hit, null);
});

console.log('\n' + n + ' testes passaram');

// ---------- construtor de aposta ----------
{
  const x = E.expectedGoals(strong, weak);
  const J = E.joint(x.lh, x.la);
  const near = (a, b, t = 1e-9) => Math.abs(a - b) < t;
  const single = (id) => E.comboProb(J, [id]);
  assert.ok(near(single('1x2:1') + single('1x2:X') + single('1x2:2'), 1), 'o 1X2 soma 1');
  assert.ok(near(E.comboProb(J, ['1x2:1', '1x2:2']), 0), 'seleções incompatíveis = 0');
  assert.ok(near(E.comboProb(J, ['1x2:1', 'dc:1X']), single('1x2:1')), 'vitória implica casa ou empate');
  const both = E.comboProb(J, ['ou:o2.5', 'btts:Y']);
  assert.ok(both > single('ou:o2.5') * single('btts:Y'), 'mais de 2,5 e ambas marcam andam juntos (correlação)');
  assert.ok(both <= Math.min(single('ou:o2.5'), single('btts:Y')) + 1e-12);
  assert.strictEqual(E.comboProb(J, ['nao:existe']), null);
  const t0 = Date.now();
  const sug = E.comboSuggest(J);
  const ms = Date.now() - t0;
  assert.ok(sug.length >= 3, 'há sugestões: ' + sug.length);
  assert.ok(ms < 1500, 'rápido o suficiente para o telemóvel: ' + ms + ' ms');
  const fam = (id) => ({ '1x2': 'res', dc: 'res', mg: 'res', wtn: 'res', cs0: 'res', ou: 'ou', btts: 'btts', th: 'th', ta: 'ta', h1: 'h1', hou: 'hou', half: 'half', h2ou: 'h2ou', h2: 'h2', hb1: 'hb', hb2: 'hb', hbh: 'hbo', hba: 'hbo', par: 'par', tg: 'tg' }[id.split(':')[0]]);
  assert.ok(sug.every((s) => new Set(s.ids.map(fam)).size === s.ids.length), 'no máximo uma seleção por família');
  assert.ok(sug.every((s) => near(s.prob, E.comboProb(J, s.ids), 1e-4)), 'consistente com o cálculo direto');
  assert.ok(sug.every((s) => s.prob > s.indep * 1.05 - 1e-9), 'só seleções que se reforçam');
  const bands = { safe: [0.5, 0.8], mid: [0.28, 0.5], bold: [0.12, 0.28], h2: [0.15, 0.75], h1: [0.15, 0.75], team: [0.15, 0.75], cnt: [0.2, 0.7] };
  assert.ok(sug.every((s) => s.prob >= bands[s.band][0] && s.prob < bands[s.band][1]), 'cada sugestão dentro do seu nível');
  assert.ok(!sug.some((s) => s.ids.includes('ou:o1.5') && s.ids.includes('ou:o2.5')), 'sem redundâncias');
  const usedMarkets = new Set(sug.flatMap((s) => s.ids.map((i) => i.split(':')[0])));
  assert.ok(usedMarkets.size >= 4, 'usa vários mercados: ' + [...usedMarkets].join(','));
  // 2.ª parte e variedade: aparecem mercados da 2.ª parte e nenhuma família domina
  assert.ok(sug.some((s2) => s2.ids.some((i) => /^(h2ou|h2|hb2|hbh|hba):/.test(i))), 'há sugestões com a 2.ª parte');
  const fcount = {}; sug.forEach((s2) => s2.ids.forEach((i) => { const k = i.split(':')[0]; fcount[k] = (fcount[k] || 0) + 1; }));
  assert.ok(Math.max(...Object.values(fcount)) <= Math.ceil(sug.length * 0.5), 'nenhum mercado domina: ' + JSON.stringify(fcount));
  assert.ok(Object.keys(fcount).length >= 8, 'muitos mercados diferentes: ' + Object.keys(fcount).length);
  {
    const r = E.toResult({ home: 3, away: 1 }, { home: 1, away: 1 });
    assert.strictEqual(E.evaluate('h2ou:o1.5', r), true); assert.strictEqual(E.evaluate('h2:1', r), true); // 2.ª parte 2-0
    assert.strictEqual(E.evaluate('hb2:Y', r), false); assert.strictEqual(E.evaluate('hbh:Y', r), true); assert.strictEqual(E.evaluate('hb1:Y', r), true);
    assert.strictEqual(E.evaluate('h2ou:o0.5', E.toResult({ home: 1, away: 0 })), null, 'sem intervalo: null');
    const sum = (k) => E.GROUPS.find((g) => g.key === k).options.reduce((a, o) => a + E.comboProb(J, [o.id]), 0);
    assert.ok(near(sum('h2x2'), 1, 1e-6), 'a 2.ª parte soma 1');
  }
  const pr = E.buildPrediction(strong, weak, null, 'L');
  assert.ok(typeof pr.sh === 'number' && pr.sh > 0, 'a previsão guarda a divisão por partes');
  console.log('ok - construtor de aposta: correlação, incompatíveis, implicações, sugestões');
}

// ---------- estatísticas (xG) e correção de ambas marcam ----------
{
  const bt = (J) => E.comboProb(J, ['btts:Y']);
  const x0 = E.expectedGoals(strong, weak);
  const J0 = E.joint(x0.lh, x0.la, 0.45, 0), J1 = E.joint(x0.lh, x0.la, 0.45, -0.4);
  assert.ok(bt(J1) < bt(J0), 'shift negativo baixa ambas marcam');
  assert.ok(Math.abs(J1.reduce((a, r) => a + r.p, 0) - 1) < 1e-9, 'continua a somar 1');
  // com xG a dizer que a equipa da casa é muito mais ofensiva, sobe o golo esperado dela
  const xs = { h: { f: 2.6, a: 0.6, n: 12 }, a: { f: 0.7, a: 2.0, n: 12 } };
  const a = E.expectedGoals(strong, strong, 'L'), b = E.expectedGoals(strong, strong, 'L', xs);
  assert.ok(b.lh > a.lh && b.xw === 0.5, 'o xG entra no cálculo');
  assert.strictEqual(E.expectedGoals(strong, strong, 'L', { h: { f: 3, a: 3, n: 2 }, a: { f: 3, a: 3, n: 2 } }).xw, 0, 'poucos jogos com xG: ignora');
  const pr = E.buildPrediction(strong, strong, null, 'L', xs);
  assert.deepStrictEqual(pr.st.h, [2.6, 0.6]); assert.strictEqual(pr.rev, E.REV);
  assert.strictEqual(E.buildPrediction(strong, strong, null, 'L').st, undefined);
  console.log('ok - xG e correção de ambas marcam no motor');
}

// ---------- escanteios e cartões ----------
{
  const rows = (f, a) => Array.from({ length: 6 }, () => ({ f, a }));
  const cs = { C: { h: rows(6, 4), a: rows(4, 6) }, K: { h: rows(2.2, 1.8), a: rows(1.8, 2.2) } };
  const pr = E.buildPrediction(strong, weak, null, 'L', null, cs);
  const grp = (k) => pr.groups.find((g) => g.key === k);
  assert.ok(grp('ck') && grp('c1') && grp('kt') && grp('k1'), 'mercados de escanteios e cartões presentes');
  const sum = (k) => grp(k).options.reduce((a, o) => a + o.prob, 0);
  assert.ok(Math.abs(sum('c1') - 1) < 0.005 && Math.abs(sum('k1') - 1) < 0.005, 'quem tem mais soma 1');
  const o95 = grp('ck').options.find((o) => o.id === 'ck:o9.5').prob, u95 = grp('ck').options.find((o) => o.id === 'ck:u9.5').prob;
  assert.ok(Math.abs(o95 + u95 - 1) < 0.003, 'mais + menos = 1 (linha .5)');
  assert.ok(pr.cx[0] > pr.cx[1], 'a casa, que ganha mais escanteios, tem a média maior');
  // sem estatísticas suficientes: sem mercados novos
  assert.ok(!E.buildPrediction(strong, weak, null, 'L', null, { C: { h: rows(6, 4).slice(0, 2), a: rows(4, 6) } }).groups.some((g) => g.key === 'ck'));
  assert.ok(!E.buildPrediction(strong, weak).groups.some((g) => g.key === 'kt'));
  // acertos: depois do jogo, com os escanteios e cartões reais
  const res = E.toResult({ home: 2, away: 1 }, null, { c: [7, 5], k: [2, 3] });
  assert.strictEqual(E.evaluate('ck:o11.5', res), true); assert.strictEqual(E.evaluate('ck:o12.5', res), false);
  assert.strictEqual(E.evaluate('c1:1', res), true); assert.strictEqual(E.evaluate('kt:o4.5', res), true);
  assert.strictEqual(E.evaluate('ck:o9.5', E.toResult({ home: 1, away: 1 })), null, 'sem estatísticas do jogo: null');
  const rs = E.rescore(pr, res);
  assert.strictEqual(rs.groups.find((g) => g.key === 'ck').options.find((o) => o.id === 'ck:o11.5').hit, true);
  // construtor: golos x escanteios x cartões são independentes
  const x = E.expectedGoals(strong, weak), J = E.joint(x.lh, x.la), X = { C: E.countJoint(pr.cx[0], pr.cx[1], 'C'), K: E.countJoint(pr.kx[0], pr.kx[1], 'K') };
  const a = E.comboProb(J, ['ou:o2.5']), b = E.comboProb(J, ['ck:o9.5'], X), c = E.comboProb(J, ['kt:o3.5'], X);
  assert.ok(Math.abs(E.comboProb(J, ['ou:o2.5', 'ck:o9.5', 'kt:o3.5'], X) - a * b * c) < 1e-9);
  assert.strictEqual(E.comboProb(J, ['ck:o9.5']), null, 'sem distribuição de escanteios: null');
  const sug = E.comboSuggest(J, 2, X);
  assert.ok(sug.some((s) => s.band === 'cnt') && sug.every((s) => s.ids.length >= 2));
  assert.ok(sug.filter((s) => s.band === 'cnt').every((s) => s.ids.every((i) => /^(ck|cth|cta|c1|kt|kth|kta|k1):/.test(i))));
  console.log('ok - escanteios e cartões: mercados, acertos, construtor independente');
}

// --- ratings de equipas, ajuste pelos adversários e Dixon-Coles ---
{
  const mkF = (id, h, a, gh, ga) => ({ id, league: { name: 'L' }, state: { short_name: 'FT' },
    participants: [{ id: h, meta: { location: 'home' } }, { id: a, meta: { location: 'away' } }],
    scores: [{ description: 'CURRENT', score: { participant: 'home', goals: gh } }, { description: 'CURRENT', score: { participant: 'away', goals: ga } }] });
  const fx = [];
  let id = 1;
  // equipa 1 é forte (marca muito, sofre pouco); equipa 2 é fraca; 3 e 4 médias
  for (let r = 0; r < 4; r++) for (const [h, a] of [[1, 2], [2, 1], [1, 3], [3, 1], [1, 4], [4, 1], [2, 3], [3, 2], [2, 4], [4, 2], [3, 4], [4, 3]]) {
    const sc = (t) => (t === 1 ? 3 : t === 2 ? 0 : 1);
    fx.push(mkF(id++, h, a, sc(h), sc(a)));
  }
  const R = E.teamRatings(fx);
  assert.ok(R.get(1).att > R.get(3).att && R.get(3).att > R.get(2).att, 'equipa forte tem ataque melhor');
  assert.ok(R.get(1).def < R.get(2).def, 'equipa forte sofre menos do que a fraca (def menor = melhor)');
  const adj = E.adjustForm([{ id: 1, opp: 2, home: true, ts: 1, gf: 2, ga: 0 }, { id: 2, opp: 1, home: true, ts: 0, gf: 2, ga: 0 }], R);
  assert.ok(adj[0].gf < adj[1].gf, 'marcar à equipa fraca vale menos do que marcar à forte');
  assert.deepStrictEqual(E.adjustForm([{ opp: 99, gf: 2, ga: 1 }], R), [{ opp: 99, gf: 2, ga: 1 }], 'adversário desconhecido: sem ajuste');
  assert.strictEqual(E.adjustForm([{ opp: 1, gf: 2, ga: 1 }], R, 0)[0].gf, 2, 'força 0 desliga o ajuste');
  const J0 = E.joint(1.4, 1.1, 0.45, 0, 0), J1 = E.joint(1.4, 1.1, 0.45, 0, -0.1);
  const pS = (J, h, a) => J.filter((r) => r.h === h && r.a === a).reduce((s, r) => s + r.p, 0);
  assert.ok(pS(J1, 0, 0) > pS(J0, 0, 0) && pS(J1, 1, 1) > pS(J0, 1, 1), 'Dixon-Coles: mais 0-0 e 1-1');
  assert.ok(pS(J1, 1, 0) < pS(J0, 1, 0) && pS(J1, 0, 1) < pS(J0, 0, 1), 'Dixon-Coles: menos 1-0 e 0-1');
  assert.ok(Math.abs(J1.reduce((s, r) => s + r.p, 0) - 1) < 1e-9, 'continua a somar 1');
  console.log('ok ratings, ajuste e Dixon-Coles');
}

// ---------- odds das casas dentro da previsão e dica com mais mercados ----------
{
  const J0 = E.joint(1.6, 0.9, 0.45, 0, 0), P0 = (ids) => E.comboProb(J0, ids), od = (p) => +((1 / p) * 0.97).toFixed(2);
  const odds = { bk: 'Pinnacle', m: { '1x2:1': od(P0(['1x2:1'])), '1x2:X': od(P0(['1x2:X'])), '1x2:2': od(P0(['1x2:2'])), 'ou:o2.5': od(P0(['ou:o2.5'])), 'ou:u2.5': od(P0(['ou:u2.5'])), 'ou:o3.5': od(P0(['ou:o3.5'])), 'ou:u3.5': od(P0(['ou:u3.5'])) } };
  const mk = E.marketGoals(odds);
  assert.ok(mk && Math.abs(mk.lh - 1.6) < 0.03 && Math.abs(mk.la - 0.9) < 0.03, 'recupera os golos esperados a partir das odds: ' + JSON.stringify(mk));
  assert.strictEqual(E.marketGoals({ m: { '1x2:1': 1.5 } }), null, 'odds insuficientes: null');
  assert.strictEqual(E.marketGoals({ m: { '1x2:1': 1.5, '1x2:X': 9, '1x2:2': 9, 'ou:o2.5': 3.5, 'ou:u2.5': 1.3 } }), null, 'odds incoerentes: null');
  // as odds dizem que o jogo é de muitos golos; o modelo (forma fraca) diz o contrário: a previsão aproxima-se das odds
  const lowForm = Array.from({ length: 6 }, () => ({ gf: 0, ga: 1, home: true })), noMk = E.buildPrediction(lowForm, lowForm, null, 'L');
  const hi = E.marketGoals({ bk: 'X', m: { '1x2:1': 2.6, '1x2:X': 3.6, '1x2:2': 2.7, 'ou:o2.5': 1.45, 'ou:u2.5': 2.8, 'ou:o3.5': 2.3, 'ou:u3.5': 1.65 } });
  const withMk = E.buildPrediction(lowForm, lowForm, null, 'L', null, null, null, null, hi);
  const o25 = (pr) => pr.groups.find((g) => g.key === 'ou').options.find((o) => o.id === 'ou:o2.5').prob;
  assert.ok(o25(withMk) > o25(noMk) + 0.05, 'mais de 2,5 sobe com as odds: ' + o25(noMk) + ' -> ' + o25(withMk));
  assert.ok(withMk.mk && withMk.mk.w === 0.6 && !noMk.mk, 'a previsão guarda o uso das odds');
  assert.deepStrictEqual(E.buildPrediction(lowForm, lowForm, null, 'L', null, null, null, null, null).xg, noMk.xg, 'sem odds nada muda');
  // a dica principal vem de muitos mercados e respeita o teto
  const ids = new Set();
  for (const [a, b] of [[1.0, 1.0], [2.2, 0.5], [0.8, 1.6], [1.5, 1.4], [0.7, 0.6], [2.0, 1.9]]) {
    const f = (g, k) => Array.from({ length: 6 }, () => ({ gf: g, ga: k, home: true }));
    const pr = E.buildPrediction(f(a, b), f(b, a), null, 'L');
    assert.ok(pr.best.prob <= 0.72 + 1e-9, 'abaixo do teto: ' + pr.best.prob);
    ids.add(pr.best.id.split(':')[0]);
  }
  assert.ok(ids.size >= 2, 'a dica varia de mercado: ' + [...ids].join(','));
  console.log('ok - odds da casa na previsão e dica com mais mercados');
}

// ---------- área "Grandes": valor da equipa e escolha de equipas grandes em boa fase ----------
{
  const sq = (n, v) => Array.from({ length: n }, (_, i) => ['p' + i, 'M', v * 1e6, 'J' + i]);
  assert.strictEqual(E.teamValue(sq(20, 50)), 700, '14 mais valiosos x 50 M€');
  assert.strictEqual(E.teamValue(sq(5, 50)), null, 'plantel curto: sem valor');
  const now = Date.parse('2026-12-05T12:00:00Z'), at = (h) => new Date(now + h * 3600000).toISOString();
  const grp = (w, dcw) => [{ key: '1x2', options: [{ id: '1x2:1', prob: w }, { id: '1x2:X', prob: 0.2 }, { id: '1x2:2', prob: 0.1 }] }, { key: 'dc', options: [{ id: 'dc:1X', prob: dcw }, { id: 'dc:X2', prob: 0.3 }] }];
  const mk = (id, h, a, hrs, val, form, w, dcw, extra) => ({ id, startingAt: at(hrs), finished: false, value: val, home: { name: h, form }, away: { name: a, form: ['D', 'D', 'E', 'V', 'D'] }, prediction: { groups: grp(w, dcw) }, ...(extra || {}) });
  const V = ['V', 'V', 'V', 'E', 'V'];
  const ms = [mk(1, 'Grande A', 'X', 3, [800, 50], V, 0.7, 0.9), mk(2, 'Pequena', 'Y', 4, [30, 20], V, 0.8, 0.95), mk(3, 'Grande B', 'Z', 30, [500, 50], ['D', 'D', 'V', 'E', 'D'], 0.7, 0.9),
    mk(4, 'Grande C', 'W', 50, [400, 60], V, 0.45, 0.72), mk(5, 'Grande D', 'W', 10, [400, 60], V, 0.3, 0.5), mk(6, 'Grande E', 'W', 100, [900, 60], V, 0.8, 0.9), mk(7, 'Grande F', 'W', 5, [900, 60], V, 0.8, 0.9, { finished: true }),
    { ...mk(8, 'Fora', 'Visitante Grande', 6, [40, 700], V, 0.1, 0.2), away: { name: 'Visitante Grande', form: V }, prediction: { groups: [{ key: '1x2', options: [{ id: '1x2:1', prob: 0.1 }, { id: '1x2:2', prob: 0.66 }] }, { key: 'dc', options: [{ id: 'dc:X2', prob: 0.85 }] }] } }];
  const r = E.bigPicks(ms, { now });
  assert.deepStrictEqual(r.map((c) => c.m.id), [4, 1, 8], 'só grandes, em boa fase, com chance suficiente, por ordem de chance: ' + r.map((c) => c.m.id));
  assert.strictEqual(r[1].label, 'Grande A vence'); assert.strictEqual(r[2].label, 'Visitante Grande vence');
  assert.strictEqual(r[0].label, 'Grande C ou empate', 'vitória pouco provável: ela ou empate');
  assert.ok(!r.some((c) => [2, 3, 5, 6, 7].includes(c.m.id)), 'fora: equipa pequena, má fase, chance baixa, depois das 72 h, já terminado');
  assert.ok(E.bigPicks(ms, { now, minValue: 150 }).length >= r.length && E.bigPicks(ms, { now, minValue: 850 }).length === 0, 'o nível de valor muda a lista');
  assert.deepStrictEqual(E.bigPicks([{ ...ms[0], value: undefined }], { now }), [], 'sem valor de plantel: fora');
  console.log('ok - área Grandes: valor da equipa e escolha');
}

// Grandes sem valores de plantel (football-data.org): escalão por nome da equipa
{
  const assert2 = require('assert');
  assert2.strictEqual(E.tierValue('PSG'), 900);
  assert2.strictEqual(E.tierValue('Paris FC'), 0);
  assert2.strictEqual(E.tierValue('Man City'), 900);
  assert2.strictEqual(E.tierValue('Atlético Madrid'), 400);
  const g = (id, p) => ({ id, label: id, prob: p, hit: null });
  const m = { id: 9, startingAt: new Date(Date.now() + 5 * 3600000).toISOString(), finished: false, home: { name: 'PSG', form: ['V', 'V', 'V', 'E', 'V'] }, away: { name: 'Paris FC', form: ['D', 'D', 'E', 'D', 'V'] },
    prediction: { groups: [{ key: '1x2', options: [g('1x2:1', 0.72), g('1x2:X', 0.18), g('1x2:2', 0.1)] }, { key: 'dc', options: [g('dc:1X', 0.9), g('dc:X2', 0.28)] }] } };
  const r = E.bigPicks([m], { minValue: 600 });
  assert2.strictEqual(r.length, 1); assert2.strictEqual(r[0].team, 'PSG'); assert2.strictEqual(r[0].approx, true);
  console.log('ok  Grandes por escalão de equipa famosa');
}

{
  const mkf = (id, h, a, gh, ga, ht) => ({ id, starting_at: '2026-12-0' + id + ' 15:00:00', state: { short_name: 'FT' }, league: { name: 'Liga' },
    participants: [{ id: h[0], name: h[1], meta: { location: 'home' } }, { id: a[0], name: a[1], meta: { location: 'away' } }],
    scores: [{ description: 'CURRENT', score: { goals: gh, participant: 'home' } }, { description: 'CURRENT', score: { goals: ga, participant: 'away' } }, { description: '1ST_HALF', score: { goals: ht[0], participant: 'home' } }, { description: '1ST_HALF', score: { goals: ht[1], participant: 'away' } }] });
  const L = E.lastGames(1, [mkf(1, [1, 'A'], [2, 'B'], 2, 1, [1, 0]), mkf(2, [3, 'C'], [1, 'A'], 0, 0, [0, 0])], 5);
  require('assert').deepStrictEqual(L, [{ d: '2026-12-02', o: 'C', h: false, s: [0, 0], ht: [0, 0], l: 'Liga' }, { d: '2026-12-01', o: 'B', h: true, s: [2, 1], ht: [1, 0], l: 'Liga' }]);
  console.log('ok  lastGames (resultado de cada jogo recente)');
}

{ // caudas mais pesadas: mais probabilidade em 0-0 e em 5+ golos, soma continua 1, média igual
  const a = E.joint(1.5, 1.3, 0.44, 0, 0, 0, 1), b = E.joint(1.5, 1.3, 0.44, 0, 0, 0.1, 1);
  const s = (J, f) => J.reduce((x, r) => x + (f(r) ? r.p : 0), 0), mean = (J) => J.reduce((x, r) => x + r.p * (r.h + r.a), 0);
  require('assert').ok(Math.abs(s(b, () => true) - 1) < 1e-9);
  require('assert').ok(Math.abs(mean(a) - mean(b)) < 0.02);
  require('assert').ok(s(b, (r) => r.h + r.a >= 5) > s(a, (r) => r.h + r.a >= 5));
  require('assert').ok(s(b, (r) => r.h + r.a === 0) > s(a, (r) => r.h + r.a === 0));
  console.log('ok  goalVar: caudas mais pesadas');
}
