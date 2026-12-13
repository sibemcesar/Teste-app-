'use strict';
// Aprendizagem: ajusta os parâmetros do modelo com os resultados já conhecidos.
// Regras de segurança:
//  - só aprende com amostra suficiente (MIN_GAMES jogos terminados);
//  - cada valor é puxado para o valor por defeito quando há poucos dados e fica dentro de limites;
//  - validação "walk-forward": ajusta nos jogos mais antigos e testa nos mais recentes.
//    Os parâmetros novos só são adotados se previrem melhor do que os atuais nesse teste.
//  - previsões já registadas nunca são alteradas: os parâmetros novos só valem para jogos novos.
const E = require('./engine');
const D = E.DEFAULTS;

const MIN_GAMES = Number(process.env.LEARN_MIN_GAMES) || 150;
const MIN_HT = 100;
const MIN_LEAGUE = 40;
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
const shrinkTo = (val, def, n, k = 150) => def + (val - def) * (n / (n + k));

// Linhas de treino: um jogo terminado com previsão v2 → forma base, golos reais, liga e golos ao intervalo.
function rowsFrom(days) {
  const rows = [];
  for (const d of days) for (const m of d.matches || []) {
    const p = m.prediction;
    if (!m.finished || !m.score || !p || p.v !== 2 || !p.xg) continue;
    let base = p.base;
    if (!base) { // previsões antigas (parâmetros por defeito): recupera a base a partir do xG guardado
      base = [(p.xg[0] - 0.25 * D.leagueAvg) / 0.75 / D.homeFactor, (p.xg[1] - 0.25 * D.leagueAvg) / 0.75 / D.awayFactor];
    }
    if (!(base[0] > 0) || !(base[1] > 0)) continue;
    rows.push({ ts: Date.parse(m.startingAt) || 0, league: m.league || '', bh: base[0], ba: base[1], gh: m.score.home, ga: m.score.away, ht: m.ht || null });
  }
  return rows.sort((a, b) => a.ts - b.ts);
}

function lam(P, league, base, factor) {
  const avg = (league && P.leagues[league]) || P.leagueAvg;
  return clamp(P.formWeight * base * factor + (1 - P.formWeight) * avg, 0.3, 3.5);
}
// log-verosimilhança de Poisson dos golos reais, jogo a jogo (maior = melhor)
function perGame(P, rows) {
  return rows.map((r) => {
    const lh = lam(P, r.league, r.bh, P.homeFactor), la = lam(P, r.league, r.ba, P.awayFactor);
    return r.gh * Math.log(lh) - lh + r.ga * Math.log(la) - la;
  });
}
const mean = (a) => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : 0);
const loglik = (P, rows) => mean(perGame(P, rows));

function fit(rows) {
  const n = rows.length;
  const tot = rows.reduce((s, r) => s + r.gh + r.ga, 0);
  const leagueAvg = clamp(shrinkTo(tot / (2 * n), D.leagueAvg, n), 0.9, 2.0);
  const byL = new Map();
  for (const r of rows) { const L = byL.get(r.league) || { n: 0, g: 0 }; L.n++; L.g += r.gh + r.ga; byL.set(r.league, L); }
  const leagues = {};
  for (const [name, L] of byL) if (name && L.n >= MIN_LEAGUE) leagues[name] = Math.round(clamp(shrinkTo(L.g / (2 * L.n), leagueAvg, L.n, 60), 0.9, 2.0) * 1000) / 1000;

  const ht = rows.filter((r) => r.ht && r.gh + r.ga >= 0);
  let half1Share = D.half1Share;
  if (ht.length >= MIN_HT) {
    const g = ht.reduce((s, r) => s + r.gh + r.ga, 0), h = ht.reduce((s, r) => s + r.ht.home + r.ht.away, 0);
    if (g > 0) half1Share = clamp(shrinkTo(h / g, D.half1Share, ht.length), 0.40, 0.50);
  }

  // para cada peso da forma, ajusta as vantagens de casa/fora para igualar a média de golos e escolhe o melhor peso
  let best = null;
  for (let w = 0.5; w <= 0.951; w += 0.05) {
    const P = { ...D, leagueAvg, leagues, half1Share, formWeight: w };
    const sumAvg = (r) => (P.leagues[r.league] || P.leagueAvg);
    const hf = (rows.reduce((s, r) => s + r.gh, 0) - (1 - w) * rows.reduce((s, r) => s + sumAvg(r), 0)) / (w * rows.reduce((s, r) => s + r.bh, 0));
    const af = (rows.reduce((s, r) => s + r.ga, 0) - (1 - w) * rows.reduce((s, r) => s + sumAvg(r), 0)) / (w * rows.reduce((s, r) => s + r.ba, 0));
    P.homeFactor = clamp(shrinkTo(hf, D.homeFactor, n), 0.9, 1.3);
    P.awayFactor = clamp(shrinkTo(af, D.awayFactor, n), 0.75, 1.1);
    const ll = loglik(P, rows);
    if (!best || ll > best.ll) best = { P, ll };
  }
  const r3 = (x) => Math.round(x * 1000) / 1000;
  const P = best.P;
  return { homeFactor: r3(P.homeFactor), awayFactor: r3(P.awayFactor), formWeight: r3(P.formWeight), half1Share: r3(P.half1Share), leagueAvg: r3(P.leagueAvg), leagues };
}

// days: ficheiros de data/. prev: modelo.json anterior (ou null). Devolve o novo conteúdo de modelo.json.
function learnGoals(days, prev) {
  const rows = rowsFrom(days);
  const base = { games: rows.length, minGames: MIN_GAMES };
  const keep = (reason) => ({ ...base, status: prev && prev.status === 'ativo' ? 'ativo' : 'a-aprender', reason, params: prev && prev.status === 'ativo' ? prev.params : null,
    version: prev ? prev.version : 0, report: prev ? prev.report : null });
  if (rows.length < MIN_GAMES) return keep('Poucos jogos terminados para aprender com segurança.');

  // validação: ajusta nos 70% mais antigos, testa nos 30% mais recentes
  const cut = Math.floor(rows.length * 0.7), train = rows.slice(0, cut), test = rows.slice(cut);
  const current = E.getParams();
  const trial = { ...D, ...fit(train) };
  const a = perGame(current, test), b = perGame(trial, test);
  const llOld = mean(a), llNew = mean(b), diffs = b.map((x, i) => x - a[i]);
  const gain = mean(diffs);
  // erro-padrão do ganho: só conta se for claramente maior do que o acaso
  const se = Math.sqrt(diffs.reduce((s, d) => s + (d - gain) * (d - gain), 0) / Math.max(1, diffs.length - 1) / diffs.length);
  const report = { testGames: test.length, loglikCurrent: Math.round(llOld * 1000) / 1000, loglikLearned: Math.round(llNew * 1000) / 1000, gainPerGame: Math.round(gain * 1000) / 1000, stdError: Math.round(se * 1000) / 1000 };
  if (!(gain > 0.002 && gain > 2 * se)) return { ...keep('Os parâmetros aprendidos não previram melhor do que os atuais no teste: mantêm-se os atuais.'), report };

  const params = fit(rows); // adotado: reajusta com todos os jogos
  const same = prev && prev.status === 'ativo' && JSON.stringify(prev.params) === JSON.stringify(params);
  return { ...base, status: 'ativo', reason: 'Parâmetros aprendidos e validados em jogos que o ajuste não viu.', params, version: same ? prev.version : (prev && prev.version || 0) + 1, report };
}

// ---------- correção de "ambas marcam" ----------
// Se o modelo previu, em média, mais (ou menos) "ambas marcam" do que aconteceu, ajusta as chances em logit.
// Um só parâmetro: basta um teste de calibração (z) em vez de validação em separado.
const MIN_BTTS = 100;
const sig = (x) => 1 / (1 + Math.exp(-x));
function bttsRows(days) {
  const rows = [];
  for (const d of days) for (const m of d.matches || []) {
    const p = m.prediction;
    if (!m.finished || !m.score || !p || p.v !== 2) continue;
    const g = (p.groups || []).find((x) => x.key === 'btts');
    const y = g && g.options.find((o) => o.id === 'btts:Y');
    if (!y || !(y.prob > 0.001 && y.prob < 0.999)) continue;
    const logit = Math.log(y.prob / (1 - y.prob)) - (p.bs || 0); // retira a correção que já tinha sido aplicada
    rows.push({ l: logit, y: m.score.home > 0 && m.score.away > 0 ? 1 : 0 });
  }
  return rows;
}
function fitBtts(rows) {
  const n = rows.length;
  if (n < MIN_BTTS) return null;
  const p0 = rows.map((r) => sig(r.l));
  const z = (rows.reduce((a, r) => a + r.y, 0) - p0.reduce((a, x) => a + x, 0)) / Math.sqrt(p0.reduce((a, x) => a + x * (1 - x), 0));
  if (!(Math.abs(z) >= 1.64)) return { n, z, shift: 0, used: false };
  let s = 0;
  for (let i = 0; i < 25; i++) { // Newton
    let g = 0, h = 0;
    for (const r of rows) { const q = sig(r.l + s); g += r.y - q; h -= q * (1 - q); }
    if (!h) break;
    s = clamp(s - g / h, -2, 2);
  }
  const shift = Math.round(clamp(shrinkTo(s, 0, n, 60), -0.8, 0.8) * 1000) / 1000;
  return { n, z: Math.round(z * 100) / 100, shift, used: true };
}

// ---------- escanteios e cartões ----------
// Ajusta, para cada um, o peso da forma recente, a vantagem de casa/fora e a dispersão, com validação em jogos que o ajuste não viu.
const MIN_COUNT = Number(process.env.LEARN_MIN_COUNT) || 150;
function countRows(days, sp) {
  const rows = [], key = sp === 'C' ? 'c' : 'k';
  for (const d of days) for (const m of d.matches || []) {
    const p = m.prediction, a = m.extra && m.extra[key];
    if (!m.finished || !p || p.v !== 2 || !p.cb || !p.cb[sp] || !a) continue;
    rows.push({ ts: Date.parse(m.startingAt) || 0, bh: p.cb[sp][0], ba: p.cb[sp][1], x: a[0], y: a[1], ...(sp === 'K' && p.rf ? { rf: { avg: p.rf[0], g: p.rf[1] } } : {}) });
  }
  return rows.sort((u, v) => u.ts - v.ts);
}
function countLL(th, rows, max) {
  const lam = (b, f) => clamp(th.w * b * f + (1 - th.w) * th.avg, 0.2, max / 2);
  const lg = (mean, k) => Math.log(Math.max(E.nbPmf(mean, th.disp, max)[Math.min(k, max)] || 0, 1e-9));
  return rows.map((r) => {
    const v = r.rf && th.refW > 0 ? E.applyRef(lam(r.bh, th.homeF), lam(r.ba, th.awayF), r.rf, { ...th, max }) : { x: lam(r.bh, th.homeF), y: lam(r.ba, th.awayF) };
    return lg(v.x, r.x) + lg(v.y, r.y);
  });
}
function fitCount(rows, th0, max) {
  const n = rows.length, sum = (f) => rows.reduce((s, r) => s + f(r), 0);
  let best = null;
  for (let w = 0.4; w <= 0.951; w += 0.05) {
    // vantagem de casa/fora pelo método dos momentos: a média prevista iguala a média real
    const hf = clamp((sum((r) => r.x) - n * (1 - w) * th0.avg) / (w * sum((r) => r.bh)), 0.6, 1.6);
    const af = clamp((sum((r) => r.y) - n * (1 - w) * th0.avg) / (w * sum((r) => r.ba)), 0.6, 1.6);
    for (let disp = 1.02; disp <= 2.3; disp += 0.08) {
      const th = { ...th0, w, homeF: shrinkTo(hf, th0.homeF, n, 100), awayF: shrinkTo(af, th0.awayF, n, 100), disp };
      const ll = mean(countLL(th, rows, max));
      if (!best || ll > best.ll) best = { ll, th };
    }
  }
  const r3 = (x) => Math.round(x * 1000) / 1000;
  const t = best.th;
  let refW = th0.refW || 0;
  // peso do árbitro (só cartões, e só com jogos suficientes que tenham árbitro)
  if (th0.refW !== undefined && rows.filter((r) => r.rf).length >= 100) {
    let bl = -Infinity;
    for (let rw = 0; rw <= 0.601; rw += 0.1) { const l = mean(countLL({ ...t, refW: rw }, rows, max)); if (l > bl) { bl = l; refW = rw; } }
    refW = shrinkTo(refW, 0, rows.filter((r) => r.rf).length, 100);
  }
  return { w: r3(t.w), homeF: r3(t.homeF), awayF: r3(t.awayF), disp: r3(t.disp), ...(th0.refW !== undefined ? { refW: r3(refW) } : {}) };
}
function learnCounts(days) {
  const out = {};
  for (const sp of ['C', 'K']) {
    const rows = countRows(days, sp), max = E.COUNT[sp].max;
    if (rows.length < MIN_COUNT) { out[sp] = { n: rows.length, used: false }; continue; }
    const cut = Math.floor(rows.length * 0.7), train = rows.slice(0, cut), test = rows.slice(cut);
    const th0 = E.cparams(sp);
    const a = countLL(th0, test, max), b = countLL({ ...th0, ...fitCount(train, th0, max) }, test, max);
    const d = b.map((x, i) => x - a[i]), gain = mean(d), se = Math.sqrt(d.reduce((s, x) => s + (x - gain) ** 2, 0) / Math.max(1, d.length - 1) / d.length);
    const used = gain > 0.002 && gain > 2 * se;
    out[sp] = { n: rows.length, used, gain: Math.round(gain * 10000) / 10000, se: Math.round(se * 10000) / 10000, ...(used ? { params: fitCount(rows, th0, max) } : {}) };
  }
  return out;
}

// Ausências: testa pesos de ataque/defesa e só adota com ganho claro nos jogos em que havia dados de ausências
function fitAbs(days) {
  const rows = [];
  for (const d of days) for (const m of d.matches || []) {
    const p = m.prediction;
    if (!m.finished || !m.score || !p || p.v !== 2 || !p.ab || !p.ab.l0) continue;
    rows.push({ l0: p.ab.l0, ab: p.ab, sh: p.sh || D.half1Share, h: m.score.home, a: m.score.away });
  }
  const n = rows.length;
  if (n < MIN_GAMES) return null;
  const ll = (P) => rows.map((r) => {
    const l = E.applyAbs(r.l0[0], r.l0[1], r.ab, P), J = E.joint(l.lh, l.la, r.sh, 0, 0);
    let pr = 0; for (const c of J) if (c.h === r.h && c.a === r.a) pr += c.p;
    return Math.log(Math.max(pr, 1e-9));
  });
  const cur = E.getParams(), base = ll({ absAtt: cur.absAtt || 0, absDef: cur.absDef || 0 });
  let best = { absAtt: 0, absDef: 0, gain: 0, se: 0 };
  for (let ka = 0; ka <= 1.001; ka += 0.25) for (let kd = 0; kd <= 1.001; kd += 0.25) {
    if (!ka && !kd) continue;
    const l = ll({ absAtt: ka, absDef: kd }), d = l.map((x, i) => x - base[i]);
    const gain = mean(d), se = Math.sqrt(d.reduce((s, x) => s + (x - gain) ** 2, 0) / (n - 1) / n);
    if (gain > best.gain) best = { absAtt: ka, absDef: kd, gain, se };
  }
  const used = best.gain > 0.002 && best.gain > 2 * best.se;
  const r3 = (x) => Math.round(x * 1000) / 1000;
  return { n, used, gain: r3(best.gain), se: r3(best.se), ...(used ? { absAtt: r3(shrinkTo(best.absAtt, 0, n, 100)), absDef: r3(shrinkTo(best.absDef, 0, n, 100)) } : {}) };
}

// Dixon-Coles: testa vários valores de rho nos golos reais e só adota se o ganho for claro (acima de 2 erros-padrão)
function fitRho(days) {
  const rows = [];
  for (const d of days) for (const m of d.matches || []) {
    const p = m.prediction;
    if (!m.finished || !m.score || !p || p.v !== 2 || !p.xg) continue;
    rows.push({ lh: p.xg[0], la: p.xg[1], sh: p.sh || D.half1Share, h: m.score.home, a: m.score.away });
  }
  const n = rows.length;
  if (n < MIN_GAMES) return null;
  const ll = (rho) => rows.map((r) => {
    const J = E.joint(r.lh, r.la, r.sh, 0, rho);
    let p = 0; for (const c of J) if (c.h === r.h && c.a === r.a) p += c.p;
    return Math.log(Math.max(p, 1e-9));
  });
  const base = ll(0);
  let best = { rho: 0, gain: 0, se: 0 };
  for (let k = -10; k <= 2; k++) {
    const rho = k * 0.02; if (!rho) continue;
    const l = ll(rho), d = l.map((x, i) => x - base[i]);
    const gain = mean(d), se = Math.sqrt(d.reduce((s, x) => s + (x - gain) ** 2, 0) / (n - 1) / n);
    if (gain > best.gain) best = { rho, gain, se };
  }
  const used = best.gain > 0.002 && best.gain > 2 * best.se;
  return { n, rho: used ? Math.round(shrinkTo(best.rho, 0, n, 100) * 1000) / 1000 : 0, gain: Math.round(best.gain * 10000) / 10000, se: Math.round(best.se * 10000) / 10000, used };
}

// Caudas dos golos: testa escalar os golos esperados (goalMul) e a variância da intensidade (goalVar, jogos com golos a mais ou a menos
// do que a média). Adota com ganho acima de 1 erro-padrão (ajuste pequeno, reavaliado em cada execução) e encolhe o valor para o neutro com poucos jogos.
function fitTail(days) {
  const rows = [];
  for (const d of days) for (const m of d.matches || []) {
    const p = m.prediction;
    if (!m.finished || !m.score || !p || p.v !== 2 || !p.xg) continue;
    rows.push({ lh: p.xg[0], la: p.xg[1], h: m.score.home, a: m.score.away });
  }
  const n = rows.length;
  if (n < MIN_GAMES) return null;
  const pm = (l, k) => { let p = Math.exp(-l); for (let i = 1; i <= k; i++) p *= l / i; return p; };
  const ll = (gv, gm) => rows.map((r) => {
    let p = 0;
    for (const [nu, w] of E.mixOf(gv)) p += w * pm(r.lh * gm * nu, r.h) * pm(r.la * gm * nu, r.a);
    return Math.log(Math.max(p, 1e-9));
  });
  const base = ll(0, 1);
  let best = { gv: 0, gm: 1, gain: 0, se: 0 };
  for (let a = 0; a <= 8; a++) for (let b = 0; b <= 5; b++) {
    const gv = a * 0.02, gm = 1 + b * 0.02; if (!gv && gm === 1) continue;
    const d = ll(gv, gm).map((x, i) => x - base[i]);
    const gain = mean(d), se = Math.sqrt(d.reduce((s, x) => s + (x - gain) ** 2, 0) / (n - 1) / n);
    if (gain > best.gain) best = { gv, gm, gain, se };
  }
  const used = best.gain > 0.002 && best.gain > 1 * best.se; // exigência menor (1 erro-padrão): o ajuste é pequeno e encolhido, e volta a ser testado em cada execução
  const r3 = (x) => Math.round(x * 1000) / 1000;
  return { n, used, gain: r3(best.gain), se: r3(best.se), ...(used ? { goalVar: r3(shrinkTo(best.gv, 0, n, 100)), goalMul: r3(shrinkTo(best.gm, 1, n, 100)) } : {}) };
}

// golos (validação walk-forward) + correção de "ambas marcam" + Dixon-Coles
function learn(days, prev) {
  const g = learnGoals(days, prev);
  const b = fitBtts(bttsRows(days));
  const dc = fitRho(days);
  const tl = fitTail(days);
  const cn = learnCounts(days);
  const ab = fitAbs(days);
  const counts = {};
  for (const sp of ['C', 'K']) { if (cn[sp].used) counts[sp] = cn[sp].params; else if (prev && prev.params && prev.params.counts && prev.params.counts[sp]) counts[sp] = prev.params.counts[sp]; } // sem ganho novo: mantém o que já estava
  const params = { ...(g.status === 'ativo' && g.params ? g.params : {}), ...(b && b.used ? { bttsShift: b.shift } : {}), ...(dc && dc.used ? { dcRho: dc.rho } : {}), ...(tl && tl.used ? { goalVar: tl.goalVar, goalMul: tl.goalMul } : {}), ...(Object.keys(counts).length ? { counts } : {}),
    ...(ab && ab.used ? { absAtt: ab.absAtt, absDef: ab.absDef } : (prev && prev.params && (prev.params.absAtt || prev.params.absDef) ? { absAtt: prev.params.absAtt || 0, absDef: prev.params.absDef || 0 } : {})) };
  if (!Object.keys(params).length) return { ...g, btts: b, dc, tl, cn, ab };
  const same = prev && prev.status === 'ativo' && JSON.stringify(prev.params) === JSON.stringify(params);
  const reasons = [g.status === 'ativo' ? 'Golos: parâmetros aprendidos e validados.' : null, b && b.used ? 'Ambas marcam: o modelo estava ' + (b.shift < 0 ? 'otimista' : 'pessimista') + ' (z = ' + b.z + ').' : null, dc && dc.used ? 'Resultados baixos (0-0, 1-1): correção aprendida.' : null, cn.C.used ? 'Escanteios: aprendido e validado.' : null, cn.K.used ? 'Cartões: aprendido e validado.' : null, ab && ab.used ? 'Ausências e escalações: aprendido e validado.' : null].filter(Boolean);
  return { ...g, status: 'ativo', params, version: same ? prev.version : (prev && prev.version || 0) + 1, reason: reasons.join(' '), btts: b, dc, tl, cn, ab };
}

module.exports = { learn, rowsFrom, fit, loglik, bttsRows, fitBtts, fitRho, fitTail, fitAbs, learnCounts, countRows, MIN_GAMES };
