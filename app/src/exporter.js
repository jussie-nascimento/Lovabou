// Lóvabou → arquivos separados + GitHub.
// O Lóvabou gera UM html único (é o que o pipeline sabe construir e reparar).
// Este módulo deriva desse artefato os arquivos de um projeto web normal
// (index.html + styles.css + app.js) de forma determinística, e empurra
// esses arquivos para um repo GitHub via API REST, no branch escolhido.

// CDN scripts the React stack needs, in load order. Must match the URLs the
// <STACK> prompt block tells the model to use — one list, so they agree.
export const REACT_CDN = [
  "https://cdn.jsdelivr.net/npm/react@18.3.1/umd/react.production.min.js",
  "https://cdn.jsdelivr.net/npm/react-dom@18.3.1/umd/react-dom.production.min.js",
  "https://cdn.jsdelivr.net/npm/@babel/standalone@7.24.7/babel.min.js",
];

// The single script the Tailwind styling layer needs. Must match the URL the
// <TAILWIND> prompt block tells the model to use — one list, so they agree.
export const TAILWIND_CDN = "https://cdn.jsdelivr.net/npm/@tailwindcss/browser@4";

// Safety net for Tailwind builds, mirroring ensureReactShell: without the CDN
// script every utility class silently does nothing, so a missing tag is
// otherwise invisible. Returns {code, fixed[]} — byte-identical when present.
export function ensureTailwindShell(html) {
  let code = String(html || "");
  const fixed = [];
  if (!code.includes(TAILWIND_CDN)) {
    if (/<\/head\s*>/i.test(code)) code = code.replace(/<\/head\s*>/i, `    <script src="${TAILWIND_CDN}"></script>\n</head>`);
    else code = `<script src="${TAILWIND_CDN}"></script>\n` + code;
    fixed.push("script CDN do Tailwind");
  }
  return { code, fixed };
}

// Safety net for React builds: a document without its CDN shell renders an
// empty page with zero errors (the browser just ignores text/babel), so a
// missing shell is otherwise invisible. Returns {code, fixed[]} — byte-identical
// when nothing was missing.
export function ensureReactShell(html) {
  let code = String(html || "");
  const fixed = [];
  const missing = REACT_CDN.filter((u) => !code.includes(u));
  if (missing.length) {
    const tags = missing.map((u) => `    <script src="${u}"></script>`).join("\n") + "\n";
    if (/<\/head\s*>/i.test(code)) code = code.replace(/<\/head\s*>/i, tags + "</head>");
    else code = tags + code;
    fixed.push("scripts CDN do React (" + missing.length + " de " + REACT_CDN.length + ")");
  }
  if (!/<div\b[^>]*\bid=["']root["']/i.test(code)) {
    if (/<body\b[^>]*>/i.test(code)) code = code.replace(/<body\b[^>]*>/i, (m) => m + '\n    <div id="root"></div>');
    else code = '<div id="root"></div>\n' + code;
    fixed.push("div#root");
  }
  return { code, fixed };
}

const DOC_FILE_OK = /^[a-z0-9][a-z0-9/_-]*\.(css|js|json|svg|txt|md)$/;

// Project files: placeholders become real references (<link>/<script src>;
// svg inlines, data files ship unreferenced), and every file ships as its own
// entry — so the export (and the GitHub push) is a real multi-file project.
function linkProjectFiles(html, docFiles) {
  let out = String(html || "");
  const shipped = [];
  for (const f of docFiles || []) {
    if (!f || !DOC_FILE_OK.test(String(f.name || ""))) continue;
    const content = String(f.content == null ? "" : f.content);
    if (!content.trim()) continue;
    const ph = `<!-- FILE:${f.name} -->`;
    if (f.name.endsWith(".css")) {
      out = out.split(ph).join(`<link rel="stylesheet" href="${f.name}">`);
    } else if (f.name.endsWith(".js")) {
      out = out.split(ph).join(`<script src="${f.name}" defer></scr` + `ipt>`);
    } else if (f.name.endsWith(".svg")) {
      const parts = out.split(ph);
      out = parts.join(content);
    } else {
      out = out.split(ph).join("");
    }
    shipped.push({ path: f.name, content: content.endsWith("\n") ? content : content + "\n" });
  }
  return { html: out, shipped };
}

export function splitProjectFiles(html, { title = "app", docFiles = [] } = {}) {
  const linked = linkProjectFiles(html, docFiles);
  const src = linked.html;
  const styles = [];
  const scripts = [];
  // Extrai apenas blocos inline comuns (sem src=). Blocos de CDN com src ficam
  // no HTML — e blocos text/babel (modo React) ficam inline, para o arquivo
  // exportado abrir sozinho (a prévia do Lóvabou pré-compila o JSX no builder,
  // então ela nem precisa do Babel do navegador).
  const withoutStyle = src.replace(/<style\b[^>]*>([\s\S]*?)<\/style\s*>/gi, (m, css) => {
    if (/src\s*=/i.test(m.slice(0, m.indexOf(">") + 1))) return m;
    if (css.trim()) styles.push(css.replace(/^\s*\n/, "").replace(/\s+$/, ""));
    return "";
  });
  const withoutInline = withoutStyle.replace(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi, (m, attrs, js) => {
    if (/src\s*=/i.test(attrs || "")) return m;
    if (/text\/babel/i.test(attrs || "")) return m;
    if (js.trim()) scripts.push(js.replace(/^\s*\n/, "").replace(/\s+$/, ""));
    return "";
  });
  let index = withoutInline;
  const css = styles.join("\n\n").trim();
  const js = scripts.join("\n\n").trim();
  if (css && !/<link\b[^>]*styles\.css/i.test(index)) {
    index = index.replace(/<\/head\s*>/i, '  <link rel="stylesheet" href="styles.css">\n</head>');
    if (!/<link\b[^>]*styles\.css/i.test(index)) index = '<link rel="stylesheet" href="styles.css">\n' + index;
  }
  if (js && !/<script\b[^>]*app\.js/i.test(index)) {
    index = index.replace(/<\/body\s*>/i, '  <script src="app.js" defer></script>\n</body>');
    if (!/<script\b[^>]*app\.js/i.test(index)) index = index + '\n<script src="app.js" defer></script>\n';
  }
  // Linha final garantida.
  if (!/\n$/.test(index)) index += "\n";
  const files = [{ path: "index.html", content: index }];
  if (css) files.push({ path: "styles.css", content: css + "\n" });
  if (js) files.push({ path: "app.js", content: js + "\n" });
  for (const f of linked.shipped) {
    if (files.some((x) => x.path === f.path)) continue;
    files.push(f);
  }
  return files;
}

export function buildReadme({ title = "Projeto Lóvabou", brief = "", docFiles = [] } = {}) {
  const safe = String(title || "Projeto Lóvabou").slice(0, 80);
  const extra = (docFiles || []).map((f) => f && f.path).filter(Boolean);
  const extraLines = extra.length ? `\n${extra.map((p) => `- \`${p}\` — arquivo do projeto (referenciado do index.html)\n`).join("")}` : "";
  return `# ${safe}\n\nGerado com o Lóvabou (Perchance). Projeto estático, sem build.\n\n## Rodar local\n\nAbra \`index.html\` com duplo clique, ou sirva a pasta:\n\n\`\`\`bash\nnpx serve .\n# ou\npython3 -m http.server 8080\n\`\`\`\n\n## Publicar no seu próprio site\n\nArraste esta pasta para o [Netlify Drop](https://app.netlify.com/drop) ou suba o branch no GitHub e importe na [Vercel](https://vercel.com) (framework: Other, sem build) — vira um site seu em segundos. Nota: o banco de dados do Lóvabou (LovaDB) só funciona no Perchance; fora dele o app roda com os dados locais do navegador.\n\n## Estrutura\n\n- \`index.html\` — markup + includes de CDN\n- \`styles.css\` — todo o CSS que estava no \`<style>\` do arquivo único\n- \`app.js\` — todo o JS que estava no \`<script>\` do arquivo único (carregado com \`defer\`)\n${extraLines}\n${brief ? `## Brief original\n\n${String(brief).slice(0, 2000)}\n` : ""}`;
}

// ── GitHub ──
export function parseRepoFull(s) {
  const m = String(s || "").trim().match(/^(?:https?:\/\/github\.com\/)?([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/);
  if (!m) return null;
  return { owner: m[1], repo: m[2] };
}

const b64 = (s) => {
  const bytes = new TextEncoder().encode(s);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
};

async function gh(path, token, opts = {}) {
  const r = await fetch("https://api.github.com" + path, {
    method: opts.method || "GET",
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: "Bearer " + token,
      "X-GitHub-Api-Version": "2022-11-28",
      ...(opts.body ? { "Content-Type": "application/json" } : {}),
    },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) {
    const msg = (data && data.message) || ("HTTP " + r.status);
    const e = new Error(msg);
    e.status = r.status;
    e.data = data;
    throw e;
  }
  return data;
}

async function ensureBranch({ owner, repo, branch, token }) {
  const base = `/repos/${owner}/${repo}`;
  try {
    return await gh(`${base}/branches/${encodeURIComponent(branch)}`, token);
  } catch (e) {
    if (e.status !== 404) throw e;
    // Cria o branch a partir do default.
    const info = await gh(base, token);
    const def = info.default_branch || "main";
    const ref = await gh(`${base}/git/ref/heads/${encodeURIComponent(def)}`, token);
    const sha = ref.object && ref.object.sha;
    if (!sha) throw new Error("não achei o branch padrão do repo");
    await gh(`${base}/git/refs`, token, { method: "POST", body: { ref: "refs/heads/" + branch, sha } });
    return null;
  }
}

export async function pushToGithub({ token, repoFull, branch = "forge", message, files, onStep }) {
  const parsed = parseRepoFull(repoFull);
  if (!parsed) throw new Error("repo inválido — use formato dono/repo");
  const { owner, repo } = parsed;
  const br = (branch || "forge").trim() || "forge";
  await ensureBranch({ owner, repo, branch: br, token });
  const base = `/repos/${owner}/${repo}/contents`;
  const done = [];
  for (const f of files) {
    onStep && onStep(f.path);
    let sha;
    try {
      const cur = await gh(`${base}/${encodeURIComponent(f.path).replace(/%2F/g, "/")}?ref=${encodeURIComponent(br)}`, token);
      sha = cur.sha;
    } catch (e) {
      if (e.status !== 404) throw e;
    }
    await gh(`${base}/${encodeURIComponent(f.path).replace(/%2F/g, "/")}`, token, {
      method: "PUT",
      body: { message: message || ("Lóvabou: atualiza " + f.path), content: b64(f.content), branch: br, ...(sha ? { sha } : {}) },
    });
    done.push(f.path);
  }
  return { owner, repo, branch: br, files: done, url: `https://github.com/${owner}/${repo}/tree/${encodeURIComponent(br)}` };
}
