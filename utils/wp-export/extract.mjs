#!/usr/bin/env node
// Extract WordPress posts/pages from a wp_posts SQL dump into Markdown files,
// grouping posts by category (sourced from the live REST API) and downloading
// referenced + featured images locally.
//
// Usage:
//   node extract.mjs [--input <wp_posts.sql>] [--out <dir>] [--site <url>]
//
// Defaults: input ~/Downloads/wp_posts.sql, out ./export,
//           site https://stories.irun.games

import { mkdirSync, writeFileSync, existsSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import TurndownService from 'turndown';
import { parseDump } from './sql-parse.mjs';

// ---- args ----
const args = process.argv.slice(2);
function arg(name, fallback) {
  const i = args.indexOf(name);
  return i !== -1 && args[i + 1] ? args[i + 1] : fallback;
}
const INPUT = arg('--input', '/Users/pstafford/Downloads/wp_posts.sql');
const OUT = arg('--out', join(process.cwd(), 'export'));
const SITE = arg('--site', 'https://stories.irun.games').replace(/\/$/, '');

const KEEP_TYPES = new Set(['post', 'page']);
const KEEP_STATUS = new Set(['publish', 'draft', 'private']);

const report = {
  site: SITE,
  input: INPUT,
  parsedRows: 0,
  kept: { post: 0, page: 0 },
  skippedByType: {},
  categories: {},
  multiCategory: [],
  draftsUncategorized: 0,
  apiCategoryMisses: [],
  slugCollisions: [],
  images: { referenced: 0, downloaded: 0, skippedExisting: 0, failed: [] },
  apiErrors: [],
};

// ---- helpers ----
function slugify(s) {
  return String(s)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'untitled';
}

async function getJSON(url) {
  const res = await fetch(url, { headers: { 'User-Agent': 'wp-export-script' } });
  if (!res.ok) throw new Error(`${res.status} ${res.statusText} for ${url}`);
  return res.json();
}

// YAML scalar: always quote strings to be safe with WP titles/punctuation.
function yamlStr(s) {
  return '"' + String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, ' ') + '"';
}
function frontmatter(obj) {
  const lines = ['---'];
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined || v === null) continue;
    if (Array.isArray(v)) {
      if (v.length === 0) { lines.push(`${k}: []`); continue; }
      lines.push(`${k}:`);
      for (const item of v) lines.push(`  - ${yamlStr(item)}`);
    } else if (typeof v === 'boolean' || typeof v === 'number') {
      lines.push(`${k}: ${v}`);
    } else {
      lines.push(`${k}: ${yamlStr(v)}`);
    }
  }
  lines.push('---', '');
  return lines.join('\n');
}

// Mimic WordPress's wpautop(): WP stores content with paragraphs as blank
// lines (no <p> tags) and converts them to markup at render time. Without this,
// turndown sees one HTML blob and collapses the whitespace into a single block.
const BLOCK_RE = /^<(?:\/?)(?:p|div|ul|ol|li|blockquote|h[1-6]|pre|table|tr|td|th|figure|figcaption|iframe|hr|img|a|center|address|section|article|aside)\b/i;
function wpautop(text) {
  if (!text || !text.trim()) return '';
  const normalized = text.replace(/\r\n?/g, '\n');
  return normalized
    .split(/\n\s*\n+/)
    .map((b) => b.trim())
    .filter(Boolean)
    .map((b) => (BLOCK_RE.test(b) ? b : `<p>${b.replace(/\n/g, '<br>\n')}</p>`))
    .join('\n\n');
}

// Unwrap WordPress [caption ...]<a><img></a> Text[/caption] shortcodes into
// <figure><figcaption> so turndown can render them as image + italic caption,
// instead of leaving literal [caption] text in the Markdown.
function unwrapCaptions(html) {
  return html.replace(/\[caption[^\]]*\]([\s\S]*?)\[\/caption\]/gi, (_, inner) => {
    inner = inner.trim();
    const m = inner.match(/^((?:<a\b[^>]*>)?\s*<img\b[^>]*>\s*(?:<\/a>)?)([\s\S]*)$/i);
    if (!m) return inner; // no image found -> just drop the shortcode wrapper
    const imgPart = m[1].trim();
    const caption = m[2].trim();
    return caption
      ? `<figure>${imgPart}<figcaption>${caption}</figcaption></figure>`
      : `<figure>${imgPart}</figure>`;
  });
}

// WP datetime "2010-11-24 04:17:35" -> ISO-ish for frontmatter
function toDate(s) {
  if (!s || s.startsWith('0000')) return undefined;
  return s.replace(' ', 'T') + 'Z';
}

// ---- REST API: categories + per-post category & featured-media maps ----
async function fetchApiMaps() {
  const catById = new Map(); // id -> {name, slug}
  const postCats = new Map(); // wpId -> [catId]
  const postFeatured = new Map(); // wpId -> mediaId
  const mediaUrl = new Map(); // mediaId -> source_url

  try {
    const cats = await getJSON(`${SITE}/wp-json/wp/v2/categories?per_page=100&_fields=id,name,slug`);
    for (const c of cats) catById.set(c.id, { name: c.name, slug: c.slug });
  } catch (e) {
    report.apiErrors.push(`categories: ${e.message}`);
  }

  // posts are paginated; per_page max 100
  for (let page = 1; page <= 20; page++) {
    let batch;
    try {
      batch = await getJSON(
        `${SITE}/wp-json/wp/v2/posts?per_page=100&page=${page}&_fields=id,categories,featured_media`
      );
    } catch (e) {
      // 400 once we run past the last page is expected; stop quietly
      if (!/^400/.test(e.message)) report.apiErrors.push(`posts p${page}: ${e.message}`);
      break;
    }
    if (!Array.isArray(batch) || batch.length === 0) break;
    for (const p of batch) {
      postCats.set(p.id, p.categories || []);
      if (p.featured_media) postFeatured.set(p.id, p.featured_media);
    }
    if (batch.length < 100) break;
  }

  // resolve featured media source URLs (dedup by id)
  for (const mediaId of new Set(postFeatured.values())) {
    try {
      const m = await getJSON(`${SITE}/wp-json/wp/v2/media/${mediaId}?_fields=source_url`);
      if (m && m.source_url) mediaUrl.set(mediaId, m.source_url);
    } catch (e) {
      report.apiErrors.push(`media ${mediaId}: ${e.message}`);
    }
  }

  return { catById, postCats, postFeatured, mediaUrl };
}

// ---- image collection / download / rewrite ----
const UPLOADS_RE = /https?:\/\/[^\s"'<>)]*\/wp-content\/uploads\/[^\s"'<>)]+/gi;

// Map an absolute uploads URL to a local path under OUT/images, preserving the
// portion after /uploads/.  Returns { abs, localAbs, localRel } or null.
function uploadsToLocal(url) {
  const m = url.match(/\/wp-content\/uploads\/(.+)$/i);
  if (!m) return null;
  const rel = decodeURIComponent(m[1]).split(/[?#]/)[0];
  return {
    abs: url.split(/[?#]/)[0],
    localAbs: join(OUT, 'images', rel),
    localRel: join('images', rel),
  };
}

const downloaded = new Set(); // localAbs already handled this run
async function downloadImage(url) {
  const info = uploadsToLocal(url);
  if (!info) return null;
  if (downloaded.has(info.localAbs)) return info;
  downloaded.add(info.localAbs);

  if (existsSync(info.localAbs) && statSync(info.localAbs).size > 0) {
    report.images.skippedExisting++;
    return info;
  }
  try {
    const res = await fetch(info.abs, { headers: { 'User-Agent': 'wp-export-script' } });
    if (!res.ok) throw new Error(`${res.status}`);
    const buf = Buffer.from(await res.arrayBuffer());
    mkdirSync(dirname(info.localAbs), { recursive: true });
    writeFileSync(info.localAbs, buf);
    report.images.downloaded++;
    return info;
  } catch (e) {
    report.images.failed.push({ url: info.abs, error: e.message });
    return null;
  }
}

// ---- main ----
async function main() {
  console.log(`Parsing ${INPUT} ...`);
  const rows = parseDump(INPUT, 'wp_posts');
  report.parsedRows = rows.length;

  const kept = rows.filter(
    (r) => KEEP_TYPES.has(r.post_type) && KEEP_STATUS.has(r.post_status)
  );
  for (const r of rows) {
    if (!KEEP_TYPES.has(r.post_type)) {
      report.skippedByType[r.post_type] = (report.skippedByType[r.post_type] || 0) + 1;
    }
  }

  console.log('Fetching categories & featured images from REST API ...');
  const { catById, postCats, postFeatured, mediaUrl } = await fetchApiMaps();

  const td = new TurndownService({ headingStyle: 'atx', codeBlockStyle: 'fenced' });
  // Render unwrapped captions as: image on its own line, caption as italics.
  td.addRule('figure', { filter: 'figure', replacement: (content) => `\n\n${content.trim()}\n\n` });
  td.addRule('figcaption', { filter: 'figcaption', replacement: (content) => `\n\n*${content.trim()}*` });
  const usedPaths = new Set();

  for (const r of kept) {
    const wpId = Number(r.ID);
    const isPost = r.post_type === 'post';
    const isDraft = r.post_status !== 'publish';

    // resolve categories
    let catNames = [];
    let primarySlug = 'uncategorized';
    if (isPost) {
      const catIds = postCats.get(wpId);
      if (catIds && catIds.length) {
        const resolved = catIds
          .map((id) => catById.get(id))
          .filter(Boolean);
        catNames = resolved.map((c) => c.name);
        if (resolved[0]) primarySlug = resolved[0].slug;
        if (resolved.length > 1) report.multiCategory.push({ wpId, title: r.post_title, categories: catNames });
      } else {
        // post not in API (likely a draft) -> uncategorized
        if (isDraft) report.draftsUncategorized++;
        else report.apiCategoryMisses.push({ wpId, title: r.post_title });
      }
    }

    // collect + download referenced images from the raw HTML
    const referenced = [...(r.post_content || '').matchAll(UPLOADS_RE)].map((m) => m[0]);
    report.images.referenced += referenced.length;
    const urlMap = new Map(); // original url -> local info
    for (const url of new Set(referenced)) {
      const info = await downloadImage(url);
      if (info) urlMap.set(url.split(/[?#]/)[0], info);
    }

    // featured/hero image
    let heroLocalRel = null;
    if (isPost && postFeatured.has(wpId)) {
      const src = mediaUrl.get(postFeatured.get(wpId));
      if (src) {
        const info = await downloadImage(src);
        if (info) heroLocalRel = info.localRel;
      }
    }

    // HTML -> Markdown (unwrap captions, then wpautop so paragraph breaks survive)
    let body = td.turndown(wpautop(unwrapCaptions(r.post_content || '')));

    // determine output location & relative depth for image links
    let outRel;
    if (isPost) {
      outRel = join('posts', primarySlug);
    } else {
      outRel = 'pages';
    }
    const baseName = slugify(r.post_name || r.post_title);
    let fileRel = join(outRel, `${baseName}.md`);
    if (usedPaths.has(fileRel)) {
      fileRel = join(outRel, `${baseName}-${wpId}.md`);
      report.slugCollisions.push(fileRel);
    }
    usedPaths.add(fileRel);
    const fileAbs = join(OUT, fileRel);

    // rewrite image URLs in the body to local relative paths (relative to file dir)
    const fileDir = dirname(fileAbs);
    for (const [orig, info] of urlMap) {
      const rel = relative(fileDir, info.localAbs).split('\\').join('/');
      // replace both the bare and any query-string variants
      body = body.split(orig).join(rel);
    }
    let heroRel;
    if (heroLocalRel) {
      heroRel = relative(fileDir, join(OUT, heroLocalRel)).split('\\').join('/');
    }

    const fm = frontmatter({
      title: r.post_title || baseName,
      description: r.post_excerpt || '',
      pubDate: toDate(r.post_date),
      updatedDate: toDate(r.post_modified),
      slug: r.post_name || baseName,
      wpId,
      status: r.post_status,
      ...(isPost ? { categories: catNames } : {}),
      ...(r.post_parent && r.post_parent !== '0' ? { parent: Number(r.post_parent) } : {}),
      ...(heroRel ? { heroImage: heroRel } : {}),
      ...(isDraft ? { draft: true } : {}),
    });

    mkdirSync(fileDir, { recursive: true });
    writeFileSync(fileAbs, fm + body + '\n');

    report.kept[r.post_type]++;
    if (isPost) {
      const key = catNames[0] || 'uncategorized';
      report.categories[key] = (report.categories[key] || 0) + 1;
    }
  }

  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, '_report.json'), JSON.stringify(report, null, 2));

  console.log('\nDone.');
  console.log(`  posts: ${report.kept.post}, pages: ${report.kept.page}`);
  console.log(`  images downloaded: ${report.images.downloaded}, existing: ${report.images.skippedExisting}, failed: ${report.images.failed.length}`);
  console.log(`  report: ${join(OUT, '_report.json')}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
