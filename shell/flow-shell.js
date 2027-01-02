// Flow shell: everything a flow-engine game needs that isn't the game itself.
//
// It provides the header (streak, best, state, flow meter, track, voice, pause, mute), the
// attract-mode marquee, one-time tips, the pause card (doubles as settings on phones), the keys card, the
// standard keys, a phone keyboard for typing games, the canvas with DPR and resizing, the
// frame loop, pause, autopilot labels, tier and lock callouts, phrase celebrations,
// particles and the miss flash. A game supplies its rules and its look:
//
//   FlowShell.mount({
//     key: "myGame", title: "My Game", hint: "The one thing to do",  // attract marquee
//     input: "tap" | "type",                 // tap: Space/↑/pointer; type: letters
//     engine: { ... },                       // FlowEngine.create options
//     tierNames: [...4], colors: [...4],     // optional
//     onBeat(n, api)    spawn on the beat (api.eng.paceBeats() says how often)
//     onAction(api, e)  a tap (input "tap"): e = { x, y } or {} from a key
//     onRelease(api, heldSec, e)  optional: the tap's release (Space/↑ up, pointer up; Space in
//                       typing games). The standard: a tap is the rhythm, a hold then release is
//                       a trick shot that's just for fun (it never scores or costs). api.charge
//                       is 0..1 while held, and api.chargeOf(heldSec) gives the charge released.
//     onLetter(ch, api) a letter (input "type")
//     onKey(key, api)   any other key; return true if used
//     update(dt, api)   move things (api.eng.beatPos() for beat-locked motion)
//     autopilot(dt, api) play yourself while api.eng.auto (nothing scores)
//     draw(ctx, api, t) draw everything except particles and callouts
//   });
//
// api: eng, ctx, W, H, color(), tier, reduced, started, score(n, quality, handleSec),
//      miss(), callout(text, x, y, color, scale), burst(x, y, color, n, dir), cached(key, make)
// Load after flow-engine.js. Design and rules: docs/build-on-the-engine.md (in the flow-engine repo).
(() => {
  "use strict";
  if (window.FlowShell) return;

  // Layout only; the look comes from pinball-skin.js (load it before this file)
  const CSS = `
  * { box-sizing: border-box; -webkit-tap-highlight-color: transparent; }
  html, body { margin: 0; height: 100%; overflow: hidden; background: #140f0c; color: #f6e6c0; font-family: Inter, system-ui, sans-serif; }
  #fs-canvas { position: fixed; inset: 0; display: block; width: 100%; height: 100%; touch-action: none; }
  .fs button { font: inherit; }
  .fs-head { position: fixed; top: 0; left: 0; right: 0; z-index: 20; padding: 8px 8px; max-width: 42rem; margin: 0 auto; pointer-events: none; }
  .fs-score { display: flex; align-items: center; flex: none; }
  .fs-state { flex: 1; min-width: 0; max-width: 220px; }
  .fs-labelrow { display: flex; align-items: center; gap: 5px; min-width: 0; }
  .fs-labelrow .pb-label { min-width: 0; }
  .fs .pb-mult { flex: none; }
  .fs .pb-mult:not(.ready), .fs.compact-prompt .pb-mult, .fs.compact-prompt [data-intensity] { display: none; }
  .fs-controls { display: flex; gap: 5px; pointer-events: auto; }
  @media (max-width: 672px) { .fs-voice, .pb-best { display: none; } .fs-controls { gap: 4px; } }
  @media (max-width: 240px) { .fs-controls [data-style] { display: none; } } /* keep pause and mute on screen */
  .fs-over { position: fixed; inset: 0; z-index: 30; display: none; align-items: center; justify-content: center; padding: 16px; background: rgba(20,15,12,.72); }
  .fs-over.show { display: flex; }
  .fs-hint { position: fixed; bottom: 26px; left: 0; right: 0; z-index: 10; text-align: center; pointer-events: none; transition: opacity .7s; }
  /* Attract mode: the game plays itself under a marquee until the first input */
  .fs-marquee { position: fixed; left: 0; right: 0; top: 34%; z-index: 15; text-align: center; pointer-events: none; transition: opacity .6s, transform .6s cubic-bezier(.34,1.56,.64,1); }
  .fs-marquee.gone { opacity: 0; transform: translateY(-12px) scale(.96); }
  .fs-marquee-title { font-size: 44px !important; letter-spacing: .12em !important; margin: 0 0 14px !important; animation: fs-breathe 2.4s ease-in-out infinite; }
  .fs-marquee-rule { width: 28px; height: 2px; margin: -4px auto 14px; border-radius: 2px; background: #e8231f; }
  @keyframes fs-breathe { 50% { transform: scale(1.04); } }
  @media (prefers-reduced-motion: reduce) { .fs-marquee-title { animation: none; } }
  #fs-typer { position: fixed; left: 0; bottom: 0; width: 1px; height: 1px; opacity: 0; border: 0; padding: 0; font-size: 16px; }`;

  const Skin = window.PinballSkin;
  if (!Skin) throw new Error("flow-shell.js needs pinball-skin.js loaded first");
  const DEFAULT_COLORS = Skin.tiers;
  const kbd = (k) => `<span class="pb-kbd">${k}</span>`;

  function mount(g) {
    const typing = g.input === "type";
    const colors = g.colors || DEFAULT_COLORS;
    const tierNames = g.tierNames || ["Finding your rhythm", "Groove", "Deep", "Transcendent"];
    const actionKeys = typing ? [["a–z", "type"]] : [["Space", "play"]];
    const extraKeys = g.keys || [];

    Skin.install({ vignette: g.vignette }); // a game that bakes its own vignette passes vignette: false
    const style = document.createElement("style");
    style.textContent = CSS;
    document.head.appendChild(style);
    const root = document.createElement("div");
    root.className = "fs";
    root.innerHTML = `
      <canvas id="fs-canvas"></canvas>
      <header class="fs-head"><div class="pb-bar">
        <div class="fs-score" title="Score"><span class="pb-window" data-streak></span><span class="pb-best">high <b data-best>0</b></span></div>
        <div class="fs-state"><div class="fs-labelrow"><span class="pb-label" data-label role="status"></span><span class="pb-badge pb-mult" data-mult>1&times;</span></div><div class="pb-lights" data-lights></div></div>
        <div class="fs-controls">
          <button class="pb-btn" data-style title="Flow or fidget (${typing ? "\\" : "F"})"></button>
          <button class="pb-btn fs-voice" data-intensity title="Chill, normal or intense (\`)"></button>
          <button class="pb-btn fs-voice" data-track title="Switch track (Tab)"></button>
          <button class="pb-btn pb-icon" data-pause title="Pause (Esc)" aria-label="Pause"><svg viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="5" width="4" height="14" rx="1"/><rect x="14" y="5" width="4" height="14" rx="1"/></svg></button>
          <button class="pb-btn pb-icon" data-mute title="Mute (0)" aria-label="Mute"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M5.6 15H4a1 1 0 01-1-1v-4a1 1 0 011-1h1.6l4.7-4.7c.6-.6 1.7-.2 1.7.7v14c0 .9-1.1 1.3-1.7.7z"/><path data-waves d="M15.5 8.5a5 5 0 010 7M18.4 5.6a9 9 0 010 12.8"/><path data-cross d="M17 10l4 4m0-4l-4 4" style="display:none"/></svg></button>
        </div></div></header>
      <div class="fs-hint" data-hint style="opacity:0"><span class="pb-hint" data-hinttext></span></div>
      ${typing ? '<input id="fs-typer" type="text" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" aria-label="Type here">' : ""}
      <div class="fs-marquee" data-marquee>
        <div class="pb-title fs-marquee-title">${g.title}</div>
        <div class="fs-marquee-rule"></div>
        <span class="pb-hint">${g.hint || (typing ? "Start typing" : "Tap or Space in a steady rhythm")}</span>
      </div>
      <div class="fs-over" data-pausecard><div style="text-align:center">
        <div class="pb-paused">Paused</div>
        <div class="pb-sub">Tap or ${kbd("Esc")} to resume</div>
        <div style="display:flex;gap:10px;justify-content:center;margin-top:16px;flex-wrap:wrap">
          <button class="pb-btn" data-pintensity></button><button class="pb-btn" data-ptrack></button><button class="pb-btn" data-pvoice></button>
        </div>
        <div class="pb-sub" data-rank style="margin-top:14px"></div></div></div>
      <div class="fs-over" data-keyscard><div class="pb-card" style="max-width:20rem;transform:none">
        <div class="pb-kicker">Keys</div>
        <div class="pb-rows">
          ${actionKeys.concat(extraKeys).map(([k, d]) => `<div><span>${d}</span>${kbd(k)}</div>`).join("")}
          <div><span>Pause</span>${kbd("Esc")}</div>
          <div><span>Autopilot</span>${kbd("Enter")}</div>
          <div><span>Flow / fidget</span>${kbd(typing ? "\\" : "F")}</div>
          <div><span>Chill / normal / intense</span>${kbd("`")}</div>
          <div><span>Track / voice</span><span>${kbd("Tab")} ${kbd("Shift+Tab")}</span></div>
          <div><span>Volume / mute</span><span>${kbd("-")} ${kbd("=")} ${kbd("0")}</span></div>
          <div><span>Switch game (pocket)</span>${kbd("1")}&ndash;${kbd("4")}</div>
          <div><span>Audio offset</span><span>${kbd("[")} ${kbd("]")}</span></div>
        </div>
        <div class="pb-note">Stop for a few seconds and it plays itself, without scoring. Any input takes over again, and the next two misses are forgiven.</div>
      </div></div>`;
    document.body.appendChild(root);
    const q = (sel) => root.querySelector(sel);

    const eng = FlowEngine.create(Object.assign({ key: g.key }, g.engine || {}));
    window.flowTelemetry = () => eng.history();
    const canvas = q("#fs-canvas");
    const ctx = canvas.getContext("2d", { alpha: false });
    const typer = q("#fs-typer");
    const reduced = !!(window.matchMedia && matchMedia("(prefers-reduced-motion: reduce)").matches);

    let W = 0, H = 0, started = false, flash = 0, bulbFlash = 0;
    // Frame pacing: scheduled by time rather than by counting display ticks. Measured in the
    // pocket app, the browser's ticks weren't tied to any screen (about 180 a second), and a
    // tick-counting cap drew an uneven 48 on a 144 Hz screen; a deadline that advances by exactly
    // one frame keeps the average whatever the tick rate. The rate comes from the engine
    // (eng.frames, see createFrames), as in the space shell: 60 while someone plays, 30 while
    // the game plays itself, 10 after ten minutes untouched, stepped down by its governor under
    // load. No input for a minute: the music rests until the next press.
    // Pocket mode (the pocket app, or ?pocket=1) draws at 0.75x resolution, because the
    // browser's raster and compositing, not the game's code (~0.15 ms a frame), costs the most.
    const pocket = /[?&]pocket=1/.test(location.search) || !!window.NL_OS;
    const FIXED_FPS = +new URLSearchParams(location.search).get("fps") || 0;
    const REST_MS = (+new URLSearchParams(location.search).get("rest") || 60) * 1000;
    let lastInput = performance.now();
    let due = 0;
    let fpsFrames = 0;
    let fpsWork = 0; // ms spent drawing, to tell slow JS apart from a slow compositor
    let fpsSince = performance.now();
    const particles = [];
    const callouts = [];
    const rings = [];
    const cache = new Map();
    let phrase = 0, phraseClean = true;
    let hintTimer = 0;
    const store = (k, v) => {
      try {
        if (v === undefined) return localStorage.getItem(k);
        localStorage.setItem(k, String(v));
      } catch (e) {}
      return null;
    };

    // ---- Intensity: chosen, never imposed. Within a session nothing ramps on its own ----------
    const INTENSITIES = ["chill", "normal", "intense"];
    const POINT_SCALE = { chill: 0.75, normal: 1, intense: 1.5 };
    let intensity = INTENSITIES.includes(store(g.key + ".intensity")) ? store(g.key + ".intensity") : "normal";
    const basePace = Object.assign({}, eng.pacer.o);
    function applyIntensity() {
      // Chill gives every item more room; intense brings them closer together
      eng.pacer.o.slack = basePace.slack * { chill: 1.35, normal: 1, intense: 0.85 }[intensity];
      eng.pacer.o.minBeats = Math.max(1, basePace.minBeats + { chill: 1, normal: 0, intense: -1 }[intensity]);
      eng.pacer.o.startBeats = Math.max(eng.pacer.o.minBeats, basePace.startBeats + { chill: 1, normal: 0, intense: -1 }[intensity]);
    }
    applyIntensity();

    // ---- Score, multiplier, replay, high score, rank -------------------------------------------
    // The pinball loop on top of the flow: points with a combo multiplier, a replay score per
    // intensity that creeps up when you beat it (and eases down when it keeps beating you, like
    // a real table's auto-percentaging), a high score per intensity, and a lifetime rank shared
    // by every game that upgrades the ball's finish.
    const REPLAY_START = { chill: 8000, normal: 15000, intense: 25000 };
    const RANKS = [
      { at: 0, name: "Rookie", ball: ["#ffffff", "#c9c4bd", "#4a443e"], finish: "steel" },
      { at: 50000, name: "Flipper", ball: ["#fff6d8", "#d8b45a", "#5a4012"], finish: "brass" },
      { at: 200000, name: "Bumper", ball: ["#ffffff", "#a9c4e0", "#2b3a4e"], finish: "chrome" },
      { at: 600000, name: "Tilt Master", ball: ["#ffe6d4", "#d0784a", "#4a1e0c"], finish: "copper" },
      { at: 1500000, name: "Wizard", ball: ["#fffbe0", "#ffcc33", "#7a4a00"], finish: "gold" },
      { at: 4000000, name: "Legend", ball: ["#ffffff", "#9fe8ff", "#1a4a7a"], finish: "glass" }
    ];
    let points = 0;
    let combo = 0;
    let mult = 1;
    let lifetime = parseInt(store("flowEngine.lifetime") || "0", 10) || 0;
    const rankOf = (lp) => RANKS.filter((r) => lp >= r.at).pop();
    let rank = rankOf(lifetime);
    let hi = 0;
    let replay = 0;
    let runReplayAt = 0;
    let newHigh = false;
    let autoSince = 0;
    function loadTargets() {
      hi = parseInt(store(g.key + ".hi." + intensity) || "0", 10) || 0;
      replay = parseInt(store(g.key + ".replay." + intensity) || "0", 10) || REPLAY_START[intensity];
      runReplayAt = replay;
      newHigh = false;
    }
    loadTargets();

    // ---- Play style: Flow (the game, with score and stakes) or Fidget (a toy). The rules live in
    // the engine (eng.style, eng.press, eng.release, eng.fidgetIdle, eng.rev; see createStyle):
    // every press works (games check api.style in onAction), nothing scores or misses, presses
    // are an instrument, the tiers still climb, and going back to Flow is a gentle handover. The
    // shell shows it: rings and sparks on each press, the insert lights as a rev meter, and the
    // tier callouts.
    // Held longer than this, a press becomes a charge. A thumb on a space bar stays down far
    // longer than a finger on an arrow key (often 200-350 ms for an ordinary press), so this sits
    // above that: an ordinary press is always just a press.
    const HOLD_SEC = 0.45;
    let chase = 0;
    eng.on("tier", (t) => {
      api.callout(tierNames[t - 1], W / 2, H * 0.3, colors[t - 1], 1.2);
      api.ring(W / 2, H * 0.45, colors[t - 1], Math.min(W, H) * 0.45);
      bulbFlash = 1.2;
      eng.chime();
    });
    // Slow presses ring long with wide rings of light; fast mashing climbs the scale in short
    // staccato notes with sparks
    function fidgetPress(e) {
      if (!eng.press()) return;
      const rev = eng.rev;
      const at = e && e.x !== undefined ? { x: e.x, y: e.y } : g.fidgetPoint ? g.fidgetPoint(api) : { x: W / 2, y: H * 0.55 };
      if (rev < 0.35) api.ring(at.x, at.y, api.color(), 70 - 40 * rev);
      api.burst(at.x, at.y, rev > 0.5 ? "#ffc400" : api.color(), 2 + Math.round(rev * 6), -1);
      if (g.onFidget) g.onFidget(api, rev, at);
    }

    function toggleStyle() {
      const style = eng.toggleStyle();
      if (mode) endMode(false);
      api.callout(style, W / 2, 130, "#ffc400", 1);
      api.ring(W / 2, H * 0.5, style === "fidget" ? "#ffc400" : api.color(), Math.min(W, H) * 0.5);
      hud();
    }

    // ---- Table modes: a 20 s twist every 45-75 s of play, so it never settles into sameness ---
    const MODES = ["Double Score", "Hurry-Up", "Jackpot"].concat(g.modes || []);
    let mode = null;
    let modeLeft = 0;
    let modeClock = 0;
    let nextModeAt = 45 + Math.random() * 30;
    let lastMode = null;
    let hurry = 0;
    let hurryHits = 0;
    let pot = 0;
    let potLost = false;


    const api = {
      eng,
      ctx,
      reduced,
      get W() { return W; },
      get H() { return H; },
      get started() { return started; },
      get tier() { return eng.tier; },
      color: () => colors[eng.tier - 1],
      get intensity() { return intensity; },
      get style() { return eng.style; }, // "flow" or "fidget"
      get held() { return downAt ? (performance.now() - downAt) / 1000 : 0; }, // seconds the tap is held down
      chargeOf: (held) => Math.max(0, Math.min(1, (held - HOLD_SEC) / 0.7)),
      get charge() { return api.chargeOf(api.held); }, // 0 for a tap; fills over 0.7 s after the hold starts
      get rev() { return eng.rev; }, // Fidget: 0 calm .. 1 mashing flat out
      // Pick a value by intensity: api.pick({ chill: 13, normal: 10, intense: 8 })
      pick: (o) => (o[intensity] !== undefined ? o[intensity] : o.normal),
      get mode() { return mode; }, // the table mode running now ("Double Score", a game's own...)
      get points() { return points; },
      ballStops: () => rank.ball, // the ball's finish, upgraded by lifetime rank
      get rankKey() { return rank.finish; },
      // Award points directly (a star collected, a bonus); they ride the multiplier too
      bonus(n, label, x, y) {
        if (eng.auto || !started) return;
        if (eng.style !== "fidget") addPoints(n); // Fidget: the moment, not the points
        if (label) api.callout(label, x === undefined ? W / 2 : x, y === undefined ? H * 0.38 : y, "#ffc400", 0.9);
      },
      // Things the player did well. quality "PERFECT" | "CLEAN" | "GRAZE" plays a harmony;
      // handleSec feeds the pacer. Ignored during autopilot (the engine enforces it).
      score(n = 1, quality = "CLEAN", handleSec) {
        const prev = eng.tier;
        if (eng.auto || !started || eng.style === "fidget") return false;
        eng.score(n, quality, handleSec);
        // Points: 100 a hit, doubled for perfect, times the combo multiplier
        combo += n;
        const m = Math.min(5, 1 + Math.floor(combo / 10));
        if (m > mult) api.callout(m + "\u00d7", W / 2, H * 0.42, "#ffc400", 1.1);
        mult = m;
        addPoints(n * 100 * (quality === "PERFECT" ? 2 : quality === "GRAZE" ? 0.5 : 1));
        if (mode === "Hurry-Up" && ++hurryHits >= 5) {
          addPoints(hurry, true);
          api.callout("Hurry-Up " + Math.round(hurry).toLocaleString(), W / 2, H * 0.3, "#ffc400", 1.15);
          endMode(true);
        }
        if (mode === "Jackpot" && quality === "PERFECT") pot += 1500;
        if (eng.tier > prev && eng.milestones) {
          api.callout(tierNames[eng.tier - 1], W / 2, H * 0.3, api.color(), 1.2);
          bulbFlash = 1.2;
        }
        // Celebrate at phrase boundaries, not every action (research brief)
        if (++phrase >= (g.phrase || 8)) {
          if (phraseClean) {
            eng.chime();
            bulbFlash = 0.8; // the whole bulb row blinks, like a pinball bonus
            api.ring(W / 2, H * 0.45, api.color(), Math.min(W, H) * 0.35);
            if (g.onPhrase) g.onPhrase(api);
          }
          phrase = 0;
          phraseClean = true;
        }
        hud();
        return true;
      },
      // Something got past the player. Steps the streak down by a quarter; never during
      // autopilot, and the two after taking control back are forgiven.
      miss() {
        if (!started || eng.style === "fidget") return false;
        const counted = eng.clip();
        if (counted) {
          // Steps the multiplier down one level, the way the engine steps the streak down a
          // quarter: never a wipe, and a Jackpot already built is never taken away, so there's
          // no streak to protect (research brief: milestones must not create that pressure)
          combo = Math.max(0, combo - 10);
          mult = Math.min(5, 1 + Math.floor(combo / 10));
          phraseClean = false;
          if (!reduced) flash = 0.08; // a faint warm wash, not a red alarm
        }
        hud();
        return counted;
      },
      // A tip shown once ever (per id), in context, then never again: discovery over manuals
      hint(id, text) {
        if (!started || eng.style === "fidget") return; // tips are for Flow play, not the demo or a fidget
        const key = g.key + ".hint." + id;
        try {
          if (localStorage.getItem(key)) return;
          localStorage.setItem(key, "1");
        } catch (e) {}
        q("[data-hinttext]").innerHTML = text;
        q("[data-hint]").style.opacity = "1";
        clearTimeout(hintTimer);
        hintTimer = setTimeout(hideHint, 4500);
      },
      callout(text, x, y, color = "#f6e6c0", scale = 1) {
        callouts.push({ text, x, y, vy: -0.55, a: 1, color, scale });
      },
      // dir -1 floats up, 1 falls with gravity. Sizes vary and fade on a curve, not a line.
      burst(x, y, color, n = 6, dir = -1) {
        if (reduced) n = Math.ceil(n / 2);
        for (let i = 0; i < n && particles.length < 160; i++) {
          const a = Math.random() * Math.PI * 2;
          const v = 40 + Math.random() * 90;
          particles.push({ x, y, vx: Math.cos(a) * v, vy: dir > 0 ? 60 + Math.random() * 120 : Math.sin(a) * v - 50, g: dir > 0 ? 260 : 90, a: 1, s: 2 + Math.random() * 2.5, color });
        }
      },
      // An expanding ring of light that eases out: the "perfect" moment, or a phrase bonus
      ring(x, y, color, size = 44) {
        if (rings.length < 12) rings.push({ x, y, color, size, t: 0 });
      },
      // Build a gradient (or anything costly) once per key instead of every frame
      cached(key, make) {
        if (!cache.has(key)) cache.set(key, make());
        return cache.get(key);
      }
    };

    function addPoints(n, raw) {
      const add = Math.round(raw ? n : n * mult * POINT_SCALE[intensity] * (mode === "Double Score" ? 2 : 1));
      points += add;
      lifetime += add;
      if (points > hi) {
        if (!newHigh && hi > 0) {
          newHigh = true;
          api.callout("New high score!", W / 2, H * 0.34, "#ffc400", 1.1);
          eng.chime();
        }
        hi = points;
        store(g.key + ".hi." + intensity, hi);
      }
      // REPLAY: like the knocker on a real table. The saved target creeps up 15% for future runs;
      // within this run the next replay needs ~60% more, so they stay rare enough to mean something
      if (points >= runReplayAt) {
        api.callout("REPLAY!", W / 2, H * 0.3, "#e8231f", 1.5);
        api.ring(W / 2, H * 0.45, "#e8231f", Math.min(W, H) * 0.45);
        bulbFlash = 2;
        eng.chime();
        if (points >= replay) {
          replay = Math.round((replay * 1.15) / 500) * 500;
          store(g.key + ".replay." + intensity, replay);
        }
        runReplayAt = Math.round((points * 1.6) / 500) * 500;
      }
      const r = rankOf(lifetime);
      if (r !== rank) {
        rank = r;
        cache.clear(); // ball gradients are cached; the new finish needs a redraw
        api.callout(rank.name + " \u00b7 " + rank.finish + " ball", W / 2, H * 0.26, "#ffc400", 1.1);
        eng.chime();
      }
      saveLifetime();
    }
    let lifetimeSaved = 0;
    function saveLifetime(force) {
      if (!force && performance.now() - lifetimeSaved < 4000) return;
      lifetimeSaved = performance.now();
      store("flowEngine.lifetime", lifetime);
    }
    window.addEventListener("pagehide", () => saveLifetime(true));

    function setIntensity(next) {
      intensity = next;
      store(g.key + ".intensity", intensity);
      applyIntensity();
      points = 0;
      loadTargets();
      combo = 0;
      mult = 1;
      api.callout(intensity, W / 2, 130, "#ffc400", 1);
      hud();
    }

    function startMode() {
      const pool = eng.style === "fidget" ? g.modes || [] : MODES;
      const choices = pool.length > 1 ? pool.filter((m) => m !== lastMode) : pool;
      if (!choices.length) {
        modeClock = 0;
        return;
      }
      mode = choices[Math.floor(Math.random() * choices.length)];
      lastMode = mode;
      modeLeft = 20;
      hurry = 10000 * POINT_SCALE[intensity];
      hurryHits = 0;
      pot = 0;
      potLost = false;
      api.callout(mode + "!", W / 2, H * 0.3, "#ffc400", 1.3);
      api.ring(W / 2, H * 0.45, api.color(), Math.min(W, H) * 0.4);
      bulbFlash = 1.4;
      eng.chime();
      if (g.onMode) g.onMode(mode, api);
    }
    function endMode(collected) {
      if (mode === "Jackpot" && pot > 0 && !potLost) {
        addPoints(pot, true);
        api.callout("Jackpot " + pot.toLocaleString(), W / 2, H * 0.3, "#ffc400", 1.3);
        bulbFlash = 1.6;
        eng.chime();
      }
      if (g.onMode) g.onMode(null, api);
      mode = null;
      modeClock = 0;
      nextModeAt = 45 + Math.random() * 30;
    }
    function tickModes(dt) {
      if (!started || eng.paused) return;
      if (eng.auto) {
        autoSince += dt;
        // Back after a long break: a fresh run (scores reset, high scores and rank stay)
        if (autoSince > 300 && points > 0) {
          if (points < replay * 0.5) replay = Math.max(Math.round(REPLAY_START[intensity] * 0.6), Math.round((replay * 0.97) / 500) * 500);
          store(g.key + ".replay." + intensity, replay);
          points = 0;
          combo = 0;
          mult = 1;
          newHigh = false;
          runReplayAt = replay;
        }
        return;
      }
      autoSince = 0;
      if (mode) {
        modeLeft -= dt;
        if (mode === "Hurry-Up") hurry = Math.max(2000 * POINT_SCALE[intensity], hurry - (8000 * POINT_SCALE[intensity] * dt) / 20);
        if (modeLeft <= 0) endMode(false);
      } else if ((modeClock += dt) >= nextModeAt) startMode();
    }

    function resize() {
      const vv = window.visualViewport;
      W = window.innerWidth;
      H = vv ? Math.round(vv.height) : window.innerHeight; // stays above a phone keyboard
      const dpr = pocket ? 0.75 : Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = W * dpr;
      canvas.height = H * dpr;
      canvas.style.height = H + "px";
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      cache.clear();
      if (g.resize) g.resize(api);
    }

    function start() {
      if (started) return;
      started = true;
      eng.start();
      q("[data-marquee]").classList.add("gone");
      if (g.start) g.start(api);
      hud();
    }
    function hideHint() {
      q("[data-hint]").style.opacity = "0";
    }

    eng.on("beat", (n) => {
      if (!eng.paused && g.onBeat) g.onBeat(n, api); // attract mode spawns too
    });
    eng.on("lock", () => api.callout("In sync", W / 2, H * 0.3, "#ffc400", 1.05));
    eng.on("auto", () => {
      hud();
      reportSession();
    });
    eng.on("manual", hud);
    eng.on("pause", hud);
    // "Claude is done", "Build done": the cue to switch back; the bulbs blink with it
    eng.on("signal", (label) => {
      lastInput = performance.now(); // the music comes back for the cue; let it play a while
      api.callout(label, W / 2, H * 0.3, "#ffc400", 1.1);
      bulbFlash = 1.6;
      hud();
    });

    const charged = () => started && !eng.paused && !eng.auto && eng.style === "fidget" && api.charge >= 1;
    let showingRelease = false;
    const narrow = window.matchMedia("(max-width: 672px)");
    narrow.addEventListener("change", hud);
    function hud() {
      Skin.score(q("[data-streak]"), points, 6);
      q("[data-best]").textContent = hi.toLocaleString();
      q("[data-mult]").innerHTML = mult + "&times;";
      q("[data-mult]").classList.toggle("ready", mult > 1);
      q("[data-intensity]").textContent = q("[data-pintensity]").textContent = intensity;
      q("[data-style]").textContent = eng.style;
      q("[data-style]").classList.toggle("on", eng.style === "fidget");
      const nextRank = RANKS[RANKS.indexOf(rank) + 1];
      q("[data-rank]").textContent = rank.name + " \u00b7 " + rank.finish + " ball \u00b7 " + lifetime.toLocaleString() + " lifetime" + (nextRank ? " \u00b7 " + nextRank.name + " at " + nextRank.at.toLocaleString() : "");
      Skin.lights(q("[data-lights]"), eng.style === "fidget" ? eng.rev * 100 : eng.flowIndex * 100, eng.style === "fidget" && eng.rev > 0.6 ? "#ffc400" : api.color());
      let label = eng.tier === 1 ? (eng.locked ? "In sync" : tierNames[0]) : tierNames[eng.tier - 1];
      let c = api.color();
      if (mode && started && !eng.auto) {
        label = mode + " " + Math.ceil(modeLeft) + "s" + (mode === "Hurry-Up" ? " \u00b7 " + Math.round(hurry).toLocaleString() + " \u00b7 " + Math.max(0, 5 - hurryHits) + " to go" : mode === "Jackpot" ? " \u00b7 " + pot.toLocaleString() : "");
        c = "#ffc400";
      }
      if (eng.style === "fidget" && started) [label, c] = ["Press \u00b7 mash \u00b7 hold", "#ffc400"];
      if (eng.paused) [label, c] = ["Paused", "#f6e6c0"];
      else if (eng.auto && started) [label, c] = [g.autoLabel || "Autopilot · " + (typing ? "type" : "tap") + " to take over", "#ffc400"];
      showingRelease = charged();
      if (showingRelease) label = "Release";
      const status = q("[data-label]");
      const prompt = started && !eng.paused && (eng.auto || eng.style === "fidget");
      const compact = narrow.matches && prompt && !typing && !g.autoLabel;
      root.classList.toggle("compact-prompt", compact);
      let text = label;
      if (compact && !showingRelease) text = eng.auto ? "Auto · Tap" : "Tap or hold";
      if (narrow.matches && (label === "Finding your rhythm" || label === "Finding your tempo")) text = typing ? "Type" : "Tap in time";
      if (status.textContent !== text) status.textContent = text;
      if (status.title !== label) {
        status.title = label;
        status.setAttribute("aria-label", label);
      }
      status.style.color = c;
      q("[data-track]").textContent = q("[data-ptrack]").textContent = eng.trackName;
      q("[data-pvoice]").textContent = eng.voiceName;
      q("[data-waves]").style.display = eng.muted ? "none" : "";
      q("[data-cross]").style.display = eng.muted ? "" : "none";
    }
    setInterval(() => !eng.paused && hud(), 250);
    setInterval(() => eng.style === "fidget" && !eng.paused && Skin.lights(q("[data-lights]"), eng.rev * 100, eng.rev > 0.6 ? "#ffc400" : api.color()), 60);

    // Session numbers go to a host page (the pocket app logs them for tuning), every 20 s
    // of play and whenever autopilot takes over
    function reportSession() {
      if (!started || window.parent === window || eng.style === "fidget") return;
      window.parent.postMessage({ type: "flow:session", session: Object.assign(eng.telemetry(), { points, high: hi, intensity, rank: rank.name }) }, "*");
    }
    setInterval(() => started && !eng.auto && !eng.paused && reportSession(), 20000);
    window.addEventListener("pagehide", reportSession);

    function setPaused(on) {
      if (!started) return;
      eng.pause(on);
      q("[data-pausecard]").classList.toggle("show", on);
      hud();
    }
    const keysShown = () => q("[data-keyscard]").classList.contains("show");
    const press = (sel, fn) =>
      q(sel).addEventListener("pointerdown", (e) => {
        e.stopPropagation();
        e.preventDefault();
        fn();
        hud();
      });
    const note = (text, color) => api.callout(text, W / 2, 130, color || "#f6e6c0", 0.95);
    const cycleIntensity = () => setIntensity(INTENSITIES[(INTENSITIES.indexOf(intensity) + 1) % INTENSITIES.length]);
    press("[data-intensity]", cycleIntensity);
    press("[data-style]", toggleStyle);
    press("[data-pintensity]", cycleIntensity);
    press("[data-track]", () => note(eng.cycleTrack().toLowerCase(), "#ffc400"));
    press("[data-ptrack]", () => eng.cycleTrack());
    press("[data-pvoice]", () => eng.cycleVoice());
    press("[data-pause]", () => setPaused(!eng.paused));
    press("[data-mute]", () => eng.toggleMute());
    q("[data-pausecard]").addEventListener("pointerdown", () => setPaused(false));
    q("[data-keyscard]").addEventListener("pointerdown", () => q("[data-keyscard]").classList.remove("show"));

    let downAt = 0;
    function release(e) {
      if (!downAt) return;
      const held = (performance.now() - downAt) / 1000;
      downAt = 0;
      eng.release(held);
      if (showingRelease) hud();
      if (!started || eng.paused) return;
      if (g.onRelease) g.onRelease(api, held, e || {});
    }
    function action(e) {
      downAt = lastInput = performance.now();
      eng.rest(false);
      wake();
      if (!started) start();
      if (eng.paused) return setPaused(false);
      fidgetPress(e);
      if (g.onAction) g.onAction(api, e || {});
    }
    function letter(ch) {
      lastInput = performance.now();
      eng.rest(false);
      wake();
      if (!started) start();
      if (eng.paused) return;
      fidgetPress();
      if (g.onLetter) g.onLetter(ch, api);
    }

    canvas.addEventListener("pointerdown", (e) => {
      e.preventDefault();
      if (typing) {
        typer.focus();
        if (!started) start();
      } else action({ x: e.clientX, y: e.clientY });
    });
    if (!typing) {
      window.addEventListener("pointerup", (e) => release({ x: e.clientX, y: e.clientY }));
      window.addEventListener("pointercancel", () => release({}));
    }
    const onKeyUp = (e) => (e.code === "Space" || (!typing && e.code === "ArrowUp")) && release({});
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", () => release({}));

    function onKeyDown(e) {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (keysShown() && e.key !== "?") {
        q("[data-keyscard]").classList.remove("show");
        if (e.key === "Escape") return;
      }
      if (typing && e.code === "Space") {
        // Typing games: Space is the hold (letters are the taps)
        e.preventDefault();
        if (!e.repeat && started && !eng.paused) downAt = performance.now();
        return;
      }
      if (typing && e.key.length === 1 && /[a-z]/i.test(e.key)) {
        e.preventDefault();
        if (!e.repeat) letter(e.key.toLowerCase());
        return;
      }
      if (!typing && (e.code === "Space" || e.code === "ArrowUp")) {
        e.preventDefault();
        if (!e.repeat) action({});
        return;
      }
      if (e.repeat) return;
      if (e.key === "Escape") setPaused(!eng.paused);
      else if (e.key === "Enter" && started) eng.setAuto(!eng.auto);
      else if (e.key === "Tab") {
        e.preventDefault();
        note((e.shiftKey ? eng.cycleVoice() : eng.cycleTrack()).toLowerCase(), e.shiftKey ? "#ff1f8a" : "#ffc400");
      } else if (e.key === "-") note(`Volume ${Math.round(eng.changeVolume(-0.1) * 100)}%`);
      else if (e.key === "=" || e.key === "+") note(`Volume ${Math.round(eng.changeVolume(0.1) * 100)}%`);
      else if (e.key === "0") eng.toggleMute();
      else if (/^[1-9]$/.test(e.key) && window.parent !== window) window.parent.postMessage({ type: "flow:game", n: +e.key }, "*"); // a host (the pocket) switches games
      else if (e.key === "[" || e.key === "]") {
        const ms = eng.adjustOffset(e.key === "[" ? -10 : 10);
        note(`Audio offset ${ms > 0 ? "+" : ""}${ms} ms`);
      } else if (e.key === "?") q("[data-keyscard]").classList.toggle("show");
      else if (e.key === "`") cycleIntensity();
      else if (e.key === "\\" || (!typing && (e.key === "f" || e.key === "F"))) toggleStyle(); // F too, except where letters are typing
      else if (g.onKey && !eng.paused && g.onKey(e.key, api)) {
        // A game's own keys start the game too, like Space or a tap
        e.preventDefault();
        fidgetPress();
        if (!started) start();
      }
      else return;
      hud();
    }
    window.addEventListener("keydown", onKeyDown);
    // A host page (the pocket) passes on keys pressed while it, not the game, has the keyboard,
    // so a click on its toolbar never leaves the game deaf
    window.addEventListener("message", (m) => {
      const d = m.data;
      if (!d || d.type !== "flow:key" || typeof d.code !== "string") return;
      const e = { key: String(d.key || ""), code: d.code, repeat: !!d.repeat, ctrlKey: false, metaKey: false, altKey: false, shiftKey: !!d.shiftKey, preventDefault() {} };
      if (d.down) onKeyDown(e);
      else onKeyUp(e);
    });
    if (typer) {
      // Phone keyboards deliver text through the input, not reliable keydowns
      typer.addEventListener("input", () => {
        const v = typer.value;
        typer.value = "";
        for (const ch of v.toLowerCase()) if (ch >= "a" && ch <= "z") letter(ch);
      });
      typer.addEventListener("keydown", (e) => {
        if (e.key.length === 1) e.preventDefault(); // the window handler already took it
      });
    }

    const playing = () => started && !eng.auto && !eng.paused && (downAt || performance.now() - lastInput < 6000);
    const frameState = () => (playing() ? "play" : performance.now() - lastInput > eng.frames.o.restSec * 1000 ? "rest" : "auto");
    const frameRate = () => FIXED_FPS || eng.frames.want(frameState());
    // Between frames the page sleeps on a timer rather than asking for every vsync, so a slow
    // frame rate really is cheap. A press wakes it at once.
    let sleeper = 0;
    function nextFrame() {
      const wait = due - performance.now() - 6;
      if (wait > 4) sleeper = setTimeout(() => ((sleeper = 0), requestAnimationFrame(frame)), wait);
      else requestAnimationFrame(frame);
    }
    function wake() {
      if (!sleeper) return;
      clearTimeout(sleeper);
      sleeper = 0;
      due = 0;
      requestAnimationFrame(frame);
    }
    let last = performance.now();
    function frame(now) {
      if (now < due - 1) return requestAnimationFrame(frame);
      due = Math.max(due + 1000 / frameRate(), now); // never bank more than one late frame
      const frameStart = performance.now();
      const gap = (now - last) / 1000;
      const dt = Math.min(0.05, Math.max(0.001, gap));
      if (started && !downAt) eng.rest(performance.now() - lastInput > REST_MS);
      last = now;
      eng.update(dt);
      // Show the release cue on the frame the ring fills, between the regular HUD updates.
      if (downAt && !showingRelease && charged()) hud();
      if (!eng.paused) {
        const fidgetIdle = eng.fidgetIdle(!!downAt);
        if ((!started || eng.auto || fidgetIdle) && g.autopilot) g.autopilot(dt, api); // attract, autopilot, or Fidget filling in
        tickModes(dt);
        if (g.update) g.update(dt, api);
        flash = Math.max(0, flash - dt * 1.4);
        bulbFlash = Math.max(0, bulbFlash - dt);
        chase += (dt / eng.beatSec) * 2 * (1 + (eng.style === "fidget" ? eng.rev * 3 : 0)); // bulbs chase faster as you rev
        const drag = Math.pow(0.12, dt); // particles slow as they spread, then hang and fade
        for (let i = particles.length - 1; i >= 0; i--) {
          const p = particles[i];
          p.vx *= drag;
          p.vy = p.vy * drag + p.g * dt;
          p.x += p.vx * dt;
          p.y += p.vy * dt;
          p.a -= dt * 1.4;
          if (p.a <= 0) particles.splice(i, 1);
        }
        for (let i = rings.length - 1; i >= 0; i--) {
          rings[i].t += dt / 0.45;
          if (rings[i].t >= 1) rings.splice(i, 1);
        }
        for (let i = callouts.length - 1; i >= 0; i--) {
          const c = callouts[i];
          c.y += c.vy * dt * 60;
          c.vy *= Math.pow(0.97, dt * 60);
          c.a -= dt * 0.7;
          if (c.a <= 0) callouts.splice(i, 1);
        }
        const t = now / 1000;
        // Every frame starts fully opaque: a leftover alpha here would paint the background
        // translucently and leave smeared ghosts of earlier frames
        ctx.globalAlpha = 1;
        const workStart = performance.now();
        if (g.draw) g.draw(ctx, api, t);
        // Report the real frame rate to a host page (the pocket app shows it in its strip)
        fpsFrames++;
        fpsWork += performance.now() - workStart;
        if (now - fpsSince > 2000) {
          if (window.parent !== window) {
            window.parent.postMessage({ type: "flow:fps", fps: Math.round((fpsFrames * 1000) / (now - fpsSince)), workMs: +(fpsWork / fpsFrames).toFixed(2), canvas: canvas.width + "x" + canvas.height }, "*");
          }
          fpsFrames = 0;
          fpsWork = 0;
          fpsSince = now;
        }
        for (const p of particles) {
          ctx.globalAlpha = Math.max(0, p.a * p.a);
          ctx.fillStyle = p.color;
          const sz = p.s * (0.5 + 0.5 * p.a);
          ctx.fillRect(p.x - sz / 2, p.y - sz / 2, sz, sz);
        }
        for (const r of rings) {
          const e = 1 - Math.pow(1 - r.t, 3); // ease-out cubic
          ctx.globalAlpha = 1 - r.t;
          ctx.strokeStyle = r.color;
          ctx.lineWidth = 4 * (1 - r.t) + 1;
          ctx.beginPath();
          ctx.arc(r.x, r.y, 8 + r.size * e, 0, Math.PI * 2);
          ctx.stroke();
        }
        ctx.globalAlpha = 1;
        for (const c of callouts) Skin.callout(ctx, c.text, c.x, c.y, c.color, 20 * c.scale, Math.max(0, Math.min(1, (1 - c.a) * 8, c.a)), 1 - c.a);
        // Chaser bulbs along the bottom edge run on the eighth notes and blink on big moments
        if (g.bulbs !== false) Skin.bulbs(ctx, W, H - 9, chase / 2, bulbFlash > 0 && Math.floor(bulbFlash * 10) % 2 === 0 ? 1 : 0);
        if (flash > 0) {
          ctx.fillStyle = `rgba(232, 35, 31, ${flash * 0.16})`;
          ctx.fillRect(0, 0, W, H);
        }
        if (!FIXED_FPS) eng.frames.record(performance.now() - frameStart, gap, frameRate());
      }
      nextFrame();
    }

    window.addEventListener("resize", resize);
    if (window.visualViewport) visualViewport.addEventListener("resize", resize);
    resize();
    if (g.setup) g.setup(api);
    hud();
    requestAnimationFrame(frame);
    return api;
  }

  window.FlowShell = { mount };
})();
