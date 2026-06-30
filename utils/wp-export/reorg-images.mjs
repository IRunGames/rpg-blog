#!/usr/bin/env node
// Reorganize public/images from date-based (YYYY/MM) folders into folders that
// mirror each piece of content's URL, and rewrite the links to match:
//   post  src/content/blog/<cat>/<slug>.md  ->  public/images/blog/<slug>/
//   page  src/pages/<path>(/index).md|mdx   ->  public/images/<path>/
//
// Shared images (referenced by >1 file): if a PAGE references it, it goes in
// that page's folder; if only posts reference it, it goes in public/images/shared/.
//
// Usage:
//   node reorg-images.mjs            # dry run — report only
//   node reorg-images.mjs --live      # move files + rewrite links

import {
  readFileSync, writeFileSync, readdirSync, existsSync, mkdirSync, renameSync, rmdirSync,
} from 'node:fs';
import { join, dirname, basename } from 'node:path';

const ROOT = join(dirname(new URL(import.meta.url).pathname), '..', '..');
const BLOG = join(ROOT, 'src', 'content', 'blog');
const PAGES = join(ROOT, 'src', 'pages');
const PUBLIC = join(ROOT, 'public');
const IMAGES = join(PUBLIC, 'images');
const LIVE = process.argv.includes('--live');

function walk(dir, exts) {
  let out = [];
  if (!existsSync(dir)) return out;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) out = out.concat(walk(p, exts));
    else if (exts.some((x) => e.name.endsWith(x))) out.push(p);
  }
  return out;
}

const isPage = (f) => f.startsWith(PAGES);

// content file -> route path used as the image folder (no surrounding slashes)
function routeOf(file) {
  if (file.startsWith(BLOG)) return 'blog/' + basename(file).replace(/\.(md|mdx)$/, '');
  return file.slice(PAGES.length + 1).replace(/\/index\.(md|mdx)$/, '').replace(/\.(md|mdx)$/, '');
}

const contentFiles = [...walk(BLOG, ['.md', '.mdx']), ...walk(PAGES, ['.md', '.mdx'])];
const imgRe = /\/images\/[^\s")\]]+/g;

// image URL -> [referencing files]
const refs = new Map();
for (const f of contentFiles) {
  const t = readFileSync(f, 'utf8');
  for (const u of new Set((t.match(imgRe) || []).map((s) => s.replace(/[).,]+$/, '')))) {
    if (!refs.has(u)) refs.set(u, []);
    refs.get(u).push(f);
  }
}

const moves = new Map();      // oldUrl -> newUrl
const claimed = new Map();    // newDiskPath -> oldUrl  (collision detection)
const collisions = [];
const missing = [];
let sharedFolder = 0, pageFolder = 0;

for (const [url, files] of refs) {
  const srcDisk = join(PUBLIC, url.replace(/^\//, ''));
  let route;
  if (files.length === 1) route = routeOf(files[0]);
  else {
    const page = files.find(isPage);
    route = page ? routeOf(page) : 'shared';
    if (page) pageFolder++; else sharedFolder++;
  }
  const base = basename(url.split(/[?#]/)[0]);
  const newUrl = `/images/${route}/${base}`;
  const newDisk = join(PUBLIC, newUrl.replace(/^\//, ''));

  if (claimed.has(newDisk) && claimed.get(newDisk) !== url) {
    collisions.push({ newUrl, a: claimed.get(newDisk), b: url });
  }
  claimed.set(newDisk, url);

  if (!existsSync(srcDisk)) { missing.push(url); continue; }
  if (url !== newUrl) moves.set(url, newUrl);
}

console.log(`content files:        ${contentFiles.length}`);
console.log(`distinct images:      ${refs.size}`);
console.log(`to move:              ${moves.size}`);
console.log(`shared->page folder:  ${pageFolder}`);
console.log(`shared->shared/:      ${sharedFolder}`);
console.log(`missing on disk:      ${missing.length}${missing.length ? ' (links left unchanged)' : ''}`);
console.log(`collisions:           ${collisions.length}`);
for (const c of collisions) console.log('   !', c.newUrl, '<-', c.a, '&', c.b);

if (collisions.length) {
  console.error('\nAborting: same target path for different images. Resolve before --live.');
  process.exit(1);
}

if (!LIVE) {
  console.log('\nDRY RUN. Re-run with --live to move files and rewrite links.');
  process.exit(0);
}

// 1) move image files
for (const [oldUrl, newUrl] of moves) {
  const src = join(PUBLIC, oldUrl.replace(/^\//, ''));
  const dst = join(PUBLIC, newUrl.replace(/^\//, ''));
  mkdirSync(dirname(dst), { recursive: true });
  renameSync(src, dst);
}

// 2) rewrite links in every content file
for (const f of contentFiles) {
  let t = readFileSync(f, 'utf8');
  let changed = false;
  for (const [oldUrl, newUrl] of moves) {
    if (t.includes(oldUrl)) { t = t.split(oldUrl).join(newUrl); changed = true; }
  }
  if (changed) writeFileSync(f, t);
}

// 3) prune empty directories left under public/images
function pruneEmpty(dir) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.isDirectory()) pruneEmpty(join(dir, e.name));
  }
  if (dir !== IMAGES && readdirSync(dir).length === 0) rmdirSync(dir);
}
pruneEmpty(IMAGES);

console.log(`\nDone. Moved ${moves.size} images and rewrote links.`);
