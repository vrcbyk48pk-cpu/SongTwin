/* =========================================================
   SongTwin app logic
   - loads the songs, the movies and their questions
   - switches between the screens
   - keeps score on 5 traits and finds your closest song or movie
     (the maths lives in engine.js, shared by songs and movies)
   ========================================================= */
(() => {
  'use strict';

  // ---------- Settings ----------
  const THEME_BONUS = 0.25;// points taken off a song's (or movie's) score for every theme you share with it
  const PICK_FROM_TOP = 5; // pick randomly among the 5 best scores
  const SEEN_KEY = 'songtwin-seen'; // songs you already got this session (sessionStorage)
  const SEEN_MOVIES_KEY = 'songtwin-seen-movies'; // same for movies
  const MAX_PICKS = 2;     // you may choose 1 or 2 answers per question (a question can change this)
  const LETTERS = 'ABCDEFGH';

  const E = window.TwinEngine;   // engine.js
  const MM = window.MovieMatch;  // movie-match.js
  const TRAITS = E.TRAITS;

  const DEBUG = new URLSearchParams(location.search).get('debug') === '1';

  // ---------- State (everything the app remembers) ----------
  const state = {
    songs: [],
    movies: [],
    modes: {},      // song modes from data/questions.json
    movieModes: {}, // movie mode(s) from data/movie-questions.json
    themes: {},     // theme id -> { label, phrase } from data/themes.json
    kind: 'song',   // "song" or "movie"
    mode: null,     // "today" or "personality" (songs) or "tonight" (movies)
    answers: [],    // saved picks per question, e.g. [[0], [1, 3], [], ...] (oldest pick first)
    index: 0,       // the question you're looking at right now
    reached: 0,     // furthest question you've opened (so you can jump forward again)
    pool: [],
    poolIndex: 0,   // movies: which of the top 5 you're looking at ("Show me another")
    filterInfo: null, // movies: what the filters did
    winner: null,
    why: '',        // the generated "Why it's you" text
    friendView: false, // true when someone opened a shared result link
    card: null,        // promise of the share picture for the current result
  };

  // ---------- Small helpers ----------
  const $ = (sel) => document.querySelector(sel);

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
  const ICON_FILM = ['M4 5h16v14H4z', 'M8 5v14M16 5v14M4 9h4M4 15h4M16 9h4M16 15h4'];

  // ---------- Scoring (the maths is in engine.js) ----------
  function modesOf(kind = state.kind) { return kind === 'movie' ? state.movieModes : state.modes; }
  function questionsOf(mode = state.mode, kind = state.kind) { return modesOf(kind)[mode]?.questions || []; }

  /** Your traits from the questions BEFORE the one you're on (changing an old answer never counts double). */
  function computeTraits(mode = state.mode, upTo = state.index) {
    return E.computeTraits(questionsOf(mode), state.answers, upTo);
  }
  function averageEffects(question, picks) { return E.averageEffects(question, picks); }

  /** Every answer you picked so far (only questions that count), as answer objects. */
  function pickedAnswers(mode = state.mode, upTo = state.index, answers = state.answers, kind = state.kind) {
    return E.pickedAnswers(questionsOf(mode, kind), answers, upTo);
  }
  const playerThemes = E.playerThemes;

  /** Score every song (best first). Each row: { item, song, d, shared, bonus, score }. */
  function rankSongs(traits, themeCounts = {}) {
    return E.rankItems(state.songs, traits, themeCounts, THEME_BONUS).map((r) => ({ ...r, song: r.item }));
  }

  /** Songs you already got this session (so "Try again" gives you something new). */
  function seenSongs(key = SEEN_KEY) {
    try { return JSON.parse(sessionStorage.getItem(key)) || []; } catch { return []; }
  }
  function markSeen(id, key = SEEN_KEY) {
    const seen = seenSongs(key).filter((x) => x !== id);
    seen.push(id);
    try { sessionStorage.setItem(key, JSON.stringify(seen)); } catch { /* private mode: fine */ }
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
  function currentMode() { return modesOf()[state.mode]; }
  const maxPicksFor = (q) => q.maxPicks || MAX_PICKS;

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
    const max = maxPicksFor(q);
    $('#q-hint').textContent = q.hint || (max === 1 ? 'Pick 1' : max === 2 ? 'Pick 1 or 2' : 'Pick all that apply');
    $('#q-answers').classList.toggle('is-many', q.answers.length > 4);

    renderProgress();

    const list = $('#q-answers');
    list.replaceChildren(
      ...q.answers.map((answer, i) => {
        const letter = el('span', { className: 'answer-letter' }, LETTERS[i]);
        const btn = el('button', { className: 'answer', type: 'button' }, letter, el('span', {}, answer.text));
        btn.dataset.index = i;
        btn.addEventListener('click', () => toggleAnswer(i));
        return btn;
      })
    );
    $('#q-next').textContent = number === total ? (state.kind === 'movie' ? 'Find my movie' : 'See my twin') : 'Next';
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

  /**
   * Tap = select, tap again = deselect. One pick too many replaces the oldest one.
   * An "exclusive" answer (like "Doesn't matter") clears the others, and the other way round.
   */
  function toggleAnswer(i) {
    const q = currentMode().questions[state.index];
    const picks = picksFor(state.index);
    const at = picks.indexOf(i);
    if (at > -1) {
      picks.splice(at, 1);
    } else {
      const exclusive = (j) => Boolean(q.answers[j].exclusive);
      for (let k = picks.length - 1; k >= 0; k--) if (exclusive(i) || exclusive(picks[k])) picks.splice(k, 1);
      picks.push(i);
      if (picks.length > maxPicksFor(q)) picks.shift();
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
      btn.querySelector('.answer-letter').replaceChildren(on ? icon(ICON_CHECK) : LETTERS[i]);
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
      show(state.kind === 'movie' ? 'start' : 'mode');
      return;
    }
    goTo(state.index - 1); // your old picks are still there, ready to change
  }

  function jumpTo(j) {
    if (j === state.index || !canJumpTo(j)) return;
    goTo(j);
  }

  function startMode(modeKey, kind = 'song') {
    const ready = kind === 'movie' ? state.movies.length : state.songs.length;
    if (!modesOf(kind)[modeKey] || !ready) return; // data not loaded yet
    state.kind = kind;
    state.mode = modeKey;
    state.answers = [];
    state.index = 0;
    state.reached = 0;
    state.winner = null;
    state.pool = [];
    state.poolIndex = 0;
    state.filterInfo = null;
    state.why = '';
    leaveFriendView();
    renderQuestion();
    show('question');
  }

  // ---------- Result ----------
  function finish() {
    if (state.kind === 'movie') { finishMovie(); return; }
    const traits = computeTraits();
    const picks = pickedAnswers();
    const ranking = rankSongs(traits, playerThemes(picks));
    // skip songs you already got this session (unless you've somehow seen them all)
    state.pool = E.topPool(ranking, PICK_FROM_TOP, seenSongs()).map((r) => ({ ...r, song: r.item }));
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
    state.card = state.friendView ? null : drawCard(song);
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

  // ---------- Movies ----------
  /** Filter, score, pick: the filters first, then the same engine as songs. */
  function rankMovies(answers = state.answers) {
    const questions = questionsOf('tonight', 'movie');
    const info = MM.filterMovies(state.movies, questions, answers);
    const picks = E.pickedAnswers(questions, answers);
    const traits = E.computeTraits(questions, answers);
    const ranking = E.rankItems(info.list, traits, E.playerThemes(picks), THEME_BONUS);
    return { info, picks, traits, ranking };
  }

  function finishMovie() {
    const { info, picks, ranking } = rankMovies();
    state.filterInfo = info;
    state.pool = E.topPool(ranking, PICK_FROM_TOP, seenSongs(SEEN_MOVIES_KEY));
    state.poolIndex = Math.floor(Math.random() * state.pool.length);
    showPoolMovie(picks);
  }

  function showPoolMovie(picks = pickedAnswers()) {
    const choice = state.pool[state.poolIndex];
    if (!choice) return;
    state.winner = choice.item;
    markSeen(choice.item.id, SEEN_MOVIES_KEY);
    state.why = MM.writeWhy({ movie: choice.item, picks, themeInfo: state.themes });
    renderMovie(choice.item);
    show('movie');
  }

  /** "Show me another": the next one of your top 5 (round and round). */
  function anotherMovie() {
    if (!state.pool.length) return;
    state.poolIndex = (state.poolIndex + 1) % state.pool.length;
    showPoolMovie();
  }

  const movieMeta = (m) => [m.year, MM.runtimeText(m.runtime), (m.genres || []).slice(0, 3).join(', ')].filter(Boolean).join(' · ');

  /** A coloured stand-in poster, for when the real one can't load. */
  function fallbackPoster(movie) {
    const box = el('div', { className: 'cover-fallback' }, icon(ICON_FILM), el('strong', {}, movie.title));
    box.style.background = `linear-gradient(160deg, #FFE15A 0%, #FFE15A 58%, #FF5FA2 58%, #FF5FA2 100%)`;
    return box;
  }

  function renderMovie(movie) {
    $('#m-label').textContent = state.friendView ? "A friend's movie for tonight" : currentMode().resultLabel;
    $('#m-title').textContent = movie.title;
    $('#m-meta').textContent = movieMeta(movie);
    $('#m-tags').replaceChildren(...(movie.tags || []).map((t) => el('li', {}, t)));
    $('#m-why').textContent = state.why;

    const notes = state.friendView ? [] : state.filterInfo?.notes || [];
    $('#m-note').hidden = !notes.length;
    $('#m-note').textContent = notes.join(' ');

    const where = $('#m-where');
    if (movie.streaming.length) {
      where.replaceChildren(...movie.streaming.map((s) => el('li', {}, s === 'Pathé Thuis' ? 'Pathé Thuis (rent)' : s)));
    } else {
      where.replaceChildren(el('li', { className: 'is-none' }, 'Not streaming right now'));
    }

    const poster = $('#m-poster');
    if (movie.posterUrl) {
      const img = el('img', { src: movie.posterUrl, alt: `Poster of ${movie.title}`, width: 500, height: 750 });
      img.crossOrigin = 'anonymous';
      img.addEventListener('error', () => {
        if (img.crossOrigin) { img.removeAttribute('crossorigin'); img.src = movie.posterUrl; return; }
        poster.replaceChildren(fallbackPoster(movie));
      });
      poster.replaceChildren(img);
    } else {
      poster.replaceChildren(fallbackPoster(movie));
    }

    $('#m-share').hidden = state.friendView;
    $('#m-another').hidden = state.friendView || state.pool.length < 2;
    $('#m-again').hidden = state.friendView;
    $('#m-copy').hidden = state.friendView;
    $('#m-own').hidden = !state.friendView;
    state.card = state.friendView ? null : drawCard(movie);
  }

  /** The share picture: the same card system as songs, with a poster instead of a cover. */
  function drawCard(item) {
    if (!window.SongTwinCard) return null;
    if (state.kind === 'movie') {
      return window.SongTwinCard.draw({
        title: item.title, subtitle: movieMeta(item), tags: item.tags, why: state.why,
        imageUrl: item.posterUrl, shape: 'poster', whyTitle: 'Why tonight', footer: 'Find your movie for tonight',
      }, 'Watch this tonight');
    }
    return window.SongTwinCard.draw({
      title: item.title, subtitle: item.artist, tags: item.tags, why: state.why || writeWhy(item, []),
      imageUrl: item.artworkUrl, shape: 'square', whyTitle: "Why it's you", footer: 'Find your song twin',
    }, 'My song twin');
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
    const base = `${location.origin}${location.pathname}`;
    if (state.kind === 'movie') {
      // movies have up to 7 answers per question: 2 letters per question
      const a = state.answers.map((picks) => (picks || []).reduce((n, i) => n | (1 << i), 0).toString(16).padStart(2, '0')).join('');
      return `${base}?movie=${encodeURIComponent(song.id)}&a=${a}`;
    }
    const a = state.answers.map((picks) => (picks || []).reduce((n, i) => n | (1 << i), 0).toString(16)).join('');
    return `${base}?r=${encodeURIComponent(song.id)}&m=${encodeURIComponent(state.mode)}&a=${a}`;
  }

  /** Turn the a=... code back into picks per question. Bad codes give no picks. */
  function decodeAnswers(code, mode, kind = 'song') {
    const questions = questionsOf(mode, kind);
    const width = kind === 'movie' ? 2 : 1;
    if (!code || !/^[0-9a-f]+$/.test(code) || code.length !== questions.length * width) return [];
    return questions.map((q, qi) => {
      const n = parseInt(code.slice(qi * width, qi * width + width), 16);
      return q.answers.map((_, i) => i).filter((i) => n & (1 << i));
    });
  }

  function fileName(song) {
    const slug = `${song.title}-${song.artist || song.year}`.toLowerCase().normalize('NFKD')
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
    const button = state.kind === 'movie' ? $('#m-share') : $('#r-share');
    button.disabled = true;
    try {
      if (!state.card) state.card = drawCard(song);
      const { blob } = await state.card;
      const file = new File([blob], fileName(song), { type: 'image/png' });
      const text = state.kind === 'movie'
        ? `Watching ${song.title} (${song.year}) tonight`
        : `My song twin is ${song.title} by ${song.artist}`;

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
    if (params.get('movie')) return openSharedMovie(params);
    const song = state.songs.find((s) => s.id === params.get('r'));
    const mode = params.get('m');
    if (!song || !state.modes[mode]) return false;
    state.kind = 'song';
    state.mode = mode;
    state.winner = song;
    state.friendView = true;
    const answers = decodeAnswers(params.get('a'), mode);
    state.why = writeWhy(song, pickedAnswers(mode, answers.length, answers));
    renderResult(song);
    show('result');
    return true;
  }

  /** ?movie=<id>&a=<answers>: show a friend's movie (with their "Why tonight" if the answers are in the link). */
  function openSharedMovie(params) {
    const movie = state.movies.find((m) => m.id === params.get('movie'));
    if (!movie) return false;
    state.kind = 'movie';
    state.mode = 'tonight';
    state.winner = movie;
    state.friendView = true;
    state.pool = [];
    const answers = decodeAnswers(params.get('a'), 'tonight', 'movie');
    state.why = MM.writeWhy({ movie, picks: pickedAnswers('tonight', answers.length, answers, 'movie'), themeInfo: state.themes });
    renderMovie(movie);
    show('movie');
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
    params.delete('movie');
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
      debugBody.replaceChildren(el('p', { className: 'debug-note' }, 'Pick songs or movies to start scoring.'));
      return;
    }

    const isMovie = state.kind === 'movie';
    const traits = computeTraits();
    const themeCounts = playerThemes(pickedAnswers());
    // movies: the filters only use questions you've passed, just like the traits
    const movieInfo = isMovie ? MM.filterMovies(state.movies, currentMode().questions, state.answers.slice(0, state.index)) : null;
    const ranking = (isMovie
      ? E.rankItems(movieInfo.list, traits, themeCounts, THEME_BONUS)
      : rankSongs(traits, themeCounts)).slice(0, PICK_FROM_TOP);
    const poolIds = new Set(state.pool.map((r) => r.item.id));
    const onResult = state.winner && (!$('#screen-result').hidden || !$('#screen-movie').hidden);

    const rows = TRAITS.map((t) => {
      const bar = el('div', { className: 'debug-bar' }, el('span'));
      bar.firstChild.style.width = `${traits[t] * 10}%`;
      return el('div', { className: 'debug-row' }, el('span', {}, t), bar, el('span', {}, fmt(traits[t])));
    });

    // One line per question: which answers were picked and the averaged effect
    const questions = currentMode().questions;
    const answerLine = (qIndex, picked, status) => {
      const letters = [...picked].sort((a, b) => a - b).map((i) => LETTERS[i]).join('+') || '–';
      const q = questions[qIndex];
      const eff = !picked.length ? 'nothing picked yet'
        : q.filter ? `filter ${q.filter}: ${picked.map((i) => q.answers[i].value).join(' + ')}${Object.keys(averageEffects(q, picked)).length ? ' · ' + effectsText(averageEffects(q, picked)) : ''}`
          : effectsText(averageEffects(q, picked));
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
        isMovie ? `${r.item.title} (${r.item.year}, ${r.item.runtime}m, ${r.item.ageNL || r.item.ageUS || '?'}${r.item.dark ? ', dark' : ''})` : `${r.item.title} – ${r.item.artist}`,
        el('br'),
        el('small', {}, `vibe ${fmt(r.d)} − ${THEME_BONUS}×${r.bonus} (${shared}) = ${fmt(r.score)}`));
      if (onResult && poolIds.has(r.item.id)) li.classList.add('is-pool');
      if (onResult && r.item.id === state.winner.id) li.classList.add('is-winner');
      return li;
    });

    const filterPart = !isMovie ? [] : [
      el('hr'),
      el('h4', {}, 'Filters'),
      el('p', { className: 'debug-note' },
        `${movieInfo.counts.all} movies → ${movieInfo.counts.base} after kids/dark rules (dark ${movieInfo.choices.allowDark ? 'allowed' : 'blocked'}) → ${movieInfo.counts.left} left.` +
        (movieInfo.relaxed.length ? ` Loosened: ${movieInfo.relaxed.join(', ')}.` : '')),
    ];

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
      ...filterPart,
      el('hr'),
      el('h4', {}, `Best ${PICK_FROM_TOP} scores`),
      el('ol', {}, ...items),
      el('p', { className: 'debug-note' },
        onResult
          ? `Yellow = top ${PICK_FROM_TOP} pool (${isMovie ? 'movies' : 'songs'} seen this session are skipped), pink = the ${isMovie ? 'one on screen' : 'random pick'}.`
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
    $('#btn-songs').addEventListener('click', () => { state.kind = 'song'; show('mode'); });
    $('#btn-movies').addEventListener('click', () => startMode('tonight', 'movie'));
    document.querySelectorAll('[data-action="home"]').forEach((b) =>
      b.addEventListener('click', () => { leaveFriendView(); state.mode = null; show('start'); })
    );
    document.querySelectorAll('[data-mode]').forEach((b) =>
      b.addEventListener('click', () => startMode(b.dataset.mode, 'song'))
    );
    $('#q-back').addEventListener('click', goBack);
    $('#q-next').addEventListener('click', goNext);
    $('#r-share').addEventListener('click', share);
    $('#r-copy').addEventListener('click', copyLink);
    $('#r-own').addEventListener('click', () => { leaveFriendView(); state.mode = null; show('mode'); });
    $('#r-again').addEventListener('click', () => { state.mode = null; show('mode'); });
    $('#m-share').addEventListener('click', share);
    $('#m-copy').addEventListener('click', copyLink);
    $('#m-another').addEventListener('click', anotherMovie);
    $('#m-again').addEventListener('click', () => startMode('tonight', 'movie'));
    $('#m-own').addEventListener('click', () => { leaveFriendView(); startMode('tonight', 'movie'); });
  }

  async function init() {
    bindEvents();
    try {
      const [songs, modes, themes, movies, movieModes] = await Promise.all([
        loadJSON('data/songs.json'),
        loadJSON('data/questions.json'),
        loadJSON('data/themes.json'),
        loadJSON('data/movies.json'),
        loadJSON('data/movie-questions.json'),
      ]);
      state.themes = Object.fromEntries(themes.themes.map((t) => [t.id, t]));
      state.songs = songs.filter((s) => s.traits); // skip songs that aren't scored yet
      state.modes = modes;
      state.movies = movies.filter((m) => m.traits);
      state.movieModes = { tonight: movieModes.tonight };
      openSharedResult();
      updateDebug();
    } catch (err) {
      console.error(err);
      $('#error-text').textContent = location.protocol === 'file:'
        ? 'Open this app through a local server, not by double-clicking the file. See README.md.'
        : 'The song and movie lists could not be loaded. Try refreshing.';
      show('error');
    }
  }

  init();
})();
