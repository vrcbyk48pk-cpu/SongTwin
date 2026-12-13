#!/usr/bin/env node
/*
 * fetch-movies.js
 * Builds data/movies.json from data/movielist.json + The Movie Database (TMDB).
 *
 * data/movielist.json is written by hand: per movie a title + year and our own
 * scores (traits, themes, mood tags, a pitch, "dark" flag). This script looks
 * every movie up on TMDB and adds the facts: TMDB id, runtime, genres, poster,
 * Dutch age rating, original language and Dutch streaming services.
 *
 * Run it from the project folder (Node.js 18 or newer):
 *   node scripts/fetch-movies.js            uses saved TMDB answers where it can (fast)
 *   node scripts/fetch-movies.js --fresh    asks TMDB again (e.g. for new streaming info)
 *
 * It needs your TMDB "API Read Access Token" in a file called .env:
 *   TMDB_TOKEN=eyJhbGciOi...
 * .env is in .gitignore, so the token is never committed. The token is sent as the
 * header "Authorization: Bearer <token>" and nowhere else.
 *
 * The app itself never talks to TMDB, except to show poster images.
 */
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const LIST_FILE = path.join(ROOT, 'data', 'movielist.json');
const OUT_FILE = path.join(ROOT, 'data', 'movies.json');
const CACHE_DIR = path.join(__dirname, '.cache', 'tmdb');
const NOT_FOUND_FILE = path.join(__dirname, '.cache', 'movies-not-found.txt');
const API = 'https://api.themoviedb.org/3';
const POSTER = 'https://image.tmdb.org/t/p/w500';
const WAIT_MS = 60; // TMDB allows about 40 requests per second; we stay far below that
const SAVE_EVERY = 100;

// Dutch streaming services (TMDB provider id -> the name we show). Flatrate = included in a subscription.
const PROVIDERS = {
  8: 'Netflix', 175: 'Netflix', 119: 'Prime Video', 337: 'Disney+', 1899: 'HBO Max',
  72: 'Videoland', 71: 'Pathé Thuis', 1773: 'SkyShowtime', 350: 'Apple TV+',
};

// ---------- token from .env ----------
function readToken() {
  if (process.env.TMDB_TOKEN) return process.env.TMDB_TOKEN;
  const file = path.join(ROOT, '.env');
  if (!fs.existsSync(file)) return null;
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    const m = line.match(/^\s*TMDB_TOKEN\s*=\s*(.*?)\s*$/);
    if (m && m[1]) return m[1].replace(/^["']|["']$/g, '');
  }
  return null;
}
const TOKEN = readToken();

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const keyOf = (s) => s.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/&/g, 'and').replace(/[^a-z0-9]+/g, '');

/** GET from TMDB, with a file cache so a second run is quick. */
async function tmdb(endpoint, fresh) {
  const cacheFile = path.join(CACHE_DIR, endpoint.replace(/[^a-z0-9]+/gi, '_').slice(0, 180) + '.json');
  if (!fresh && fs.existsSync(cacheFile)) return JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
  for (let attempt = 1; attempt <= 4; attempt++) {
    await sleep(WAIT_MS);
    try {
      const res = await fetch(API + endpoint, { headers: { Authorization: `Bearer ${TOKEN}`, accept: 'application/json' } });
      if (res.status === 429) { await sleep(2000 * attempt); continue; }
      if (res.status === 401) throw new Error('TMDB says 401: the token in .env is missing or wrong.');
      if (!res.ok) throw new Error(`TMDB ${res.status} for ${endpoint}`);
      const data = await res.json();
      fs.mkdirSync(CACHE_DIR, { recursive: true });
      fs.writeFileSync(cacheFile, JSON.stringify(data));
      return data;
    } catch (err) {
      if (attempt === 4 || /401/.test(err.message)) throw err;
      await sleep(1000 * attempt);
    }
  }
  return null;
}

/** Find the TMDB id for a title + year: exact title in that year first, then a year either side. */
async function findMovie(entry, fresh) {
  const q = encodeURIComponent(entry.title);
  const tries = [
    `/search/movie?query=${q}&primary_release_year=${entry.year}&include_adult=false`,
    `/search/movie?query=${q}&year=${entry.year}&include_adult=false`,
    `/search/movie?query=${q}&include_adult=false`,
  ];
  for (const t of tries) {
    const data = await tmdb(t, fresh);
    const results = (data?.results || []).filter((r) => r.release_date);
    if (!results.length) continue;
    const year = (r) => Number(r.release_date.slice(0, 4));
    const near = results.filter((r) => Math.abs(year(r) - entry.year) <= 1);
    const exact = near.filter((r) => keyOf(r.title) === keyOf(entry.title) || keyOf(r.original_title) === keyOf(entry.title));
    const pick = (exact.length ? exact : near).sort((a, b) => (b.vote_count || 0) - (a.vote_count || 0))[0];
    if (pick) return pick.id;
  }
  return null;
}

/** Dutch age rating (Kijkwijzer): AL, 6, 9, 12, 14, 16 or 18. Prefers the cinema release. */
function ratingFor(details, country) {
  const r = (details.release_dates?.results || []).find((x) => x.iso_3166_1 === country);
  if (!r) return null;
  const list = r.release_dates.filter((d) => d.certification);
  const cinema = list.find((d) => d.type === 3) || list[0];
  return cinema ? cinema.certification.trim() : null;
}

function streamingNL(details) {
  const nl = details['watch/providers']?.results?.NL;
  const names = (nl?.flatrate || []).map((p) => PROVIDERS[p.provider_id]).filter(Boolean);
  // Pathé Thuis is a rental shop, not a subscription, so TMDB lists it under "rent".
  if ((nl?.rent || []).some((p) => p.provider_id === 71)) names.push('Pathé Thuis');
  return [...new Set(names)];
}

async function main() {
  const fresh = process.argv.includes('--fresh');
  if (!TOKEN) {
    console.error('No TMDB token found. Copy .env.example to .env and paste your "API Read Access Token" after TMDB_TOKEN=');
    process.exit(1);
  }
  const list = JSON.parse(fs.readFileSync(LIST_FILE, 'utf8')).movies;
  const movies = [];
  const notFound = [];
  const seen = new Set();

  for (const [i, entry] of list.entries()) {
    const id = entry.tmdbId || await findMovie(entry, fresh);
    if (!id) { notFound.push(`${entry.title} (${entry.year})`); continue; }
    if (seen.has(id)) { console.log(`  duplicate skipped: ${entry.title} (${entry.year})`); continue; }
    seen.add(id);
    const d = await tmdb(`/movie/${id}?append_to_response=release_dates,watch/providers&language=en-US`, fresh);
    if (!d) { notFound.push(`${entry.title} (${entry.year})`); continue; }
    // A pinned id (#12345 in the list) means we already checked it: keep our own title and year.
    const year = entry.tmdbId || !d.release_date ? entry.year : Number(d.release_date.slice(0, 4));
    // Dutch films keep their Dutch title ("Kruimeltje", not "Little Crumb").
    const title = entry.tmdbId ? entry.title : d.original_language === 'nl' ? d.original_title : d.title;
    if (Math.abs(year - entry.year) > 1) console.log(`  check: "${entry.title}" (${entry.year}) matched "${d.title}" (${year})`);
    movies.push({
      id: String(d.id),
      title,
      year,
      runtime: d.runtime || null,
      // We leave out "Romance": the app never shows romance.
      genres: (d.genres || []).map((g) => g.name).filter((g) => g !== 'Romance'),
      group: entry.group,
      posterUrl: d.poster_path ? POSTER + d.poster_path : '',
      ageNL: ratingFor(d, 'NL'),
      ageUS: ratingFor(d, 'US'),
      language: d.original_language,
      streaming: streamingNL(d),
      traits: entry.traits,
      themes: entry.themes || [],
      tags: entry.tags || [],
      pitch: entry.pitch || '',
      dark: Boolean(entry.dark),
    });
    if ((i + 1) % SAVE_EVERY === 0) {
      save(movies);
      console.log(`  ${i + 1}/${list.length} done, saved`);
    }
  }
  save(movies);
  fs.mkdirSync(path.dirname(NOT_FOUND_FILE), { recursive: true });
  fs.writeFileSync(NOT_FOUND_FILE, notFound.join('\n') + '\n');
  console.log(`\n${movies.length} movies saved to data/movies.json. Not found: ${notFound.length}` +
    (notFound.length ? ` (see scripts/.cache/movies-not-found.txt)\n  ${notFound.join('\n  ')}` : ''));
}

/** One movie per line: easy to read in a diff. */
function save(movies) {
  fs.writeFileSync(OUT_FILE, '[\n' + movies.map((m) => '  ' + JSON.stringify(m)).join(',\n') + '\n]\n');
}

main().catch((err) => { console.error(err.message); process.exit(1); });
