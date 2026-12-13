/* =========================================================
   SongTwin matching engine, shared by songs AND movies.
   Same maths for both:
   - every trait starts at 5
   - each question adds the AVERAGE of the picked answers' effects
     (clamped to 0-10 after every question)
   - score = trait distance - themeBonus x shared themes (lowest wins)
   Works in the browser (window.TwinEngine) and in Node (require),
   so scripts/check-balance.js tests exactly the code the app runs.
   ========================================================= */
(function (root) {
  'use strict';

  const TRAITS = ['energy', 'happiness', 'social', 'nostalgia', 'drama'];
  const START_VALUE = 5;
  const MIN = 0;
  const MAX = 10;
  const clamp = (n) => Math.min(MAX, Math.max(MIN, n));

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
   * The player's traits, worked out from scratch: start at 5, add each question's
   * averaged effects, clamp after every step. Only questions before `upTo` count.
   */
  function computeTraits(questions, answers, upTo = answers.length) {
    const traits = Object.fromEntries(TRAITS.map((t) => [t, START_VALUE]));
    answers.slice(0, upTo).forEach((picks, qIndex) => {
      if (!picks || !picks.length || !questions[qIndex]) return;
      const effects = averageEffects(questions[qIndex], picks);
      for (const [trait, change] of Object.entries(effects)) {
        if (trait in traits) traits[trait] = clamp(traits[trait] + change);
      }
    });
    return traits;
  }

  /** Every answer picked so far (only questions before `upTo`), as answer objects. */
  function pickedAnswers(questions, answers, upTo = answers.length) {
    const list = [];
    answers.slice(0, upTo).forEach((picks, qIndex) => {
      for (const i of picks || []) if (questions[qIndex]?.answers[i]) list.push(questions[qIndex].answers[i]);
    });
    return list;
  }

  /** Themes with a count: a theme picked twice counts twice. e.g. { summer: 2, food: 1 } */
  function playerThemes(picks) {
    const counts = {};
    for (const answer of picks) for (const t of answer.themes || []) counts[t] = (counts[t] || 0) + 1;
    return counts;
  }

  /** Manhattan distance: add up the gap on each trait. Lower = more alike. */
  function distance(a, b) {
    return TRAITS.reduce((sum, t) => sum + Math.abs(a[t] - b[t]), 0);
  }

  /**
   * Score every item (song or movie) and sort, best first.
   *   d      = distance on the 5 traits
   *   bonus  = for each of the item's themes, how many times you picked it
   *   score  = d - themeBonus x bonus   (lowest wins)
   * Returns [{ item, d, shared, bonus, score }].
   */
  function rankItems(items, traits, themeCounts, themeBonus) {
    return items
      .map((item) => {
        const d = distance(traits, item.traits);
        const shared = (item.themes || []).filter((t) => themeCounts[t]);
        const bonus = shared.reduce((sum, t) => sum + themeCounts[t], 0);
        return { item, d, shared, bonus, score: d - themeBonus * bonus };
      })
      .sort((x, y) => x.score - y.score || x.d - y.d);
  }

  /**
   * The best `size` items, skipping ones already seen (unless everything was seen).
   * The winner is a random one of those.
   */
  function topPool(ranking, size, seenIds = []) {
    const seen = new Set(seenIds);
    const fresh = ranking.filter((r) => !seen.has(r.item.id));
    return (fresh.length ? fresh : ranking).slice(0, size);
  }

  const api = {
    TRAITS, START_VALUE, MIN, MAX, clamp,
    averageEffects, computeTraits, pickedAnswers, playerThemes, distance, rankItems, topPool,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.TwinEngine = api;
})(typeof window !== 'undefined' ? window : globalThis);
