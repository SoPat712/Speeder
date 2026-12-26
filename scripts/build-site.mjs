// Builds the website: node scripts/build-site.mjs <output folder>
//
// website/home.html becomes the home page. The guides have one source, the
// Markdown in docs/: docs/README.md becomes docs/, docs/privacy.md becomes
// privacy/, and every other guide becomes docs/<name>/. Links between guides
// become links between pages. A link, heading or picture that doesn't exist
// fails the build.
import fs from "node:fs";
import path from "node:path";
import { Marked } from "marked";

const repo = path.resolve(import.meta.dirname, "..");
if (!process.argv[2]) throw new Error("usage: node build-site.mjs <output folder>");
const out = path.resolve(process.argv[2]);

const site = "https://projects.joshpatra.me/Speeder/";
const github = "https://github.com/SoPat712/Speeder";
const addon = "https://addons.mozilla.org/firefox/addon/speeder/";

const pages = new Map(
  fs.readdirSync(path.join(repo, "docs"))
    .filter(name => name.endsWith(".md"))
    .sort()
    .map(name => {
      if (name === "README.md") return [name, "docs/"];
      if (name === "privacy.md") return [name, "privacy/"];
      return [name, `docs/${name.slice(0, -".md".length)}/`];
    })
);

const escape = text => text.replace(/&/g, "&amp;").replace(/</g, "&lt;")
  .replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const up = page => "../".repeat(page.split("/").length - 1);
const plain = tokens => tokens
  .map(token => (token.tokens ? plain(token.tokens) : token.text ?? "")).join("");
// GitHub's heading anchors, so links work there and here.
const anchor = text => text.trim().toLowerCase()
  .replace(/[^\p{L}\p{N}\s_-]/gu, "").replace(/\s/g, "-");

function rewrite(href, page) {
  if (/^([a-z][a-z0-9+.-]*:|#)/i.test(href)) return href;
  const [file, hash] = href.split("#");
  const target = pages.get(file);
  if (target !== undefined) return up(page) + target + (hash ? `#${hash}` : "");
  if (file.startsWith("images/")) return `${up(page)}docs/${file}`;
  throw new Error(`docs: link ${href} on ${page} leads nowhere`);
}

function renderGuide(name, page) {
  const marked = new Marked({
    gfm: true,
    walkTokens(token) {
      if (token.type === "link" || token.type === "image") {
        token.href = rewrite(token.href, page);
      }
      if (token.type === "html") {
        token.text = token.text.replace(/\b(src|srcset|href)="([^"]+)"/g,
          (_, attribute, value) => `${attribute}="${rewrite(value, page)}"`);
      }
    },
    renderer: {
      heading({ tokens, depth }) {
        return `<h${depth} id="${anchor(plain(tokens))}">${this.parser.parseInline(tokens)}</h${depth}>\n`;
      },
      table({ header, rows }) {
        // A wide table scrolls by itself, not the page.
        const row = (cells, tag) => `<tr>${cells
          .map(cell => `<${tag}>${this.parser.parseInline(cell.tokens)}</${tag}>`).join("")}</tr>`;
        return `<div class="table" tabindex="0" role="region" aria-label="Table"><table><thead>${row(header, "th")}</thead>` +
          `<tbody>${rows.map(cells => row(cells, "td")).join("")}</tbody></table></div>\n`;
      }
    }
  });
  const text = fs.readFileSync(path.join(repo, "docs", name), "utf8");
  const tokens = marked.lexer(text);
  const title = plain(tokens.find(token => token.type === "heading").tokens);
  const summary = plain(tokens.find(token => token.type === "paragraph").tokens)
    .replace(/\s+/g, " ").trim();
  return { title, summary, html: marked.parse(text) };
}

// The menu is docs/README.md itself: its sections and the guides they list.
function menu(page) {
  const groups = [];
  for (const line of fs.readFileSync(path.join(repo, "docs/README.md"), "utf8").split("\n")) {
    const section = /^## (.+)$/.exec(line);
    const item = /^- \[([^\]]+)\]\(([^)]+\.md)\)/.exec(line);
    if (section) groups.push({ title: section[1], items: [] });
    else if (item) groups.at(-1).items.push({ title: item[1], page: pages.get(item[2]) });
  }
  const listed = new Set(groups.flatMap(group => group.items.map(item => item.page)));
  for (const [name, target] of pages) {
    if (name !== "README.md" && !listed.has(target)) {
      throw new Error(`docs/README.md doesn't list ${name}`);
    }
  }
  return groups.map(group => `<div><h2>${escape(group.title)}</h2>\n<ul>\n${group.items
    .map(item => `<li><a href="${up(page)}${item.page}"${item.page === page ? ' aria-current="page"' : ""}>${escape(item.title)}</a></li>`)
    .join("\n")}\n</ul></div>`).join("\n");
}

function shell({ page, title, summary, main }) {
  const root = up(page) || "./";
  const current = target => (page === target ? ' aria-current="page"' : "");
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escape(title)}</title>
<meta name="description" content="${escape(summary)}">
<link rel="canonical" href="${site}${page}">
<meta property="og:type" content="website">
<meta property="og:site_name" content="Speeder">
<meta property="og:title" content="${escape(title)}">
<meta property="og:description" content="${escape(summary)}">
<meta property="og:url" content="${site}${page}">
<meta property="og:image" content="${site}assets/images/social.jpg">
<meta name="twitter:card" content="summary_large_image">
<link rel="icon" href="${root}assets/icon.png" type="image/png">
<link rel="preload" href="${root}assets/fonts/archivo-latin-wdth-normal.woff2" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="${root}assets/site.css">
</head>
<body>
<a class="skip" href="#main">Skip to content</a>
<header class="site-header">
<div class="wrap">
<a class="brand" href="${root}"><img src="${root}assets/icon.png" alt="" width="34" height="34">Speeder</a>
<nav aria-label="Main">
<ul>
<li><a href="${root}docs/"${current("docs/")}>Guides</a></li>
<li><a href="${root}privacy/"${current("privacy/")}>Privacy</a></li>
<li><a href="${github}">GitHub</a></li>
</ul>
</nav>
</div>
</header>
<main id="main">
${main}
</main>
<footer class="site-footer">
<div class="wrap">
<ul>
<li><a href="${addon}">Add to Firefox</a></li>
<li><a href="${root}docs/">Guides</a></li>
<li><a href="${root}privacy/">Privacy</a></li>
<li><a href="${github}">Source</a></li>
<li><a href="${github}/issues">Report a problem</a></li>
<li><a href="mailto:speeder@joshpatra.me">Contact</a></li>
</ul>
<p>Speeder is free software under the GPL-3.0 license. It isn't affiliated with Mozilla or YouTube.${page ? "" : " The X-59 footage is from NASA, which doesn't endorse Speeder."}</p>
</div>
</footer>
</body>
</html>
`;
}

function write(page, html) {
  const file = path.join(out, page, "index.html");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, html);
}

// Start clean, but never empty a folder that isn't an earlier build.
if (fs.existsSync(out) && fs.readdirSync(out).length && !fs.existsSync(path.join(out, "assets/demo.js"))) {
  throw new Error(`${out} isn't empty and isn't an earlier build of the site`);
}
fs.rmSync(out, { recursive: true, force: true });
fs.cpSync(path.join(repo, "website"), path.join(out, "assets"), {
  recursive: true,
  filter: source => path.basename(source) !== "home.html"
});
fs.copyFileSync(path.join(repo, "extension/assets/icons/icon128.png"), path.join(out, "assets/icon.png"));
fs.cpSync(path.join(repo, "docs/images"), path.join(out, "docs/images"), { recursive: true });

write("", shell({
  page: "",
  title: "Speeder: video speed control for Firefox",
  summary: "Speed up, slow down and skip through the videos you watch in Firefox, from the keyboard or a small controller on the video.",
  main: fs.readFileSync(path.join(repo, "website/home.html"), "utf8")
}));
for (const [name, page] of pages) {
  const { title, summary, html } = renderGuide(name, page);
  write(page, shell({
    page,
    title: `${title} | Speeder`,
    summary,
    main: `<div class="wrap guide">\n<nav class="guide-menu" aria-label="Guides">\n${menu(page)}\n</nav>\n<article class="prose">\n${html}</article>\n</div>`
  }));
}

// Every local link, picture and heading on the finished pages has to exist.
const built = ["", ...pages.values()];
const problems = [];
for (const page of built) {
  const html = fs.readFileSync(path.join(out, page, "index.html"), "utf8");
  for (const [, value] of html.matchAll(/\b(?:href|src|srcset|poster)="([^"]*)"/g)) {
    if (/^[a-z][a-z0-9+.-]*:/i.test(value)) continue;
    const [file, hash] = value.split("#");
    let target = file ? path.join(out, page, file) : path.join(out, page);
    if (fs.existsSync(target) && fs.statSync(target).isDirectory()) target = path.join(target, "index.html");
    if (!fs.existsSync(target)) problems.push(`${page || "home"}: ${value} doesn't exist`);
    else if (hash && !fs.readFileSync(target, "utf8").includes(`id="${hash}"`)) {
      problems.push(`${page || "home"}: ${value} has no such heading`);
    }
  }
}
if (problems.length) {
  console.error(problems.join("\n"));
  process.exit(1);
}
console.log(`${built.length} pages written to ${out}`);
