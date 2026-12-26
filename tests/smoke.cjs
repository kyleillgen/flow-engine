// Plays every game for a few seconds in a headless browser: it must load without errors, draw,
// keep animating, and survive presses (a held one too). Run with `npm run smoke`.
// Uses the full `puppeteer` package when installed (CI); otherwise `puppeteer-core` with the
// browser named in BROWSER, or Edge or Chrome where they usually live.
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
let puppeteer, full = true;
try { puppeteer = require("puppeteer"); } catch { puppeteer = require("puppeteer-core"); full = false; }
const guess = ["C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", "C:/Program Files/Google/Chrome/Application/chrome.exe", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge", "/usr/bin/google-chrome", "/usr/bin/chromium"].find((p) => fs.existsSync(p));
const executablePath = process.env.BROWSER || (full ? undefined : guess);
if (!full && !executablePath) {
  console.error("No browser found: set BROWSER to a Chrome or Edge executable, or npm install puppeteer");
  process.exit(1);
}

const ROOT = path.join(__dirname, "..");
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".woff2": "font/woff2", ".md": "text/markdown", ".png": "image/png", ".json": "application/json" };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const server = http.createServer((req, res) => {
  const file = path.join(ROOT, decodeURIComponent(new URL(req.url, "http://x").pathname));
  if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) return res.writeHead(404).end();
  res.writeHead(200, { "content-type": TYPES[path.extname(file)] || "application/octet-stream" });
  fs.createReadStream(file).pipe(res);
});

(async () => {
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const browser = await puppeteer.launch({ headless: true, executablePath, args: ["--mute-audio", "--no-sandbox"] });
  // Every game in games/ and in each cartridge's games/ folder. An argument narrows it: a
  // cartridge id (its cart.json games) or part of a file name, e.g. npm run smoke -- hunt
  const inDir = (d) => (fs.existsSync(path.join(ROOT, d)) ? fs.readdirSync(path.join(ROOT, d)).filter((f) => f.endsWith(".html")).map((f) => d + "/" + f) : []);
  let games = [...inDir("games"), ...fs.readdirSync(path.join(ROOT, "carts")).flatMap((c) => inDir(`carts/${c}/games`))];
  const only = process.argv[2];
  if (only) {
    const cart = path.join(ROOT, "carts", only, "cart.json");
    games = fs.existsSync(cart) ? JSON.parse(fs.readFileSync(cart, "utf8")).games.map((g) => g.file) : games.filter((g) => g.includes(only));
  }
  // Only shipped games promise the one-button controls (Word Rain uses letters).
  const shipped = new Set(fs.readdirSync(path.join(ROOT, "carts")).flatMap((id) => {
    const manifest = path.join(ROOT, "carts", id, "cart.json");
    return fs.existsSync(manifest) ? JSON.parse(fs.readFileSync(manifest, "utf8")).games.map((g) => g.file) : [];
  }));
  // Exercise the real HUD at dock widths, including the transition past the mini layout.
  async function checkPrompt(page, state, problems) {
    for (const width of [320, 361, 380, 400, 420, 601]) {
      await page.setViewport({ width, height: width === 320 ? 380 : 720, hasTouch: true });
      const failure = await page.evaluate(async (state) => {
        await document.fonts.ready;
        // Give the media query a frame to switch from a wide window to the dock.
        if (innerWidth === 320) await new Promise((resolve) => requestAnimationFrame(resolve));
        const label = document.querySelector("[data-label]");
        const text = label.textContent.toLowerCase();
        if (!text || (state === "Flow" && !/^(tap in time|warming up)$/.test(text))) return text;
        if (state === "takeover" && (!text.includes("auto") || !text.includes("tap"))) return text;
        if (state === "Fidget" && (!text.includes("tap") || !text.includes("hold"))) return text;
        for (const item of [label, document.querySelector("[data-pause]"), document.querySelector("[data-mute]")]) {
          const r = item.getBoundingClientRect();
          if (!item.clientWidth || item.scrollWidth > item.clientWidth + 1 || r.left < 0 || r.right > innerWidth + 1) return text;
        }
        return null;
      }, state);
      if (failure !== null) problems.push(`${width}px: missing or clipped ${state} prompt or controls (${failure})`);
    }
  }
  let failed = 0;
  for (const g of games) {
    const page = await browser.newPage();
    const errs = [];
    page.on("pageerror", (e) => errs.push(e.message));
    page.on("requestfailed", (r) => errs.push("failed to load " + r.url()));
    page.on("response", (r) => r.status() >= 400 && errs.push(`${r.status()} ${r.url()}`));
    // Start these two scenes wide. Docking mid-flight used to drop a plot or tree
    // that a pending target still referenced, stopping the animation loop.
    const wide = g === "games/bloom.html" || g === "games/roost.html";
    const size = wide ? { width: 1152, height: 480 } : { width: 400, height: 720 };
    await page.setViewport({ ...size, hasTouch: true });
    await page.goto(`${base}/${g}${shipped.has(g) ? "?test=1" : ""}`);
    await sleep(1200);
    const frame = () => page.evaluate(() => {
      const c = document.querySelector("canvas");
      if (!c) return null;
      return c.toDataURL().length + ":" + c.toDataURL().slice(-200);
    });
    const a = await frame();
    if (shipped.has(g)) await checkPrompt(page, "Flow", errs);
    if (wide) {
      await page.keyboard.press("Space");
      for (let i = 0; i < 3; i++) {
        await page.setViewport({ ...size, hasTouch: true });
        await sleep(900);
        await page.setViewport({ width: 320, height: 380, hasTouch: true });
        await page.touchscreen.tap(151, 206);
        await sleep(250);
      }
    }
    // Presses: taps, then a hold, then typing (for the typing game)
    for (let i = 0; i < 6; i++) { await page.keyboard.press("Space"); await sleep(250); }
    await page.keyboard.down("Space"); await sleep(700); await page.keyboard.up("Space");
    for (const k of "flowstate") { await page.keyboard.press(k); await sleep(60); }
    await sleep(800);
    const b = await frame();
    const problems = errs;
    if (!a) problems.push("no canvas");
    else if (a === b) problems.push("canvas stopped changing");
    // A completion cue yields to autoplay even in Fidget.
    // Either input must hand control back without becoming a cadence sample.
    if (shipped.has(g) && !problems.length) {
      if (await page.evaluate(() => window.flowEngine.style !== "fidget")) await page.keyboard.press("f");
      // Stay in Fidget past the Flow idle threshold, then switch back while active.
      await sleep(400);
      await page.keyboard.down("Space");
      const charged = await page.waitForFunction(() => document.querySelector("[data-label]").textContent === "Release", { timeout: 3500 }).catch(() => null);
      if (!charged) problems.push("a full Fidget hold never prompted release");
      await page.keyboard.up("Space");
      if (!await page.evaluate(() => document.querySelector("[data-label]").textContent.includes("hold"))) problems.push("release left a stale Fidget prompt");
      if (g === "games/hop.html") {
        // Shrink during the jump. A shadow computed from the old lift used to stop the canvas.
        await page.setViewport({ width: 280, height: 380, hasTouch: true });
        await sleep(480);
      }
      await page.keyboard.press("Space");
      await page.keyboard.press("f");
      await sleep(300);
      const manual = await page.evaluate(() => window.flowEngine.style === "flow" && !window.flowEngine.auto);
      if (!manual) problems.push("return from Fidget did not resume manual Flow");
      await page.keyboard.press("f");
      for (const input of ["Space", "touch"]) {
        if (problems.length) break;
        const taps = await page.evaluate(async () => {
          const eng = window.flowEngine;
          const cue = new Promise((resolve) => eng.on("signal", () => resolve(true)));
          window.postMessage({ type: "flow:build-done" }, location.origin);
          const seen = await Promise.race([cue, new Promise((r) => setTimeout(() => r(false), 1500))]);
          return seen && eng.auto ? eng.ctrl.tapTimes.slice() : null;
        });
        if (!taps) problems.push("completion did not start autopilot");
        else {
          if (input === "Space") await checkPrompt(page, "takeover", problems);
          if (input === "Space") await page.keyboard.press("Space");
          else await page.touchscreen.tap(200, 360);
          const ok = await page.evaluate((before) => {
            const eng = window.flowEngine;
            return eng.style === "fidget" && !eng.auto && JSON.stringify(eng.ctrl.tapTimes) === JSON.stringify(before);
          }, taps);
          if (!ok) problems.push(input + " did not restore Fidget with unchanged cadence");
          else if (input === "Space") await checkPrompt(page, "Fidget", problems);
        }
      }
    }
    console.log(`${problems.length ? "FAIL" : "ok  "} ${g}${problems.length ? "\n     " + problems.join("\n     ") : ""}`);
    if (problems.length) failed++;
    await page.close();
  }
  await browser.close();
  server.close();
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
