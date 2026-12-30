'use strict';
// Os três modos de dica (seguro, total, arriscado): escolha de uma opção por jogo a partir das probabilidades da previsão.
// Usado pelo site (index.html) e pelo gerador (data/modos.json), para os dois darem sempre a mesma escolha.
// `calibrated(prob)` devolve a chance corrigida pelo histórico (no gerador e no site vem de desempenho.json).
(function (root) {
  function make(calibrated) {
    var SAFE_KEYS = { dc: 1, ou: 1, th: 1, ta: 1, '1x2': 1, btts: 1 }; // só mercados de golos/resultado
    function plainPick(key, label) {
      var l = label.replace(/ \(1X\)| \(12\)| \(X2\)/, '');
      if (key === 'ou') return l + ' golos no jogo';
      if (key === 'th') return l + ' golos da casa';
      if (key === 'ta') return l + ' golos do visitante';
      if (key === 'btts') return 'Ambas as equipas marcam: ' + l;
      return l;
    }
    // modo arriscado: usa todos os mercados (1.ª e 2.ª parte, margem, intervalo/final, escanteios, cartões...), menos resultado exato e "empate anula"
    var RISK_SKIP = { cs: 1, dnb: 1 };
    function riskPick(p) {
      var cands = [];
      p.groups.forEach(function (g) {
        if (RISK_SKIP[g.key]) return;
        (g.options || []).forEach(function (o) {
          var e = calibrated(o.prob);
          if (e < 0.3 || e >= 0.45) return;
          cands.push({ id: o.id, short: SAFE_KEYS[g.key] ? 'Mais odd' : (g.short || g.label), pickLabel: SAFE_KEYS[g.key] ? plainPick(g.key, o.label) : o.label, prob: e, raw: o.prob, confidence: 'baixa', hit: hitOf(o) });
        });
      });
      if (!cands.length) return null;
      var top = Math.max.apply(null, cands.map(function (c) { return c.prob; }));
      // entre as quase tão prováveis como a melhor escolhe uma de forma estável por jogo (para não saírem sempre os mesmos mercados)
      var near = cands.filter(function (c) { return c.prob >= top - 0.04; });
      var h = Math.abs(Math.round(((p.xg && p.xg[0]) || 0) * 1000) + Math.round(((p.xg && p.xg[1]) || 0) * 7919));
      return near[h % near.length];
    }
    // modo seguro: a opção mais provável dos mercados de golos/resultado (sem "mais de 0,5", chance até 90%)
    function hitOf(o) { return o.hit === true || o.hit === false || o.hit === 'void' ? o.hit : null; }
    var SAFE_CAP = 0.9;
    function safeBest(p) {
      var best = null;
      p.groups.forEach(function (g) {
        if (!SAFE_KEYS[g.key]) return;
        (g.options || []).forEach(function (o) {
          if (/:o0\.5$/.test(String(o.id))) return; // "mais de 0,5" quase sempre acontece e paga ~1,06
          var e = calibrated(o.prob);
          if (e > SAFE_CAP) return;
          if (!best || e > best.prob || (e === best.prob && o.prob > best.raw)) best = { id: o.id, key: g.key, short: 'Mais seguro', pickLabel: plainPick(g.key, o.label), prob: e, raw: o.prob, confidence: e >= 0.8 ? 'alta' : e >= 0.65 ? 'média' : 'baixa', hit: hitOf(o) };
        });
      });
      return best;
    }
    // modo total: usa TODOS os mercados (golos, partes, margem, intervalo/final, escanteios, cartões...), menos resultado exato, "empate anula" e "mais de 0,5",
    // com chance até 85%. Para não repetir o modo seguro, não usa a opção nem o mercado que o modo seguro escolheria nesse jogo.
    // Para dar variedade (senão saía sempre o mesmo mercado), entre os mercados quase tão prováveis como o melhor (até 8 pontos abaixo) escolhe um de forma estável por jogo
    var TOTAL_CAP = 0.85, TOTAL_BAND = 0.08;
    function totalPick(p) {
      var sg = safeBest(p), cands = [];
      p.groups.forEach(function (g) {
        if (RISK_SKIP[g.key] || (sg && g.key === sg.key)) return;
        (g.options || []).forEach(function (o) {
          if (/:o0\.5$/.test(String(o.id))) return;
          var e = calibrated(o.prob);
          if (e > TOTAL_CAP) return;
          cands.push({ id: o.id, key: g.key, short: SAFE_KEYS[g.key] ? 'Mais seguro' : (g.short || g.label), pickLabel: SAFE_KEYS[g.key] ? plainPick(g.key, o.label) : o.label, prob: e, raw: o.prob, confidence: e >= 0.8 ? 'alta' : e >= 0.65 ? 'média' : 'baixa', hit: hitOf(o) });
        });
      });
      if (!cands.length) return null;
      var top = Math.max.apply(null, cands.map(function (c) { return c.prob; }));
      var near = cands.filter(function (c) { return c.prob >= top - TOTAL_BAND; });
      var fams = []; near.forEach(function (c) { if (fams.indexOf(c.key) < 0) fams.push(c.key); }); fams.sort();
      var h = Math.abs(Math.round(((p.xg && p.xg[0]) || 0) * 1000) + Math.round(((p.xg && p.xg[1]) || 0) * 7919));
      var fam = fams[h % fams.length];
      return near.filter(function (c) { return c.key === fam; }).sort(function (a, b) { return b.prob - a.prob; })[0];
    }
    return { SAFE_KEYS: SAFE_KEYS, RISK_SKIP: RISK_SKIP, plainPick: plainPick, hitOf: hitOf, riskPick: riskPick, safeBest: safeBest, totalPick: totalPick };
  }
  // chance corrigida pelo histórico a partir das faixas de desempenho.json (fica-se sempre com a mais baixa das duas)
  function calibrator(bins) {
    return function (pr) {
      var r = null;
      (bins || []).forEach(function (b) { if (pr >= b.from && pr < b.to && b.n >= 100) r = b.hits / b.n; });
      return r === null ? pr : Math.min(pr, r);
    };
  }
  // jogos terminados com previsão registada antes do jogo, com o que cada modo teria escolhido: [data, casa, fora, liga, [seguro, total, arriscado]],
  // cada escolha = [texto, chance, 1 entrou / 0 falhou]. Jogos sem resultado válido (ex.: anulado) ficam de fora dessa escolha.
  function build(days, bins) {
    var M = make(calibrator(bins)), out = [];
    var txt = function (c) { return (c.short ? c.short + ': ' : '') + c.pickLabel; };
    days.forEach(function (d) {
      (d.matches || []).forEach(function (m) {
        var p = m.prediction;
        if (!(m.finished && m.preGame && p && p.v === 2 && p.groups)) return;
        var sf = M.safeBest(p), tt = M.totalPick(p) || sf, rk = M.riskPick(p) || sf;
        var row = [d.date, m.home.name, m.away.name, m.league || '', [sf, tt, rk].map(function (c) {
          return c && (c.hit === true || c.hit === false) ? [txt(c), Math.round(c.prob * 1000) / 1000, c.hit ? 1 : 0] : null;
        })];
        if (row[4].some(Boolean)) out.push(row);
      });
    });
    return out;
  }
  var API = { make: make, calibrator: calibrator, build: build };
  if (typeof module !== 'undefined' && module.exports) module.exports = API;
  else root.Modes = API;
})(typeof window !== 'undefined' ? window : this);
