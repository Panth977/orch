// HTML documents for people, compact Markdown for agents.
//
// Every document the team writes (Product Knowledge, release documents, QAQC
// documents) is HTML a person can read: one page, or a small site (index.html,
// one page per area, assets/). Agents read them through `jo read`, which turns
// them into Markdown: same content, a fraction of the tokens.
import fs from 'node:fs';
import path from 'node:path';

const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', mdash: '-', ndash: '-', hellip: '...', rarr: '->', larr: '<-', middot: '·', times: 'x' };
const decode = (s) => s.replace(/&(#x?[0-9a-f]+|\w+);/gi, (m, e) => {
  if (e[0] === '#') return String.fromCodePoint(e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : Number(e.slice(1)));
  return ENT[e.toLowerCase()] ?? m;
});
const attr = (tag, name) => tag.match(new RegExp(`\\b${name}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i'))?.slice(2).find((x) => x != null) ?? '';
const inlineText = (h) => decode(h.replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim();

function table(inner) {
  const rows = [...inner.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)].map((m) => [...m[1].matchAll(/<t([hd])\b[^>]*>([\s\S]*?)<\/t\1>/gi)].map((c) => inlineText(c[2]).replace(/\|/g, '\\|')));
  if (!rows.length) return '';
  const w = Math.max(...rows.map((r) => r.length));
  const line = (r) => `| ${Array.from({ length: w }, (_, i) => r[i] ?? '').join(' | ')} |`;
  return `\n\n${line(rows[0])}\n|${' --- |'.repeat(w)}\n${rows.slice(1).map(line).join('\n')}\n\n`;
}

/** HTML -> Markdown. Keeps headings, lists, tables, code, links, media references; drops styling and scripts. */
export function htmlToMd(html) {
  let h = String(html);
  const title = inlineText(h.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? '');
  h = h.replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(script|style|head|noscript|template)\b[\s\S]*?<\/\1>/gi, '')
    .replace(/<nav\b[\s\S]*?<\/nav>/gi, '');
  const blocks = [];
  const keep = (s) => `\u0000${blocks.push(s) - 1}\u0000`;
  // Code blocks keep their text exactly.
  h = h.replace(/<pre\b[^>]*>([\s\S]*?)<\/pre>/gi, (_, c) => keep(`\n\n\`\`\`\n${decode(c.replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, '')).replace(/\n+$/, '')}\n\`\`\`\n\n`));
  h = h.replace(/<table\b[^>]*>([\s\S]*?)<\/table>/gi, (_, t) => keep(table(t)));
  // Pictures and media become references with their label.
  h = h.replace(/<svg\b[\s\S]*?<\/svg>/gi, (m) => keep(` [figure${attr(m, 'aria-label') ? `: ${attr(m, 'aria-label')}` : ''}] `));
  h = h.replace(/<iframe\b[^>]*>(?:[\s\S]*?<\/iframe>)?/gi, (m) => keep(`\n\n[${/video|tsvg/i.test(m) ? 'video' : 'embed'}${attr(m, 'title') ? `: ${attr(m, 'title')}` : ''}](${attr(m, 'src')})\n\n`));
  h = h.replace(/<video\b[^>]*>[\s\S]*?<\/video>/gi, (m) => keep(`\n\n[video${attr(m, 'title') ? `: ${attr(m, 'title')}` : ''}](${attr(m, 'src') || attr(m.match(/<source\b[^>]*>/i)?.[0] ?? '', 'src')})\n\n`));
  h = h.replace(/<img\b[^>]*>/gi, (m) => keep(`![${attr(m, 'alt')}](${attr(m, 'src')})`));
  // Inline.
  h = h.replace(/<code\b[^>]*>([\s\S]*?)<\/code>/gi, (_, c) => keep(`\`${decode(c.replace(/<[^>]+>/g, ''))}\``));
  h = h.replace(/<(b|strong)\b[^>]*>([\s\S]*?)<\/\1>/gi, '**$2**').replace(/<(i|em)\b[^>]*>([\s\S]*?)<\/\1>/gi, '*$2*');
  h = h.replace(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi, (m, a, t) => { const href = attr(`<a ${a}>`, 'href'); const txt = inlineText(t); return href && !href.startsWith('#') ? `[${txt}](${href})` : txt; });
  // Blocks.
  h = h.replace(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/gi, (_, n, t) => `\n\n${'#'.repeat(Number(n))} ${inlineText(t)}\n\n`);
  h = h.replace(/<li\b[^>]*>/gi, '\n- ').replace(/<\/li>/gi, '');
  h = h.replace(/<br\s*\/?>/gi, '\n').replace(/<hr\b[^>]*>/gi, '\n\n---\n\n');
  h = h.replace(/<\/?(p|div|section|article|header|footer|main|aside|ul|ol|blockquote|figure|figcaption|details|summary|dl|dt|dd|h\d)\b[^>]*>/gi, '\n\n');
  h = h.replace(/<[^>]+>/g, '');
  h = decode(h);
  h = h.split('\n').map((l) => l.replace(/[ \t]+/g, ' ').trim()).join('\n').replace(/\n{3,}/g, '\n\n').trim();
  // eslint-disable-next-line no-control-regex
  h = h.replace(/\u0000(\d+)\u0000/g, (_, i) => blocks[Number(i)]).replace(/\n{3,}/g, '\n\n').trim();
  return title && !h.startsWith('# ') ? `# ${title}\n\n${h}` : h;
}

/** The HTML pages of a document (a file, or a folder: index.html first). Skips assets/ and the folders given. */
export function pagesOf(target, skip = ['assets']) {
  if (!fs.existsSync(target)) return [];
  if (fs.statSync(target).isFile()) return [target];
  const out = [];
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) { if (!skip.includes(e.name)) walk(p); } else if (/\.html?$/i.test(e.name)) out.push(p);
    }
  };
  walk(target);
  return out.sort((a, b) => (path.basename(b) === 'index.html' && path.dirname(b) === target) - (path.basename(a) === 'index.html' && path.dirname(a) === target) || a.localeCompare(b));
}

/** `jo read`: one page, or a whole document folder, as Markdown. */
export function readDoc(target, { all = false, skip } = {}) {
  const pages = pagesOf(target, skip);
  if (!pages.length) throw new Error(`no HTML document at ${target}`);
  const base = fs.statSync(target).isDirectory() ? target : path.dirname(target);
  const show = all ? pages : pages.slice(0, 1);
  let out = show.map((p) => `<!-- ${path.relative(base, p)} -->\n${htmlToMd(fs.readFileSync(p, 'utf8'))}`).join('\n\n');
  if (!all && pages.length > 1) out += `\n\n---\nOther pages (jo read <page>, or --all): ${pages.slice(1).map((p) => path.relative(base, p)).join(', ')}`;
  return out;
}

export const hasVideo = (html) => /<iframe\b[^>]*(video|tsvg)|<video\b/i.test(html);

/** `jo doc check`: is it a document a person can read? Broken links, missing media, what it carries. */
export function checkDoc(target) {
  const pages = pagesOf(target);
  const problems = [];
  const has = { video: 0, table: 0, code: 0, figure: 0, image: 0 };
  const noVideo = []; // the owner, every page is explained by a video, not only the document
  if (!pages.length) problems.push(`no HTML page at ${target}`);
  for (const p of pages) {
    const html = fs.readFileSync(p, 'utf8');
    const rel = path.relative(process.cwd(), p);
    if (!/<title\b/i.test(html)) problems.push(`${rel}: no <title>`);
    const vids = (html.match(/<iframe\b[^>]*(video|tsvg)|<video\b/gi) ?? []).length;
    has.video += vids;
    if (!vids) { noVideo.push(rel); problems.push(`${rel}: no video. Every page is explained by its own TSVG video (jo video x.tsvg --html assets/<page>.html, then <iframe class="video" title="Video: ..." src="assets/<page>.html">)`); }
    has.table += (html.match(/<table\b/gi) ?? []).length;
    has.code += (html.match(/<pre\b/gi) ?? []).length;
    has.figure += (html.match(/<svg\b|class="[^"]*\bmock/gi) ?? []).length;
    has.image += (html.match(/<img\b/gi) ?? []).length;
    for (const m of html.matchAll(/\b(?:href|src)\s*=\s*"([^"#?]+)[^"]*"/gi)) {
      const u = m[1];
      if (/^(https?:|mailto:|data:|javascript:|\/\/)/i.test(u)) continue;
      const f = path.resolve(path.dirname(p), decodeURIComponent(u));
      if (!fs.existsSync(f)) problems.push(`${rel}: broken link ${u}`);
    }
  }
  const missing = ['video', 'table', 'figure'].filter((k) => !has[k]);
  return { pages: pages.length, has, problems, missing, noVideo };
}
