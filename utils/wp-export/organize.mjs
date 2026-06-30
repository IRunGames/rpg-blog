#!/usr/bin/env node
// Organize the `export/` output into the runnable Astro site:
//   - images        -> public/images/**            (referenced as /images/...)
//   - posts         -> src/content/blog/<cat>/<slug>.md   (routed by slug)
//   - pages         -> src/pages/<nested>.md|/index.md    (folder path = URL)
//
// Re-runnable: regenerates src/content/blog and the generated page tree each run.
// Hand-authored routes/layouts under src/pages (about.astro, index.astro,
// blog/, category/, rss.xml.js) are left untouched.

import {
  readFileSync, writeFileSync, readdirSync, mkdirSync, rmSync, cpSync, existsSync,
} from 'node:fs';
import { join, dirname, relative } from 'node:path';

const ROOT = join(dirname(new URL(import.meta.url).pathname), '..', '..'); // repo root
const EXPORT = join(ROOT, 'export');
const PUBLIC_IMAGES = join(ROOT, 'public', 'images');
const BLOG = join(ROOT, 'src', 'content', 'blog');
const PAGES = join(ROOT, 'src', 'pages');
const LAYOUT_ABS = join(ROOT, 'src', 'layouts', 'MarkdownPage.astro');
// Records which page files this script generated, so re-runs only clean up
// their own output and never touch hand-authored pages under src/pages.
const PAGES_MANIFEST = join(PAGES, '.wp-generated.json');

// Any number of leading "../" before images/ -> site-absolute /images/
const IMG_REL = /(?:\.\.\/)+images\//g;
function fixImages(text) {
  return text.replace(IMG_REL, '/images/');
}

// Split a markdown file into { fm: rawYamlLines[], fmObj, body }
function readMd(path) {
  const text = readFileSync(path, 'utf8');
  const m = text.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);
  if (!m) return { fmLines: [], fmObj: {}, body: text };
  const fmLines = m[1].split('\n');
  const fmObj = {};
  for (const line of fmLines) {
    const mm = line.match(/^([A-Za-z0-9_]+):\s*(.*)$/);
    if (mm) fmObj[mm[1]] = mm[2].replace(/^"|"$/g, '');
  }
  return { fmLines, fmObj, body: m[2] };
}

// ---------- images ----------
function copyImages() {
  if (!existsSync(join(EXPORT, 'images'))) return;
  rmSync(PUBLIC_IMAGES, { recursive: true, force: true });
  mkdirSync(PUBLIC_IMAGES, { recursive: true });
  cpSync(join(EXPORT, 'images'), PUBLIC_IMAGES, { recursive: true });
}

// ---------- posts ----------
function organizePosts() {
  rmSync(BLOG, { recursive: true, force: true });
  mkdirSync(BLOG, { recursive: true });

  const seenSlugs = new Map(); // slug -> file (collision detection)
  const collisions = [];
  let count = 0;

  const catDir = join(EXPORT, 'posts');
  for (const cat of readdirSync(catDir)) {
    const dir = join(catDir, cat);
    for (const f of readdirSync(dir)) {
      if (!f.endsWith('.md')) continue;
      const { body, fmObj } = readMd(join(dir, f));
      let slug = fmObj.slug;
      if (seenSlugs.has(slug)) {
        slug = `${slug}-${fmObj.wpId}`;
        collisions.push(slug);
      }
      seenSlugs.set(slug, f);

      const raw = readFileSync(join(dir, f), 'utf8');
      // ensure the (possibly de-duped) slug is what we route on
      const out = fixImages(raw).replace(/^slug:\s*.*$/m, `slug: "${slug}"`);
      const outDir = join(BLOG, cat);
      mkdirSync(outDir, { recursive: true });
      writeFileSync(join(outDir, `${slug}.md`), out);
      count++;
    }
  }
  return { count, collisions };
}

// ---------- pages ----------
function organizePages() {
  const dir = join(EXPORT, 'pages');
  const byId = new Map();   // wpId -> { slug, parent, file }
  const files = readdirSync(dir).filter((f) => f.endsWith('.md'));
  for (const f of files) {
    const { fmObj } = readMd(join(dir, f));
    byId.set(fmObj.wpId, { slug: fmObj.slug, parent: fmObj.parent || null, file: f });
  }
  const hasChildren = new Set();
  for (const { parent } of byId.values()) if (parent) hasChildren.add(parent);

  // resolve slug chain root..self
  function chain(id) {
    const out = [];
    let cur = byId.get(id);
    let guard = 0;
    while (cur && guard++ < 20) {
      out.unshift(cur.slug);
      if (!cur.parent) break;
      cur = byId.get(cur.parent);
    }
    return out;
  }

  // Capture any `featured: true` flags hand-added to previously generated
  // pages, so regeneration preserves them (keyed by output path, which is
  // stable across runs).
  const featured = collectFeaturedFromManifest();

  // Remove ONLY the pages this script generated on a previous run (tracked in
  // the manifest), then prune dirs left empty. Hand-authored pages under
  // src/pages are never touched.
  cleanPreviouslyGenerated();

  const generated = [];
  let count = 0;
  for (const [id, p] of byId) {
    const parts = chain(id);
    const outRel = hasChildren.has(id)
      ? join(...parts, 'index.md')
      : join(...parts) + '.md';
    const outAbs = join(PAGES, outRel);

    const raw = readFileSync(join(dir, p.file), 'utf8');
    const layoutRel = relative(dirname(outAbs), LAYOUT_ABS).split('\\').join('/');
    const extra = featured.has(outRel) ? 'featured: true\n' : '';
    // inject layout (and preserved flags) into frontmatter after the opening ---
    let out = fixImages(raw).replace(/^---\n/, `---\nlayout: "${layoutRel}"\n${extra}`);

    mkdirSync(dirname(outAbs), { recursive: true });
    writeFileSync(outAbs, out);
    generated.push(outRel);
    count++;
  }
  writeFileSync(PAGES_MANIFEST, JSON.stringify(generated, null, 2));
  return { count };
}

// Read the previous run's generated pages and return the set of output paths
// that carry `featured: true`, so the flag can be re-applied after regenerating.
function collectFeaturedFromManifest() {
  const featured = new Set();
  if (!existsSync(PAGES_MANIFEST)) return featured;
  let prior;
  try {
    prior = JSON.parse(readFileSync(PAGES_MANIFEST, 'utf8'));
  } catch {
    return featured;
  }
  for (const rel of prior) {
    const full = join(PAGES, rel);
    if (!existsSync(full)) continue;
    const { fmObj } = readMd(full);
    if (fmObj.featured === 'true' || fmObj.featured === true) featured.add(rel);
  }
  return featured;
}

// Delete the page files listed in the previous run's manifest, then remove any
// directories that became empty. Never deletes files not in the manifest.
function cleanPreviouslyGenerated() {
  if (!existsSync(PAGES_MANIFEST)) return;
  let prior;
  try {
    prior = JSON.parse(readFileSync(PAGES_MANIFEST, 'utf8'));
  } catch {
    return;
  }
  const dirs = new Set();
  for (const rel of prior) {
    const full = join(PAGES, rel);
    rmSync(full, { force: true });
    dirs.add(dirname(full));
  }
  // prune now-empty dirs, deepest first
  for (const d of [...dirs].sort((a, b) => b.length - a.length)) {
    pruneEmptyDirsUp(d);
  }
}

// Remove dir if empty, then walk up doing the same, stopping at src/pages.
function pruneEmptyDirsUp(dir) {
  let cur = dir;
  while (cur.startsWith(PAGES) && cur !== PAGES) {
    if (!existsSync(cur) || readdirSync(cur).length > 0) break;
    rmSync(cur, { recursive: true, force: true });
    cur = dirname(cur);
  }
}

// ---------- run ----------
console.log('Copying images -> public/images ...');
copyImages();
console.log('Organizing posts -> src/content/blog ...');
const posts = organizePosts();
console.log('Organizing pages -> src/pages (nested) ...');
const pages = organizePages();

console.log('\nDone.');
console.log(`  posts: ${posts.count} (slug collisions resolved: ${posts.collisions.length})`);
console.log(`  pages: ${pages.count}`);
