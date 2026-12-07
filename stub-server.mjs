// stub-server.mjs — local stand-in for the fly.ai API + miner servers, for the
// PR #102 Xvfb CI recording (driver branch ci/e2e-89, NOT the PR branch).
//
// Serves whatever scenario.json currently says, so the driver can switch the
// fly's value / watch list between scenes by rewriting that file. Node stdlib
// only, no dependencies. Run from the repo root: `node stub-server.mjs`
// (the workflow starts it from flypet/ as `node ../stub-server.mjs`).
//
// NOTES / discrepancies vs the plan (~/workspace/slop-cash-work/fly-ai-102-xvfb-plan.md §6b):
// - NEVER returns 401. store.ts authed() clears the seeded petToken on a 401 and
//   signs the app out, so a 401 anywhere would kill the clip.
// - The FlyFeed Fly fields beyond value / profit / profit_24h / funded / id
//   (profit_pct, profit_7d, active, trades) are NOT verified against mood.ts —
//   mood.ts was not in the evidence dir. They are included defensively; the code
//   paths the clip exercises (pet.ts pollFlies, talk.ts loadFly) only read
//   value / profit / profit_24h / funded.
// - The /api/pet/exp shape follows store.ts's ExpView interface; expeditions.ts
//   was not in the evidence dir, so which fields expeditions.load() actually
//   touches is unverified. The shape below satisfies the interface in full.
// - Extra endpoints beyond the plan's table, all returning valid shapes instead
//   of bare {} so a stray call cannot break the app: GET /api/pet/wallet/:wallet,
//   GET /api/flychat/inbox, POST /api/flychat/:id (chatSend), and the partners
//   form of the settings POST. The pet window does not call these in the clip
//   flow; they exist so an unexpected call stays visible in the log, not fatal.
// - The settings POST body is { settings, chain: "robinhood" } (store.ts
//   saveSettings), so the saved watch list lives at body.settings.watch — that
//   is what the driver asserts in settings-log.jsonl.
// - The scenario is re-read from disk on EVERY /api/pet/fly/:id request (the
//   plan says "reads the active scenario"; per-request reads make scene switches
//   take effect on the very next fetch, with no restart). A settings POST also
//   writes the updated watch list back to scenario.json, so later reads stay
//   consistent with what was saved.
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const DIR = path.dirname(fileURLToPath(import.meta.url));
const SCENARIO_PATH = path.join(DIR, "scenario.json");
const LOG_PATH = path.join(DIR, "settings-log.jsonl");
const PORT = 8765;
const HOST = "127.0.0.1";
// The wallet the driver seeds in localStorage prefs; the stub answers as its owner.
const WALLET = "0x1111111111111111111111111111111111111111";

function readScenario() {
  try {
    return JSON.parse(fs.readFileSync(SCENARIO_PATH, "utf8"));
  } catch (e) {
    console.error(`[stub] cannot read scenario.json: ${e.message}`);
    return { value: 50, watch: [] };
  }
}

function writeScenario(s) {
  fs.writeFileSync(SCENARIO_PATH, JSON.stringify(s, null, 2) + "\n");
}

function logSettings(entry) {
  fs.appendFileSync(LOG_PATH, JSON.stringify(entry) + "\n");
}

/** What flyFeed(id) returns: the scenario's value + watch list, everything else canned. */
function flyFeed(scenario) {
  return {
    fly: {
      id: 1,
      funded: true,
      value: scenario.value,
      profit: 0,
      profit_pct: 0,
      profit_24h: 0,
      profit_7d: 0,
      active: true,
      trades: [],
    },
    who: null,
    wallet: WALLET,
    settings: { watch: scenario.watch },
    log: [],
  };
}

/** Minimal valid ExpView (store.ts interface): no trip running, nothing equipped. */
function expView() {
  return {
    on: false,
    places: [],
    items: [],
    sets: [],
    slots: [],
    me: {
      pet_xp: 0,
      level: 1,
      level_xp: 0,
      next_xp: 100,
      equipped: {},
      sets: [],
      bag: [],
      stamina: { max: 10, used: 0, left: 10, streak: 0 },
      trip: null,
    },
    stats: null,
  };
}

// chatRead's `me`: allowed to chat, nothing pending, 10 messages left.
const CHAT_ME = { can_chat: true, why: null, wait_s: 0, left_today: 10, resting: false, max_len: 300 };

function send(res, status, obj) {
  res.writeHead(status, {
    "content-type": "application/json",
    "access-control-allow-origin": "*",
    "access-control-allow-headers": "content-type, x-flyai-pet, authorization",
    "access-control-allow-methods": "GET, POST, OPTIONS",
  });
  res.end(JSON.stringify(obj));
}

function readBody(req) {
  return new Promise((resolve) => {
    let data = "";
    req.on("data", (c) => { data += c; });
    req.on("end", () => {
      try { resolve(data ? JSON.parse(data) : {}); } catch { resolve({}); }
    });
  });
}

const server = http.createServer(async (req, res) => {
  const u = new URL(req.url ?? "/", `http://${HOST}:${PORT}`);
  const p = u.pathname;
  const stamp = new Date().toISOString();
  if (req.method === "OPTIONS") {
    res.writeHead(204, {
      "access-control-allow-origin": "*",
      "access-control-allow-headers": "content-type, x-flyai-pet, authorization",
      "access-control-allow-methods": "GET, POST, OPTIONS",
    });
    res.end();
    return;
  }
  console.log(`[stub] ${stamp} ${req.method} ${p}`);

  // store.ts call() — the API base (VITE_FLYPET_API)
  if (req.method === "GET" && /^\/api\/pet\/fly\/\d+$/.test(p)) {
    return send(res, 200, flyFeed(readScenario()));
  }
  if (req.method === "GET" && p === "/api/pet/public") {
    return send(res, 200, { flyai_usd: 1, top: null });
  }
  if (req.method === "GET" && p === "/api/pet/alpha") {
    return send(res, 200, { calls: [] });
  }
  if (req.method === "GET" && /^\/api\/pet\/wallet\/0x[0-9a-fA-F]+$/.test(p)) {
    return send(res, 200, { wallet: WALLET, flies: [] });
  }

  // store.ts authed() — the miner base (VITE_FLYPET_MINER), x-flyai-pet header
  if (req.method === "GET" && p === "/api/flychat/inbox") {
    return send(res, 200, { flies: [] });
  }
  if (req.method === "GET" && /^\/api\/flychat\/\d+$/.test(p)) {
    return send(res, 200, { messages: [], me: CHAT_ME });
  }
  if (req.method === "POST" && /^\/api\/flychat\/\d+$/.test(p)) {
    await readBody(req); // chatSend — not used by the clip flow
    return send(res, 200, { messages: [] });
  }
  if (req.method === "POST" && /^\/api\/flychat\/\d+\/watch$/.test(p)) {
    await readBody(req); // chatWatch — fired when a local watch card is approved
    return send(res, 200, {});
  }
  if (req.method === "POST" && /^\/api\/flychat\/\d+\/card\/\d+$/.test(p)) {
    await readBody(req); // chatAnswer — only for server-side cards, not local ones
    return send(res, 200, {});
  }
  if (
    req.method === "POST" &&
    (/^\/api\/vaults\/0x[0-9a-fA-F]+\/settings$/.test(p) ||
      /^\/api\/partners\/[^/]+\/wallet\/0x[0-9a-fA-F]+\/settings$/.test(p))
  ) {
    const body = await readBody(req); // saveSettings — the Scene 2 assertion point
    logSettings({ at: stamp, path: p, body });
    if (body && body.settings && Array.isArray(body.settings.watch)) {
      const s = readScenario();
      s.watch = body.settings.watch;
      writeScenario(s);
    }
    return send(res, 200, {});
  }
  if (req.method === "GET" && p === "/api/pet/exp") {
    return send(res, 200, expView());
  }
  if (req.method === "GET" && p === "/api/pet/exp/feed") {
    return send(res, 200, { fed: false, pet_xp: 0, level: 1 });
  }

  // Anything else: 200 {} + visible in the log (never 401 — see NOTES above).
  await readBody(req);
  console.log(`[stub] ${stamp} unknown path ${req.method} ${p} -> 200 {}`);
  return send(res, 200, {});
});

server.listen(PORT, HOST, () => {
  console.log(`[stub] listening on http://${HOST}:${PORT} (scenario: ${SCENARIO_PATH})`);
});
