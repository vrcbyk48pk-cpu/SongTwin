#!/usr/bin/env node
/*
 * check-balance.js
 * Checks whether the quiz is fair: does every song have a chance to win?
 *
 * Run it from the project folder:  node scripts/check-balance.js
 * Options:  --players 20000   how many fake players per mode (default 10000)
 *           --two 0.4         chance a player picks 2 answers instead of 1 (default 0.4)
 *           --seed 42         same seed = same results every run
 *
 * It plays the quiz with random answers, exactly like app.js scores it
 * (pick 1 or 2 answers, average their effects, start at 5, clamp 0–10,
 *  Manhattan distance, random pick from top 3),
 * then reports:
 *   1. songs that never or almost never win
 *   2. songs that win way too often
 *   3. traits that the answers push up or down much more than the others
 *   4. win share per genre and per decade (vs. their share of the catalog)
 *   5. suggestions for fixes
 */
'use strict';

const path = require('path');
const ROOT = path.join(__dirname, '..');
const songs = require(path.join(ROOT, 'data', 'songs.json')).filter((s) => s.traits);
const modes = require(path.join(ROOT, 'data', 'questions.json'));

// ---------- same rules as app.js ----------
const TRAITS = ['energy', 'happiness', 'social', 'nostalgia', 'drama'];
const START_VALUE = 5;
const MIN = 0;
const MAX = 10;
const PICK_FROM_TOP = 3;
const clamp = (n) => Math.min(MAX, Math.max(MIN, n));
const distance = (a, b) => TRAITS.reduce((sum, t) => sum + Math.abs(a[t] - b[t]), 0);

// ---------- settings ----------
function arg(name, fallback) {
  const i = process.argv.indexOf(name);
  return i > -1 ? Number(process.argv[i + 1]) : fallback;
}
// more songs need more players for a fair test: at least 20 per song
const PLAYERS = arg('--players', Math.max(10000, songs.length * 20));
const SEED = arg('--seed', 12345);
const TWO_PICK_CHANCE = arg('--two', 0.4);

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

/** A random player: picks 1 answer, or sometimes 2 different ones. */
function playOnce(questions, random) {
  const traits = Object.fromEntries(TRAITS.map((t) => [t, START_VALUE]));
  for (const q of questions) {
    const n = q.answers.length;
    const first = Math.floor(random() * n);
    const picked = [first];
    if (random() < TWO_PICK_CHANCE) picked.push((first + 1 + Math.floor(random() * (n - 1))) % n);
    for (const [t, change] of Object.entries(averageEffects(q, picked))) {
      traits[t] = clamp(traits[t] + change);
    }
  }
  return traits;
}

function pickWinner(traits, random) {
  // keep only the closest few while walking the list once (faster than sorting 1000+ songs)
  const pool = [];
  for (let i = 0; i < songs.length; i++) {
    const d = distance(traits, songs[i].traits);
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

  for (let p = 0; p < PLAYERS; p++) {
    const traits = playOnce(questions, random);
    for (const t of TRAITS) finals[t].push(traits[t]);
    wins[pickWinner(traits, random)]++;
  }
  return { wins, finals };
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
  const { wins, finals } = simulate(modeKey);
  const stats = effectStats(modeKey);

  console.log(`\n${'='.repeat(70)}\nMODE: ${modes[modeKey].name}  (${PLAYERS} random players, ${modes[modeKey].questions.length} questions, ${songs.length} songs)`);
  console.log(`Players pick 2 answers ${Math.round(TWO_PICK_CHANCE * 100)}% of the time (effects averaged).`);
  console.log(`A fair share would be about ${fair.toFixed(1)} wins per song.\n`);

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
  if (never.length) { console.log('NEVER WIN  (wins, traits E H S N D, song)'); show(never); console.log(); }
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

  return { never: never.length, rare: rare.length, often: often.length, winnersCount, genres: badGenres.length, decades: badDecades.length };
}

const summary = Object.keys(modes).map((m) => ({ mode: m, ...report(m) }));
console.log(`\n${'='.repeat(70)}\nSUMMARY`);
for (const s of summary) {
  console.log(`   ${pad(s.mode, 12)} winners ${s.winnersCount}/${songs.length}   never ${s.never}   almost never ${s.rare}   too often ${s.often}   genres off ${s.genres}   decades off ${s.decades}`);
}
console.log('\nNote: random players answer without a personality, so they cluster in the middle.');
console.log('Real players answer more consistently and reach the edges more often.');
