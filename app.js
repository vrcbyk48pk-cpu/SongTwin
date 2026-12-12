/* =========================================================
   SongTwin app logic
   - loads data/songs.json and data/questions.json
   - switches between the 4 screens
   - keeps score on 5 traits and finds your closest song
   ========================================================= */
(() => {
  'use strict';

  // ---------- Settings ----------
  const TRAITS = ['energy', 'happiness', 'social', 'romance', 'drama'];
  const START_VALUE = 5;   // every trait starts in the middle
  const MIN = 0;
  const MAX = 10;
  const PICK_FROM_TOP = 3; // pick randomly among the 3 closest songs
  const MAX_PICKS = 2;     // you may choose 1 or 2 answers per question

  const DEBUG = new URLSearchParams(location.search).get('debug') === '1';

  // ---------- State (everything the app remembers) ----------
  const state = {
    songs: [],
    modes: {},
    mode: null,     // "today" or "personality"
    picks: [],      // for each finished question: the chosen answer indexes, e.g. [[0], [1, 3], ...]
    current: [],    // answers selected on the question you're looking at (oldest first)
    pool: [],
    winner: null,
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
   * Recomputing from the list of picks makes "Back" an exact undo.
   */
  function computeTraits(mode = state.mode, picks = state.picks) {
    const traits = Object.fromEntries(TRAITS.map((t) => [t, START_VALUE]));
    const questions = state.modes[mode]?.questions || [];
    picks.forEach((answerIndexes, qIndex) => {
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

  /** All songs, sorted from closest to furthest. */
  function rankSongs(traits) {
    return state.songs
      .map((song) => ({ song, d: distance(traits, song.traits) }))
      .sort((x, y) => x.d - y.d);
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

  function renderQuestion() {
    const mode = currentMode();
    const total = mode.questions.length;
    const index = state.picks.length;        // next unanswered question
    const q = mode.questions[index];
    const number = index + 1;

    $('#q-mode').textContent = mode.name;
    $('#q-counter').textContent = `${number}/${total}`;
    $('#q-pill').textContent = `Question ${number}`;
    $('#q-text').textContent = q.q;

    const bar = $('#q-progress');
    bar.setAttribute('aria-valuemax', total);
    bar.setAttribute('aria-valuenow', number);
    $('#q-progress-fill').style.width = `${(number / total) * 100}%`;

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

  /** Tap = select, tap again = deselect, a 3rd pick replaces the oldest one. */
  function toggleAnswer(i) {
    const at = state.current.indexOf(i);
    if (at > -1) {
      state.current.splice(at, 1);
    } else {
      state.current.push(i);
      if (state.current.length > MAX_PICKS) state.current.shift();
    }
    updateSelection();
  }

  /** Show which answers are picked (pink + check) and enable "Next". */
  function updateSelection() {
    document.querySelectorAll('#q-answers .answer').forEach((btn) => {
      const i = Number(btn.dataset.index);
      const on = state.current.includes(i);
      btn.classList.toggle('is-picked', on);
      btn.setAttribute('aria-pressed', on);
      btn.querySelector('.answer-letter').replaceChildren(on ? icon(ICON_CHECK) : 'ABCD'[i]);
    });
    $('#q-next').disabled = state.current.length === 0;
    updateDebug();
  }

  function goNext() {
    if (!state.current.length) return;
    state.picks.push([...state.current].sort((a, b) => a - b));
    state.current = [];
    if (state.picks.length >= currentMode().questions.length) {
      finish();
    } else {
      renderQuestion();
      $('#q-text').focus({ preventScroll: true });
    }
  }

  function goBack() {
    if (state.picks.length === 0) {
      state.current = [];
      show('mode');
      return;
    }
    // Undo the previous question's effects, but keep its answers highlighted
    state.current = state.picks.pop();
    renderQuestion();
    $('#q-text').focus({ preventScroll: true });
  }

  function startMode(modeKey) {
    if (!state.modes[modeKey] || !state.songs.length) return; // data not loaded yet
    state.mode = modeKey;
    state.picks = [];
    state.current = [];
    state.winner = null;
    state.pool = [];
    renderQuestion();
    show('question');
  }

  // ---------- Result ----------
  function finish() {
    const traits = computeTraits();
    const ranking = rankSongs(traits);
    state.pool = ranking.slice(0, PICK_FROM_TOP);
    const choice = state.pool[Math.floor(Math.random() * state.pool.length)];
    state.winner = choice.song;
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
    $('#r-label').textContent = mode.resultLabel;
    $('#r-title').textContent = song.title;
    $('#r-artist').textContent = song.artist;
    $('#r-why').textContent = song.why;
    $('#r-tags').replaceChildren(...(song.tags || []).map((t) => el('li', {}, t)));

    const cover = $('#r-cover');
    if (song.artworkUrl) {
      const img = el('img', {
        src: song.artworkUrl,
        alt: `Album cover of ${song.album || song.title} by ${song.artist}`,
        width: 600,
        height: 600,
      });
      img.addEventListener('error', () => cover.replaceChildren(fallbackCover(song)));
      cover.replaceChildren(img);
    } else {
      cover.replaceChildren(fallbackCover(song));
    }

    const query = encodeURIComponent(`${song.title} ${song.artist}`);
    $('#r-lyrics').href = `https://genius.com/search?q=${query}`;
    $('#r-lyrics').setAttribute('aria-label', `Lyrics for ${song.title} on Genius (opens in a new tab)`);
  }

  // ---------- Share ----------
  function shareUrl() {
    return location.origin + location.pathname; // without ?debug=1
  }

  async function share() {
    const song = state.winner;
    if (!song) return;
    const text = `My song twin is ${song.title} by ${song.artist}. Find yours:`;
    const url = shareUrl();

    if (navigator.share) {
      try {
        await navigator.share({ title: 'SongTwin', text, url });
        return;
      } catch (err) {
        if (err.name === 'AbortError') return; // user closed the share sheet
        // anything else: fall through to copying
      }
    }
    const ok = await copyText(`${text} ${url}`);
    toast(ok ? 'Copied! Paste it in the group chat.' : 'Could not copy. Sorry!');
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
    const ranking = rankSongs(traits).slice(0, 5);
    const poolIds = new Set(state.pool.map((r) => r.song.id));
    const onResult = !$('#screen-result').hidden && state.winner;

    const rows = TRAITS.map((t) => {
      const bar = el('div', { className: 'debug-bar' }, el('span'));
      bar.firstChild.style.width = `${traits[t] * 10}%`;
      return el('div', { className: 'debug-row' }, el('span', {}, t), bar, el('span', {}, fmt(traits[t])));
    });

    // One line per question: which answers were picked and the averaged effect
    const questions = currentMode().questions;
    const answerLine = (qIndex, picked, live) => {
      const letters = picked.map((i) => 'ABCD'[i]).join('+') || '–';
      const eff = picked.length ? effectsText(averageEffects(questions[qIndex], picked)) : 'nothing picked yet';
      return el('li', { className: live ? 'is-live' : '' }, `Q${qIndex + 1} ${letters}: ${eff}`);
    };
    const onQuestion = !$('#screen-question').hidden;
    const answerItems = state.picks.map((p, qi) => answerLine(qi, p, false));
    if (onQuestion && state.picks.length < questions.length) {
      answerItems.push(answerLine(state.picks.length, state.current, true));
    }

    const items = ranking.map((r) => {
      const li = el('li', {}, `${r.song.title} – ${r.song.artist}  d=${fmt(r.d)}`);
      if (onResult && poolIds.has(r.song.id)) li.classList.add('is-pool');
      if (onResult && r.song.id === state.winner.id) li.classList.add('is-winner');
      return li;
    });

    debugBody.replaceChildren(
      el('h4', {}, `Traits · ${state.picks.length} answered`),
      ...rows,
      el('hr'),
      el('h4', {}, 'Answers → averaged effect'),
      el('ul', { className: 'debug-answers' }, ...answerItems),
      el('p', { className: 'debug-note' }, 'Live line = current question, not counted until Next.'),
      el('hr'),
      el('h4', {}, 'Closest songs'),
      el('ol', {}, ...items),
      el('p', { className: 'debug-note' },
        onResult
          ? 'Yellow = top 3 pool, pink = the random pick.'
          : 'd = distance (lower is closer).')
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
      b.addEventListener('click', () => { state.mode = null; state.picks = []; show('start'); })
    );
    document.querySelectorAll('[data-mode]').forEach((b) =>
      b.addEventListener('click', () => startMode(b.dataset.mode))
    );
    $('#q-back').addEventListener('click', goBack);
    $('#q-next').addEventListener('click', goNext);
    $('#r-share').addEventListener('click', share);
    $('#r-again').addEventListener('click', () => { state.mode = null; state.picks = []; show('mode'); });
  }

  async function init() {
    bindEvents();
    try {
      const [songs, modes] = await Promise.all([
        loadJSON('data/songs.json'),
        loadJSON('data/questions.json'),
      ]);
      state.songs = songs.filter((s) => s.traits); // skip songs that aren't scored yet
      state.modes = modes;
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
