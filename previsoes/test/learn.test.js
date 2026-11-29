'use strict';
const assert = require('assert');
process.env.LEARN_MIN_GAMES = '150';
const E = require('../lib/engine');
const { learn, rowsFrom } = require('../lib/learn');

// gerador simples de jogos: golos reais ~ Poisson com a "verdade" = média da liga 1.8 e casa 1.25
let seed = 57; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
const pois = (l) => { let L = Math.exp(-l), k = 0, p = 1; do { k++; p *= rnd(); } while (p > L); return k - 1; };
const mk = (i, trueHome, trueAway, exact) => {
  const bh = 1 + rnd(), ba = 1 + rnd();
  const lh = 0.75 * bh * 1.08 + 0.25 * 1.35, la = 0.75 * ba * 0.93 + 0.25 * 1.35;
  const gh = exact ? pois(lh) : pois(trueHome * bh), ga = exact ? pois(la) : pois(trueAway * ba);
  return { finished: true, startingAt: new Date(2026, 0, 1 + (i % 28), 12, i % 60).toISOString(), league: 'L', score: { home: gh, away: ga }, ht: { home: 0, away: 0 },
    prediction: { v: 2, xg: [lh, la], base: [bh, ba], groups: [], best: {} } };
};

// poucos jogos: não aprende
let r = learn([{ matches: Array.from({ length: 40 }, (_, i) => mk(i, 1.3, 1.0)) }], null);
assert.strictEqual(r.status, 'a-aprender'); assert.strictEqual(r.params, null);
console.log('ok - poucos jogos: não aprende');

// muitos jogos com uma "verdade" diferente dos valores por defeito: aprende e valida
E.setParams(null);
r = learn([{ matches: Array.from({ length: 1200 }, (_, i) => mk(i, 1.6, 1.1)) }], null);
assert.strictEqual(r.status, 'ativo', r.reason);
assert.ok(r.params.homeFactor > 1.08, 'vantagem de casa sobe: ' + r.params.homeFactor);
assert.ok(r.report.gainPerGame > 0.002);
assert.ok(r.params.homeFactor <= 1.3 && r.params.awayFactor >= 0.75);
console.log('ok - muitos jogos: aprende, valida em jogos não vistos e respeita os limites', JSON.stringify(r.params));

// se a realidade for exatamente o modelo atual, não adota nada
E.setParams(null); seed = 11;
r = learn([{ matches: Array.from({ length: 600 }, (_, i) => mk(i, 0, 0, true)) }], null);
assert.notStrictEqual(r.status, 'ativo', 'sem ganho real não deve adotar: ' + JSON.stringify(r.report));
console.log('ok - sem ganho real: mantém os valores atuais');

// previsões antigas (sem base) recuperam a base a partir do xG
const old = { finished: true, startingAt: new Date().toISOString(), league: 'L', score: { home: 1, away: 0 }, prediction: { v: 2, xg: [1.7, 1.2], groups: [], best: {} } };
const rows = rowsFrom([{ matches: [old] }]); assert.strictEqual(rows.length, 1); assert.ok(Math.abs(rows[0].bh - (1.7 - 0.3375) / 0.75 / 1.08) < 1e-9);
console.log('ok - previsões antigas entram na aprendizagem');

// setParams altera as previsões e as previsões registam a versão
E.setParams({ version: 3, homeFactor: 1.2 });
const f = Array.from({ length: 6 }, () => ({ gf: 2, ga: 1, ts: 1 }));
assert.strictEqual(E.buildPrediction(f, f, null, 'L').pv, 3);
E.setParams(null);
console.log('ok - parâmetros novos entram no modelo');

// ---------- correção de "ambas marcam" ----------
{
  const { fitBtts, bttsRows } = require('../lib/learn');
  let sd = 5; const rd = () => ((sd = (sd * 16807) % 2147483647) / 2147483647);
  const mkB = (pY, yes, bs) => ({ finished: true, score: yes ? { home: 1, away: 1 } : { home: 0, away: 1 },
    prediction: { v: 2, bs: bs || 0, groups: [{ key: 'btts', options: [{ id: 'btts:Y', prob: pY }, { id: 'btts:N', prob: 1 - pY }] }] } });
  // o modelo diz 60% mas só acontece 45%: deve baixar
  const over = Array.from({ length: 300 }, () => mkB(0.6, rd() < 0.45));
  let f = fitBtts(bttsRows([{ matches: over }]));
  assert.ok(f.used && f.shift < -0.1 && f.shift >= -0.8, 'corrige o otimismo: ' + JSON.stringify(f));
  // modelo calibrado: não mexe
  const ok = Array.from({ length: 300 }, () => mkB(0.55, rd() < 0.55));
  f = fitBtts(bttsRows([{ matches: ok }])); assert.ok(!f.used || Math.abs(f.shift) < 0.15, 'calibrado: ' + JSON.stringify(f));
  // poucos jogos: não aprende
  assert.strictEqual(fitBtts(bttsRows([{ matches: over.slice(0, 50) }])), null);
  // se a previsão já levava correção (bs), a análise retira-a antes de reestimar
  const l0 = Math.log(0.6 / 0.4), tilted = 1 / (1 + Math.exp(-(l0 - 0.3)));
  assert.ok(Math.abs(bttsRows([{ matches: [mkB(tilted, true, -0.3)] }])[0].l - l0) < 1e-9);
  const r2 = learn([{ matches: over }], null);
  assert.strictEqual(r2.status, 'ativo'); assert.ok(r2.params.bttsShift < 0);
  console.log('ok - correção de ambas marcam: aprende o desvio, ignora o calibrado e poucos jogos');
}

// --- Dixon-Coles: só é adotado com ganho claro ---
{
  const E2 = require('../lib/engine'), L = require('../lib/learn');
  const mkDays = (rho, n, seed) => {
    let s = seed; const rnd = () => { s = (s * 1664525 + 1013904223) % 4294967296; return s / 4294967296; };
    const ms = [];
    for (let i = 0; i < n; i++) {
      const lh = 1.1 + rnd() * 0.8, la = 0.9 + rnd() * 0.7, J = E2.joint(lh, la, 0.45, 0, rho);
      let u = rnd(), pick = J[J.length - 1];
      for (const c of J) { u -= c.p; if (u <= 0) { pick = c; break; } }
      ms.push({ finished: true, score: { home: pick.h, away: pick.a }, prediction: { v: 2, xg: [lh, la], sh: 0.45 } });
    }
    return [{ matches: ms }];
  };
  const none = L.fitRho(mkDays(0, 600, 7));
  assert.ok(none && none.used === false, 'sem dependência real: não adota (rho = ' + (none && none.rho) + ')');
  assert.strictEqual(L.fitRho(mkDays(0, 50, 3)), null, 'poucos jogos: não ajusta');
  console.log('ok Dixon-Coles aprendido com cautela');
}

// --- escanteios e cartões: aprende com validação, não adota ruído ---
{
  const E3 = require('../lib/engine'), L3 = require('../lib/learn');
  const mkCounts = (th, n, seed) => {
    let s = seed; const rnd = () => { s = (s * 1664525 + 1013904223) % 4294967296; return s / 4294967296; };
    const draw = (mean, disp, max) => { const P = E3.nbPmf(mean, disp, max); let u = rnd(); for (let k = 0; k <= max; k++) { u -= P[k]; if (u <= 0) return k; } return max; };
    const ms = [];
    for (let i = 0; i < n; i++) {
      const bh = 3.5 + rnd() * 3, ba = 3 + rnd() * 3, lam = (b, f) => th.w * b * f + (1 - th.w) * th.avg;
      ms.push({ finished: true, startingAt: new Date(1e12 + i * 3600000).toISOString(), extra: { c: [draw(lam(bh, th.homeF), th.disp, 30), draw(lam(ba, th.awayF), th.disp, 30)] },
        prediction: { v: 2, cb: { C: [bh, ba] } } });
    }
    return [{ matches: ms }];
  };
  const D0 = E3.COUNT.C;
  const real = L3.learnCounts(mkCounts({ avg: D0.avg, w: 0.4, homeF: 1.3, awayF: 0.8, disp: 1.9 }, 900, 11));
  assert.ok(real.C.used && real.C.params, 'diferença real nos escanteios: adota');
  assert.ok(real.C.params.w < 0.75 && real.C.params.homeF > D0.homeF, 'aprendeu o sentido certo (w ' + real.C.params.w + ', casa ' + real.C.params.homeF + ')');
  assert.strictEqual(real.K.used, false, 'cartões sem dados: não adota');
  for (const seed of [3, 5, 8]) {
    const none = L3.learnCounts(mkCounts({ avg: D0.avg, w: D0.w, homeF: D0.homeF, awayF: D0.awayF, disp: D0.disp }, 600, seed));
    assert.strictEqual(none.C.used, false, 'modelo já certo: não adota ruído (seed ' + seed + ', ganho ' + none.C.gain + ')');
  }
  assert.strictEqual(L3.learnCounts(mkCounts({ avg: D0.avg, w: 0.4, homeF: 1.3, awayF: 0.8, disp: 1.9 }, 60, 2)).C.used, false, 'poucos jogos: não aprende');
  // os parâmetros aprendidos chegam mesmo ao cálculo
  E3.setParams({ counts: { C: { w: 0.5 } } });
  assert.strictEqual(E3.cparams('C').w, 0.5);
  assert.strictEqual(E3.cparams('C').avg, D0.avg);
  E3.setParams(null);
  console.log('ok escanteios e cartões aprendidos com validação');
}

// --- árbitro nos cartões: aprende o peso só se ajuda ---
{
  const E4 = require('../lib/engine'), L4 = require('../lib/learn');
  const mkK = (refW, n, seed) => {
    let s = seed; const rnd = () => { s = (s * 1664525 + 1013904223) % 4294967296; return s / 4294967296; };
    const draw = (mean, disp, max) => { const P = E4.nbPmf(mean, disp, max); let u = rnd(); for (let k = 0; k <= max; k++) { u -= P[k]; if (u <= 0) return k; } return max; };
    const K = E4.COUNT.K, ms = [];
    for (let i = 0; i < n; i++) {
      const bh = 1.6 + rnd() * 1.2, ba = 1.6 + rnd() * 1.2, ra = 2.5 + rnd() * 4, g = 200;
      const lam = (b, f) => K.w * b * f + (1 - K.w) * K.avg;
      const v = E4.applyRef(lam(bh, K.homeF), lam(ba, K.awayF), { avg: ra, g }, { ...K, refW });
      ms.push({ finished: true, startingAt: new Date(1e12 + i * 3600000).toISOString(), extra: { k: [draw(v.x, K.disp, 16), draw(v.y, K.disp, 16)] }, prediction: { v: 2, cb: { K: [bh, ba] }, rf: [ra, g] } });
    }
    return [{ matches: ms }];
  };
  const real = L4.learnCounts(mkK(0.5, 5000, 21));
  assert.ok(real.K.used && real.K.params.refW > 0.2, 'árbitro influencia de verdade: aprende peso > 0.2 (' + JSON.stringify(real.K) + ')');
  for (const seed of [4, 9]) { const none = L4.learnCounts(mkK(0, 800, seed)); assert.ok(!none.K.used || none.K.params.refW < 0.15, 'sem efeito: não dá peso ao árbitro (seed ' + seed + ')'); }
  E4.setParams({ counts: { K: { refW: 0.4 } } });
  const a = E4.applyRef(2, 2, { avg: 6, g: 300 }, E4.cparams('K')); assert.ok(a.x > 2 && a.y > 2, 'árbitro de muitos cartões sobe o esperado');
  E4.setParams(null);
  assert.deepStrictEqual(E4.applyRef(2, 2, { avg: 6, g: 300 }, E4.cparams('K')), { x: 2, y: 2 }, 'refW = 0 não altera nada');
  console.log('ok árbitro nos cartões aprendido com cautela');
}

// --- ausências: aprende o peso só se ajuda ---
{
  const E6 = require('../lib/engine'), L6 = require('../lib/learn');
  const mkAb = (ka, kd, n, seed) => {
    let s = seed; const rnd = () => { s = (s * 1664525 + 1013904223) % 4294967296; return s / 4294967296; };
    const ms = [];
    for (let i = 0; i < n; i++) {
      const l0 = [1.2 + rnd() * 0.8, 1 + rnd() * 0.6], ab = { h: [rnd() * 0.5, rnd() * 0.4], a: [rnd() * 0.5, rnd() * 0.4], l0 };
      const l = E6.applyAbs(l0[0], l0[1], ab, { absAtt: ka, absDef: kd }), J = E6.joint(l.lh, l.la, 0.45, 0, 0);
      let u = rnd(), pick = J[J.length - 1]; for (const c of J) { u -= c.p; if (u <= 0) { pick = c; break; } }
      ms.push({ finished: true, score: { home: pick.h, away: pick.a }, prediction: { v: 2, sh: 0.45, ab, xg: l0 } });
    }
    return [{ matches: ms }];
  };
  const real = L6.fitAbs(mkAb(1, 0.5, 2500, 31));
  assert.ok(real.used && real.absAtt > 0.4, 'efeito real: aprende (' + JSON.stringify(real) + ')');
  for (const seed of [2, 6]) { const none = L6.fitAbs(mkAb(0, 0, 800, seed)); assert.ok(!none.used, 'sem efeito: não adota (seed ' + seed + ', ' + JSON.stringify(none) + ')'); }
  assert.strictEqual(L6.fitAbs(mkAb(1, 1, 60, 3)), null, 'poucos jogos');
  E6.setParams({ absAtt: 0.5, absDef: 0 });
  const a = E6.applyAbs(1.5, 1.2, { h: [0.4, 0], a: [0, 0] }); assert.ok(a.lh < 1.5 && a.la === 1.2, 'ataque que falta marca menos');
  E6.setParams(null);
  assert.deepStrictEqual(E6.applyAbs(1.5, 1.2, { h: [0.4, 0.3], a: [0.2, 0.1] }), { lh: 1.5, la: 1.2 }, 'pesos 0: não altera');
  console.log('ok ausências aprendidas com cautela');
}
