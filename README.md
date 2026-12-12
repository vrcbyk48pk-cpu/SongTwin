# SongTwin

A quiz for the group chat: answer 15 quick questions and get matched to your song twin.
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
| `data/questions.json` | The two quiz modes, 15 questions each, with the trait effects of every answer. |
| `data/songs.json` | The song catalog with trait scores, tags and the "why it's you" text. |
| `data/artists.json` | The list of artists the song catalog is built from. |
| `scripts/fetch-songs.js` | Builds `songs.json` from the iTunes Search API (run once, by hand). |
| `scripts/check-balance.js` | Simulates thousands of players to check the scoring is fair. |

## How the scoring works

1. You start with 5 out of 10 on each trait: energy, happiness, social, romance, drama.
2. Every answer nudges a few traits up or down (between -3 and +3). Traits stay between 0 and 10.
3. At the end, your traits are compared to every song. The "distance" is the sum of the
   differences per trait (this is called *Manhattan distance*). Smaller = more alike.
4. You get a random pick from the 3 closest songs, so retakes stay fun.
