// Lóvabou — AI app & website builder.
//
// Everything the user sees is wired up here: the brief panel, the sandboxed
// preview, the code/output pane, the build library, versions, export and the
// keyboard shortcuts. The AI plumbing lives in builder.js + ai.js, the iframe
// runtime in preview.js, persistence in store.js.

import { h, icon, toast, modal, confirmDialog, promptDialog, download, debounce, formatWhen, bytes, escapeHtml, uid, dataUrlToBlob, mdToHtml } from "./util.js";
import * as store from "./store.js";
import * as ai from "./ai.js";
import { currentUser } from "./auth.js";
import { mountAuthGate } from "./gate.js";
import { loadAiSettings, mountAiSettings } from "./settings.js";
import { KINDS, STYLES, TEMPLATES, QUICK_ACTIONS, STACKS } from "./data.js";
import { buildPrompt, repairPrompt, editPrompt, editTask, parseEdits, applyEdits, EDIT_OPTIONS, planPrompt, parsePlan, extractHtml, isCompleteDocument, rewriteIsSafe, GENERATION_OPTIONS, CONTINUE_OPTIONS, PLAN_OPTIONS, continuePrompt, mergeContinuation, titleFromPrompt, slugTitle, tokenBudget, rankRegions, documentOutline, DEPTHS, DEFAULT_DEPTH, depthById, chatTurnPrompt, parseChatReply, streamedReply, REPLY_OPTIONS, WHOLE_DOC_CHARS, TITLE_MAX, errorSig, docFilesBlock, parseFileOps, applyFileOps, assembleFiles, docFileNameOk } from "./builder.js";
import { createPreview, SANDBOX, RUNTIME_NEWLINES } from "./preview.js";
import { splitProjectFiles, buildReadme, parseRepoFull, pushToGithub, ensureReactShell, ensureTailwindShell } from "./exporter.js";
import { highlightHtml, codeStats } from "./highlight.js";

const VIEWS = [
  { id: "split", label: "Dividido", icon: "panelRight" },
  { id: "preview", label: "Prévia", icon: "monitor" },
  { id: "code", label: "Código", icon: "code" },
];

const DEVICES = [
  { id: "desktop", label: "Computador", icon: "monitor", w: 0, h: 0 },
  { id: "tablet", label: "Tablet", icon: "tablet", w: 834, h: 1112 },
  { id: "phone", label: "Celular", icon: "phone", w: 390, h: 844 },
];

const CHROME_H = 34;
const MAX_LOGS = 300;
const MAX_VERSIONS = 30;
// How many chat messages a project keeps. The thread is the record of how the
// build got to where it is, so it is kept on the project and saved with it.
const MAX_CHAT = 60;
// The model emits only a few thousand characters per call, so a large first
// draft arrives in many parts. This is the ceiling on how many extra calls one
// document may cost; the loop also stops as soon as a part adds nothing.
const MAX_CONTINUATIONS = 18;
// How many edit rounds each post-build pass is allowed, per kind. The rounds
// stop early on <DONE>, or as soon as there is nothing left to visit. In region
// mode a "round" is one visit to one region of the document, so these numbers
// are also how much of a large document a pass gets to cover.
const MAX_EDIT_ROUNDS = { refine: 2, repair: 2, deepen: 5, audit: 4 };
// A document longer than this is not shown to the model whole: the request
// would carry more text than the model handles well, and it then loses the
// thread and starts inventing anchors instead of copying them. Past this size a
// pass works region by region — the document's outline plus one section of real
// code — which keeps every request small enough for the model to be accurate.
// Shared with builder.js, because the chat turn reads the document the same way
// the edit pass that follows it does (see docView).
const WHOLE_DOC_MAX = WHOLE_DOC_CHARS;
// At most this many automatic repair passes per user-visible revision, so a
// document that is broken in a way the model can't fix can't loop forever.
const MAX_AUTOFIX = 2;
// Anything a real browser reports that a repair pass could plausibly fix.
// A thrown error, a missing symbol, a bad property access, or a document that
// loaded but rendered nothing at all.
const REPAIRABLE = /SyntaxError|Unexpected (token|end of input|identifier)|Invalid or unexpected token|is not (defined|a function)|Cannot read propert|Cannot set propert|of null|of undefined|null is not an object|Cannot destructure|not iterable|Uncaught|rendered nothing|shows no visible content/i;
// Narrow = phone-ish: designed for one pane at a time, no side-by-side split.
const NARROW = typeof window !== "undefined" && window.matchMedia && window.matchMedia("(max-width: 860px)").matches;
const THEME_KEY = "forge:theme";

const state = {
  project: null,
  appData: {},
  kind: "app",
  styleId: "auto",
  stack: "vanilla",
  view: "split",
  device: "desktop",
  generating: false,
  handle: null,
  streamKey: "",
  buf: "",
  logs: [],
  report: null,
  // What the person actually did to the running app (clicks, typed values,
  // submits, errors), recorded by the preview runtime and posted back. Reset
  // with every fresh document; fed to the chat turn and the edit passes so a
  // change can be answered from what the app did, not only what it says.
  trace: [],
  codeRev: 0,
  autoFixCount: 0,
  // Repair-episode guardrails (the blindagem): consecutive automatic repairs
  // without an intervening success form one episode. repairEpisode records the
  // document size when the episode started, so the landing check can enforce
  // a CUMULATIVE growth ceiling — per-repair caps compound (five repairs at
  // +2% each are +10%), which is how a fixable one-line error once snowballed
  // into thirty versions of junk. The episode also carries the code it started
  // from (baseCode, for rollback), the project it belongs to (id, so a project
  // switch never spends another document's budget), and a streak of repairs
  // that landed with the document still syntactically broken (failed, with the
  // leftover error's signature in failedSig). lastRepairAttempt records the
  // signature of the error that triggered the previous repair and the revision
  // it ran on, so the same error on the same document never triggers a second
  // automatic run. All of it resets the moment anything renders cleanly again.
  repairEpisode: null,
  lastRepairAttempt: null,
  // Styling layer, orthogonal to the stack (works with vanilla and React).
  // Default off: plain CSS keeps the single file dependency-free; Tailwind
  // adds a CDN script plus utility classes when the user opts in.
  tailwind: false,
  // Shared database (Lóvabou DB): when on, the model writes the app against
  // window.LovaDB (realtime records shared between visitors, on Perchance),
  // always with a localStorage fallback. Default off: local-only apps.
  backend: false,
  // A blank first report is expected for React (the CDN compiler mounts late),
  // so the preview audit re-measures once before calling it broken. This is the
  // codeRev that re-measure already covered — a second blank for the same
  // revision is the one that earns a warning and a repair.
  blankRecheckRev: null,
  // Element picking ("click to edit", Lovable-style): while true the next click
  // in the preview is captured by the runtime and reported back instead of
  // reaching the app. previewCompiledRev tracks which codeRev the frame
  // actually runs compiled (-1 = raw JSX with in-browser Babel).
  picking: false,
  previewCompiledRev: -1,
  genVerb: "",
  editing: false,
  codeRaw: "",
  gutterLines: -1,
  ideaFilter: "all",
  genTimer: null,
  depth: DEFAULT_DEPTH,
  genStart: 0,
  phaseIndex: 0,
  phaseTotal: 1,
  stopped: false,
  // Which half of the left pane is showing ("brief" or "chat"), how many
  // assistant messages have arrived while the chat was not on screen, and the
  // bubble a run is currently narrating itself into.
  pane: "brief",
  chatUnread: 0,
  chatLiveId: null,
  chatReveal: false,
  // Live text nodes per message id, so a chunk that arrives mid-stream can be
  // painted without repainting the thread.
  chatNodes: new Map(),
  // Which kind of run is in flight ("build" / "refine" / "repair" / …), so the
  // chat can say what just happened when it ends.
  runMode: "",
  // Bumped when a run starts and when one is torn down. A run's teardown only
  // touches the UI when its token is still the current one, so the tail of an
  // aborted run can never clobber a run the user started a moment later.
  runId: 0,
  passLog: [],
  // Set while an edit pass streams: the document the incoming edits are being
  // applied to, how many of them have landed so far, and the line window those
  // edits are allowed to anchor in (null when the whole document is in play).
  editBase: null,
  editCount: 0,
  editScope: null,
  // Builds removed during this session. A debounced write that was already
  // queued when a build was deleted would otherwise recreate its app-data entry
  // in storage — an orphan record for a build the user asked to be rid of.
  removedIds: new Set(),
};

const el = {};

function cacheRefs() {
  const ids = [
    "app", "projTitle", "saveState", "btnLibrary", "btnNew", "btnHistory", "btnExport", "btnExportIco", "btnHelp", "btnTheme", "brandMark",
    "briefPane", "paneTabs", "paneIcoBrief", "paneIcoChat", "chatUnread", "briefScroll", "kindSeg", "kindHint", "promptInput", "promptCount", "btnSurprise", "depthSeg", "depthHint", "styleChips", "btnGenerate", "btnStop", "genStatus",
    "attachInput", "btnAttach", "attachChips", "dropOverlay",
    "planBlock", "planSummary", "planChips", "btnPlan", "stackSeg", "stackHint",
    "btnTailwind", "tailwindHint", "btnBackend", "backendHint",
    "chatPane", "chatLog", "chatComposer", "chatInput", "btnSend", "quickChips", "ideaFilter", "ideaGrid",
    "workPane", "viewSeg", "deviceSeg", "btnReview", "btnReload", "btnOpenTab", "btnPick", "previewPane", "stageScroll", "deviceWrap", "deviceFrame",
    "previewFrame", "chromeUrl", "emptyState", "loadBar", "errPill", "codePane", "codeTabs", "codeStats", "btnEdit", "btnCopy",
    "btnDownload", "codeScroll", "codeView", "gutter", "codePre", "codeCode", "codeEdit", "logList", "logCount",
    "statusLeft", "statusRight", "mobileTabs",
  ];
  for (const id of ids) el[id] = document.getElementById(id);
}

// ── small helpers ────────────────────────────────────────────────────
function copyText(text) {
  const t = String(text == null ? "" : text);
  const fallback = () => {
    const ta = h("textarea", { style: { position: "fixed", top: "-1000px", opacity: "0" } });
    ta.value = t;
    document.body.append(ta);
    ta.select();
    let ok = false;
    try { ok = document.execCommand("copy"); } catch (e) { ok = false; }
    ta.remove();
    return ok;
  };
  if (navigator.clipboard && navigator.clipboard.writeText) {
    return navigator.clipboard.writeText(t).then(() => true).catch(() => fallback());
  }
  return Promise.resolve(fallback());
}

const hueFor = (str) => {
  let hv = 0;
  for (let i = 0; i < String(str).length; i++) hv = (hv * 31 + String(str).charCodeAt(i)) % 360;
  return hv;
};

function fileName() {
  return slugTitle(state.project && state.project.title) + ".html";
}

function setSaveState(kind) {
  const s = el.saveState;
  s.className = "saveState" + (kind === "saving" ? " saving" : kind === "error" ? " error" : "");
  s.innerHTML = '<span class="dot"></span>' + (kind === "saving" ? "Salvando…" : kind === "error" ? "Falha ao salvar" : "Salvo");
}

// ── static UI ────────────────────────────────────────────────────────
function buildStaticUI() {
  el.brandMark.innerHTML = icon("heart", 18);
  el.btnNew.innerHTML = icon("plus", 17);
  el.btnHistory.innerHTML = icon("clock", 17);
  el.btnHelp.innerHTML = icon("help", 17);
  el.btnTheme.innerHTML = icon("moon", 17);
  el.btnExportIco.innerHTML = icon("upload", 15);
  el.btnReload.innerHTML = icon("refresh", 17);
  el.btnReview.innerHTML = icon("target", 17);
  el.btnPick.innerHTML = icon("select", 17);
  el.btnOpenTab.innerHTML = icon("external", 17);
  el.btnSend.innerHTML = icon("send", 18);
  // The Stop button is shown in place of the build button for the whole of a
  // run — it needs a label of its own, or a multi-minute build offers the user
  // an unlabelled red bar as the only way out of it.
  el.btnStop.innerHTML = icon("stop", 17) + " Parar";
  el.paneIcoBrief.innerHTML = icon("doc", 14);
  el.paneIcoChat.innerHTML = icon("sparkles", 14);
  el.btnCopy.innerHTML = icon("copy", 17);
  el.btnDownload.innerHTML = icon("download", 17);
  el.previewFrame.setAttribute("sandbox", SANDBOX);

  el.kindSeg.append(
    ...KINDS.map((k) =>
      h("button", { type: "button", "data-kind": k.id, onclick: () => setKind(k.id) },
        h("span", { html: icon(k.icon, 16) }),
        h("span", {}, h("b", { text: k.label }), h("span", { class: "hint", text: " — " + k.hint })),
      ),
    ),
  );

  el.styleChips.append(
    ...STYLES.map((s) =>
      h("button", { type: "button", class: "chip", "data-style": s.id, title: s.prompt || "Deixar a IA escolher", onclick: () => setStyle(s.id) },
        h("span", { class: "swatch", style: { background: s.swatch } }),
        h("span", { text: s.label }),
      ),
    ),
  );

  el.depthSeg.append(
    ...DEPTHS.map((d) =>
      h("button", { type: "button", "data-depth": d.id, title: d.hint, onclick: () => setDepth(d.id) },
        h("b", { text: d.label })),
    ),
  );

  el.stackSeg.append(
    ...STACKS.map((s) =>
      h("button", { type: "button", "data-stack": s.id, title: s.hint, onclick: () => setStack(s.id) },
        h("b", { text: s.label })),
    ),
  );
  // The Tailwind toggle is a static button in the markup (not one per
  // option), so it only needs its handler here.
  if (el.btnTailwind) el.btnTailwind.onclick = () => setTailwind(!state.tailwind);
  if (el.btnBackend) el.btnBackend.onclick = () => setBackend(!state.backend);

  el.viewSeg.append(
    ...VIEWS.filter((v) => !NARROW || v.id !== "split").map((v) =>
      h("button", { type: "button", "data-view": v.id, title: "Visão " + v.label, onclick: () => setView(v.id) },
        h("span", { html: icon(v.icon, 15) }), h("span", { text: v.label })),
    ),
  );
  if (NARROW && state.view === "split") state.view = "preview";

  el.deviceSeg.append(
    ...DEVICES.map((d) =>
      h("button", { type: "button", "data-device": d.id, title: d.label, "aria-label": d.label, onclick: () => setDevice(d.id) }, h("span", { html: icon(d.icon, 16) })),
    ),
  );

  el.quickChips.append(
    ...QUICK_ACTIONS.map((q) => h("button", { type: "button", class: "chip", title: q.request, onclick: () => chatSend(q.request) }, h("span", { text: q.label }))),
  );

  el.ideaFilter.append(
    ...["all", "app", "website"].map((f) =>
      h("button", { type: "button", class: "chip" + (f === "all" ? " on" : ""), "data-filter": f, onclick: () => setIdeaFilter(f) },
        h("span", { text: f === "all" ? "Tudo" : f === "app" ? "Apps" : "Sites" })),
    ),
  );

  el.mobileTabs.append(
    ...[[ "brief", "Criar", "sparkles" ], [ "preview", "Prévia", "monitor" ], [ "code", "Código", "code" ]].map(([id, label, ic]) =>
      h("button", { type: "button", "data-mtab": id, onclick: () => setMobilePane(id) }, h("span", { html: icon(ic, 18) }), h("span", { text: label })),
    ),
  );

  renderIdeas();
  syncKindUI();
  syncStyleUI();
  syncDepthUI();
  syncStackUI();
  syncTailwindUI();
  syncBackendUI();
  syncViewUI();
  syncDeviceUI();
}

function setKind(id) {
  state.kind = id;
  if (state.project) state.project.kind = id;
  syncKindUI();
  scheduleSave();
}

function syncKindUI() {
  const k = KINDS.find((x) => x.id === state.kind) || KINDS[0];
  for (const b of el.kindSeg.children) b.classList.toggle("on", b.dataset.kind === state.kind);
  el.kindHint.textContent = k.hint;
  el.btnGenerate.innerHTML = icon(state.project && state.project.code ? "wand" : "sparkle2", 17) + " " +
    (state.project && state.project.code ? "Reconstruir" : "Construir");
}

function setStyle(id) {
  state.styleId = id;
  if (state.project) state.project.styleId = id;
  syncStyleUI();
  scheduleSave();
}

function syncStyleUI() {
  for (const b of el.styleChips.children) b.classList.toggle("on", b.dataset.style === state.styleId);
}

function setDepth(id) {
  state.depth = id;
  if (state.project) state.project.depth = id;
  syncDepthUI();
  setStatus();
  scheduleSave();
}

function syncDepthUI() {
  for (const b of el.depthSeg.children) b.classList.toggle("on", b.dataset.depth === state.depth);
  el.depthHint.textContent = depthById(state.depth).hint;
}

function setStack(id) {
  if (id !== "vanilla" && id !== "react") id = "vanilla";
  state.stack = id;
  if (state.project) state.project.stack = id;
  syncStackUI();
  setStatus();
  scheduleSave();
}

function syncStackUI() {
  const cur = state.stack === "react" ? "react" : "vanilla";
  for (const b of el.stackSeg.children) b.classList.toggle("on", b.dataset.stack === cur);
  const s = STACKS.find((x) => x.id === cur);
  if (el.stackHint) el.stackHint.textContent = s ? s.hint : "";
}

// Tailwind is a per-project styling layer, independent of the stack: the same
// toggle applies to a vanilla build and to a React one, and new projects
// start without it (plain CSS keeps the single file dependency-free).
function setTailwind(on) {
  state.tailwind = !!on;
  if (state.project) state.project.tailwind = !!on;
  syncTailwindUI();
  setStatus();
  scheduleSave();
}

function syncTailwindUI() {
  if (el.btnTailwind) {
    el.btnTailwind.classList.toggle("on", !!state.tailwind);
    el.btnTailwind.setAttribute("aria-pressed", state.tailwind ? "true" : "false");
  }
  if (el.tailwindHint) {
    el.tailwindHint.textContent = state.tailwind
      ? "Tailwind ligado — o app usa classes utilitárias (CDN v4, sem build)."
      : "Tailwind desligado — o app usa CSS puro, sem dependências.";
  }
}

// The shared database toggle: same shape as Tailwind (project flag + live
// switch + hint), but it also opens/closes the server socket the preview
// bridge uses — no socket, no shared data.
function setBackend(on) {
  state.backend = !!on;
  if (state.project) state.project.backend = !!on;
  syncBackendUI();
  setStatus();
  scheduleSave();
}

function syncBackendUI() {
  if (el.btnBackend) {
    el.btnBackend.classList.toggle("on", !!state.backend);
    el.btnBackend.setAttribute("aria-pressed", state.backend ? "true" : "false");
  }
  if (el.backendHint) {
    el.backendHint.textContent = state.backend
      ? "Banco ligado — o app salva dados compartilhados em tempo real (no Perchance)."
      : "Banco desligado — o app guarda dados só neste navegador.";
  }
}

// ── Lóvabou DB bridge ───────────────────────────────────────────────
// The preview frame runs on an opaque origin and cannot open a server socket
// itself, so the builder holds one socket and proxies the frame's LovaDB
// calls to it (RPC), forwarding pub/sub events back down. The namespace is
// always the current project id — the frame never chooses it, so one project
// cannot read another's data even with a tampered client.
let dbSocket = null;

function dbEnsureSocket() {
  if (dbSocket) return dbSocket;
  try {
    dbSocket = root.createServerSocket();
  } catch (e) {
    dbSocket = null;
    return null;
  }
  dbSocket.addEventListener("message", onDbSocketMessage);
  dbSocket.addEventListener("close", () => { dbSocket = null; });
  return dbSocket;
}

const DB_NAME_RE = /^[a-z0-9-]+$/;
function dbCheckStr(s, max) {
  return typeof s === "string" && s.length >= 1 && s.length <= max && DB_NAME_RE.test(s);
}

function dbReplyToFrame(reqId, ok, payload) {
  try {
    el.previewFrame.contentWindow.postMessage({ __forgeCmd: "db-res", reqId, ok: !!ok, payload: payload == null ? null : payload }, "*");
  } catch (e) {}
}

function onDbSocketMessage(event) {
  // A publish from the server: {topic:"db:NS:COL", ev:{...}}. Forward only
  // what belongs to the project on screen — the socket outlives project
  // switches, and a stale subscription must never leak into another build.
  let m = null;
  try { m = JSON.parse(String(event.data)); } catch (e) { return; }
  if (!m || typeof m.topic !== "string" || !m.ev) return;
  const p = state.project;
  if (!p || !p.id) return;
  const prefix = "db:" + p.id + ":";
  if (!m.topic.startsWith(prefix)) return;
  const col = m.topic.slice(prefix.length);
  if (!dbCheckStr(col, 48)) return;
  try {
    el.previewFrame.contentWindow.postMessage({ __forgeCmd: "db-pub", col, event: m.ev }, "*");
  } catch (e) {}
}

async function routeDbMessage(d) {
  const msg = (d && d.data) || {};
  const reqId = String(msg.reqId || "");
  const op = String(msg.op || "");
  const args = (msg.args && typeof msg.args === "object") ? msg.args : {};
  const p = state.project;
  if (!p || !p.id) return;
  if (op === "hello") {
    // Supported only when this project was built with the backend on: the
    // generated code falls back to localStorage otherwise — including in
    // exported files, where no builder is around to answer at all.
    if (reqId) dbReplyToFrame(reqId, true, { supported: !!state.backend });
    return;
  }
  if (!reqId) return;
  if (!state.backend) { dbReplyToFrame(reqId, false, { error: "banco desligado" }); return; }
  const col = String(args.col || "");
  if (!dbCheckStr(col, 48)) { dbReplyToFrame(reqId, false, { error: "coleção inválida" }); return; }
  const ns = p.id;
  const sock = dbEnsureSocket();
  if (!sock) { dbReplyToFrame(reqId, false, { error: "sem servidor" }); return; }
  try { await sock.opened; } catch (e) { dbReplyToFrame(reqId, false, { error: "sem servidor" }); return; }
  const topic = "db:" + ns + ":" + col;
  try {
    if (op === "sub") { sock.send(JSON.stringify({ sub: topic })); dbReplyToFrame(reqId, true, {}); return; }
    if (op === "unsub") { sock.send(JSON.stringify({ unsub: topic })); dbReplyToFrame(reqId, true, {}); return; }
    if (op === "get" || op === "put" || op === "del") {
      const key = String(args.key || "");
      if (!dbCheckStr(key, 96)) { dbReplyToFrame(reqId, false, { error: "chave inválida" }); return; }
      if (op === "get") {
        const r = JSON.parse(await sock.rpc["db.get"](JSON.stringify({ ns, col, key })));
        let value = null;
        try { value = r.value == null ? null : JSON.parse(r.value); } catch (e) { value = null; }
        dbReplyToFrame(reqId, true, { value });
        return;
      }
      if (op === "del") {
        await sock.rpc["db.del"](JSON.stringify({ ns, col, key }));
        dbReplyToFrame(reqId, true, {});
        return;
      }
      let valStr = "";
      try { valStr = JSON.stringify(args.value === undefined ? null : args.value); } catch (e) {
        dbReplyToFrame(reqId, false, { error: "valor inválido" });
        return;
      }
      if (valStr.length > 4000) { dbReplyToFrame(reqId, false, { error: "valor grande demais (máx ~4KB)" }); return; }
      await sock.rpc["db.put"](JSON.stringify({ ns, col, key, value: valStr }));
      dbReplyToFrame(reqId, true, {});
      return;
    }
    if (op === "list") {
      const after = String(args.after || "");
      if (after && !dbCheckStr(after, 96)) { dbReplyToFrame(reqId, false, { error: "cursor inválido" }); return; }
      let limit = Number(args.limit);
      if (!(limit >= 1 && limit <= 100)) limit = 50;
      const r = JSON.parse(await sock.rpc["db.list"](JSON.stringify({ ns, col, after, limit })));
      dbReplyToFrame(reqId, true, { keys: Array.isArray(r.keys) ? r.keys : [], next: r.next == null ? null : String(r.next) });
      return;
    }
    dbReplyToFrame(reqId, false, { error: "operação desconhecida" });
  } catch (e) {
    dbReplyToFrame(reqId, false, { error: String((e && e.message) || e || "erro").slice(0, 120) });
  }
}

// The Blueprint: what the plan pass decided, shown as part of the brief so the
// user can see the shape of the build (and correct it by asking for a change).
function renderBlueprint() {
  const p = state.project;
  const plan = p && p.plan;
  if (!plan) {
    el.planBlock.hidden = true;
    return;
  }
  el.planBlock.hidden = false;
  el.planSummary.textContent = plan.summary || "";
  el.planChips.innerHTML = "";
  const row = (label, vals, chipClass) => {
    if (!vals || !vals.length) return null;
    return h("div", { class: "planRow" },
      h("div", { class: "planLabel", text: label }),
      h("div", { class: "planVals chips" },
        ...vals.map((v) => h("span", { class: "chip static" + (chipClass ? " " + chipClass : ""), text: v }))));
  };
  const rows = [
    row("Telas", plan.screens, "screen"),
    row("Recursos", plan.features),
    plan.state ? h("div", { class: "planRow" },
      h("div", { class: "planLabel", text: "Dados" }),
      h("div", { class: "planVals planMono", text: plan.state })) : null,
    plan.style ? h("p", { class: "hint", style: { marginTop: "2px" }, text: plan.style }) : null,
  ].filter(Boolean);
  el.planChips.append(...rows);
}

function openPlan() {
  const p = state.project;
  const plan = p && p.plan;
  if (!plan) return;
  const body = h("div", {},
    h("p", { class: "modalText", text: "O Lóvabou desenhou isto antes de escrever código. Cada recurso listado aqui deveria estar no projeto — peça uma mudança para adicionar, cortar ou ajustar, e reconstrua." }),
    h("div", { class: "codeBox planMono", style: { marginTop: "14px", whiteSpace: "pre-wrap", maxHeight: "46vh" }, text: plan.raw }),
  );
  modal({ title: (plan.title || "Plano"), wide: true, body, actions: [{ label: "Fechar" }] });
}

function setView(id) {
  const changed = id !== state.view;
  state.view = id;
  el.workPane.className = "view-" + id;
  syncViewUI();
  syncReviewBtn();
  if (changed) store.setSetting("view", id);
}
function syncViewUI() {
  for (const b of el.viewSeg.children) b.classList.toggle("on", b.dataset.view === state.view);
  const narrow = window.matchMedia("(max-width: 860px)").matches;
  for (const b of el.viewSeg.children) b.style.display = narrow && b.dataset.view === "split" ? "none" : "";
  // At narrow widths a window shrunk down from a split desktop layout keeps
  // `view: "split"` (the two panes just stack), which would leave the bottom tab
  // bar with nothing marked current. The preview pane is the one on top, so that
  // is what the bar reports.
  const current = narrow && state.view === "split" ? "preview" : state.view;
  for (const b of el.mobileTabs.children) {
    b.classList.toggle("on", el.app.classList.contains("pane-brief") ? b.dataset.mtab === "brief" : b.dataset.mtab === current);
  }
}

function setDevice(id) {
  const changed = id !== state.device;
  state.device = id;
  syncDeviceUI();
  applyDevice();
  measureSoon();
  if (changed) store.setSetting("device", id);
}

// Re-measure the preview a beat after layout settles (device switches, window
// resizes) so the layout audit reflects the size the app is actually shown at.
const measureSoon = debounce(() => {
  if (preview && state.project && state.project.code) preview.measure();
}, 320);
function syncDeviceUI() {
  for (const b of el.deviceSeg.children) b.classList.toggle("on", b.dataset.device === state.device);
}

function setMobilePane(id) {
  setShellPane(id === "brief");
  if (id !== "brief") setView(id);
  syncViewUI();
}

// Which half of the brief pane a phone is showing. The shell class drives the
// layout; the matching body class tells the fixed toast stack how much bottom
// chrome (the pinned Build/Stop bar in the brief half, the composer in the chat
// half) it has to clear.
function setShellPane(brief) {
  el.app.classList.toggle("pane-brief", brief);
  el.app.classList.toggle("pane-work", !brief);
  document.body.classList.toggle("shell-brief", brief);
}

function setIdeaFilter(f) {
  state.ideaFilter = f;
  for (const b of el.ideaFilter.children) b.classList.toggle("on", b.dataset.filter === f);
  renderIdeas();
}

function renderIdeas() {
  const list = TEMPLATES.filter((t) => state.ideaFilter === "all" || t.kind === state.ideaFilter);
  el.ideaGrid.innerHTML = "";
  el.ideaGrid.append(
    ...list.map((t) =>
      h("button", { type: "button", class: "ideaCard", onclick: () => useTemplate(t) },
        h("span", { html: icon(t.icon, 17) }),
        h("b", { text: t.title }),
        h("span", { text: t.blurb })),
    ),
  );
}

function useTemplate(t) {
  el.promptInput.value = t.prompt;
  el.projTitle.value = t.title;
  setKind(t.kind);
  setStyle(t.style);
  updatePromptCount();
  el.app.classList.add("pane-brief");
  el.promptInput.focus();
  el.promptInput.setSelectionRange(0, 0);
  if (window.matchMedia("(max-width: 860px)").matches) setMobilePane("brief");
}

function updatePromptCount() {
  const n = el.promptInput.value.trim().length;
  el.promptCount.textContent = n ? n + " caracteres" : "";
}

// ── attachments ──────────────────────────────────────────────────────
// The brief can carry real source material: images the model can actually see,
// and text-like files quoted into the prompt (PDFs included — their text is
// pulled out in the browser). The AI plugin takes ONE image per call, so two or
// more images are composed into a single labelled sheet rather than being
// silently dropped. Attachments live on the project (`p.files`), so a build's
// source material is still there the next time it is opened.

const MAX_ATTACHMENTS = 6;
const MAX_IMAGES = 4;
const MAX_TEXT_FILES = 4;
const MAX_TEXT_CHARS = 24000;
const MAX_SOURCE_BYTES = 16 * 1024 * 1024;
const IMAGE_MAX_DIM = 1200;
const IMAGE_TARGET_CHARS = 250000;
const SHEET_CELL_W = 780;
const SHEET_CELL_H = 600;
const SHEET_LABEL_H = 26;

const IMAGE_EXT = /\.(png|jpe?g|webp|gif|bmp|avif|heic|heif)$/i;
const PDF_EXT = /\.pdf$/i;
const TEXT_EXT = /\.(txt|text|md|markdown|rst|json|json5|jsonc|csv|tsv|html?|xhtml|css|scss|sass|less|js|mjs|cjs|jsx|ts|tsx|vue|svelte|py|rb|go|rs|java|kt|c|h|cc|cpp|hpp|cs|php|pl|lua|r|swift|dart|sh|bash|zsh|bat|ps1|sql|xml|svg|yml|yaml|toml|ini|cfg|conf|env|properties|log|diff|patch|srt|vtt|tex|graphql|gql|proto|ipynb)$/i;
const TEXT_MIME = /^text\/|^application\/(json|xml|javascript|ecmascript|x-httpd-php|x-sh|x-yaml|x-python|sql|graphql|rtf)/i;

function filesOf() {
  return (state.project && state.project.files) || [];
}

// Model-owned extra source files (multi-file support): text files the model
// creates/rewrites via <FILE> blocks, referenced from the main document with
// <!-- FILE:name --> placeholders, inlined for preview, shipped real on export.
function docFilesOf() {
  const p = state.project;
  return (p && Array.isArray(p.docFiles) ? p.docFiles : []).filter((f) => f && docFileNameOk(f.name));
}

// What the frame (or a new tab) actually runs: the stored document with the
// project files inlined at their placeholders. The stored code keeps the
// placeholders, so repair, export and error line numbers keep working on it.
function previewDoc() {
  const p = state.project;
  if (!p || !p.code) return "";
  try {
    return assembleFiles(p.code, docFilesOf());
  } catch (e) {
    return p.code;
  }
}

function countKind(kind) {
  return filesOf().filter((f) => f.kind === kind).length;
}

function attachmentKindOf(file) {
  const name = String((file && file.name) || "");
  const type = String((file && file.type) || "").toLowerCase();
  if (type.startsWith("image/") || IMAGE_EXT.test(name)) return "image";
  if (type === "application/pdf" || PDF_EXT.test(name)) return "pdf";
  if (type.startsWith("text/") || TEXT_MIME.test(type) || TEXT_EXT.test(name)) return "text";
  return null;
}

function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => resolve(String(fr.result));
    fr.onerror = () => reject(new Error("could not read that file"));
    fr.readAsDataURL(blob);
  });
}

function decodeImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("that image could not be decoded"));
    img.src = src;
  });
}

function encodeCanvas(canvas, quality) {
  const attempt = (type, q) =>
    new Promise((resolve) => {
      try {
        canvas.toBlob((b) => resolve(b && b.type === type ? b : null), type, q);
      } catch (e) {
        resolve(null);
      }
    });
  return (async () => {
    const webp = await attempt("image/webp", quality);
    if (webp) return webp;
    const jpeg = await attempt("image/jpeg", quality);
    if (jpeg) return jpeg;
    return new Promise((resolve) => canvas.toBlob((b) => resolve(b), "image/png"));
  })();
}

// Downscale to a sane size and re-encode, dropping the quality only if the
// result is still too fat to sit comfortably in the project. (The plugin
// re-encodes again for the model — this copy is what the project keeps.)
async function makeImageRecord(file) {
  const url = URL.createObjectURL(file);
  let src;
  try {
    src = await decodeImage(url);
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  }
  const w = src.naturalWidth || src.width;
  const h = src.naturalHeight || src.height;
  if (!w || !h) throw new Error("that image could not be decoded");
  const scale = Math.min(1, IMAGE_MAX_DIM / Math.max(w, h));
  const cw = Math.max(1, Math.round(w * scale));
  const ch = Math.max(1, Math.round(h * scale));
  let quality = 0.86;
  let dataUrl = "";
  for (let i = 0; i < 4; i++) {
    const canvas = document.createElement("canvas");
    canvas.width = cw;
    canvas.height = ch;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, cw, ch);
    ctx.drawImage(src, 0, 0, cw, ch);
    const blob = await encodeCanvas(canvas, quality);
    if (!blob) break;
    dataUrl = await blobToDataUrl(blob);
    if (dataUrl.length <= IMAGE_TARGET_CHARS) break;
    quality = Math.max(0.45, quality - 0.14);
  }
  return { id: uid(), kind: "image", name: file.name || "image", size: file.size, w: cw, h: ch, dataUrl };
}

async function makeTextRecord(file) {
  const raw = await file.text();
  const truncated = raw.length > MAX_TEXT_CHARS;
  return {
    id: uid(),
    kind: "text",
    name: file.name || "file.txt",
    size: file.size,
    chars: raw.length,
    truncated,
    text: truncated ? raw.slice(0, MAX_TEXT_CHARS) : raw,
  };
}

// A PDF is just text we have to dig out first. pdf.js is loaded lazily, and its
// worker is handed over as a same-origin blob (a cross-origin worker URL is
// refused by the browser).
let pdfjsPromise = null;
function loadPdfjs() {
  if (!pdfjsPromise) {
    pdfjsPromise = (async () => {
      const pdfjs = await import("https://esm.sh/pdfjs-dist@4.6.82");
      // The worker script is fetched and handed over as a same-origin blob: a
      // cross-origin worker URL is refused by the browser outright. jsDelivr
      // serves the real (self-contained) worker file, unlike the esm.sh shim.
      const src = await fetch("https://cdn.jsdelivr.net/npm/pdfjs-dist@4.6.82/build/pdf.worker.min.mjs").then((r) => {
        if (!r.ok) throw new Error("could not load the PDF reader");
        return r.text();
      });
      pdfjs.GlobalWorkerOptions.workerSrc = URL.createObjectURL(new Blob([src], { type: "text/javascript" }));
      return pdfjs;
    })().catch((e) => {
      pdfjsPromise = null;
      throw e;
    });
  }
  return pdfjsPromise;
}

async function makePdfRecord(file) {
  const pdfjs = await loadPdfjs();
  const data = new Uint8Array(await file.arrayBuffer());
  const doc = await pdfjs.getDocument({ data, isEvalSupported: false }).promise;
  const total = doc.numPages;
  const pages = Math.min(total, 60);
  const out = [];
  for (let n = 1; n <= pages; n++) {
    const page = await doc.getPage(n);
    const content = await page.getTextContent();
    const lines = [];
    let line = "";
    let lastY = null;
    for (const it of content.items) {
      if (typeof it.str !== "string") continue;
      const y = it.transform ? it.transform[5] : null;
      if (lastY != null && y != null && Math.abs(y - lastY) > 2 && line.trim()) {
        lines.push(line.replace(/\s+$/, ""));
        line = "";
      }
      line += it.str;
      if (it.hasEOL && line.trim()) {
        lines.push(line.replace(/\s+$/, ""));
        line = "";
      }
      if (y != null) lastY = y;
    }
    if (line.trim()) lines.push(line.replace(/\s+$/, ""));
    out.push("--- page " + n + " ---\n" + lines.join("\n").replace(/\n{3,}/g, "\n\n"));
    try { page.cleanup(); } catch (e) {}
  }
  try { doc.destroy(); } catch (e) {}
  const raw = out.join("\n\n");
  const truncated = raw.length > MAX_TEXT_CHARS || pages < total;
  return {
    id: uid(),
    kind: "text",
    via: "pdf",
    name: file.name || "document.pdf",
    size: file.size,
    chars: raw.length,
    truncated,
    text: truncated ? raw.slice(0, MAX_TEXT_CHARS) : raw,
  };
}

// Several images, one attachment: a contact sheet with each image in its own
// labelled cell. Keeps the model's single-image budget useful instead of
// throwing away everything after the first file.
async function buildContactSheet(recs) {
  const n = recs.length;
  const cols = n <= 1 ? 1 : n <= 4 ? 2 : 3;
  const rows = Math.ceil(n / cols);
  const canvas = document.createElement("canvas");
  canvas.width = cols * SHEET_CELL_W;
  canvas.height = rows * (SHEET_CELL_H + SHEET_LABEL_H);
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  for (let i = 0; i < n; i++) {
    const ox = (i % cols) * SHEET_CELL_W;
    const oy = Math.floor(i / cols) * (SHEET_CELL_H + SHEET_LABEL_H);
    const img = await decodeImage(recs[i].dataUrl);
    const iw = img.naturalWidth || img.width;
    const ih = img.naturalHeight || img.height;
    const s = Math.min(SHEET_CELL_W / iw, SHEET_CELL_H / ih, 1);
    const dw = Math.max(1, Math.round(iw * s));
    const dh = Math.max(1, Math.round(ih * s));
    ctx.drawImage(img, ox + Math.round((SHEET_CELL_W - dw) / 2), oy + Math.round((SHEET_CELL_H - dh) / 2), dw, dh);
    ctx.fillStyle = "#f2f4f9";
    ctx.fillRect(ox, oy + SHEET_CELL_H, SHEET_CELL_W, SHEET_LABEL_H);
    ctx.fillStyle = "#5b6580";
    ctx.font = "600 15px Inter, system-ui, sans-serif";
    ctx.textBaseline = "middle";
    ctx.fillText(`Image ${i + 1} — ${recs[i].name}`, ox + 10, oy + SHEET_CELL_H + SHEET_LABEL_H / 2, SHEET_CELL_W - 20);
    ctx.strokeStyle = "rgba(16,22,40,.2)";
    ctx.strokeRect(ox + 0.5, oy + 0.5, SHEET_CELL_W - 1, SHEET_CELL_H + SHEET_LABEL_H - 1);
  }
  const blob = await encodeCanvas(canvas, 0.88);
  if (!blob) throw new Error("could not lay out the attached images");
  return blob;
}

// What rides beside the instruction as a real attachment. `[]` when there is
// nothing to show, otherwise exactly one blob.
async function attachImagesForAI() {
  const imgs = filesOf().filter((f) => f.kind === "image" && f.dataUrl);
  if (!imgs.length) return [];
  try {
    return imgs.length === 1 ? [dataUrlToBlob(imgs[0].dataUrl)] : [await buildContactSheet(imgs)];
  } catch (e) {
    addLog({ level: "warn", text: "Não deu para preparar a imagem anexada: " + shortError(e && e.message) });
    return [];
  }
}

function setAttachBusy(on) {
  if (!el.btnAttach) return;
  el.btnAttach.disabled = !!on;
  el.btnAttach.classList.toggle("on", !!on);
  el.btnAttach.innerHTML = on ? '<span class="spinner" style="width:12px;height:12px"></span>' : icon("paperclip", 15) + " Anexar";
}

function renderAttachments() {
  const box = el.attachChips;
  if (!box) return;
  const files = filesOf();
  box.innerHTML = "";
  box.hidden = !files.length;
  for (const f of files) {
    const chip = h("span", { class: "attachChip", title: f.kind === "image" ? "A IA pode ver esta imagem" : "A IA lê este arquivo" });
    if (f.kind === "image") {
      const img = h("img", { class: "thumb", alt: "" });
      img.src = f.dataUrl;
      chip.append(img);
    } else {
      chip.append(h("span", { class: "fIcon", html: icon(f.via === "pdf" ? "doc" : "note", 15) }));
    }
    const meta = h("span", { class: "meta" },
      h("span", { class: "nm", text: f.name }),
      h("span", {
        class: "sz",
        text: f.kind === "image" ? f.w + " × " + f.h : bytes(f.chars || f.size) + (f.truncated ? " · cortado" : ""),
      }),
    );
    chip.append(meta);
    const x = h("button", { type: "button", class: "x", title: "Remover", "aria-label": "Remover " + f.name, html: icon("x", 12) });
    x.addEventListener("click", (e) => {
      e.preventDefault();
      removeAttachment(f.id);
    });
    chip.append(x);
    box.append(chip);
  }
  // Two or more attachments is the point at which removing them one by one
  // becomes a chore, so offer the sweep.
  if (files.length > 1) {
    box.append(h("button", {
      type: "button", class: "miniBtn", title: "Remover todos os anexos",
      onclick: () => clearAttachments(),
    }, "Limpar tudo"));
  }
}

function removeAttachment(id) {
  const p = state.project;
  if (!p || !p.files) return;
  p.files = p.files.filter((f) => f.id !== id);
  renderAttachments();
  save({ silent: true });
}

function clearAttachments() {
  const p = state.project;
  if (!p || !p.files || !p.files.length) return;
  p.files = [];
  renderAttachments();
  save({ silent: true });
  toast("Anexos removidos.", "info", 2400);
}

async function addAttachments(list) {
  const p = state.project;
  const incoming = [...(list || [])].filter((f) => f && typeof f === "object");
  if (!p || !incoming.length) return;
  if (!p.files) p.files = [];
  const skipped = [];
  let added = 0;
  setAttachBusy(true);
  try {
    for (const file of incoming) {
      if (p.files.length >= MAX_ATTACHMENTS) {
        skipped.push(file.name + " — só " + MAX_ATTACHMENTS + " anexos por vez");
        continue;
      }
      if (file.size > MAX_SOURCE_BYTES) {
        skipped.push(file.name + " — maior que " + bytes(MAX_SOURCE_BYTES));
        continue;
      }
      const kind = attachmentKindOf(file);
      if (!kind) {
        skipped.push(file.name + " — eu leio imagens, texto/código e PDFs");
        continue;
      }
      if (kind === "image" && countKind("image") >= MAX_IMAGES) {
        skipped.push(file.name + " — até " + MAX_IMAGES + " imagens");
        continue;
      }
      if (kind !== "image" && countKind("text") >= MAX_TEXT_FILES) {
        skipped.push(file.name + " — até " + MAX_TEXT_FILES + " arquivos");
        continue;
      }
      try {
        const rec = kind === "image" ? await makeImageRecord(file) : kind === "pdf" ? await makePdfRecord(file) : await makeTextRecord(file);
        if (rec.kind !== "image" && !String(rec.text || "").trim()) {
          skipped.push(rec.name + " — sem texto legível");
          continue;
        }
        p.files.push(rec);
        added++;
        renderAttachments();
      } catch (e) {
        skipped.push(file.name + " — " + shortError((e && e.message) || "não foi possível ler"));
      }
    }
  } finally {
    setAttachBusy(false);
  }
  if (added) {
    toast(added === 1 ? "Anexado — a IA vai ler." : added + " arquivos anexados — a IA vai ler.", "success", 3000);
    save({ silent: true });
  }
  if (skipped.length) toast(skipped.slice(0, 3).join(" · "), "error", 6200);
}

// ── theme ────────────────────────────────────────────────────────────
function applyTheme(t) {
  document.documentElement.classList.toggle("theme-light", t === "light");
  el.btnTheme.innerHTML = icon(t === "light" ? "sun" : "moon", 17);
  try { localStorage.setItem(THEME_KEY, t); } catch (e) {}
}
function toggleTheme() {
  const next = document.documentElement.classList.contains("theme-light") ? "dark" : "light";
  applyTheme(next);
  store.setSetting("theme", next);
}
function savedTheme() {
  try {
    const t = localStorage.getItem(THEME_KEY);
    if (t) return t;
  } catch (e) {}
  return "dark";
}

// ── preview ──────────────────────────────────────────────────────────
let preview = null;

function warnOnce(text) {
  if (state.logs.some((l) => l.level === "warn" && l.text === text)) return;
  addLog({ level: "warn", text });
}

function auditPreview() {
  const r = state.report;
  const p = state.project;
  if (!r || !p || !p.code) return;
  const text = String(r.text || "").trim();
  if ((r.nodes | 0) < 3 && !text) {
    // React mounts late: the CDN scripts (React, Babel) load and compile AFTER
    // the page reports ready, so the first report of a React document is
    // routinely blank while the app simply hasn't mounted yet. Repairing that
    // would spend the repair budget (and risk breaking good code) on nothing —
    // so the first blank for a revision only schedules one re-measure a few
    // seconds later. Only a STILL-blank second report is treated as broken.
    if ((p.stack || state.stack) === "react" && state.blankRecheckRev !== state.codeRev) {
      state.blankRecheckRev = state.codeRev;
      const rev = state.codeRev;
      setTimeout(() => {
        if (state.project === p && state.codeRev === rev && preview) preview.measure();
      }, 7000);
      return;
    }
    warnOnce("A prévia carregou mas não mostra conteúdo visível — o documento pode estar vazio ou o script falhou antes de renderizar.");
    if (String(p.code || "").length > 1500) {
      maybeAutoFix("The document loaded but rendered nothing visible: fewer than 3 elements and no text content.", "blank");
    }
    return;
  }
  if (r.dupIds && r.dupIds.length) {
    warnOnce("ids duplicados no HTML: " + r.dupIds.join(", ") + " — getElementById pega só o primeiro, então ouvintes e estilos podem acertar o elemento errado.");
  }
  if (r.sw && r.w) {
    const over = r.sw - r.w;
    if (over > 6 && over / r.w > 0.02) {
      warnOnce("Verificação de layout: o conteúdo está " + Math.round((over / r.w) * 100) + "% mais largo que o quadro de " + r.w + "px, então rola para o lado. Deveria se ajustar para caber.");
    }
  }
}

function handlePreviewMessage(d) {
  // Every message the preview runtime posts is stamped with the id of the
  // project its document was built for. A frame that has just been given a new
  // document can still deliver its last few messages (a queued localStorage
  // write, a debounced trace, a late error) — and those belong to the document
  // that is gone, not the one on screen. Attributing them to whatever project
  // was opened a moment later is how a dying frame writes its keys into another
  // build's saved data, shows its errors in another build's output panel, and
  // triggers an auto-repair of code it has never seen.
  const cur = state.project && state.project.id;
  if (d.id && cur && d.id !== cur) return;
  if (d.type === "ready") {
    state.report = d.data || null;
    el.loadBar.hidden = true;
    auditPreview();
    // A load that rendered real content with zero errors closes the incident:
    // the next error starts a new episode with a fresh repair budget AND a
    // fresh cumulative growth baseline. Blank loads deliberately do NOT
    // reset — a blank page that never logs is exactly the loop this would
    // otherwise re-arm.
    const rep = state.report || {};
    if (!errorCount() && (String(rep.text || "").trim() || (rep.nodes | 0) >= 3)) {
      state.autoFixCount = 0;
      state.repairEpisode = null;
    }
    setStatus();
  } else if (d.type === "pick") {
    // One-shot element picking: the runtime captured a click and reports what
    // was clicked. It lands in the chat box as the subject of the next change
    // — the turn already sees the code and the runtime, so a short
    // description is all it needs to find the element.
    disarmPick();
    const info = String((d.data && d.data.desc) || "elemento").slice(0, 120);
    if (el.chatInput) {
      el.chatInput.value = `Sobre ${info}: `;
      chatGrow();
    }
    setPane("chat");
    if (el.chatInput) el.chatInput.focus();
    toast("Elemento \"" + info + "\" na mira — descreva a mudança.", "info", 3600);
  } else if (d.type === "console") {
    addLog(d.data || {});
    if ((d.data || {}).level === "error") maybeAutoFix((d.data || {}).text);
  } else if (d.type === "trace") {
    const items = (d.data && d.data.items) || [];
    if (Array.isArray(items)) {
      state.trace = items.slice(-40);
      setStatus();
    }
  } else if (d.type === "store") {
    applyStoreOp(d.data || {}, d.id);
  } else if (d.type === "db") {
    routeDbMessage(d);
  }
}

function applyDevice() {
  const dev = DEVICES.find((x) => x.id === state.device) || DEVICES[0];
  const wrap = el.deviceWrap;
  const frame = el.deviceFrame;
  const scroll = el.stageScroll;
  if (!dev.w) {
    wrap.classList.add("fill");
    frame.classList.add("plain");
    wrap.style.width = "100%";
    wrap.style.height = "100%";
    frame.style.width = "100%";
    frame.style.height = "100%";
    frame.style.transform = "none";
    scroll.style.padding = "0";
    return;
  }
  wrap.classList.remove("fill");
  frame.classList.remove("plain");
  scroll.style.padding = "";
  const availW = Math.max(120, scroll.clientWidth - 40);
  const availH = Math.max(120, scroll.clientHeight - 40);
  const totalW = dev.w;
  const totalH = dev.h + CHROME_H;
  const scale = Math.min(1, availW / totalW, availH / totalH);
  wrap.style.width = Math.round(totalW * scale) + "px";
  wrap.style.height = Math.round(totalH * scale) + "px";
  frame.style.width = totalW + "px";
  frame.style.height = totalH + "px";
  frame.style.transform = "scale(" + scale + ")";
}

function compileForPreview(html) {
  // The builder ships JSX source (what the model writes and the edit pipeline
  // repairs), but the preview runs it COMPILED: in-browser Babel costs seconds
  // on every load, flashes a console warning, and reports a blank page while
  // it works. Compiling here — once per revision, in milliseconds — removes
  // all three, and the frame no longer needs the Babel CDN script at all.
  // p.code stays JSX; only the frame gets the compiled document. (Trade-off:
  // a runtime error in compiled code maps back to source lines only
  // approximately — region ranking by keywords still applies. Syntax stays
  // exact, because checkReactSyntax keeps validating the JSX source.)
  try {
    const B = window.Babel;
    if (!B) return null;
    const src = String(html || "");
    const m = src.match(/<script\b[^>]*text\/babel[^>]*>([\s\S]*?)<\/script\s*>/i);
    if (!m) return null;
    const out = B.transform(m[1], { presets: ["react"], filename: "app.jsx" });
    const code = out && out.code;
    if (!code || !code.trim()) return null;
    // A function replacer: the compiled code may hold `$` patterns that a
    // string replacement would expand.
    let next = src.replace(m[0], () => `<script data-lovabou-compiled="jsx">\n${code}\n</script>`);
    next = next.replace(/<script\b[^>]*\bbabel(?:\.min)?\.js[^>]*>\s*<\/script\s*>\s*/i, "");
    return next;
  } catch (e) {
    return null;
  }
}

function upgradePreviewIfRaw() {
  // The frame loaded before the compiler arrived (Babel loads lazily): swap
  // the raw document for the compiled one, silently — same revision, no new
  // version, no log noise.
  const p = state.project;
  if (!p || !p.code || (p.stack || state.stack) !== "react") return;
  if (state.previewCompiledRev === state.codeRev) return;
  const compiled = compileForPreview(previewDoc());
  if (!compiled) return;
  state.previewCompiledRev = state.codeRev;
  preview.load(compiled, { id: p.id, seed: state.appData[p.id] || {} });
}

// The first thing wrong with the document's code, as {sig, msg}, or null when
// nothing checkable is wrong (or nothing is checkable right now). React:
// compile the text/babel block with the builder's Babel. Vanilla: parse each
// classic inline <script> with `new Function` — parse-only, never runs.
// Module scripts are skipped (`new Function` cannot parse import/export, and
// a false positive here would discard a good repair). Used by the repair
// guard below — never by the model-facing paths, which keep their exact
// error messages.
function docErrorOf(html) {
  try {
    const src = String(html || "");
    const m = src.match(/<script\b[^>]*text\/babel[^>]*>([\s\S]*?)<\/script\s*>/i);
    if (m) {
      const B = window.Babel;
      if (!B) return null;
      try {
        B.transform(m[1], { presets: ["react"], filename: "app.jsx" });
        return null;
      } catch (e) {
        const msg = String((e && e.message) || e);
        return { sig: errorSig(msg), msg };
      }
    }
    const bodies = [];
    const re = /<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi;
    let s;
    while ((s = re.exec(src))) {
      const attrs = s[1] || "";
      if (/src\s*=/i.test(attrs)) continue;
      if (/type\s*=\s*["']?(module|text\/babel)/i.test(attrs)) continue;
      if (!s[2].trim()) continue;
      bodies.push(s[2]);
    }
    if (!bodies.length) return null;
    for (const body of bodies) {
      if (/^\s*(import|export)\b/m.test(body)) continue;
      try {
        new Function(body);
      } catch (e0) {
        // Top-level await is legal in a classic script but not inside the
        // `new Function` wrapper — retry as async before calling it broken.
        try {
          new (Object.getPrototypeOf(async function () {}).constructor)(body);
          continue;
        } catch (e) {
          const msg = String((e && e.message) || e0);
          return { sig: errorSig(msg), msg };
        }
      }
    }
    return null;
  } catch (e) {
    return null;
  }
}

function compilesJsx(html) {
  // Kept for the console/tests: true/false/unknown (null when there is
  // nothing to compile or no compiler loaded yet).
  return docErrorOf(html) ? false : true;
}

// A repair that leaves the document worse than it found it is not progress —
// it is how a fixable one-line syntax error turns into thirty versions of
// junk (a duplicated handler appended instead of a paren fixed). The model
// repairs blind (it cannot run the code), so the builder enforces the bar
// instead. For either stack: a repair that breaks a document which parsed
// before is discarded; a repair that keeps the SAME error while growing the
// document is discarded (that is the failure mode — re-emitting code around
// the bug instead of fixing the line); a repair that is still broken and grew
// past the per-repair allowance is discarded (genuine fixes are a line or
// two). Anything else lands, and the document is otherwise kept byte-identical
// when a repair is refused.
function guardRepairEdits(before, after) {
  let beforeErr = null;
  let afterErr = null;
  try {
    beforeErr = docErrorOf(before);
    afterErr = docErrorOf(after);
  } catch (e) {
    return { ok: true };
  }
  if (beforeErr === null && afterErr === null) return { ok: true };
  if (afterErr === null) return { ok: true };
  if (beforeErr === null) return { ok: false, reason: "o documento funcionava antes e quebraria depois" };
  if (afterErr.sig && afterErr.sig === beforeErr.sig && String(after || "").length > String(before || "").length) {
    return { ok: false, reason: "o erro é o mesmo e o documento cresceu no processo" };
  }
  if (String(after || "").length > String(before || "").length * 1.02 + 150) {
    return { ok: false, reason: "continuaria quebrado e cresceu no processo" };
  }
  return { ok: true };
}

// The episode-level landing check: per-repair caps compound across the runaway
// sequences this guard exists for (five repairs at +2% each are +10%), so one
// episode of consecutive repairs without an intervening success gets a single
// cumulative ceiling — 4% of its starting size or 500 chars, whichever is
// larger. Past it the repair is discarded, the episode ends, and the user is
// asked to describe the problem in the chat instead of funding another round.
function repairLanding(doc, code) {
  const guard = guardRepairEdits(doc, code);
  if (!guard.ok) return guard;
  const ep = state.repairEpisode;
  if (ep) {
    const cap = Math.max(500, ep.baseLen * 0.04);
    if (code.length - ep.baseLen > cap) {
      return { ok: false, reason: "cresceu demais sem consertar (limite do episódio)", endEpisode: true };
    }
  }
  return { ok: true };
}

// The episode live for this project, or null. Episodes never survive a
// project switch — the size baseline and the rollback code belong to another
// document, so a mismatch retires the episode instead of spending its budget.
function repairEp(p) {
  const ep = state.repairEpisode;
  if (ep && p && ep.id === p.id) return ep;
  state.repairEpisode = null;
  return null;
}

// Whether an AUTOMATIC repair may start for these errors. Manual retries
// (force) always run — the user asked. Returns null to proceed, otherwise a
// verdict: { stop } parks the loop with an escalation (the previous repair
// already landed and left exactly this error, so another blind attempt would
// do what it did), { rollback, baseCode } additionally restores the document
// from before the episode started (two consecutive repairs landed and the
// document never parsed — the loop is not converging, so its damage is
// undone instead of kept).
function autoRepairGate(errors, p) {
  const ep = repairEp(p);
  if (!ep) return null;
  const sig = errorSig(errors);
  if ((ep.failed | 0) >= 2) return { rollback: true, baseCode: ep.baseCode, sig };
  if ((ep.failed | 0) >= 1 && ep.failedSig && ep.failedSig === sig) return { stop: true, sig };
  return null;
}

// Score a repair that passed the landing check: still syntactically broken
// extends the failure streak (keeping the leftover error's signature);
// parsing clean counts as progress and zeroes it. A React document whose
// compiler is not loaded yet cannot be judged, so it leaves the streak
// untouched rather than clearing it on no evidence.
function noteRepairLanding(before, after, p) {
  let ep = repairEp(p);
  if (!ep) {
    if (!p || !before) return;
    ep = state.repairEpisode = {
      baseLen: String(before).length, baseCode: String(before),
      id: p.id, failed: 0, failedSig: null,
    };
  }
  const stack = (p && p.stack) || state.stack;
  if (stack === "react" && !window.Babel) return;
  let still = null;
  try { still = docErrorOf(after); } catch (e) { still = null; }
  if (still) { ep.failed = (ep.failed | 0) + 1; ep.failedSig = still.sig || null; }
  else { ep.failed = 0; ep.failedSig = null; }
}

function loadPreview() {
  const p = state.project;
  const has = !!(p && p.code);
  el.emptyState.hidden = has;
  clearLogs();
  // A fresh document means the old interaction trace refers to elements that no
  // longer exist, so it is dropped with the log rather than mixed in. The last
  // layout report goes with it, so the status bar and the layout audit never
  // describe the previous document while the new one is still loading.
  state.trace = [];
  state.report = null;
  if (!has) {
    preview.clear();
    el.chromeUrl.textContent = "nada construído ainda";
    state.previewCompiledRev = -1;
    disarmPick();
    return;
  }
  el.chromeUrl.textContent = fileName();
  el.loadBar.hidden = false;
  const assembled = previewDoc();
  const compiled = (p.stack || state.stack) === "react" ? compileForPreview(assembled) : null;
  preview.load(compiled || assembled, { id: p.id, seed: state.appData[p.id] || {} });
  state.previewCompiledRev = compiled ? state.codeRev : -1;
  disarmPick();
  applyDevice();
}

// The generated app's own storage is the one thing in a project whose size the
// app itself controls, and the preview runtime mirrors every write into the
// project so it survives a reload. A runaway write — a data URL per keystroke,
// an ever-growing array, a log that is never trimmed — would otherwise bloat the
// project and this browser's storage with nothing on screen to explain why. So
// the mirror holds the same ceiling a real localStorage would give it: past that
// the write fails, exactly as it would on a full quota, and says so once.
const APPDATA_MAX_VALUE = 2000000;
const APPDATA_MAX_TOTAL = 5000000;

// What a write costs against that ceiling: the value itself, and the project's
// total once it replaces whatever was stored under the same key.
function appDataCost(id, k, v) {
  const cur = state.appData[id] || {};
  let total = 0;
  for (const key of Object.keys(cur)) {
    if (key === k) continue;
    total += key.length + String(cur[key] || "").length;
  }
  return { value: v.length, total: total + k.length + v.length };
}

async function applyStoreOp(d, fromId) {
  const id = fromId || (state.project && state.project.id);
  if (!id || state.removedIds.has(id)) return;
  if (!state.appData[id]) state.appData[id] = {};
  if (d.op === "set") {
    const k = String(d.k);
    // Setting `__proto__` would change the mirror's prototype, not store a key.
    if (k === "__proto__") return;
    const v = String(d.v == null ? "" : d.v);
    const cost = appDataCost(id, k, v);
    if (cost.value > APPDATA_MAX_VALUE || cost.total > APPDATA_MAX_TOTAL) {
      warnOnce(
        "O app pediu para guardar mais do que o Lóvabou mantém (" + bytes(APPDATA_MAX_TOTAL) +
        " por projeto, o mesmo limite do armazenamento local do navegador). Os maiores dados não estão sendo salvos com o projeto.",
      );
      return;
    }
    state.appData[id][k] = v;
  } else if (d.op === "del") delete state.appData[id][d.k];
  else if (d.op === "clear") state.appData[id] = {};
  persistAppData(id);
}

// One pending write per project, flushed together on a short debounce. A single
// shared debounce would drop the pending write for one build the moment another
// build's preview wrote anything, because a debounce only ever holds one timer —
// and the build whose write is dropped is the one the user just navigated away
// from. Flushed on pagehide too (see wireEvents), so the last write before the
// tab closes is not lost either.
const appDataDirty = new Set();
let appDataTimer = null;

function persistAppData(id) {
  if (!id || state.removedIds.has(id)) return;
  appDataDirty.add(id);
  if (appDataTimer) return;
  appDataTimer = setTimeout(flushAppData, 700);
}

function flushAppData() {
  if (appDataTimer) { clearTimeout(appDataTimer); appDataTimer = null; }
  const ids = [...appDataDirty];
  appDataDirty.clear();
  for (const id of ids) {
    if (state.removedIds.has(id)) continue;
    // setAppData reports rather than throws, so a full quota surfaces here as a
    // single warning instead of as silent data loss.
    Promise.resolve(store.setAppData(id, state.appData[id] || {})).then((ok) => {
      if (ok === false) warnOnce("Não deu para salvar os dados do seu app — o navegador está sem espaço.");
    }).catch(() => {});
  }
}

// ── output log ───────────────────────────────────────────────────────
function clearLogs() {
  state.logs = [];
  renderLogs();
}

function addLog(entry) {
  state.logs.push({ level: entry.level || "log", text: String(entry.text || ""), at: Date.now() });
  if (state.logs.length > MAX_LOGS) state.logs.shift();
  scheduleLogRender();
}

// React syntax safety net. A JSX compile error fails almost silently in the
// preview (the browser just ignores text/babel, and the frame only reports a
// detail-free "Script error"), so the repair pass would have nothing precise
// to work with. Compiling here — in the builder, where Babel reports real
// line numbers — turns it into an exact, repairable error instead.
let babelPromise = null;
function loadBabel() {
  if (!babelPromise) {
    babelPromise = new Promise((resolve, reject) => {
      if (window.Babel) return resolve(window.Babel);
      const s = document.createElement("script");
      s.src = "https://cdn.jsdelivr.net/npm/@babel/standalone@7.24.7/babel.min.js";
      s.onload = () => resolve(window.Babel);
      s.onerror = () => reject(new Error("babel load failed"));
      document.head.append(s);
    }).catch((e) => { babelPromise = null; throw e; });
  }
  return babelPromise;
}

function babelBlockOf(code) {
  const src = String(code || "");
  const m = src.match(/<script\b[^>]*text\/babel[^>]*>([\s\S]*?)<\/script\s*>/i);
  if (!m) return null;
  const tagEnd = src.indexOf(">", m.index);
  const startLine = src.slice(0, tagEnd < 0 ? m.index : tagEnd).split("\n").length + 1;
  return { jsx: m[1], startLine };
}

async function checkReactSyntax(rev) {
  const p = state.project;
  if (!p || (p.stack || state.stack) !== "react" || !p.code || !p.code.includes("text/babel")) return;
  let B;
  try { B = await loadBabel(); } catch (e) { return; }
  if (state.generating || !state.project || state.project !== p || state.codeRev !== rev) return;
  const blk = babelBlockOf(p.code);
  if (!blk) return;
  let msg = "";
  try {
    B.transform(blk.jsx, { presets: ["react"], filename: "app.jsx" });
    // Syntactically healthy again: whatever incident burned the repair budget
    // is over, so the next runtime error gets a fresh budget and a fresh
    // cumulative growth baseline.
    state.autoFixCount = 0;
    state.repairEpisode = null;
    return;
  } catch (e) {
    msg = String((e && e.message) || e).slice(0, 900);
  }
  if (state.generating || !state.project || state.project !== p || state.codeRev !== rev) return;
  // Map the block-relative (line:col) onto the document the repair pass sees.
  // The repair ranks regions by an about:srcdoc line, which counts the injected
  // preview runtime — so the reported line is shifted by RUNTIME_NEWLINES.
  let where = "";
  const lm = msg.match(/\((\d+):(\d+)\)/);
  if (lm) {
    const docLine = blk.startLine + (parseInt(lm[1], 10) - 1);
    where = ` The error is at about:srcdoc:${docLine + RUNTIME_NEWLINES}:${lm[2]} — start there.`;
  }
  addLog({ level: "error", text: "JSX não compilou: " + msg.split("\n")[0] });
  toast("O JSX tem um erro de sintaxe — pedindo a correção…", "info", 4200);
  autoFix("Babel failed to compile the text/babel block:\n" + msg + "." + where, { force: false });
}

const scheduleLogRender = (() => {
  let queued = false;
  return () => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => {
      queued = false;
      renderLogs();
    });
  };
})();

function renderLogs() {
  const errors = errorCount();
  if (errors) {
    el.logCount.hidden = false;
    el.logCount.textContent = String(errors);
  } else {
    el.logCount.hidden = true;
  }
  syncErrPill();
  if (el.logList.hidden) return;
  // Whether to follow the tail is decided BEFORE the list is rebuilt: a log that
  // arrives while the user is scrolled up reading an earlier error must not
  // yank them back to the bottom.
  const near = el.logList.scrollHeight - el.logList.scrollTop - el.logList.clientHeight < 60;
  el.logList.innerHTML = "";
  if (!state.logs.length) {
    el.logList.append(h("div", { class: "codePlaceholder", text: "Nada registrado ainda. A saída do console e os erros do seu app aparecem aqui." }));
    return;
  }
  el.logList.append(
    ...state.logs.slice(-200).map((l) =>
      h("div", { class: "logRow " + l.level },
        h("span", { class: "lv", text: l.level === "debug" ? "debug" : l.level }),
        h("span", { class: "msg", text: l.text })),
    ),
    h("div", { class: "logFoot" },
      h("span", { class: "hint", style: { flex: "1 1 auto" }, text: state.logs.length + (state.logs.length === 1 ? " linha" : " linhas") + " capturadas" }),
      h("button", { class: "miniBtn", type: "button", title: "Limpar esta saída", onclick: () => clearLogs() }, "Limpar")),
  );
  if (near) el.logList.scrollTop = el.logList.scrollHeight;
}

function errorCount() {
  return state.logs.filter((l) => l.level === "error").length;
}

// The pill over the preview. Its visibility depends on which code tab is
// showing, so it is recomputed both when the log changes and when the tab does
// — otherwise an error that arrived while Output was open leaves the pill
// hidden after switching back to Code.
function syncErrPill() {
  const errors = errorCount();
  const show = errors > 0 && state.codeTab !== "log" && !!(state.project && state.project.code);
  el.errPill.hidden = !show;
  if (!show) return;
  el.errPill.classList.remove("ok");
  el.errPill.innerHTML = "";
  el.errPill.append(
    h("button", { class: "errPillMain", type: "button", title: "Abrir o painel de saída" },
      h("span", { html: icon("alert", 14) }),
      h("span", { text: errors + (errors === 1 ? " erro" : " erros") + " — ver saída" })),
    h("button", { class: "fixBtn", type: "button", title: "Pedir ao Lóvabou para achar e corrigir", text: "Corrigir automaticamente" }),
  );
}

state.codeTab = "code";

// The "Review the code for problems" control in the work bar. It is only
// meaningful once there is a document, and it must not be clickable while a run
// owns the model — so its state is derived from the project and the run rather
// than set by hand in three places. Derived from state, so it is refreshed
// wherever `setStatus()` already runs (which is everywhere the app changes).
function syncReviewBtn() {
  if (!el.btnReview) return;
  const has = !!(state.project && state.project.code);
  el.btnReview.hidden = !has;
  el.btnReview.disabled = !!state.generating;
  el.btnReview.title = state.generating
    ? "O Lóvabou está trabalhando — um momento"
    : "Revisar o código e corrigir problemas";
}

function syncPickBtn() {
  if (!el.btnPick) return;
  const has = !!(state.project && state.project.code);
  el.btnPick.hidden = !has;
  el.btnPick.disabled = !has || !!state.generating;
  el.btnPick.classList.toggle("on", !!state.picking);
  el.btnPick.title = state.picking
    ? "Clique num elemento da prévia — ou clique aqui para cancelar a seleção"
    : "Selecionar um elemento da prévia para pedir uma mudança nele";
}

function disarmPick() {
  if (preview && state.picking) preview.unpick();
  if (!state.picking) { syncPickBtn(); return; }
  state.picking = false;
  syncPickBtn();
}

function togglePick() {
  const p = state.project;
  if (state.generating) return;
  if (!p || !p.code) {
    toast("Construa algo primeiro — depois selecione um elemento.", "info", 2600);
    return;
  }
  if (state.picking) {
    disarmPick();
    toast("Seleção cancelada.", "info", 1800);
    return;
  }
  state.picking = true;
  syncPickBtn();
  if (preview) preview.pick();
  toast("Clique num elemento da prévia — ele vem parar no chat.", "info", 3200);
}

// Copy, download, reload and open-in-tab need a document to act on. Without one
// each is a button that silently does nothing when pressed, which reads as
// broken — so they are taken out of play until there is a document to act on.
// Derived from state, so it is refreshed wherever setStatus() runs.
function syncDocActions() {
  const has = !!(state.project && state.project.code);
  const onCode = has && (state.codeTab === "code" || state.codeTab.startsWith("file:"));
  if (el.btnCopy) el.btnCopy.hidden = !onCode;
  if (el.btnDownload) el.btnDownload.hidden = !onCode;
  if (el.btnReload) el.btnReload.disabled = !has;
  if (el.btnOpenTab) el.btnOpenTab.disabled = !has;
}

// Run the audit pass on demand. It is the same region-by-region code review a
// Max-depth build ends with, but the user decides when: the most useful moment
// is after they have actually used the app, because the pass is then handed the
// interaction trace as well as the code and any runtime errors.
function reviewCode() {
  const p = state.project;
  if (state.generating) return;
  if (!p || !p.code) {
    toast("Construa algo primeiro — depois eu reviso.", "info", 2800);
    return;
  }
  state.chatReveal = true;
  toast("Lendo seu app em busca de problemas…", "info", 3800);
  runPipeline("audit");
}

function setCodeTab(tab) {
  state.codeTab = tab;
  const isFile = tab.startsWith("file:");
  const file = isFile ? docFilesOf().find((f) => "file:" + f.name === tab) : null;
  if (isFile && !file) { state.codeTab = tab = "code"; }
  for (const b of el.codeTabs.children) {
    const key = b.dataset.file ? "file:" + b.dataset.file : b.dataset.code;
    b.classList.toggle("on", state.codeTab === key);
  }
  el.logList.hidden = state.codeTab !== "log";
  el.codeView.hidden = state.codeTab === "log" || state.editing;
  el.codeEdit.hidden = !(state.editing && (state.codeTab === "code" || (isFile && !!file)));
  el.btnEdit.hidden = state.codeTab === "log";
  el.codeStats.hidden = state.codeTab === "log";
  if (state.codeTab === "log") renderLogs();
  else if (state.codeTab === "code") renderCode(state.codeRaw, { highlight: true });
  else if (file) renderFileView(file);
  syncDocActions();
  syncErrPill();
}

// One tab per project file, between Código and Saída. Code/logs buttons are
// static (the log badge element is referenced by id), file buttons come and go.
function renderFileTabs() {
  const files = docFilesOf();
  for (const b of [...el.codeTabs.querySelectorAll("button[data-file]")]) b.remove();
  const logBtn = el.codeTabs.querySelector('button[data-code="log"]');
  for (const f of files) {
    const b = document.createElement("button");
    b.dataset.file = f.name;
    b.textContent = f.name.length > 18 ? "…" + f.name.slice(-17) : f.name;
    b.title = f.name + " (arquivo do projeto — edite pelo chat ou pelo botão Editar)";
    b.addEventListener("click", () => setCodeTab("file:" + f.name));
    el.codeTabs.insertBefore(b, logBtn);
  }
  if (state.codeTab.startsWith("file:") && !files.some((f) => "file:" + f.name === state.codeTab)) {
    state.codeTab = "code";
  }
  for (const b of el.codeTabs.children) {
    const key = b.dataset.file ? "file:" + b.dataset.file : b.dataset.code;
    b.classList.toggle("on", state.codeTab === key);
  }
}

function viewedContent() {
  if (state.codeTab.startsWith("file:")) {
    const f = docFilesOf().find((x) => "file:" + x.name === state.codeTab);
    if (f) return { name: f.name, content: String(f.content || "") };
  }
  return { name: fileName(), content: (state.project && state.project.code) || "" };
}

function renderFileView(file) {
  const content = String(file.content || "");
  el.codeCode.innerHTML = highlightHtml(content);
  updateGutter(content);
  const s = codeStats(content);
  el.codeStats.textContent = file.name + " · " + s.lines + " linhas · " + bytes(s.bytes);
}

// ── code pane ────────────────────────────────────────────────────────
function updateGutter(code) {
  const n = code ? code.split("\n").length : 0;
  if (n === state.gutterLines) return;
  state.gutterLines = n;
  let s = "";
  for (let i = 1; i <= n; i++) s += i + (i === n ? "" : "\n");
  el.gutter.textContent = s;
}

function renderCode(code, { highlight = true } = {}) {
  state.codeRaw = code || "";
  if (state.editing) {
    if (el.codeEdit.value !== state.codeRaw) el.codeEdit.value = state.codeRaw;
    return;
  }
  el.codeCode.innerHTML = highlight ? highlightHtml(state.codeRaw) : escapeHtml(state.codeRaw);
  updateGutter(state.codeRaw);
  updateStats();
}

function updateStats() {
  const s = codeStats(state.codeRaw);
  el.codeStats.textContent = state.codeRaw ? s.lines + " linhas · " + bytes(s.bytes) : "";
}

const scheduleStreamPaint = (() => {
  let last = 0;
  let queued = false;
  return () => {
    const now = performance.now();
    if (now - last > 110 && !queued) {
      last = now;
      paintStream();
      return;
    }
    if (queued) return;
    queued = true;
    setTimeout(() => { queued = false; last = performance.now(); paintStream(); }, 120);
  };
})();

function paintStream() {
  if (state.editBase != null) return paintEditStream();
  const raw = state.buf;
  el.codeCode.textContent = raw;
  updateGutter(raw);
  el.codeScroll.scrollTop = el.codeScroll.scrollHeight;
  if (!state.generating) return;
  const secs = Math.round((Date.now() - state.genStart) / 1000);
  setGenStatus(phasePrefix() + (state.genVerb || "Escrevendo") + "… " + (raw ? raw.split("\n").length : 0) + " linhas · " + secs + "s");
}

// An edit pass streams small edit blocks rather than a document. Applying each
// complete block the moment it lands shows the change happening in the code
// pane, and the count in the status line is the only honest progress signal a
// pass like this has.
function paintEditStream() {
  const parsed = parseEdits(state.buf);
  if (parsed.edits.length !== state.editCount) {
    state.editCount = parsed.edits.length;
    const out = applyEdits(state.editBase, parsed.edits, state.editScope);
    if (out.applied) renderCode(out.code, { highlight: true });
  }
  if (!state.generating) return;
  const secs = Math.round((Date.now() - state.genStart) / 1000);
  setGenStatus(
    phasePrefix() + (state.genVerb || "Editando") + "… " +
    (state.editCount ? state.editCount + (state.editCount === 1 ? " edição · " : " edições · ") : "") + secs + "s",
  );
}

function scrollCodeToEnd() {
  el.codeScroll.scrollTop = el.codeScroll.scrollHeight;
}

// ── generation ───────────────────────────────────────────────────────
function currentStyle() {
  return STYLES.find((s) => s.id === state.styleId) || STYLES[0];
}

function setGenStatus(text) {
  chatGenStatus(text);
  if (!text) {
    el.genStatus.hidden = true;
    el.genStatus.innerHTML = "";
    return;
  }
  el.genStatus.hidden = false;
  el.genStatus.innerHTML = '<span class="spinner" style="width:13px;height:13px"></span>';
  el.genStatus.append(h("span", { text }));
}

function setGeneratingUI(on) {
  el.btnGenerate.hidden = on;
  el.btnStop.hidden = !on;
  if (el.btnSend) {
    el.btnSend.innerHTML = icon(on ? "stop" : "send", 18);
    el.btnSend.classList.toggle("stopMode", on);
    el.btnSend.title = on ? "Parar" : "Enviar";
    el.btnSend.setAttribute("aria-label", on ? "Parar" : "Enviar");
  }
  if (el.chatInput) {
    el.chatInput.placeholder = on ? "O Lóvabou está trabalhando — um momento…" : "Peça uma mudança ou faça uma pergunta…";
  }
  if (on) {
    el.loadBar.hidden = true;
  } else {
    setGenStatus("");
    el.loadBar.hidden = true;
    chatFinishRun();
  }
  setStatus();
}

async function startGeneration() {
  if (state.generating) return;
  const text = el.promptInput.value.trim();
  if (!text) {
    toast("Descreva primeiro o que você quer construir.", "error");
    if (window.matchMedia("(max-width: 860px)").matches) setMobilePane("brief");
    el.promptInput.focus();
    return;
  }
  const p = state.project;
  // Build replaces the document outright (the previous one stays in History),
  // so a stray click on "Rebuild" should not silently throw the current build
  // away — it is the one place the app overwrites code the user can see.
  if (p.code) {
    const ok = await confirmDialog(
      "Reconstruir do zero?",
      "O Lóvabou cria uma versão novinha a partir do seu resumo. A versão atual fica no Histórico, nada se perde — mas a prévia vai mostrar a nova.",
      "Reconstruir",
    );
    if (!ok || state.generating) return;
  }
  p.prompt = text;
  p.kind = state.kind;
  p.styleId = state.styleId;
  p.depth = state.depth;
  if (!p.title) {
    p.title = titleFromPrompt(text);
    el.projTitle.value = p.title;
  }
  const budget = tokenBudget(buildPrompt({ brief: briefOf(p), code: "", request: "" }));
  if (budget && budget.ratio > 1.25) {
    toast("Este projeto está ficando longo — a IA pode começar a esquecer as partes iniciais.", "error", 5000);
  }
  // The brief goes into the thread too, so the conversation reads from the
  // beginning and a build started from the Brief tab is not a silent one. The
  // chat's own build path has already pushed this exact message, so it is only
  // added when it is not already the last thing said.
  const list = chatOf(p);
  const last = list[list.length - 1];
  if (!last || last.role !== "user" || String(last.text || "").trim() !== text) chatPush("user", text);
  state.chatReveal = true;
  runPipeline("build");
}

// ── the chat ─────────────────────────────────────────────────────────
//
// Lóvabou is a conversation. The thread is the whole interaction: what the user
// asked for, what Lóvabou said it would do, and what every run actually did.
// Each user turn is one short model call (builder.js `chatTurnPrompt`) that
// decides whether the message is a change or a question, replies in plain
// language, and — for a change — rewrites it into a precise instruction for
// the edit pipeline. Runs then narrate themselves into the same thread, so an
// automatic repair explains itself instead of happening silently.
//
// Messages live on the project (`p.chat`) and are saved with it: reopening a
// build brings its conversation back, which is also the context the next turn
// is answered from.

function chatOf(p) {
  if (!p) return [];
  if (!Array.isArray(p.chat)) p.chat = [];
  return p.chat;
}

const chatFind = (id) => chatOf(state.project).find((m) => m.id === id) || null;

function chatPush(role, text, opts = {}) {
  const p = state.project;
  if (!p) return null;
  const list = chatOf(p);
  const msg = {
    id: uid(), role, text: String(text == null ? "" : text).slice(0, 4000),
    at: Date.now(), kind: opts.kind || "chat", stream: opts.stream || "",
    before: opts.before || null, pending: !!opts.pending, error: !!opts.error,
  };
  list.push(msg);
  if (list.length > MAX_CHAT) list.splice(0, list.length - MAX_CHAT);
  renderChat();
  if (role !== "user" && state.pane !== "chat") {
    state.chatUnread++;
    msg.counted = true;
    syncPaneTabs();
  }
  scheduleSave();
  return msg;
}

// A bubble a run narrates itself into. `stream: "run"` means the generation
// status line may overwrite its text; `stream: "type"` means the text is the
// model's own reply being streamed in, and nothing may touch it.
function chatLive(text, stream) {
  const p = state.project;
  const msg = chatPush("assistant", text || "", {
    kind: "note",
    stream: stream || "run",
    pending: true,
    before: { bytes: ((p && p.code) || "").length, rev: state.codeRev, label: (p && p.versions && p.versions[0] && p.versions[0].label) || "", projectId: p && p.id },
  });
  if (msg) state.chatLiveId = msg.id;
  return msg ? msg.id : null;
}

// Replace a pending bubble with its final text (an empty text removes it).
function chatResolve(id, text, meta = "") {
  const msg = chatFind(id);
  if (!msg) return;
  if (state.chatLiveId === id) state.chatLiveId = null;
  if (!String(text || "").trim()) {
    chatRemove(id);
    return;
  }
  msg.text = String(text);
  msg.meta = meta;
  msg.pending = false;
  msg.stream = "";
  msg.error = !!meta && /couldn't|could not|failed|não deu|falha/i.test(String(text));
  if (msg.kind === "note") msg.kind = "result";
  renderChat();
  if (state.pane !== "chat" && !msg.counted) { state.chatUnread++; syncPaneTabs(); }
  scheduleSave();
}

function chatRemove(id) {
  const list = chatOf(state.project);
  const i = list.findIndex((m) => m.id === id);
  if (i >= 0) list.splice(i, 1);
  if (state.chatLiveId === id) state.chatLiveId = null;
  renderChat();
}

const chatNearBottom = () => {
  const s = el.chatPane;
  return !s || s.scrollHeight - s.scrollTop - s.clientHeight < 70;
};
const chatScrollDown = () => { if (el.chatPane) el.chatPane.scrollTop = el.chatPane.scrollHeight; };

function paintBubble(bubble, m) {
  bubble.innerHTML = "";
  if (!String(m.text || "").trim()) {
    bubble.innerHTML = '<span class="typing"><i></i><i></i><i></i></span>';
    return;
  }
  bubble.innerHTML = mdToHtml(m.text);
  if (m.meta) bubble.append(h("div", { class: "meta", text: m.meta }));
}

function chatNode(m) {
  const bubble = h("div", { class: "bubble" });
  paintBubble(bubble, m);
  const root = h("div", {
    class: "msg " + (m.role === "user" ? "user" : "assistant") + (m.pending ? " pending" : "") + (m.error ? " error" : ""),
  },
    h("div", { class: "avatar", html: icon(m.role === "user" ? "user" : "heart", 13) }),
    bubble,
  );
  state.chatNodes.set(m.id, { root, bubble });
  return root;
}

function renderChat() {
  const log = el.chatLog;
  if (!log) return;
  const near = chatNearBottom();
  const list = chatOf(state.project);
  state.chatNodes = new Map();
  log.innerHTML = "";
  if (list.length) log.append(...list.map(chatNode));
  else log.append(chatEmptyState());
  syncQuickChips();
  if (near) chatScrollDown();
}

// Repaint one bubble in place — how a streamed reply and a ticking status line
// update without rebuilding the thread (and without fighting the user's scroll).
function chatPatch(m) {
  const node = state.chatNodes.get(m.id);
  if (!node) { renderChat(); return; }
  const near = chatNearBottom();
  paintBubble(node.bubble, m);
  node.root.classList.toggle("pending", !!m.pending);
  if (near) chatScrollDown();
}

function chatSet(id, text) {
  const msg = chatFind(id);
  if (!msg || msg.text === text) return;
  msg.text = String(text || "");
  chatPatch(msg);
}

function chatEmptyState() {
  const hasCode = !!(state.project && state.project.code);
  const wrap = h("div", {},
    h("div", { class: "msg assistant" },
      h("div", { class: "avatar", html: icon("heart", 13) }),
      h("div", { class: "bubble" },
        h("p", { text: hasCode
          ? "Peça uma mudança com suas palavras — \u201cmake o cabeçalho fixo\u201d, \u201cadicionar modo escuro\u201d, \u201co gráfico deveria ser semanal\u201d — ou pergunte como algo funciona."
          : "Me diga o que você quer construir, com suas palavras. Eu escrevo tudo, e depois conversamos até ficar certo." }),
        hasCode ? null : h("p", { class: "hint", text: "Ou use a aba Resumo para escolher estilo e profundidade primeiro." }),
      )),
  );
  if (!hasCode) {
    wrap.append(
      h("div", { class: "chatIdeas" },
        ...TEMPLATES.slice(0, 4).map((t) =>
          h("button", { type: "button", class: "chip", title: t.blurb, onclick: () => { el.chatInput.value = t.prompt; chatGrow(); el.chatInput.focus(); } },
            h("span", { html: icon(t.icon, 13) }), h("span", { text: t.title }))),
      ),
    );
  }
  return wrap;
}

// The suggestions are change requests, so they only make sense once there is
// something to change.
function syncQuickChips() {
  if (el.quickChips) el.quickChips.hidden = !(state.project && state.project.code);
}

function setPane(id) {
  const next = id === "chat" ? "chat" : "brief";
  const changed = next !== state.pane;
  state.pane = next;
  el.briefScroll.hidden = state.pane !== "brief";
  el.chatPane.hidden = state.pane !== "chat";
  el.chatComposer.hidden = state.pane !== "chat";
  if (state.pane === "chat") {
    state.chatUnread = 0;
    renderChat();
    chatScrollDown();
    chatGrow();
  }
  syncPaneTabs();
  if (changed) store.setSetting("pane", next);
}

function syncPaneTabs() {
  for (const b of el.paneTabs.children) b.classList.toggle("on", b.dataset.pane === state.pane);
  const n = state.chatUnread;
  el.chatUnread.hidden = !n;
  el.chatUnread.textContent = n > 9 ? "9+" : String(n);
}

function revealChat() {
  if (state.pane !== "chat") setPane("chat");
}

function chatGrow() {
  const t = el.chatInput;
  if (!t) return;
  t.style.height = "auto";
  t.style.height = Math.min(158, Math.max(42, t.scrollHeight)) + "px";
}

// What the model gets as context for the next turn: the conversation so far,
// minus the progress bubbles (noise) and anything still streaming.
function chatForAI() {
  return chatOf(state.project)
    .filter((m) => !m.pending && m.kind !== "note" && String(m.text || "").trim())
    .slice(-14)
    .map((m) => ({ role: m.role, text: m.text }));
}

// ── sending a turn ───────────────────────────────────────────────────

async function chatSend(text) {
  const fromBox = text == null;
  const raw = String(fromBox ? el.chatInput.value : text).trim();
  if (!raw) { el.chatInput.focus(); return; }
  const p = state.project;
  if (!p) return;
  if (state.generating) {
    toast("Um momento — ainda estou trabalhando na anterior.", "info", 2600);
    return;
  }
  if (fromBox) { el.chatInput.value = ""; chatGrow(); }
  state.chatReveal = false;
  revealChat();
  chatPush("user", raw);

  // Nothing exists yet, so this message *is* the brief — it goes through the
  // same multi-pass build as the Brief tab, narrating itself into the thread.
  if (!p.code) {
    el.promptInput.value = raw;
    p.prompt = raw;
    if (!p.title) { p.title = titleFromPrompt(raw); el.projTitle.value = p.title; }
    updatePromptCount();
    state.chatReveal = true;
    startGeneration();
    return;
  }

  const turnId = chatLive("", "type");
  let turn = await chatTurn(raw, turnId);
  if (turn && turn.aborted) { chatResolve(turnId, "Parado."); return; }
  // A turn whose CALL failed (the model stalled, the stream died, the network
  // dropped) tells us nothing at all about what the user wanted. Guessing is
  // expensive and wrong: it is what used to turn a question into a full
  // document rewrite. So it is retried once — the prompt is identical, so the
  // retry starts from a warm cache — and if that fails too, it says so.
  if (turn && turn.failed) {
    setGenStatus("Não voltou — tentando mais uma vez…");
    turn = await chatTurn(raw, turnId);
    if (turn && turn.aborted) { chatResolve(turnId, "Parado."); return; }
    if (turn && turn.failed) {
      chatResolve(turnId, "Perdi essa — o modelo parou no meio. Diga de novo que eu retomo.");
      return;
    }
  }
  // A reply we could not READ is a different matter: the model answered, just
  // off-format. That is not a lost request, so the user's own words go to the
  // editor — which is what the old change box did.
  const t = turn || { reply: "", action: "change", request: "" };
  if (t.action === "answer") {
    chatResolve(turnId, t.reply || "…");
    return;
  }
  const request = (t.request || "").trim() || raw;
  chatResolve(turnId, t.reply || "Entendido — trabalhando nisso agora.");
  const workId = chatLive("", "run");
  await runPipeline("refine", request, t.area || "");
  // The run's own teardown resolves the bubble; this is only for the case where
  // the run never got to start.
  if (state.chatLiveId === workId) chatResolve(workId, "Não chegou a começar — tente de novo.");
}

// What the running app looks like right now, gathered for the chat turn. The
// preview posts a `ready` report after every load ({text, nodes, w, h, sw}),
// and the console errors are already in the log — together they are the one
// piece of evidence the chat turn has that the code alone cannot give it: what
// the app is actually showing the person asking the question.
function runtimeOf() {
  const p = state.project;
  if (!p || !p.code) return null;
  const r = state.report || {};
  return {
    title: String(p.title || ""),
    text: String(r.text || ""),
    nodes: r.nodes | 0,
    w: r.w | 0,
    h: r.h | 0,
    sw: r.sw | 0,
    errors: state.logs.filter((l) => l.level === "error").map((l) => l.text).join("\n"),
    // What the person has actually done to the app since it loaded — the one
    // observation that answers "when I click X nothing happens".
    trace: state.trace.slice(-40),
  };
}

// One turn: a short call that replies and decides. Returns
// {reply, action, request} , {aborted:true} when the user stopped it,
// {failed:true} when the CALL itself failed (the caller may retry — a failed
// call is not an unreadable reply), or null when the model answered off-format
// (which the caller recovers from by handing the user's own words to the
// editor). The reply streams into the bubble as it is written (the call starts
// at <REPLY>, so a partial sentence is always safe to show).
async function chatTurn(message, bubbleId) {
  const p = state.project;
  const rid = beginMiniRun("Pensando");
  let res = null;
  try {
    const instruction = chatTurnPrompt({
      brief: briefOf(p),
      plan: p.plan,
      code: p.code,
      history: chatForAI(),
      message,
      files: filesOf(),
      runtime: runtimeOf(),
    });
    res = await aiPass({
      instruction,
      options: REPLY_OPTIONS,
      stream: false,
      onText: (acc) => chatSet(bubbleId, streamedReply(acc)),
    });
  } finally {
    if (state.genTimer) { clearInterval(state.genTimer); state.genTimer = null; }
    endMiniRun(rid);
  }
  if (res && res.aborted) return { aborted: true };
  if (!res || !res.ok) return { failed: true, why: (res && res.error) || "no response" };
  return parseChatReply(res.text);
}

// The shell of a run around a call that is not a pipeline pass (the chat turn).
function beginMiniRun(verb) {
  const rid = ++state.runId;
  state.generating = true;
  state.stopped = false;
  state.runMode = "chat";
  state.phaseTotal = 1;
  state.phaseIndex = 0;
  state.genVerb = verb || "Pensando";
  state.genStart = Date.now();
  state.buf = "";
  state.editBase = null;
  state.editCount = 0;
  setGeneratingUI(true);
  setGenStatus(state.genVerb + "…");
  startTicker();
  return rid;
}

function endMiniRun(rid) {
  if (state.runId !== rid) return;
  state.generating = false;
  state.runMode = "";
  state.buf = "";
  // Tear the UI down BEFORE clearing the live bubble: setGeneratingUI(false)
  // runs chatFinishRun, which needs state.chatLiveId to resolve the run bubble
  // this turn narrated itself into. Clearing it first leaves that bubble
  // pending for ever (visible whenever a turn is retried after a failed call).
  setGeneratingUI(false);
  state.chatLiveId = null;
  setStatus();
}

// ── narrating a run into the thread ──────────────────────────────────
// Every status line the build already produces ("Planning the architecture…",
// "Deepening: streak chart", "Auditing the code · part 2 of 4") is mirrored
// into one chat bubble, which turns into the run's summary when it ends. That
// is what makes a multi-minute build read as work rather than as a hang — and
// it means an automatic repair explains itself where the user is looking.

function chatGenStatus(text) {
  if (!text || !state.generating) return;
  // A chat turn narrates itself through its own reply bubble; a second
  // "Thinking…" bubble would be pure noise, and (because a turn's teardown runs
  // after the bubble it created) it used to outlive the turn as a pending ghost.
  // The status pill still shows the verb, so nothing is hidden. A build started
  // from the chat is a real pipeline run ("build"), not a "chat" mini-run, so it
  // still narrates itself.
  if (state.runMode === "chat") return;
  let msg = state.chatLiveId ? chatFind(state.chatLiveId) : null;
  if (!msg) {
    const id = chatLive("", "run");
    if (state.chatReveal) { state.chatReveal = false; revealChat(); }
    msg = chatFind(id);
    if (!msg) return;
  }
  if (msg.stream !== "run" || msg.text === text) return;
  msg.text = text;
  chatPatch(msg);
}

function chatFinishRun() {
  const id = state.chatLiveId;
  state.chatLiveId = null;
  if (!id) return;
  const msg = chatFind(id);
  if (!msg) return;
  // A reply the model is still writing into is not a run narration; the turn
  // that owns it resolves it, with its own words.
  if (msg.stream !== "run") return;
  // The run was torn down because the project it belonged to is no longer the
  // one on screen — that thread is not where this belongs.
  if (!msg.before || msg.before.projectId !== (state.project && state.project.id)) { chatRemove(id); return; }
  const sum = runSummary(msg.before);
  chatResolve(id, sum.text, sum.meta);
}

// What a finished run should say for itself. Built from what actually
// happened — the version it pushed, the size it moved, the edits that landed —
// never from what was asked for, so a pass that did nothing says so.
function runSummary(before) {
  const p = state.project;
  const mode = state.runMode || "build";
  const label = (p.versions && p.versions[0] && p.versions[0].label) || "";
  // A version label repeats across runs ("Updated" after "Updated"), so the
  // honest freshness signal is the revision counter the apply path bumps.
  const fresh = typeof before.rev === "number" ? state.codeRev !== before.rev : !!label && label !== before.label;
  const delta = (p.code || "").length - (before.bytes || 0);
  const applied = state.passLog.reduce((n, e) => n + (e.applied || 0), 0);
  const failed = state.passLog.reduce((n, e) => n + (e.failed || 0), 0);
  const nothing = state.passLog.some((e) => e.status === "nothing-to-do" || e.status === "no-edits");
  const bits = [];
  if (applied) bits.push(applied + (applied === 1 ? " edição" : " edições"));
  if (fresh && delta) bits.push((delta > 0 ? "+" : "−") + bytes(Math.abs(delta)));
  if (failed) bits.push(failed + " ignoradas");
  const meta = bits.join(" · ");
  if (state.stopped) return { text: "Parado — peça de novo quando quiser.", meta };
  if (fresh) {
    if (mode === "build") {
      const n = (p.plan && p.plan.screens && p.plan.screens.length) || 0;
      return { text: "Pronto " + (p.title || "isso") + (n ? ", com " + n + " tela" + (n === 1 ? "" : "s") : "") + ". Já está na prévia — me diga o que mudar.", meta };
    }
    if (mode === "repair") return { text: "Achei e corrigi — o erro deve ter sumido.", meta };
    if (mode === "deepen") return { text: "Aprofundado — os recursos planejados já estão ligados.", meta };
    if (mode === "audit") return { text: "Revisado — passei pelo código e corrigi o que achei.", meta };
    return { text: "Pronto — já está na prévia.", meta };
  }
  if (nothing) return { text: EDIT_NOTHING[mode] || "Nothing needed changing.", meta };
  if (mode === "build") {
    return p.code
      ? { text: "Essa construção não terminou, então mantive a versão anterior. Tente de novo ou reescreva o resumo.", meta }
      : { text: "Essa construção não veio — nada foi escrito. Tente de novo ou reescreva o resumo.", meta };
  }
  if (mode === "repair") return { text: "Não achei um ponto seguro para essa correção — me diga o que você vê que eu tento de novo.", meta };
  return { text: "Hmm — não consegui aplicar essa. Tente dizer de outro jeito que eu tento de novo.", meta };
}

// The programmatic entry point the change box used to be (and the hook the
// app is tested through).
function refine(request) {
  return chatSend(request === undefined ? null : request);
}

// ── the build pipeline ───────────────────────────────────────────────
// A build is one or more AI passes over the same document. Lean makes a
// single pass; Rich plans the design before writing; Max plans, writes,
// deepens and then audits its own code. Every pass shares the same cached
// prefix (see builder.js), so the later passes stay fast on a big document.

function briefOf(p) {
  return {
    kind: p.kind || state.kind,
    stylePrompt: currentStyle().prompt,
    title: p.title || "",
    prompt: p.prompt || "",
    depth: p.depth || state.depth || DEFAULT_DEPTH,
    stack: p.stack || state.stack || "vanilla",
    // The toggle lives on the project (so reopening keeps it) with the live
    // switch as fallback — same shape as `stack` above.
    tailwind: !!(p.tailwind || state.tailwind),
    backend: !!(p.backend || state.backend),
    docFiles: docFilesOf(),
    files: filesOf(),
  };
}

function stepsFor(mode, depth) {
  if (mode === "repair") return [{ id: "edit", task: "repair" }];
  // An on-demand review is just the audit pass on its own — no plan, no build,
  // no deepen. The user has a document and wants it looked over.
  if (mode === "audit") return [{ id: "edit", task: "audit" }];
  if (mode === "refine") {
    const s = [{ id: "edit", task: "refine" }];
    if (depth.audit) s.push({ id: "edit", task: "audit" });
    return s;
  }
  const s = [];
  if (depth.plan) s.push({ id: "plan" });
  s.push({ id: "build" });
  if (depth.deep) s.push({ id: "edit", task: "deepen" });
  if (depth.audit) s.push({ id: "edit", task: "audit" });
  return s;
}

// One call to the model, wrapped in a promise. `stream` paints the incoming
// text into the code pane; a non-streaming pass (the plan) leaves the
// previous document on screen instead.
function aiPass({ instruction, options, images, stream = true, onText }) {
  return new Promise((resolve) => {
    let acc = "";
    let settled = false;
    let poll = null;
    const done = (v) => {
      if (settled) return;
      settled = true;
      if (poll) clearInterval(poll);
      resolve(v);
    };
    state.handle = ai.start({
      instruction: withAttachedImages(instruction, images),
      options,
      onChunk: (d) => {
        acc = d.fullTextSoFar || "";
        if (onText) onText(acc);
        if (!stream) return;
        state.buf = acc;
        scheduleStreamPaint();
      },
      onFinish: (d) => done({ ok: true, text: (d && d.text) || acc }),
      onError: (e) => done({ ok: false, error: String((e && e.message) || e || "unknown error"), text: acc }),
    });
    poll = setInterval(() => { if (!state.generating) done({ ok: false, aborted: true, text: acc }); }, 400);
  });
}

// The plugin takes one image per call, placed inline in the instruction array.
// It goes LAST so the (large, unchanging) text prompt stays a stable prefix.
function withAttachedImages(instruction, images) {
  const list = (images || []).filter(Boolean);
  if (!list.length) return instruction;
  return Array.isArray(instruction) ? [...instruction, ...list] : [instruction, ...list];
}

// Reset the work surface for a pass that will stream a new document in.
function prepareStreamUI(verb) {
  state.editBase = null;
  state.editCount = 0;
  state.editScope = null;
  state.editing = false;
  el.btnEdit.classList.remove("on");
  el.btnEdit.textContent = "Editar";
  clearLogs();
  setCodeTab("code");
  el.codeCode.textContent = "";
  updateGutter("");
  setView(state.view === "code" ? "code" : state.view === "split" ? "split" : "preview");
  el.loadBar.hidden = true;
  setGenStatus(verb + "…");
}

function phasePrefix() {
  return state.phaseTotal > 1 ? "Etapa " + (state.phaseIndex + 1) + " de " + state.phaseTotal + " · " : "";
}

// The status line ticks so a long multi-pass build never looks stuck.
function startTicker() {
  if (state.genTimer) { clearInterval(state.genTimer); state.genTimer = null; }
  state.genTimer = setInterval(() => {
    if (!state.generating) {
      clearInterval(state.genTimer);
      state.genTimer = null;
      return;
    }
    const secs = Math.round((Date.now() - state.genStart) / 1000);
    const lines = state.buf ? state.buf.split("\n").length : 0;
    const detail = state.editBase != null
      ? (state.editCount ? state.editCount + (state.editCount === 1 ? " edição · " : " edições · ") : "")
      : (lines ? lines + " linhas · " : "");
    setGenStatus(phasePrefix() + state.genVerb + "… " + detail + secs + "s");
    setStatus();
  }, 500);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function auditErrorReport() {
  return state.logs.filter((l) => l.level === "error").map((l) => "- " + l.text).join("\n");
}

// The preview injects its runtime immediately after <head>, which shifts every
// source line below it down by a fixed number of lines. Undo that shift so a
// browser-reported `about:srcdoc:LINE:COL` becomes a line number in the user's
// own document — that is what lets a repair pass go straight to the broken line
// instead of searching by keyword.
function errorSourceLine(text) {
  const m = String(text || "").match(/(?:about:srcdoc|[^\s:]+):(\d+):(\d+)/);
  if (!m) return 0;
  const n = Number(m[1]) - RUNTIME_NEWLINES;
  return n > 0 ? n : 0;
}

// A compact record of what each pipeline pass actually produced. Read it from
// the console via `forge.state.passLog` — that is how a pass that stalled or
// got discarded gets diagnosed without re-running the whole build.
function logPass(entry) {
  state.passLog.push(Object.assign({ at: Date.now() }, entry));
  if (state.passLog.length > 24) state.passLog.shift();
}

// ── the passes ───────────────────────────────────────────────────────

const EDIT_VERBS = {
  refine: "Aplicando sua mudança",
  deepen: "Aprofundando a construção",
  audit: "Revisando o código",
  repair: "Corrigindo o erro",
};
const EDIT_LABELS = { refine: "Mudança", deepen: "Aprofundado", audit: "Revisado", repair: "Correção auto" };
const EDIT_NOTHING = {
  refine: "Essa mudança já está aplicada — nada para editar.",
  deepen: "Nada mais a aprofundar: os recursos planejados já estão ligados.",
  audit: "A revisão não achou nada para mudar.",
  repair: "Não achei onde ancorar a correção. Tente descrever no chat.",
};

// Write a document from scratch — the first draft, or the rare full rewrite
// used when anchored edits cannot land. Streams it in and asks for more
// whenever the model runs out of room. Resolves with
// {ok, html, complete, parts} or {ok:false, reason, why}.
async function writeWholeDocument({ brief, plan, doc, request, verb, label, instruction: given, files, images }) {
  const refining = !!(request && String(request).trim());
  state.genVerb = verb;
  state.streamKey = label;
  prepareStreamUI(verb);
  state.genStart = Date.now();
  state.buf = "";
  startTicker();

  const instruction = given || buildPrompt({ brief, code: refining ? doc : "", request: refining ? request : "", plan, files });
  const res = await aiPass({ instruction, options: GENERATION_OPTIONS, stream: true, images });
  if (state.genTimer) { clearInterval(state.genTimer); state.genTimer = null; }
  if (!state.generating) return { aborted: true };
  if (!res.ok) {
    return { ok: false, reason: "error", why: res.aborted ? "Generation was stopped." : (res.error || "Generation failed.") };
  }

  let html = extractHtml(res.text);
  if (!html || html.length < 200) return { ok: false, reason: "unusable", why: "A IA retornou algo inutilizável. Tente de novo ou reescreva o resumo." };

  let parts = 1;
  while (state.generating && !isCompleteDocument(html) && parts - 1 < MAX_CONTINUATIONS) {
    setGenStatus("Terminando o documento… (parte " + (parts + 1) + ")");
    const merged = await continueDocument(html, plan);
    if (merged == null || merged.length <= html.length) break;
    html = merged;
    parts++;
    renderCode(html, { highlight: true });
  }
  if (!state.generating) return { aborted: true };
  return { ok: true, html, complete: isCompleteDocument(html), parts };
}

// One post-build pass: up to `rounds` calls to the model, each returning edit
// blocks that are applied to the document in place. `doc` is never mutated.
// Resolves with {code, changed, applied, failed, done, rawLen}.
// What a round of an edit pass should look at, and be told to do. A document
// small enough to show whole is shown whole. A large one is visited a region at
// a time: a planned feature goes to the region whose code mentions it, an audit
// walks the regions with the most runtime code first, and a change request goes
// to the regions most likely to hold it. Returns null when the round has
// nothing left to visit.
function roundTarget(kind, cur, { plan, request, errors, line, hint }, i) {
  if (cur.length <= WHOLE_DOC_MAX) {
    // Whole-document passes get one round, or two for the passes that ask the
    // model to go looking for work rather than to make a specific change.
    const parts = kind === "deepen" || kind === "audit" ? 2 : 1;
    return i < parts ? { region: null, feature: null, parts } : null;
  }
  if (i >= MAX_EDIT_ROUNDS[kind]) return null;
  const total = cur.split("\n").length;
  const outline = documentOutline(cur);
  const make = (r) => ({ start: r.start, end: r.end, lines: r.lines, total, outline });
  if (kind === "deepen") {
    const feats = (plan && plan.features) || [];
    const feature = feats[i];
    if (!feature) return null;
    const ranked = rankRegions(cur, "deepen", feature);
    if (!ranked.length) return null;
    return { region: make(ranked[0].region), feature, parts: Math.min(feats.length, MAX_EDIT_ROUNDS.deepen) };
  }
  const hints = kind === "refine" ? [request, hint].filter(Boolean).join(" · ") : kind === "repair" ? errors : "";
  const ranked = rankRegions(cur, kind, hints, line);
  // A repair that knows the reported line stays on that line's region. Showing
  // the model some *other* region while telling it the error is on line N is
  // what makes it "helpfully" append a duplicate implementation of code it
  // cannot see — so it gets two attempts at the one region that matters, and
  // nothing else.
  if (kind === "repair" && line > 0) {
    // `i` only advances once the region comes back clean, so this yields at
    // most two attempts: the first pass, and one retry if anchors were missed.
    if (i >= 1) return null;
    const hit = ranked.find((r) => line >= r.region.start + 1 && line <= r.region.end);
    if (hit) return { region: make(hit.region), feature: null, parts: 2 };
    return null;
  }
  if (i >= ranked.length) return null;
  return { region: make(ranked[i].region), feature: null, parts: Math.min(ranked.length, MAX_EDIT_ROUNDS[kind]) };
}

// ── helping a missed anchor find its line ────────────────────────────
// Anchoring is the one thing a model reliably gets wrong on a long document,
// and a skipped anchor is a change that silently did not happen. So a refused
// anchor is not merely quoted back: the line in the document it was most
// likely aiming at is handed over too, verbatim. Dice similarity over letter
// bigrams is enough to survive paraphrasing, punctuation, indentation and
// line-number drift, and it is a pure function of two strings — free to run on
// a failed batch.
function bigrams(s) {
  const out = new Set();
  for (let i = 0; i < s.length - 1; i++) out.add(s.slice(i, i + 2));
  return out;
}

function similarity(a, b) {
  if (!a || !b) return 0;
  if (a === b) return 1;
  const A = bigrams(a);
  const B = bigrams(b);
  let inter = 0;
  for (const g of A) if (B.has(g)) inter++;
  return (2 * inter) / (A.size + B.size || 1);
}

const normLine = (s) => String(s).replace(/\s+/g, " ").replace(/["'`]/g, "").trim().toLowerCase();

function nearestLines(doc, find, n = 1) {
  const want = normLine(String(find || "").split("\n")[0]);
  if (want.length < 4) return [];
  const lines = String(doc || "").split("\n");
  const hits = [];
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i].trim()) continue;
    const score = similarity(want, normLine(lines[i]));
    if (score >= 0.34) hits.push({ i, text: lines[i].trim().slice(0, 110), score });
  }
  hits.sort((a, b) => b.score - a.score);
  return hits.slice(0, n);
}

// What a pass is told when some of its edits were refused. The two causes need
// different corrections: an anchor that is not in the document means the model
// copied the wrong lines, while a refused re-declaration means the lines were
// quoted correctly and the appended code declares a name the document already
// has. Telling it "your anchors did not match" for the second (as this used to)
// sends it hunting for a line it had in fact copied exactly, and the real
// mistake — the duplicate name — goes uncorrected on the retry.
function failureNote(doc, failed) {
  const isDup = (f) => /^would re-declare/.test(String((f && f.reason) || ""));
  const isAppendRefused = (f) => /^append recusado/.test(String((f && f.reason) || ""));
  const dups = [...new Set(failed.filter(isDup).map((f) => f.reason.replace("would re-declare ", "")))];
  const refused = failed.filter(isAppendRefused);
  const anchors = failed.filter((f) => !isDup(f) && !isAppendRefused(f));
  const parts = [];
  if (dups.length) {
    parts.push(
      "These edits were refused because they declare a name the document already has: " + dups.join(", ") +
      ". A second declaration of the same name in the same scope stops the whole script. Do not declare those names again — anchor an edit on the existing declaration instead, or give what you are adding a name of its own.",
    );
  }
  if (refused.length) {
    parts.push(
      "Your <APPEND> blocks were refused on purpose: this repair is pinned to the lines shown, and anything appended for a part you cannot see is a duplicate by construction. Fix the shown lines with an anchored edit instead — or reply <NONE> if they are already correct.",
    );
  }
  if (anchors.length) {
    parts.push(
      "These anchors did not match the document, so those edits were skipped — copy each <AT> line character for character out of the document, indentation included:\n" +
      anchorHints(doc, anchors),
    );
  }
  return parts.join("\n");
}

// The lines appended to a "these anchors were skipped" note: each refused
// <AT>, and what the document actually says where it was aiming.
function anchorHints(doc, failed, max = 4) {
  const out = [];
  for (const f of (failed || []).slice(0, max)) {
    const near = nearestLines(doc, f.find, 1);
    out.push("  - your <AT>: " + f.find + (near.length ? "\n    the document really says: " + near[0].text + "  (line " + (near[0].i + 1) + ")" : ""));
  }
  return out.join("\n");
}

// One post-build pass: up to `rounds` calls to the model, each returning edit
// blocks that are applied to the document in place. `doc` is never mutated.
// Resolves with {code, changed, applied, noops, failed, done, rawLen}.
async function runEditPass({ kind, request, errors, plan, brief, doc, files, images, hint, trace }) {
  let cur = doc;
  let applied = 0;
  let done = false;
  let rawLen = 0;
  let note = "";
  // Project files ride alongside the document: the model may emit <FILE>
  // blocks in any round (even with no <EDIT> blocks). They apply to this
  // working copy and commit to the project with the document.
  let passFiles = docFilesOf().map((f) => ({ name: f.name, content: String(f.content || "") }));
  let filesApplied = 0;

  // `cursor` is the region or feature being worked on, and it only advances when
  // a round lands CLEANLY (or the model says that part needs nothing). A round
  // that landed some edits but missed others keeps the cursor where it is, so
  // the next model call is a second attempt at the *same* region with the
  // skipped anchors quoted back — which is the difference between a requested
  // feature being half-wired and actually working. `tries` allows one retry per
  // region; the whole pass is additionally bounded by the attempt budget. A
  // document that shows whole has `parts` pseudo-regions, which the same cursor
  // logic walks as "the whole document, twice".
  const maxAttempts = MAX_EDIT_ROUNDS[kind] + 2;
  const errLine = kind === "repair" ? errorSourceLine(errors) : 0;
  let cursor = 0;
  let tries = 0;
  // Failures are tracked per region and committed only when the cursor moves on.
  // A skipped anchor that lands on the retry is therefore not reported as
  // skipped — accumulating every round's misses (as this used to) told the user
  // an edit "didn't match the document" when it was sitting in it.
  const failed = [];
  let regionFailed = [];
  const commit = () => { if (regionFailed.length) failed.push(...regionFailed); regionFailed = []; };
  const advance = () => { commit(); cursor++; tries = 0; note = ""; };

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    if (!state.generating) break;
    const target = roundTarget(kind, cur, { plan, request, errors, line: errLine, hint }, cursor);
    if (!target) break;
    const region = target.region;
    // A repair pointed at one region by a known error line must fix those
    // lines in place — APPENDs are refused mechanically below, so the prompt
    // and the retry advice must not suggest them either.
    const pinnedRepair = kind === "repair" && !!region && errLine > 0;
    const where = target.feature
      ? ": " + String(target.feature).slice(0, 44)
      : region ? " · part " + (cursor + 1) + " of " + target.parts : "";
    state.genVerb = EDIT_VERBS[kind] + where;
    state.streamKey =
      kind === "refine" && request ? "Mudança: " + String(request).slice(0, 60)
        : kind === "repair" ? "Correção auto: " + shortError(request || errors)
          : EDIT_LABELS[kind];
    prepareEditUI(state.genVerb, cur, region);
    state.genStart = Date.now();
    state.buf = "";
    startTicker();

    const instruction = editPrompt({
      brief, plan, code: cur, errors, region,
      request: kind === "refine" ? request : "",
      files: kind === "refine" ? files : [],
      trace,
      task: editTask(kind, { plan, round: attempt, note, feature: target.feature, region, line: errLine, area: hint, pinned: pinnedRepair }),
    });
    const res = await aiPass({ instruction, options: EDIT_OPTIONS, stream: true, images: kind === "refine" ? images : [] });
    if (state.genTimer) { clearInterval(state.genTimer); state.genTimer = null; }
    if (!state.generating) break;
    rawLen += (res.text || "").length;
    if (!res.ok) {
      logPass({ id: kind, status: "failed", round: attempt, why: res.aborted ? "stopped" : shortError(res.error || "unknown error") });
      break;
    }

    const parsed = parseEdits(res.text);
    // Project files apply even when the round carries no document edits (a
    // reply may change only files), and their failures ride the same
    // per-region lifecycle as missed anchors.
    const fres = parsed.fileOps.length ? applyFileOps(passFiles, parsed.fileOps) : { files: passFiles, applied: 0, failed: [] };
    passFiles = fres.files;
    filesApplied += fres.applied;
    const fileFailed = fres.failed.map((f) => ({ find: "(arquivo " + f.name + ")", reason: f.reason }));
    if (fres.applied) renderFileTabs();
    if (!parsed.edits.length && !fres.applied) {
      // <DONE> means the whole task is finished; <NONE> means this region had
      // nothing to do, which is a normal answer — either way this region is
      // finished with. Anything else is the model failing to follow the format,
      // so it gets one more try at the same region, told exactly what was wrong.
      done = parsed.done;
      if (done) break;
      if (parsed.none) { advance(); continue; }
      note = parsed.truncated
        ? "Your previous reply was cut off before a single edit was finished, so it was discarded. Make FEWER and SMALLER changes — at most three edits, each a handful of lines."
        : "Your previous reply contained no usable EDIT blocks. Reply with exactly the shape the rules show: <EDITS>, then one <EDIT> block per change, each holding <AT>, <LINES> and <WITH> — or <APPEND> to add new code.";
      if (++tries >= 2) advance();
      continue;
    }

    const scope = region ? { start: region.start, end: region.end } : null;
    // A repair pinned to one region by a known error line must fix those
    // lines, not grow the document: APPENDs are refused mechanically here
    // (the prompt says why), so a blind "the code must be missing, append
    // it" can never plant the duplicate that broke whole builds before.
    let blockedAppends = [];
    if (pinnedRepair) {
      blockedAppends = parsed.edits.filter((e) => e.kind === "append").map(() => ({ reason: "append recusado no reparo ancorado — ancore a correção nas linhas mostradas" }));
      parsed.edits = parsed.edits.filter((e) => e.kind !== "append");
    }
    const out = parsed.edits.length ? applyEdits(cur, parsed.edits, scope) : { code: cur, applied: 0, failed: [], noops: 0 };
    regionFailed = [...fileFailed, ...blockedAppends, ...out.failed];
    if (!out.applied && !fres.applied) {
      // Anchoring is the one thing a model reliably gets wrong on a long
      // document, so a missed batch is worth spending the next round on with
      // an explicit correction rather than moving on and leaving the change
      // half-applied.
      const anyAnchorMiss = regionFailed.some((f) => !/^would re-declare/.test(String(f.reason || "")) && !/^append recusado/.test(String(f.reason || "")));
      note =
        (anyAnchorMiss
          ? "NONE of your <AT> lines matched the document, so every edit was skipped. Do not paraphrase. Copy the lines out character for character — indentation included — and check they are adjacent in the document exactly as you wrote them." + (pinnedRepair ? " <APPEND> is refused in this repair — anchor on the lines shown or reply <NONE>.\n" : " If no line is a safe anchor, use <APPEND>.\n")
          : "NONE of your edits could be applied.\n") +
        failureNote(cur, regionFailed);
      if (++tries >= 2) advance();
      continue;
    }
    cur = out.code;
    applied += out.applied;
    renderCode(cur, { highlight: true });
    if (parsed.done) { done = true; break; }
    if (regionFailed.length) {
      // Partial success: stay on this region and hand back the exact anchors
      // that were skipped, so the model can land the rest. The edits that did
      // land are already in `cur`, so re-issuing them simply won't match.
      note = "Some of your edits landed, but not all of them:\n" + failureNote(cur, regionFailed);
      if (++tries >= 2) advance();
    } else {
      note = parsed.truncated
        ? "Your reply was cut off mid-edit, so that unfinished block was dropped. Carry on with the rest, in smaller pieces this time."
        : "";
      advance();
    }
  }

  commit();
  return { code: cur, changed: applied > 0 || filesApplied > 0, applied, failed, done, rawLen, docFiles: passFiles, filesApplied };
}

// Reset the work surface for a pass that edits the document already on screen:
// nothing is cleared, and the code pane updates as each edit lands. `region`,
// when the pass only showed the model part of the document, is the line window
// its anchors must resolve in.
function prepareEditUI(verb, base, region) {
  state.editing = false;
  el.btnEdit.classList.remove("on");
  el.btnEdit.textContent = "Editar";
  el.loadBar.hidden = true;
  setCodeTab("code");
  clearLogs();
  state.editBase = base;
  state.editCount = 0;
  state.editScope = region ? { start: region.start, end: region.end } : null;
  renderCode(base, { highlight: false });
  setGenStatus(verb + "…");
}

async function runPipeline(mode, payload, hint) {
  const p = state.project;
  if (!p) return;
  // Warm up the JSX compiler while the pipeline works: the first preview of a
  // React build then loads compiled instead of waiting on in-browser Babel.
  if ((p.stack || state.stack) === "react") loadBabel().catch(() => {});
  const depth = depthById(p.depth || state.depth || DEFAULT_DEPTH);
  const steps = stepsFor(mode, depth);
  const runId = ++state.runId;
  state.runMode = mode;
  state.passLog = [];
  // "At most two automatic repairs per revision" is meant per revision. Without
  // this the counter only ever grows, so the third unrelated error of a session
  // is never self-healed. A repair pass must NOT reset it, or a document that is
  // broken in a way the model cannot fix would repair itself for ever.
  // Any non-repair run is a fresh start for the whole episode machinery too:
  // the user changed the document, so the "same error, same document" memory
  // and the cumulative growth ceiling no longer apply.
  if (mode !== "repair") {
    state.autoFixCount = 0;
    state.repairEpisode = null;
  }
  state.generating = true;
  state.stopped = false;
  state.phaseTotal = steps.length;
  state.phaseIndex = 0;
  state.editing = false;
  el.btnEdit.classList.remove("on");
  el.btnEdit.textContent = "Editar";
  setGeneratingUI(true);
  if (mode === "build") {
    p.plan = null;
    renderBlueprint();
  }
  // Attachments are real model input, so they are prepared once per run (a
  // multi-image contact sheet is composed once, not per call). A repair pass is
  // about a runtime error and region edits have to stay small, so neither gets
  // them; the build, the plan and a change request all do.
  const attachFiles = (p.files || []).slice();
  let attachImages = [];
  // Only the passes that actually carry images on the wire pay for the contact
  // sheet: the build (plan/build) and a change request. A repair is about a
  // runtime error, and an on-demand review is handed the code and the trace —
  // composing (and re-encoding) a sheet either of them can never use is pure
  // waste, and a sheet that fails to compose logs a warning for nothing.
  if ((mode === "build" || mode === "refine") && attachFiles.some((f) => f.kind === "image")) {
    setAttachBusy(true);
    try { attachImages = await attachImagesForAI(); } finally { setAttachBusy(false); }
    if (!state.generating) return;
  }
  let doc = mode === "build" ? "" : p.code || "";
  let plan = p.plan || null;
  let lastLabel = "";

  try {
    for (let i = 0; i < steps.length; i++) {
      if (!state.generating) return;
      const step = steps[i];
      state.phaseIndex = i;
      const brief = briefOf(p);
      if (step.id === "plan") {
        state.genVerb = "Planejando a arquitetura";
        state.editBase = null;
        setGenStatus("Planejando a arquitetura…");
        state.genStart = Date.now();
        state.buf = "";
        startTicker();
        const res = await aiPass({ instruction: planPrompt({ brief, files: attachFiles }), options: PLAN_OPTIONS, stream: false, images: attachImages });
        if (state.genTimer) { clearInterval(state.genTimer); state.genTimer = null; }
        if (!state.generating) return;
        if (!res.ok) {
          logPass({ id: "plan", status: "failed", why: res.aborted ? "stopped" : shortError(res.error || "unknown error") });
          toast("Não deu para desenhar o plano, então construí direto do seu resumo.", "error", 5000);
          continue;
        }
        const parsed = parsePlan(res.text);
        if (!parsed) {
          logPass({ id: "plan", status: "unparsed", rawLen: (res.text || "").length });
          toast("Não deu para ler o plano, então construí direto do seu resumo.", "error", 5000);
          continue;
        }
        p.plan = parsed;
        plan = parsed;
        logPass({ id: "plan", status: "ok", rawLen: (res.text || "").length, screens: (parsed.screens || []).length });
        if (parsed.title && (!p.title || p.title === titleFromPrompt(p.prompt))) {
          // The model names the build, so the name is bounded here like every
          // other title that reaches the top bar, the library and the export.
          p.title = String(parsed.title).slice(0, TITLE_MAX);
          el.projTitle.value = p.title;
        }
        renderBlueprint();
        continue;
      }

      // The first draft is the only thing we ever write from scratch, and the
      // model emits it in as many parts as it takes.
      if (step.id === "build") {
        const out = await writeWholeDocument({
          brief, plan, doc,
          files: attachFiles,
          images: attachImages,
          verb: "Escrevendo seu " + (brief.kind === "website" ? "site" : "app"),
          label: "Primeiro rascunho",
        });
        if (out.aborted) return;
        if (!out.ok) {
          logPass({ id: "build", status: out.reason === "error" ? "failed" : "unusable", why: out.why });
          failGeneration(out.why || "The AI returned something unusable. Try again, or reword the brief.");
          return;
        }
        doc = out.html;
        lastLabel = state.streamKey || "Primeiro rascunho";
        logPass({ id: "build", status: out.complete ? "applied" : "applied-unfinished", htmlLen: doc.length, parts: out.parts });
        applyResult(doc, out.complete ? lastLabel : lastLabel + " (unfinished)", { quiet: true });
        if (!out.complete) toast("O documento ainda parece incompleto — peça uma mudança para continuar.", "error", 6000);
        continue;
      }

      // ── every pass after the first draft edits the document in place ──
      // (see builder.js "surgical editing": a rewrite can never fit)
      if (step.task === "audit") {
        // Let the preview report first, so the audit reviews the real runtime
        // output of the document rather than the one before it.
        if (state.genTimer) { clearInterval(state.genTimer); state.genTimer = null; }
        setGenStatus("Revisando o código…");
        await sleep(1400);
        if (!state.generating) return;
      }

      const out = await runEditPass({
        kind: step.task,
        request: payload,
        // Where the chat turn said the change lives, when it knew. Only ever a
        // hint for finding the region to work in on a large document.
        hint: hint || "",
        // What the person did to the running app, so the pass can see how it
        // actually behaves when used — most valuable for a repair or a change
        // that follows a real interaction.
        trace: state.trace,
        // A repair pass is handed the browser's error report, not a change
        // request; an audit pass is handed whatever the preview reported.
        errors: step.task === "repair" ? payload || "" : step.task === "audit" ? auditErrorReport() : "",
        plan, brief, doc,
        // A change request is part of the brief, so the source material the user
        // attached comes with it. Region edits stay small.
        files: step.task === "refine" ? attachFiles : [],
        images: step.task === "refine" ? attachImages : [],
      });
      if (!state.generating) return;

      if (out.changed) {
        // Never land a repair that made things worse (see guardRepairEdits):
        // a blind model that cannot run the code will otherwise turn a
        // one-line syntax error into versions of ever-growing junk.
        if (step.task === "repair") {
          const guard = repairLanding(doc, out.code);
          if (!guard.ok) {
            if (guard.endEpisode) state.repairEpisode = null;
            logPass({ id: step.task, status: "discarded", reason: guard.reason, applied: out.applied, rawLen: out.rawLen });
            addLog({ level: "warn", text: "A correção " + guard.reason + ", então foi descartada — o documento foi mantido como estava." });
            toast("Essa correção piorava o código, então descartei. Descreva o erro no chat que eu tento por lá.", "error", 6000);
            continue;
          }
        }
        // Score the landing for the consecutive-failure gate before it becomes
        // the document: still broken extends the streak, clean zeroes it.
        noteRepairLanding(doc, out.code, p);
        doc = out.code;
        // Project files commit with the document (a discarded repair above
        // keeps its file changes out too, since they only lived in the pass).
        if (out.filesApplied > 0 && out.docFiles) {
          p.docFiles = out.docFiles;
          renderFileTabs();
        }
        lastLabel = state.streamKey || "Updated";
        logPass({ id: step.task, status: "applied", applied: out.applied, failed: out.failed.length, htmlLen: doc.length, filesApplied: out.filesApplied || 0 });
        applyResult(doc, lastLabel, { quiet: true });
        const skipped = out.failed.length
          ? " " + out.failed.length + " further edit" + (out.failed.length === 1 ? "" : "s") + " didn't match the document, so " + (out.failed.length === 1 ? "it was" : "they were") + " skipped."
          : "";
        // A pass that is not the last one just reports progress; the summary at
        // the end of the run speaks for the whole build.
        if (i < steps.length - 1) toast(applyToast(lastLabel) + skipped, out.failed.length ? "error" : "success", out.failed.length ? 5600 : 3600);
        continue;
      }

      // Not one edit could be anchored. For a change request — or a document
      // broken badly enough that the fix has no anchor — a full rewrite is the
      // last resort. Slower, but it always lands somewhere.
      //
      // EXCEPT for a repair on a large document: a rewrite re-emits the whole
      // file, and a file past WHOLE_DOC_CHARS cannot fit in one response — the
      // attempt is doomed (it comes back cut off, or truncated in transit with
      // a hole in the middle, and then fails its own safety check). Skipping it
      // saves a long, hopeless model call and says plainly what to do instead.
      if (step.task === "repair" && !out.done && doc.length > WHOLE_DOC_CHARS) {
        logPass({ id: step.task, status: "no-edits", rawLen: out.rawLen });
        toast("Não achei onde ancorar a correção — descreva o erro no chat que eu tento por lá.", "error", 6000);
        continue;
      }
      if ((step.task === "refine" || step.task === "repair") && !out.done) {
        addLog({ level: "warn", text: "Edições ancoradas não aplicaram; reescrevendo o documento." });
        const rewriting = step.task === "refine";
        const full = await writeWholeDocument({
          brief, plan, doc,
          request: rewriting ? payload : "",
          instruction: rewriting ? null : repairPrompt({ brief, plan, code: doc, errors: payload }),
          files: rewriting ? attachFiles : [],
          images: rewriting ? attachImages : [],
          verb: rewriting ? "Aplicando sua mudança" : "Corrigindo o erro",
          label: rewriting ? "Mudança: " + String(payload || "").slice(0, 60) : "Correção auto: " + shortError(payload),
        });
        if (full.aborted) return;
        if (full.ok && rewriteIsSafe(doc, full.html)) {
          if (step.task === "repair") {
            const guard = repairLanding(doc, full.html);
            if (!guard.ok) {
              if (guard.endEpisode) state.repairEpisode = null;
              logPass({ id: step.task, status: "discarded", reason: "rewrite: " + guard.reason, htmlLen: full.html.length });
              addLog({ level: "warn", text: "A correção (reescrita) " + guard.reason + ", então foi descartada — o documento foi mantido como estava." });
              toast("Essa correção piorava o código, então descartei. Descreva o erro no chat que eu tento por lá.", "error", 6000);
              continue;
            }
          }
          noteRepairLanding(doc, full.html, p);
          doc = full.html;
          lastLabel = state.streamKey || (rewriting ? "Change" : "Auto-fix");
          logPass({ id: step.task, status: "rewrote", htmlLen: doc.length });
          applyResult(doc, lastLabel, { quiet: true });
        } else {
          logPass({ id: step.task, status: "failed" });
          toast(
            rewriting ? "Não deu para aplicar essa mudança — tente dizer de outro jeito." : "Não deu para corrigir automaticamente. Descreva o problema no chat.",
            "error", 5600,
          );
        }
        continue;
      }

      logPass({ id: step.task, status: out.done ? "nothing-to-do" : "no-edits", rawLen: out.rawLen });
      toast(EDIT_NOTHING[step.task] || "Nothing needed changing.", "info", 4400);
    }
  } catch (e) {
    if (state.runId === runId) failGeneration(e);
  } finally {
    // An aborted (or superseded) run has already been torn down by whoever
    // aborted it, and a newer run may already own the UI — leave both alone.
    if (state.runId === runId) {
      if (state.genTimer) { clearInterval(state.genTimer); state.genTimer = null; }
      state.generating = false;
      state.buf = "";
      state.streamKey = "";
      state.genVerb = "";
      state.editBase = null;
      state.editCount = 0;
      state.editScope = null;
      state.phaseTotal = 1;
      state.phaseIndex = 0;
      setGeneratingUI(false);
      setStatus();
    }
  }

  if (state.runId !== runId || !lastLabel || state.stopped) return;
  if (mode === "repair") toast("Corrigido — o erro deve ter sumido.", "success", 4000);
  else if (mode === "audit") toast("Revisado — corrigi o que achei. Dê uma olhada.", "success", 4200);
  else if (mode === "refine") toast("Atualizado — aqui está a nova versão.", "success", 3600);
  else if (depth.deep && depth.audit) toast("Construído, aprofundado e revisado no nível " + depth.label + " — teste.", "success", 4600);
  else if (depth.plan) toast("Construído a partir do plano — teste na prévia.", "success", 3600);
  else toast("Construído. Teste na prévia.", "success", 3600);
  // A JSX compile error is invisible in the preview (masked "Script error"),
  // so a React build gets a builder-side syntax check with exact lines, which
  // triggers one budgeted repair when it fails.
  if ((state.project.stack || state.stack) === "react") checkReactSyntax(state.codeRev);
}

// The document loaded but misbehaved: hand the real observation back to the
// model and ask it to fix the cause. A couple of automatic attempts per
// revision, plus as many as the user asks for from the Fix button.
let fixTimer = null;
function maybeAutoFix(errorText, kind) {
  if (state.generating || !state.project || !state.project.code) return;
  if (state.autoFixCount >= MAX_AUTOFIX) return;
  if (kind !== "blank" && !REPAIRABLE.test(String(errorText || ""))) return;
  clearTimeout(fixTimer);
  fixTimer = setTimeout(() => autoFix(null, { force: false }), 1200);
}

function autoFix(report, opts) {
  const force = !!(opts && opts.force);
  if (state.generating) return;
  const p = state.project;
  if (!p || !p.code) return;
  const errors = String(report || "").trim() || auditErrorReport();
  if (!errors) {
    toast("Nenhum erro para corrigir agora.", "info");
    return;
  }
  if (!force && state.autoFixCount >= MAX_AUTOFIX) return;
  // Same-error breaker: the previous repair ran on THIS document for THIS
  // error and the error is back unchanged — another blind attempt will do
  // what the last one did (usually: grow the document around the bug).
  // Escalate to the user instead of funding the loop. Manual retries still
  // run (the user asked), but they re-arm this memory rather than clearing it.
  const sig = errorSig(errors);
  const last = state.lastRepairAttempt;
  if (!force && last && last.sig && last.sig === sig && last.rev === state.codeRev) {
    chatPush("assistant", "Esse erro resistiu à última correção automática e voltou igualzinho, então parei de tentar sozinho para não piorar o código. Me descreva o que você estava fazendo quando ele apareceu que eu corrijo pelo chat.", { kind: "note" });
    addLog({ level: "warn", text: "O mesmo erro voltou após a última correção, então não tentei de novo sozinho — descreva o problema no chat." });
    toast("Esse erro resistiu à correção — descreva no chat que eu tento por lá.", "error", 6000);
    return;
  }
  // Consecutive-failure gate: the previous automatic repair already landed and
  // left exactly this error (stop), or two landed and the document never
  // parsed since (rollback). Either way the blind loop is not converging, so
  // it parks here with an escalation instead of stacking another version.
  // Manual retries bypass this — the user asked — but they still count toward
  // the streak when they land.
  if (!force) {
    const gate = autoRepairGate(errors, p);
    if (gate) {
      if (gate.rollback && typeof gate.baseCode === "string" && gate.baseCode && p.code !== gate.baseCode) {
        state.repairEpisode = null;
        applyResult(gate.baseCode, "Reverti a correção automática — voltei ao código de antes das tentativas", { quiet: true });
        state.autoFixCount = MAX_AUTOFIX;
        chatPush("assistant", "Tentei corrigir sozinho duas vezes e o erro continuou, então voltei o código para como estava antes das tentativas, para não piorar nada. Me descreva o que você estava fazendo quando o erro apareceu que eu corrijo pelo chat.", { kind: "note" });
        addLog({ level: "warn", text: "Duas correções automáticas seguidas não resolveram — voltei o código e parei de tentar sozinho. Descreva o problema no chat." });
        toast("Correção automática pausada — voltei o código. Descreva o erro no chat.", "error", 6000);
      } else {
        if (gate.rollback) { state.repairEpisode = null; state.autoFixCount = MAX_AUTOFIX; }
        chatPush("assistant", "A última correção automática não adiantou e o erro voltou igualzinho, então não vou tentar de novo sozinho para não piorar o código. Me descreva o que você estava fazendo quando ele apareceu que eu corrijo pelo chat.", { kind: "note" });
        addLog({ level: "warn", text: "A correção não adiantou e o erro voltou igual — parei de tentar sozinho. Descreva o problema no chat." });
        toast("Correção automática pausada — descreva o erro no chat.", "error", 6000);
      }
      return;
    }
  }
  // The episode starts at the first repair after a success: its document
  // size is the baseline the cumulative growth ceiling is measured from, and
  // its code is what a non-converging episode rolls back to.
  state.autoFixCount++;
  if (!repairEp(p) && p.code) {
    state.repairEpisode = { baseLen: p.code.length, baseCode: p.code, id: p.id, failed: 0, failedSig: null };
  }
  state.lastRepairAttempt = { sig, rev: state.codeRev, at: Date.now() };
  // The user asked for this one, so the thread is where they should watch it
  // happen. An automatic repair just reports into the thread and badges it —
  // it must never pull the pane away from what they were looking at.
  if (force) state.chatReveal = true;
  toast("Descobrindo o que deu errado e corrigindo…", "info", 4000);
  runPipeline("repair", errors);
}

function shortError(text) {
  const first = String(text || "").split("\n")[0].replace(/^-\s*/, "").replace(/^Uncaught\s+/, "").trim();
  return (first || "erro de execução").slice(0, 52);
}

// Ask the model for the rest of a document that was cut off. Resolves with the
// stitched document, or null if it failed / the user stopped.
function continueDocument(partial, plan) {
  const p = state.project;
  const brief = briefOf(p);
  return new Promise((resolve) => {
    let acc = "";
    let settled = false;
    let poll = null;
    const finish = (v) => {
      if (settled) return;
      settled = true;
      if (poll) clearInterval(poll);
      resolve(v);
    };
    state.handle = ai.start({
      instruction: continuePrompt({ brief, code: partial, plan }),
      options: CONTINUE_OPTIONS,
      onChunk: (d) => {
        acc = d.fullTextSoFar || "";
        state.buf = partial + (partial.endsWith("\n") ? "" : "\n") + acc;
        scheduleStreamPaint();
      },
      onFinish: (d) => finish(mergeContinuation(partial, d && d.text ? d.text : acc)),
      onError: (e) => {
        const msg = String((e && e.message) || e || "unknown error");
        addLog({ level: "warn", text: "Não deu para terminar o documento automaticamente: " + shortError(msg) });
        finish(null);
      },
    });
    poll = setInterval(() => { if (!state.generating) finish(null); }, 400);
  });
}

function applyToast(label) {
  if (label.startsWith("Correção auto")) return "Corrigido — o erro deve ter sumido.";
  if (label.startsWith("Auto-fix")) return "Corrigido — o erro deve ter sumido.";
  if (label.startsWith("Mudança")) return "Atualizado — aqui está a nova versão.";
  if (label.startsWith("Change")) return "Atualizado — aqui está a nova versão.";
  if (label.startsWith("Aprofundado")) return "Aprofundado — os recursos planejados estão prontos e ligados.";
  if (label.startsWith("Deepened")) return "Aprofundado — os recursos planejados estão prontos e ligados.";
  if (label.startsWith("Revisado")) return "Revisado — passei pelo código e corrigi o que achei.";
  if (label.startsWith("Audited")) return "Revisado — passei pelo código e corrigi o que achei.";
  if (label.startsWith("Parado")) return "Parado antes do fim — o parcial parecia completo, então mantive.";
  if (label.startsWith("Stopped")) return "Parado antes do fim — o parcial parecia completo, então mantive.";
  return "Construído. Teste na prévia.";
}

function applyResult(html, label, opts = {}) {
  const p = state.project;
  if (!p) return;
  // React safety net: without its CDN shell the page renders empty with zero
  // errors, so a model that skipped the script tags is repaired here instead
  // of shipping a blank app.
  if ((p.stack || state.stack) === "react") {
    const shell = ensureReactShell(html);
    if (shell.fixed.length) {
      html = shell.code;
      addLog({ level: "warn", text: "Shell React incompleto — completei automaticamente: " + shell.fixed.join(" + ") + "." });
    }
  }
  // Same idea for the styling layer: without its CDN script every utility
  // class silently does nothing, so a model that forgot the tag is repaired
  // here instead of shipping an unstyled app.
  if (p.tailwind || state.tailwind) {
    const tw = ensureTailwindShell(html);
    if (tw.fixed.length) {
      html = tw.code;
      addLog({ level: "warn", text: "Shell Tailwind incompleto — completei automaticamente: " + tw.fixed.join(" + ") + "." });
    }
  }
  p.code = html;
  p.updatedAt = Date.now();
  state.codeRev++;
  pushVersion(p, label);
  renderCode(html, { highlight: true });
  el.codeScroll.scrollTop = 0;
  loadPreview();
  syncKindUI();
  syncQuickChips();
  save({ silent: true });
  if (!opts.quiet) toast(applyToast(label), "success", 3600);
  setStatus();
}

function failGeneration(err) {
  state.generating = false;
  const msg = typeof err === "string" ? err : String((err && err.message) || err || "Generation failed.");
  toast("Falha na geração: " + msg.slice(0, 140), "error", 6000);
  renderCode((state.project && state.project.code) || "", { highlight: true });
  updateStats();
}

// Tear a run down and keep nothing: the model call is dropped, the timers stop
// and the UI returns to idle, but no half-finished document is written anywhere.
// Used when the project a run belongs to is no longer the one on screen (it was
// deleted, or another build was opened) — finishing the run against a project
// the user has just discarded is exactly the wrong thing to do.
function abortGeneration() {
  if (!state.generating) return false;
  state.stopped = true;
  // Retire the run's token so its own teardown and its tail toasts are skipped.
  state.runId++;
  ai.stop();
  state.generating = false;
  if (state.genTimer) { clearInterval(state.genTimer); state.genTimer = null; }
  state.buf = "";
  state.streamKey = "";
  state.genVerb = "";
  state.editBase = null;
  state.editCount = 0;
  setGeneratingUI(false);
  setStatus();
  return true;
}

function stopGeneration() {
  if (!state.generating) return;
  const raw = state.buf;
  const key = state.streamKey || "draft";
  abortGeneration();
  const html = extractHtml(raw);
  if (html && isCompleteDocument(html) && html.length > 200) {
    applyResult(html, "Parado no meio: " + key.slice(0, 50));
  } else {
    toast("Parado.", "info");
    renderCode((state.project && state.project.code) || "", { highlight: true });
    updateStats();
  }
}

function pushVersion(p, label) {
  if (!p.code) return;
  if (!p.versions) p.versions = [];
  p.versions.unshift({ id: uid(), at: Date.now(), label: label || "Versão", code: p.code });
  if (p.versions.length > MAX_VERSIONS) p.versions.length = MAX_VERSIONS;
}

// ── persistence ──────────────────────────────────────────────────────
function gather() {
  const p = state.project;
  if (!p) return;
  // The input is `maxlength="80"`, but a title can also arrive from a paste, a
  // project file or the model's own plan, so it is bounded here too — every
  // title that reaches the store, the library and the export goes through this.
  p.title = el.projTitle.value.trim().slice(0, TITLE_MAX);
  p.prompt = el.promptInput.value;
  p.kind = state.kind;
  p.styleId = state.styleId;
  p.depth = state.depth;
  p.stack = state.stack === "react" ? "react" : "vanilla";
  p.tailwind = !!state.tailwind;
  p.backend = !!state.backend;
}

async function save({ silent = false } = {}) {
  if (!state.project) return;
  gather();
  const p = state.project;
  // Attachment-only projects are worth keeping too — the source material the
  // user attached is the state they would least like to lose.
  if (!p.code && !p.prompt.trim() && !p.title && !(p.files && p.files.length)) return;
  p.updatedAt = Date.now();
  if (!silent) setSaveState("saving");
  try {
    await store.putProject(p);
    await store.saveSession(p);
    if (!silent) setSaveState("saved");
  } catch (e) {
    setSaveState("error");
    if (!silent) toast("Não deu para salvar no armazenamento deste navegador.", "error");
  }
}

const scheduleSave = debounce(() => save({ silent: true }), 900);

// ── project lifecycle ────────────────────────────────────────────────
function blankProject(partial = {}) {
  const now = Date.now();
  return { id: uid(), title: "", kind: "app", stack: "vanilla", tailwind: false, backend: false, styleId: "auto", depth: DEFAULT_DEPTH, prompt: "", code: "", plan: null, files: [], docFiles: [], versions: [], chat: [], createdAt: now, updatedAt: now, ...partial };
}

async function applyProject(p) {
  // A run is bound to the document it started on. If that document is no longer
  // the one being opened — the project was deleted, or another build was picked —
  // stop the run instead of letting it carry on writing into whatever is on
  // screen now.
  if (state.generating && (!state.project || state.project.id !== p.id) && abortGeneration()) {
    toast("Parei a execução do projeto que você fechou.", "info", 3400);
  }
  state.project = p;
  state.kind = p.kind || "app";
  state.stack = p.stack === "react" ? "react" : "vanilla";
  state.tailwind = !!p.tailwind;
  state.backend = !!p.backend;
  state.styleId = p.styleId || "auto";
  state.depth = depthById(p.depth).id;
  el.projTitle.value = p.title || "";
  el.promptInput.value = p.prompt || "";
  updatePromptCount();
  syncKindUI();
  syncStyleUI();
  syncDepthUI();
  syncStackUI();
  syncTailwindUI();
  syncBackendUI();
  state.codeTab = "code";
  renderFileTabs();
  renderBlueprint();
  // A pending bubble belongs to the run that was writing it, and that run is
  // not coming back with this project open — drop them rather than leave a
  // thread stuck mid-sentence.
  p.chat = chatOf(p).filter((m) => !m.pending).slice(-MAX_CHAT);
  state.chatLiveId = null;
  state.chatUnread = 0;
  renderAttachments();
  state.editing = false;
  el.btnEdit.classList.remove("on");
  el.btnEdit.textContent = "Editar";
  state.gutterLines = -1;
  renderCode(p.code || "", { highlight: true });
  updateStats();
  // The generated app reads its own localStorage as it boots, and the preview
  // runtime seeds that from `state.appData`. Fetch it BEFORE the frame loads:
  // loading first means the app starts empty and only looks right after a
  // manual reload, i.e. reopening a build appears to have lost its data.
  try {
    state.appData[p.id] = await store.getAppData(p.id);
  } catch (e) {
    state.appData[p.id] = {};
  }
  loadPreview();
  try { await store.saveSession(p); } catch (e) {}
  setPane(state.pane);
  syncQuickChips();
  setStatus();
}

async function newProject(force) {
  gather();
  if (!force && state.project && state.project.code) {
    const ok = await confirmDialog("Começar um novo projeto?", "Este está salvo em Projetos, você pode voltar quando quiser.", "Começar novo");
    if (!ok) return;
  }
  await save({ silent: true });
  await applyProject(blankProject());
  el.promptInput.value = "";
  el.projTitle.value = "";
  state.gutterLines = -1;
  renderCode("", { highlight: false });
  updateStats();
  clearLogs();
  if (window.matchMedia("(max-width: 860px)").matches) setMobilePane("brief");
  el.promptInput.focus();
  toast("Novo projeto — descreva o que você quer.", "info");
}

// ── library ──────────────────────────────────────────────────────────
async function openLibrary() {
  await save({ silent: true });
  let projects = [];
  try { projects = await store.listProjects(); } catch (e) { projects = []; }
  const grid = h("div", { class: "libGrid" });
  let query = "";
  // The store hands these back most-recently-updated first, so "recent" is the
  // list as it arrives. The others are re-sorted here rather than in the store,
  // because the whole library is already in memory.
  let sort = "recent";
  const SORTS = [["recent", "Recentes"], ["name", "Nome"], ["size", "Maiores"]];
  const shownProjects = () => {
    const q = query.trim().toLowerCase();
    const list = q
      ? projects.filter((p) => ((p.title || "") + " " + (p.prompt || "") + " " + (p.kind || "")).toLowerCase().includes(q))
      : projects.slice();
    if (sort === "name") list.sort((a, b) => String(a.title || "").localeCompare(String(b.title || ""), undefined, { sensitivity: "base" }));
    else if (sort === "size") list.sort((a, b) => (b.codeBytes || 0) - (a.codeBytes || 0));
    return list;
  };
  const repaint = async () => {
    const shown = shownProjects();
    grid.innerHTML = "";
    if (!shown.length) {
      grid.append(h("div", { class: "codePlaceholder", text: projects.length ? "Nenhum projeto combina com “" + query.trim() + "”." : "Nenhum projeto ainda. Crie algo e ele aparece aqui." }));
      return;
    }
    grid.append(
      ...shown.map((p) => {
        const hue = hueFor(p.id);
        const initials = (p.title || "Sem título").split(/\s+/).slice(0, 2).map((w) => w[0] || "").join("").toUpperCase() || "?";
        return h("div", { class: "libCard" },
          h("div", { class: "libTop", style: { background: `linear-gradient(135deg, hsl(${hue} 65% 52%), hsl(${(hue + 45) % 360} 62% 40%))` }, text: initials }),
          h("div", { class: "libBody" },
            h("b", { text: p.title || "Projeto sem título" }),
            h("span", { class: "meta" },
              h("span", { text: (p.kind === "website" ? "Site" : "App") }),
              h("span", { text: formatWhen(p.updatedAt) }),
              h("span", { text: p.codeBytes ? bytes(p.codeBytes) : "vazio" })),
            p.prompt ? h("span", { class: "hint", text: p.prompt.slice(0, 90) + (p.prompt.length > 90 ? "…" : "") }) : null),
          h("div", { class: "libActions" },
            h("button", { class: "miniBtn", text: "Abrir", onclick: async () => { const full = await store.getProject(p.id); m.close(); if (full) await applyProject(full); } }),
            // A build can be named from the top bar once it is open, but that is
            // a trip through the build just to fix its name — so the library can
            // do it in place, without opening (or disturbing) the build.
            h("button", { class: "miniBtn", text: "Renomear", onclick: async () => {
              const name = await promptDialog("Rename this build", {
                label: "Nome do projeto", value: p.title || "", placeholder: "Projeto sem título",
              });
              if (name == null) return;
              const clean = String(name).trim().slice(0, TITLE_MAX);
              if (!clean) { toast("O projeto precisa de um nome.", "error", 3000); return; }
              const full = await store.getProject(p.id);
              if (!full) return;
              full.title = clean;
              // Renaming is metadata, not an edit to the build, so `updatedAt`
              // is left alone and the list keeps its order (and the card's age).
              await store.putProject(full);
              if (state.project && state.project.id === p.id) {
                state.project.title = clean;
                el.projTitle.value = clean;
                el.chromeUrl.textContent = fileName();
              }
              projects = await store.listProjects();
              repaint();
              toast("Renomeado.", "success", 2400);
            } }),
            h("button", { class: "miniBtn", text: "Duplicar", onclick: async () => {
              const full = await store.getProject(p.id);
              if (!full) return;
              const copy = { ...full, id: uid(), title: (full.title || "Sem título") + " cópia", createdAt: Date.now(), updatedAt: Date.now() };
              await store.putProject(copy);
              // A duplicate has to be a real duplicate. The generated app's own
              // saved data lives in a separate folder, so without this the copy
              // boots on an empty database — the exact state the export/import
              // path goes out of its way to preserve.
              try { await store.setAppData(copy.id, await store.getAppData(full.id)); } catch (e) {}
              projects = await store.listProjects();
              repaint();
              toast("Duplicado.", "success");
            } }),
            h("button", { class: "miniBtn", text: "Excluir", onclick: async () => {
              const ok = await confirmDialog("Excluir este projeto?", "“" + (p.title || "Projeto sem título") + "” será removido deste navegador para sempre.", "Excluir");
              if (!ok) return;
              // Remember the id before removing it: a queued app-data write for
              // this build must not recreate its record after the delete.
              state.removedIds.add(p.id);
              await store.removeProject(p.id);
              await store.removeAppData(p.id);
              if (state.project && state.project.id === p.id) await applyProject(blankProject());
              projects = await store.listProjects();
              repaint();
            } })),
        );
      }),
    );
  };
  await repaint();

  const searchInput = h("input", {
    class: "input", type: "search", spellcheck: "false", "aria-label": "Buscar seus projetos",
    placeholder: "Buscar seus projetos…",
  });
  searchInput.addEventListener("input", () => { query = searchInput.value; repaint(); });

  const sortSeg = h("div", { class: "seg sm", role: "group", "aria-label": "Ordenar projetos por" },
    ...SORTS.map(([id, label]) =>
      h("button", { type: "button", "data-sort": id, class: sort === id ? "on" : "", title: "Ordenar por " + label.toLowerCase(), onclick: () => {
        sort = id;
        for (const b of sortSeg.children) b.classList.toggle("on", b.dataset.sort === id);
        repaint();
      } }, h("span", { text: label }))),
  );

  const usageHint = h("p", { class: "hint", style: { marginTop: "10px" } });
  const body = h("div", {},
    h("div", { class: "libTools" }, searchInput, sortSeg),
    grid,
    h("div", { class: "dropZone", id: "libDrop", text: "Solte um .html aqui (ou clique para importar) — ou um projeto .json do Lóvabou" }),
    usageHint,
  );
  // Every build lives in this browser, so how much room they are taking is worth
  // knowing — a build with attachments is not small, and the quota is finite.
  // The estimate is optional: it is simply omitted where the API is unavailable.
  Promise.resolve()
    .then(() => store.estimateUsage())
    .then((u) => {
      if (!u || !u.usage) return;
      usageHint.textContent =
        "Usando " + bytes(u.usage) + " do armazenamento deste navegador para este app" +
        (u.quota ? " (" + bytes(u.quota) + " disponíveis)" : "") + ".";
    })
    .catch(() => {});

  const m = modal({
    title: "Seus projetos",
    wide: true,
    body,
    actions: [
      { label: "Novo projeto", kind: "primary", onClick: () => { newProject(true); } },
      { label: "Fechar" },
    ],
  });

  const drop = body.querySelector("#libDrop");
  const pickFile = () => {
    const inp = h("input", { type: "file", accept: ".html,.htm,.json,text/html,application/json" });
    inp.addEventListener("change", async () => {
      const f = inp.files && inp.files[0];
      if (f) {
        const ok = await importFile(f);
        if (ok) { m.close(); }
      }
    });
    inp.click();
  };
  drop.addEventListener("click", pickFile);
  drop.addEventListener("dragover", (e) => { e.preventDefault(); e.stopPropagation(); drop.classList.add("hot"); });
  drop.addEventListener("dragleave", (e) => { e.stopPropagation(); drop.classList.remove("hot"); });
  // The drop is owned here: without stopPropagation it would also reach the
  // window-level handler, which sees a drop that is not over the work pane and
  // so treats the file as source material — attaching the very .html you just
  // imported to the build that was open behind this dialog.
  drop.addEventListener("drop", async (e) => {
    e.preventDefault();
    e.stopPropagation();
    drop.classList.remove("hot");
    const f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
    if (f) { const ok = await importFile(f); if (ok) m.close(); }
  });
}

// Attachments and the generated app's own saved data round-trip through the
// project file, so "backup / move device" is actually a backup. Imported
// material is validated and re-capped rather than trusted: a project file is
// just a JSON file someone else could have written.
const DATAURL_MAX = 2000000;
// Project files in an imported project file are coerced to the same shape the
// model pipeline enforces: valid names, text content, same caps.
function sanitizeDocFiles(raw) {
  const list = Array.isArray(raw) ? raw : [];
  const out = [];
  let total = 0;
  for (const f of list) {
    if (!f || typeof f !== "object") continue;
    if (!docFileNameOk(f.name)) continue;
    const content = String(f.content == null ? "" : f.content);
    if (!content.trim() || content.length > 20480) continue;
    if (out.length >= 30 || total + content.length > 200000) break;
    out.push({ name: f.name, content });
    total += content.length;
  }
  return out;
}

function sanitizeFiles(raw) {
  const list = Array.isArray(raw) ? raw : [];
  const out = [];
  for (const f of list) {
    if (!f || typeof f !== "object") continue;
    if (out.length >= MAX_ATTACHMENTS) break;
    if (f.kind === "image") {
      if (typeof f.dataUrl !== "string" || !/^data:image\//i.test(f.dataUrl) || f.dataUrl.length > DATAURL_MAX) continue;
      out.push({ id: uid(), kind: "image", name: String(f.name || "image").slice(0, 120), size: f.size | 0, w: f.w | 0, h: f.h | 0, dataUrl: f.dataUrl });
    } else {
      if (typeof f.text !== "string") continue;
      out.push({
        id: uid(), kind: "text", via: f.via === "pdf" ? "pdf" : undefined,
        name: String(f.name || "file").slice(0, 120), size: f.size | 0,
        chars: f.chars | 0, truncated: !!f.truncated, text: f.text.slice(0, MAX_TEXT_CHARS),
      });
    }
  }
  return out;
}

// The generated app's saved data rides in the project file, and a project file
// is JSON someone else could have written — so it is coerced to the shape the
// preview runtime can actually seed: a flat object of string values, under the
// same ceiling a live write gets. A non-string value would reach the generated
// app through localStorage.getItem as a number or an object, which no real
// localStorage would ever hand back.
function sanitizeAppData(raw) {
  const out = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  let total = 0;
  for (const k of Object.keys(raw)) {
    if (k === "__proto__") continue;
    const v = typeof raw[k] === "string" ? raw[k] : null;
    if (v == null || v.length > APPDATA_MAX_VALUE) continue;
    if (total + k.length + v.length > APPDATA_MAX_TOTAL) break;
    out[k] = v;
    total += k.length + v.length;
  }
  return out;
}

// A string or a safe fallback — used everywhere an imported field is read, so a
// hand-edited project file can never put a non-string into the code pane, the
// title input or the save path.
const asString = (v, fallback = "") => (typeof v === "string" ? v : fallback);

// Does this JSON look like one of our project files? An exported project always
// carries `code` and/or `prompt`, and usually `files`/`versions`; a random
// config.json carries none of those, and importing it as an empty build is worse
// than refusing it.
function looksLikeProject(o) {
  if (!o || typeof o !== "object" || Array.isArray(o)) return false;
  return (
    typeof o.code === "string" || typeof o.prompt === "string" ||
    Array.isArray(o.files) || Array.isArray(o.versions)
  );
}

// Version history and the thread are restored from the same untrusted file, so
// both are filtered down to the shape the app actually renders (a version needs
// a string `code`; a message needs a role and non-empty text).
function sanitizeVersions(raw) {
  const out = [];
  for (const v of Array.isArray(raw) ? raw : []) {
    if (!v || typeof v !== "object" || typeof v.code !== "string" || !v.code) continue;
    out.push({
      id: asString(v.id) || uid(),
      at: typeof v.at === "number" ? v.at : Date.now(),
      label: asString(v.label, "Versão").slice(0, 200),
      code: v.code,
    });
  }
  return out.slice(0, MAX_VERSIONS);
}

function sanitizeChat(raw) {
  const out = [];
  for (const m of Array.isArray(raw) ? raw : []) {
    if (!m || typeof m !== "object") continue;
    const text = asString(m.text);
    if (!text.trim()) continue;
    out.push({
      id: asString(m.id) || uid(),
      role: m.role === "user" ? "user" : "assistant",
      text: text.slice(0, 4000),
      at: typeof m.at === "number" ? m.at : Date.now(),
      meta: asString(m.meta).slice(0, 400),
      kind: "chat", stream: "", before: null, pending: false, error: !!m.error,
    });
  }
  return out.slice(-MAX_CHAT);
}

async function importFile(file) {
  try {
    const text = await file.text();
    if (/\.json$/i.test(file.name)) {
      const obj = JSON.parse(text);
      // A project file is JSON someone else could have written, so every field
      // is validated and coerced rather than trusted. `code` that is not a
      // string (an object, a number) breaks the code pane and the preview, and a
      // non-string `prompt` breaks saving — so this is correctness, not
      // politeness. A JSON file that is not a Lóvabou project at all is refused
      // instead of quietly becoming an empty build.
      if (!looksLikeProject(obj)) {
        toast("Esse JSON não parece um arquivo de projeto do Lóvabou.", "error", 4600);
        return false;
      }
      const p = blankProject({
        title: (asString(obj.title) || file.name.replace(/\.json$/i, "")).slice(0, TITLE_MAX),
        kind: obj.kind === "website" ? "website" : "app",
        stack: obj.stack === "react" ? "react" : "vanilla",
        tailwind: obj.tailwind === true,
        backend: obj.backend === true,
        styleId: STYLES.some((s) => s.id === obj.styleId) ? obj.styleId : "auto",
        depth: depthById(obj.depth).id,
        prompt: asString(obj.prompt),
        code: asString(obj.code),
        plan: obj.plan && typeof obj.plan === "object" && typeof obj.plan.raw === "string" ? obj.plan : null,
        files: sanitizeFiles(obj.files),
        docFiles: sanitizeDocFiles(obj.docFiles),
        versions: sanitizeVersions(obj.versions),
        chat: sanitizeChat(obj.chat),
      });
      // The generated app's own storage comes back with it, so a move between
      // devices does not land the build on an empty database.
      const appData = sanitizeAppData(obj.appData);
      await store.putProject(p);
      // Write the saved data BEFORE applying the project: applyProject fetches it
      // to seed the preview, so writing it afterwards would land a build that has
      // already booted empty.
      if (Object.keys(appData).length) { try { await store.setAppData(p.id, appData); } catch (e) {} }
      await applyProject(p);
      toast("Projeto importado.", "success");
      return true;
    }
    // Only text that actually contains markup is imported as a build. Without
    // this the `extractHtml` fallback (which wraps *anything* in a document, so
    // model output that is a fragment still works) made the size guard below
    // unreachable, and any text file became a nonsense build with its own name.
    if (!/<[a-zA-Z!/][^>]*>/.test(text)) {
      toast("Isso não parece um arquivo HTML.", "error", 4600);
      return false;
    }
    const html = extractHtml(text);
    if (!html || html.length < 40) {
      toast("Isso não parece um arquivo HTML.", "error");
      return false;
    }
    const p = blankProject({
      title: file.name.replace(/\.html?$/i, "").slice(0, TITLE_MAX),
      kind: /<nav[\s>]/i.test(html) || /<footer[\s>]/i.test(html) ? "website" : "app",
      stack: /text\/babel|ReactDOM\.createRoot|react\.production/i.test(html) ? "react" : "vanilla",
      tailwind: /tailwindcss\/browser/i.test(html),
      backend: /LovaDB|__forgeCmd:'db-|__forgeCmd:"db-/i.test(html),
      code: html,
      prompt: "",
    });
    pushVersion(p, "Arquivo importado");
    await store.putProject(p);
    await applyProject(p);
    toast("“" + p.title + "” importado.", "success");
    return true;
  } catch (e) {
    toast("Não deu para ler esse arquivo.", "error");
    return false;
  }
}

// ── version history ──────────────────────────────────────────────────
function openHistory() {
  const p = state.project;
  const versions = (p.versions || []).filter((v) => v.code);
  const body = h("div", {});
  if (!versions.length) {
    body.append(h("p", { class: "modalText", text: "Sem versões ainda. Cada construção e cada mudança vira uma versão para voltar quando quiser." }));
  } else {
    body.append(
      ...versions.map((v, i) => {
        // The newest entry is normally the document on screen, but a project
        // file can carry versions that no longer match it, so the "current"
        // test is by content, not by position.
        const current = i === 0 && v.code === p.code;
        return h("div", { class: "logRow", style: { alignItems: "center" } },
          h("span", { class: "lv", style: { width: "58px" }, text: current ? "Atual" : "#" + (i + 1) }),
          h("span", { class: "msg" },
            h("b", { style: { color: "var(--text)" }, text: v.label || "Versão" }),
            h("span", { style: { color: "var(--text-faint)" }, text: "  ·  " + formatWhen(v.at) + "  ·  " + bytes(new Blob([v.code]).size) })),
          // The newest entry IS the document on screen, so "restore" on it does
          // nothing except push another copy into the history — it says so
          // instead of offering the button.
          current
            ? h("span", { class: "hint", style: { flex: "none" }, text: "atual" })
            : h("button", {
                class: "miniBtn",
                text: "Restaurar",
                onclick: async () => {
                  if (state.generating) { toast("Espere a construção atual terminar.", "error"); return; }
                  state.project.code = v.code;
                  // Restoring changes the document, so it counts as a revision — the
                  // same counter a run uses to work out whether it changed anything.
                  state.codeRev++;
                  pushVersion(state.project, "Restaurado “" + (v.label || "versão") + "”");
                  renderCode(v.code, { highlight: true });
                  el.codeScroll.scrollTop = 0;
                  loadPreview();
                  syncKindUI();
                  syncQuickChips();
                  save({ silent: true });
                  setStatus();
                  m.close();
                  toast("Restaurado.", "success");
                },
              }));
      }),
    );
  }
  const m = modal({ title: "Histórico de versões", wide: true, body, actions: [{ label: "Fechar" }] });
}

// ── export ───────────────────────────────────────────────────────────
async function openExport() {
  const p = state.project;
  const has = !!(p && p.code);
  const fileNameGuess = fileName();
  const body = h("div", {},
    has ? h("p", { class: "modalText", text: "Seu projeto nasce como um único .html — sem servidor, sem build. Quando finalizar, separe em arquivos (index.html + styles.css + app.js) e envie ao GitHub num branch, ou baixe e hospede onde quiser." })
      : h("p", { class: "modalText", text: "Nada para exportar ainda — construa algo primeiro." }),
    has ? h("div", { style: { display: "grid", gap: "8px", marginTop: "14px" } },
      h("button", { class: "btn wide", onclick: () => { download(fileNameGuess, p.code, "text/html"); toast("Baixado " + fileNameGuess, "success"); } }, h("span", { html: icon("download", 16) }), h("span", { text: "Baixar " + fileNameGuess + " (arquivo único)" })),
      h("button", { class: "btn wide", onclick: () => downloadSplitFiles() }, h("span", { html: icon("download", 16) }), h("span", { text: "Baixar separado (multi-arquivo)" })),
      h("button", { class: "btn wide", onclick: async () => { const ok = await copyText(p.code); toast(ok ? "Código copiado — cole onde quiser." : "Falha ao copiar — use o download.", ok ? "success" : "error"); } }, h("span", { html: icon("copy", 16) }), h("span", { text: "Copiar o HTML" })),
      h("button", { class: "btn wide", onclick: () => openInTab() }, h("span", { html: icon("external", 16) }), h("span", { text: "Abrir em nova guia" })),
      h("button", { class: "btn wide", onclick: () => { const data = JSON.stringify({ ...p, versions: p.versions || [], appData: state.appData[p.id] || {} }, null, 2); download(slugTitle(p.title) + ".forge.json", data, "application/json"); } }, h("span", { html: icon("save", 16) }), h("span", { text: "Baixar arquivo do projeto (projeto + dados salvos)" })),
    ) : null,
    has ? h("div", { style: { marginTop: "18px" } },
      h("h4", { style: { fontSize: "13px", marginBottom: "6px" }, text: "GitHub — enviar para um branch" }),
      h("p", { class: "hint", text: "Crie um token (PAT) com permissão Contents: write no repo. O token fica só neste navegador (forge-settings) — nunca sai daqui para outro lugar além da api.github.com." }),
      h("div", { style: { display: "grid", gap: "8px", marginTop: "10px" } },
        h("label", { class: "fieldLabel", text: "Token (PAT)" }),
        h("input", { class: "input", id: "ghToken", type: "password", placeholder: "github_pat_…", autocomplete: "off" }),
        h("label", { class: "fieldLabel", text: "Repositório (dono/repo)" }),
        h("input", { class: "input", id: "ghRepo", placeholder: "seu-usuario/minha-landing" }),
        h("div", { style: { display: "flex", gap: "8px" } },
          h("div", { style: { flex: "1" } }, h("label", { class: "fieldLabel", text: "Branch" }), h("input", { class: "input", id: "ghBranch", placeholder: "forge" })),
          h("div", { style: { flex: "2" } }, h("label", { class: "fieldLabel", text: "Mensagem do commit" }), h("input", { class: "input", id: "ghMsg", placeholder: "Lóvabou: nova versão" })),
        ),
        h("p", { class: "hint", id: "ghStatus", text: "" }),
        h("div", { style: { display: "flex", gap: "8px", flexWrap: "wrap" } },
          h("button", { class: "btn sm primary", onclick: (e) => pushSplitToGithub(e.target.closest("div").parentElement.parentElement) }, h("span", { html: icon("upload", 15) }), h("span", { text: "Enviar arquivos ao GitHub" })),
          h("button", { class: "btn sm", onclick: () => downloadSplitFiles() }, h("span", { html: icon("download", 15) }), h("span", { text: "Só baixar separado" })),
        ),
      ),
    ) : null,
    has ? h("div", { style: { marginTop: "18px" } },
      h("h4", { style: { fontSize: "13px", marginBottom: "6px" }, text: "Publicar no Perchance" }),
      h("p", { class: "hint", text: "Geradores Perchance também são só HTML. Crie um gerador novo, abra o index.html no painel de código e cole — você ganha uma página compartilhável em perchance.org/seu-nome sem hospedagem." }),
      h("div", { style: { marginTop: "8px", display: "flex", gap: "8px" } },
        h("button", { class: "btn sm", onclick: async () => { const ok = await copyText(p.code); toast(ok ? "HTML copiado — cole no index.html do novo gerador." : "Falha ao copiar.", ok ? "success" : "error"); } }, h("span", { html: icon("copy", 15) }), h("span", { text: "Copiar para o Perchance" })),
        h("a", { class: "btn sm", href: "https://perchance.org/new", target: "_blank", rel: "noopener" }, h("span", { html: icon("plus", 15) }), h("span", { text: "Novo gerador" })),
      ),
    ) : null,
  );
  modal({ title: "Exportar", wide: true, body, actions: [{ label: "Fechar" }] });
  try {
    const [t, r, b] = await Promise.all([
      store.getSetting("github-token", ""), store.getSetting("github-repo", ""), store.getSetting("github-branch", "forge"),
    ]);
    const q = (id, v) => { const n = body.querySelector("#" + id); if (n && v) n.value = v; };
    q("ghToken", t); q("ghRepo", r); q("ghBranch", b || "forge");
  } catch (e) {}
}

// The shippable project: the stored document split into real files, with the
// project files linked and shipped (multi-file output for download/GitHub).
function exportFiles(p) {
  const files = splitProjectFiles((p && p.code) || "", { docFiles: docFilesOf() });
  files.push({ path: "README.md", content: buildReadme({ title: (p && p.title) || "", brief: (p && p.prompt) || "", docFiles: files.filter((f) => f.path !== "index.html") }) });
  return files;
}

function downloadSplitFiles() {
  const p = state.project;
  if (!p || !p.code) { toast("Nada para exportar ainda.", "error"); return; }
  const files = exportFiles(p);
  for (const f of files) download(f.path, f.content, f.path.endsWith(".html") ? "text/html" : f.path.endsWith(".css") ? "text/css" : f.path.endsWith(".js") ? "text/javascript" : "text/markdown");
  toast(files.map((f) => f.path).join(" + ") + " baixados — suba a pasta ao GitHub.", "success", 5200);
}

async function pushSplitToGithub(scope) {
  const get = (id) => (scope && scope.querySelector("#" + id) ? scope.querySelector("#" + id).value : (document.getElementById(id) || {}).value || "");
  const token = String(get("ghToken") || "").trim();
  const repoFull = String(get("ghRepo") || "").trim();
  const branch = String(get("ghBranch") || "").trim() || "forge";
  const message = String(get("ghMsg") || "").trim() || ("Lóvabou: " + (state.project.title || "atualização"));
  const status = (scope && scope.querySelector("#ghStatus")) || document.getElementById("ghStatus");
  const say = (t) => { if (status) status.textContent = t; };
  if (!token) { toast("Cole seu token do GitHub (PAT com Contents: write).", "error", 5000); return; }
  if (!parseRepoFull(repoFull)) { toast("Repositório inválido — use dono/repo.", "error", 5000); return; }
  if (!state.project || !state.project.code) { toast("Nada para enviar.", "error"); return; }
  say("Separando arquivos…");
  const files = exportFiles(state.project);
  say("Enviando " + files.map((f) => f.path).join(", ") + " para " + repoFull + " @ " + branch + "…");
  toast("Enviando ao GitHub…", "info", 3000);
  try {
    const out = await pushToGithub({ token, repoFull, branch, message, files, onStep: (f) => say("Enviando " + f + "…") });
    try {
      await Promise.all([
        store.setSetting("github-repo", repoFull), store.setSetting("github-branch", out.branch),
        store.setSetting("github-token", token),
      ]);
    } catch (e) {}
    say("Pronto: " + out.files.join(", ") + " no branch " + out.branch + ".");
    toast("Enviado ao GitHub — veja em " + out.branch + ".", "success", 6000);
    window.open(out.url, "_blank", "noopener");
  } catch (e) {
    const msg = String((e && e.message) || e || "falha");
    say("Falha: " + msg.slice(0, 220));
    toast("Falha no GitHub: " + msg.slice(0, 160), "error", 7000);
  }
}

function openInTab() {
  const html = previewDoc();
  if (!html) return;
  try {
    const url = URL.createObjectURL(new Blob([html], { type: "text/html" }));
    const w = window.open(url, "_blank");
    if (!w) toast("Seu navegador bloqueou o popup — baixe o arquivo.", "error", 5000);
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  } catch (e) {
    toast("Não deu para abrir nova guia — baixe o arquivo.", "error");
  }
}

// ── help ─────────────────────────────────────────────────────────────
function openHelp() {
  const rows = [
    ["Construir a partir do resumo", "Ctrl + Enter"],
    ["Enviar mensagem no chat", "Enter"],
    ["Nova linha no chat", "Shift + Enter"],
    ["Salvar agora", "Ctrl + S"],
    ["Focar o resumo", "Ctrl + K"],
    ["Novo projeto", "Ctrl + N"],
    ["Seus projetos", "Ctrl + O"],
    ["Histórico de versões", "Ctrl + H"],
    ["Dividido / Prévia / Código", "Ctrl + 1 / 2 / 3"],
    ["Parar a construção", "Esc"],
  ];
  const body = h("div", {},
    h("p", { class: "modalText", text: "Descreva o que você quer — um app ou um site — e o Lóvabou escreve como um único arquivo HTML. Depois continue conversando: \u201cdeixe a barra lateral recolhível\u201d, \u201cadicionar modo escuro\u201d, \u201co gráfico deveria ser semanal\u201d." }),
    h("p", { class: "modalText", style: { marginTop: "14px" }, text: "A profundidade controla até onde o Lóvabou vai. Enxuto faz uma passada limpa — bom para ferramenta única ou landing page. Completo desenha telas, recursos e dados antes de escrever. Máximo faz tudo isso, aprofunda e revisa o próprio código antes de mostrar — mais lento, ideal para softwares complexos." }),
    h("p", { class: "modalText", style: { marginTop: "14px" }, text: "Você pode pedir essa revisão quando quiser: o botão de alvo acima da prévia relê seu app e corrige defeitos reais — controles mortos, estados que não atualizam, casos faltando. É mais útil depois de clicar pela prévia, porque ele vê o que você fez e o que aconteceu." }),
    h("p", { class: "modalText", style: { marginTop: "14px" }, text: "Em Tecnologia você escolhe Vanilla (JavaScript puro, leve) ou React (componentes e hooks via CDN, ainda num único arquivo). O repair, a prévia e a exportação funcionam igual nos dois — no modo React o JavaScript fica num bloco text/babel e a exportação separa index.html + styles.css." }),
    h("table", { class: "kbdTable", style: { marginTop: "12px" } },
      ...rows.map(([label, kbd]) => h("tr", {}, h("td", { text: label }), h("td", {}, h("kbd", { text: kbd })))),
    ),
    h("p", { class: "hint", style: { marginTop: "12px" }, text: "Bons resumos dizem o assunto, a interação principal e a sensação. Quanto mais específico sobre o que faz, melhor o resultado." }),
  );
  modal({ title: "Como o Lóvabou funciona", wide: true, body, actions: [{ label: "Entendi" }] });
}

// ── status bar ───────────────────────────────────────────────────────
function setStatus() {
  const p = state.project;
  syncReviewBtn();
  syncDocActions();
  syncPickBtn();
  const dev = DEVICES.find((d) => d.id === state.device) || DEVICES[0];
  const stats = codeStats(p ? p.code : "");
  el.statusLeft.innerHTML = "";
  el.statusLeft.append(
    h("span", { html: icon(state.kind === "website" ? "globe" : "grid", 13) }),
    h("span", { text: (state.kind === "website" ? "Site" : "App") + " · " + (state.stack === "react" ? "React" : "Vanilla") + (state.tailwind ? " + Tailwind" : "") + (state.backend ? " + BD" : "") + " · " + depthById(state.depth).label + " · " + dev.label + " · " + (VIEWS.find((v) => v.id === state.view) || {}).label }),
  );
  el.statusRight.innerHTML = "";
  const parts = [];
  if (stats.lines) parts.push(stats.lines + " linhas");
  if (stats.bytes) parts.push(bytes(stats.bytes));
  const r = state.report;
  if (state.generating) {
    parts.push('<span class="bad"><i class="dot"></i>escrevendo…</span>');
  } else if (p && p.code) {
    const blank = r && (r.nodes | 0) < 3 && !String(r.text || "").trim();
    const wide = r && r.sw && r.w && r.sw > r.w + 2;
    parts.push(blank ? '<span class="bad"><i class="dot"></i>prévia vazia</span>' : '<span class="ok"><i class="dot"></i>pronto</span>');
    if (r && !blank && r.nodes) parts.push(r.nodes + " elementos");
    if (wide) parts.push('<span class="bad"><i class="dot"></i>estoura na horizontal</span>');
  }
  el.statusRight.innerHTML = parts.join(" · ");
}

// ── events ───────────────────────────────────────────────────────────
function wireEvents() {
  el.btnGenerate.addEventListener("click", () => startGeneration());
  el.btnStop.addEventListener("click", () => stopGeneration());
  el.btnSurprise.addEventListener("click", () => {
    const t = TEMPLATES[Math.floor(Math.random() * TEMPLATES.length)];
    useTemplate(t);
  });
  el.btnSend.addEventListener("click", () => { if (state.generating) stopGeneration(); else chatSend(); });
  el.btnReload.addEventListener("click", () => { loadPreview(); toast("Prévia recarregada.", "info", 1600); });
  el.btnReview.addEventListener("click", reviewCode);
  el.btnPick.addEventListener("click", togglePick);
  el.btnOpenTab.addEventListener("click", openInTab);
  el.btnEdit.addEventListener("click", toggleEdit);
  el.btnCopy.addEventListener("click", async () => {
    const v = viewedContent();
    if (!v.content) return;
    const ok = await copyText(v.content);
    toast(ok ? "Código copiado." : "Falha ao copiar — use o botão de download.", ok ? "success" : "error", 2200);
  });
  el.btnDownload.addEventListener("click", () => {
    const v = viewedContent();
    if (!v.content) return;
    download(v.name, v.content, v.name.endsWith(".css") ? "text/css" : v.name.endsWith(".js") ? "text/javascript" : "text/html");
    toast("Baixado " + v.name, "success", 2200);
  });
  el.btnLibrary.addEventListener("click", () => openLibrary());
  el.btnNew.addEventListener("click", () => newProject());
  el.btnHistory.addEventListener("click", () => openHistory());
  el.btnExport.addEventListener("click", () => openExport());
  el.btnHelp.addEventListener("click", () => openHelp());
  el.btnPlan.addEventListener("click", () => openPlan());
  el.btnTheme.addEventListener("click", toggleTheme);
  el.errPill.addEventListener("click", (e) => {
    const t = e.target;
    if (t.closest && t.closest(".fixBtn")) { autoFix(null, { force: true }); return; }
    setCodeTab("log");
    syncCodeTabUI();
  });

  for (const b of el.codeTabs.children) b.addEventListener("click", () => { setCodeTab(b.dataset.code); syncCodeTabUI(); });
  for (const b of el.paneTabs.children) b.addEventListener("click", () => setPane(b.dataset.pane));

  el.projTitle.addEventListener("input", () => { if (state.project) state.project.title = el.projTitle.value; el.chromeUrl.textContent = fileName(); scheduleSave(); });
  el.promptInput.addEventListener("input", () => { updatePromptCount(); scheduleSave(); });
  // Enter sends, Shift+Enter is a newline. The event is stopped here so the
  // window-level shortcut never sees it too (that would send twice).
  el.chatInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      e.stopPropagation();
      chatSend();
    }
  });
  el.chatInput.addEventListener("input", () => { chatGrow(); scheduleSave(); });

  window.addEventListener("resize", () => { applyDevice(); syncViewUI(); measureSoon(); });
  if (window.ResizeObserver) new ResizeObserver(() => { applyDevice(); measureSoon(); }).observe(el.stageScroll);

  // Edits are saved on a short debounce, so closing or backgrounding the tab
  // within that window used to drop them. Flush the pending save on the way out
  // — and the generated app's own pending storage write with it.
  const flushSave = () => {
    try { scheduleSave.flush(); } catch (e) {}
    try { flushAppData(); } catch (e) {}
  };
  window.addEventListener("pagehide", flushSave);
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") flushSave(); });

  window.addEventListener("keydown", (e) => {
    const mod = e.ctrlKey || e.metaKey;
    if (mod && e.key === "Enter") {
      e.preventDefault();
      startGeneration();
      return;
    }
    if (mod && (e.key === "s" || e.key === "S")) { e.preventDefault(); save().then(() => toast("Salvo.", "success", 1500)); return; }
    if (mod && (e.key === "k" || e.key === "K")) { e.preventDefault(); el.promptInput.focus(); return; }
    if (mod && (e.key === "n" || e.key === "N")) { e.preventDefault(); newProject(); return; }
    if (mod && (e.key === "o" || e.key === "O")) { e.preventDefault(); openLibrary(); return; }
    if (mod && (e.key === "h" || e.key === "H")) { e.preventDefault(); openHistory(); return; }
    if (mod && e.key === "1") { e.preventDefault(); setMobilePane("preview"); setView(NARROW ? "preview" : "split"); return; }
    if (mod && e.key === "2") { e.preventDefault(); setView("preview"); setMobilePane("preview"); return; }
    if (mod && e.key === "3") { e.preventDefault(); setView("code"); setMobilePane("code"); return; }
    if (e.key === "Escape" && state.generating) { e.preventDefault(); stopGeneration(); return; }
    if (e.key === "Escape" && state.editing) { toggleEdit(); return; }
  });

  // ── attachments: button, picker, drag & drop, paste ──────────────────
  setAttachBusy(false);
  el.btnAttach.addEventListener("click", () => { if (!el.btnAttach.disabled) el.attachInput.click(); });
  el.attachInput.addEventListener("change", () => {
    const picked = el.attachInput.files;
    el.attachInput.value = "";
    if (picked && picked.length) addAttachments(picked);
  });
  const dragHasFiles = (e) => {
    const dt = e.dataTransfer;
    if (!dt) return false;
    if (dt.items && dt.items.length) return [...dt.items].some((i) => i.kind === "file");
    return !!(dt.types && [...dt.types].indexOf("Files") >= 0);
  };
  // A lone .html dropped on the work pane is "open this build"; anything else
  // (and anything dropped on the brief) is source material for the AI to read.
  const isBuildDrop = (e) => {
    const dt = e.dataTransfer;
    if (!dt) return false;
    // During dragover the browser hides the file list, so the only thing we can
    // look at is the item's MIME type; at drop time the real name is available.
    let count = 0;
    let name = null;
    let type = "";
    if (dt.files && dt.files.length) {
      count = dt.files.length;
      name = dt.files[0].name || "";
      type = dt.files[0].type || "";
    } else if (dt.items && dt.items.length) {
      for (const it of dt.items) {
        if (it.kind !== "file") continue;
        count++;
        if (!type) type = it.type || "";
      }
    }
    if (count !== 1) return false;
    // A single .html is "open this build"; so is a .forge.json project file —
    // the app's own export, which should be re-openable by dropping it back.
    const looksHtml = /\.html?$/i.test(name || "") || (!name && type === "text/html");
    const looksProject = /\.forge\.json$/i.test(name || "");
    if (!looksHtml && !looksProject) return false;
    try {
      const node = document.elementFromPoint(e.clientX || 0, e.clientY || 0);
      return !!(node && el.workPane.contains(node));
    } catch (err) {
      return false;
    }
  };
  let dragHide = null;
  // A dialog owns whatever is dropped on it (the library imports; the others
  // have nothing to do with files). Without this a drop anywhere over a dialog
  // would fall through to the window handler and quietly attach the file as
  // source material to the build behind it.
  const inDialog = (e) => {
    const t = e.target;
    return !!(t && t.closest && t.closest("#modalCtn"));
  };
  const hideDrop = () => {
    if (dragHide) clearTimeout(dragHide);
    dragHide = setTimeout(() => { el.dropOverlay.hidden = true; }, 150);
  };
  window.addEventListener("dragover", (e) => {
    if (!dragHasFiles(e)) return;
    if (inDialog(e)) { hideDrop(); return; }
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
    const imp = isBuildDrop(e);
    el.dropOverlay.textContent = imp ? "Solte para abrir este projeto" : "Solte para anexar — a IA vai ler";
    el.dropOverlay.classList.toggle("import", imp);
    el.dropOverlay.hidden = false;
    if (dragHide) clearTimeout(dragHide);
    dragHide = setTimeout(() => { el.dropOverlay.hidden = true; }, 150);
  });
  window.addEventListener("dragleave", hideDrop);
  window.addEventListener("drop", async (e) => {
    const files = e.dataTransfer && e.dataTransfer.files;
    if (!files || !files.length) return;
    e.preventDefault();
    if (dragHide) clearTimeout(dragHide);
    el.dropOverlay.hidden = true;
    const dialog = inDialog(e);
    if (dialog) return;
    if (isBuildDrop(e)) await importFile(files[0]);
    else await addAttachments(files);
  });
  document.addEventListener("paste", (e) => {
    const dt = e.clipboardData;
    if (!dt) return;
    const files = [...(dt.files || [])].filter((f) => f && f.size);
    if (files.length) {
      e.preventDefault();
      addAttachments(files);
    }
  });
}

function syncCodeTabUI() {
  for (const b of el.codeTabs.children) b.classList.toggle("on", b.dataset.code === state.codeTab);
  renderLogs();
}

function toggleEdit() {
  // Editing by hand while a pass is streaming anchored edits into the same
  // document is incoherent: the run paints the pane and overwrites the typing on
  // its next edit. Ask them to stop or wait instead of accepting the edit.
  if (state.generating) {
    toast("O Lóvabou ainda está trabalhando — pare antes de editar manualmente.", "info", 3400);
    return;
  }
  if (state.codeTab !== "code" && !state.codeTab.startsWith("file:")) setCodeTab("code");
  const isFile = state.codeTab.startsWith("file:");
  const file = isFile ? docFilesOf().find((f) => "file:" + f.name === state.codeTab) : null;
  if (isFile && !file) { setCodeTab("code"); return; }
  state.editing = !state.editing;
  el.btnEdit.classList.toggle("on", state.editing);
  el.btnEdit.textContent = state.editing ? "Aplicar" : "Editar";
  el.codeView.hidden = state.editing;
  el.codeEdit.hidden = !state.editing;
  if (state.editing) {
    el.codeEdit.value = isFile ? String(file.content || "") : state.project.code || "";
    el.codeEdit.focus();
  } else if (isFile) {
    const v = el.codeEdit.value;
    if (v !== String(file.content || "")) {
      state.project.docFiles = docFilesOf().map((f) => (f.name === file.name ? { name: f.name, content: v } : f));
      state.codeRev++;
      pushVersion(state.project, "Edição manual (" + file.name + ")");
      renderFileView({ name: file.name, content: v });
      loadPreview();
      save({ silent: true });
      setStatus();
      toast("Edição aplicada.", "success", 2200);
    } else {
      renderFileView(file);
    }
  } else {
    const v = el.codeEdit.value;
    if (v !== state.project.code) {
      state.project.code = v;
      state.codeRev++;
      pushVersion(state.project, "Edição manual");
      renderCode(v, { highlight: true });
      loadPreview();
      save({ silent: true });
      syncKindUI();
      syncQuickChips();
      setStatus();
      toast("Edição aplicada.", "success", 2200);
    } else {
      renderCode(state.project.code || "", { highlight: true });
    }
  }
}

// ── boot ─────────────────────────────────────────────────────────────
async function boot() {
  // Sign-in first: without a session the store cannot read or write anything.
  const user = await currentUser();
  if (!user) { mountAuthGate(); return; }
  try { await loadAiSettings(); } catch (e) { console.warn("ai settings", e); }
  mountAiSettings();
  cacheRefs();
  preview = createPreview(el.previewFrame, { onMessage: handlePreviewMessage });
  buildStaticUI();
  applyTheme(savedTheme());
  wireEvents();
  setCodeTab("code");
  applyDevice();
  // Come back the way the user left it. Theme was already remembered; the view,
  // the device and which half of the brief pane was showing were not, even
  // though `forge-settings` was always the home intended for them.
  try {
    const [sv, sd, sp] = await Promise.all([
      store.getSetting("view", ""),
      store.getSetting("device", ""),
      store.getSetting("pane", ""),
    ]);
    if (sv && VIEWS.some((v) => v.id === sv) && !(NARROW && sv === "split")) state.view = sv;
    if (sd && DEVICES.some((d) => d.id === sd)) state.device = sd;
    if (sp === "chat" || sp === "brief") state.pane = sp;
  } catch (e) {}
  setView(state.view);
  syncDeviceUI();
  applyDevice();
  setPane(state.pane);
  setShellPane(window.matchMedia("(max-width: 860px)").matches);

  let project = null;
  try {
    const lastId = await store.loadSessionId();
    if (lastId) project = await store.getProject(lastId);
    if (!project) {
      const all = await store.listProjects();
      project = all[0] || null;
    }
  } catch (e) {
    project = null;
  }
  await applyProject(project || blankProject());
  // Warm up the JSX compiler in the background: by the time a React preview
  // loads, compilation is instant and the frame never needs in-browser Babel.
  // If the frame already loaded raw, it is silently upgraded to compiled.
  loadBabel().then(() => upgradePreviewIfRaw()).catch(() => {});
  updateStats();
  setStatus();
}

if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
else boot();

window.forge = { state, startGeneration, refine, chatSend, setPane, renderChat, runPipeline, applyProject, blankProject, store, save, loadPreview, setCodeTab, setView, setDevice, setStatus, openLibrary, openExport, auditPreview, autoFix, maybeAutoFix, checkReactSyntax, reviewCode, importFile, renderBlueprint, parsePlan, setDepth, setStack, setTailwind, DEPTHS, MAX_AUTOFIX, addAttachments, filesOf, removeAttachment, clearAttachments, attachImagesForAI, renderAttachments, applyStoreOp, flushAppData, sanitizeAppData, syncDocActions, sanitizeFiles, sanitizeVersions, sanitizeChat, looksLikeProject, guardRepairEdits, docErrorOf, repairLanding, autoRepairGate, noteRepairLanding, repairEp, errorSig, compileForPreview, docFilesOf, previewDoc, renderFileTabs, APPDATA_MAX_VALUE, APPDATA_MAX_TOTAL };
