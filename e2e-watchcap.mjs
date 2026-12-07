// e2e-watchcap.mjs — drive the fly.ai pet app over CDP and prove PR #102's
// watch-list cap end to end, under Xvfb with the fly's feed stubbed.
//
// What it proves (maintainer's ask, PR #102, 7 Dec 2026):
//   Scene 1 — $50 fly, 5 tokens watched: a 6th token is REFUSED, note reads
//             `It watches 5 tokens already: remove one first.`
//   Scene 2 — $300 fly, 5 tokens watched: a 6th token is APPROVED via the local
//             watch card (status Done, saved watch list has 6 tokens).
//   Scene 3 — $300 fly, 10 tokens watched: an 11th token is REFUSED, note reads
//             `It watches 10 tokens already: remove one first.`
//
// The sign-in is seeded in localStorage (wallet + stub petToken + fly 1); the
// feed comes from the local stub server (stub-server.mjs). Everything the user
// sees is driven by real clicks on the real UI: the greeting bubble, the
// "Watch a token" chip, the watch box, the card's Approve button. No deps —
// Node 22 global WebSocket, same CDP helper shape as PR #105's e2e-escape.mjs.
//
// NOTES / discrepancies vs the plan (fly-ai-102-xvfb-plan.md §6c):
// - The exact English strings (the "full" notes, "Done", the chip label) are
//   taken from the plan + the maintainer's words. i18n.ts was NOT in the
//   evidence dir, so the p.full / p.done / p.qWatch templates are unverified —
//   every assertion logs the ACTUAL text on mismatch, so a wrong template
//   shows up as a FAIL with the real string, not a silent pass.
// - The plan says "wait ~7 s" before clicking the bubble. The driver instead
//   polls until #bubble has class "on" (up to 20 s): the greeting bubble hides
//   after 6 s, and pet.ts lets mouse events through over the bubble only while
//   it is shown (onCursor pass-through), so a flat 7 s wait could miss the
//   clickable window entirely.
// - talk.ts render() overwrites .tk-note on every refresh (60 s timer, and any
//   pollFlies reaction), so the note assertions poll tightly (every 200 ms) and
//   the screenshot is taken the moment the expected text is seen.
// - The pet page URL (app://fly/index.html) is taken from e2e-escape.mjs;
//   electron/main.ts was not in the evidence dir. Target matching copies
//   e2e-escape.mjs (first page target, re-found as the 300x300 window).
// - The coach (setupCoach) may call the real coach server at boot; coach.ts
//   was not in the evidence dir and VITE_FLYPET_COACH is deliberately NOT
//   pointed at the stub (the plan does not stub it). If a coach fetch fails it
//   is expected to fail soft — unverified, flag it if the driver log shows
//   coach errors.
// - The stub's Fly fields beyond value / profit / profit_24h / funded / id are
//   unverified against mood.ts (not in the evidence dir); see stub-server.mjs.
// - Screenshots are numbered 01..08 per plan §8; ffmpeg builds the mp4 at 1 fps.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const DEBUG = "http://127.0.0.1:9222";
const SHOTS = "/tmp/shots";
const ROOT = path.dirname(fileURLToPath(import.meta.url));
const SCENARIO_PATH = path.join(ROOT, "scenario.json");
const SETTINGS_LOG = path.join(ROOT, "settings-log.jsonl");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
fs.mkdirSync(SHOTS, { recursive: true });

// ---- the scenario's tokens (lowercase 40-hex, exactly as the app stores them) ----
const A = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const B = "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const C = "0xcccccccccccccccccccccccccccccccccccccccc";
const D = "0xdddddddddddddddddddddddddddddddddddddddd";
const E = "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee";
const F = "0xffffffffffffffffffffffffffffffffffffffff"; // the 6th token, scenes 1-2
const G = "0x6666666666666666666666666666666666666666";
const H = "0x7777777777777777777777777777777777777777";
const I = "0x8888888888888888888888888888888888888888";
const J = "0x9999999999999999999999999999999999999999";
const K = "0xabababababababababababababababababababab"; // the 11th token, scene 3
const WALLET = "0x1111111111111111111111111111111111111111";

// Exact note strings (plan §1; i18n template unverified — see NOTES above).
const NOTE_5 = "It watches 5 tokens already: remove one first.";
const NOTE_10 = "It watches 10 tokens already: remove one first.";
const DONE = "Done";
// talk.ts short(): first 6 + "…" + last 4 of the token, as the card shows it.
const SHORT_F = "0xffff…ffff";

// ---- CDP helpers (same shape as e2e-escape.mjs) ----
async function targets() {
  for (let i = 0; i < 90; i++) {
    try {
      const res = await fetch(`${DEBUG}/json`);
      return await res.json();
    } catch {
      await sleep(1000);
    }
  }
  throw new Error("the app never opened its debug port");
}

class Page {
  constructor(ws) {
    this.ws = ws;
    this.id = 0;
    this.pending = new Map();
    ws.addEventListener("message", (e) => {
      const msg = JSON.parse(e.data);
      if (msg.id && this.pending.has(msg.id)) {
        this.pending.get(msg.id)(msg);
        this.pending.delete(msg.id);
      }
    });
  }
  static async open(url) {
    const ws = new WebSocket(url);
    await new Promise((ok, no) => {
      ws.addEventListener("open", ok, { once: true });
      ws.addEventListener("error", no, { once: true });
    });
    return new Page(ws);
  }
  send(method, params = {}) {
    const id = ++this.id;
    this.ws.send(JSON.stringify({ id, method, params }));
    return new Promise((r) => this.pending.set(id, r));
  }
  async eval(expression) {
    const res = await this.send("Runtime.evaluate", {
      expression, awaitPromise: true, returnByValue: true,
    });
    if (res.result?.exceptionDetails) {
      throw new Error(res.result.exceptionDetails.exception?.description ?? "eval failed");
    }
    return res.result?.result?.value;
  }
  async shot(label) {
    const res = await this.send("Page.captureScreenshot", { format: "png" });
    if (!res.result?.data) return;
    fs.writeFileSync(`${SHOTS}/${label}.png`, Buffer.from(res.result.data, "base64"));
  }
  async click(x, y) {
    await this.send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: 1 });
    await this.send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: 1 });
  }
  // Real mouse click on the element an expression finds; false if it is missing or has no size.
  // Scrolls the element into view first: the talk window's chips row overflows
  // the 380px width, so the "Watch a token" chip sits off-screen to the right
  // (run 1: shot 01 shows the row cut off at "Coach mod...") and a CDP click
  // at its layout coordinates never reaches it. scrollIntoView is instant, the
  // rect is measured after the scroll, and the click itself stays a real mouse
  // event — a real user would scroll the row to the chip the same way.
  async clickEl(expr) {
    const rect = await this.eval(`(() => { const el = ${expr}; if (!el) return null; el.scrollIntoView({ behavior: "instant", block: "nearest", inline: "nearest" }); const r = el.getBoundingClientRect(); if (r.width === 0 || r.height === 0) return null; return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
    if (!rect) return false;
    await this.click(Math.round(rect.x), Math.round(rect.y));
    return true;
  }
}

/** Attach to the 300x300 pet window (fresh after a reload it is a new target). */
async function attachPet() {
  for (let i = 0; i < 30; i++) {
    const list = await targets();
    const pages = list.filter((t) => t.type === "page");
    for (const t of pages) {
      let cand = null;
      try {
        cand = await Page.open(t.webSocketDebuggerUrl);
        await cand.send("Runtime.enable");
        const size = await cand.eval("([window.innerWidth, window.innerHeight])");
        if (size && size[0] === 300 && size[1] === 300) {
          await cand.send("Page.enable");
          console.log(`  attached to the 300x300 pet window (${t.url})`);
          return cand;
        }
      } catch { /* not the pet window (yet) */ }
      try { cand?.ws.close(); } catch { /* ignore */ }
    }
    await sleep(1000);
  }
  throw new Error("the 300x300 pet window never appeared");
}

async function reloadAndAttach(page) {
  await page.send("Page.reload");
  await sleep(3000);
  try { page.ws.close(); } catch { /* ignore */ }
  return attachPet();
}

/** Seed the sign-in prefs (store.ts prefs() merges over defaults, a partial object is enough). */
async function seedPrefs(page) {
  await page.eval(`localStorage.setItem('prefs', JSON.stringify({wallet: "${WALLET}", petToken: "stub-token", petTokenUntil: Date.now() + 30*86400000, fly: 1})); true`);
  console.log("  seeded prefs: wallet + stub petToken + fly 1");
}

/** Click the greeting bubble and wait for the 380x630 talk window (pet.ts TALK_W/TALK_H). */
async function openTalk(page) {
  let bubble = null;
  for (let i = 0; i < 40; i++) {
    bubble = await page.eval(`(() => { const b = document.getElementById('bubble'); if (!b || !b.classList.contains('on')) return null; const r = b.getBoundingClientRect(); if (r.width === 0 || r.height === 0) return null; return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
    if (bubble) break;
    await sleep(500);
  }
  if (!bubble) throw new Error("the greeting bubble never became visible/clickable");
  await page.click(Math.round(bubble.x), Math.round(bubble.y));
  for (let attempt = 0; attempt < 2; attempt++) {
    for (let i = 0; i < 10; i++) {
      const size = await page.eval("([window.innerWidth, window.innerHeight])");
      if (size && size[0] === 380 && size[1] === 630) return;
      await sleep(500);
    }
    // Real click first; fall back to .click() if the talk window did not open.
    if (attempt === 0) await page.eval("document.getElementById('bubble').click(); true");
  }
  throw new Error("the talk window never resized to 380x630 after clicking the bubble");
}

/** Poll the header stats until they show the stubbed value; returns the text or "" on timeout. */
async function waitStats(page, dollars) {
  let stats = "";
  for (let i = 0; i < 30; i++) {
    stats = await page.eval(`(document.querySelector('#talk .tk-head .tk-mute') || {}).textContent || ""`);
    if (stats.includes(dollars)) return stats;
    await sleep(500);
  }
  return stats;
}

function noteText(page) {
  return page.eval(`(document.querySelector('#talk .tk-note') || {}).textContent || ""`);
}

/** Click the "Watch a token" chip and wait for the watch box to unhide. */
async function revealWatchBox(page) {
  const ok = await page.clickEl(`[...document.querySelectorAll('.tk-chips .tk-chip')].find((b) => /watch a token/i.test(b.textContent || "")) || [...document.querySelectorAll('.tk-chips .tk-chip')].find((b) => /watch/i.test(b.textContent || ""))`);
  if (!ok) {
    const chips = await page.eval(`[...document.querySelectorAll('.tk-chips .tk-chip')].map((b) => b.textContent)`);
    throw new Error(`no "Watch a token" chip found (chips: ${JSON.stringify(chips)})`);
  }
  for (let i = 0; i < 10; i++) {
    const hidden = await page.eval(`(document.querySelector('.tk-watch') || {}).hidden`);
    if (hidden === false) return;
    await sleep(300);
  }
  throw new Error("the watch box never unhid after clicking the chip");
}

/** Type a token address into the watch box (real keystrokes) and verify it landed. */
async function typeToken(page, token) {
  const ok = await page.clickEl(`document.querySelector('.tk-watch input')`);
  if (!ok) throw new Error("the watch box input was not clickable");
  await page.send("Input.insertText", { text: token });
  await sleep(300);
  const v = await page.eval(`(document.querySelector('.tk-watch input') || {}).value || ""`);
  if (v.toLowerCase() !== token) throw new Error(`watch box holds ${JSON.stringify(v)}, expected ${token}`);
}

async function clickWatch(page) {
  const ok = await page.clickEl(`document.querySelector('.tk-watch .tk-btn')`);
  if (!ok) throw new Error("the Watch button was not clickable");
}

/** Tight poll for the exact note text — render() overwrites .tk-note on every refresh. */
async function waitNote(page, expected) {
  let last = "";
  for (let i = 0; i < 25; i++) {
    last = (await noteText(page)).trim();
    if (last === expected) return last;
    await sleep(200);
  }
  throw new Error(`note never read ${JSON.stringify(expected)} (last: ${JSON.stringify(last)})`);
}

/** Wait for the local watch card for a token (by its short form, talk.ts short()). */
async function waitWatchCard(page) {
  for (let i = 0; i < 20; i++) {
    const found = await page.eval(`(() => { const cards = [...document.querySelectorAll('#talk .tk-stream .tk-card')]; const c = cards.find((el) => (el.textContent || "").includes("${SHORT_F}")); return c ? c.textContent : null; })()`);
    if (found) return found;
    await sleep(500);
  }
  throw new Error(`no local watch card for ${SHORT_F} appeared`);
}

/** Click Approve on the watch card (text match first, first button as fallback). */
async function approveCard(page) {
  const ok = await page.clickEl(`(() => { const cards = [...document.querySelectorAll('#talk .tk-stream .tk-card')]; const c = cards.find((el) => (el.textContent || "").includes("${SHORT_F}")); if (!c) return null; const btns = [...c.querySelectorAll('.tk-actions .tk-btn')]; return btns.find((b) => /approve/i.test(b.textContent || "")) || btns[0] || null; })()`);
  if (!ok) throw new Error("the Approve button was not clickable");
}

/** Poll the card's status span until it reads Done (talk.ts p.done on approved). */
async function waitCardDone(page) {
  let last = "";
  for (let i = 0; i < 30; i++) {
    last = await page.eval(`(() => { const cards = [...document.querySelectorAll('#talk .tk-stream .tk-card')]; const c = cards.find((el) => (el.textContent || "").includes("${SHORT_F}")); if (!c) return ""; const s = c.querySelector("span.tk-up"); return s ? s.textContent.trim() : ""; })()`);
    if (last === DONE) return last;
    await sleep(500);
  }
  throw new Error(`the watch card never reached status ${JSON.stringify(DONE)} (last: ${JSON.stringify(last)})`);
}

function readSettingsLog() {
  try {
    return fs.readFileSync(SETTINGS_LOG, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
  } catch { return []; }
}

/** Poll settings-log.jsonl for a save whose watch list has `want` tokens including `token`. */
async function waitSettingsSave(token, want) {
  for (let i = 0; i < 20; i++) {
    const entries = readSettingsLog();
    const hit = entries.find((e) => e?.body?.settings?.watch
      && e.body.settings.watch.length === want
      && e.body.settings.watch.map((w) => String(w).toLowerCase()).includes(token));
    if (hit) return hit;
    await sleep(500);
  }
  const entries = readSettingsLog();
  throw new Error(`no settings save with ${want} tokens incl. ${token} (saves seen: ${entries.length})`);
}

function writeScenario(obj) {
  fs.writeFileSync(SCENARIO_PATH, JSON.stringify(obj, null, 2) + "\n");
  console.log(`  scenario.json -> value ${obj.value}, ${obj.watch.length} watched`);
}

// ---- results ----
const results = [];
function check(label, ok, detail = "") {
  results.push([label, ok, detail]);
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${label}${detail ? ` — ${detail}` : ""}`);
}
async function runScene(label, fn) {
  try { await fn(); }
  catch (e) { check(`${label} (setup)`, false, e.message); }
}

let page = await attachPet();
await seedPrefs(page);
page = await reloadAndAttach(page);

// ---- Scene 1: $50 fly, 5 watched, 6th refused ----
await runScene("scene 1", async () => {
  await openTalk(page);
  const stats = await waitStats(page, "$50.00");
  check("scene 1: header shows $50.00", stats.includes("$50.00"), stats.trim());
  await page.shot("01-talk-50");
  await revealWatchBox(page);
  await typeToken(page, F);
  await page.shot("02-watchbox-50");
  await clickWatch(page);
  try {
    const note = await waitNote(page, NOTE_5);
    check("scene 1: $50 fly refuses 6th token", true, note);
  } catch (e) {
    check("scene 1: $50 fly refuses 6th token", false, e.message);
  }
  await page.shot("03-note-5");
});

// ---- Scene 2: $300 fly, 5 watched, 6th approved ----
await runScene("scene 2", async () => {
  writeScenario({ value: 300, watch: [A, B, C, D, E] });
  page = await reloadAndAttach(page);
  await openTalk(page);
  const stats = await waitStats(page, "$300.00");
  check("scene 2: header shows $300.00", stats.includes("$300.00"), stats.trim());
  await revealWatchBox(page);
  await typeToken(page, F);
  await page.shot("04-watchbox-300");
  await clickWatch(page);
  try {
    await waitWatchCard(page);
    check("scene 2: local watch card appears", true, `card for ${SHORT_F}`);
  } catch (e) {
    check("scene 2: local watch card appears", false, e.message);
  }
  await page.shot("05-card-300");
  try {
    await approveCard(page);
    await waitCardDone(page);
    check("scene 2: card approved (Done)", true);
  } catch (e) {
    check("scene 2: card approved (Done)", false, e.message);
  }
  await page.shot("06-done-300");
  try {
    const hit = await waitSettingsSave(F, 6);
    check("scene 2: saved watch list has 6 tokens", true, `watch: ${hit.body.settings.watch.length}`);
  } catch (e) {
    check("scene 2: saved watch list has 6 tokens", false, e.message);
  }
});

// ---- Scene 3: $300 fly, 10 watched, 11th refused ----
await runScene("scene 3", async () => {
  writeScenario({ value: 300, watch: [A, B, C, D, E, F, G, H, I, J] });
  page = await reloadAndAttach(page);
  await openTalk(page);
  const stats = await waitStats(page, "$300.00");
  check("scene 3: header shows $300.00", stats.includes("$300.00"), stats.trim());
  await revealWatchBox(page);
  await typeToken(page, K);
  await page.shot("07-watchbox-300-full");
  await clickWatch(page);
  try {
    const note = await waitNote(page, NOTE_10);
    check("scene 3: $300 fly full at 10 refuses 11th", true, note);
  } catch (e) {
    check("scene 3: $300 fly full at 10 refuses 11th", false, e.message);
  }
  await page.shot("08-note-10");
});

console.log("");
let bad = 0;
for (const [label, ok, detail] of results) {
  if (!ok) bad++;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${label}${detail ? `: ${detail}` : ""}`);
}
process.exit(bad ? 1 : 0);
