# Pitch deck source

`deck.html` is the source of [`../yada-pitch.pdf`](../yada-pitch.pdf): 11 slides of 1920×1080 px.
To rebuild the PDF, open it in Chromium and print it, or with Playwright:

```js
const { chromium } = require("playwright");
const b = await chromium.launch();
const p = await b.newPage({ viewport: { width: 1920, height: 1080 } });
await p.goto("file://" + require("path").resolve("docs/pitch/deck.html"));
await p.waitForLoadState("networkidle");
await p.pdf({ path: "docs/yada-pitch.pdf", width: "1920px", height: "1080px", printBackground: true });
await b.close();
```

Keep it in step with the README, `docs/business.md` and the site's pricing section.
