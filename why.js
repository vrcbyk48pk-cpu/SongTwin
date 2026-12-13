/* =========================================================
   SongTwin "Why it's you" writer
   Builds the text on the result card from YOUR answers:
   - mentions 1–2 things you actually picked (never anything else)
   - links them to the song's vibe (its traits) and the themes you share
   - many sentence templates, so it doesn't feel repetitive
   Works in the browser (window.SongTwinWhy) and in Node (require).
   ========================================================= */
(function (root) {
  'use strict';

  // Two words for each end of each trait. "high" = 7 or more, "low" = 3 or less.
  const VIBE_WORDS = {
    energy:    { high: ['loud', 'full-speed'],   low: ['slow', 'unhurried'] },
    happiness: { high: ['sunny', 'feel-good'],   low: ['moody', 'cloudy'] },
    social:    { high: ['sing-along', 'crowd-sized'], low: ['headphones-on', 'quiet'] },
    nostalgia: { high: ['throwback', 'old-school'], low: ['brand-new', 'fresh'] },
    drama:     { high: ['dramatic', 'big-hearted'], low: ['laid-back', 'easy'] },
  };

  // {p} = what you picked, {v} = the song's vibe words ("slow, sunny"),
  // {vv} = the same words with "and" ("slow and sunny"), {a} = "a" or "an" for {v},
  // {t} = the shared themes, {song} = the song title. {P} = {p} with a capital letter.
  const WITH_THEMES = [
    'You picked {p}. This {v} song is all about {t}, so it had to be this one.',
    'You went for {p}. {song} is pure {t}, served {vv}.',
    '{P}. Noted. This is {a} {v} song about {t}, so it basically picked itself.',
    'Anyone who picks {p} needs a soundtrack about {t}. Make it {a} {v} one. This one.',
    'You chose {p}. Turn that into music and you get this: {v}, and full of {t}.',
    'Your answers said {p}. This song says {t}, in {a} {v} way. Perfect match.',
    '{P}? Then you get {a} {v} song about {t}. No notes.',
  ];
  const WITH_THEMES_TWO = [ // only used when we mention two picks
    'Between {p}, your answers kept coming back to {t}. So does this {v} song.',
    '{P}: your answers are basically a song about {t}. Here it is, {vv}.',
  ];
  const VIBE_ONLY = [
    'You picked {p}. This song has that same {v} feeling.',
    '{P}: that is {a} {v} mood, and this song is exactly that.',
    '{P}? This song gets it. It is {vv}, just like your answers.',
    'You went for {p}. This song matches it beat for beat: {vv} all the way.',
    'Based on {p}, you are in {a} {v} kind of space. So is this song.',
    'You chose {p}. {song} is the {v} soundtrack that goes with it.',
  ];
  const NO_PICKS = [ // e.g. a shared link without answers in it
    '{song} is {a} {v} song, and that is exactly the mood.',
  ];

  /** Small stable hash, so the same answers always give the same text. */
  function hash(text) {
    let h = 2166136261;
    for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619) >>> 0;
    return h;
  }

  const article = (word) => (/^[aeiou]/i.test(word) ? 'an' : 'a');
  const capital = (s) => s.charAt(0).toUpperCase() + s.slice(1);
  const joinAnd = (list) => (list.length < 2 ? list.join('') : `${list.slice(0, -1).join(', ')} and ${list[list.length - 1]}`);

  // order the words the way you'd say them: "slow, sunny, throwback" (not "throwback, slow")
  const WORD_ORDER = ['energy', 'happiness', 'drama', 'social', 'nostalgia'];

  /** The two strongest sides of the song, as words: e.g. ["slow", "sunny"]. */
  function vibeOf(song, seed) {
    const strong = Object.keys(VIBE_WORDS)
      .map((t) => ({ t, gap: (song.traits[t] ?? 5) - 5 }))
      .filter((x) => Math.abs(x.gap) >= 2)
      .sort((a, b) => Math.abs(b.gap) - Math.abs(a.gap))
      .slice(0, 2);
    if (!strong.length) return ['easygoing', 'balanced'];
    return strong
      .sort((a, b) => WORD_ORDER.indexOf(a.t) - WORD_ORDER.indexOf(b.t))
      .map((x, i) => VIBE_WORDS[x.t][x.gap > 0 ? 'high' : 'low'][(seed >> i) & 1]);
  }

  /**
   * How well one of your picks fits the song:
   * shared themes count most, then how much its trait effects point the same way as the song.
   */
  function fit(pick, song) {
    const shared = (pick.themes || []).filter((t) => (song.themes || []).includes(t)).length;
    let along = 0;
    for (const [t, v] of Object.entries(pick.effects || {})) along += v * ((song.traits[t] ?? 5) - 5);
    return { shared, along };
  }

  /**
   * write({ song, picks, themeInfo })
   *   song      – the winning song (traits, themes, title)
   *   picks     – every answer the player picked: { recap, themes, effects }
   *   themeInfo – { themeId: { label, phrase } } from data/themes.json
   */
  function write({ song, picks = [], themeInfo = {} }) {
    const seed = hash(song.id + '|' + picks.map((p) => p.recap).join('|'));

    // which themes do you and the song share, and how often did you pick each?
    const counts = {};
    for (const p of picks) for (const t of p.themes || []) counts[t] = (counts[t] || 0) + 1;
    const shared = (song.themes || []).filter((t) => counts[t]).sort((a, b) => counts[b] - counts[a]).slice(0, 2);

    // the picks to mention: if themes are shared, ONLY picks that carry one of them
    const scored = picks
      .map((p, i) => ({ p, i, ...fit(p, song) }))
      .filter((x) => x.p.recap && (shared.length ? (x.p.themes || []).some((t) => shared.includes(t)) : x.along > 0))
      .sort((a, b) => b.shared - a.shared || b.along - a.along || a.i - b.i);
    const unique = [];
    for (const x of scored) if (!unique.some((u) => u.p.recap === x.p.recap)) unique.push(x);
    const mention = unique.slice(0, (seed & 1) || unique.length < 2 ? 1 : 2).map((x) => x.p.recap);
    if (mention.length === 0 && picks.length && !shared.length) {
      // nothing points clearly at this song: still only use something you really picked
      const first = picks.find((p) => p.recap);
      if (first) mention.push(first.recap);
    }

    const words = vibeOf(song, seed);
    const vibe = words.join(', ');
    const themeText = joinAnd(shared.map((t) => themeInfo[t]?.phrase || t));
    let list;
    if (!mention.length) list = NO_PICKS;
    else if (shared.length) list = mention.length === 2 && seed % 3 === 0 ? WITH_THEMES_TWO : WITH_THEMES;
    else list = VIBE_ONLY;

    const template = list[(seed >>> 3) % list.length];
    // "five alarms and a sprint and fries at 2am" is hard to read: use "plus" then
    const p = mention.length === 2 && mention.some((m) => / and /.test(m)) ? mention.join(', plus ') : joinAnd(mention);
    return template
      .replace(/\{p\}/g, p)
      .replace(/\{P\}/g, capital(p))
      .replace(/\{vv\}/g, joinAnd(words))
      .replace(/\{v\}/g, vibe)
      .replace(/\{a\}/g, article(vibe))
      .replace(/\{t\}/g, themeText)
      .replace(/\{song\}/g, song.title.replace(/\s*[([].*$/, '') || song.title); // "Song (feat. X)" -> "Song"
  }

  const api = { write, vibeOf };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.SongTwinWhy = api;
})(typeof window !== 'undefined' ? window : globalThis);
