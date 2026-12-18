# User Guide screenshots (mock data)

Tools used to make the screenshots in the **Part-time Request 2.0 – User Guide** deck
(https://claude.ai/artifact/6BsP5SwPWVyT4CTMzgtx5h). Mock data only; no real people or keys.

| File | What it does |
|---|---|
| `guide-seed.js` | Wipes the **local** test DB (`/tmp`, port 5499, db `ptr`) and fills it with demo stores, people, accounts (password `Demo12345`, PINs `111111`/`222222`), Sale Projects and tickets. Mock names: HRBP Trịnh Ngọc Giàu, TA Nguyễn Lan Chi, Project Team Phan Thanh Tùng. Sets the live store reasons (Bổ sung nhân sự …). |
| `capture.js` | Runs `guide-seed.js`, then drives the site at `http://localhost:8787/` (from `../mockserver.js`) with Playwright + Chrome and saves ~57 PNGs plus `marks.json` (element boxes used to place the numbered markers). Output folder: `$SHOTS` or `./shots`. At the end it switches the local store reasons back to the repo seed so `e2e.js` keeps passing. `node capture.js s0 h09` re-takes only shots whose names start with those prefixes. |
| `preview.js` | Renders deck slides to PNG for checking: `DECK=<folder with deck.json, deck.css, slides/> ASSETMAP=<json blob-id → png path> node preview.js <slide ids>`; flags slides whose content overflows. |

Steps: start Postgres + mock server as in `../README.md`, then `node capture.js`.
The deck itself is edited in Claude (Slides artifact); screenshots are uploaded as artifact assets and referenced as `/_blob/<id>`.
Playwright is loaded from `/opt/npm-tools/node_modules/playwright` and Chrome from `/usr/bin/google-chrome`; change those two paths on another machine.
