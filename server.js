"use strict";
/* SPORT ANALYTICS PRO — serveur : proxy sécurisé vers API-Football + moteur d'analyse.
   La clé API reste ici (variable d'environnement) et n'est jamais envoyée au navigateur. */
const http = require("http"), fs = require("fs"), path = require("path");
try { fs.readFileSync(path.join(__dirname, ".env"), "utf8").split("\n").forEach(l => {
  const m = l.match(/^\s*([A-Z_]+)\s*=\s*(.*?)\s*$/);
  if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
}); } catch {}
const KEY = process.env.API_FOOTBALL_KEY;
const BASE = (process.env.API_BASE || "https://v3.football.api-sports.io").replace(/\/$/, "");
const PORT = process.env.PORT || 3000;
const LEAGUES = [
  { id: 2, name: "Ligue des Champions" }, { id: 39, name: "Premier League" }, { id: 140, name: "Liga" },
  { id: 78, name: "Bundesliga" }, { id: 61, name: "Ligue 1" }, { id: 135, name: "Serie A" },
  { id: 88, name: "Eredivisie" }, { id: 94, name: "Primeira Liga" }, { id: 144, name: "Jupiler Pro League" },
  { id: 203, name: "Süper Lig" }, { id: 71, name: "Brasileirão Série A" }, { id: 128, name: "Liga Profesional argentine" }
];
const FIN = ["FT", "AET", "PEN"];
const httpErr = (code, msg) => Object.assign(new Error(msg), { code });

/* ---------- Accès API avec cache (économise le quota) ---------- */
const cache = new Map();
async function api(p, ttl) {
  const hit = cache.get(p);
  if (hit && Date.now() - hit.t < ttl * 1000) return hit.v;
  if (!KEY) throw httpErr(503, "Clé API absente : ajoutez API_FOOTBALL_KEY dans le fichier .env (voir README).");
  let r;
  try { r = await fetch(BASE + "/" + p, { headers: { "x-apisports-key": KEY } }); }
  catch { throw httpErr(502, "Impossible de joindre l’API football."); }
  if (!r.ok) throw httpErr(502, "API football : erreur " + r.status);
  const j = await r.json();
  const e = j.errors && (Array.isArray(j.errors) ? j.errors[0] : Object.values(j.errors)[0]);
  if (e) throw httpErr(502, "API football : " + e);
  if (cache.size > 500) cache.delete(cache.keys().next().value);
  cache.set(p, { t: Date.now(), v: j.response });
  return j.response;
}

/* ---------- Matchs du jour ---------- */
async function matches(date) {
  const ids = new Set(LEAGUES.map(l => l.id));
  const list = await api(`fixtures?date=${date}&timezone=Africa/Abidjan`, 60);
  return list.filter(f => ids.has(f.league.id)).map(f => ({
    id: f.fixture.id, lg: f.league.id, lgName: LEAGUES.find(l => l.id === f.league.id).name,
    t: f.fixture.date, st: f.fixture.status.short, min: f.fixture.status.elapsed,
    h: { id: f.teams.home.id, n: f.teams.home.name, l: f.teams.home.logo },
    a: { id: f.teams.away.id, n: f.teams.away.name, l: f.teams.away.logo },
    gh: f.goals.home, ga: f.goals.away
  })).sort((x, y) => x.t.localeCompare(y.t));
}

/* ---------- Outils statistiques ---------- */
const A = (a, k) => { const v = a.map(x => x[k]).filter(x => x != null); return v.length ? v.reduce((s, x) => s + x, 0) / v.length : null; };
const cnt = (a, k) => a.filter(x => x[k] != null).length;
const pois = (l, k) => { let p = Math.exp(-l); for (let i = 1; i <= k; i++) p *= l / i; return p; };
const mat = (lh, la, M) => Array.from({ length: M + 1 }, (_, i) => Array.from({ length: M + 1 }, (_, j) => pois(lh, i) * pois(la, j)));
const sum = (m, f) => { let s = 0; m.forEach((r, i) => r.forEach((p, j) => { if (f(i, j)) s += p; })); return s; };
const over = (l, line) => { let s = 0; for (let k = 0; k <= Math.floor(line); k++) s += pois(l, k); return 1 - s; };
const risk = p => p >= .65 ? "Faible" : p >= .45 ? "Moyen" : "Élevé";
const opt = (l, p) => ({ l, p: Math.round(p * 100), r: risk(p) });
const f1 = x => x == null ? "–" : x.toFixed(1).replace(".", ",");
const fr = x => String(x).replace(".", ",");
const st = a => ({ n: a.length, gf: A(a, "gf"), ga: A(a, "ga"), cs: a.filter(x => x.ga === 0).length, fts: a.filter(x => x.gf === 0).length,
  w: a.filter(x => x.res === "V").length, d: a.filter(x => x.res === "N").length, l: a.filter(x => x.res === "D").length });

/* ---------- Données d'une équipe : 10 derniers matchs + corners/cartons des 5 derniers ---------- */
async function form(tid) {
  const fx = (await api(`fixtures?team=${tid}&last=10`, 3600)).filter(f => FIN.includes(f.fixture.status.short));
  const out = fx.map(f => {
    const home = f.teams.home.id === tid, ht = f.score.halftime || {};
    const gf = home ? f.goals.home : f.goals.away, ga = home ? f.goals.away : f.goals.home;
    return { id: f.fixture.id, tid, d: f.fixture.date, home, gf, ga, hf: home ? ht.home : ht.away, ha: home ? ht.away : ht.home,
      res: gf > ga ? "V" : gf < ga ? "D" : "N" };
  }).sort((x, y) => y.d.localeCompare(x.d));
  await Promise.all(out.slice(0, 5).map(async x => {
    try {
      const s = await api("fixtures/statistics?fixture=" + x.id, 86400);
      const me = s.find(t => t.team.id === tid), op = s.find(t => t.team.id !== tid);
      const g = (t, ty) => { const v = t && t.statistics && t.statistics.find(z => z.type === ty); return v && v.value != null ? Number(v.value) : null; };
      if (me && op && me.statistics.length) {
        x.cor = g(me, "Corner Kicks"); x.corA = g(op, "Corner Kicks");
        x.cd = (g(me, "Yellow Cards") || 0) + (g(me, "Red Cards") || 0);
        x.cdA = (g(op, "Yellow Cards") || 0) + (g(op, "Red Cards") || 0);
      }
    } catch {}
  }));
  return out;
}

/* ---------- Analyse complète d'un match ---------- */
async function analyse(id) {
  const [fx] = await api("fixtures?id=" + id, 60);
  if (!fx) throw httpErr(404, "Match introuvable.");
  const H = fx.teams.home, W = fx.teams.away;
  const [fh, fa, h2h, inj] = await Promise.all([
    form(H.id), form(W.id),
    api(`fixtures/headtohead?h2h=${H.id}-${W.id}&last=10`, 86400).catch(() => []),
    api("injuries?fixture=" + id, 3600).catch(() => null)
  ]);
  if (fh.length < 3 || fa.length < 3) throw httpErr(422, "Pas assez de matchs récents dans l’API pour une analyse fiable de cette rencontre.");

  // Buts attendus : attaque de l'équipe (global + lieu du match) croisée avec la défense adverse
  const val = (t, k, homeV) => { const v = t.filter(x => x.home === homeV), o = A(t, k); return v.length >= 3 ? (o + A(v, k)) / 2 : o; };
  const clamp = x => Math.min(4, Math.max(.3, x));
  const lh = clamp((val(fh, "gf", true) + val(fa, "ga", false)) / 2);
  const la = clamp((val(fa, "gf", false) + val(fh, "ga", true)) / 2);
  const M = mat(lh, la, 8);
  const pH = sum(M, (i, j) => i > j), pN = sum(M, (i, j) => i === j), pA = sum(M, (i, j) => i < j);
  const hn = H.name, an = W.name;
  const picks = [];
  const grp = (title, why, opts) => picks.push({ title, why, opts: opts.sort((x, y) => y.p - x.p) });

  grp("Résultat final", `${hn} marque ${f1(val(fh, "gf", true))} but(s)/match à domicile et ${an} en encaisse ${f1(val(fa, "ga", false))} à l’extérieur. Buts attendus : ${f1(lh)} – ${f1(la)}.`,
    [opt("Victoire " + hn, pH), opt("Match nul", pN), opt("Victoire " + an, pA)]);
  grp("Double chance", "Deux issues sur trois sont couvertes : le risque baisse, mais la probabilité monte.",
    [opt(hn + " ou nul", pH + pN), opt(hn + " ou " + an, pH + pA), opt(an + " ou nul", pA + pN)]);
  const o25 = sum(M, (i, j) => i + j > 2.5);
  grp("Plus / moins de buts", `Total de buts attendu : ${f1(lh + la)} (moyennes récentes des deux équipes, matchs à domicile/extérieur pris en compte).`,
    [opt("Plus de 2,5 buts", o25), opt("Moins de 2,5 buts", 1 - o25)]);
  const bt = (1 - pois(lh, 0)) * (1 - pois(la, 0));
  const sH = st(fh), sA = st(fa);
  grp("Les deux équipes marquent", `${hn} n’a pas marqué dans ${sH.fts} de ses ${sH.n} derniers matchs ; ${an} dans ${sA.fts} de ses ${sA.n}.`,
    [opt("Oui", bt), opt("Non", 1 - bt)]);
  const sc = [];
  M.forEach((r, i) => r.forEach((p, j) => sc.push([i + "-" + j, p])));
  grp("Score exact", "Scores les plus probables d’après le modèle. Un score exact reste toujours très incertain.",
    sc.sort((x, y) => y[1] - x[1]).slice(0, 3).map(([l, p]) => opt(l, p)));

  const lamStat = (k1, k2) => { const a = [A(fh, k1), A(fa, k2)].filter(x => x != null); return a.length === 2 ? a : null; };
  const cH = lamStat("cor", "corA"), cA = [A(fa, "cor"), A(fh, "corA")];
  if (cH && cA.every(x => x != null)) {
    const l = (cH[0] + cH[1]) / 2 + (cA[0] + cA[1]) / 2, line = Math.floor(l) + .5, p = over(l, line);
    grp("Corners", `Environ ${f1(l)} corners attendus (moyennes des 5 derniers matchs de chaque équipe, pour et contre).`,
      [opt(`Plus de ${fr(line)} corners`, p), opt(`Moins de ${fr(line)} corners`, 1 - p)]);
  } else picks.push({ title: "Corners", unavailable: "Statistiques de corners non fournies par l’API pour ces équipes." });
  const dH = lamStat("cd", "cdA"), dA = [A(fa, "cd"), A(fh, "cdA")];
  if (dH && dA.every(x => x != null)) {
    const l = (dH[0] + dH[1]) / 2 + (dA[0] + dA[1]) / 2, line = Math.max(2, Math.floor(l)) + .5, p = over(l, line);
    grp("Cartons", `Environ ${f1(l)} cartons attendus (moyennes des 5 derniers matchs ; jaune et rouge comptés chacun).`,
      [opt(`Plus de ${fr(line)} cartons`, p), opt(`Moins de ${fr(line)} cartons`, 1 - p)]);
  } else picks.push({ title: "Cartons", unavailable: "Statistiques de cartons non fournies par l’API pour ces équipes." });

  // Mi-temps et mi-temps/fin de match (deux demi-temps indépendants)
  const share = (a, k1, k) => { const t = a.reduce((s, x) => s + x[k], 0); return t >= 3 ? a.reduce((s, x) => s + (x[k1] || 0), 0) / t : null; };
  const mean = a => { const v = a.filter(x => x != null); return v.length ? v.reduce((s, x) => s + x, 0) / v.length : .44; };
  const shH = mean([share(fh, "hf", "gf"), share(fa, "ha", "ga")]), shA = mean([share(fa, "hf", "gf"), share(fh, "ha", "ga")]);
  const M1 = mat(lh * shH, la * shA, 6), M2 = mat(lh * (1 - shH), la * (1 - shA), 6);
  const R = (x, y) => x > y ? "1" : x < y ? "2" : "N", hf = {};
  M1.forEach((r, i) => r.forEach((p, j) => M2.forEach((r2, k) => r2.forEach((q, l) => {
    const key = R(i, j) + "/" + R(i + k, j + l); hf[key] = (hf[key] || 0) + p * q; }))));
  const nm = c => c === "1" ? hn : c === "2" ? an : "Nul";
  grp("Mi-temps", `Part des buts en 1re mi-temps : ${hn} ${Math.round(shH * 100)} %, ${an} ${Math.round(shA * 100)} % (d’après leurs derniers matchs).`,
    [opt("Victoire " + hn, sum(M1, (i, j) => i > j)), opt("Nul", sum(M1, (i, j) => i === j)), opt("Victoire " + an, sum(M1, (i, j) => i < j))]);
  grp("Mi-temps / fin du match", "Combinaison de la mi-temps et du résultat final avec le même modèle. Probabilités naturellement basses.",
    Object.entries(hf).sort((x, y) => y[1] - x[1]).slice(0, 3).map(([k, p]) => opt(nm(k[0]) + " / " + nm(k[2]), p)));

  // Confrontations directes
  const hh = h2h.filter(f => FIN.includes(f.fixture.status.short)).map(f => {
    const ish = f.teams.home.id === H.id; return { a: ish ? f.goals.home : f.goals.away, b: ish ? f.goals.away : f.goals.home };
  });
  const h2 = { n: hh.length, hw: hh.filter(x => x.a > x.b).length, d: hh.filter(x => x.a === x.b).length, aw: hh.filter(x => x.a < x.b).length,
    avg: hh.length ? hh.reduce((s, x) => s + x.a + x.b, 0) / hh.length : null,
    btts: hh.length ? Math.round(100 * hh.filter(x => x.a > 0 && x.b > 0).length / hh.length) : null,
    o25: hh.length ? Math.round(100 * hh.filter(x => x.a + x.b > 2).length / hh.length) : null };

  const team = (T, arr, homeV) => ({ name: T.name, logo: T.logo, seq: arr.map(x => x.res).reverse(), all: st(arr), venue: st(arr.filter(x => x.home === homeV)),
    cor: { f: A(arr, "cor"), a: A(arr, "corA"), n: cnt(arr, "cor") }, cards: { f: A(arr, "cd"), a: A(arr, "cdA"), n: cnt(arr, "cd") } });
  return {
    match: { id, lgName: fx.league.name, t: fx.fixture.date },
    home: team(H, fh, true), away: team(W, fa, false), h2h: h2, picks,
    injuries: { available: inj !== null, list: (inj || []).map(i => ({ team: i.team.name, player: i.player.name, why: i.player.reason || i.player.type })) }
  };
}

/* ---------- Serveur HTTP ---------- */
const MIME = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".png": "image/png", ".svg": "image/svg+xml", ".json": "application/json" };
const send = (res, code, obj) => { res.writeHead(code, { "Content-Type": "application/json; charset=utf-8" }); res.end(JSON.stringify(obj)); };
http.createServer(async (req, res) => {
  const u = new URL(req.url, "http://x");
  if (u.pathname.startsWith("/api/")) {
    try {
      if (u.pathname === "/api/leagues") return send(res, 200, { leagues: LEAGUES, configured: !!KEY });
      if (u.pathname === "/api/matches") {
        const d = u.searchParams.get("date") || "";
        if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) throw httpErr(400, "Date invalide.");
        return send(res, 200, await matches(d));
      }
      if (u.pathname === "/api/analysis") {
        const id = u.searchParams.get("fixture") || "";
        if (!/^\d{1,10}$/.test(id)) throw httpErr(400, "Match invalide.");
        return send(res, 200, await analyse(+id));
      }
      throw httpErr(404, "Route inconnue.");
    } catch (e) { return send(res, e.code || 500, { error: e.code ? e.message : "Erreur interne du serveur." }); }
  }
  const pub = path.join(__dirname, "public");
  const f = path.join(pub, u.pathname === "/" ? "index.html" : decodeURIComponent(u.pathname));
  if (!f.startsWith(pub + path.sep) || !fs.existsSync(f) || !fs.statSync(f).isFile()) { res.writeHead(404); return res.end("Not found"); }
  res.writeHead(200, { "Content-Type": MIME[path.extname(f)] || "application/octet-stream" });
  fs.createReadStream(f).pipe(res);
}).listen(PORT, () => console.log(`SPORT ANALYTICS PRO : http://localhost:${PORT}` + (KEY ? "" : "  (clé API absente : voir README)")));
