# SongTwin

A quiz for the group chat: answer 10 quick questions and get matched to your song twin.
Plain HTML, CSS and JavaScript. No framework, no build step. Hosted on GitHub Pages.

## Run it on your computer

The app loads its songs and questions from JSON files with `fetch()`. Browsers block
`fetch()` for pages opened straight from your disk (`file://...`) for security reasons,
so you need a tiny **local server**: a program that serves the folder at an address
like `http://localhost:8000`, the same way GitHub Pages will.

Open a terminal in this folder and run **one** of these:

```bash
# If you have Python 3 (Mac usually does)
python3 -m http.server 8000

# Or, if you have Node.js
npx serve -l 8000
```

Then open <http://localhost:8000> in your browser. Stop the server with `Ctrl + C`.

**Debug mode:** open <http://localhost:8000/?debug=1> to see a panel with your live
trait scores and the 5 closest songs.

## Files

| File | What it does |
| --- | --- |
| `index.html` | The page itself: all 4 screens (start, mode, question, result). |
| `style.css` | All the colours, fonts and the "sticker" look. |
| `app.js` | Switches screens, keeps score, finds your song twin, sharing, debug panel. |
| `share-card.js` | Draws your result as a 1080x1920 picture (story size) for the Share button. |
| `share-preview.png` | An example of that picture. |
| `data/questions.json` | The two quiz modes, 10 questions each, with the trait effects of every answer. |
| `data/songs.json` | The song catalog (1,656 songs) with trait scores, tags, the "why it's you" text, genre and release year. The app reads this. |
| `data/artists.json` | The 184 artists, each with a genre group. |
| `data/songlist.json` | Which songs we want per artist, with their scores, tags and "why" text. Written by hand. |
| `scripts/fetch-songs.js` | Looks up the songs from `songlist.json` on iTunes and adds them to `songs.json` (run by hand). |
| `scripts/check-balance.js` | Simulates thousands of players to check the scoring is fair. |

## Sharing

- **Share** makes a picture of your result (album cover, title, artist, tags, "Why it's you")
  and opens your phone's share menu with it. Computers that can't share files download the
  picture instead and show "Image saved".
- **Copy result link** copies a link like `?r=<songId>&m=today`. Whoever opens it sees that
  exact result card, marked "A friend's song twin", with a button to take the quiz themselves.
- The album covers come from Apple's server, which allows other websites to draw them
  (CORS), so they can go on the picture. If a cover ever fails, the picture uses a free image
  proxy (images.weserv.nl), and if that fails too, a coloured placeholder cover.

## How the scoring works

1. You start with 5 out of 10 on each trait: energy, happiness, social, nostalgia, drama.
   (Nostalgia: 0 = brand-new, fresh, of-the-moment; 10 = throwback, childhood, "remember when".)
2. Every answer nudges a few traits up or down (between -3 and +3). On each question you
   can pick 1 or 2 answers. With 2 answers, the app uses the **average** of their effects,
   so picking two never counts double. Traits stay between 0 and 10.
3. At the end, your traits are compared to every song. The "distance" is the sum of the
   differences per trait (this is called *Manhattan distance*). Smaller = more alike.
4. You get a random pick from the 3 closest songs, so retakes stay fun.

### Every song gets a fair chance

Popularity, release date and genre play no role in the matching: a deep cut has exactly
the same chance as a hit. To keep it that way, `check-balance.js` plays the quiz with tens
of thousands of random players and prints, per mode, how often each **genre** and each
**decade** wins compared to its share of the catalog (1.00 = exactly fair). Anything under
0.6 or over 1.4 is flagged.

After hand-scoring, the song scores were re-spread so they cover the same range as where
players end up, and songs that were stuck in a crowded spot were moved a step or two toward
a quieter one (at most 3 points per trait, the original songs at most 1). A song that was
rated more energetic than another stays more energetic; only the scale changed.

## Add or change artists

1. Add the artist to `data/artists.json` with a genre group. Spell the name exactly like
   Apple Music does. If they also released music under another name, list it:
   `{ "name": "George Michael", "genre": "pop", "also": ["Wham!"] }`.
2. Add their songs to `data/songlist.json`: a title, `traits` (energy, happiness, social,
   nostalgia, drama, each 0–10), three `tags` and a `why` text. Describe the vibe in your
   own words, never use lyrics. Only pick songs you know well enough to score honestly.
3. Run the fetch script (needs [Node.js](https://nodejs.org) 18 or newer):

   ```bash
   node scripts/fetch-songs.js
   ```

   Per artist it does **one** iTunes search (up to 200 results) and matches your titles.
   A title that isn't in those results gets one extra search of its own. It waits 3.5
   seconds between requests (Apple allows about 20 per minute), skips live versions,
   remixes, karaoke and sped up / slowed versions, and saves the iTunes genre and release
   year of every song. At the end it lists the titles it couldn't find. The answers from
   iTunes are saved in `scripts/.cache/`, so a second run is fast. `PER_ARTIST` at the top
   of the script sets the maximum songs per artist (30).
4. Songs already in `songs.json` are never removed or changed; the script only adds.
5. Run `node scripts/check-balance.js` to see if the new songs make the quiz lopsided.

> Behind a company or cloud proxy, Node's `fetch` may need `NODE_USE_ENV_PROXY=1` in
> front of the command. On a normal home computer you don't need this.
