#!/usr/bin/env node
/*
 * fetch-songs.js
 * Builds data/songs.json from the iTunes Search API.
 *
 * Run it from the project folder:   node scripts/fetch-songs.js
 * Start over (ignore saved progress): node scripts/fetch-songs.js --fresh
 *
 * - Reads the artists from data/artists.json
 * - Asks iTunes for each artist's songs (one request every 3.5 seconds)
 * - Throws away other artists, duplicates, live versions, remixes, etc.
 * - Keeps the top 12 per artist
 * - Saves progress after every artist in scripts/.cache/progress.json,
 *   so if it crashes you can just run it again and it continues.
 * - Keeps trait scores / tags / "why" texts that songs already have in songs.json.
 *
 * Needs Node 18 or newer (for the built-in fetch).
 */
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const ARTISTS_FILE = path.join(ROOT, 'data', 'artists.json');
const SONGS_FILE = path.join(ROOT, 'data', 'songs.json');
const CACHE_DIR = path.join(__dirname, '.cache');
const PROGRESS_FILE = path.join(CACHE_DIR, 'progress.json');

const PER_ARTIST = 12;
const WAIT_MS = 3500;          // Apple allows roughly 20 requests per minute
const MAX_RETRIES = 3;

// Words that mean "this is not the normal studio version"
const SKIP_PATTERN = /\b(remix(es|ed)?|karaoke|instrumental|sped[\s-]*up|slowed|nightcore|8d audio)\b/i;
// "Live" only counts as a live recording in brackets, after a dash, or as "Live at/from/in..."
// (so a song simply called "Live Forever" is kept)
const LIVE_PATTERN = /([([]\s*live\b|-\s*live\b|\blive (at|from|in|on|session|version)\b|\(live\)|\blive$)/i;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Lowercase, remove accents and extra spaces, so "Måneskin " and "maneskin" compare equal. */
function normalize(text) {
  return text
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Does iTunes' artistName belong to our artist?
 * Exact match, or our artist listed first with a featured artist after it
 * ("Drake & Future", "Calvin Harris, Dua Lipa", "Snelle feat. X").
 */
function artistMatches(itunesName, wanted) {
  const a = normalize(itunesName);
  const w = normalize(wanted);
  if (a === w) return true;
  return [' & ', ', ', ' feat', ' ft.', ' x ', ' and ', ' with '].some((sep) => a.startsWith(w + sep));
}

/** "Love Story (Taylor's Version)" and "Love Story" count as the same title. */
function titleKey(title) {
  return normalize(title)
    .replace(/\s*[([].*?[)\]]/g, '') // drop anything in brackets
    .replace(/\s+-\s+.*$/, '')       // drop " - Single Version" etc.
    .replace(/[^a-z0-9 ]/g, '')
    .trim();
}

function isUnwanted(track) {
  const title = track.trackName;
  const album = track.collectionName || '';
  return SKIP_PATTERN.test(title) || SKIP_PATTERN.test(album) ||
    LIVE_PATTERN.test(title) || LIVE_PATTERN.test(album);
}

async function searchArtist(name) {
  const url =
    'https://itunes.apple.com/search?term=' + encodeURIComponent(name) +
    '&entity=song&attribute=artistTerm&country=NL&limit=50';

  for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
    try {
      const res = await fetch(url);
      if (res.ok) {
        // iTunes sometimes sends stray whitespace, JSON.parse handles that fine
        const data = JSON.parse(await res.text());
        return data.results || [];
      }
      console.warn(`  HTTP ${res.status} for ${name} (attempt ${attempt})`);
    } catch (err) {
      console.warn(`  Network error for ${name}: ${err.message} (attempt ${attempt})`);
    }
    await sleep(WAIT_MS * attempt * 2); // wait longer after each failure
  }
  throw new Error(`Gave up on ${name} after ${MAX_RETRIES} tries`);
}

function pickSongs(results, artistName) {
  const seen = new Set();
  const picked = [];
  for (const t of results) {
    if (picked.length >= PER_ARTIST) break;
    if (t.wrapperType !== 'track' || t.kind !== 'song') continue;
    if (!artistMatches(t.artistName, artistName)) continue;
    if (isUnwanted(t)) continue;
    const key = titleKey(t.trackName);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    picked.push({
      id: String(t.trackId),
      title: t.trackName,
      artist: t.artistName,
      album: t.collectionName || '',
      artworkUrl: (t.artworkUrl100 || '').replace('100x100', '600x600'),
      appleMusicUrl: t.trackViewUrl || '',
    });
  }
  return picked;
}

function loadJSON(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}

function saveJSON(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  // write to a temp file first, then rename: a crash mid-write can't corrupt the file
  fs.writeFileSync(file + '.tmp', JSON.stringify(data, null, 2) + '\n');
  fs.renameSync(file + '.tmp', file);
}

async function main() {
  const fresh = process.argv.includes('--fresh');
  const artists = loadJSON(ARTISTS_FILE, null);
  if (!Array.isArray(artists)) throw new Error('data/artists.json is missing or not a list');

  const progress = fresh ? {} : loadJSON(PROGRESS_FILE, {});
  let requestsMade = 0;

  for (const [i, entry] of artists.entries()) {
    const name = typeof entry === 'string' ? entry : entry.name;
    const label = `[${i + 1}/${artists.length}] ${name}`;
    if (progress[name]) {
      console.log(`${label}: already done (${progress[name].length} songs)`);
      continue;
    }
    if (requestsMade > 0) await sleep(WAIT_MS);
    const results = await searchArtist(name);
    requestsMade++;
    const songs = pickSongs(results, name);
    progress[name] = songs;
    saveJSON(PROGRESS_FILE, progress); // save after every artist
    const warn = songs.length < PER_ARTIST ? '  <-- fewer than 12, check the spelling?' : '';
    console.log(`${label}: ${songs.length} songs${warn}`);
  }

  // Keep scores we already wrote for songs that are still in the list
  const existing = new Map(loadJSON(SONGS_FILE, []).map((s) => [s.id, s]));
  const all = [];
  const ids = new Set();
  for (const entry of artists) {
    const name = typeof entry === 'string' ? entry : entry.name;
    for (const song of progress[name] || []) {
      if (ids.has(song.id)) continue; // same track found under two artists
      ids.add(song.id);
      const old = existing.get(song.id);
      all.push({
        ...song,
        traits: old?.traits ?? null,
        tags: old?.tags ?? [],
        why: old?.why ?? '',
      });
    }
  }

  saveJSON(SONGS_FILE, all);
  const unscored = all.filter((s) => !s.traits).length;
  console.log(`\nSaved ${all.length} songs to data/songs.json (${unscored} still need scores).`);
}

main().catch((err) => {
  console.error('\nStopped:', err.message);
  console.error('Progress is saved. Run the script again to continue.');
  process.exit(1);
});
