#!/usr/bin/env node
/*
 * check-balance.js
 * Checks whether the quiz is fair: does every song have a chance to win?
 *
 * Run it from the project folder:  node scripts/check-balance.js
 * Options:  --songs           only check the songs
 *           --movies          only check the movies
 *           --players 20000   how many fake players per mode (default 100000)
 *           --two 0.4         chance a player picks 2 answers instead of 1 (default 0.4)
 *           --seed 42         same seed = same results every run
 *           --bonus 3         theme bonus to test (default: THEME_BONUS from app.js)
 *
 * It plays the quiz with random answers, exactly like app.js scores it
 * (pick 1 or 2 answers, average their effects, start at 5, clamp 0–10,
 *  Manhattan distance minus the theme bonus, random pick from the top 5),
 * then reports:
 *   1. songs that never or almost never win
 *   2. songs that win way too often
 *   3. traits that the answers push up or down much more than the others
 *   4. win share per genre and per decade (vs. their share of the catalog)
 *   4b. win share per number of themes a song has, and per theme
 *   5. suggestions for fixes
 * And for MOVIES (same engine, plus the filters):
 *   6. movies that never win (dark ones only win when players ask for scary or intense)
 *   7. win share per genre group and per decade
 *   8. how often the filters leave fewer than 5 movies, and what had to be loosened
 */
'use strict';

const path = require('path');
const ROOT = path.join(__dirname, '..');
const songs = require(path.join(ROOT, 'data', 'songs.json')).filter((s) => s.traits);
const modes = require(path.join(ROOT, 'data', 'questions.json'));
const themeList = require(path.join(ROOT, 'data', 'themes.json')).themes;
const fs = require('fs');

// ---------- same rules as app.js ----------
const TRAITS = ['energy', 'happiness', 'social', 'nostalgia', 'drama'];
const START_VALUE = 5;
const MIN = 0;
const MAX = 10;
// read the settings straight from app.js, so this check always matches the app
const appJs = fs.readFileSync(path.join(ROOT, 'app.js'), 'utf8');
const setting = (name) => Number((appJs.match(new RegExp(`const ${name} = ([0-9.]+)`)) || [])[1]);
const PICK_FROM_TOP = setting('PICK_FROM_TOP');
const clamp = (n) => Math.min(MAX, Math.max(MIN, n));
const distance = (a, b) => TRAITS.reduce((sum, t) => sum + Math.abs(a[t] - b[t]), 0);

// ---------- settings ----------
function arg(name, fallback) {
  const i = process.argv.indexOf(name);
  return i > -1 ? Number(process.argv[i + 1]) : fallback;
}
// 100,000 players per mode: enough to tell songs that are just unlucky apart from songs that can't win
const PLAYERS = arg('--players', Math.max(100000, songs.length * 20));
const SEED = arg('--seed', 12345);
const TWO_PICK_CHANCE = arg('--two', 0.4);
const THEME_BONUS = arg('--bonus', setting('THEME_BONUS'));
// themes as numbers, for speed
const themeIndex = new Map(themeList.map((t, i) => [t.id, i]));
const songThemes = songs.map((s) => (s.themes || []).map((t) => themeIndex.get(t)).filter((i) => i !== undefined));

// "never" = 0 wins, "almost never" = under 25% of a fair share, "too often" = over 3x a fair share
const RARE_FACTOR = 0.25;
const OFTEN_FACTOR = 3;
// a genre or decade is flagged when its win share is over 1.4x or under 0.6x its catalog share
const OVER_SHARE = 1.4;
const UNDER_SHARE = 0.6;
// groups with fewer songs than this are shown but not flagged: too few to judge
const MIN_GROUP = 10;

/** Tiny random number generator with a seed, so runs are repeatable. */
function makeRandom(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Same as averageEffects() in app.js: 2 answers = the average of both. */
function averageEffects(question, answerIndexes) {
  const total = {};
  for (const i of answerIndexes) {
    for (const [t, v] of Object.entries(question.answers[i].effects || {})) total[t] = (total[t] || 0) + v;
  }
  for (const t of Object.keys(total)) total[t] /= answerIndexes.length;
  return total;
}

/** A random player: picks 1 answer, or sometimes 2 different ones. Also counts their themes. */
function playOnce(questions, random) {
  const traits = Object.fromEntries(TRAITS.map((t) => [t, START_VALUE]));
  const themeCounts = new Array(themeList.length).fill(0);
  for (const q of questions) {
    const n = q.answers.length;
    const first = Math.floor(random() * n);
    const picked = [first];
    if (random() < TWO_PICK_CHANCE) picked.push((first + 1 + Math.floor(random() * (n - 1))) % n);
    for (const [t, change] of Object.entries(averageEffects(q, picked))) {
      traits[t] = clamp(traits[t] + change);
    }
    for (const i of picked) for (const t of q.answers[i].themes || []) themeCounts[themeIndex.get(t)]++;
  }
  return { traits, themeCounts };
}

/** Same as rankSongs() in app.js: vibe distance minus THEME_BONUS per shared theme (with counts). */
function pickWinner({ traits, themeCounts }, random) {
  // keep only the best few while walking the list once (faster than sorting 1000+ songs)
  const pool = [];
  for (let i = 0; i < songs.length; i++) {
    let bonus = 0;
    for (const t of songThemes[i]) bonus += themeCounts[t];
    const d = distance(traits, songs[i].traits) - THEME_BONUS * bonus;
    if (pool.length < PICK_FROM_TOP || d < pool[pool.length - 1].d) {
      pool.push({ i, d });
      pool.sort((x, y) => x.d - y.d);
      if (pool.length > PICK_FROM_TOP) pool.pop();
    }
  }
  return pool[Math.floor(random() * pool.length)].i;
}

// Genre group (from artists.json, saved on each song) and decade of release
const groupOf = (s) => s.group || 'other';
const decadeOf = (s) => (s.releaseYear ? `${Math.floor(s.releaseYear / 10) * 10}s` : 'unknown');

/** Win share vs. catalog share per group. ratio 1.00 = exactly fair. */
function shareTable(title, wins, keyOf) {
  const rows = {};
  songs.forEach((s, i) => {
    const k = keyOf(s);
    rows[k] = rows[k] || { songs: 0, wins: 0 };
    rows[k].songs++;
    rows[k].wins += wins[i];
  });
  const total = wins.reduce((a, b) => a + b, 0);
  const list = Object.entries(rows).map(([k, r]) => ({ k, ...r, ratio: (r.wins / total) / (r.songs / songs.length) }))
    .sort((a, b) => b.ratio - a.ratio);
  console.log(`\n${title}  (catalog share → win share, ratio 1.00 = fair)`);
  for (const r of list) {
    const flag = r.songs < MIN_GROUP ? '  (too few songs to judge)' : r.ratio > OVER_SHARE ? '  <-- wins too often' : r.ratio < UNDER_SHARE ? '  <-- wins too rarely' : '';
    console.log(`   ${pad(r.k, 18)}${lpad(r.songs, 5)} songs ${lpad(pct(r.songs, songs.length), 7)} → ${lpad(pct(r.wins, total), 7)}   ${r.ratio.toFixed(2)}${flag}`);
  }
  return list.filter((r) => r.songs >= MIN_GROUP && (r.ratio > OVER_SHARE || r.ratio < UNDER_SHARE));
}

/**
 * Per theme: how many answers in this mode carry it, how many songs have it,
 * and how often songs with that theme win compared to their share of the catalog.
 * Flags a theme that answers use but no song has (it can never give a bonus),
 * and themes whose songs win far too often or too rarely.
 */
function themeTable(modeKey, wins) {
  const total = wins.reduce((a, b) => a + b, 0);
  const inAnswers = {};
  for (const q of modes[modeKey].questions) for (const a of q.answers) {
    const list = a.themes || [];
    if (list.length < 1 || list.length > 2) console.warn(`  Answer should have 1-2 themes: ${a.text}`);
    for (const t of list) {
      if (!themeIndex.has(t)) console.warn(`  Unknown theme "${t}" in: ${a.text}`);
      inAnswers[t] = (inAnswers[t] || 0) + 1;
    }
  }
  const rows = themeList.map((th) => {
    let n = 0; let w = 0;
    songs.forEach((s, i) => { if ((s.themes || []).includes(th.id)) { n++; w += wins[i]; } });
    const ratio = n ? (w / total) / (n / songs.length) : 0;
    let flag = '';
    if (inAnswers[th.id] && !n) flag = 'is in answers but no song has it, so it never gives a bonus';
    else if (n >= MIN_GROUP && inAnswers[th.id] && ratio > 2.5) flag = `songs win ${ratio.toFixed(2)}x their share (theme is in ${inAnswers[th.id]} answers, only ${n} songs)`;
    return { id: th.id, answers: inAnswers[th.id] || 0, songs: n, ratio, flag };
  }).sort((a, b) => b.ratio - a.ratio);
  console.log('\nTHEMES  (answers in this mode that carry it, songs that have it, win ratio of those songs)');
  for (const r of rows) {
    console.log(`   ${pad(r.id, 16)}${lpad(r.answers, 3)} answers ${lpad(r.songs, 5)} songs   ${r.songs ? r.ratio.toFixed(2) : '  - '}${r.flag ? '  <-- ' + r.flag : ''}`);
  }
  return rows;
}

const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;
const stdev = (xs) => { const m = mean(xs); return Math.sqrt(mean(xs.map((x) => (x - m) ** 2))); };
const pct = (n, total) => `${((n / total) * 100).toFixed(2)}%`;
const pad = (s, n) => String(s).padEnd(n);
const lpad = (s, n) => String(s).padStart(n);
const label = (s) => `${s.title} – ${s.artist}`;
const traitStr = (t) => TRAITS.map((k) => `${k[0].toUpperCase()}${t[k]}`).join(' ');

// ---------- 1 + 2: simulate players ----------
function simulate(modeKey) {
  const { questions } = modes[modeKey];
  const random = makeRandom(SEED);
  const wins = new Array(songs.length).fill(0);
  const finals = Object.fromEntries(TRAITS.map((t) => [t, []]));
  let sharedWins = 0; // players whose song shares at least one theme with them

  for (let p = 0; p < PLAYERS; p++) {
    const player = playOnce(questions, random);
    for (const t of TRAITS) finals[t].push(player.traits[t]);
    const w = pickWinner(player, random);
    wins[w]++;
    if (songThemes[w].some((t) => player.themeCounts[t] > 0)) sharedWins++;
  }
  return { wins, finals, sharedWins };
}

// ---------- 3: how hard do the answers push each trait? ----------
function effectStats(modeKey) {
  const stats = Object.fromEntries(TRAITS.map((t) => [t, { up: 0, down: 0, uses: 0 }]));
  for (const q of modes[modeKey].questions) {
    for (const a of q.answers) {
      for (const [t, v] of Object.entries(a.effects || {})) {
        if (!stats[t]) { console.warn(`  Unknown trait "${t}" in: ${q.q} / ${a.text}`); continue; }
        if (v > 0) stats[t].up += v; else stats[t].down += -v;
        stats[t].uses++;
      }
    }
  }
  return stats;
}

// ---------- report ----------
function report(modeKey) {
  const fair = PLAYERS / songs.length;
  const { wins, finals, sharedWins } = simulate(modeKey);
  const stats = effectStats(modeKey);

  console.log(`\n${'='.repeat(70)}\nMODE: ${modes[modeKey].name}  (${PLAYERS} random players, ${modes[modeKey].questions.length} questions, ${songs.length} songs)`);
  console.log(`Players pick 2 answers ${Math.round(TWO_PICK_CHANCE * 100)}% of the time (effects averaged).`);
  console.log(`A fair share would be about ${fair.toFixed(1)} wins per song.`);
  console.log(`Theme bonus ${THEME_BONUS}: ${pct(sharedWins, PLAYERS)} of players get a song that shares at least one theme with their answers.\n`);

  // Songs that (almost) never win
  const order = wins.map((w, i) => ({ w, s: songs[i] })).sort((a, b) => a.w - b.w);
  const never = order.filter((x) => x.w === 0);
  const rare = order.filter((x) => x.w > 0 && x.w < fair * RARE_FACTOR);
  const often = order.filter((x) => x.w > fair * OFTEN_FACTOR).reverse();
  const winnersCount = wins.filter((w) => w > 0).length;

  console.log(`Songs that won at least once: ${winnersCount}/${songs.length} (${pct(winnersCount, songs.length)})`);
  console.log(`Never win: ${never.length}   Almost never (< ${Math.ceil(fair * RARE_FACTOR)}): ${rare.length}   Too often (> ${Math.floor(fair * OFTEN_FACTOR)}): ${often.length}\n`);

  const show = (list, max = 15) => {
    for (const x of list.slice(0, max)) console.log(`   ${lpad(x.w, 5)}  ${pad(traitStr(x.s.traits), 22)} ${label(x.s)}`);
    if (list.length > max) console.log(`   ... and ${list.length - max} more`);
  };
  if (never.length) { console.log('NEVER WIN  (wins, traits E H S N D, song)'); show(never, 40); console.log(); }
  if (rare.length) { console.log('ALMOST NEVER WIN'); show(rare, 10); console.log(); }
  if (often.length) { console.log('WIN WAY TOO OFTEN'); show(often); console.log(); }

  // Trait push table
  console.log('TRAIT PUSH  (from all answers in this mode, and where random players end up)');
  console.log(`   ${pad('trait', 10)}${lpad('up', 5)}${lpad('down', 6)}${lpad('net', 6)}${lpad('used', 6)}   ${pad('players avg ± spread', 22)}songs avg`);
  const rows = TRAITS.map((t) => {
    const s = stats[t];
    const net = s.up - s.down;
    const songAvg = mean(songs.map((x) => x.traits[t]));
    return { t, ...s, net, pAvg: mean(finals[t]), pSd: stdev(finals[t]), songAvg };
  });
  for (const r of rows) {
    console.log(`   ${pad(r.t, 10)}${lpad('+' + r.up, 5)}${lpad('-' + r.down, 6)}${lpad((r.net > 0 ? '+' : '') + r.net, 6)}${lpad(r.uses, 6)}   ${pad(`${r.pAvg.toFixed(1)} ± ${r.pSd.toFixed(1)}`, 22)}${r.songAvg.toFixed(1)}`);
  }

  const badGenres = shareTable('WIN SHARE PER GENRE', wins, groupOf);
  const badDecades = shareTable('WIN SHARE PER DECADE', wins, decadeOf);
  const badCounts = shareTable('WIN SHARE BY NUMBER OF THEMES', wins, (s) => `${(s.themes || []).length} themes`);
  const themeRows = themeTable(modeKey, wins);

  // Suggestions
  const tips = [];
  for (const g of [...badGenres, ...badDecades]) {
    const of = songs.filter((s) => groupOf(s) === g.k || decadeOf(s) === g.k);
    const avg = Object.fromEntries(TRAITS.map((t) => [t, mean(of.map((s) => s.traits[t]))]));
    const far = rows.map((r) => ({ t: r.t, gap: avg[r.t] - r.pAvg })).sort((a, b) => Math.abs(b.gap) - Math.abs(a.gap))[0];
    tips.push(`"${g.k}" wins ${g.ratio.toFixed(2)}x its share. Its songs average ${traitStr(Object.fromEntries(TRAITS.map((t) => [t, avg[t].toFixed(1)])))}; ` +
      `the biggest gap from where players land is ${far.t} (${far.gap > 0 ? '+' : ''}${far.gap.toFixed(1)}).`);
  }
  const totalPush = mean(rows.map((r) => r.up + r.down));
  for (const r of rows) {
    if (Math.abs(r.net) >= 8) {
      tips.push(`"${r.t}" is pushed ${r.net > 0 ? 'UP' : 'DOWN'} far more than ${r.net > 0 ? 'down' : 'up'} (net ${r.net > 0 ? '+' : ''}${r.net}). ` +
        `Add some answers that ${r.net > 0 ? 'lower' : 'raise'} ${r.t}, or soften the ${r.net > 0 ? 'positive' : 'negative'} ones.`);
    }
    if (r.up + r.down < totalPush * 0.6) {
      tips.push(`"${r.t}" barely moves (total push ${r.up + r.down} vs about ${totalPush.toFixed(0)} for others). Add it to more answers.`);
    }
    if (r.up + r.down > totalPush * 1.5) {
      tips.push(`"${r.t}" moves a lot more than the others (total push ${r.up + r.down}). It will dominate the matching. Use it in fewer answers.`);
    }
    if (Math.abs(r.pAvg - r.songAvg) > 1.2) {
      tips.push(`Players end up around ${r.pAvg.toFixed(1)} on "${r.t}", but songs average ${r.songAvg.toFixed(1)}. ` +
        `Nudge the answers ${r.pAvg < r.songAvg ? 'up' : 'down'} a bit, or re-score songs ${r.pAvg < r.songAvg ? 'lower' : 'higher'}.`);
    }
    if (r.pSd < 1.5) {
      tips.push(`Players are squeezed together on "${r.t}" (spread ${r.pSd.toFixed(1)}), so songs with extreme ${r.t} rarely win. ` +
        `Use bigger values (±3) on clear-cut answers.`);
    }
  }

  // Which trait keeps the never-winners out of reach?
  if (never.length + rare.length > 0) {
    const blame = Object.fromEntries(TRAITS.map((t) => [t, 0]));
    for (const x of [...never, ...rare]) {
      let worst = null; let worstZ = 0;
      for (const r of rows) {
        const z = Math.abs(x.s.traits[r.t] - r.pAvg) / (r.pSd || 1);
        if (z > worstZ) { worstZ = z; worst = r.t; }
      }
      blame[worst]++;
    }
    const top = Object.entries(blame).filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1]);
    tips.push(`Losing songs are mostly too far out on: ${top.map(([t, n]) => `${t} (${n})`).join(', ')}. ` +
      `Either widen that trait in the answers, or bring those songs' scores a little closer to the middle.`);
  }
  if (often.length) {
    tips.push(`Over-winners sit where most players land (${rows.map((r) => `${r.t[0].toUpperCase()}${r.pAvg.toFixed(0)}`).join(' ')}). ` +
      `Make one or two of their traits more distinctive, or add more songs nearby so they share the wins.`);
  }

  console.log('\nSUGGESTIONS');
  if (!tips.length) console.log('   Looks balanced. Nothing to fix.');
  for (const tip of tips) console.log(`   - ${tip}`);

  for (const g of badCounts) {
    tips.push(`Songs with ${g.k} win ${g.ratio.toFixed(2)}x their share. ` +
      (g.ratio > 1 ? 'Themes count too much: try a smaller THEME_BONUS.' : 'Themes count too much against them: try a smaller THEME_BONUS, or give more answers fitting themes.'));
  }
  for (const r of themeRows.filter((x) => x.flag)) tips.push(`Theme "${r.id}" ${r.flag}.`);

  return { never: never.length, rare: rare.length, often: often.length, winnersCount, shared: sharedWins / PLAYERS, genres: badGenres.length, decades: badDecades.length, themeCounts: badCounts.length, themes: themeRows.filter((x) => x.flag).length };
}

// ---------- movies ----------
// Uses the app's own code (engine.js + movie-match.js), so the check can't drift from the app.
function movieReport() {
  const E = require(path.join(ROOT, 'engine.js'));
  const MM = require(path.join(ROOT, 'movie-match.js'));
  const movies = require(path.join(ROOT, 'data', 'movies.json')).filter((m) => m.traits);
  const { questions, name } = require(path.join(ROOT, 'data', 'movie-questions.json')).tonight;
  const players = arg('--players', 100000);
  const random = makeRandom(SEED);
  const index = new Map(movies.map((m, i) => [m.id, i]));
  const wins = new Array(movies.length).fill(0);
  let short = 0; let stillShort = 0; let darkAllowed = 0;
  const relaxedBy = { apps: 0, time: 0, subtitles: 0 };
  const shortBy = {};

  /** A random player: 1 or 2 answers (or what the question allows; "pick all" = 1 to 3 apps). */
  function answer(q) {
    const n = q.answers.length;
    const max = q.maxPicks || 2;
    if (max === 1) return [Math.floor(random() * n)];
    const want = max > 2 ? 1 + Math.floor(random() * 3) : random() < TWO_PICK_CHANCE ? 2 : 1;
    const picks = [];
    while (picks.length < Math.min(want, n)) {
      const i = Math.floor(random() * n);
      if (picks.includes(i)) continue;
      if (q.answers[i].exclusive) return [i];
      picks.push(i);
    }
    return picks;
  }

  for (let p = 0; p < players; p++) {
    const answers = questions.map(answer);
    const info = MM.filterMovies(movies, questions, answers);
    if (info.choices.allowDark) darkAllowed++;
    if (info.relaxed.length) {
      short++;
      for (const k of info.relaxed) relaxedBy[k]++;
      const key = `${info.choices.audience} + ${info.choices.time.join('/')}${info.choices.subtitles === 'no' ? ' + no subs' : ''}`;
      shortBy[key] = (shortBy[key] || 0) + 1;
    }
    if (info.list.length < MM.MIN_LEFT) stillShort++;
    if (!info.list.length) continue;
    const traits = E.computeTraits(questions, answers);
    const themeCounts = E.playerThemes(E.pickedAnswers(questions, answers));
    // best 5 in one walk (same result as the app's full sort)
    const pool = [];
    for (const m of info.list) {
      let bonus = 0;
      for (const t of m.themes) bonus += themeCounts[t] || 0;
      const d = E.distance(traits, m.traits);
      const score = d - THEME_BONUS * bonus;
      if (pool.length < PICK_FROM_TOP || score < pool[pool.length - 1].score || (score === pool[pool.length - 1].score && d < pool[pool.length - 1].d)) {
        pool.push({ m, score, d });
        pool.sort((x, y) => x.score - y.score || x.d - y.d);
        if (pool.length > PICK_FROM_TOP) pool.pop();
      }
    }
    wins[index.get(pool[Math.floor(random() * pool.length)].m.id)]++;
  }

  const total = wins.reduce((a, b) => a + b, 0);
  const fair = total / movies.length;
  const finals = Object.fromEntries(TRAITS.map((t) => [t, []]));
  const r2 = makeRandom(SEED + 1);
  for (let p = 0; p < 5000; p++) {
    const tr = E.computeTraits(questions, questions.map((q) => [Math.floor(r2() * q.answers.length)]));
    for (const t of TRAITS) finals[t].push(tr[t]);
  }
  console.log(`\n${'='.repeat(70)}\nMOVIES: ${name}  (${players} random players, ${questions.length} questions, ${movies.length} movies)`);
  console.log(`Dark movies (${movies.filter((m) => m.dark).length}) are only allowed for the ${pct(darkAllowed, players)} of players who picked scary or intense.`);

  console.log('\nTRAITS  (where random players end up vs. the movies)');
  for (const t of TRAITS) {
    console.log(`   ${pad(t, 10)} players ${mean(finals[t]).toFixed(1)} ± ${stdev(finals[t]).toFixed(1)}   movies ${mean(movies.map((m) => m.traits[t])).toFixed(1)} ± ${stdev(movies.map((m) => m.traits[t])).toFixed(1)}`);
  }
  console.log();
  const winners = wins.filter((w) => w > 0).length;
  const order = wins.map((w, i) => ({ w, m: movies[i] })).sort((a, b) => a.w - b.w);
  const never = order.filter((x) => x.w === 0);
  const often = order.filter((x) => x.w > fair * OFTEN_FACTOR).reverse();
  console.log(`Movies that won at least once: ${winners}/${movies.length} (${pct(winners, movies.length)})`);
  console.log(`Never win: ${never.length} (of which dark: ${never.filter((x) => x.m.dark).length})   Too often (> ${Math.floor(fair * OFTEN_FACTOR)}): ${often.length}\n`);
  const mlabel = (m) => `${m.title} (${m.year}, ${m.group}${m.dark ? ', dark' : ''})`;
  if (never.length) {
    console.log('NEVER WIN  (traits E H S N D, movie)');
    for (const x of never.slice(0, 40)) console.log(`          ${pad(traitStr(x.m.traits), 22)} ${mlabel(x.m)}`);
    if (never.length > 40) console.log(`   ... and ${never.length - 40} more`);
    console.log();
  }
  if (often.length) {
    console.log('WIN WAY TOO OFTEN');
    for (const x of often.slice(0, 15)) console.log(`   ${lpad(x.w, 5)}  ${pad(traitStr(x.m.traits), 22)} ${mlabel(x.m)}`);
    console.log();
  }

  const table = (title, keyOf) => {
    const rows = {};
    movies.forEach((m, i) => { const k = keyOf(m); rows[k] = rows[k] || { n: 0, w: 0 }; rows[k].n++; rows[k].w += wins[i]; });
    const list = Object.entries(rows).map(([k, r]) => ({ k, ...r, ratio: (r.w / total) / (r.n / movies.length) })).sort((a, b) => b.ratio - a.ratio);
    console.log(`${title}  (catalog share → win share, ratio 1.00 = fair)`);
    for (const r of list) {
      const flag = r.n < MIN_GROUP ? '  (too few to judge)' : r.ratio > OVER_SHARE ? '  <-- wins too often' : r.ratio < UNDER_SHARE ? '  <-- wins too rarely' : '';
      console.log(`   ${pad(r.k, 14)}${lpad(r.n, 5)} movies ${lpad(pct(r.n, movies.length), 7)} → ${lpad(pct(r.w, total), 7)}   ${r.ratio.toFixed(2)}${flag}`);
    }
    console.log();
    return list.filter((r) => r.n >= MIN_GROUP && (r.ratio > OVER_SHARE || r.ratio < UNDER_SHARE)).length;
  };
  const genresOff = table('WIN SHARE PER GENRE', (m) => m.group);
  const decadesOff = table('WIN SHARE PER DECADE', (m) => `${Math.floor(m.year / 10) * 10}s`);

  console.log('FILTERS');
  console.log(`   Players whose filters left fewer than ${MM.MIN_LEFT} movies: ${pct(short, players)}`);
  for (const [k, n] of Object.entries(relaxedBy)) console.log(`      loosened ${pad(k, 10)} ${pct(n, players)} of all players`);
  console.log(`   Still fewer than ${MM.MIN_LEFT} after loosening: ${pct(stillShort, players)}`);
  const worst = Object.entries(shortBy).sort((a, b) => b[1] - a[1]).slice(0, 6);
  if (worst.length) {
    console.log('   Most common combos that needed loosening (who + time):');
    for (const [k, n] of worst) console.log(`      ${pad(k, 34)} ${pct(n, players)}`);
  }
  return { winners, total: movies.length, never: never.length, often: often.length, genresOff, decadesOff, short: short / players, stillShort: stillShort / players };
}

const only = process.argv.includes('--movies') ? 'movies' : process.argv.includes('--songs') ? 'songs' : 'both';
const summary = only === 'movies' ? [] : Object.keys(modes).map((m) => ({ mode: m, ...report(m) }));
const movieSummary = only === 'songs' ? null : movieReport();
console.log(`\n${'='.repeat(70)}\nSUMMARY`);
for (const s of summary) {
  console.log(`   ${pad(s.mode, 12)} winners ${s.winnersCount}/${songs.length}   theme match ${(s.shared * 100).toFixed(0)}%   never ${s.never}   almost never ${s.rare}   too often ${s.often}   genres off ${s.genres}   decades off ${s.decades}   theme-count groups off ${s.themeCounts}   themes off ${s.themes}`);
}
if (movieSummary) {
  const m = movieSummary;
  console.log(`   ${pad('movies', 12)} winners ${m.winners}/${m.total}   never ${m.never}   too often ${m.often}   genres off ${m.genresOff}   decades off ${m.decadesOff}   filters too tight ${(m.short * 100).toFixed(1)}% (still short after loosening ${(m.stillShort * 100).toFixed(1)}%)`);
}
console.log('\nNote: random players answer without a personality, so they cluster in the middle.');
console.log('Real players answer more consistently and reach the edges more often.');
