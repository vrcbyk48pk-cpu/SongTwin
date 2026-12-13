/* =========================================================
   SongTwin movies: filters and the "Why tonight" text.
   The scoring itself is the shared engine (engine.js).

   Order of things:
   1. FILTER questions remove movies (time, who's watching, subtitles, apps)
   2. the engine scores what's left, using the MOOD answers
   3. random pick from the best 5

   Two filters are never loosened:
   - kids watching: only Dutch age rating 12 or lower
   - "dark" movies (horror, heavy dramas) only if you asked for scary or intense
   If fewer than 5 movies are left, we loosen the others in this order:
   apps first, then time, then subtitles, and show a small note.
   Works in the browser (window.MovieMatch) and in Node (require).
   ========================================================= */
(function (root) {
  'use strict';

  const MIN_LEFT = 5;

  // ---------- filters ----------
  const TIME = {
    short: (min) => min <= 95,              // "Under 1.5 hours" (a few minutes of grace)
    two: (min) => min <= 135,               // "About 2 hours": anything that fits in 2h15
    long: (min) => min >= 120,              // "Long movie, I'm committed"
    any: () => true,
  };
  const KIDS_NL = new Set(['AL', '6', '9', '12']);
  const KIDS_US = new Set(['G', 'PG', 'PG-13']);   // only used when there is no Dutch rating
  const OWN_LANGUAGES = new Set(['en', 'nl']);

  function okForKids(movie) {
    if (movie.ageNL) return KIDS_NL.has(movie.ageNL);
    return KIDS_US.has(movie.ageUS);
  }

  /** What the filter questions asked for: { time: [...], audience, subtitles, apps: [...], allowDark } */
  function readChoices(questions, answers) {
    const c = { time: [], audience: null, subtitles: 'yes', apps: [], allowDark: false };
    questions.forEach((q, qi) => {
      const picks = (answers[qi] || []).map((i) => q.answers[i]).filter(Boolean);
      for (const a of picks) if (a.allowDark) c.allowDark = true;
      if (q.filter === 'time') c.time = picks.map((a) => a.value);
      if (q.filter === 'audience' && picks.length) c.audience = picks[0].value;
      // "no subtitles" only if that's all you picked
      if (q.filter === 'subtitles' && picks.length && picks.every((a) => a.value === 'no')) c.subtitles = 'no';
      if (q.filter === 'streaming') c.apps = picks.map((a) => a.value);
    });
    return c;
  }

  const fitsTime = (m, c) => !c.time.length || c.time.includes('any') || c.time.some((v) => TIME[v] && m.runtime && TIME[v](m.runtime));
  const fitsSubs = (m, c) => c.subtitles !== 'no' || OWN_LANGUAGES.has(m.language);
  const fitsApps = (m, c) => !c.apps.length || c.apps.includes('any') || m.streaming.some((s) => c.apps.includes(s));

  const NOTES = {
    apps: "Not enough matches on your apps, so we looked everywhere.",
    time: "We stretched your time limit a little to find enough good ones.",
    subtitles: "We let in a few movies with subtitles to find enough good ones.",
  };

  /**
   * filterMovies(movies, questions, answers)
   * -> { list, choices, relaxed: ['apps', ...], notes: [...], counts }
   */
  function filterMovies(movies, questions, answers) {
    const c = readChoices(questions, answers);
    // never loosened
    let base = movies.filter((m) => (c.allowDark || !m.dark) && (c.audience !== 'kids' || (okForKids(m) && !m.dark)));
    const checks = { apps: fitsApps, time: fitsTime, subtitles: fitsSubs };
    const active = new Set(Object.keys(checks));
    const run = () => base.filter((m) => [...active].every((k) => checks[k](m, c)));
    let list = run();
    const relaxed = [];
    for (const k of ['apps', 'time', 'subtitles']) {
      if (list.length >= MIN_LEFT) break;
      // only worth mentioning if this filter actually asked for something
      const asked = k === 'apps' ? c.apps.length && !c.apps.includes('any')
        : k === 'time' ? c.time.length && !c.time.includes('any') : c.subtitles === 'no';
      if (!asked) continue;
      active.delete(k);
      relaxed.push(k);
      list = run();
    }
    return { list, choices: c, relaxed, notes: relaxed.map((k) => NOTES[k]), counts: { all: movies.length, base: base.length, left: list.length } };
  }

  // ---------- "Why tonight" ----------
  const VIBE_WORDS = {
    energy:    { high: ['fast-paced', 'action-packed'], low: ['calm', 'easygoing'] },
    happiness: { high: ['feel-good', 'funny'],         low: ['dark', 'gritty'] },
    social:    { high: ['crowd-pleasing', 'crowd-pleasing'], low: ['thoughtful', 'quiet'] },
    nostalgia: { high: ['classic', 'old-school'],      low: ['brand-new', 'fresh'] },
    drama:     { high: ['intense', 'gripping'],         low: ['light', 'chilled'] },
  };
  const WORD_ORDER = ['energy', 'happiness', 'drama', 'social', 'nostalgia'];

  // {p} what you picked, {v} the movie's vibe ("calm, feel-good"), {vv} with "and", {a} a/an, {t} themes
  const WITH_THEMES = [
    'You picked {p}, and this one is all about {t}.',
    '{P}? Then you need {a} {v} movie about {t}. Here it is.',
    'Your answers kept coming back to {t}. So does this {v} pick.',
    'You went for {p}. This {v} movie is full of {t}, so it fits tonight.',
  ];
  const VIBE_ONLY = [
    'You picked {p}. That calls for something {vv}.',
    '{P}? Then tonight needs {a} {v} movie.',
    'You picked {p}, so here is {a} {v} pick for tonight.',
    'Your answers said {p}. This one is {vv}, just right for tonight.',
  ];
  const NO_PICKS = ['{a} {v} pick for tonight.'];

  function hash(text) {
    let h = 2166136261;
    for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619) >>> 0;
    return h;
  }
  const article = (w) => (/^[aeiou]/i.test(w) ? 'an' : 'a');
  const capital = (s) => s.charAt(0).toUpperCase() + s.slice(1);
  const joinAnd = (list) => (list.length < 2 ? list.join('') : `${list.slice(0, -1).join(', ')} and ${list[list.length - 1]}`);

  function vibeOf(movie, seed) {
    const strong = Object.keys(VIBE_WORDS)
      .map((t) => ({ t, gap: (movie.traits[t] ?? 5) - 5 }))
      .filter((x) => Math.abs(x.gap) >= 2)
      .sort((a, b) => Math.abs(b.gap) - Math.abs(a.gap))
      .slice(0, 2);
    if (!strong.length) return ['easy-to-love'];
    return strong
      .sort((a, b) => WORD_ORDER.indexOf(a.t) - WORD_ORDER.indexOf(b.t))
      .map((x, i) => VIBE_WORDS[x.t][x.gap > 0 ? 'high' : 'low'][(seed >> i) & 1]);
  }

  /**
   * writeWhy({ movie, picks, themeInfo }): one sentence from YOUR picks, then the pitch.
   * Only mentions answers you really picked; prefers the ones that point at this movie.
   */
  function writeWhy({ movie, picks = [], themeInfo = {} }) {
    const seed = hash(movie.id + '|' + picks.map((p) => p.recap).join('|'));
    const counts = {};
    for (const p of picks) for (const t of p.themes || []) counts[t] = (counts[t] || 0) + 1;
    const shared = (movie.themes || []).filter((t) => counts[t]).slice(0, 2);

    const fit = (p) => {
      let along = 0;
      for (const [t, v] of Object.entries(p.effects || {})) along += v * ((movie.traits[t] ?? 5) - 5);
      return { shared: (p.themes || []).filter((t) => shared.includes(t)).length, along };
    };
    const scored = picks
      .filter((p) => p.recap)
      .map((p, i) => ({ p, i, ...fit(p) }))
      .filter((x) => (shared.length ? x.shared > 0 : x.along > 0))
      // mood answers first: "a proper laugh" says more than "a movie night for two"
      .sort((a, b) => b.shared - a.shared || (a.p.value ? 1 : 0) - (b.p.value ? 1 : 0) || b.along - a.along || a.i - b.i);
    const mention = [];
    for (const x of scored) if (!mention.includes(x.p.recap)) mention.push(x.p.recap);
    mention.length = Math.min(mention.length, (seed & 1) ? 1 : 2);
    if (!mention.length) {
      const first = picks.find((p) => p.recap);
      if (first) mention.push(first.recap);
    }

    const words = vibeOf(movie, seed);
    const vibe = words.join(', ');
    let list = NO_PICKS;
    if (mention.length) list = shared.length ? WITH_THEMES : VIBE_ONLY;
    const p = joinAnd(mention);
    const first = list[(seed >>> 3) % list.length]
      .replace(/\{p\}/g, p)
      .replace(/\{P\}/g, capital(p))
      .replace(/\{vv\}/g, joinAnd(words))
      .replace(/\{v\}/g, vibe)
      .replace(/\{V\}/g, capital(vibe))
      .replace(/\{a\}/g, (m, off, s) => (off === 0 ? capital(article(vibe)) : article(vibe)))
      .replace(/\{t\}/g, joinAnd(shared.map((t) => themeInfo[t]?.phrase || t)));
    return `${first} ${movie.pitch || ''}`.trim();
  }

  // ---------- small display helpers ----------
  function runtimeText(min) {
    if (!min) return '';
    const h = Math.floor(min / 60);
    const m = min % 60;
    return h ? `${h}h${m ? ` ${String(m).padStart(2, '0')}m` : ''}` : `${m}m`;
  }

  const api = { MIN_LEFT, readChoices, filterMovies, okForKids, writeWhy, vibeOf, runtimeText };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.MovieMatch = api;
})(typeof window !== 'undefined' ? window : globalThis);
