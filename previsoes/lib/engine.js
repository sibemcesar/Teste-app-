'use strict';
// Motor de previsão v2: modelo de Poisson com duas partes (1.ª e 2.ª).
// Todas as probabilidades saem da MESMA distribuição conjunta de golos, por isso são coerentes entre si.
// Cada mercado é definido uma só vez (id + teste), e o mesmo teste serve para calcular a probabilidade
// e para dizer se a dica acertou depois do jogo. Sem dependências, testável sem rede.

const FINISHED = new Set(['FT', 'AET', 'FT_PEN']);
// Parâmetros do modelo. Os valores por defeito são os de partida; o gerador pode aprender melhores
// (ver lib/learn.js e data/modelo.json) e passá-los com setParams().
const DEFAULTS = Object.freeze({
  version: 0,
  homeFactor: 1.08, // vantagem de jogar em casa
  awayFactor: 0.93,
  formWeight: 0.75, // peso da forma recente (o resto vai para a média da liga)
  half1Share: 0.45, // fração dos golos que acontecem na 1.ª parte
  leagueAvg: 1.35, // média de golos por equipa
  xgWeight: 0.5, // peso do xG da época (estatísticas dos jogos) face aos golos recentes, quando há xG das duas equipas
  formDecay: 0.95, // quanto cada jogo mais antigo pesa em relação ao seguinte mais recente
  goalVar: 0, // jogos com golos a mais ou a menos do que a média (caudas mais pesadas que a Poisson): 0 = Poisson pura. Aprendido (lib/learn.js)
  goalMul: 1, // escala os golos esperados (corrige um viés geral); aprendido
  dcRho: 0, // Dixon-Coles: <0 = mais 0-0 e 1-1, menos 1-0 e 0-1. Fica em 0 até o modelo provar, com os resultados, que ajuda (lib/learn.js)
  adjStrength: 1, // 0 = ignora a qualidade dos adversários, 1 = ajuste completo pelos ratings das equipas
  absAtt: 0, // peso das ausências de ataque (valor de mercado dos avançados/médios que não jogam ÷ valor do núcleo do plantel). 0 até o modelo provar que ajuda
  absDef: 0, // idem para a defesa (guarda-redes e defesas)
  counts: {}, // escanteios (C) e cartões (K) aprendidos: { C: { w, homeF, awayF, disp } } — por cima de COUNT
  mktWeight: 0.6, // peso das odds das casas (Pinnacle) na previsão, quando existem: 0 = ignora, 1 = só as odds. O mercado junta muita informação (lesões, onze, apostas profissionais)
  bttsShift: 0, // correção (em logit) à probabilidade de ambas marcarem, aprendida dos resultados
  leagues: {}, // média própria de algumas ligas: { "Premier League": 1.5 }
});
// REV muda quando o modelo muda de forma: previsões de jogos que ainda não começaram são recalculadas.
const REV = 10;
const FORM_N = 16; // jogos passados de cada equipa usados nos golos esperados (teste de 13/12: 16 jogos e decaimento 0,95 prevêem melhor que 6 e 0,85; ver scripts/janela.js)
let PARAMS = { ...DEFAULTS };
const setParams = (p) => { PARAMS = { ...DEFAULTS, ...(p || {}), leagues: { ...((p && p.leagues) || {}) }, counts: { ...((p && p.counts) || {}) } }; };
const getParams = () => PARAMS;
const N = 8; // golos máximos por equipa em cada parte (a cauda além disto é desprezável)

function goalsFrom(fixture, description = 'CURRENT') {
  let h = null, a = null;
  for (const s of fixture.scores || []) {
    if (s.description !== description || !s.score) continue;
    if (s.score.participant === 'home') h = s.score.goals;
    else if (s.score.participant === 'away') a = s.score.goals;
  }
  return h == null || a == null ? null : { home: h, away: a };
}

function sides(fixture) {
  const p = fixture.participants || [];
  return {
    home: p.find((x) => x.meta && x.meta.location === 'home'),
    away: p.find((x) => x.meta && x.meta.location === 'away'),
  };
}

function isFinished(f) {
  return !!(f.state && FINISHED.has(f.state.short_name));
}

function kickoffTs(f) {
  return Date.parse(String(f.starting_at || '').replace(' ', 'T') + 'Z');
}

// Últimos jogos terminados de uma equipa (mais recente primeiro)
function formOf(teamId, fixtures, limit = 6) {
  return fixtures
    .filter(isFinished)
    .map((f) => {
      const { home, away } = sides(f);
      const g = goalsFrom(f);
      if (!home || !away || !g) return null;
      const isHome = home.id === teamId;
      if (!isHome && away.id !== teamId) return null;
      return { id: f.id, opp: (isHome ? away : home).id, home: isHome, ts: kickoffTs(f), gf: isHome ? g.home : g.away, ga: isHome ? g.away : g.home };
    })
    .filter(Boolean)
    .sort((x, y) => y.ts - x.ts)
    .slice(0, limit);
}

// Últimos jogos terminados de uma equipa, em formato compacto para mostrar no ecrã (mesma ordem da forma): data, adversário, casa/fora, resultado e intervalo
function lastGames(teamId, fixtures, limit = 5) {
  return fixtures
    .filter(isFinished)
    .map((f) => {
      const { home, away } = sides(f);
      const g = goalsFrom(f);
      if (!home || !away || !g) return null;
      const isHome = home.id === teamId;
      if (!isHome && away.id !== teamId) return null;
      const h = goalsFrom(f, '1ST_HALF');
      return { ts: kickoffTs(f), d: new Date(kickoffTs(f)).toISOString().slice(0, 10), o: (isHome ? away : home).name || '', h: isHome, s: isHome ? [g.home, g.away] : [g.away, g.home], ht: h ? (isHome ? [h.home, h.away] : [h.away, h.home]) : null, l: (f.league && f.league.name) || '' };
    })
    .filter(Boolean)
    .sort((x, y) => y.ts - x.ts)
    .slice(0, limit)
    .map(({ ts, ...r }) => r);
}

function pmf(lambda, max) {
  const out = [Math.exp(-lambda)];
  for (let k = 1; k <= max; k++) out.push((out[k - 1] * lambda) / k);
  return out;
}

const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));

// Ratings de ataque e defesa de cada equipa, a partir de um conjunto de jogos terminados (ex.: os históricos já carregados).
// att > 1 = marca mais do que a média da liga; def > 1 = sofre mais (defesa fraca). Encolhidos para 1 quando há poucos jogos.
function teamRatings(fixtures, K = 4) {
  const games = [];
  const seen = new Set();
  const lg = new Map(); // média de golos em casa / fora por liga
  for (const f of fixtures || []) {
    if (!f || !isFinished(f) || seen.has(f.id)) continue;
    const { home, away } = sides(f), g = goalsFrom(f);
    if (!home || !away || !g) continue;
    seen.add(f.id);
    const name = (f.league && f.league.name) || '';
    const L = lg.get(name) || { n: 0, h: 0, a: 0 };
    L.n++; L.h += g.home; L.a += g.away; lg.set(name, L);
    games.push({ h: home.id, a: away.id, gh: g.home, ga: g.away, L: name });
  }
  const mu = (name, side) => { const L = lg.get(name); return Math.max(0.3, L.n ? L[side] / L.n : 1.3); };
  const att = new Map(), def = new Map(), cnt = new Map();
  for (const x of games) for (const t of [x.h, x.a]) { att.set(t, 1); def.set(t, 1); cnt.set(t, (cnt.get(t) || 0) + 1); }
  for (let it = 0; it < 12; it++) {
    const gf = new Map(), ef = new Map(), ga = new Map(), ea = new Map();
    const add = (m, k, v) => m.set(k, (m.get(k) || 0) + v);
    for (const x of games) {
      const mh = mu(x.L, 'h'), ma = mu(x.L, 'a');
      add(gf, x.h, x.gh); add(ef, x.h, mh * def.get(x.a));
      add(gf, x.a, x.ga); add(ef, x.a, ma * def.get(x.h));
      add(ga, x.h, x.ga); add(ea, x.h, ma * att.get(x.a));
      add(ga, x.a, x.gh); add(ea, x.a, mh * att.get(x.h));
    }
    for (const t of att.keys()) {
      att.set(t, clamp((gf.get(t) + K) / (ef.get(t) + K), 0.5, 1.8));
      def.set(t, clamp((ga.get(t) + K) / (ea.get(t) + K), 0.5, 1.8));
    }
  }
  const out = new Map();
  for (const t of att.keys()) out.set(t, { att: att.get(t), def: def.get(t), n: cnt.get(t) });
  return out;
}

// Ajusta os golos de cada jogo recente pela qualidade do adversário: marcar a uma defesa fraca vale menos,
// sofrer de um ataque forte vale menos. Devolve cópias (as originais servem para mostrar a forma).
function adjustForm(rows, ratings, strength = PARAMS.adjStrength) {
  if (!ratings || !strength) return rows;
  return rows.map((r) => {
    const q = ratings.get(r.opp);
    if (!q || q.n < 4) return r;
    return { ...r, gf: r.gf / (1 + strength * (q.def - 1)), ga: r.ga / (1 + strength * (q.att - 1)) };
  });
}

// Golos esperados de cada equipa (ou null se faltarem dados)
// xs (opcional) = estatísticas de xG por jogo da época: { h: {f, a, n}, a: {f, a, n} } (f = a favor, a = sofrido, n = jogos com xG)
function expectedGoals(formHome, formAway, league, xs) {
  if (formHome.length < 3 || formAway.length < 3) return null;
  const wavg = (rows, k) => {
    let s = 0, w = 0;
    rows.forEach((r, i) => {
      const wt = Math.pow(PARAMS.formDecay || 0.85, i); // jogos mais recentes pesam mais
      s += r[k] * wt;
      w += wt;
    });
    return s / w;
  };
  let bh = (wavg(formHome, 'gf') + wavg(formAway, 'ga')) / 2; // base antes da vantagem de casa
  let ba = (wavg(formAway, 'gf') + wavg(formHome, 'ga')) / 2;
  // estatísticas dos jogos: mistura o xG da época (mais estável do que os golos) com os golos recentes
  let xw = 0;
  if (xs && xs.h && xs.a) {
    const nmin = Math.min(xs.h.n, xs.a.n);
    if (nmin >= 4) xw = PARAMS.xgWeight * Math.min(1, nmin / 10);
  }
  if (xw > 0) {
    bh = (1 - xw) * bh + xw * ((xs.h.f + xs.a.a) / 2);
    ba = (1 - xw) * ba + xw * ((xs.a.f + xs.h.a) / 2);
  }
  const P = PARAMS, avg = (league && P.leagues[league]) || P.leagueAvg, w = P.formWeight;
  // encolhe para a média: poucas amostras não devem dar previsões extremas
  const lh = clamp(w * bh * P.homeFactor + (1 - w) * avg, 0.3, 3.5);
  const la = clamp(w * ba * P.awayFactor + (1 - w) * avg, 0.3, 3.5);
  return { lh, la, bh, ba, xw };
}

// Distribuição conjunta: lista de {h, a, h1, a1, p} = golos finais e ao intervalo de cada equipa
// Multiplicadores da mistura de intensidade (média 1, variância gv): 3 pontos com pesos 1/6, 2/3, 1/6
const mixOf = (gv) => (gv > 0 ? [[1 - Math.sqrt(3 * Math.min(gv, 0.3)), 1 / 6], [1, 2 / 3], [1 + Math.sqrt(3 * Math.min(gv, 0.3)), 1 / 6]] : [[1, 1]]);
function joint(lh, la, share = PARAMS.half1Share, shift = PARAMS.bttsShift, rho = PARAMS.dcRho, gv = PARAMS.goalVar, gm = PARAMS.goalMul) {
  if (gm && gm !== 1) { lh *= gm; la *= gm; }
  const J = [], mix = mixOf(gv), first = mix[0][0];
  let tot = 0;
  for (const [nu, w] of mix) {
    const A1 = pmf(lh * nu * share, N), B1 = pmf(la * nu * share, N);
    const A2 = pmf(lh * nu * (1 - share), N), B2 = pmf(la * nu * (1 - share), N);
    let k = 0;
    for (let h1 = 0; h1 <= N; h1++) {
      for (let a1 = 0; a1 <= N; a1++) {
        const p1 = A1[h1] * B1[a1] * w;
        for (let h2 = 0; h2 <= N; h2++) {
          for (let a2 = 0; a2 <= N; a2++) {
            const p = p1 * A2[h2] * B2[a2];
            if (nu === first) J.push({ h: h1 + h2, a: a1 + a2, h1, a1, p }); else J[k].p += p;
            k++; tot += p;
          }
        }
      }
    }
  }
  for (const r of J) r.p /= tot;
  if (rho) { // Dixon-Coles: corrige só os resultados baixos (0-0, 1-0, 0-1, 1-1), depois renormaliza
    const tau = (h, a) => (h === 0 && a === 0 ? 1 - lh * la * rho : h === 0 && a === 1 ? 1 + lh * rho : h === 1 && a === 0 ? 1 + la * rho : h === 1 && a === 1 ? 1 - rho : 1);
    let t3 = 0;
    for (const r of J) { r.p *= Math.max(0.05, tau(r.h, r.a)); t3 += r.p; }
    for (const r of J) r.p /= t3;
  }
  if (shift) { // corrige a probabilidade de ambas marcarem (multiplica as suas chances por e^shift), mantendo o resto coerente
    const f = Math.exp(shift);
    let t2 = 0;
    for (const r of J) { if (r.h > 0 && r.a > 0) r.p *= f; t2 += r.p; }
    for (const r of J) r.p /= t2;
  }
  return J;
}

// ---------- definição dos mercados ----------
// test(f) com f = {h, a, h1, a1} devolve true, false ou 'void' (aposta anulada).
// ht:true = precisa do resultado ao intervalo. main:true = candidato à dica principal.
const o = (id, label, test, extra = {}) => ({ id, label, test, ...extra });
const fmt = (x) => String(x).replace('.', ',');
const GROUPS = [];
const add = (key, label, options, extra = {}) => GROUPS.push({ key, label, options, ...extra });

add('1x2', 'Resultado final (1X2)', [
  o('1x2:1', 'Vitória casa', (f) => f.h > f.a, { main: true }),
  o('1x2:X', 'Empate', (f) => f.h === f.a, { main: true }),
  o('1x2:2', 'Vitória fora', (f) => f.h < f.a, { main: true }),
], { short: 'Resultado' });

add('dc', 'Dupla hipótese', [
  o('dc:1X', 'Casa ou empate (1X)', (f) => f.h >= f.a),
  o('dc:12', 'Casa ou fora (12)', (f) => f.h !== f.a),
  o('dc:X2', 'Empate ou fora (X2)', (f) => f.h <= f.a),
]);

add('dnb', 'Empate anula aposta', [
  o('dnb:1', 'Casa', (f) => (f.h === f.a ? 'void' : f.h > f.a)),
  o('dnb:2', 'Fora', (f) => (f.h === f.a ? 'void' : f.h < f.a)),
]);

function overUnder(key, label, total, lines, extra = {}, mainLine = null, short = null) {
  const options = [];
  for (const l of lines) {
    const main = l === mainLine;
    options.push(o(`${key}:o${l}`, `Mais de ${fmt(l)}`, (f) => total(f) > l, { ...extra, ...(main ? { main: true } : {}) }));
    options.push(o(`${key}:u${l}`, `Menos de ${fmt(l)}`, (f) => total(f) < l, { ...extra, ...(main ? { main: true } : {}) }));
  }
  add(key, label, options, short ? { short } : {});
}

overUnder('ou', 'Total de golos do jogo', (f) => f.h + f.a, [0.5, 1.5, 2.5, 3.5, 4.5], {}, 2.5, 'Golos');
add('btts', 'Ambas as equipas marcam', [
  o('btts:Y', 'Sim', (f) => f.h > 0 && f.a > 0, { main: true }),
  o('btts:N', 'Não', (f) => f.h === 0 || f.a === 0, { main: true }),
], { short: 'Ambas marcam' });
overUnder('th', 'Golos da equipa da casa', (f) => f.h, [0.5, 1.5, 2.5]);
overUnder('ta', 'Golos da equipa visitante', (f) => f.a, [0.5, 1.5, 2.5]);

add('wtn', 'Vitória sem sofrer / baliza inviolada', [
  o('wtn:1', 'Casa vence sem sofrer golos', (f) => f.h > f.a && f.a === 0),
  o('wtn:2', 'Fora vence sem sofrer golos', (f) => f.a > f.h && f.h === 0),
  o('cs0:1', 'Casa não sofre golos', (f) => f.a === 0),
  o('cs0:2', 'Fora não sofre golos', (f) => f.h === 0),
]);

add('margin', 'Margem de vitória', [
  o('mg:1+', 'Casa vence por 1 golo', (f) => f.h - f.a === 1),
  o('mg:1++', 'Casa vence por 2 ou mais', (f) => f.h - f.a >= 2),
  o('mg:2+', 'Fora vence por 1 golo', (f) => f.a - f.h === 1),
  o('mg:2++', 'Fora vence por 2 ou mais', (f) => f.a - f.h >= 2),
]);

const tgOpts = [0, 1, 2, 3, 4].map((k) => o(`tg:${k}`, k === 1 ? '1 golo' : `${k} golos`, (f) => f.h + f.a === k));
tgOpts.push(o('tg:5+', '5 ou mais golos', (f) => f.h + f.a >= 5));
add('tg', 'Número exato de golos', tgOpts);

add('par', 'Golos pares ou ímpares', [
  o('par:P', 'Par', (f) => (f.h + f.a) % 2 === 0),
  o('par:I', 'Ímpar', (f) => (f.h + f.a) % 2 === 1),
]);

const r3 = (x, y) => (x > y ? '1' : x === y ? 'X' : '2');
const WHO = { 1: 'Casa', X: 'Empate', 2: 'Fora' };

add('h1x2', '1.ª parte: resultado ao intervalo', [
  o('h1:1', 'Casa a ganhar ao intervalo', (f) => f.h1 > f.a1, { ht: true }),
  o('h1:X', 'Empate ao intervalo', (f) => f.h1 === f.a1, { ht: true }),
  o('h1:2', 'Fora a ganhar ao intervalo', (f) => f.h1 < f.a1, { ht: true }),
]);

overUnder('hou', '1.ª parte: total de golos', (f) => f.h1 + f.a1, [0.5, 1.5], { ht: true });

add('half', 'Parte com mais golos', [
  o('half:1', '1.ª parte', (f) => f.h1 + f.a1 > f.h + f.a - f.h1 - f.a1, { ht: true }),
  o('half:X', 'Igual nas duas', (f) => f.h1 + f.a1 === f.h + f.a - f.h1 - f.a1, { ht: true }),
  o('half:2', '2.ª parte', (f) => f.h1 + f.a1 < f.h + f.a - f.h1 - f.a1, { ht: true }),
]);

// 2.ª parte (golos depois do intervalo = final - 1.ª parte)
const g2 = (f) => f.h + f.a - f.h1 - f.a1;
overUnder('h2ou', '2.ª parte: total de golos', g2, [0.5, 1.5, 2.5], { ht: true });
add('h2x2', '2.ª parte: quem ganha a 2.ª parte', [
  o('h2:1', 'Casa ganha a 2.ª parte', (f) => f.h - f.h1 > f.a - f.a1, { ht: true }),
  o('h2:X', 'Empate na 2.ª parte', (f) => f.h - f.h1 === f.a - f.a1, { ht: true }),
  o('h2:2', 'Fora ganha a 2.ª parte', (f) => f.h - f.h1 < f.a - f.a1, { ht: true }),
]);
add('hbtts', 'Ambas marcam por parte', [
  o('hb1:Y', 'Ambas marcam na 1.ª parte', (f) => f.h1 > 0 && f.a1 > 0, { ht: true }),
  o('hb2:Y', 'Ambas marcam na 2.ª parte', (f) => f.h - f.h1 > 0 && f.a - f.a1 > 0, { ht: true }),
]);
add('hboth', 'Equipa marca nas duas partes', [
  o('hbh:Y', 'Casa marca nas duas partes', (f) => f.h1 > 0 && f.h - f.h1 > 0, { ht: true }),
  o('hba:Y', 'Fora marca nas duas partes', (f) => f.a1 > 0 && f.a - f.a1 > 0, { ht: true }),
]);

const htft = [];
for (const c1 of ['1', 'X', '2']) {
  for (const c2 of ['1', 'X', '2']) {
    htft.push(o(`htft:${c1}/${c2}`, `${c1}/${c2} · ${WHO[c1]} / ${WHO[c2]}`, (f) => r3(f.h1, f.a1) === c1 && r3(f.h, f.a) === c2, { ht: true }));
  }
}
add('htft', 'Intervalo / final (HT/FT)', htft);


// ---------- escanteios e cartões ----------
// Três "espaços" de probabilidade independentes: G = golos {h,a,h1,a1}, C = escanteios {x,y}, K = cartões {x,y}.
// Distribuição binomial negativa (variam mais do que a Poisson). x = equipa da casa, y = visitante.
const COUNT = {
  C: { avg: 5.0, disp: 1.35, homeF: 1.06, awayF: 0.94, w: 0.75, max: 30 }, // escanteios por equipa (w = peso da forma recente)
  K: { avg: 2.0, disp: 1.2, homeF: 0.97, awayF: 1.03, w: 0.75, refW: 0, max: 16 }, // cartões (refW = peso da média de cartões do árbitro; fica 0 até o modelo provar que ajuda) (amarelos + vermelhos) por equipa
};
// valores em uso: os de partida, com o que o modelo já aprendeu por cima
const cparams = (space) => ({ ...COUNT[space], ...((PARAMS.counts || {})[space] || {}) });
const COUNT_GROUPS = [];
function countGroup(space, key, label, lines, total) {
  const options = [];
  for (const l of lines) {
    options.push(o(`${key}:o${l}`, `Mais de ${fmt(l)}`, (f) => total(f) > l, { space }));
    options.push(o(`${key}:u${l}`, `Menos de ${fmt(l)}`, (f) => total(f) < l, { space }));
  }
  COUNT_GROUPS.push({ key, label, options, space });
}
function moreGroup(space, key, label, what) {
  COUNT_GROUPS.push({ key, label, space, options: [
    o(`${key}:1`, `Casa com mais ${what}`, (f) => f.x > f.y, { space }),
    o(`${key}:X`, 'Igual', (f) => f.x === f.y, { space }),
    o(`${key}:2`, `Fora com mais ${what}`, (f) => f.x < f.y, { space }),
  ] });
}
countGroup('C', 'ck', 'Total de escanteios', [7.5, 8.5, 9.5, 10.5, 11.5, 12.5], (f) => f.x + f.y);
countGroup('C', 'cth', 'Escanteios da casa', [3.5, 4.5, 5.5, 6.5], (f) => f.x);
countGroup('C', 'cta', 'Escanteios do visitante', [3.5, 4.5, 5.5, 6.5], (f) => f.y);
moreGroup('C', 'c1', 'Quem tem mais escanteios', 'escanteios');
countGroup('K', 'kt', 'Total de cartões', [2.5, 3.5, 4.5, 5.5, 6.5], (f) => f.x + f.y);
countGroup('K', 'kth', 'Cartões da casa', [0.5, 1.5, 2.5], (f) => f.x);
countGroup('K', 'kta', 'Cartões do visitante', [0.5, 1.5, 2.5], (f) => f.y);
moreGroup('K', 'k1', 'Quem leva mais cartões', 'cartões');

function wavgRows(rows, k) {
  let s = 0, w = 0;
  rows.forEach((r, i) => { const wt = Math.pow(0.85, i); s += r[k] * wt; w += wt; });
  return s / w;
}
// rows = [{ f, a }] (a favor da equipa / contra), mais recente primeiro. Devolve as médias esperadas de cada equipa.
function expectedCount(rowsH, rowsA, space) {
  if (!rowsH || !rowsA || rowsH.length < 3 || rowsA.length < 3) return null;
  const C = cparams(space), w = C.w;
  const bh = (wavgRows(rowsH, 'f') + wavgRows(rowsA, 'a')) / 2;
  const ba = (wavgRows(rowsA, 'f') + wavgRows(rowsH, 'a')) / 2;
  return { x: clamp(w * bh * C.homeF + (1 - w) * C.avg, 0.2, C.max / 2), y: clamp(w * ba * C.awayF + (1 - w) * C.avg, 0.2, C.max / 2), bh, ba };
}
function nbPmf(mean, disp, max) {
  if (disp <= 1.001) return pmf(mean, max);
  const r = mean / (disp - 1), p = 1 / disp, out = [Math.pow(p, r)];
  for (let k = 0; k < max; k++) out.push((out[k] * (k + r) * (1 - p)) / (k + 1));
  return out;
}
function countJoint(lx, ly, space) {
  const C = cparams(space), A = nbPmf(lx, C.disp, C.max), B = nbPmf(ly, C.disp, C.max), J = [];
  let tot = 0;
  for (let x = 0; x <= C.max; x++) for (let y = 0; y <= C.max; y++) { const p = A[x] * B[y]; J.push({ x, y, p }); tot += p; }
  for (const r of J) r.p /= tot;
  return J;
}

// Opções com id dinâmico (resultado exato "cs:2-1")
function optionFor(id) {
  const found = BYID.get(id);
  if (found) return found;
  const m = /^cs:(\d+)-(\d+)$/.exec(id);
  if (m) {
    const H = +m[1], A = +m[2];
    return o(id, `${H}-${A}`, (f) => f.h === H && f.a === A);
  }
  return null;
}
const BYID = new Map([...GROUPS, ...COUNT_GROUPS].flatMap((g) => g.options.map((op) => [op.id, op])));

// Compara uma opção com o resultado {h, a, h1, a1}. Devolve true/false, 'void' ou null (sem dados).
function evaluate(id, result) {
  if (!result) return null;
  const op = optionFor(id);
  if (!op) return null;
  if (op.space) { // escanteios / cartões: precisam das estatísticas do jogo
    const v = op.space === 'C' ? result.c : result.k;
    return v ? op.test(v) : null;
  }
  if (op.ht && (result.h1 == null || result.a1 == null)) return null;
  return op.test(result);
}

// {home, away} + {home, away} do intervalo  ->  {h, a, h1, a1}
// extra (opcional) = { c: [casa, fora] escanteios, k: [casa, fora] cartões }
function toResult(score, ht, extra) {
  if (!score) return null;
  const pair = (v) => (Array.isArray(v) && v.length === 2 ? { x: v[0], y: v[1] } : null);
  const r = { h: score.home, a: score.away, h1: ht ? ht.home : null, a1: ht ? ht.away : null };
  if (extra && (extra.c || extra.k)) { r.c = pair(extra.c); r.k = pair(extra.k); }
  return r;
}

function probOf(J, op) {
  let yes = 0, base = 0;
  for (const r of J) {
    const v = op.test(r);
    if (v === 'void') continue;
    base += r.p;
    if (v) yes += r.p;
  }
  return base > 0 ? yes / base : 0;
}

const round3 = (x) => Math.round(x * 1000) / 1000;

function confidence(prob) {
  return prob >= 0.65 ? 'alta' : prob >= 0.55 ? 'média' : 'baixa';
}

// cs (opcional) = { C: { h: [{f,a}], a: [{f,a}] }, K: {...} }: escanteios e cartões recentes de cada equipa
// Ausências: jogadores mais valiosos que não jogam (lesão, suspensão ou fora do onze confirmado).
// squad = [[id, posição, valor de mercado, nome], ...]. Mede a fatia do valor do núcleo (14 mais valiosos) que falta, separando ataque e defesa.
const isDefPos = (pos) => /^(g|d)/i.test(String(pos || ''));
function absence(squad, absentIds, xiIds) {
  const core = (squad || []).filter((p) => p[2] > 0).sort((a, b) => b[2] - a[2]).slice(0, 14);
  const total = core.reduce((s, p) => s + p[2], 0);
  if (core.length < 8 || total <= 0) return null;
  const out = xiIds ? new Set(core.filter((p) => !xiIds.includes(p[0])).map((p) => p[0])) : new Set(core.filter((p) => (absentIds || []).includes(p[0])).map((p) => p[0]));
  let a = 0, d = 0;
  const miss = core.filter((p) => out.has(p[0]));
  for (const p of miss) (isDefPos(p[1]) ? (d += p[2]) : (a += p[2]));
  return { sA: Math.min(0.6, a / total), sD: Math.min(0.6, d / total), ids: miss.map((p) => p[0]).sort(), names: miss.slice(0, 3).map((p) => p[3]).filter(Boolean) };
}
// valor de mercado do núcleo do plantel (14 mais valiosos), em milhões de euros: mede o "tamanho" da equipa em qualquer liga
function teamValue(squad) {
  const core = (squad || []).filter((p) => p[2] > 0).sort((a, b) => b[2] - a[2]).slice(0, 14);
  return core.length >= 8 ? Math.round(core.reduce((s, p) => s + p[2], 0) / 1e6) : null;
}
// Jogos de equipas grandes em boa fase, de todas as ligas misturadas. Uma equipa conta se o plantel vale >= minValue (M€) e tem
// >= minWins vitórias nos últimos 5 jogos; a escolha é a vitória dela (ou "ela ou empate" quando a vitória é pouco provável).
// Só entram jogos por começar, com previsão, e a escolha tem de ter chance >= minProb. Ordena da mais segura para a menos.
// Equipas famosas por escalão (M€ aproximados do plantel), para quando a fonte de dados não dá valores de plantel (football-data.org).
// Comparação pelo nome inteiro, sem acentos nem maiúsculas; acrescentar nomes alternativos aqui se alguma equipa não for reconhecida.
const BIG_TIERS = {
  900: ['real madrid', 'barcelona', 'barca', 'man city', 'manchester city', 'arsenal', 'liverpool', 'chelsea', 'psg', 'paris saint germain', 'paris sg', 'bayern', 'bayern munchen', 'fc bayern munchen', 'bayern munich', 'man united', 'manchester united', 'tottenham', 'tottenham hotspur', 'inter', 'inter milan', 'internazionale'],
  400: ['atletico madrid', 'atleti', 'club atletico de madrid', 'dortmund', 'borussia dortmund', 'leverkusen', 'bayer 04 leverkusen', 'bayer leverkusen', 'juventus', 'milan', 'ac milan', 'napoli', 'aston villa', 'newcastle', 'newcastle united', 'brighton', 'brighton hove', 'brighton hove albion', 'brighton & hove albion', 'roma', 'as roma', 'atalanta', 'lazio', 'rb leipzig', 'leipzig', 'benfica', 'sporting', 'sporting cp', 'porto', 'fc porto', 'villarreal', 'real sociedad', 'athletic club', 'athletic bilbao', 'marseille', 'olympique de marseille', 'monaco', 'as monaco', 'lyon', 'olympique lyonnais', 'olympique lyon', 'nottingham forest', 'crystal palace', 'brentford', 'bournemouth', 'afc bournemouth', 'west ham', 'west ham united', 'stuttgart', 'vfb stuttgart', 'eintracht frankfurt', 'frankfurt', 'fiorentina', 'bologna', 'como', 'como 1907', 'ajax', 'afc ajax', 'psv', 'psv eindhoven', 'flamengo', 'palmeiras', 'braga', 'sporting braga', 'sc braga', 'everton', 'wolverhampton', 'wolves', 'fulham', 'athletic', 'nottingham', 'olympique lyon', 'atletico mineiro', 'atl mineiro'],
  200: ['feyenoord', 'lille', 'nice', 'lens', 'rc lens', 'real betis', 'betis', 'sevilla', 'valencia', 'girona', 'celta vigo', 'freiburg', 'sc freiburg', 'wolfsburg', 'vfl wolfsburg', 'gladbach', 'm gladbach', 'borussia monchengladbach', 'hoffenheim', 'tsg hoffenheim', 'torino', 'udinese', 'genoa', 'rennes', 'stade rennais', 'botafogo', 'fluminense', 'corinthians', 'sao paulo', 'atletico mineiro', 'gremio', 'cruzeiro', 'internacional', 'santos', 'vasco da gama', 'twente', 'fc twente', 'az', 'az alkmaar', 'leeds united', 'sunderland', 'burnley', 'getafe', 'osasuna', 'espanyol', 'mallorca', 'rayo vallecano', 'celtic', 'rangers', 'galatasaray', 'fenerbahce', 'besiktas', 'club brugge', 'club brugge kv', 'olympiacos', 'red bull bragantino', 'mirassol', 'bahia', 'sevilla fc', 'strasbourg', 'rc strasbourg', 'hsv', 'hamburger sv', 'shakhtar', 'shaktar', 'shakhtar donetsk', 'bodo glimt', 'sassuolo', 'west brom', 'southampton', 'brest', 'toulouse', 'union berlin', 'mainz', 'bremen', 'werder bremen', 'schalke', 'atalanta bc', 'utrecht', 'fc utrecht'],
};
const _norm = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9& ]+/g, ' ').replace(/\s+/g, ' ').trim();
const TIER_OF = new Map(); for (const [v, names] of Object.entries(BIG_TIERS)) for (const n of names) TIER_OF.set(_norm(n), Number(v));
const tierValue = (name) => TIER_OF.get(_norm(name)) || 0;
function bigPicks(matches, o = {}) {
  const minValue = o.minValue == null ? 300 : o.minValue, minWins = o.minWins == null ? 3 : o.minWins, minProb = o.minProb == null ? 0.6 : o.minProb;
  const now = o.now == null ? Date.now() : o.now, horizon = (o.horizonH == null ? 72 : o.horizonH) * 3600000;
  const out = [];
  for (const m of matches || []) {
    const p = m && m.prediction; let v = m && m.value, approx = false;
    if (!Array.isArray(v) && m && m.home && m.away) { const a = tierValue(m.home.name), b = tierValue(m.away.name); if (a || b) { v = [a, b]; approx = true; } } // sem valor de plantel: escalão da equipa famosa
    if (!p || !p.groups || !Array.isArray(v) || m.finished) continue;
    const t = Date.parse(m.startingAt);
    if (!(t > now && t <= now + horizon)) continue;
    const prob = (id) => { for (const g of p.groups) for (const op of g.options) if (op.id === id) return { p: op.prob, label: op.label }; return null; };
    let best = null;
    for (const side of ['h', 'a']) {
      const val = side === 'h' ? v[0] : v[1], team = side === 'h' ? m.home : m.away, opp = side === 'h' ? m.away : m.home;
      if (!(val >= minValue)) continue;
      const wins = (team.form || []).slice(0, 5).filter((x) => x === 'V').length;
      if (wins < minWins) continue;
      const win = prob(side === 'h' ? '1x2:1' : '1x2:2'), dc = prob(side === 'h' ? 'dc:1X' : 'dc:X2');
      let pick = null;
      if (win && win.p >= 0.55) pick = { id: side === 'h' ? '1x2:1' : '1x2:2', prob: win.p, label: team.name + ' vence' };
      else if (dc && dc.p >= minProb) pick = { id: side === 'h' ? 'dc:1X' : 'dc:X2', prob: dc.p, label: team.name + ' ou empate' };
      if (!pick || pick.prob < minProb) continue;
      const c = { m, side, team: team.name, opp: opp.name, value: val, approx, wins, ...pick };
      if (!best || c.prob > best.prob) best = c;
    }
    if (best) out.push(best);
  }
  return out.sort((a, b) => b.prob - a.prob || b.value - a.value);
}
// aplica as ausências às médias de golos: ataque que falta marca menos; defesa que falta sofre mais
function applyAbs(lh, la, ab, P = PARAMS) {
  if (!ab || !(P.absAtt > 0 || P.absDef > 0)) return { lh, la };
  const att = (s) => clamp(1 - (P.absAtt || 0) * s, 0.6, 1), def = (s) => clamp(1 + (P.absDef || 0) * s, 1, 1.4);
  return { lh: clamp(lh * att(ab.h[0]) * def(ab.a[1]), 0.3, 3.5), la: clamp(la * att(ab.a[0]) * def(ab.h[1]), 0.3, 3.5) };
}

// Árbitro: mistura a média de cartões da carreira dele (encolhida para a média geral com poucos jogos) com o total esperado das equipas
function applyRef(x, y, ref, C) {
  if (!ref || !ref.g || !(ref.avg > 0) || !(C.refW > 0)) return { x, y };
  const prior = C.avg * 2, rs = (ref.avg * ref.g + prior * 10) / (ref.g + 10), tot = x + y;
  const f = ((1 - C.refW) * tot + C.refW * rs) / tot;
  return { x: clamp(x * f, 0.2, C.max / 2), y: clamp(y * f, 0.2, C.max / 2) };
}
// ---------- odds das casas -> golos esperados ----------
// Tira a margem da casa (normalização proporcional) e procura os golos esperados (casa, fora) que melhor explicam
// o 1X2, o total de golos (várias linhas) e ambas marcam. Devolve null se as odds forem insuficientes ou incoerentes.
function marketGoals(odds) {
  const m = odds && odds.m;
  if (!m) return null;
  const pair = (a, b) => (m[a] > 1 && m[b] > 1 ? (1 / m[a]) / (1 / m[a] + 1 / m[b]) : null);
  if (!(m['1x2:1'] > 1 && m['1x2:X'] > 1 && m['1x2:2'] > 1)) return null;
  const iv = [1 / m['1x2:1'], 1 / m['1x2:X'], 1 / m['1x2:2']], sv = iv[0] + iv[1] + iv[2];
  const t12 = iv.map((x) => x / sv);
  const lines = [];
  for (const l of [1.5, 2.5, 3.5, 4.5]) { const p = pair('ou:o' + l, 'ou:u' + l); if (p != null) lines.push([l, p]); }
  if (!lines.some((x) => x[0] === 2.5)) return null;
  const tb = pair('btts:Y', 'btts:N');
  const M = 12;
  const err = (lh, la) => {
    const A = pmf(lh, M), B = pmf(la, M);
    let w1 = 0, d = 0, w2 = 0;
    const tot = new Array(2 * M + 1).fill(0);
    for (let i = 0; i <= M; i++) for (let j = 0; j <= M; j++) { const q = A[i] * B[j]; tot[i + j] += q; if (i > j) w1 += q; else if (i === j) d += q; else w2 += q; }
    let e = (w1 - t12[0]) ** 2 + (d - t12[1]) ** 2 + (w2 - t12[2]) ** 2, n = 3;
    for (const [l, p] of lines) { let o = 0; for (let k = 0; k < tot.length; k++) if (k > l) o += tot[k]; e += (o - p) ** 2; n++; }
    if (tb != null) { e += ((1 - Math.exp(-lh)) * (1 - Math.exp(-la)) - tb) ** 2; n++; }
    return [e, n];
  };
  let x = 1.4, y = 1.1, step = 0.5, best = err(x, y)[0];
  while (step > 0.002) {
    let moved = false;
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, -1], [1, -1], [-1, 1]]) {
      const nx = x + dx * step, ny = y + dy * step;
      if (nx < 0.05 || ny < 0.05 || nx > 6 || ny > 6) continue;
      const e = err(nx, ny)[0];
      if (e < best - 1e-12) { best = e; x = nx; y = ny; moved = true; }
    }
    if (!moved) step /= 2;
  }
  const rmse = Math.sqrt(best / err(x, y)[1]);
  if (rmse > 0.05) return null; // odds incoerentes entre si
  return { lh: Math.round(x * 1000) / 1000, la: Math.round(y * 1000) / 1000, bk: odds.bk || '', rmse: Math.round(rmse * 1000) / 1000, sig: Math.round(x * 20) + '/' + Math.round(y * 20) };
}

// mercados candidatos à dica principal (a mais provável abaixo do teto, para não sair sempre o quase certo)
const PICK_RE = /^(1x2:[1X2]|dc:(1X|12|X2)|ou:(o|u)(1\.5|2\.5|3\.5|4\.5)|btts:[YN]|(th|ta):(o0\.5|o1\.5|u0\.5))$/; // "menos de 1,5" de uma equipa fica de fora da dica principal: um só golo muda tudo e falhou muito (55% real contra 70% previsto)
const PICK_CAP = 0.72;
const PICK_SHORT = { '1x2': 'Resultado', dc: 'Dupla hipótese', ou: 'Golos', btts: 'Ambas marcam', th: 'Golos da casa', ta: 'Golos do visitante' };

function buildPrediction(formHome, formAway, result, league, xs, cs, ref, ab, mk) {
  const xg = expectedGoals(formHome, formAway, league, xs);
  if (!xg) return null;
  let L = applyAbs(xg.lh, xg.la, ab);
  const mw = mk && PARAMS.mktWeight > 0 ? Math.min(1, PARAMS.mktWeight) : 0;
  if (mw) L = { lh: Math.exp((1 - mw) * Math.log(L.lh) + mw * Math.log(mk.lh)), la: Math.exp((1 - mw) * Math.log(L.la) + mw * Math.log(mk.la)) }; // mistura (média geométrica) com os golos que as odds implicam
  const J = joint(L.lh, L.la);

  // resultados exatos mais prováveis
  const byScore = new Map();
  for (const r of J) {
    const k = r.h + '-' + r.a;
    byScore.set(k, (byScore.get(k) || 0) + r.p);
  }
  const topScores = [...byScore.entries()].sort((x, y) => y[1] - x[1]).slice(0, 6);

  const groups = GROUPS.map((g) => ({
    key: g.key,
    label: g.label,
    options: g.options.map((op) => ({ id: op.id, label: op.label, prob: round3(probOf(J, op)) })),
  }));
  const csGroup = {
    key: 'cs',
    label: 'Resultados exatos mais prováveis',
    options: topScores.map(([k, p]) => ({ id: 'cs:' + k, label: k.replace('-', ' - '), prob: round3(p) })),
  };
  groups.splice(groups.findIndex((g) => g.key === 'tg'), 0, csGroup);
  // escanteios e cartões (só se houver estatísticas suficientes das duas equipas)
  const counts = {}, bases = {};
  for (const sp of ['C', 'K']) {
    const e = cs && cs[sp] && expectedCount(cs[sp].h, cs[sp].a, sp);
    if (!e) continue;
    if (sp === 'K') Object.assign(e, applyRef(e.x, e.y, ref, cparams('K')));
    const Jc = countJoint(e.x, e.y, sp);
    counts[sp] = [Math.round(e.x * 100) / 100, Math.round(e.y * 100) / 100];
    bases[sp] = [Math.round(e.bh * 1000) / 1000, Math.round(e.ba * 1000) / 1000];
    for (const g of COUNT_GROUPS) {
      if (g.space !== sp) continue;
      groups.push({ key: g.key, label: g.label, options: g.options.map((op) => ({ id: op.id, label: op.label, prob: round3(probOf(Jc, op)) })) });
    }
  }

  // dica principal: a opção mais provável entre muitos mercados, mas só até ao teto (acima disso é demasiado óbvia)
  let best = null, fallback = null;
  for (const g of GROUPS) {
    for (const op of g.options) {
      if (!PICK_RE.test(op.id)) continue;
      const prob = probOf(J, op), c = { id: op.id, short: g.short || PICK_SHORT[g.key] || g.label, pickLabel: op.label, prob };
      if (!fallback || prob < fallback.prob) fallback = c;
      if (prob <= PICK_CAP && (!best || prob > best.prob)) best = c;
    }
  }
  if (!best) best = fallback;
  best.prob = round3(best.prob);
  best.confidence = confidence(best.prob);

  // base = forma bruta (sem vantagem de casa) e pv = versão dos parâmetros: servem para a aprendizagem (lib/learn.js)
  const pred = { v: 2, xg: [Math.round(L.lh * 100) / 100, Math.round(L.la * 100) / 100], base: [Math.round(xg.bh * 1000) / 1000, Math.round(xg.ba * 1000) / 1000], pv: PARAMS.version || 0, rev: REV, sh: PARAMS.half1Share, bs: PARAMS.bttsShift || 0, dr: PARAMS.dcRho || 0, groups, best };
  if (xg.xw > 0) { // estatísticas usadas (xG por jogo: a favor / sofrido) e o peso que tiveram
    const r2 = (x) => Math.round(x * 100) / 100;
    pred.st = { h: [r2(xs.h.f), r2(xs.h.a)], a: [r2(xs.a.f), r2(xs.a.a)], w: r2(xg.xw) };
  }
  if (mw) pred.mk = { l: [mk.lh, mk.la], w: mw, bk: mk.bk, sig: mk.sig, rm: mk.rmse }; // golos esperados implícitos nas odds e peso usado
  if (counts.C) pred.cx = counts.C;
  if (counts.K) pred.kx = counts.K;
  if (ab) pred.ab = { h: ab.h.map((x) => Math.round(x * 1000) / 1000), a: ab.a.map((x) => Math.round(x * 1000) / 1000), src: ab.src, sig: ab.sig, l0: [Math.round(xg.lh * 1000) / 1000, Math.round(xg.la * 1000) / 1000] }; // l0 = médias antes das ausências (para a aprendizagem)
  if (ref && ref.g && ref.avg > 0) pred.rf = [Math.round(ref.avg * 100) / 100, ref.g]; // árbitro usado: média de cartões por jogo e nº de jogos
  if (counts.C || counts.K) pred.cb = bases; // bases brutas (sem vantagem de casa): servem para a aprendizagem de escanteios e cartões
  return rescore(pred, result);
}

// Atualiza os acertos de uma previsão já guardada (as probabilidades não mudam)
function rescore(pred, result) {
  const groups = pred.groups.map((g) => ({
    ...g,
    options: g.options.map((op) => ({ ...op, hit: evaluate(op.id, result) })),
  }));
  return { ...pred, groups, best: { ...pred.best, hit: evaluate(pred.best.id, result) } };
}

// ---------- construtor de aposta ----------
// Probabilidade de TODAS as seleções acontecerem no mesmo jogo, a partir da distribuição conjunta.
// Dentro dos golos respeita as ligações entre mercados (ex.: "mais de 2,5" e "ambas marcam" andam juntos), ao contrário
// de multiplicar probabilidades soltas. Golos, escanteios e cartões são tratados como independentes entre si.
// X = { C: distribuição dos escanteios, K: distribuição dos cartões } (opcional). Seleções anuladas ('void') contam como não acertadas.
function comboProb(J, ids, X) {
  const ops = ids.map(optionFor);
  if (!ops.length || ops.some((x) => !x)) return null;
  const by = { G: [], C: [], K: [] };
  ops.forEach((op) => by[op.space || 'G'].push(op));
  let prob = 1;
  for (const sp of ['G', 'C', 'K']) {
    if (!by[sp].length) continue;
    const JJ = sp === 'G' ? J : X && X[sp];
    if (!JJ) return null;
    let yes = 0;
    for (const r of JJ) if (by[sp].every((op) => op.test(r) === true)) yes += r.p;
    prob *= yes;
  }
  return prob;
}

// Sugestões de combinações, por nível de risco. Usa quase todos os mercados (resultado, total de golos, ambas marcam,
// golos de cada equipa, vitória sem sofrer, margem, 1.ª parte, parte com mais golos, escanteios, cartões), no máximo uma
// seleção por "família" (1X2, dupla hipótese, margem e vitória sem sofrer contam como uma só). Só entram combinações em
// que as seleções se reforçam (probabilidade conjunta acima do produto das separadas) e sem redundâncias (uma seleção
// que já implica a outra). Em cada nível escolhe as que mais se reforçam, evitando repetir sempre as mesmas seleções.
const FAMILY = { '1x2': 'res', dc: 'res', margin: 'res', wtn: 'res', ou: 'ou', btts: 'btts', th: 'th', ta: 'ta', h1x2: 'h1', hou: 'hou', half: 'half',
  h2ou: 'h2ou', h2x2: 'h2', hbtts: 'hb', hboth: 'hbo', par: 'par', tg: 'tg',
  ck: 'ck', cth: 'cth', cta: 'cta', c1: 'c1', kt: 'kt', kth: 'kth', kta: 'kta', k1: 'k1' };
const LINES = { ou: /:(o|u)(0\.5|1\.5|2\.5|3\.5|4\.5)$/, h2ou: /:(o|u)(0\.5|1\.5|2\.5)$/, tg: /:(1|2|3)$/, th: /:(o|u)(0\.5|1\.5)$/, ta: /:(o|u)(0\.5|1\.5)$/, hou: /:(o|u)(0\.5|1\.5)$/,
  ck: /:(o|u)(7\.5|8\.5|9\.5|10\.5|11\.5)$/, cth: /:(o|u)(3\.5|4\.5|5\.5)$/, cta: /:(o|u)(3\.5|4\.5|5\.5)$/, kt: /:(o|u)(3\.5|4\.5)$/, kth: /:(o|u)(0\.5|1\.5)$/, kta: /:(o|u)(0\.5|1\.5)$/ };
const BANDS = [
  { key: 'safe', label: 'Mais segura', lo: 0.5, hi: 0.8 },
  { key: 'mid', label: 'Equilibrada', lo: 0.28, hi: 0.5 },
  { key: 'bold', label: 'Mais arriscada', lo: 0.12, hi: 0.28 },
];
function comboSuggest(J0, perBand = 2, X) {
  const SP = { G: J0.filter((r) => r.p > 1e-7) }; // ignora resultados de probabilidade desprezável (mais rápido)
  if (X && X.C) SP.C = X.C.filter((r) => r.p > 1e-7);
  if (X && X.K) SP.K = X.K.filter((r) => r.p > 1e-7);
  const cands = [];
  for (const g of [...GROUPS, ...COUNT_GROUPS]) {
    const fam = FAMILY[g.key], sp = g.space || 'G', JJ = SP[sp];
    if (!fam || !JJ) continue;
    for (const op of g.options) {
      if (LINES[g.key] && !LINES[g.key].test(op.id)) continue;
      const mask = new Uint8Array(JJ.length);
      let pr = 0;
      for (let i = 0; i < JJ.length; i++) if (op.test(JJ[i]) === true) { mask[i] = 1; pr += JJ[i].p; }
      if (pr < 0.25 || pr > 0.85) continue; // só seleções realmente incertas (nem quase impossíveis nem quase certas)
      cands.push({ fam, sp, id: op.id, label: `${g.short || g.label}: ${op.label}`, mask, pr });
    }
  }
  // probabilidade conjunta dentro de um espaço
  const conj = (xs, sp) => {
    const JJ = SP[sp];
    let c = 0;
    for (let i = 0; i < JJ.length; i++) { let ok = 1; for (const x of xs) if (!x.mask[i]) { ok = 0; break; } if (ok) c += JJ[i].p; }
    return c;
  };
  const all = [];
  const consider = (chosen) => {
    const sps = [...new Set(chosen.map((x) => x.sp))];
    let c = 1;
    for (const sp of sps) c *= conj(chosen.filter((x) => x.sp === sp), sp);
    if (c < 0.12 || c > 0.8) return;
    if (c >= 0.985 * Math.min(...chosen.map((x) => x.pr))) return; // uma seleção já implica as outras
    const indep = chosen.reduce((a, x) => a * x.pr, 1);
    if (c < indep * 1.05) return; // só seleções que se reforçam
    for (let a = 0; a < chosen.length; a++) for (let b = a + 1; b < chosen.length; b++) {
      if (chosen[a].sp !== chosen[b].sp) continue; // espaços diferentes são independentes
      const JJ = SP[chosen[a].sp];
      let both = 0;
      for (let i = 0; i < JJ.length; i++) if (chosen[a].mask[i] && chosen[b].mask[i]) both += JJ[i].p;
      if (both >= 0.985 * Math.min(chosen[a].pr, chosen[b].pr)) return; // par redundante
    }
    all.push({ ids: chosen.map((x) => x.id), labels: chosen.map((x) => x.label), prob: c, indep, lift: c / indep, onlyCounts: chosen.every((x) => x.sp !== 'G'), anyCounts: chosen.some((x) => x.sp !== 'G') });
  };
  for (let i = 0; i < cands.length; i++) for (let j = i + 1; j < cands.length; j++) {
    if (cands[i].fam === cands[j].fam) continue;
    consider([cands[i], cands[j]]);
    for (let k = j + 1; k < cands.length; k++) {
      if (cands[k].fam === cands[i].fam || cands[k].fam === cands[j].fam) continue;
      consider([cands[i], cands[j], cands[k]]);
    }
  }
  // Escolha com variedade: em cada passo leva a combinação que mais se reforça, mas castiga as famílias e as seleções
  // que já apareceram (assim não saem sempre as mesmas, nem só 1.ª parte), e uma mesma seleção entra em poucas sugestões.
  const HALF = new Set(['h1', 'hou', 'half', 'h2ou', 'h2', 'hb', 'hbo']), SECOND = new Set(['h2ou', 'h2', 'hb2', 'hbo']);
  const PFX = {};
  for (const g of [...GROUPS, ...COUNT_GROUPS]) for (const op of g.options) PFX[op.id.split(':')[0]] = FAMILY[g.key] || g.key;
  const famOf = (id) => PFX[id.split(':')[0]] || id.split(':')[0];
  const famUse = new Map(), used = new Map(), out = [], taken = new Set();
  const key = (c) => c.ids.join('|');
  const score = (c) => {
    let pen = 1;
    for (const id of c.ids) pen += 0.7 * (famUse.get(famOf(id)) || 0) + 0.5 * (used.get(id) || 0);
    return c.lift / pen;
  };
  const take = (c, band, bandLabel) => {
    taken.add(key(c));
    c.ids.forEach((id) => { used.set(id, (used.get(id) || 0) + 1); const f = famOf(id); famUse.set(f, (famUse.get(f) || 0) + 1); });
    out.push({ band, bandLabel, ...c });
  };
  const pick = (n, band, bandLabel, ok) => {
    for (let k = 0; k < n; k++) {
      let best = null, bs = -1;
      for (const c of all) {
        if (taken.has(key(c)) || !ok(c)) continue;
        if (c.ids.some((id) => (used.get(id) || 0) >= 2)) continue;
        const sc = score(c);
        if (sc > bs) { bs = sc; best = c; }
      }
      if (!best) break;
      take(best, band, bandLabel);
    }
  };
  const has = (c, set) => c.ids.some((id) => set.has(famOf(id)));
  const secondHalf = (c) => c.ids.some((id) => /^(h2ou|h2|hb2|hbh|hba):/.test(id));
  for (const band of BANDS) pick(perBand, band.key, band.label, (c) => c.prob >= band.lo && c.prob < band.hi);
  // grupos temáticos: a 2.ª parte, a 1.ª parte, golos por equipa, escanteios e cartões
  pick(2, 'h2', 'Com a 2.ª parte', (c) => !c.anyCounts && secondHalf(c) && c.prob >= 0.15 && c.prob < 0.75);
  pick(1, 'h1', 'Com a 1.ª parte', (c) => !c.anyCounts && c.ids.some((id) => /^(hou|h1):/.test(id)) && !has(c, SECOND) && c.prob >= 0.15 && c.prob < 0.75);
  pick(2, 'team', 'Golos de cada equipa', (c) => !c.anyCounts && c.ids.some((id) => /^(th|ta|wtn|cs0|hbh|hba):/.test(id)) && c.prob >= 0.15 && c.prob < 0.75);
  pick(perBand, 'cnt', 'Escanteios e cartões', (c) => c.onlyCounts && c.ids.length === 2 && c.prob >= 0.2 && c.prob < 0.7);
  return out;
}

const API = {
  DEFAULTS, REV, setParams, getParams,
  pmf, mixOf, goalsFrom, sides, isFinished, kickoffTs, FORM_N, formOf, lastGames, teamRatings, adjustForm, expectedGoals, joint,
  evaluate, toResult, buildPrediction, marketGoals, teamValue, bigPicks, tierValue, rescore, confidence, GROUPS, COUNT_GROUPS, countJoint, comboProb, comboSuggest, nbPmf, cparams, COUNT, applyRef, absence, applyAbs,
};
// Node (gerador e testes) e navegador (o site usa o mesmo motor no construtor de aposta)
if (typeof module !== 'undefined' && module.exports) module.exports = API;
else if (typeof window !== 'undefined') window.Engine = API;
