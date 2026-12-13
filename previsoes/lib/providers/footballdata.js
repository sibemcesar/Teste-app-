'use strict';
// Fonte de dados: football-data.org v4 (variável FOOTBALLDATA_TOKEN).
// Plano grátis: 12 competições e 10 pedidos por minuto. Faz 1 pedido por competição (a época inteira):
// isso traz de uma vez a forma de todas as equipas e os jogos que ainda vão acontecer.
// Os jogos são convertidos para o mesmo formato interno usado pelo motor (estilo Sportmonks).
const BASE = 'https://api.football-data.org/v4';
// Premier League, Championship, Bundesliga, Serie A, La Liga, Ligue 1, Eredivisie, Primeira Liga, Brasileirão, Champions League
const DEFAULT_COMPS = 'PL,ELC,BL1,SA,PD,FL1,DED,PPL,BSA,CL';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pace = () => (process.env.FD_PACE_MS != null ? Number(process.env.FD_PACE_MS) : 6500); // 10 pedidos/minuto

async function fdGet(path) {
  const token = (process.env.FOOTBALLDATA_TOKEN || '').trim();
  if (!token) throw Object.assign(new Error('FOOTBALLDATA_TOKEN em falta'), { status: 500 });
  for (let attempt = 0; attempt < 3; attempt++) {
    const r = await fetch(BASE + path, { headers: { 'X-Auth-Token': token } });
    if (r.status === 429) { // limite por minuto: espera e tenta outra vez
      const wait = Number(r.headers && r.headers.get && r.headers.get('retry-after')) || 60;
      console.warn('football-data.org: limite atingido, a esperar ' + wait + 's');
      await sleep(Math.min(wait, 90) * 1000);
      continue;
    }
    if (!r.ok) {
      let msg = '';
      try { msg = (await r.text()).slice(0, 160).replace(/\s+/g, ' '); } catch (e) { /* sem corpo */ }
      throw Object.assign(new Error('football-data.org respondeu ' + r.status + (msg ? ' (' + msg + ')' : '')), { status: 502 });
    }
    return r.json();
  }
  throw Object.assign(new Error('football-data.org: limite de pedidos'), { status: 429 });
}

// Converte um jogo da football-data.org para o formato interno
function toFixture(m, comp) {
  const finished = m.status === 'FINISHED';
  const sc = m.score || {};
  // Resultado dos 90 minutos: com prolongamento/penáltis usa regularTime, se existir (senão fica sem resultado)
  const ft = !finished ? null : (!sc.duration || sc.duration === 'REGULAR') ? sc.fullTime : (sc.regularTime || null);
  const scores = [];
  const push = (description, t) => {
    if (t && t.home != null && t.away != null) {
      scores.push({ description, score: { goals: t.home, participant: 'home' } });
      scores.push({ description, score: { goals: t.away, participant: 'away' } });
    }
  };
  if (finished) { push('CURRENT', ft); push('1ST_HALF', sc.halfTime); }
  const team = (t, location) => ({ id: t.id, name: t.shortName || t.name, image_path: t.crest || '', meta: { location } });
  return {
    id: m.id,
    starting_at: String(m.utcDate || '').replace('T', ' ').replace('Z', ''),
    state: { short_name: finished ? 'FT' : m.status },
    league: { name: (m.competition && m.competition.name) || (comp && comp.name) || '', id: 'fd_' + ((m.competition && m.competition.code) || (comp && comp.code) || '') },
    season_id: (m.season && m.season.id) ? 'fs_' + m.season.id : undefined,
    participants: [team(m.homeTeam, 'home'), team(m.awayTeam, 'away')],
    scores,
  };
}

let poolPromise = null;

// Todos os jogos da época das competições escolhidas (carrega uma vez por execução)
function loadPool() {
  if (!poolPromise) {
    poolPromise = (async () => {
      const comps = (process.env.FD_COMPETITIONS || DEFAULT_COMPS).split(',').map((s) => s.trim()).filter(Boolean);
      const all = [], errors = [];
      for (let i = 0; i < comps.length; i++) {
        try {
          const j = await fdGet(`/competitions/${comps[i]}/matches`);
          let n = 0;
          for (const m of j.matches || []) {
            if (!m.homeTeam || !m.homeTeam.id || !m.awayTeam || !m.awayTeam.id) continue; // equipas ainda por definir
            all.push(toFixture(m, j.competition)); n++;
          }
          console.log('football-data.org', comps[i], n, 'jogos');
        } catch (e) {
          errors.push(comps[i] + ': ' + e.message);
        }
        if (i < comps.length - 1) await sleep(pace());
      }
      try { // a lista da época pode vir com estados antigos: pede também os jogos de ontem a amanhã (1 pedido) e usa essa versão, mais fresca
        await sleep(pace());
        const day = (k) => new Date(Date.now() + k * 86400000).toISOString().slice(0, 10);
        const j = await fdGet(`/matches?dateFrom=${day(-1)}&dateTo=${day(1)}`);
        const byId = new Map(all.map((f, i) => [f.id, i])), st = {};
        let upd = 0, fin = 0;
        for (const m of j.matches || []) {
          if (!m.homeTeam || !m.homeTeam.id || !m.awayTeam || !m.awayTeam.id) continue;
          st[m.status] = (st[m.status] || 0) + 1;
          const f = toFixture(m, m.competition), i = byId.get(f.id);
          if (i == null) continue;
          if (all[i].state.short_name !== f.state.short_name) upd++;
          if (f.state.short_name === 'FT' && all[i].state.short_name !== 'FT') fin++;
          if (all[i].state.short_name === 'FT' && f.state.short_name !== 'FT') continue; // um terminado não volta atrás
          all[i] = f;
        }
        console.log('football-data.org /matches (ontem a amanhã):', JSON.stringify(st), '| estados diferentes da época:', upd, '| terminados a mais:', fin);
      } catch (e) { console.warn('football-data.org /matches:', e.message); }
      { // diagnóstico: estados dos jogos de ontem e de hoje
        const d0 = Date.now() - 36 * 3600000, d1 = Date.now(), st = {};
        for (const f of all) { const t = Date.parse(f.starting_at.replace(' ', 'T') + 'Z'); if (t >= d0 && t <= d1) st[f.state.short_name] = (st[f.state.short_name] || 0) + 1; }
        console.log('football-data.org estados (últimas 36 h):', JSON.stringify(st));
      }
      if (!all.length) throw Object.assign(new Error('football-data.org: nenhuma competição carregada (' + errors.join('; ') + ')'), { status: 502 });
      if (errors.length) console.warn('football-data.org: competições ignoradas: ' + errors.join('; '));
      return all;
    })();
    poolPromise.catch(() => { poolPromise = null; }); // se falhar, a próxima chamada tenta de novo
  }
  return poolPromise;
}

async function listFixtures(date) {
  const pool = await loadPool();
  return pool.filter((f) => f.starting_at.slice(0, 10) === date);
}

async function history(teamId) {
  const pool = await loadPool();
  return pool.filter((f) => f.participants.some((p) => p.id === teamId));
}

// ---------- classificação e melhores marcadores (cache de 12 h, guardada em data/classificacoes.json e data/marcadores.json) ----------
const TTL = 12 * 3600 * 1000;
const team = (t) => (t && (t.shortName || t.name)) || '';
function parseStandings(j) {
  const tabs = ((j && j.standings) || []).filter((s) => s.type === 'TOTAL' && Array.isArray(s.table));
  const rows = [];
  for (const s of tabs) {
    const g = tabs.length > 1 && s.group ? String(s.group).replace(/^GROUP_/, '') : undefined;
    for (const r of s.table) rows.push({ ...(g ? { g } : {}), p: r.position, id: r.team && r.team.id, n: team(r.team), mp: r.playedGames, w: r.won, d: r.draw, l: r.lost, gf: r.goalsFor, ga: r.goalsAgainst, pts: r.points });
  }
  return rows;
}
function parseScorers(j) {
  return ((j && j.scorers) || []).map((s, i) => ({ p: i + 1, n: (s.player && s.player.name) || '', t: team(s.team), g: s.goals || 0, a: s.assists == null ? null : s.assists, pen: s.penalties == null ? null : s.penalties, mp: s.playedMatches }));
}
// Atualiza só o que está desatualizado (≈2 pedidos por competição, 1 a cada 6,5 s). Devolve { stand, scor, changed }.
async function refreshTables(stand, scor, opts) {
  const o = opts || {}, now = o.now || Date.now(), ttl = o.ttl || TTL;
  const comps = (process.env.FD_COMPETITIONS || DEFAULT_COMPS).split(',').map((s) => s.trim()).filter(Boolean);
  stand = { ...(stand || {}) }; scor = { ...(scor || {}) };
  let changed = false, first = true;
  const step = async () => { if (!first) await sleep(pace()); first = false; };
  for (const c of comps) {
    const key = 'fd_' + c;
    if (!(stand[key] && now - stand[key].t < ttl)) {
      try { await step(); const j = await fdGet(`/competitions/${c}/standings`); const rows = parseStandings(j);
        if (rows.length) { stand[key] = { t: now, sid: j.season && j.season.id ? 'fs_' + j.season.id : '', name: (j.competition && j.competition.name) || c, rows }; changed = true; } }
      catch (e) { console.warn('classificação ' + c + ':', e.message); if (e.status === 429) break; }
    }
    if (!(scor[key] && now - scor[key].t < ttl)) {
      try { await step(); const j = await fdGet(`/competitions/${c}/scorers?limit=20`); const rows = parseScorers(j);
        if (rows.length) { scor[key] = { t: now, name: (j.competition && j.competition.name) || c, rows }; changed = true; } }
      catch (e) { console.warn('marcadores ' + c + ':', e.message); if (e.status === 429) break; }
    }
  }
  return { stand, scor, changed };
}

// ---------- confrontos diretos: só RECOLHA (guardados em data/h2h.json; ainda não entram no modelo) ----------
function parseH2h(j) {
  const a = (j && j.aggregates) || {}, ms = ((j && j.matches) || []).slice(0, 10);
  const games = ms.map((m) => { const ft = (m.score && m.score.fullTime) || {}; return { d: String(m.utcDate || '').slice(0, 10), h: team(m.homeTeam), a: team(m.awayTeam), sh: ft.home, sa: ft.away }; })
    .filter((g) => g.sh != null && g.sa != null);
  return { n: a.numberOfMatches || games.length, hw: a.homeTeam ? a.homeTeam.wins : null, d: a.homeTeam ? a.homeTeam.draws : null, aw: a.awayTeam ? a.awayTeam.wins : null, goals: a.totalGoals == null ? null : a.totalGoals, games };
}
// Para cada jogo futuro ainda sem registo, pede o histórico entre as duas equipas (no máximo `max` por execução).
async function collectH2h(cache, upcoming, max) {
  cache = { ...(cache || {}) };
  let n = 0, changed = false;
  for (const m of upcoming) {
    if (cache[m.id] || n >= (max || 25)) continue;
    try {
      if (n) await sleep(pace());
      n++;
      const h = parseH2h(await fdGet(`/matches/${m.id}/head2head?limit=10`));
      cache[m.id] = { t: Date.now(), start: m.startingAt, home: m.home, away: m.away, lg: m.league, ...h }; changed = true;
    } catch (e) { console.warn('h2h ' + m.id + ':', e.message); if (e.status === 429 || /403|404/.test(e.message)) break; }
  }
  return { cache, changed, n };
}

module.exports = { name: 'footballdata', loadPool, listFixtures, history, toFixture, refreshTables, parseStandings, parseScorers, parseH2h, collectH2h };
