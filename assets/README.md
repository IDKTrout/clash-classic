# Art for Clash Classic

Drop files in this folder with these names and the site picks them up. No code changes needed.

| File | Where it shows | Suggested size |
|---|---|---|
| `logo.png` | Top-left of every page | Wide, see-through background, no empty space around it, at least 120px tall |
| `events/` | Event cards and event pages | See-through background, no empty space around it, about 720px wide |
| `teams/` | Team cards, winners lists and player history | See-through background, about 480px wide |
| `share-home.jpg` | Picture shown when the clashclassic.com link is posted on Discord or social media | Made automatically from the home page picture. This copy is only a backup |
| `share.png` | Old link preview picture. Not used now, but links posted earlier may still show it | Leave as is |
| `favicon.png` | Browser tab icon | Square, 64x64 or larger, simple shapes |
| `splash.webp` | Big picture at the top of the home page | 2000x1310, with the logo in the picture. The top 110px of sky is trimmed off |
| `splash-small.webp` | The same picture for phones | 1000x655 |

Colours, fonts and other images are set in `theme.css` at the top of the site folder. Each line there has a comment saying what it changes.

After adding a new event or team picture, also list it in `art.js` in this folder so the site knows who it belongs to.
