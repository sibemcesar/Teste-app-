'use strict';
// Teste (não grava nada), dois candidatos para melhorar o modelo Poisson atual:
//  A) Poisson bivariado: os golos das duas equipas partilham uma parte comum (lambda3 = c * raiz(lh*la)), o que aumenta os empates e os 1-1.
//     Mantém os golos esperados do modelo atual (p.xg). "c" é ajustado só com jogos anteriores, em blocos de tempo.
//  B) Ensemble: mistura do 1X2 do Poisson atual com o do Elo e o do bivariado, com pesos ajustados só com jogos anteriores.
// Mede a log-verosimilhança do 1X2 (e do mais/menos 2,5 e ambas marcam) contra o modelo atual, nos mesmos jogos (ligas, as duas equipas com 10+ jogos antes).
// Correr: FOOTBALLDATA_TOKEN=... node scripts/biv_ens.js        (FAKE=1 usa dados inventados para testar o código)
const E = require('../lib/engine');

function fakePool() { // 4 ligas inventadas com forças reais diferentes
  let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const pois = (l) => { let k = 0, p = Math.exp(-l), s = p, u = rnd(); while (u > s) { k++; p *= l / k; s += p; } return k; };
  const out = []; let id = 1;
  for (let L = 0; L < 3; L++) {
    const T = 16, att = [], def = [];
    for (let i = 0; i < T; i++) { att.push(Math.exp((rnd() - 0.5) * 0.6)); def.push(Math.exp((rnd() - 0.5) * 0.6)); }
    for (let r = 0; r < 24; r++) for (let i = 0; i < T; i += 2) {
      const a = (i + r) % T, b = (i + 1 + 2 * r) % T; if (a === b) continue;
      const hg = pois(1.35 * 1.25 * att[a] * def[b]), ag = pois(1.35 * att[b] * def[a]);
      out.push({ id: id++, starting_at: new Date(Date.UTC(2026, 7, 10) + r * 4 * 86400000).toISOString().replace('T', ' ').slice(0, 19), state: { short_name: 'FT' }, league: { name: 'Liga ' + L },
        participants: [{ id: L * 100 + a, name: 'T' + a, meta: { location: 'home' } }, { id: L * 100 + b, name: 'T' + b, meta: { location: 'away' } }],
        scores: [{ description: 'CURRENT', score: { goals: hg, participant: 'home' } }, { description: 'CURRENT', score: { goals: ag, participant: 'away' } }] });
    }
  }
  return out;
}


const FACT = [1]; for (let i = 1; i < 30; i++) FACT.push(FACT[i - 1] * i);
const pois = (l, k) => (k < 0 ? 0 : Math.exp(-l) * Math.pow(l, k) / FACT[k]);
// probabilidades do Poisson bivariado: X = X1 + Z, Y = Y1 + Z (Z comum), com médias totais lh e la
function biv(lh, la, c) {
  const l3 = Math.min(c * Math.sqrt(lh * la), 0.95 * Math.min(lh, la)), a = lh - l3, b = la - l3, N = 11;
  let p1 = 0, px = 0, p2 = 0, o25 = 0, bt = 0, tot = 0;
  for (let x = 0; x < N; x++) for (let y = 0; y < N; y++) {
    let v = 0; for (let z = 0; z <= Math.min(x, y); z++) v += pois(l3, z) * pois(a, x - z) * pois(b, y - z);
    tot += v; if (x > y) p1 += v; else if (x === y) px += v; else p2 += v; if (x + y >= 3) o25 += v; if (x > 0 && y > 0) bt += v;
  }
  return { r: [p1 / tot, px / tot, p2 / tot], o25: o25 / tot, bt: bt / tot };
}

(async () => {
  const pool = (process.env.FAKE ? fakePool() : await require('../lib/providers/footballdata').loadPool()).filter((f) => E.isFinished(f));
  pool.sort((a, b) => E.kickoffTs(a) - E.kickoffTs(b));
  const byTeam = new Map();
  for (const f of pool) for (const p of f.participants) { if (!byTeam.has(p.id)) byTeam.set(p.id, []); byTeam.get(p.id).push(f); }
  const games = pool.map((f) => { const s = E.sides(f), g = E.goalsFrom(f); return s.home && s.away && g ? { f, h: s.home.id, a: s.away.id, hg: g.home, ag: g.away, t: E.kickoffTs(f), lg: (f.league && f.league.name) || '' } : null; }).filter(Boolean);
  // Elo (K=20) corrido jogo a jogo, diferença ANTES de cada jogo
  const dElo = new Map(), R = new Map(), get = (id) => (R.has(id) ? R.get(id) : 1500);
  for (const g of games) {
    const rh = get(g.h), ra = get(g.a); dElo.set(g.f.id, rh - ra);
    const we = 1 / (1 + Math.pow(10, -(rh + 60 - ra) / 400)), w = g.hg > g.ag ? 1 : g.hg === g.ag ? 0.5 : 0;
    const d = Math.abs(g.hg - g.ag), G = d <= 1 ? 1 : d === 2 ? 1.5 : (11 + d) / 8;
    R.set(g.h, rh + 20 * G * (w - we)); R.set(g.a, ra - 20 * G * (w - we));
  }
  const sig = (x) => 1 / (1 + Math.exp(-x));
  const elo1x2 = (d, H, s, c) => { const x = ((d + H) / 400) * Math.LN10 * s; const p1 = sig(x - c), p2 = sig(-x - c); return [p1, Math.max(1 - p1 - p2, 1e-6), p2]; };
  const rows = [];
  for (const g of games) {
    if (/champions/i.test(g.lg)) continue;
    const hp = byTeam.get(g.h).filter((x) => E.kickoffTs(x) < g.t), ap = byTeam.get(g.a).filter((x) => E.kickoffTs(x) < g.t);
    if (hp.length < 10 || ap.length < 10) continue;
    const p = E.buildPrediction(E.formOf(g.h, hp, E.FORM_N), E.formOf(g.a, ap, E.FORM_N), null, g.lg, null, null, null, null, null);
    const o = p && p.groups.find((x) => x.key === '1x2'); if (!o || !p.xg) continue;
    const pick = (id) => { for (const gr of p.groups) for (const q of gr.options) if (q.id === id) return q.prob; return null; };
    rows.push({ t: g.t, y: g.hg > g.ag ? 0 : g.hg === g.ag ? 1 : 2, o25: g.hg + g.ag >= 3 ? 1 : 0, bt: g.hg > 0 && g.ag > 0 ? 1 : 0,
      base: o.options.map((x) => x.prob), bo25: pick('ou:o2.5'), bbt: pick('btts:Y'), xg: p.xg, d: dElo.get(g.f.id) });
  }
  const ll = (p, y) => Math.log(Math.max(p[y], 1e-9));
  const ll2 = (p, y) => Math.log(Math.max(y ? p : 1 - p, 1e-9));
  const norm = (q) => { const s = q[0] + q[1] + q[2]; return q.map((x) => x / s); };
  const CS = [0, 0.05, 0.1, 0.15, 0.2, 0.3, 0.4, 0.5];
  // pré-calcula o bivariado para cada c
  rows.forEach((r) => { r.bv = CS.map((c) => biv(r.xg[0], r.xg[1], c)); });
  function fitBiv(tr) { let best = null; CS.forEach((c, ci) => { const v = tr.reduce((s, r) => s + ll(r.bv[ci].r, r.y), 0) / tr.length; if (!best || v > best.v) best = { v, ci, c }; }); return best; }
  function fitElo(tr) { let best = null; for (const H of [0, 40, 80, 120]) for (const s of [0.6, 0.8, 1, 1.2, 1.4]) for (let c = 0.1; c <= 0.91; c += 0.1) { const v = tr.reduce((s2, r) => s2 + ll(elo1x2(r.d, H, s, c), r.y), 0) / tr.length; if (!best || v > best.v) best = { v, H, s, c }; } return best; }
  // pesos do ensemble (base, elo, bivariado) numa grelha de 0,1, ajustados no treino
  function fitW(tr, eloP, bivP) {
    let best = null;
    for (let a = 0; a <= 10; a++) for (let b = 0; a + b <= 10; b++) {
      const w = [a / 10, b / 10, (10 - a - b) / 10]; let v = 0;
      tr.forEach((r, i) => { v += ll(norm(r.base.map((x, k) => w[0] * x + w[1] * eloP[i][k] + w[2] * bivP[i][k])), r.y); });
      v /= tr.length; if (!best || v > best.v) best = { v, w };
    }
    return best;
  }
  const NB = 5, sz = Math.floor(rows.length / NB);
  const out = { biv: [], bivMix: [], ensBE: [], ensAll: [], f73: [], f55: [], f3: [], o25b: [], o25v: [], btb: [], btv: [] };
  console.log('jogos de liga avaliados:', rows.length, '| ll média do modelo atual (1X2):', (rows.reduce((s, r) => s + ll(r.base, r.y), 0) / rows.length).toFixed(4));
  for (let k = 1; k < NB; k++) {
    const tr = rows.slice(0, k * sz), te = rows.slice(k * sz, k === NB - 1 ? rows.length : (k + 1) * sz);
    const fb = fitBiv(tr), fe = fitElo(tr);
    const eloTr = tr.map((r) => elo1x2(r.d, fe.H, fe.s, fe.c)), bivTr = tr.map((r) => r.bv[fb.ci].r);
    const fw = fitW(tr, eloTr, bivTr), fw2 = fitW(tr, eloTr, tr.map((r) => r.base)); // fw2: só base+elo (o 3.º componente repete a base)
    console.log('bloco', k, 'treino', tr.length, '-> c bivariado', fb.c, '| Elo H', fe.H, 'esc', fe.s, 'emp', fe.c.toFixed(1), '| pesos base/elo/biv', fw.w.join('/'));
    for (const r of te) {
      const b = ll(r.base, r.y), e = elo1x2(r.d, fe.H, fe.s, fe.c), v = r.bv[fb.ci];
      out.biv.push(ll(v.r, r.y) - b);
      out.bivMix.push(ll(norm(r.base.map((x, i) => 0.5 * x + 0.5 * v.r[i])), r.y) - b);
      out.f73.push(ll(norm(r.base.map((x, i) => 0.7 * x + 0.3 * e[i])), r.y) - b);
      out.f55.push(ll(norm(r.base.map((x, i) => 0.5 * x + 0.5 * e[i])), r.y) - b);
      out.f3.push(ll(norm(r.base.map((x, i) => 0.5 * x + 0.25 * e[i] + 0.25 * v.r[i])), r.y) - b);
      out.ensBE.push(ll(norm(r.base.map((x, i) => fw2.w[0] * x + fw2.w[1] * e[i] + fw2.w[2] * r.base[i])), r.y) - b);
      out.ensAll.push(ll(norm(r.base.map((x, i) => fw.w[0] * x + fw.w[1] * e[i] + fw.w[2] * v.r[i])), r.y) - b);
      if (r.bo25 != null) { out.o25b.push(ll2(r.bo25, r.o25)); out.o25v.push(ll2(v.o25, r.o25)); }
      if (r.bbt != null) { out.btb.push(ll2(r.bbt, r.bt)); out.btv.push(ll2(v.bt, r.bt)); }
    }
  }
  const st = (a) => { const n = a.length, m = a.reduce((x, y) => x + y, 0) / n, se = Math.sqrt(a.reduce((x, y) => x + (y - m) ** 2, 0) / (n - 1) / n); return (m >= 0 ? '+' : '') + m.toFixed(4) + ' ± ' + se.toFixed(4); };
  const dif = (a, b) => st(a.map((x, i) => b[i] - x));
  console.log('\nganho por jogo no 1X2 contra o modelo atual (± erro-padrão), em', out.biv.length, 'jogos de teste');
  console.log('A) Bivariado sozinho                ', st(out.biv));
  console.log('A) 50% atual + 50% bivariado        ', st(out.bivMix));
  console.log('B) pesos ajustados atual + Elo      ', st(out.ensBE));
  console.log('B) fixo 70% atual + 30% Elo         ', st(out.f73));
  console.log('B) fixo 50% atual + 50% Elo         ', st(out.f55));
  console.log('B) fixo 50% atual+25% Elo+25% biv   ', st(out.f3));
  console.log('B) pesos ajustados + bivariado      ', st(out.ensAll));
  console.log('\nmercados de golos (bivariado menos modelo atual, log-verosimilhança por jogo)');
  console.log('Mais de 2,5 golos                   ', dif(out.o25b, out.o25v), '(n', out.o25b.length + ')');
  console.log('Ambas marcam                        ', dif(out.btb, out.btv), '(n', out.btb.length + ')');
})().catch((e) => { console.error(e); process.exit(1); });
