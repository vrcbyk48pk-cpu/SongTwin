#!/usr/bin/env node
/*
 * fetch-songs.js
 * Looks up the songs from data/songlist.json on iTunes and ADDS them to data/songs.json.
 *
 * Run it from the project folder:   node scripts/fetch-songs.js
 * Ignore the saved iTunes answers:  node scripts/fetch-songs.js --fresh
 *
 * How it works:
 * - data/songlist.json says, per artist, which songs we want and their scores
 *   (traits, tags, "why"). We write that file by hand.
 * - For each artist we ask iTunes ONE question: "give me up to 200 songs by this artist".
 * - Every title from the song list is matched against that answer.
 *   If a title isn't there (big artists have more than 200 songs), we ask once more
 *   for that one title. Titles that still can't be found are reported at the end.
 * - An artist in artists.json can list other names it released music under, e.g.
 *   { "name": "George Michael", "genre": "pop", "also": ["Wham!"] }
 * - For every song we save the iTunes genre (primaryGenreName) and the release year.
 * - Songs already in songs.json are never removed or changed. The script only adds
 *   new songs, and fills in genre / releaseYear / group on old songs that don't have them yet.
 * - iTunes answers are saved in scripts/.cache/itunes/, so running it again is fast
 *   and doesn't ask Apple twice.
 *
 * Needs Node 18 or newer (for the built-in fetch).
 */
'use strict';

const fs = require('fs');
const path = require('path');

// ---- Settings ----
const PER_ARTIST = 30;          // at most this many songs per artist from the song list
const SEARCH_LIMIT = 200;       // how many results to ask iTunes for, per artist
const WAIT_MS = 3500;           // Apple allows roughly 20 requests per minute
const MAX_RETRIES = 3;
const COUNTRY = 'NL';

const ROOT = path.join(__dirname, '..');
const ARTISTS_FILE = path.join(ROOT, 'data', 'artists.json');
const SONGLIST_FILE = path.join(ROOT, 'data', 'songlist.json');
const SONGS_FILE = path.join(ROOT, 'data', 'songs.json');
const CACHE_DIR = path.join(__dirname, '.cache', 'itunes');
const NOT_FOUND_FILE = path.join(__dirname, '.cache', 'not-found.txt');

// Words that mean "this is not the normal studio version"
const SKIP_PATTERN = /\b(remix(es|ed)?|karaoke|instrumental version|sped[\s-]*up|slowed|nightcore|8d audio|demo)\b/i;
// "Live" only counts as a live recording in brackets, after a dash, or as "Live at/from/in..."
const LIVE_PATTERN = /([([]\s*live\b|-\s*live\b|\blive (at|from|in|on|session|version)\b|\(live\)|\blive$)/i;
// Albums we'd rather not use when the original album is also there
const COMPILATION_PATTERN = /\b(greatest hits|best of|the best|collection|essential|anthology|gold|hits|number ones|singles|ultimate|definitive)\b/i;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let lastRequest = 0;

/** Lowercase, remove accents and extra spaces, so "Måneskin " and "maneskin" compare equal. */
function normalize(text) {
  return String(text)
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/ø/gi, 'o')
    .replace(/[’‘`]/g, "'")
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

/** "Love Story (Taylor's Version)" and "Love Story" count as the same title. */
function titleKey(title) {
  return normalize(title)
    .replace(/\s*[([].*?[)\]]/g, '') // drop anything in brackets
    .replace(/\s+-\s+.*$/, '')       // drop " - Single Version", " - Remastered 2011" etc.
    .replace(/&/g, 'and')
    .replace(/[^a-z0-9 ]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Does iTunes' artistName include our artist?
 * "Queen", "Queen & David Bowie", "London Symphony Orchestra & John Williams" all count for their artist.
 */
function artistMatches(itunesName, wanted) {
  // dots don't matter: "Fred again.." = "Fred again", "R.E.M." = "REM"
  const a = normalize(itunesName).replace(/\./g, '');
  const w = normalize(wanted).replace(/\./g, '');
  if (a === w) return true;
  if ([' & ', ', ', ' feat', ' ft.', ' x ', ' and ', ' with ', ' / '].some((sep) => a.startsWith(w + sep))) return true;
  const parts = a.split(/\s*(?:,|&|\/|\bfeat\.?|\bft\.|\bwith\b|\band\b|\bx\b)\s*/).map((p) => p.trim());
  return parts.includes(w);
}

function isUnwanted(track, wantedTitle) {
  const title = track.trackName || '';
  const album = track.collectionName || '';
  // if our own title has the word (a song called "Live Forever"), don't throw it away
  const own = (re) => re.test(wantedTitle);
  return (!own(SKIP_PATTERN) && (SKIP_PATTERN.test(title) || SKIP_PATTERN.test(album))) ||
    (!own(LIVE_PATTERN) && (LIVE_PATTERN.test(title) || LIVE_PATTERN.test(album)));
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

/** Ask iTunes, but never more often than once every WAIT_MS. Answers are cached on disk. */
async function itunes(url, cacheName, fresh) {
  const cacheFile = path.join(CACHE_DIR, cacheName.replace(/[^a-z0-9._-]+/gi, '_').slice(0, 120) + '.json');
  if (!fresh) {
    const cached = loadJSON(cacheFile, null);
    if (cached) return cached;
  }
  for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
    const wait = lastRequest + WAIT_MS - Date.now();
    if (wait > 0) await sleep(wait);
    lastRequest = Date.now();
    try {
      const res = await fetch(url);
      if (res.ok) {
        const results = JSON.parse(await res.text()).results || [];
        saveJSON(cacheFile, results);
        return results;
      }
      console.warn(`  HTTP ${res.status} (attempt ${attempt})`);
    } catch (err) {
      console.warn(`  Network error: ${err.message} (attempt ${attempt})`);
    }
    await sleep(WAIT_MS * attempt * 2); // wait longer after each failure
  }
  throw new Error(`Gave up on ${url} after ${MAX_RETRIES} tries`);
}

const searchArtist = (name, fresh) => itunes(
  `https://itunes.apple.com/search?term=${encodeURIComponent(name)}&entity=song&attribute=artistTerm&country=${COUNTRY}&limit=${SEARCH_LIMIT}`,
  'artist-' + name, fresh);

const searchTitle = (name, title, fresh) => itunes(
  `https://itunes.apple.com/search?term=${encodeURIComponent(name + ' ' + title)}&entity=song&country=${COUNTRY}&limit=25`,
  'title-' + name + '-' + title, fresh);

/** Pick the best iTunes track for one title: exact title, original album, earliest release. */
/** Our artist is the credited artist, one of its other names ("also" in artists.json), or "feat." in the title. */
function byArtist(track, artist) {
  const names = [artist.name, ...(artist.also || [])];
  const feat = (track.trackName.match(/[([]\s*(?:feat\.?|ft\.|with)\s+([^)\]]+)[)\]]/i) || [])[1] || '';
  return names.some((n) => artistMatches(track.artistName, n) || (feat && artistMatches(feat, n)));
}

function findTrack(results, artist, title) {
  const key = titleKey(title);
  const candidates = results.filter((t) =>
    t.wrapperType === 'track' && t.kind === 'song' &&
    byArtist(t, artist) &&
    titleKey(t.trackName) === key &&
    !isUnwanted(t, title));
  if (!candidates.length) return null;
  const rank = (t) => [
    normalize(t.trackName) === normalize(title) ? 0 : 1,
    COMPILATION_PATTERN.test(t.collectionName || '') ? 1 : 0,
    t.releaseDate || '9999',
  ];
  candidates.sort((x, y) => {
    const a = rank(x), b = rank(y);
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
    return 0;
  });
  return candidates[0];
}

function toSong(t, entry, group) {
  return {
    id: String(t.trackId),
    title: t.trackName,
    artist: t.artistName,
    album: t.collectionName || '',
    artworkUrl: (t.artworkUrl100 || '').replace('100x100', '600x600'),
    appleMusicUrl: t.trackViewUrl || '',
    genre: t.primaryGenreName || '',
    releaseYear: t.releaseDate ? Number(t.releaseDate.slice(0, 4)) : null,
    group,
    traits: entry.traits,
    tags: entry.tags || [],
    themes: entry.themes || [],
    why: entry.why || '',
  };
}

/** Which artists.json artist does an old song belong to? (for the `group` field) */
function groupFor(song, artists) {
  const hit = artists.find((a) => artistMatches(song.artist, a.name));
  return hit ? hit.genre : null;
}

/** Old songs: add genre, releaseYear and group if missing. Nothing else is touched. */
async function fillMissingInfo(songs, artists, fresh) {
  const missing = songs.filter((s) => s.releaseYear === undefined || s.genre === undefined);
  for (let i = 0; i < missing.length; i += 150) {
    const chunk = missing.slice(i, i + 150);
    const ids = chunk.map((s) => s.id).join(',');
    const results = await itunes(`https://itunes.apple.com/lookup?id=${ids}&country=${COUNTRY}`, 'lookup-' + i + '-' + chunk[0].id, fresh);
    const byId = new Map(results.map((t) => [String(t.trackId), t]));
    for (const s of chunk) {
      const t = byId.get(s.id);
      s.genre = t?.primaryGenreName || '';
      s.releaseYear = t?.releaseDate ? Number(t.releaseDate.slice(0, 4)) : null;
    }
  }
  for (const s of songs) if (!s.group) s.group = groupFor(s, artists);
  if (missing.length) console.log(`Filled in genre / release year for ${missing.length} older songs.`);
}

async function main() {
  const fresh = process.argv.includes('--fresh');
  const artists = loadJSON(ARTISTS_FILE, null);
  if (!Array.isArray(artists)) throw new Error('data/artists.json is missing or not a list');
  const songlist = loadJSON(SONGLIST_FILE, null);
  if (!songlist || !songlist.artists) throw new Error('data/songlist.json is missing or has no "artists"');

  const songs = loadJSON(SONGS_FILE, []);
  await fillMissingInfo(songs, artists, fresh);
  saveJSON(SONGS_FILE, songs);

  const ids = new Set(songs.map((s) => s.id));
  const notFound = [];
  let added = 0;

  const todo = artists.filter((a) => songlist.artists[a.name]?.length);
  for (const [i, artist] of todo.entries()) {
    const wanted = songlist.artists[artist.name].slice(0, PER_ARTIST);
    // songs by this artist we already have, by title (so we never add the same song twice)
    const haveTitles = new Set(songs.filter((s) => artistMatches(s.artist, artist.name)).map((s) => titleKey(s.title)));
    const results = await searchArtist(artist.name, fresh);
    let found = 0, missed = 0;
    for (const entry of wanted) {
      if (haveTitles.has(titleKey(entry.title))) { found++; continue; }
      let track = findTrack(results, artist, entry.title);
      if (!track) track = findTrack(await searchTitle(artist.name, entry.title, fresh), artist, entry.title);
      for (const other of artist.also || []) {
        if (!track) track = findTrack(await searchTitle(other, entry.title, fresh), artist, entry.title);
      }
      if (!track) { missed++; notFound.push(`${artist.name} - ${entry.title}`); continue; }
      if (ids.has(String(track.trackId))) { found++; continue; }
      ids.add(String(track.trackId));
      haveTitles.add(titleKey(entry.title));
      songs.push(toSong(track, entry, artist.genre));
      found++; added++;
    }
    saveJSON(SONGS_FILE, songs); // save after every artist
    console.log(`[${i + 1}/${todo.length}] ${artist.name}: ${found}/${wanted.length} found${missed ? `, ${missed} not found` : ''}`);
  }

  fs.writeFileSync(NOT_FOUND_FILE, notFound.join('\n') + '\n');
  console.log(`\nAdded ${added} songs. songs.json now has ${songs.length} songs.`);
  if (notFound.length) {
    console.log(`\nNot found on iTunes (${notFound.length}), also saved in scripts/.cache/not-found.txt:`);
    for (const n of notFound) console.log('  ' + n);
  }
}

main().catch((err) => {
  console.error('\nStopped:', err.message);
  console.error('Everything found so far is saved. Run the script again to continue.');
  process.exit(1);
});
