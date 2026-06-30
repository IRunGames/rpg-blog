# wp-export

Extracts WordPress posts and pages from a `wp_posts` SQL dump into Markdown
files for migrating **stories.irun.games** into Astro.

## Why it works the way it does

The SQL dump only contains the `wp_posts` table — **category data is not in it**
(WordPress stores categories in `wp_terms` / `wp_term_taxonomy` /
`wp_term_relationships`). So this tool is a **hybrid**:

- **Content** comes from the SQL dump (includes drafts).
- **Categories** and **featured images** come from the live site's REST API
  (`/wp-json/wp/v2/...`), matched to dump rows by WordPress post `ID`.

Because the public API only exposes published content, **drafts can't be
assigned a category** and land in `posts/uncategorized/`.

## Run

```sh
npm install
npm run extract          # uses defaults below
# or
node extract.mjs --input ~/Downloads/wp_posts.sql --out ./export --site https://stories.irun.games
```

Defaults: `--input /Users/pstafford/Downloads/wp_posts.sql`, `--out ./export`,
`--site https://stories.irun.games`. Re-running is safe — already-downloaded
images are skipped.

## Output

```text
export/
  posts/<category-slug>/<slug>.md
  posts/uncategorized/<slug>.md     # drafts & posts not found in the API
  pages/<slug>.md
  images/<YYYY>/<MM>/<file>          # mirrors wp-content/uploads/
  _report.json                       # counts, multi-category posts, 404s, etc.
```

## Step 2: organize into the Astro site

`extract.mjs` produces the neutral `export/` staging tree above. `organize.mjs`
then transforms it into the runnable Astro site:

```sh
node organize.mjs   # run from anywhere; paths are resolved to the repo root
```

- `export/images/**` → `public/images/**` (referenced as `/images/...` URLs)
- `export/posts/<cat>/<slug>.md` → `src/content/blog/<cat>/<slug>.md`
  (the `blog` content collection; posts are **routed by their `slug`**, so the
  category folder is just organization)
- `export/pages/*.md` → `src/pages/<nested>.md` (or `<nested>/index.md` for a
  page that has children), nesting reconstructed from each page's WordPress
  `parent` chain so the **folder path becomes the URL**

It is re-runnable: it regenerates `src/content/blog/` and the generated page
`.md` tree each run. It tracks the pages it generated in
`src/pages/.wp-generated.json` and on re-run deletes **only those**, so
hand-authored pages you add under `src/pages/` (and the route/layout files
`about.astro`, `index.astro`, `blog/`, `category/`, `rss.xml.js`) are left
untouched.

### Adding your own page by hand

Create a Markdown file under `src/pages/` — the folder path becomes the URL
(`src/pages/something-wicked.md` → `/something-wicked`). Give it frontmatter
pointing at the page layout (the `../` depth must reach `src/layouts/`):

```yaml
---
layout: "../layouts/MarkdownPage.astro"
title: "Something Wicked"
description: "A short summary"
---
```

Only `layout` and `title` are required. Such files are safe across migration
re-runs (they're not in the generated manifest).

**Routing built on top:** posts at `/blog/<slug>`, category pages at
`/category/<slug>` (filtered from the `categories` frontmatter field — a
multi-category post appears under each), and a `/category` index.

> Note: `public/images/` is ~128 MB and is **not** gitignored, since the files
> must ship with the site to build/deploy. Decide whether to commit them, use
> Git LFS, or move to a CDN before committing.

Each file has YAML frontmatter (`title`, `description`, `pubDate`,
`updatedDate`, `slug`, `wpId`, `status`, `categories`, `heroImage`, `draft`) —
a superset of the Astro `blog` collection schema, so files can later move into
`src/content/blog/` with little change.

## Known limitations (v1)

- **Shortcodes** (`[gallery]`, `[soliloquy]`, …) are left as literal text, not
  expanded.
- Only images **referenced** in kept content + **featured** images are
  downloaded — orphaned attachments in the dump are not.
- **Draft** posts have no category (API limitation). To fully resolve them,
  export the term tables or use an authenticated API call.
- Image URLs that 404 (deleted media) are left unrewritten and logged in
  `_report.json`.
