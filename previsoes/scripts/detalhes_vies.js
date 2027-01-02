// Teste: olhar para os detalhes dos jogos passados (o que entrou e o que não) de cada equipa ajuda a prever o jogo seguinte?
// Para cada equipa: média (real − previsto) nos últimos jogos, por mercado. Ajusta a chance: logit(p') = logit(p) + k·(resíduos). Walk-forward.
const fs = require('fs'), path = require('path');
const dir = path.join(__dirname, '..', 'data'), W = +process.argv[2] || 20, SHR = +process.argv[3] || 5;
const ms = [];
for (const f of fs.readdirSync(dir).filter((f) => /^\d{4}-\d\d-\d\d\.json$/.test(f)).sort()) {
  const d = JSON.parse(fs.readFileSync(path.join(dir, f)));
  for (const m of d.matches || []) if (m.finished && m.preGame && m.prediction && m.prediction.v === 2) ms.push(m);
}
ms.sort((a, b) => a.startingAt < b.startingAt ? -1 : 1);
const TOT = new Set(['ou', 'btts', 'hou', 'h2ou']);
const hist = {}; // equipa -> [{id: resíduo}]
const lg = (p) => Math.log(p / (1 - p)), sg = (x) => 1 / (1 + Math.exp(-x));
const rec = []; // {mi, kind, p, y, x}
// resíduo médio encolhido: soma dos (real − previsto) a dividir por (n + encolhimento)
const f2 = (team, id) => { const h = (hist[team] || []).slice(-W).map((r) => r[id]).filter((v) => v !== undefined); return h.reduce((a, b) => a + b, 0) / (h.length + SHR); };
ms.forEach((m, mi) => {
  const hn = m.home.name, an = m.away.name, rh = {}, ra = {}, P = {};
  for (const g of m.prediction.groups) for (const o of g.options || []) P[o.id] = o;
  for (const g of m.prediction.groups) {
    if (!TOT.has(g.key)) continue;
    for (const o of g.options) {
      if (o.hit !== true && o.hit !== false) continue;
      if (o.prob < 0.12 || o.prob > 0.88) continue;
      rec.push({ mi, kind: 'tot', p: o.prob, y: o.hit ? 1 : 0, x: f2(hn, o.id) + f2(an, o.id) });
    }
  }
  for (const [id, side] of [['1x2:1', 'h'], ['1x2:2', 'a']]) { const o = P[id]; if (!o || (o.hit !== true && o.hit !== false)) continue; const tm = side === 'h' ? hn : an; rec.push({ mi, kind: 'res', p: o.prob, y: o.hit ? 1 : 0, x: f2(tm, 'W') }); }
  // atualizar histórico depois do jogo
  for (const g of m.prediction.groups) for (const o of g.options || []) { if (!TOT.has(g.key) || (o.hit !== true && o.hit !== false)) continue; const r = (o.hit ? 1 : 0) - o.prob; (rh[o.id] = r); (ra[o.id] = r); }
  const w1 = P['1x2:1'], w2 = P['1x2:2'];
  if (w1 && (w1.hit === true || w1.hit === false)) rh.W = (w1.hit ? 1 : 0) - w1.prob;
  if (w2 && (w2.hit === true || w2.hit === false)) ra.W = (w2.hit ? 1 : 0) - w2.prob;
  (hist[hn] = hist[hn] || []).push(rh); (hist[an] = hist[an] || []).push(ra);
});
function ll(r, k) { const q = Math.min(0.999, Math.max(0.001, sg(lg(r.p) + k * r.x))); return r.y ? Math.log(q) : Math.log(1 - q); }
const cut = ms[Math.floor(ms.length * 0.5)].startingAt;
for (const kind of ['tot', 'res']) {
  const R = rec.filter((r) => r.kind === kind), tr = R.filter((r) => ms[r.mi].startingAt < cut), te = R.filter((r) => ms[r.mi].startingAt >= cut);
  let bk = 0, bv = -1e18;
  for (let k = -2; k <= 6.001; k += 0.25) { const v = tr.reduce((s, r) => s + ll(r, k), 0); if (v > bv) { bv = v; bk = k; } }
  // ganho por jogo (agrupado por jogo para o erro-padrão)
  const byM = {}; for (const r of te) byM[r.mi] = (byM[r.mi] || 0) + ll(r, bk) - ll(r, 0);
  const v = Object.values(byM), n = v.length, mean = v.reduce((a, b) => a + b, 0) / n, sd = Math.sqrt(v.reduce((a, b) => a + (b - mean) ** 2, 0) / (n - 1));
  const xs = te.map((r) => r.x), sdx = Math.sqrt(xs.reduce((a, b) => a + b * b, 0) / xs.length);
  console.log(kind === 'tot' ? 'Totais/ambas marcam' : 'Vitória (1 e 2)', '| treino', tr.length, 'teste', te.length, 'jogos teste', n, '| k escolhido', bk, '| ganho por jogo', mean.toFixed(4), '±', (sd / Math.sqrt(n)).toFixed(4), '| desvio de x', sdx.toFixed(3));
  for (const k of [0.5, 1, 2]) { const b2 = {}; for (const r of te) b2[r.mi] = (b2[r.mi] || 0) + ll(r, k) - ll(r, 0); const vv = Object.values(b2); console.log('   k fixo', k, 'ganho', (vv.reduce((a, b) => a + b, 0) / vv.length).toFixed(4)); }
}
