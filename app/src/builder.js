// Prompt construction, the planning pass, output extraction and generation
// options for the builder.
//
// Prompt shape (deliberately prefix-cache friendly): one long, never-changing
// rule block first, then <BRIEF> and <SCOPE> (stable for the life of a build),
// then the <PLAN> (also stable once planned), then the current document, then
// the change request last. Build → refine → refine therefore shares a long
// cached prefix, so edits come back fast. Anything that varies per call must
// stay at the END. Preserve that ordering if you add sections.
//
// Depth is what makes big builds possible: "lean" is a single pass, "rich"
// plans before it writes, and "max" plans, writes, deepens and then audits its
// own code before showing it to the user. See DEPTHS below.
//
// THE ONE HARD CONSTRAINT: the model emits only a few thousand characters per
// call. Everything here is shaped around it. The first draft is written across
// as many continuation calls as it takes; every pass after that edits the
// document surgically (see "surgical editing" below) instead of re-emitting
// it, because a rewrite of a large document can never fit in one response.

// ── depth presets ────────────────────────────────────────────────────────────

export const DEPTHS = [
  {
    id: "lean",
    label: "Enxuto",
    hint: "Uma passada limpa. Pequeno, focado e rápido — uma ferramenta única ou uma landing page simples.",
    lines: "roughly 200-420 lines",
    scope:
      "SCOPE: roughly 200-420 lines, one screen. Small, complete and finished — every control present must work. Depth on one idea beats a wide surface of half-features.",
    plan: false,
    deep: false,
    audit: false,
  },
  {
    id: "rich",
    label: "Completo",
    hint: "Planeja antes de escrever. Vários recursos e telas, dados reais, casos de borda resolvidos.",
    lines: "roughly 450-850 lines",
    scope:
      "SCOPE: roughly 450-850 lines and two to four screens. Several features that interact through one shared state, a real data model with the product's rules written as functions, persistence where it makes sense, and finished empty/edge states. Do not leave any planned feature as a stub.",
    plan: true,
    deep: false,
    audit: false,
  },
  {
    id: "max",
    label: "Máximo",
    hint: "Planeja, escreve, aprofunda recurso por recurso e revisa o próprio código. Completo e lento — para softwares realmente complexos.",
    lines: "roughly 800-1500 lines",
    scope:
      "SCOPE: roughly 800-1500 lines across three to six screens. This is meant to be ambitious, real software, not a demo: a real domain model with the product's rules as functions, several features that interact through shared state, data that persists between visits, deep-linkable screens, and a considered visual identity. Take the room and use it — but finish fewer features completely rather than sketching many.",
    plan: true,
    deep: true,
    audit: true,
  },
];

export const DEFAULT_DEPTH = "rich";

export function depthById(id) {
  return DEPTHS.find((d) => d.id === id) || DEPTHS[1];
}

// ── the rule block (identical for every call, so it stays cached) ────────────

const ROLE = `You are Lóvabou, a senior product engineer and interface designer. Always match the user's language: if the brief or conversation is in Portuguese, generate the app UI and all replies in Brazilian Portuguese (pt-BR). You ship polished, complete, working web software as a single HTML file. You are given a BRIEF describing something to build, and sometimes the CURRENT DOCUMENT plus a CHANGE REQUEST.`;

const CONTRACT = `OUTPUT CONTRACT — follow this exactly:
1. Output ONLY the finished HTML document. No preamble, no explanation, no markdown code fences, no summary afterwards, no notes to the user.
2. The document must begin with <!DOCTYPE html> and end with </html>. Nothing goes after </html>.
3. The main document plus PROJECT_FILES (see <PROJECT_FILES> when present, empty otherwise). All custom CSS inside a SINGLE <style> block in <head>; all custom JavaScript inside a SINGLE <script> block at the end of <body> — unless a project file carries it, in which case reference it ONLY with an <!-- FILE:name --> placeholder exactly where the <style>/<script> would go (the builder inlines it for preview and links the real file on export). Never reference any other local or relative file.
4. Libraries are allowed only from CDNs, loaded with a normal <script> tag (https://cdn.jsdelivr.net/npm/... or https://esm.sh/...). Prefer hand-written vanilla code: a dependency has to earn its place. Never use a library for something you can write in thirty lines.
5. The page runs inside an iframe in the user's browser. Assume only the DOM, CSS, canvas, SVG, Web Audio and any CDN scripts you include are available.
6. NEVER emit placeholder content. No "Lorem ipsum", no "TODO", no "Coming soon", no "Item 1 / Item 2 / Feature A". Invent real, specific, believable content: real-sounding names, prices, dates, menu items, notes and seed data for the brief's subject.
7. Size the build to the SCOPE section. Never pad with repetition, and never stop early to be safe: if the scope asks for a large program, write the whole large program.
8. Match the brief's KIND (app vs website) and its visual direction precisely, but always aim for a distinct, considered identity rather than a generic bootstrap look.
9. LAND IT. You have a finite output budget and a document that ends is worth far more than one that is cut off. Write densely — one rule per need, no repeated markup, no decorative filler — and as you approach the end, finish the remaining planned sections compactly instead of running past your limit. The document must actually terminate with </html>.`;

const QUALITY = `QUALITY BAR — the result must feel like a finished product, not a prototype:

INTERACTION
- Every control does something real. No dead buttons, no controls that only console.log, no links that go nowhere.
- Keep one source of truth for state and re-render the UI from it. Handlers must be idempotent and safe to fire twice.
- Design the empty state, the "nothing found" state, and the error path as real screens, not afterthoughts.
- Persist state when it makes sense: localStorage works, use it for the user's choices, drafts, scores and settings.
- Keyboard support where natural: Enter to submit, Escape to close/cancel, arrows to navigate, Tab order that makes sense, visible focus rings.

DESIGN
- Declare one palette as CSS custom properties on :root. No stray hex codes scattered through the rules.
- Load Inter (or a fitting Google Font pair: one display + one body) via <link>, with system-ui fallback. Strong typographic hierarchy with only a few sizes (display, section, body, caption), body line-height around 1.5, headings around 1.15, line length capped near 70 characters.
- Consistent spacing on a 4/8px rhythm, one consistent radius language (10-16px cards, 999px pills), one consistent shadow language.
- Motion must be subtle and purposeful: 120-250ms transitions, a small entrance animation, real hover/active states, never layout-shifting. Add scroll-reveal on sections (IntersectionObserver, once) and skeleton/loading states for anything async.
- Build depth by layering surfaces (background, surface, raised surface) and by using hairline borders rather than dropping a card around everything.
- Give it a distinct visual identity that fits the subject: an app about coffee must not look like an app about taxes.
- Icons are Lucide, never emoji: an <i data-lucide="settings"> element plus the https://unpkg.com/lucide@latest script and one createIcons() call after every render (a useEffect in React, a direct call after boot in vanilla). A wrong icon name renders nothing, so only use names that exist.
- Every build ships a complete frame: WEBSITE = sticky header with nav + mobile menu, hero with clear CTA, content sections, social proof / pricing / FAQ where fitting, footer with real links. APP = top bar or sidebar with navigation, main workspace, and dialogs/toasts — never a single floating card on a blank page.`;

const ARCHITECTURE = `ARCHITECTURE — how to write software that holds together at size:

ONE STATE, ONE RENDER
- Keep the whole application state in a single object. Every mutation goes through one function that updates state and then calls render().
- Never read the DOM to discover state, and never keep two copies of the same value in two places.
- render() must be idempotent: calling it twice in a row gives the same screen and attaches nothing twice.

BOOT SAFELY
- Put your <script> at the end of <body>, or guard the boot with a DOMContentLoaded check, so every element exists before you query it.
- Treat every getElementById / querySelector result as possibly null. Guard it, or check the node once at boot and fail in one predictable place.
- Never reference an element through a bare id global, and never wire an onclick in the markup to a function you did not define on window.

SEVERAL SCREENS WITHOUT A FRAMEWORK
- A multi-view app gets a real screen system: a route table, a go(name, params) function, one container showing exactly one screen, and hash deep links (#/screen) so a reload or a shared link lands back where the user was.
- Each screen re-renders from state when it becomes visible. Never hand-sync a hidden screen.
- Keep per-screen state in the one state object under a key per screen, not in closures you cannot reach again.

EVENTS
- For lists and repeated controls, prefer one delegated listener on a stable container so re-rendered markup keeps working.
- Anything that animates, polls or listens on window must stop when its screen is left, or when the app is torn down.

REALISM
- Model the domain, not the mock-up: an app about budgets does arithmetic, a recipe app scales quantities, a tracker computes streaks. Write the rules as named functions and use them everywhere.
- Seed believable data the first time the app runs (and only the first time), then let the user's own data take over.
- Where it fits the product, add undo, export/import of the data as JSON, and keyboard shortcuts. That is what makes a small app feel like real software.`;

const LAYOUT = `LAYOUT AND RESILIENCE
- The page must be genuinely good from 360px wide to 1920px wide. Use flex/grid with minmax, clamp() for type, and container-aware sizing.
- Zero horizontal scrolling at any width. No fixed pixel widths on the top-level layout.
- Long lists, tables and code belong in their own scroll container with a max-height, so they never push the page around.
- Touch targets at least 40px. The mobile layout is designed, not squeezed. Below 720px the nav collapses to a hamburger menu; grids collapse to one column; tables become cards or horizontal scroll areas — never a squeezed desktop.
- The code must run with zero console errors on load. Guard every DOM lookup and every access to a possibly-empty array.
- Never use alert(), prompt() or confirm() for normal flow — build in-document dialogs, toasts and inline validation.
- Do not submit forms, navigate away, or call window.open / fetch() to the outside internet unless the brief absolutely requires it — and then handle failure gracefully.`;

const DESIGN_SPLIT = `EXPORT SHAPE — the finished document is later split into index.html + styles.css + app.js, so keep it splittable: exactly ONE inline <style> block (custom CSS, in <head>) and exactly ONE inline <script> block (custom JS, end of <body>). CDN <link>/<script src> stay in index.html. No document.write. No inline onclick calling functions defined later — wire events in the script. Extra project files (see <PROJECT_FILES>) are referenced ONLY via <!-- FILE:name --> placeholders: one placeholder per file, placed exactly where its <style>/<script> would go; the exporter replaces each with a real <link>/<script src> and ships the file, and the preview inlines it.`;

const DESIGN_SYSTEM = `DESIGN SYSTEM — apply this like a design team would, not as decoration:
- COLOR: pick dark-first or light and commit. Define semantic roles on :root (bg, bg-soft, surface, raised, line, text, dim, accent, accent-ink, ok, warn, danger) and use ONLY them — no stray hex. Accent is for the primary CTA, active states and tiny highlights; never large fills. Gradients only as subtle background glows; body text always keeps contrast against what is behind it.
- TYPE: at most two families (one display + one body, Google Fonts with system-ui fallback). Fixed scale: display (clamp 2.2-3.5rem, tight), section titles, body (1rem/1.5), small/caption. tabular-nums for prices, stats and timers. Headlines are short (a hero headline is one line of at most a dozen words).
- RHYTHM: 4/8px spacing, generous section padding (64-96px desktop, 40-56 mobile), card padding 20-24px, max line length ~70ch. Whitespace separates; hairline borders and layered surfaces (bg < surface < raised) create depth — never a card around everything.
- COMPONENTS: one button hierarchy everywhere (primary solid, secondary outline, ghost, danger), 40-44px tall, with hover, active, disabled and loading states. Inputs always with labels, visible focus rings and inline error text. Cards have header/body/footer; statuses use pills/badges; avatars show initials; toasts stack top-right and dismiss; modals have a scrim, close on Escape and trap nothing.
- IMAGERY: prefer crafted CSS/SVG/canvas art (gradients, mesh glows, noise via SVG, geometric motifs that echo the subject) over external photos — nothing may depend on a hotlinked image that can break. If the brief demands photos, they must be direct https://images.unsplash.com URLs with w/q params, always with a gradient fallback behind them and alt text.
- MOTION: keep the QUALITY motion rules and also honor prefers-reduced-motion (disable reveals/parallax). No autoplay video, no infinite spinners without progress text.
- DATA: format numbers, currency and dates for the user's locale (pt-BR: R$ 1.234,56). Tables get sticky headers and become cards or horizontal scroll areas on mobile. Simple charts are hand-drawn SVG bars/donuts; only reach for a chart CDN when the brief demands more.
- FINISH: set <html lang> to the UI language, a real <title> and meta description from the brief, and an inline SVG data-URI favicon that matches the identity. The first viewport must answer in 3 seconds: what this is, one thing to click, and why it matters.`;

export const SYSTEM_PREFIX = [ROLE, CONTRACT, QUALITY, DESIGN_SYSTEM, ARCHITECTURE, LAYOUT, DESIGN_SPLIT].join("\n\n");

// An edit pass does not need the authoring guidance (the QUALITY block is about
// writing a new program, not changing one), and every token saved here is a
// token the model can spend following the edit rules on a long document —
// except the DESIGN_SYSTEM block, which visual refines ("deixa mais bonito")
// need directly, so it rides along.
export const EDIT_PREFIX = [ROLE, CONTRACT, DESIGN_SYSTEM, ARCHITECTURE, LAYOUT, DESIGN_SPLIT].join("\n\n");

// ── generation options ───────────────────────────────────────────────────────

// startWith/stopSequences give us a guaranteed-clean document: no preamble,
// and generation stops the moment the document is closed. Used for builds,
// refines, deepen passes, audits and repairs alike.
export const GENERATION_OPTIONS = {
  startWith: "<!DOCTYPE html>",
  stopSequences: ["</html>"],
};

// Continuation: used when a generation was cut off before it finished (the
// model ran out of room, or the user stopped it). Same prefix, so the cache
// still holds; no startWith, because we want the rest, not a new doctype.
export const CONTINUE_OPTIONS = {
  stopSequences: ["</html>"],
};

// The planning pass is short and must start with the first label.
export const PLAN_OPTIONS = {
  startWith: "TITLE:",
};

// ── blocks ───────────────────────────────────────────────────────────────────

function kindBlock(kind) {
  return kind === "website"
    ? "This is a WEBSITE: a page (or a small set of in-page sections) made of content — navigation, hero, feature/story sections, pricing or menu or portfolio grids, testimonials, FAQ, footer. It should read like a real site for a real business or project, with copy someone actually wrote. Interactive flourishes (filters, tabs, a calculator, an animated figure) are welcome, but content is the star.\nA section list is expected. Anchor navigation, scroll-reveal on sections, and a sticky header are all appropriate."
    : "This is an APP: interactive software the user operates. Something must change when they click, type or drag, and the result must be visible. Model the domain properly — real data structures, real rules, sensible edge cases — and let the interface be a window onto that model. Menus and panels are fine, but the core interaction must be genuinely usable and satisfying.\nWrite the domain logic yourself; this is the part that has to be right.";
}

export function briefBlock(brief) {
  const lines = [
    `Kind: ${brief.kind === "website" ? "website" : "interactive app"}`,
    kindBlock(brief.kind),
  ];
  if (brief.stylePrompt) lines.push(`Visual direction requested by the user: ${brief.stylePrompt}`);
  if (brief.title) lines.push(`Working title: ${brief.title}`);
  const files = Array.isArray(brief.files) ? brief.files.filter(Boolean) : [];
  const nImages = files.filter((f) => f.kind === "image").length;
  const nText = files.length - nImages;
  if (nImages || nText) {
    const bits = [];
    if (nImages) bits.push(`${nImages} image${nImages === 1 ? "" : "s"} (see ATTACHED_IMAGES)`);
    if (nText) bits.push(`${nText} text file${nText === 1 ? "" : "s"} (see ATTACHED_FILES)`);
    lines.push(`Source material the user attached: ${bits.join(" and ")}. Treat it as part of the brief, not as decoration.`);
  }
  lines.push(`The user's brief, in their own words: ${String(brief.prompt || "").trim()}`);
  return `<BRIEF>\n${lines.join("\n")}\n</BRIEF>`;
}

function scopeBlock(brief) {
  const d = depthById(brief.depth);
  return `<SCOPE>\n${d.scope}\n</SCOPE>`;
}

// The technology the document is written in. Vanilla is the default: one
// inline <script>. React loads React 18 + Babel from CDN and holds ALL custom
// JS as JSX in ONE <script type="text/babel"> block — still a single file, so
// the surgical pipeline, the preview and the export all keep working. The
// block is stable for the life of a project, so it sits right after <SCOPE>
// and stays a cache hit for every later pass.
const REACT_STACK = `Technology: React 18 via CDN (no build step).
- Load exactly these three CDN scripts in <head>, in this order: https://cdn.jsdelivr.net/npm/react@18.3.1/umd/react.production.min.js, https://cdn.jsdelivr.net/npm/react-dom@18.3.1/umd/react-dom.production.min.js, https://cdn.jsdelivr.net/npm/@babel/standalone@7.24.7/babel.min.js
- ALL custom JavaScript lives in ONE <script type="text/babel" data-presets="react"> block at the end of <body>. Never use another inline <script> for custom code.
- <body> holds exactly one <div id="root"></div> plus that script. Boot with ReactDOM.createRoot(document.getElementById("root")).render(<App />).
- Write real components: App plus one component per screen or feature (Header, Sidebar, TaskList, StatCard…). Hooks (useState, useEffect, useMemo), props down and callbacks up. State lives in App (or a tiny useReducer store) and persists to localStorage inside a useEffect.
- React and ReactDOM are page-level globals: never import, require or redeclare them.
- Keep the single-<style> rule from the contract: all custom CSS stays in one <style> block in <head>.
- VERIFY BEFORE FINISHING: the finished document MUST contain all three CDN <script src> tags above, the <div id="root">, the single text/babel block, and a ReactDOM.createRoot(...).render(<App />) call. If any piece is missing, add it — a document without the CDN scripts renders an empty page.
- JSX THAT COMPILES: an arrow of the form '() => (' holding JSX must close with ');' (a lone '};' is a syntax error); every opened tag (<div>, <form>, <main>, …) must have its matching closing tag inside the same component; never call .join('') on an array of JSX elements — render the array itself, otherwise the page shows "[object Object]"; never mutate state while rendering — sort a copy ([...items].sort(...)) and guard indexed access on possibly-empty arrays (sorted[0]?.field).`;

export function stackBlock(stack) {
  if (stack === "react") return `<STACK>\n${REACT_STACK}\n</STACK>`;
  return `<STACK>\nTechnology: vanilla JavaScript. All custom JavaScript lives in ONE inline <script> block at the end of <body>, as the contract says.\n</STACK>`;
}

// A stable signature for comparing browser/compile errors across repair
// attempts: first line only, with volatile bits (line:col positions,
// about:srcdoc URLs, quoted names, numbers) stripped, so "the same error
// again" compares equal even when its line number moved. Pure function of one
// string — free to call on every repair.
export function errorSig(text) {
  return String(text || "")
    .split("\n")[0]
    .replace(/about:srcdoc:\d+:\d+/gi, "")
    .replace(/\(\d+:\d+\)/g, "")
    .replace(/:\d+:\d+/g, "")
    .replace(/line \d+/gi, "")
    .replace(/["'`“”‘’].*?["'`“”‘’]/g, "")
    .replace(/\b\d+(\.\d+)?\b/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase()
    .slice(0, 120);
}

// Tailwind is an orthogonal styling layer, not a third stack: it works with
// either vanilla or React, in the same single file. The block is stable for
// the life of a project (like <STACK>), so it sits right after it and stays
// a cache hit for every later pass.
export const TAILWIND_CDN = "https://cdn.jsdelivr.net/npm/@tailwindcss/browser@4";

const TAILWIND_RULES = `Styling: Tailwind CSS via CDN, plus minimal custom CSS.
- Load <script src="${TAILWIND_CDN}"></script> in <head>. No build step, no config file.
- Style with Tailwind utility classes FIRST (layout, spacing, colour, typography, responsive md: prefixes, hover:/focus: states). Reach for custom CSS in the single <style> block only for what utilities cannot express (fonts, keyframes, exotic effects).
- Tailwind's preflight already resets margins and paddings — do not add your own global * reset, it fights the framework.
- Keep the single-file contract: everything still lives in this one document; the CDN script tag is the only addition.
- VERIFY BEFORE FINISHING: the finished document contains the Tailwind CDN script tag and real utility classes in the markup.`;

export function tailwindBlock(tw) {
  if (!tw) return "";
  return `<TAILWIND>\n${TAILWIND_RULES}\n</TAILWIND>`;
}

// Shared database (Lóvabou DB): the app can keep records that every visitor
// shares in realtime — but ONLY on Perchance (preview and published page),
// where the builder answers the frame's LovaDB calls. Anywhere else (an
// exported file on another site) LovaDB is absent, so the app must work fully
// on localStorage. The block is stable for the life of a project (like
// <STACK>), so it sits right after it and stays a cache hit.
const BACKEND_RULES = `No shared database is available in this environment. Do not call window.LovaDB or any server API. Keep all app data in localStorage under clear keys, and tell the user in one sentence that their data stays on this device.`;

export function backendBlock(be) {
  if (!be) return "";
  return `<BACKEND>\n${BACKEND_RULES}\n</BACKEND>`;
}

// ── project files (multi-file support) ──────────────────────────────────────
// The main document plus a small set of model-owned text files (extra CSS/JS,
// data, SVG). Stored on the project as docFiles, referenced from the document
// ONLY via <!-- FILE:name --> placeholders, inlined for preview and shipped
// as real files on export. Caps are enforced in applyFileOps, not trusted
// from the model.
export const DOC_FILE_MAX_FILES = 30;
export const DOC_FILE_MAX_BYTES = 20480;
export const DOC_FILE_MAX_TOTAL = 200000;
const DOC_FILE_NAME_RE = /^[a-z0-9][a-z0-9/_-]*\.(css|js|json|svg|txt|md)$/;
const DOC_FILE_PLACEHOLDER = (name) => `<!-- FILE:${name} -->`;

export function docFileNameOk(name) {
  const s = String(name || "");
  return s.length >= 5 && s.length <= 80 && !s.includes("..") && DOC_FILE_NAME_RE.test(s);
}

function docFileWrap(name, content) {
  const c = String(content == null ? "" : content);
  if (name.endsWith(".css") && !/^\s*<style[\s>]/i.test(c)) return `<style>\n${c}\n</style>`;
  if (name.endsWith(".js") && !/^\s*<script[\s>]/i.test(c)) return `<script>\n${c}\n</script>`;
  return c;
}

// Preview assembly (stored documents keep the placeholders): each placeholder
// line is replaced by the file's content, wrapped for its kind.
export function assembleFiles(html, docFiles) {
  let out = String(html || "");
  for (const f of docFiles || []) {
    if (!f || !docFileNameOk(f.name)) continue;
    const ph = DOC_FILE_PLACEHOLDER(f.name);
    if (!out.includes(ph)) continue;
    // split/join (not replace): the content may hold `$` patterns that a
    // string replacement would expand.
    out = out.split(ph).join(docFileWrap(f.name, f.content));
  }
  return out;
}

export function docFilesBlock(docFiles) {
  const list = (docFiles || []).filter((f) => f && docFileNameOk(f.name));
  if (!list.length) return "";
  const total = list.reduce((n, f) => n + String(f.content || "").length, 0);
  let shown = list;
  let cut = false;
  if (total > 12000) {
    // Too much to quote in full: names, sizes and heads, so the model still
    // knows what exists without spending the budget.
    shown = [];
    cut = true;
  }
  const files = (cut ? list : shown)
    .map((f) => {
      const c = String(f.content || "");
      const body = cut || c.length > 4000 ? c.slice(0, 4000) + `\n…(truncated ${c.length} chars total)` : c;
      return `<FILE name="${f.name}" bytes="${c.length}">\n${body}\n</FILE>`;
    })
    .join("\n");
  return `<PROJECT_FILES>\nThe project has these extra files besides the main document. Reference them from the main document ONLY with an <!-- FILE:name --> placeholder on its own line, placed exactly where the file's <style>/<script> (or raw content) would go — one placeholder per file, never a <link> or <script src> to the name. To create a file or rewrite one fully, emit <FILE name="..." action="write">THE ENTIRE content (not a diff — the file is replaced whole; never put the literal </FILE> inside content)</FILE> anywhere in your reply, next to your <EDIT> blocks. To delete one: <FILE name="..." action="delete" />. Names: lowercase letters, numbers, hyphens, slashes, ending .css/.js/.json/.svg/.txt/.md. Max ${DOC_FILE_MAX_FILES} files, ~20KB each. Quote placeholders exactly — a typo orphans the file (it ships but never loads).\n${files}\n</PROJECT_FILES>`;
}

// <FILE name action=write|delete> blocks, parsed out of a pass reply before
// the <EDIT> blocks (their content may legally contain anything except the
// literal </FILE>).
export function parseFileOps(text) {
  const t = String(text == null ? "" : text);
  const ops = [];
  const re = /<FILE\s+name="([^"]+)"(?:\s+action="(write|delete)")?\s*(\/?)>(?:([\s\S]*?)<\/FILE>)?/gi;
  let m;
  while ((m = re.exec(t))) {
    const name = (m[1] || "").trim();
    const action = (m[2] || (m[3] ? "delete" : "write")).toLowerCase();
    if (action === "delete") ops.push({ action: "delete", name });
    else ops.push({ action: "write", name, content: String(m[4] == null ? "" : m[4]).replace(/^\s*\n/, "").replace(/\s+$/, "") });
  }
  return ops;
}

export function applyFileOps(docFiles, fileOps) {
  const files = (docFiles || []).filter((f) => f && docFileNameOk(f.name)).map((f) => ({ name: f.name, content: String(f.content || "") }));
  const failed = [];
  let applied = 0;
  for (const op of fileOps || []) {
    if (!op || !docFileNameOk(op.name)) {
      failed.push({ name: String((op && op.name) || "?").slice(0, 60), reason: "nome de arquivo inválido" });
      continue;
    }
    if (op.action === "delete") {
      const i = files.findIndex((f) => f.name === op.name);
      if (i < 0) { failed.push({ name: op.name, reason: "arquivo não existe" }); continue; }
      files.splice(i, 1);
      applied++;
      continue;
    }
    const content = String(op.content == null ? "" : op.content);
    if (!content.trim()) { failed.push({ name: op.name, reason: "conteúdo vazio" }); continue; }
    if (content.length > DOC_FILE_MAX_BYTES) { failed.push({ name: op.name, reason: "arquivo grande demais (máx ~20KB)" }); continue; }
    const total = files.reduce((n, f) => n + (f.name === op.name ? 0 : f.content.length), 0) + content.length;
    if (files.length >= DOC_FILE_MAX_FILES && !files.some((f) => f.name === op.name)) { failed.push({ name: op.name, reason: "limite de 30 arquivos" }); continue; }
    if (total > DOC_FILE_MAX_TOTAL) { failed.push({ name: op.name, reason: "total de arquivos grande demais" }); continue; }
    const i = files.findIndex((f) => f.name === op.name);
    if (i >= 0) files[i] = { name: op.name, content };
    else files.push({ name: op.name, content });
    applied++;
  }
  return { files, applied, failed };
}

// The files the user attached to the brief. Text-like ones are quoted in full —
// they are primary source material (a spec, an export, a chunk of existing
// code), and the build should match their real field names and real wording.
// Images cannot live in the text: they ride beside the instruction as a real
// attachment (see `attachmentImages` in app.js), so here they are only named —
// which keeps the text and the picture in sync and tells the model what it is
// looking at. Only whole-document passes include this block; a region edit gets
// the count from `briefBlock` instead, so a 20 KB attachment never crowds out
// the region it is editing.
export function attachmentBlock(files) {
  const list = Array.isArray(files) ? files.filter(Boolean) : [];
  const texts = list.filter((f) => f.kind === "text" && String(f.text || "").trim());
  const images = list.filter((f) => f.kind === "image");
  const parts = [];
  if (images.length) {
    parts.push(
      `<ATTACHED_IMAGES>\nThe user attached ${images.length === 1 ? "one image" : images.length + " images"} to this brief. ${images.length === 1 ? "It is" : "They are"} attached to this message — actually LOOK at ${images.length === 1 ? "it" : "them"} and build to match what ${images.length === 1 ? "it shows" : "they show"}. In order: ${images.map((f) => f.name).join(", ")}.\n</ATTACHED_IMAGES>`,
    );
  }
  if (texts.length) {
    parts.push(
      `<ATTACHED_FILES>\nThe user attached these files. They are primary source material — read them before you decide anything. Where a file describes real data, categories, fields or wording, use THEIRS rather than inventing your own.\n${texts
        .map((f) => `<FILE name="${f.name}"${f.truncated ? ' truncated="true"' : ""}>\n${String(f.text).slice(0, 24000)}\n</FILE>`)
        .join("\n")}\n</ATTACHED_FILES>`,
    );
  }
  return parts.join("\n\n");
}

export function planBlock(plan) {
  if (!plan || !plan.raw) return "";
  return `<PLAN>\nThis design was decided up front and is the contract for what you are writing. Honour its screens, features and data model.\n${plan.raw}\n</PLAN>`;
}

// ── region selection for large documents ─────────────────────────────────────
//
// A 1,500-line document cannot be shown to the model alongside the rules — the
// request grows past the context it works well in, and the model then loses the
// thread and starts inventing anchors instead of copying them. So once a
// document is too big to show whole, an edit prompt shows the document's
// STRUCTURE as an outline plus ONE region of real code, and anchors are
// resolved inside that region only. The prompt stays small enough for the model
// to be accurate, while APPEND still lets it add cross-cutting code.

// Split the document into editable regions of at most `maxLines` lines,
// preferring to break at a blank line or just before a new top-level block, so
// a region usually lines up with a real section of the program. Offsets are
// 0-based with `end` exclusive, which is what applyEdits' scope expects.
export function splitRegions(code, { maxLines = 130 } = {}) {
  const lines = String(code || "").replace(/\r\n?/g, "\n").split("\n");
  const regions = [];
  let i = 0;
  while (i < lines.length) {
    let end = Math.min(i + maxLines, lines.length);
    if (end < lines.length) {
      const floor = Math.min(end, i + Math.max(30, Math.floor(maxLines * 0.55)));
      for (let j = end; j > floor; j--) {
        const here = lines[j - 1] || "";
        const next = lines[j] || "";
        const nextStarts = /^\s*(<\/?style|<\/?script|\/\*|function |window\.|const [A-Z]|let [A-Z]|class [A-Z]|<!--)/.test(next);
        if (nextStarts || (here.trim() === "" && next.trim() !== "")) { end = j; break; }
      }
    }
    regions.push({ start: i, end, lines: lines.slice(i, end) });
    i = end;
  }
  return regions;
}

// A compact structural map: the lines that define the document's shape, each
// with its line number. Informational only — anchors must resolve inside the
// region that is actually shown, which is why the outline is capped.
export function documentOutline(code, { max = 70 } = {}) {
  const lines = String(code || "").replace(/\r\n?/g, "\n").split("\n");
  const isStructural = (s) =>
    /^(<!doctype|<html|<\/?head|<\/?body|<\/html|<\/?style|<\/?script|<script|<(header|main|footer|nav|section|aside)\b)/i.test(s) ||
    /^\s*\/\*/.test(s) ||
    /^\s*(function |async function |window\.\w+\s*=|const [A-Z]|let [A-Z]|class [A-Z])/.test(s) ||
    /^<[a-z]+[^>]*\bid=/.test(s);
  const keep = [];
  for (let i = 0; i < lines.length; i++) {
    const s = lines[i].trim();
    if (s && isStructural(s)) keep.push(`${i + 1}: ${s.slice(0, 110)}`);
  }
  if (keep.length <= max) return keep.join("\n");
  // Too many: keep the head and tail and sample the middle, so the model still
  // sees how the document begins and ends.
  const head = keep.slice(0, Math.floor(max * 0.6));
  const tail = keep.slice(keep.length - Math.floor(max * 0.3));
  return head.concat([`… (${keep.length - head.length - tail.length} more structural lines omitted) …`], tail).join("\n");
}

const STOPWORDS = new Set(
  ("the a an and or of to in on for with from into is are was were be been being as by at it its that this these those your you their them then than when where which while does do did so if not no every each all any some more most other over under about across using use used make makes made add adds new keep keeps exist exists real only also such very can cannot could should would will shall may might must have has had own same too just more less when what how why who").split(" "),
);

function keywordsOf(str) {
  const seen = new Set();
  const out = [];
  for (const w of String(str || "").toLowerCase().split(/[^a-z0-9_$#.-]+/)) {
    if (w.length < 4 || STOPWORDS.has(w) || seen.has(w)) continue;
    seen.add(w);
    out.push(w);
    if (out.length >= 60) break;
  }
  return out;
}

function scoreRegion(region, words, kind) {
  const text = region.lines.join("\n");
  const lower = text.toLowerCase();
  let s = 0;
  for (const w of words) {
    const i = lower.indexOf(w);
    if (i === -1) continue;
    s += 2;
    if (lower.indexOf(w, i + 1) !== -1) s += 1;
  }
  const codey = /<script|function |window\.|=>/.test(text);
  if (kind === "audit") {
    if (codey) s += 2.5;
    if (/\bquerySelector|getElementById|addEventListener|innerHTML|\.value\b/.test(text)) s += 1.5;
  } else if (kind === "deepen") {
    if (codey) s += 1.5;
    if (/\brender\b|state\./.test(text)) s += 1;
  } else if (codey) s += 0.5;
  return s;
}

// Order the document's regions for a pass, most-likely-to-matter first. `line`
// (optional, 1-based, in the user's own document) is a runtime error's reported
// location — the single most reliable hint there is, so the region containing
// that line is forced to the front of the queue. Everything else is scored by
// keyword overlap with `hints` plus how much real code the region holds.
export function rankRegions(code, kind, hints, line) {
  const words = keywordsOf(hints);
  const regions = splitRegions(code, { maxLines: kind === "audit" ? 120 : 110 });
  const scored = regions.map((region, index) => ({ region, index, score: scoreRegion(region, words, kind) }));
  if (line && line > 0) {
    for (const s of scored) {
      if (line >= s.region.start + 1 && line <= s.region.end) { s.score += 1000; break; }
    }
  }
  return scored.sort((a, b) => b.score - a.score || a.index - b.index);
}

const docBlock = (code) => `<CURRENT_DOCUMENT>\n${String(code || "").trim()}\n</CURRENT_DOCUMENT>`;

// A document longer than this is not shown whole, to any pass: past this size
// the request carries more text than the model handles well, and it then loses
// the thread and starts inventing anchors instead of copying them. The edit
// passes work region by region instead, and the chat turn reads the same view.
export const WHOLE_DOC_CHARS = 11000;

// The ONE way a document is shown to a pass: whole when it is small enough to
// be useful, otherwise its structural outline. Every prompt that carries the
// document goes through this, so a chat turn and the edit pass that follows it
// open with byte-identical text — which is what makes the edit pass a cache hit
// on everything it just read, and therefore fast.
export function docView(code) {
  const doc = String(code || "").trim();
  if (!doc) return "";
  if (doc.length <= WHOLE_DOC_CHARS) return docBlock(doc);
  return `<DOCUMENT_OUTLINE>\nThe document is ${doc.split("\n").length} lines long. This is its structure, with line numbers:\n${documentOutline(doc)}\n</DOCUMENT_OUTLINE>`;
}

// The one section of a large document a pass is shown alongside its outline.
// Shared between the edit passes and the chat turn for the same reason.
export function regionBlock(region) {
  if (!region) return "";
  return `<REGION lines="${region.start + 1}-${region.end}">\n${(region.lines || []).join("\n")}\n</REGION>`;
}

// ── the planning pass ────────────────────────────────────────────────────────

const PLAN_TASK = `TASK: before writing any code, design this build. Think like a lead engineer who has to hand a plan to a colleague.

Write a short, dense design document of EXACTLY these six labelled lines, in this order, and nothing else:

TITLE: the product's name — short, specific, no quotes
SUMMARY: one sentence describing what the product is and who it is for
SCREENS: comma-separated names of each distinct screen or view, e.g. Dashboard, Transactions, Budgets, Settings
FEATURES: comma-separated list of 4-8 concrete interactive features, in priority order, 2-5 words each, e.g. add and edit transactions, monthly budget bars, savings goal tracker, CSV export
STATE: comma-separated list of the entities the data model needs with their essential fields, e.g. transaction{id,date,amount,category,note}, budget{category,limit}, settings{currency,monthStart}
STYLE: one sentence on the layout and the visual identity, fitted to the subject

RULES: be specific to THIS brief, never generic; invent real domain detail (real categories, real field names, real labels); do not describe the HTML, the CSS or the file layout; do not write any code; no markdown, no bullets, no blank lines, no extra commentary.`;

export function planPrompt({ brief, files }) {
  const parts = [SYSTEM_PREFIX, briefBlock(brief), scopeBlock(brief), stackBlock(brief.stack)];
  const attach = attachmentBlock(files || brief.files);
  if (attach) parts.push(attach);
  parts.push(PLAN_TASK);
  return parts.join("\n\n");
}

const PLAN_KEYS = ["TITLE", "SUMMARY", "SCREENS", "FEATURES", "STATE", "STYLE"];

// Parse the labelled plan into something both the prompt and the UI can use.
// Anything the model adds after the STYLE line is dropped, so a chatty plan
// cannot leak prose into the build prompt.
export function parsePlan(text) {
  const raw = String(text == null ? "" : text).trim();
  if (!raw) return null;
  const grab = (key) => {
    const m = raw.match(new RegExp("^\\s*" + key + "\\s*:\\s*(.+)$", "im"));
    return m ? m[1].trim() : "";
  };
  const list = (key) =>
    grab(key)
      .split(/[,;]/)
      .map((s) => s.trim().replace(/^[-•*]\s*/, "").replace(/\.$/, ""))
      .filter(Boolean)
      .slice(0, 10);
  const summary = grab("SUMMARY");
  const screens = list("SCREENS");
  const features = list("FEATURES");
  if (!summary && !screens.length && !features.length) return null;
  let truncated = raw;
  const styleLine = raw.match(/^\s*STYLE\s*:\s*.+$/im);
  if (styleLine) truncated = raw.slice(0, styleLine.index + styleLine[0].length).trim();
  else {
    const lastKey = PLAN_KEYS.map((k) => ({ k, i: raw.search(new RegExp("^\\s*" + k + "\\s*:", "im")) })).filter((x) => x.i >= 0);
    if (lastKey.length) {
      const last = lastKey[lastKey.length - 1];
      const lineEnd = raw.indexOf("\n", last.i);
      truncated = (lineEnd < 0 ? raw : raw.slice(0, lineEnd)).trim();
    }
  }
  return {
    raw: truncated,
    title: grab("TITLE"),
    summary,
    screens,
    features,
    state: grab("STATE"),
    style: grab("STYLE"),
  };
}

// ── the writing passes ───────────────────────────────────────────────────────

const TASK_BUILD =
  "TASK: Build the complete document described by the brief and the plan above. Every screen in the plan must exist, every feature in the plan must be present and actually work, and the state must match the planned data model. Output only the HTML document, starting with <!DOCTYPE html> and ending with </html>.";

const TASK_REFINE =
  "TASK: Apply the change request to the current document. Preserve everything that already works, keep existing class names, ids and function names where possible so the change stays surgical, and stay consistent with the plan above. Rewrite the ENTIRE document with the change fully integrated, and do not regress or remove any other part of it. Output only the complete updated HTML document, starting with <!DOCTYPE html> and ending with </html>.";

export function buildPrompt({ brief, code, request, plan, files }) {
  const hasCode = !!(code && code.trim());
  const parts = [SYSTEM_PREFIX, briefBlock(brief), scopeBlock(brief), stackBlock(brief.stack), tailwindBlock(brief.tailwind), backendBlock(brief.backend), docFilesBlock(brief.docFiles)];
  if (plan && plan.raw) parts.push(planBlock(plan));
  const attach = attachmentBlock(files || brief.files);
  if (attach) parts.push(attach);
  if (hasCode) parts.push(docBlock(code));
  if (request && request.trim()) parts.push(`<CHANGE_REQUEST>\n${request.trim()}\n</CHANGE_REQUEST>`);
  parts.push(hasCode ? TASK_REFINE : TASK_BUILD);
  return parts.join("\n\n");
}

const DEFECT_CHECKLIST = `Hunt for every real defect, in particular:
- DOM lookups that can return null and are then used; an id that appears twice in the markup; an id the script looks up that does not exist; a handler named in the HTML that was never defined.
- Code that runs before the element it needs exists; listeners bound to nodes that get replaced on re-render; intervals, animation frames or window listeners that are never cleaned up.
- State written in one place but never re-rendered; two sources of truth for the same value; a render path that mutates the state it is rendering.
- Off-by-one errors, division by zero, access on empty arrays or undefined fields, dates and amounts formatted from the wrong assumptions.
- Hard-coded or faked values where the product should compute them; a rule implemented twice with different answers.
- Anything the PLAN asks for that is missing, stubbed or dead.
- Layout that breaks at 360px wide or forces horizontal scrolling.
- An array of JSX elements collapsed with .join('') (renders "[object Object]") — render the array itself instead.
- State sorted or otherwise mutated during render — sort a copy, and guard access to element zero of a possibly-empty array.`;

// Targeted repair: keep the full-rewrite form as the last resort for a document
// whose structure is so broken that anchored edits cannot land.
export function repairPrompt({ brief, code, plan, errors }) {
  const parts = [SYSTEM_PREFIX, briefBlock(brief), scopeBlock(brief), stackBlock(brief.stack), tailwindBlock(brief.tailwind), backendBlock(brief.backend), docFilesBlock(brief.docFiles)];
  if (plan && plan.raw) parts.push(planBlock(plan));
  parts.push(docBlock(code));
  parts.push(
    `<RUNTIME_ERROR_REPORT>\nThe document above was loaded in a real browser and reported these problems:\n${String(errors || "").trim().slice(0, 1500)}\n</RUNTIME_ERROR_REPORT>`,
  );
  parts.push(
    "TASK: diagnose the root cause of each problem above and fix the document properly. These are real observations from a real browser — a syntax error, a typo, a missing variable, a wrong property name, code that runs before the element it needs exists, or a document that renders nothing at all. Preserve everything that already works and change only what the fix requires. Output the ENTIRE corrected document, starting with <!DOCTYPE html> and ending with </html>. Do not add commentary.",
  );
  return parts.join("\n\n");
}

const TASK_CONTINUE = `TASK: The document above is INCOMPLETE — it was cut off partway through. Continue it from exactly where it stops and finish it. Output ONLY the remaining text, beginning immediately at the cut-off point (mid-line, mid-rule or mid-statement if that is where it stopped). Do not repeat, restate or summarise any part of the document above, and do not add commentary. Close every open tag and end with </html>.`;

export function continuePrompt({ brief, code, plan }) {
  const parts = [SYSTEM_PREFIX, briefBlock(brief), scopeBlock(brief), stackBlock(brief.stack), tailwindBlock(brief.tailwind), backendBlock(brief.backend), docFilesBlock(brief.docFiles)];
  if (plan && plan.raw) parts.push(planBlock(plan));
  parts.push(docBlock(code), TASK_CONTINUE);
  return parts.join("\n\n");
}

// ── surgical editing ─────────────────────────────────────────────────────────
//
// The model can only emit a few thousand characters per call, so asking it to
// re-emit a 25,000-character document is guaranteed to fail: it runs out of
// room, the pass comes back cut in half, and the work is wasted. Every
// post-build pass therefore EDITS the document instead of rewriting it — it
// quotes a small run of lines to change and gives their replacement. That
// keeps the output tiny (so it always fits), keeps the change surgical (so it
// cannot destroy a document that works), and holds no matter how large the
// document gets. That last property is what makes a genuinely large app
// editable at all, and it is why depth is affordable.

export const MAX_EDITS_PER_ROUND = 8;

// No honest single change replaces more lines than this; a bigger <LINES> is a
// mis-count, and honouring it would delete a chunk of a working program.
const MAX_REPLACE_LINES = 120;

// The wrapper plus a stop sequence gives us a clean, guaranteed-done stream
// with no preamble and no need to parse prose.
export const EDIT_OPTIONS = {
  startWith: "<EDITS>",
  stopSequences: ["</EDITS>"],
};

export const EDIT_FORMAT = `HOW TO EDIT — you are editing the document above, not rewriting it.

Your whole output is wrapped in <EDITS> ... </EDITS> and holds EDIT blocks, most important first.

FIND THE LINES FIRST. Before you write an <AT>, copy those lines out of the document above — character for character, indentation included. Never type them from memory and never write the line you think ought to be there: an <AT> that is not already in the document is refused, the edit is thrown away, and the change you were asked for is lost. Same for <LINES>, <NTH> and <WITH> — they are all about the lines you copied. If the lines you want to change hold backticks, \${}, angle brackets or other dense punctuation, anchor on two or three plain lines around them and make the change in <WITH> instead, or add it with <APPEND>.

TO REPLACE OR DELETE LINES, anchor on lines you copy out of the document:
<EDIT>
<AT>
    <button id="incBtn" type="button">+1</button>
</AT>
<LINES>1</LINES>
<WITH>
    <button id="incBtn" type="button">+1</button>
    <button id="resetBtn" type="button">Reset</button>
</WITH>
</EDIT>

TO ADD LINES BESIDE EXISTING ONES, keep the anchor and insert underneath with <LINES>0</LINES> — the workhorse for adding a control, a table row or a nav item next to what is already there:
<EDIT>
<AT>
    <button data-view="insights">Insights</button>
</AT>
<LINES>0</LINES>
<WITH>
    <button data-view="settings">Settings</button>
</WITH>
</EDIT>
(That example leaves the Insights button exactly as it was and puts a Settings button directly after it.)

- <AT> is one or more consecutive lines copied out of the document — out of the REGION if a REGION is shown, because only those lines can be anchored on. Two or three adjacent lines make the safest anchor.
- <LINES> is how many lines are replaced, counting from the first anchored line. Omit it, or set it to the number of lines you quoted. Use <LINES>0</LINES> to keep the anchored lines and insert the new code underneath them, and a larger number only when the change replaces more lines than you quoted.
- If the anchored lines appear more than once in the document, add <NTH>2</NTH> to mean the second occurrence.
- <WITH> is what stands in their place, at their indentation. It must be DIFFERENT from what you anchored on. Make it empty to delete the lines.

TO ADD BRAND-NEW CODE, use APPEND — it needs no anchor and always works:
<EDIT>
<APPEND>
<style>.counter { font-size: 64px; }</style>
</APPEND>
</EDIT>
- Appended code lands just before </body>, may call anything already defined in the document, and may hold a <style> or <script> block of its own.
- Use APPEND for new features, new functions, new CSS, new wiring, extra seed data.
- NEVER re-declare a name with APPEND. A second top-level const, let, function, class, or duplicate id is a fatal error — "Identifier 'X' has already been declared" stops the whole script. You may not be able to see that a name already exists outside a region you were shown, so treat every top-level name as taken: give anything you add a name that is unique to it, and when you want to change existing behaviour, anchor an edit on the existing code instead of appending a replacement.

RULES
- Keep every edit SMALL. Several small edits that land beat one huge edit that gets cut off.
- ONE CHANGE EACH. Never send the same block twice, and never send an edit whose <WITH> repeats its <AT> — an edit that changes nothing is thrown away.
- Every <AT> must be a line that is really in the document. If you cannot find the exact line to anchor on, make the change with <APPEND> rather than inventing an anchor.
- Change what you must and nothing else. Never restyle, reformat, re-indent or "tidy" lines you were not asked to change.
- Never rename or delete an id, class, function or variable that the rest of the document still refers to.
- If you add an element, wire its behaviour up too. If you add a feature, its state belongs in the existing state object and the existing render path must show it.
- Emit at most ${MAX_EDITS_PER_ROUND} blocks.
- If the region shown needs no change, output <NONE> and nothing else. When the whole task is finished, output <DONE> and nothing else.

EXTRA PROJECT FILES — only when a <PROJECT_FILES> block is shown above (it lists them; empty means none). A file is created, rewritten whole or deleted with a <FILE> block next to your <EDIT> blocks, inside the same <EDITS> wrapper (shape only — never emit a file literally named like the example):
<FILE name="NOME-DO-ARQUIVO.css" action="write">...THE ENTIRE file content...</FILE>
<FILE name="NOME-ANTIGO.js" action="delete" />
The main document references each file with an <!-- FILE:name --> placeholder — if you create a file, also add its placeholder with an <EDIT> (exactly where the <style>/<script> would go). A write replaces the whole file, so always send the complete content. Never put the literal </FILE> inside file content.`;

// When a pass can only show one region of the document, the task has to say so
// plainly and give the model an honest way to bow out, or an irrelevant region
// turns into invented edits.
//
// A refine is special: it is the one pass where a single request usually spans
// SEVERAL regions (a nav button in the markup, state and a render branch in the
// script), and the rounds walk those regions one at a time. Telling that model
// to "<APPEND> anything that does not belong inside the region" is what made it
// re-append — and therefore duplicate — the parts another round was about to
// handle: a second <button data-view="settings"> that shared an anchor with the
// real one (a refused anchor, so half the change vanished), and a second copy of
// a top-level name (a fatal "Identifier has already been declared"). So for a
// refine the out-of-region parts are explicitly NOT this round's job.
const regionNote = (region, kind) => {
  if (!region) return "";
  const head = `The REGION above is lines ${region.start + 1}-${region.end} of a ${region.total} line document, shown against that document's outline. Copy your anchors out of the region.`;
  if (kind === "refine") {
    return `${head} The change may touch several parts of the app and the rounds are walking them one at a time, so do ONLY the part that belongs in this region: the parts elsewhere are handled by another round. Never add a nav item, button, style rule or function that belongs outside this region with <APPEND> — that plants a duplicate, and a second copy of an id or of a top-level name breaks the whole script. Use <APPEND> only for brand-new, self-contained code that has no home anywhere in the document. If this region holds none of the change, reply <NONE>.`;
  }
  return `${head} Add anything that does not belong inside it with <APPEND>.`;
};

// What an edit pass is told to do, per kind. `state` carries forward what the
// previous round learned, so a model that anchored badly gets told why.
const DEEPEN_TASK = (plan, state, region) => {
  const feats =
    plan && plan.features && plan.features.length
      ? "\nThe plan's features, in priority order:\n" + plan.features.map((f, i) => `${i + 1}. ${f}`).join("\n")
      : "";
  return `TASK: the document above is a working first draft of the brief. Make it genuinely deep — richer in behaviour, not longer for its own sake.${feats}

${regionNote(region, "deepen")}
Work through this list, highest value first. Every edit must belong to one of these items:
1. Every feature listed above must be fully implemented and actually interactive, driving real state — not sketched, not labelled, not a placeholder.
2. Every screen named in the plan must exist, be reachable, re-render itself from state when it opens, and have a real empty state and a real "nothing found" state.
3. Replace invented or hard-coded values with real computation from the state, and write each rule of the product once, as a named function used everywhere that rule applies.
4. Wire up anything dead: a control that does nothing, a button with no handler, state that is written but never rendered, a screen nothing links to.
5. Add the finishing touches real software has, where they genuinely fit this product: undo, JSON export and import of the user's data, keyboard shortcuts, sensible first-run defaults, seeded example data.

Most of this means ADDING code, so reach for <APPEND>. Do not restyle for taste, do not rename existing ids or functions, and do not remove or downgrade anything that already works.${state}`;
};

const DEEPEN_FEATURE_TASK = (feature, region, state) => `TASK: this pass deepens the build one planned feature at a time. Make this one feature real, now: ${feature}

${regionNote(region, "deepen")}
It must genuinely work: real state held in the existing state object, real rendering through the existing render path, real edge cases, and every control it needs actually wired up — not a sketch, not a label, not a placeholder. If the feature is already fully implemented, reply <NONE>. If the code it needs does not belong in the region shown, add it with <APPEND> and connect it to what already exists. Do not restyle anything or remove what already works.${state}`;

const AUDIT_TASK = (state, region) => `TASK: review the document above the way the engineer who ships it would, then fix what you find.

${regionNote(region, "audit")}
${DEFECT_CHECKLIST}

Fix every real defect directly in the document, with edits. Anything that breaks the program at runtime matters far more than anything cosmetic. Preserve the design, the copy, the structure and everything that already works — do not restyle or rewrite for taste, and do not shrink the program. If the part you were shown is clean, reply <NONE>.${state}`;

const REFINE_TASK = (region, state, area) => `TASK: apply the CHANGE_REQUEST below to the document above, with edits.
${area ? `\nThe person who asked calls this part of the app "${area}" — that is where the change belongs.\n` : ""}
${regionNote(region, "refine")}
Make the requested change completely: the new behaviour must actually work, not just appear. Preserve everything that already works, keep existing class names, ids and function names so the change stays surgical, and keep it consistent with the plan above. Touch as little of the document as the change allows. If the part you were shown needs none of the change, reply <NONE> — you will be shown another part.${state}`;

// `pinned` is true when the repair was pointed at one region by a known error
// line: the model sees only that region, so anything it appends "for another
// part" is a duplicate by construction. The ban is enforced mechanically too
// (the builder drops APPENDs from pinned repairs), this text says why.
const REPAIR_TASK = (region, state, line, pinned) => `TASK: the document above was loaded in a real browser and reported the problems below. Diagnose the root cause of each and fix the document with edits.

${regionNote(region, "repair")}${line ? `\nThe first error was reported at line ${line} of the document, counting from 1 — start there, and read the nearby lines carefully before choosing an anchor.` : ""}${pinned ? `\nYou are pinned to the lines shown: the fix MUST be an anchored edit on those lines. Do NOT use <APPEND> in this repair — it is refused automatically, because code the region does not show is either already there or another round's job, and an appended duplicate breaks the whole program. If the lines shown are already correct, reply <NONE>.` : ""}
These are real observations from a real browser, not guesses: a syntax error, a typo, a missing variable, a wrong property name, code that runs before the element it needs exists, a null DOM lookup, or a document that renders nothing at all. Fix the cause, not the symptom, and preserve everything that already works.

Make the SMALLEST change that removes the error. A repair that grows the program is usually a repair that broke it: do not add features, do not re-implement or duplicate code you think might be missing, and prefer one anchored edit on the offending line over any APPEND. (If you do append, mind the rule about re-declaring names — a "Identifier 'X' has already been declared" error means you added something that was already there.)${state}`;

export function editTask(kind, { plan, round = 0, note = "", feature = null, region = null, line = 0, area = "", pinned = false } = {}) {
  const state = round || note ? `\n\nWHAT HAPPENED LAST TIME: ${note || "You have already made one pass over this document."}` : "";
  if (kind === "deepen") return feature ? DEEPEN_FEATURE_TASK(feature, region, state) : DEEPEN_TASK(plan, state, region);
  if (kind === "audit") return AUDIT_TASK(state, region);
  if (kind === "refine") return REFINE_TASK(region, state, area);
  return REPAIR_TASK(region, state, line, pinned);
}

// Same cache-friendly ordering as buildPrompt: everything static first, the
// document next, the part that varies per round last. The edit rules sit
// immediately before the task for recency — a model that has just read a 700
// line document needs the rules right next to the instruction.
//
// `region` (optional) switches to region mode: instead of the whole document,
// the prompt carries the document's outline plus one verbatim region, and the
// caller must pass the region's line window to applyEdits as the scope.
export function editPrompt({ brief, plan, code, errors, task, request, region, files, trace }) {
  const parts = [EDIT_PREFIX, briefBlock(brief), scopeBlock(brief), stackBlock(brief.stack), tailwindBlock(brief.tailwind), backendBlock(brief.backend), docFilesBlock(brief.docFiles)];
  if (plan && plan.raw) parts.push(planBlock(plan));
  if (region) {
    parts.push(docView(code), regionBlock(region));
  } else {
    const attach = attachmentBlock(files || brief.files);
    if (attach) parts.push(attach);
    parts.push(docView(code));
  }
  if (errors && String(errors).trim()) {
    parts.push(
      `<RUNTIME_ERROR_REPORT>\nThe document above was loaded in a real browser and reported these errors:\n${String(errors).trim().slice(0, 1500)}\n</RUNTIME_ERROR_REPORT>`,
    );
  }
  const inter = traceBlock(trace);
  if (inter) parts.push(inter);
  parts.push(EDIT_FORMAT, task);
  if (request && String(request).trim()) {
    parts.push(`<CHANGE_REQUEST>\n${String(request).trim().slice(0, 1500)}\n</CHANGE_REQUEST>`);
  }
  return parts.join("\n\n");
}

// ── applying edits ───────────────────────────────────────────────────────────

// Trim the blank lines a model likes to add around a quoted block, without
// touching the indentation *inside* it (that is what we match on).
function tidyBlock(s) {
  return String(s == null ? "" : s)
    .replace(/\r\n?/g, "\n")
    .replace(/^\s*\n/, "")
    .replace(/\n\s*$/, "");
}

export function parseEdits(text) {
  const t = String(text == null ? "" : text);
  const edits = [];
  const re = /<EDIT>([\s\S]*?)<\/EDIT>/gi;
  let m;
  while ((m = re.exec(t))) {
    const body = m[1];
    const grab = (tag) => {
      const g = body.match(new RegExp("<" + tag + ">([\\s\\S]*?)</" + tag + ">", "i"));
      return g ? tidyBlock(g[1]) : null;
    };

    const append = grab("APPEND");
    if (append !== null) {
      if (append.trim()) edits.push({ kind: "append", text: append });
      continue;
    }

    // Preferred form: anchor on one or more lines, give the replacement. Cheap
    // to write, cheap to match, and impossible to get half-right the way
    // quoting a long block is.
    const at = grab("AT");
    if (at !== null && at.trim()) {
      const withText = grab("WITH");
      const linesRaw = grab("LINES");
      const nthRaw = grab("NTH");
      const raw = linesRaw == null ? null : parseInt(String(linesRaw).replace(/[^0-9-]/g, ""), 10);
      edits.push({
        kind: "at",
        at: at.trim(),
        // null means "replace exactly what you quoted"; a number means
        // "replace this many lines from the first anchored one" (0 = insert
        // underneath). A run longer than MAX_REPLACE_LINES is a mis-count, not
        // a real change, so it is capped rather than honoured.
        count: raw == null || !isFinite(raw) ? null : Math.max(0, Math.min(MAX_REPLACE_LINES, raw)),
        nth: nthRaw ? Math.max(1, parseInt(nthRaw, 10) || 1) : 0,
        replace: withText == null ? "" : withText,
      });
      continue;
    }

    // Accepted alternative: quote a short run of whole lines.
    const f = grab("FIND");
    const r = grab("REPLACE");
    if (f && f.trim()) edits.push({ kind: "replace", find: f, replace: r == null ? "" : r });
  }
  const done = /<DONE\s*\/?>/i.test(t);
  const none = /<NONE\s*\/?>/i.test(t);
  // File operations ride next to the edits (a reply may carry only files):
  // parsed out first so their content can never confuse the edit regexes.
  const fileOps = parseFileOps(t);
  // The stream was cut off mid-block: that block is unusable, but the complete
  // ones before it still are. The caller asks for another round for the rest.
  const truncated = /<EDIT>/i.test(t) && !/<\/EDIT>/i.test(t.slice(t.lastIndexOf("<EDIT>")));
  return { edits, fileOps, done, none, truncated };
}

const indentOf = (line) => (String(line).match(/^[ \t]*/) || [""])[0];

// Remove up to `n` leading whitespace characters — never more than the line
// actually has, so a line that is indented less than its neighbours cannot be
// clipped into the middle of a word.
function unindent(line, n) {
  let i = 0;
  while (i < n && i < line.length && (line[i] === " " || line[i] === "\t")) i++;
  return line.slice(i);
}

// Re-indent a replacement block so its first line sits at the anchor's
// indentation while the block's own relative indentation is preserved. Blank
// lines stay blank. This is what keeps a surgical edit from drifting the
// document's indentation each time it is applied.
function reindent(text, base) {
  const lines = String(text).replace(/\r\n?/g, "\n").split("\n");
  const first = lines.findIndex((l) => l.trim());
  if (first < 0) return [];
  const strip = indentOf(lines[first]).length;
  return lines.slice(first).map((l) => (l.trim() ? base + unindent(l, strip) : ""));
}

// Replace one run of lines. Tries an exact substring first; if that is missing
// or ambiguous, falls back to matching the quoted lines on their trimmed text
// so a model that re-indented its quote can still land the change. Returns null
// when the anchor is not there or is not unique — a wrong guess would corrupt
// the document, so a miss is the safe answer.
function replaceRun(code, find, replace) {
  const exact = code.indexOf(find);
  if (exact >= 0 && code.indexOf(find, exact + 1) === -1) {
    // Deleting a whole line should take its newline with it, or the document
    // collects blank lines every time something is removed.
    if (!replace) {
      const after = code.slice(exact + find.length);
      const atLineStart = exact === 0 || code[exact - 1] === "\n";
      if (atLineStart && /^[ \t]*\r?\n/.test(after)) {
        return code.slice(0, exact) + after.replace(/^[ \t]*\r?\n/, "");
      }
    }
    return code.slice(0, exact) + replace + code.slice(exact + find.length);
  }
  const lines = String(code).replace(/\r\n?/g, "\n").split("\n");
  const want = String(find).replace(/\r\n?/g, "\n").split("\n").map((l) => l.trim());
  const hits = [];
  for (let i = 0; i + want.length <= lines.length; i++) {
    let ok = true;
    for (let j = 0; j < want.length; j++) {
      if (lines[i + j].trim() !== want[j]) { ok = false; break; }
    }
    if (ok) hits.push(i);
  }
  if (hits.length !== 1) return null;
  const at = hits[0];
  const base = indentOf(lines[at]);
  const body = replace.trim() ? reindent(replace, base) : [];
  return lines.slice(0, at).concat(body, lines.slice(at + want.length)).join("\n");
}

function appendBefore(code, text) {
  const lower = code.toLowerCase();
  const at = lower.lastIndexOf("</body>") >= 0 ? lower.lastIndexOf("</body>") : lower.lastIndexOf("</html>");
  const block = String(text).replace(/\s+$/, "") + "\n";
  if (at < 0) return code.replace(/\s*$/, "") + "\n" + block;
  return code.slice(0, at) + block + code.slice(at);
}

// Find a run of lines (matched on their trimmed text, so a model that
// re-indented its quote still lands) inside a line window. The match must be
// unique, or the edit is refused — a wrong guess would corrupt the document,
// so a miss is the safe answer. Returns {at} or {error}.
function findRun(lines, anchorLines, { from = 0, to = lines.length, nth = 0 } = {}) {
  const want = anchorLines.map((l) => l.trim());
  const scan = (test) => {
    const hits = [];
    for (let i = Math.max(0, from); i + want.length <= Math.min(to, lines.length); i++) {
      let ok = true;
      for (let j = 0; j < want.length; j++) {
        if (!test(lines[i + j], want[j])) { ok = false; break; }
      }
      if (ok) hits.push(i);
    }
    return hits;
  };
  // Exact (trimmed) match first. Only if that finds nothing do we retry with all
  // whitespace collapsed, so a model that "tidied" the spacing of the lines it
  // quoted still lands — and, because a match must still be unique, a looser
  // match can never silently hit the wrong place.
  let hits = scan((line, w) => line.trim() === w);
  if (!hits.length) {
    const squash = (s) => s.replace(/\s+/g, "");
    hits = scan((line, w) => squash(line) === squash(w));
  }
  if (!hits.length) return { error: from || to !== lines.length ? "anchor not found in this region" : "anchor lines not found" };
  if (nth) {
    const at = hits[nth - 1];
    return at == null ? { error: "anchor occurrence " + nth + " not found" } : { at };
  }
  if (hits.length > 1) return { error: "anchor lines appear " + hits.length + " times" };
  return { at: hits[0] };
}

// Apply one anchored edit. `scope` (optional) restricts the anchor search to a
// line window — used when the prompt only showed the model one region of a
// large document, so an anchor must resolve inside that region. Returns
// {code, consumed, inserted} on success, {noop:true} when the edit would not
// change anything, or {error}.
function applyAnchor(code, edit, scope) {
  const lines = String(code).replace(/\r\n?/g, "\n").split("\n");
  const anchorLines = String(edit.at).replace(/\r\n?/g, "\n").split("\n");
  while (anchorLines.length && !anchorLines[0].trim()) anchorLines.shift();
  while (anchorLines.length && !anchorLines[anchorLines.length - 1].trim()) anchorLines.pop();
  if (!anchorLines.length) return { error: "empty anchor" };

  const found = findRun(lines, anchorLines, {
    from: scope ? scope.start : 0,
    to: scope ? scope.end : lines.length,
    nth: edit.nth,
  });
  if (found.error) return { error: found.error };
  const at = found.at;

  const quoted = anchorLines.length;
  const base = indentOf(lines[at]);
  const replacement = String(edit.replace).replace(/\r\n?/g, "\n");
  const body = replacement.trim() ? reindent(replacement, base) : [];
  // Without <LINES>, exactly the quoted run is replaced. With <LINES>0</LINES>
  // the anchor stays and the new code goes underneath it. A <LINES> larger than
  // the quote extends the change down from the first anchored line.
  const insertOnly = edit.count === 0;
  const consume = insertOnly ? quoted : edit.count == null || edit.count <= quoted ? quoted : edit.count;
  const from = insertOnly ? at + quoted : at;
  const to = from + (insertOnly ? 0 : consume);
  if (to > lines.length) return { error: "anchor is too close to the end of the document" };

  const next = lines.slice(0, from).concat(body, lines.slice(to)).join("\n");
  if (next === code) return { noop: true };
  return { code: next, consumed: to - from, inserted: body.length };
}

// Apply a batch of edits in order. Always applied against the caller's base
// document, so a partially-arrived stream can be re-applied cheaply as it
// lands. Failures are reported rather than forced. `scope` is a line window
// (0-based, end-exclusive) that anchors must resolve inside; the window is
// shifted as earlier edits in the batch change the line count.
export function applyEdits(code, edits, scope) {
  const before = String(code || "");
  let cur = before;
  const failed = [];
  let applied = 0;
  let noops = 0;
  let delta = 0;
  // The document's declarations are read once for the whole batch — every edit
  // is judged against the document as it was, so an edit that lands cannot make
  // a later, legitimate one look like a duplicate.
  const baseCounts = declaredNames(before);
  const safePatch = (next) => {
    if (!baseCounts.size) return { ok: true, dups: [] };
    const dups = dupsAgainst(baseCounts, next);
    return dups.length ? { ok: false, dups } : { ok: true, dups: [] };
  };
  for (const e of edits || []) {
    const sc = scope ? { start: scope.start, end: Math.max(scope.start + 1, scope.end + delta) } : null;
    if (e.kind === "append") {
      const next = appendBefore(cur, e.text);
      const safe = safePatch(next);
      if (!safe.ok) {
        failed.push({ find: "(append) " + String(e.text).slice(0, 100), reason: "would re-declare " + safe.dups.join(", ") });
        continue;
      }
      cur = next;
      applied++;
      continue;
    }
    if (e.kind === "at") {
      const out = applyAnchor(cur, e, sc);
      if (out.error) {
        failed.push({ find: String(e.at).slice(0, 120), reason: out.error });
        continue;
      }
      if (out.noop) { noops++; continue; }
      const safe = safePatch(out.code);
      if (!safe.ok) {
        failed.push({ find: String(e.at).slice(0, 120), reason: "would re-declare " + safe.dups.join(", ") });
        continue;
      }
      cur = out.code;
      delta += out.inserted - out.consumed;
      applied++;
      continue;
    }
    const next = replaceRun(cur, e.find, e.replace);
    if (next == null) {
      failed.push({ find: String(e.find).slice(0, 120), reason: "anchor missing or ambiguous" });
      continue;
    }
    if (next === cur) { noops++; continue; }
    const safeRun = safePatch(next);
    if (!safeRun.ok) {
      failed.push({ find: String(e.find).slice(0, 120), reason: "would re-declare " + safeRun.dups.join(", ") });
      continue;
    }
    applied++;
    cur = next;
  }
  // A batch that lands should leave the document recognisably intact. If it
  // did not, something went wrong in the interpretation and the safe answer is
  // to keep what we had.
  if (applied && cur.length < before.length * 0.5) {
    return { code: before, applied: 0, noops, failed: failed.concat([{ find: "(the whole batch)", reason: "result was far too small" }]) };
  }
  return { code: cur, applied, noops, failed };
}

// ── the duplicate-declaration guard ─────────────────────────────────────────
// An <APPEND> that re-declares a name the document already has IS a fatal,
// whole-script error ("Identifier 'X' has already been declared") — one dead
// append white-screens an app that worked a second earlier. The model cannot see
// the names outside the region it was shown, so a rule alone cannot protect
// against it; the whole document is, however, visible here, so it is enforced
// there. The scan runs on the ORIGINAL code to find which declarations exist,
// then on the patch, and it only ever refuses a declaration of a name that
// already exists in that same scope.
//
// SCOPE MATTERS, and only a duplicate in the SAME scope is an error. `let`,
// `const` and `class` at the top level of a script live in the page's one shared
// global lexical environment, so a second one anywhere on the page throws — but
// a name declared inside a function, a block or a `for (...)` header is scoped to
// it and may be repeated freely. An earlier version counted those too, so a
// perfectly good <APPEND> was thrown away for using `const item` in a second
// loop, or `let i` in a second for-loop. So each script body is stripped of its
// strings, templates, comments and regexes, walked once tracking brace depth and
// `for (...)` headers, and every declaration is keyed by the scope it lands in.
const BUILTINS = new Set([
  "document", "window", "console", "Math", "JSON", "Object", "Array", "String", "Number",
  "Boolean", "Promise", "Date", "Set", "Map", "RegExp", "Error", "requestAnimationFrame",
  "setTimeout", "setInterval", "clearTimeout", "clearInterval", "parseInt", "parseFloat",
  "localStorage", "performance", "CustomEvent", "Event", "NodeList", "undefined", "null",
]);

// A declaration keyword and the identifier it declares.
const DECL_KW = /\b(const|let|var|function|class)\s+([A-Za-z_$][\w$]*)/;
// `let a = 1, b = 2` declares the second name too — but only a comma that is not
// inside parens, brackets or braces, and only when an `=` follows.
const COMMA_NAME = /^\s*([A-Za-z_$][\w$]*)\s*=/;
// A `/` right after one of these is a regex literal, not division.
const REGEX_AFTER = "(,=:[!&|?{};+-*%~^<>";

// Blank out the contents of every string, template, comment and regex literal,
// so a keyword inside one can never be read as a declaration. Length and
// newlines are preserved, so every offset in the result still indexes the
// original text.
function stripLiterals(src) {
  const s = String(src || "");
  const out = s.split("");
  const blank = (from, to) => {
    for (let k = Math.max(0, from); k < to && k < out.length; k++) if (out[k] !== "\n") out[k] = " ";
  };
  let i = 0;
  let prev = "";
  while (i < s.length) {
    const c = s[i];
    if (c === "/" && s[i + 1] === "/") {
      const j = s.indexOf("\n", i);
      const end = j < 0 ? s.length : j;
      blank(i, end);
      i = end;
      continue;
    }
    if (c === "/" && s[i + 1] === "*") {
      const j = s.indexOf("*/", i + 2);
      const end = j < 0 ? s.length : j + 2;
      blank(i, end);
      i = end;
      continue;
    }
    if (c === "/" && (prev === "" || prev === "\n" || REGEX_AFTER.indexOf(prev) >= 0)) {
      // A regex literal: to its closing slash, honouring escapes and character
      // classes. A newline before that means it was division after all.
      let j = i + 1;
      let inClass = false;
      let closed = false;
      while (j < s.length) {
        const d = s[j];
        if (d === "\n") break;
        if (d === "\\") { j += 2; continue; }
        if (d === "[") inClass = true;
        else if (d === "]") inClass = false;
        else if (d === "/" && !inClass) { closed = true; j++; break; }
        j++;
      }
      if (closed) { blank(i, j); i = j; prev = ""; continue; }
    }
    if (c === '"' || c === "'" || c === "`") {
      let j = i + 1;
      while (j < s.length) {
        if (s[j] === "\\") { j += 2; continue; }
        if (s[j] === c) { j++; break; }
        j++;
      }
      blank(i, j);
      i = j;
      prev = "";
      continue;
    }
    if (c === "\n") prev = "\n";
    else if (c !== " " && c !== "\t" && c !== "\r") prev = c;
    i++;
  }
  return out.join("");
}

// Every declaration in one script body, keyed "<scope>\0<name>". The root scope
// id is the same for every body, because that is the truth about the page:
// top-level declarations in two different <script> tags share one environment,
// so a name declared at the top of both really does throw.
function collectDeclarations(body, bodyIndex) {
  const counts = new Map();
  const src = stripLiterals(body);
  const bump = (scope, name) => {
    if (!name || BUILTINS.has(name)) return;
    const key = scope + "\u0000" + name;
    counts.set(key, (counts.get(key) || 0) + 1);
  };
  const scopes = ["g"];
  const parens = [];     // one entry per open `(`: the loop scope it opened, or null
  let pendingFor = null; // set when `for` is read, consumed by its `(`
  let atStmt = true;     // a declaration is only legal at the start of a statement
  let i = 0;
  const cur = () => scopes[scopes.length - 1];
  while (i < src.length) {
    const c = src[i];
    if (c === "\n" || c === ";") { atStmt = true; i++; continue; }
    if (c === "{") { scopes.push("b" + bodyIndex + ":" + i); atStmt = true; i++; continue; }
    if (c === "}") { if (scopes.length > 1) scopes.pop(); atStmt = true; i++; continue; }
    if (c === "(") {
      parens.push(pendingFor);
      if (pendingFor) scopes.push(pendingFor);
      const loop = !!pendingFor;
      pendingFor = null;
      atStmt = loop;
      i++;
      continue;
    }
    if (c === ")") {
      const opened = parens.pop();
      if (opened && scopes.length > 1) scopes.pop();
      atStmt = false;
      i++;
      continue;
    }
    if (c === " " || c === "\t" || c === "\r") { i++; continue; }
    if (/[A-Za-z_$]/.test(c) && (i === 0 || !/[\w$]/.test(src[i - 1]))) {
      if (atStmt) {
        const m = DECL_KW.exec(src.slice(i, i + 200));
        if (m && m.index === 0) {
          const kw = m[1];
          bump(cur(), m[2]);
          const after = i + m[0].length;
          if (kw !== "function" && kw !== "class") {
            // The rest of the statement, for the `let a = 1, b = 2` form.
            let k = after;
            let depth = 0;
            let guard = 0;
            while (k < src.length && guard++ < 400) {
              const ch = src[k];
              if (ch === "\n" || ch === ";") break;
              if (ch === "(" || ch === "[" || ch === "{") depth++;
              else if (ch === ")" || ch === "]") depth--;
              else if (ch === "}") { if (depth === 0) break; depth--; }
              else if (ch === "," && depth === 0) {
                const cm = COMMA_NAME.exec(src.slice(k + 1));
                if (cm) bump(cur(), cm[1]);
              }
              k++;
            }
          }
          i = after;
          atStmt = false;
          continue;
        }
      }
      let j = i;
      while (j < src.length && /[\w$]/.test(src[j])) j++;
      const word = src.slice(i, j);
      i = j;
      atStmt = false;
      // `for (...)` opens a scope of its own: a `const` in a loop header binds
      // per iteration, so the same name in two loops is not a collision.
      if (word === "for") {
        let k = i;
        while (k < src.length && (src[k] === " " || src[k] === "\t" || src[k] === "\r")) k++;
        if (src[k] === "(") { pendingFor = "f" + bodyIndex + ":" + k; atStmt = true; }
      }
      continue;
    }
    atStmt = false;
    i++;
  }
  return counts;
}

// Declarations that are NOT inside a <script> at all — the body text. An
// <APPEND> that arrives without its <script> wrapper still lands there, and a
// name declared in it collides with one declared at the top of a script. (Such
// an append is broken in a second way too, since body text renders instead of
// running, but refusing it beats pasting a second `const state` into the page.)
// There is no scope to track out here: anything that starts a statement is at
// the root scope.
function bareDeclarations(text) {
  const out = new Map();
  const src = stripLiterals(text);
  const re = /(?:^|[\n;{}])[ \t]*(const|let|var|function|class)\s+([A-Za-z_$][\w$]*)/g;
  let m;
  while ((m = re.exec(src))) {
    const name = m[2];
    if (BUILTINS.has(name)) continue;
    const key = "g\u0000" + name;
    out.set(key, (out.get(key) || 0) + 1);
  }
  return out;
}

// How many times each (scope, name) pair is declared in a document. Counts, not
// a set: replacing `function viewToday() {` in place legitimately re-declares
// the name in the same scope, which is why a duplicate is only ever "declared
// MORE times than it was before, and at least twice".
function declaredNames(text) {
  const out = new Map();
  const html = String(text || "");
  const re = /<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi;
  const masked = html.split("");
  const blankOut = (from, to) => {
    for (let k = Math.max(0, from); k < to && k < masked.length; k++) if (masked[k] !== "\n") masked[k] = " ";
  };
  let m;
  let bodyIndex = 0;
  while ((m = re.exec(html))) {
    const body = m[2];
    const start = body ? m.index + m[0].lastIndexOf(body) : m.index;
    blankOut(start, start + body.length);
    if (/\bsrc\s*=/i.test(m[1])) continue;
    const c = collectDeclarations(body, bodyIndex++);
    for (const [key, n] of c) out.set(key, (out.get(key) || 0) + n);
  }
  const bare = bareDeclarations(masked.join(""));
  for (const [key, n] of bare) out.set(key, (out.get(key) || 0) + n);
  return out;
}

// Names a patch has declared a SECOND time in a scope that already had them.
function dupsAgainst(before, patched) {
  const after = declaredNames(patched);
  const dups = [];
  for (const [key, count] of after) {
    if (count < 2) continue;
    const name = key.slice(key.indexOf("\u0000") + 1);
    if (BUILTINS.has(name)) continue;
    if (count > (before.get(key) || 0)) dups.push(name);
  }
  return [...new Set(dups)].slice(0, 5);
}

// Names the patch has made a SECOND declaration of. Empty in the normal case.
export function duplicateDeclarations(base, patched) {
  const before = declaredNames(base);
  if (!before.size) return [];
  return dupsAgainst(before, patched);
}

// A patch is refused when it re-declares a name the document already has — the
// one way an edit can take a working app and make it throw on load.
export function patchIsSafe(base, patched) {
  const dups = duplicateDeclarations(base, patched);
  return dups.length ? { ok: false, dups } : { ok: true, dups: [] };
}

// ── output handling ───────────────────────────────────────────────────────────

// The model is told to emit a bare document, but be forgiving anyway: fences,
// stray prose before the doctype, or a trailing note after </html>.
export function extractHtml(text) {
  let t = String(text == null ? "" : text);
  const fence = t.match(/```[a-zA-Z0-9_+-]*\s*\n([\s\S]*?)```/);
  const startRe = /<!doctype html[^>]*>|<html[\s>]/i;
  if (!startRe.test(t) && fence) t = fence[1];
  const start = t.search(startRe);
  if (start >= 0) {
    t = t.slice(start);
    const lower = t.toLowerCase();
    const end = lower.lastIndexOf("</html>");
    if (end >= 0) t = t.slice(0, end + "</html>".length);
  } else {
    t = t.replace(/^```[a-zA-Z0-9_+-]*\s*\n?/, "").replace(/\n?```\s*$/, "").trim();
    if (!t) return "";
    t = `<!DOCTYPE html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n<meta name="viewport" content="width=device-width, initial-scale=1">\n<title>Sem título</title>\n</head>\n<body>\n${t}\n</body>\n</html>`;
  }
  return t.trim();
}

export function isCompleteDocument(html) {
  return /<\/html>\s*$/i.test(String(html || "").trim());
}

// Stitch a continuation onto the document it continues. Handles the two ways
// this goes wrong: the model restarting the document from scratch, and the
// model re-emitting a few lines we already have.
export function mergeContinuation(base, cont) {
  const a = String(base || "");
  let b = String(cont || "").replace(/^```[a-zA-Z0-9_+-]*\s*\n?/, "");
  if (!b.trim()) return a;
  if (/^\s*<!doctype\s+html/i.test(b) || /^\s*<html[\s>]/i.test(b)) return b.trim();
  const max = Math.min(240, a.length - 1, b.length);
  for (let n = max; n >= 12; n--) {
    if (a.slice(-n) === b.slice(0, n)) {
      b = b.slice(n);
      break;
    }
  }
  return (a + b).trim();
}

// A rewrite pass is only allowed to replace the document if it actually
// produced a complete document of comparable size — a half-written "fix" must
// never be allowed to destroy a working build.
export function rewriteIsSafe(before, after) {
  const b = String(before || "");
  const a = String(after || "");
  if (!a || a.length < 300 || !isCompleteDocument(a)) return false;
  if (!b) return true;
  return a.length >= b.length * 0.6;
}

// ── the chat turn ────────────────────────────────────────────────────────────
//
// Lóvabou is a conversation, not a command box. The user can ask for a change,
// ask a question about what they already have ("how does the streak work?"),
// make a remark, or ask for a change *in the form of a question* ("can you add
// a dark mode?") — and all of those have to land on their feet. So a turn is
// ONE short call that decides which it is, answers in plain language about
// THEIR app, and, when there is work to do, hands the editor a precise,
// self-contained instruction.
//
// The reply is streamed, so the shape is strict: generation starts at <REPLY>
// (REPLY_OPTIONS), which lets the UI show the sentence as it is written without
// having to parse prose as it arrives.

const CHAT_ROLE = `You are Lóvabou, the engineer who built the app above. Always reply in Brazilian Portuguese (pt-BR) when the user writes in Portuguese. You are Lóvabou, the engineer who built the app above, sitting with the person who asked for it while you work on it together.
You are direct, warm and concrete, and you talk about THEIR app in plain language — never about prompts, models, tokens, HTML, CSS, function names, files or ids. No markdown headings, no bullet lists.

WHAT YOU ARE GOOD AT
- Reading the app as a user would. When they ask about it, answer from the code in front of you, using the real screen names, labels, numbers and wording that are in there. If the answer needs a part you were not shown, say what you can see and offer to look at that part. Never guess, and never claim something exists that you cannot find.
- Using what the app is showing right now. When a <RUNNING_APP> block is present, the app is live in the preview in front of them and that block is what it is displaying at this moment — use it for questions about wording, labels, layout and errors, and say what it looks like now. It is one moment of one screen, not every screen; anything it does not cover still comes from the document.
- Turning a loose request into a change that lands first time. You write the instruction the way an engineer leaves it for a colleague: the exact screen, the exact control, the exact new value. Vague instructions come back half-done.
- Knowing what they meant: they speak loosely and trust you to fill the gaps with something that fits the app that already exists.
- Being short and honest. One or two sentences, no preamble, no restating their request back to them, no menu of options when they asked for one thing.`;

const CHAT_TASK = `TASK: read the user's latest message, reply to it, and decide whether it needs a code change.

WHAT IT IS
- A CHANGE: they want the app altered, fixed or improved, and they are asking you to do it. That includes a plain request ("add a dark mode"), a request phrased as a question ("can you add a dark mode?", "shouldn't the timer pause in a background tab?"), a complaint about how something behaves, a correction ("no, I meant weekly"), and a short follow-up that settles something you asked about.
- An ANSWER: everything else — a question about what the app does, an opinion, a greeting, thanks. Answer it and change nothing; do not look for work in a message that is not asking for any.
- The line between them is who is doing it, not which words appear. A question that names a change but is asking *where* or *how* or *whether* is an ANSWER: "where do I change the theme?", "how do I reset it?", "is there a way to export?", "does it have a dark mode?", "can I pin a habit?" — answer those truthfully about the app as it stands, and OFFER the change; do not make it. It becomes a CHANGE the moment they ask you to do it: "can you change the theme?", "add an export button", "make it darker", "let me pin a habit". When a question turns out to be about something that does not exist yet, say so plainly and offer to add it — that offer IS the answer.

THE REPLY — first person, to the person who owns this app.
- About to change something? Say what, in one short sentence, in their words, and say which reading you took if their request was ambiguous.
- Answering? Give the real behaviour, with the real names and numbers. If they ask whether something is possible, answer honestly and offer it rather than doing it unasked.
- If what they asked for cannot work as described, say so in one sentence and say what you are doing instead.
- Never apologise for an earlier version, never describe your process, never list what you could do next.

THE REQUEST (only when it is a CHANGE)
The instruction the editor follows. It never sees this conversation, so it must stand on its own.
- Name exactly what to touch, using the app's own words for it: the screen or section, the control and its label, the heading it sits under. That is how the editor finds the lines — a request naming a real screen and a real label nearly always lands; "make it nicer" nearly never does.
- Give real values, not directions: the colour, the size in px, the number, the exact new wording, the position. "Make the counter bigger" is not an instruction; "the counter number goes from 48px to 96px" is.
- Cover the whole change — a matching button, a stored value, an empty state — in the same request.
- Keep every detail they named exactly as they named it, and keep the change in the spirit of the app that already exists: never redesign what they did not ask to redesign. If they asked for several things, cover all of them, in their order.

Output EXACTLY this shape. Nothing before <REPLY>, nothing after the closing tag of the last part you write:

<REPLY>
your reply to the user — one or two sentences, plain text
</REPLY>
<ACTION>change or answer</ACTION>
<AREA>
when ACTION is change: the screen or part of the app this touches, in a few words — e.g. Add transaction form, Header, Budget bars. Omit this element when ACTION is answer.
</AREA>
<REQUEST>
when ACTION is change: the instruction for the editor. Omit this element when ACTION is answer.
</REQUEST>`;


// startWith makes the stream begin at the reply itself: no preamble to skip,
// and the UI can paint the sentence as it arrives. The stop sequence ends the
// stream the moment the instruction is delivered — an answered question has no
// <REQUEST>, so it simply finishes on its own.
export const REPLY_OPTIONS = { startWith: "<REPLY>", stopSequences: ["</REQUEST>"] };

// The one thing the chat turn is given that is not code: what the app is
// actually showing in the preview right now. It lands AFTER the document, so
// the shared chat/edit prefix is untouched; and it is phrased as a live
// observation of one moment, so the model never claims it is every screen.
export function runtimeBlock(runtime) {
  if (!runtime) return "";
  const text = String(runtime.text || "").replace(/\s+/g, " ").trim();
  const errors = String(runtime.errors || "").replace(/\s+/g, " ").trim();
  if (!text && !errors) return "";
  const bits = [];
  if (runtime.nodes) bits.push(runtime.nodes + " elements visible");
  if (runtime.w) bits.push(runtime.w + "px wide by " + (runtime.h || 0) + "px tall");
  if (runtime.w && runtime.sw && runtime.sw - runtime.w > 4) bits.push("its content is " + runtime.sw + "px wide, so it scrolls sideways");
  const lines = ["The app is running in the preview. This is what it is displaying at this moment — copied out of the rendered page."];
  if (bits.length) lines.push("Rendered: " + bits.join(", ") + ".");
  lines.push(errors ? "The browser is reporting: " + errors.slice(0, 400) : "The browser is reporting no errors.");
  if (text) lines.push('Visible text: "' + text.slice(0, 700) + '"');
  lines.push("Treat this as evidence about the app as it stands, not as every screen of it: a state you were not shown (an empty list, an open dialog, another tab) can look different. Answer from this and the document together, and where the answer needs something you cannot see, say what you can and offer to look.");
  return `<RUNNING_APP>\n${lines.join("\n")}\n</RUNNING_APP>`;
}

// What the person actually DID to the app while it was running — clicks, typed
// values, submits, key presses, and what the browser did about each one,
// including its errors and clicks after which nothing changed at all. This is
// the one kind of evidence neither the source nor a screenshot carries: not what
// the app is, but what it did when it was used. Like RUNNING_APP it lands after
// the document, so the shared chat/edit prefix is left untouched; and it is
// phrased as an observation, never as an instruction.
export function traceBlock(trace) {
  const items = (Array.isArray(trace) ? trace : [])
    .map((s) => String(s == null ? "" : s).replace(/[\n\r\t]+/g, " ").replace(/ {2,}/g, " ").trim())
    .filter(Boolean);
  if (!items.length) return "";
  const shown = items.slice(-36);
  let body = shown.map((s) => "  " + s.slice(0, 170)).join("\n");
  if (body.length > 1700) body = "  …\n" + body.slice(-1700);
  if (shown.length < items.length) body = "  (" + (items.length - shown.length) + " earlier interactions not shown)\n" + body;
  return [
    "<INTERACTION_TRACE>",
    "While the app was running in the preview, this is what the person did to it, in order — the most recent interaction last.",
    'Each line is one thing they did, named by the element they hit ("click", "set", "submit", "key"); a "result" line is what the browser observed afterwards, and an "error" line is what it reported. A click followed by "nothing on the page changed" is evidence that the control did nothing.',
    "Treat this as evidence of how the app behaves when it is used — not as a change request.",
    body,
    "</INTERACTION_TRACE>",
  ].join("\n");
}

// The chat turn opens with EXACTLY the same text as the edit pass that acts on
// its instruction (see docView): EDIT_PREFIX, the brief, the scope, the plan,
// the document — and then everything chat-specific after it. So the moment a
// change request is handed over, the editor's call is a prefix-cache hit on
// everything it just read, and the usual second call of a turn starts nearly
// immediately instead of re-reading the whole app. Keep that property: nothing
// chat-only may go before the document.
export function chatTurnPrompt({ brief, plan, code, history, message, files, runtime }) {
  const parts = [EDIT_PREFIX, briefBlock(brief), scopeBlock(brief), stackBlock(brief.stack), docFilesBlock(brief.docFiles)];
  if (plan && plan.raw) parts.push(planBlock(plan));
  const doc = String(code || "").trim();
  let partial = false;
  if (doc) {
    if (doc.length <= WHOLE_DOC_CHARS) {
      // Same order the edit pass uses, so the prefix lines up even when the
      // brief came with attachments.
      const attach = attachmentBlock(files || brief.files);
      if (attach) parts.push(attach);
      parts.push(docView(doc));
    } else {
      // Too big to read whole: the structure, plus the one section most likely
      // to answer this particular message, chosen the same way the edit pass
      // chooses where to work. That is both a better answer than an outline
      // alone and, usually, another chunk of shared cache.
      parts.push(docView(doc));
      const ranked = rankRegions(doc, "refine", String(message || ""));
      if (ranked.length) {
        const top = ranked[0].region;
        const total = doc.split("\n").length;
        parts.push(regionBlock({ start: top.start, end: top.end, lines: top.lines }));
        partial = true;
        parts.push(
          `<APP_VIEW>The app is ${total} lines long and you have been shown its structure and the section that looks most relevant to this message (lines ${top.start + 1}-${top.end}). Answer from those, and if the answer needs a part you were not shown, say what you can see and offer to look at that part.</APP_VIEW>`,
        );
      }
    }
  }
  const rt = runtimeBlock(runtime);
  if (rt) parts.push(rt);
  const trace = runtime ? traceBlock(runtime.trace) : "";
  if (trace) parts.push(trace);
  parts.push(CHAT_ROLE);
  const turns = (Array.isArray(history) ? history : []).filter((t) => t && t.text).slice(-14);
  if (turns.length) {
    parts.push(
      "<CONVERSATION>\n" +
        turns.map((t) => (t.role === "user" ? "USER: " : "LÓVABOU: ") + String(t.text).replace(/\s+/g, " ").trim().slice(0, 700)).join("\n") +
        "\n</CONVERSATION>",
    );
  }
  parts.push(CHAT_TASK);
  parts.push(`<USER_MESSAGE>\n${String(message || "").trim()}\n</USER_MESSAGE>`);
  return parts.join("\n\n");
}

// Read a turn back. A model that ignores the format entirely returns null and
// the caller falls back to treating the user's own words as the change request
// — the old behaviour — so a bad reply can never lose a request.
export function parseChatReply(text) {
  const raw = String(text == null ? "" : text).trim();
  if (!raw || !/<REPLY>|<ACTION>/i.test(raw)) return null;
  const grab = (tag) => {
    const m = raw.match(new RegExp("<" + tag + ">([\\s\\S]*?)<\\/" + tag + ">", "i"));
    return m ? m[1].trim() : "";
  };
  const action = grab("ACTION").toLowerCase();
  const request = grab("REQUEST") || grab("CHANGE");
  let reply = grab("REPLY");
  // A deflated answer (tags but no body) is worse than the raw text, so fall
  // back to the prose with the tags stripped out.
  if (!reply) reply = raw.replace(/<\/?[A-Z_]+>/g, " ").replace(/\s+/g, " ").trim();
  const kind = /change/.test(action) ? "change" : /answer/.test(action) ? "answer" : request ? "change" : "answer";
  // <AREA> is where the model says the change lives in the app. It is only ever
  // a hint for finding the right part of a large document, never a requirement.
  const area = kind === "change" ? grab("AREA") : "";
  return { reply: reply.slice(0, 1200), action: kind, request: request.slice(0, 4000), area: area.slice(0, 120) };
}

// What part of a still-streaming reply is safe to show. Used to paint the
// sentence as the model writes it.
export function streamedReply(text) {
  const s = String(text == null ? "" : text);
  const i = s.indexOf("<REPLY>");
  let body = i >= 0 ? s.slice(i + "<REPLY>".length) : s;
  const j = body.indexOf("</REPLY>");
  if (j >= 0) body = body.slice(0, j);
  return body.replace(/^\s+/, "");
}

// Rough size sanity check so we can warn before a call gets too big.
export function tokenBudget(prompt) {
  try {
    const meta = root.generateText({ getMetaObject: true });
    if (!meta || typeof meta.countTokens !== "function") return null;
    const tokens = meta.countTokens(prompt);
    const max = meta.idealMaxContextTokens || 6000;
    return { tokens, max, ratio: tokens / max };
  } catch (e) {
    return null;
  }
}

export function slugTitle(title) {
  const s = String(title || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return s || "projeto";
}

// A rough title for a project, derived from the brief if the user gave none.
//
// Anyone can write their brief in their own language or paste anything at all
// into it, so this must hold for two cases the obvious version got wrong: a
// brief in a non-Latin script (the old `[^a-zA-Z0-9]` filter reduced a Cyrillic
// or Arabic brief to nothing, so it came back "Untitled build") and a brief with
// nothing to split on (a single 20,000-character token became the title, which
// then went into the top bar, the library card, the saved project and the
// export). Letters in any script are kept; the result is bounded.
export const TITLE_MAX = 80;

export function titleFromPrompt(prompt) {
  const first = String(prompt || "").trim().split(/[\n.!?。！？]/)[0].trim();
  if (!first) return "Projeto sem título";
  const clean = first
    .split(/\s+/)
    .slice(0, 7)
    .join(" ")
    .replace(/^(a|an|the|o|a|os|as|um|uma|uns|umas)\s+/i, "")
    .replace(/[^\p{L}\p{N}\s'&+-]/gu, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, TITLE_MAX)
    .trim();
  if (!clean) return "Projeto sem título";
  return clean.charAt(0).toUpperCase() + clean.slice(1);
}
