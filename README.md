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
| `data/questions.json` | The two quiz modes, 10 questions each, with the trait effects of every answer. |
| `data/songs.json` | The song catalog with trait scores, tags and the "why it's you" text. |
| `data/artists.json` | The list of artists the song catalog is built from. |
| `scripts/fetch-songs.js` | Builds `songs.json` from the iTunes Search API (run once, by hand). |
| `scripts/check-balance.js` | Simulates thousands of players to check the scoring is fair. |

## How the scoring works

1. You start with 5 out of 10 on each trait: energy, happiness, social, nostalgia, drama.
   (Nostalgia: 0 = brand-new, fresh, of-the-moment; 10 = throwback, childhood, "remember when".)
2. Every answer nudges a few traits up or down (between -3 and +3). On each question you
   can pick 1 or 2 answers. With 2 answers, the app uses the **average** of their effects,
   so picking two never counts double. Traits stay between 0 and 10.
3. At the end, your traits are compared to every song. The "distance" is the sum of the
   differences per trait (this is called *Manhattan distance*). Smaller = more alike.
4. You get a random pick from the 3 closest songs, so retakes stay fun.

## Add or change artists

1. Edit `data/artists.json`. Spell each name exactly like Apple Music does
   (the script only keeps songs where the artist name matches).
2. Run the fetch script (needs [Node.js](https://nodejs.org) 18 or newer):

   ```bash
   node scripts/fetch-songs.js
   ```

   It asks iTunes for each artist, waits 3.5 seconds between requests (Apple allows
   about 20 per minute) and keeps the top 12 songs per artist. It skips duplicates,
   live versions, remixes, karaoke, instrumentals and sped up / slowed versions.
   Progress is saved after every artist in `scripts/.cache/`, so if it crashes, run it
   again and it picks up where it stopped. Use `--fresh` to start from zero.
3. Songs that were already in `songs.json` keep their scores. New songs get
   `"traits": null`; the app skips those until they're scored.
4. Give each new song `traits` (energy, happiness, social, nostalgia, drama, each 0–10),
   three `tags` and a `why` text. Describe the vibe in your own words, never use lyrics.
5. Run `node scripts/check-balance.js` to see if the new songs make the quiz lopsided.

> Behind a company or cloud proxy, Node's `fetch` may need `NODE_USE_ENV_PROXY=1` in
> front of the command. On a normal home computer you don't need this.
