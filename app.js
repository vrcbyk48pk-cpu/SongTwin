/* =========================================================
   SongTwin app logic
   - loads data/songs.json and data/questions.json
   - switches between the 4 screens
   - keeps score on 5 traits and finds your closest song
   ========================================================= */
(() => {
  'use strict';

  // ---------- Settings ----------
  const TRAITS = ['energy', 'happiness', 'social', 'nostalgia', 'drama'];
  const START_VALUE = 5;   // every trait starts in the middle
  const MIN = 0;
  const MAX = 10;
  const THEME_BONUS = 0.25;// points taken off a song's score for every theme you share with it
  const PICK_FROM_TOP = 5; // pick randomly among the 5 best scores
  const SEEN_KEY = 'songtwin-seen'; // songs you already got this session (sessionStorage)
  const MAX_PICKS = 2;     // you may choose 1 or 2 answers per question

  const DEBUG = new URLSearchParams(location.search).get('debug') === '1';

  // ---------- State (everything the app remembers) ----------
  const state = {
    songs: [],
    modes: {},
    themes: {},     // theme id -> { label, phrase } from data/themes.json
    mode: null,     // "today" or "personality"
    answers: [],    // saved picks per question, e.g. [[0], [1, 3], [], ...] (oldest pick first)
    index: 0,       // the question you're looking at right now
    reached: 0,     // furthest question you've opened (so you can jump forward again)
    pool: [],
    winner: null,
    why: '',        // the generated "Why it's you" text
    friendView: false, // true when someone opened a shared result link
    card: null,        // promise of the share picture for the current result
  };

  // ---------- Small helpers ----------
  const $ = (sel) => document.querySelector(sel);
  const clamp = (n) => Math.min(MAX, Math.max(MIN, n));

  /** Create an element: el('li', { className: 'x' }, 'text') */
  function el(tag, props = {}, ...children) {
    const node = document.createElement(tag);
    Object.assign(node, props);
    for (const child of children) {
      if (child == null) continue;
      node.append(child instanceof Node ? child : document.createTextNode(String(child)));
    }
    return node;
  }

  /** Build an inline SVG icon from path data (we never use emoji). */
  function icon(paths, viewBox = '0 0 24 24') {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', viewBox);
    svg.setAttribute('aria-hidden', 'true');
    for (const d of paths) {
      const p = document.createElementNS(ns, 'path');
      p.setAttribute('d', d);
      svg.append(p);
    }
    return svg;
  }
  const ICON_CHECK = ['M5 12.5l4.5 4.5L19 7.5'];
  const ICON_NOTE = ['M9 18V5l11-2v13', 'M9 18a3 3 0 1 1-6 0 3 3 0 0 1 6 0z', 'M20 16a3 3 0 1 1-6 0 3 3 0 0 1 6 0z'];

  // ---------- Scoring ----------

  /**
   * The effect of one question: the AVERAGE of the picked answers' effects.
   * Picking 2 answers therefore never counts double.
   * Example: A = { energy: 2 }, B = { energy: -2, social: 2 }  ->  { energy: 0, social: 1 }
   */
  function averageEffects(question, answerIndexes) {
    const total = {};
    for (const i of answerIndexes) {
      for (const [trait, change] of Object.entries(question.answers[i].effects || {})) {
        total[trait] = (total[trait] || 0) + change;
      }
    }
    const avg = {};
    for (const [trait, sum] of Object.entries(total)) avg[trait] = sum / answerIndexes.length;
    return avg;
  }

  /**
   * Work out the player's traits from scratch:
   * start at 5, add each question's (averaged) effects, clamp to 0–10 after every step.
   * Only the questions BEFORE the one you're on count. Because the traits are
   * rebuilt from scratch every time, changing an old answer simply replaces its
   * old effect with the new one: nothing ever counts double.
   */
  function computeTraits(mode = state.mode, upTo = state.index) {
    const traits = Object.fromEntries(TRAITS.map((t) => [t, START_VALUE]));
    const questions = state.modes[mode]?.questions || [];
    state.answers.slice(0, upTo).forEach((answerIndexes, qIndex) => {
      if (!answerIndexes || !answerIndexes.length) return;
      const effects = averageEffects(questions[qIndex], answerIndexes);
      for (const [trait, change] of Object.entries(effects)) {
        if (trait in traits) traits[trait] = clamp(traits[trait] + change);
      }
    });
    return traits;
  }

  /** Manhattan distance: add up the gap on each trait. Lower = more alike. */
  function distance(a, b) {
    return TRAITS.reduce((sum, t) => sum + Math.abs(a[t] - b[t]), 0);
  }

  /** Every answer you picked so far (only questions that count), as answer objects. */
  function pickedAnswers(mode = state.mode, upTo = state.index, answers = state.answers) {
    const questions = state.modes[mode]?.questions || [];
    const list = [];
    answers.slice(0, upTo).forEach((picks, qIndex) => {
      for (const i of picks || []) if (questions[qIndex]?.answers[i]) list.push(questions[qIndex].answers[i]);
    });
    return list;
  }

  /** Your themes with a count: a theme picked twice counts twice. e.g. { summer: 2, food: 1 } */
  function playerThemes(picks) {
    const counts = {};
    for (const answer of picks) for (const t of answer.themes || []) counts[t] = (counts[t] || 0) + 1;
    return counts;
  }

  /**
   * Score every song and sort, best first.
   *   vibe   = Manhattan distance on the 5 traits (lower = more alike)
   *   bonus  = for each of the song's themes, how many times you picked it
   *   score  = vibe - THEME_BONUS x bonus   (lowest score wins)
   */
  function rankSongs(traits, themeCounts = {}) {
    return state.songs
      .map((song) => {
        const d = distance(traits, song.traits);
        const shared = (song.themes || []).filter((t) => themeCounts[t]);
        const bonus = shared.reduce((sum, t) => sum + themeCounts[t], 0);
        return { song, d, shared, bonus, score: d - THEME_BONUS * bonus };
      })
      .sort((x, y) => x.score - y.score || x.d - y.d);
  }

  /** Songs you already got this session (so "Try again" gives you something new). */
  function seenSongs() {
    try { return JSON.parse(sessionStorage.getItem(SEEN_KEY)) || []; } catch { return []; }
  }
  function markSeen(id) {
    const seen = seenSongs().filter((x) => x !== id);
    seen.push(id);
    try { sessionStorage.setItem(SEEN_KEY, JSON.stringify(seen)); } catch { /* private mode: fine */ }
  }

  /** The "Why it's you" text, built from what you actually picked. */
  function writeWhy(song, picks) {
    if (!window.SongTwinWhy) return '';
    return window.SongTwinWhy.write({ song, picks, themeInfo: state.themes });
  }

  // ---------- Screens ----------
  function show(name) {
    document.querySelectorAll('.screen').forEach((s) => {
      const on = s.id === `screen-${name}`;
      s.hidden = !on;
      s.classList.toggle('is-active', on);
    });
    window.scrollTo(0, 0);
    // Move keyboard / screen-reader focus to the new screen's heading
    const heading = document.querySelector(`#screen-${name} [data-focus]`);
    if (heading) heading.focus({ preventScroll: true });
    updateDebug();
  }

  // ---------- Question screen ----------
  function currentMode() { return state.modes[state.mode]; }

  /** Picks saved for a question (creates an empty list the first time). */
  function picksFor(qIndex) {
    if (!state.answers[qIndex]) state.answers[qIndex] = [];
    return state.answers[qIndex];
  }

  /** You can jump to question j if every question before it has an answer. */
  function canJumpTo(j) {
    if (j > state.reached) return false;
    for (let i = 0; i < j; i++) if (!picksFor(i).length) return false;
    return true;
  }

  function renderQuestion() {
    const mode = currentMode();
    const total = mode.questions.length;
    const index = state.index;
    const q = mode.questions[index];
    const number = index + 1;
    state.reached = Math.max(state.reached, index);

    $('#q-mode').textContent = mode.name;
    $('#q-counter').textContent = `${number}/${total}`;
    $('#q-pill').textContent = `Question ${number}`;
    $('#q-text').textContent = q.q;

    renderProgress();

    const list = $('#q-answers');
    list.replaceChildren(
      ...q.answers.map((answer, i) => {
        const letter = el('span', { className: 'answer-letter' }, 'ABCD'[i]);
        const btn = el('button', { className: 'answer', type: 'button' }, letter, el('span', {}, answer.text));
        btn.dataset.index = i;
        btn.addEventListener('click', () => toggleAnswer(i));
        return btn;
      })
    );
    $('#q-next').textContent = number === total ? 'See my twin' : 'Next';
    updateSelection();

    // Replay the slide-in animation
    const body = $('#q-body');
    body.classList.remove('is-entering');
    void body.offsetWidth; // forces the browser to restart the animation
    body.classList.add('is-entering');
  }

  /**
   * The progress bar is a row of small segments, one per question.
   * Tap a filled segment to jump to that question.
   */
  function renderProgress() {
    const total = currentMode().questions.length;
    const bar = $('#q-progress');
    bar.replaceChildren(
      ...Array.from({ length: total }, (_, j) => {
        const done = picksFor(j).length > 0;
        const here = j === state.index;
        const seg = el('button', { type: 'button', className: 'progress-seg' }, el('span'));
        seg.classList.toggle('is-done', done && !here);
        seg.classList.toggle('is-here', here);
        seg.disabled = here || !canJumpTo(j);
        seg.setAttribute('aria-label', `Question ${j + 1}${done ? ', answered' : ''}${here ? ', current' : ''}`);
        if (here) seg.setAttribute('aria-current', 'step');
        seg.addEventListener('click', () => jumpTo(j));
        return seg;
      })
    );
  }

  /** Tap = select, tap again = deselect, a 3rd pick replaces the oldest one. */
  function toggleAnswer(i) {
    const picks = picksFor(state.index);
    const at = picks.indexOf(i);
    if (at > -1) {
      picks.splice(at, 1);
    } else {
      picks.push(i);
      if (picks.length > MAX_PICKS) picks.shift();
    }
    updateSelection();
  }

  /** Show which answers are picked (pink + check) and enable "Next". */
  function updateSelection() {
    const picks = picksFor(state.index);
    document.querySelectorAll('#q-answers .answer').forEach((btn) => {
      const i = Number(btn.dataset.index);
      const on = picks.includes(i);
      btn.classList.toggle('is-picked', on);
      btn.setAttribute('aria-pressed', on);
      btn.querySelector('.answer-letter').replaceChildren(on ? icon(ICON_CHECK) : 'ABCD'[i]);
    });
    $('#q-next').disabled = picks.length === 0;
    renderProgress();
    updateDebug();
  }

  function goTo(j) {
    state.index = j;
    renderQuestion();
    $('#q-text').focus({ preventScroll: true });
  }

  function goNext() {
    if (!picksFor(state.index).length) return;
    if (state.index + 1 >= currentMode().questions.length) {
      state.index = currentMode().questions.length; // every question now counts
      finish();
    } else {
      goTo(state.index + 1);
    }
  }

  function goBack() {
    if (state.index === 0) {
      show('mode');
      return;
    }
    goTo(state.index - 1); // your old picks are still there, ready to change
  }

  function jumpTo(j) {
    if (j === state.index || !canJumpTo(j)) return;
    goTo(j);
  }

  function startMode(modeKey) {
    if (!state.modes[modeKey] || !state.songs.length) return; // data not loaded yet
    state.mode = modeKey;
    state.answers = [];
    state.index = 0;
    state.reached = 0;
    state.winner = null;
    state.pool = [];
    state.why = '';
    leaveFriendView();
    renderQuestion();
    show('question');
  }

  // ---------- Result ----------
  function finish() {
    const traits = computeTraits();
    const picks = pickedAnswers();
    const ranking = rankSongs(traits, playerThemes(picks));
    // skip songs you already got this session (unless you've somehow seen them all)
    const seen = new Set(seenSongs());
    const fresh = ranking.filter((r) => !seen.has(r.song.id));
    state.pool = (fresh.length ? fresh : ranking).slice(0, PICK_FROM_TOP);
    const choice = state.pool[Math.floor(Math.random() * state.pool.length)];
    state.winner = choice.song;
    markSeen(choice.song.id);
    state.why = writeWhy(choice.song, picks);
    renderResult(choice.song);
    show('result');
  }

  /** A colourful made-up cover for songs without artwork (like the demo songs). */
  function fallbackCover(song) {
    const palettes = [
      ['#FF5FA2', '#FFE15A'], ['#FFE15A', '#FF5FA2'], ['#FFF6E5', '#FF5FA2'],
      ['#FFE15A', '#FFF6E5'], ['#FF5FA2', '#FFF6E5'],
    ];
    let hash = 0;
    for (const ch of song.title + song.artist) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
    const [a, b] = palettes[hash % palettes.length];
    const box = el('div', { className: 'cover-fallback' }, icon(ICON_NOTE), el('strong', {}, song.title));
    box.style.background = `linear-gradient(135deg, ${a} 0%, ${a} 55%, ${b} 55%, ${b} 100%)`;
    return box;
  }

  function renderResult(song) {
    const mode = currentMode();
    const label = state.friendView ? "A friend's song twin" : mode.resultLabel;
    $('#r-label').textContent = label;
    // a friend's result: no share buttons, but a big "find your own" button
    $('#r-share').hidden = state.friendView;
    $('#r-copy').hidden = state.friendView;
    $('#r-again').hidden = state.friendView;
    $('#r-own').hidden = !state.friendView;
    // start drawing the share picture right away, so it's ready when Share is tapped
    // (phones only allow sharing straight after a tap, there's no time to wait)
    const why = state.why || writeWhy(song, []);
    state.card = state.friendView || !window.SongTwinCard ? null : window.SongTwinCard.draw({ ...song, why }, 'My song twin');
    $('#r-title').textContent = song.title;
    $('#r-artist').textContent = song.artist;
    $('#r-why').textContent = why;
    $('#r-tags').replaceChildren(...(song.tags || []).map((t) => el('li', {}, t)));

    const cover = $('#r-cover');
    if (song.artworkUrl) {
      const img = el('img', {
        src: song.artworkUrl,
        alt: `Album cover of ${song.album || song.title} by ${song.artist}`,
        width: 600,
        height: 600,
      });
      // crossOrigin: the same picture is used for the share image, and the browser
      // must load it the same way both times. If Apple refuses, try once without it.
      img.crossOrigin = 'anonymous';
      img.addEventListener('error', () => {
        if (img.crossOrigin) { img.removeAttribute('crossorigin'); img.src = song.artworkUrl; return; }
        cover.replaceChildren(fallbackCover(song));
      });
      cover.replaceChildren(img);
    } else {
      cover.replaceChildren(fallbackCover(song));
    }

    const query = encodeURIComponent(`${song.title} ${song.artist}`);
    $('#r-lyrics').href = `https://genius.com/search?q=${query}`;
    $('#r-lyrics').setAttribute('aria-label', `Lyrics for ${song.title} on Genius (opens in a new tab)`);
  }

  // ---------- Share ----------
  // Before: Share sent location.origin + location.pathname, which is just the homepage,
  // so friends only saw the start screen. Now Share sends a PICTURE of your result,
  // and "Copy result link" copies a link that opens your exact result card.

  /**
   * Link to this exact result: ?r=<songId>&m=<mode>&a=<answers>
   * a = one letter per question, which answers you picked (so the friend sees the same
   * "Why it's you" text). Each letter is a number 1-15: A=1, B=2, C=4, D=8, added up.
   */
  function resultUrl(song = state.winner) {
    const a = state.answers.map((picks) => (picks || []).reduce((n, i) => n | (1 << i), 0).toString(16)).join('');
    return `${location.origin}${location.pathname}?r=${encodeURIComponent(song.id)}&m=${encodeURIComponent(state.mode)}&a=${a}`;
  }

  /** Turn the a=... code back into picks per question. Bad codes give no picks. */
  function decodeAnswers(code, mode) {
    const questions = state.modes[mode]?.questions || [];
    if (!code || !/^[0-9a-f]+$/.test(code) || code.length !== questions.length) return [];
    return [...code].map((ch) => [0, 1, 2, 3].filter((i) => parseInt(ch, 16) & (1 << i)));
  }

  function fileName(song) {
    const slug = `${song.title}-${song.artist}`.toLowerCase().normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60);
    return `songtwin-${slug || 'result'}.png`;
  }

  function download(blob, name) {
    const url = URL.createObjectURL(blob);
    const a = el('a', { href: url, download: name });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  }

  async function share() {
    const song = state.winner;
    if (!song) return;
    const button = $('#r-share');
    button.disabled = true;
    try {
      if (!state.card && window.SongTwinCard) state.card = window.SongTwinCard.draw({ ...song, why: state.why }, 'My song twin');
      const { blob } = await state.card;
      const file = new File([blob], fileName(song), { type: 'image/png' });
      const text = `My song twin is ${song.title} by ${song.artist}`;

      // Phones (and Safari on Mac) can share files. Most desktop browsers can't.
      if (navigator.canShare && navigator.canShare({ files: [file] })) {
        try {
          await navigator.share({ files: [file], text });
          return;
        } catch (err) {
          if (err.name === 'AbortError') return; // user closed the share sheet
          // anything else: save the picture instead
        }
      }
      download(blob, file.name);
      toast('Image saved');
    } catch (err) {
      console.error(err);
      toast('Could not make the image. Sorry!');
    } finally {
      button.disabled = false;
    }
  }

  async function copyLink() {
    if (!state.winner) return;
    const ok = await copyText(resultUrl());
    toast(ok ? 'Link copied!' : 'Could not copy. Sorry!');
  }

  // ---------- Shared result links (?r=<songId>&m=<mode>) ----------
  /** If the page was opened with a result link, show that result card. */
  function openSharedResult() {
    const params = new URLSearchParams(location.search);
    const song = state.songs.find((s) => s.id === params.get('r'));
    const mode = params.get('m');
    if (!song || !state.modes[mode]) return false;
    state.mode = mode;
    state.winner = song;
    state.friendView = true;
    const answers = decodeAnswers(params.get('a'), mode);
    state.why = writeWhy(song, pickedAnswers(mode, answers.length, answers));
    renderResult(song);
    show('result');
    return true;
  }

  /** Back to normal: forget the shared result and take ?r=&m= out of the address bar. */
  function leaveFriendView() {
    if (!state.friendView) return;
    state.friendView = false;
    const params = new URLSearchParams(location.search);
    params.delete('r');
    params.delete('m');
    params.delete('a');
    const query = params.toString();
    history.replaceState(null, '', location.pathname + (query ? `?${query}` : ''));
  }

  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Older browsers: use a hidden text box
      const area = el('textarea', { value: text });
      area.setAttribute('readonly', '');
      area.style.position = 'fixed';
      area.style.opacity = '0';
      document.body.append(area);
      area.select();
      let ok = false;
      try { ok = document.execCommand('copy'); } catch { ok = false; }
      area.remove();
      return ok;
    }
  }

  let toastTimer;
  function toast(message) {
    const t = $('#toast');
    t.textContent = message;
    t.classList.add('is-visible');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove('is-visible'), 2400);
  }

  // ---------- Debug panel (?debug=1) ----------
  /** 1.5 stays 1.5, 2.0 becomes 2 */
  const fmt = (n) => String(Math.round(n * 10) / 10);
  const effectsText = (eff) =>
    Object.entries(eff).map(([t, v]) => `${t} ${v > 0 ? '+' : ''}${fmt(v)}`).join(', ') || 'no change';

  let debugBody = null;

  /** Build the panel once: a fold-out box, open on desktop, folded on phones. */
  function setupDebug() {
    const panel = $('#debug');
    const details = el('details');
    details.open = window.innerWidth >= 900;
    details.append(el('summary', {}, 'Debug'));
    debugBody = el('div', { className: 'debug-body' });
    details.append(debugBody);
    panel.replaceChildren(details);
    panel.hidden = false;
    document.body.classList.add('has-debug');
  }

  function updateDebug() {
    if (!DEBUG) return;
    if (!debugBody) setupDebug();

    if (!state.mode) {
      debugBody.replaceChildren(el('p', { className: 'debug-note' }, 'Pick a mode to start scoring.'));
      return;
    }

    const traits = computeTraits();
    const themeCounts = playerThemes(pickedAnswers());
    const ranking = rankSongs(traits, themeCounts).slice(0, PICK_FROM_TOP);
    const poolIds = new Set(state.pool.map((r) => r.song.id));
    const onResult = !$('#screen-result').hidden && state.winner;

    const rows = TRAITS.map((t) => {
      const bar = el('div', { className: 'debug-bar' }, el('span'));
      bar.firstChild.style.width = `${traits[t] * 10}%`;
      return el('div', { className: 'debug-row' }, el('span', {}, t), bar, el('span', {}, fmt(traits[t])));
    });

    // One line per question: which answers were picked and the averaged effect
    const questions = currentMode().questions;
    const answerLine = (qIndex, picked, status) => {
      const letters = [...picked].sort((a, b) => a - b).map((i) => 'ABCD'[i]).join('+') || '–';
      const eff = picked.length ? effectsText(averageEffects(questions[qIndex], picked)) : 'nothing picked yet';
      const tag = status === 'live' ? ' (now)' : status === 'saved' ? ' (saved)' : '';
      return el('li', { className: `is-${status}` }, `Q${qIndex + 1}${tag} ${letters}: ${eff}`);
    };
    const answerItems = [];
    questions.forEach((_, qi) => {
      const picks = state.answers[qi] || [];
      if (qi < state.index) answerItems.push(answerLine(qi, picks, 'counted'));
      else if (qi === state.index) answerItems.push(answerLine(qi, picks, 'live'));
      else if (picks.length) answerItems.push(answerLine(qi, picks, 'saved'));
    });

    const themeLine = Object.entries(themeCounts)
      .sort((a, b) => b[1] - a[1])
      .map(([t, n]) => `${state.themes[t]?.label || t} ×${n}`)
      .join(', ') || 'none yet';

    const items = ranking.map((r) => {
      const shared = r.shared.map((t) => `${t} ×${themeCounts[t]}`).join(', ') || 'no shared themes';
      const li = el('li', {},
        `${r.song.title} – ${r.song.artist}`,
        el('br'),
        el('small', {}, `vibe ${fmt(r.d)} − ${THEME_BONUS}×${r.bonus} (${shared}) = ${fmt(r.score)}`));
      if (onResult && poolIds.has(r.song.id)) li.classList.add('is-pool');
      if (onResult && r.song.id === state.winner.id) li.classList.add('is-winner');
      return li;
    });

    debugBody.replaceChildren(
      el('h4', {}, `Traits · ${Math.min(state.index, questions.length)} counted`),
      ...rows,
      el('hr'),
      el('h4', {}, 'Answers → averaged effect'),
      el('ul', { className: 'debug-answers' }, ...answerItems),
      el('p', { className: 'debug-note' }, 'Yellow = this question (counts after Next). Grey = saved answers further on, counted once you pass them again.'),
      el('hr'),
      el('h4', {}, 'Your themes'),
      el('p', { className: 'debug-note' }, themeLine),
      el('hr'),
      el('h4', {}, `Best ${PICK_FROM_TOP} scores`),
      el('ol', {}, ...items),
      el('p', { className: 'debug-note' },
        onResult
          ? `Yellow = top ${PICK_FROM_TOP} pool (songs seen this session are skipped), pink = the random pick.`
          : `score = vibe distance − ${THEME_BONUS} per shared theme. Lowest wins.`)
    );
  }

  // ---------- Start-up ----------
  async function loadJSON(path) {
    const res = await fetch(path);
    if (!res.ok) throw new Error(`${path}: ${res.status}`);
    return res.json();
  }

  function bindEvents() {
    $('#btn-start').addEventListener('click', () => show('mode'));
    document.querySelectorAll('[data-action="home"]').forEach((b) =>
      b.addEventListener('click', () => { leaveFriendView(); state.mode = null; show('start'); })
    );
    document.querySelectorAll('[data-mode]').forEach((b) =>
      b.addEventListener('click', () => startMode(b.dataset.mode))
    );
    $('#q-back').addEventListener('click', goBack);
    $('#q-next').addEventListener('click', goNext);
    $('#r-share').addEventListener('click', share);
    $('#r-copy').addEventListener('click', copyLink);
    $('#r-own').addEventListener('click', () => { leaveFriendView(); state.mode = null; show('mode'); });
    $('#r-again').addEventListener('click', () => { state.mode = null; show('mode'); });
  }

  async function init() {
    bindEvents();
    try {
      const [songs, modes, themes] = await Promise.all([
        loadJSON('data/songs.json'),
        loadJSON('data/questions.json'),
        loadJSON('data/themes.json'),
      ]);
      state.themes = Object.fromEntries(themes.themes.map((t) => [t.id, t]));
      state.songs = songs.filter((s) => s.traits); // skip songs that aren't scored yet
      state.modes = modes;
      openSharedResult();
      updateDebug();
    } catch (err) {
      console.error(err);
      $('#error-text').textContent = location.protocol === 'file:'
        ? 'Open this app through a local server, not by double-clicking the file. See README.md.'
        : 'The song list could not be loaded. Try refreshing.';
      show('error');
    }
  }

  init();
})();
