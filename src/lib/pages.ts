// Helpers for discovering the Markdown/MDX pages under src/pages.
// Globs are evaluated relative to this file (src/lib → ../pages = src/pages).
//
// We import each page file as RAW TEXT (`?raw`) and parse its frontmatter here,
// rather than importing the compiled page modules. Header renders on every
// page, so importing page modules would create a circular dependency that
// leaves some pages' frontmatter undefined mid-build. Raw text has no such
// cycle, so every page is always present and the menus are identical sitewide.

const topRaw = import.meta.glob('../pages/{*.md,*.mdx,*/index.md,*/index.mdx}', {
	query: '?raw',
	import: 'default',
	eager: true,
}) as Record<string, string>;
const allRaw = import.meta.glob('../pages/**/*.{md,mdx}', {
	query: '?raw',
	import: 'default',
	eager: true,
}) as Record<string, string>;

const keyToUrl = (key: string) => {
	const rel = key.replace(/^.*\/pages\//, '');
	return '/' + rel.replace(/index\.(md|mdx)$/, '').replace(/\.(md|mdx)$/, '/');
};

export const normUrl = (u: string) => u.replace(/\/$/, '') || '/';

// Listing/utility routes that are never themselves "pages" in these menus.
// (/storytelling is surfaced as the "About" nav link instead.)
const EXCLUDE = new Set(['/', '/storytelling']);

export type PageItem = {
	title: string;
	pubDate: string | null;
	featured: boolean;
	url: string;
	children?: PageItem[];
};

// Minimal frontmatter parse for the few fields the menus need.
function parseFrontmatter(raw: string): Record<string, string> {
	const m = raw.match(/^---\r?\n([\s\S]*?)\r?\n---/);
	const fm: Record<string, string> = {};
	if (!m) return fm;
	for (const line of m[1].split(/\r?\n/)) {
		const mm = line.match(/^([A-Za-z0-9_]+):\s*(.*)$/);
		if (mm) fm[mm[1]] = mm[2].trim().replace(/^["']|["']$/g, '');
	}
	return fm;
}

type Entry = { key: string; item: PageItem };

const toEntry = (key: string, raw: string): Entry => {
	const fm = parseFrontmatter(raw);
	return {
		key,
		item: {
			title: fm.title || 'Untitled',
			pubDate: fm.pubDate || null,
			featured: fm.featured === 'true',
			url: keyToUrl(key),
		},
	};
};

const byDateDesc = (a: PageItem, b: PageItem) =>
	new Date(b.pubDate ?? 0).valueOf() - new Date(a.pubDate ?? 0).valueOf();
const byDateAsc = (a: PageItem, b: PageItem) =>
	new Date(a.pubDate ?? 0).valueOf() - new Date(b.pubDate ?? 0).valueOf();

const allEntries = Object.entries(allRaw).map(([k, raw]) => toEntry(k, raw));

// Direct children of a folder index (src/pages/X/index.*): files directly in
// the folder (X/<page>.*) and subfolder indexes (X/<sub>/index.*), oldest first.
function directChildren(indexKey: string): PageItem[] {
	const prefix = indexKey.replace(/index\.(md|mdx)$/, ''); // ".../X/"
	return allEntries
		.filter(({ key }) => {
			if (key === indexKey || !key.startsWith(prefix)) return false;
			const rest = key.slice(prefix.length);
			return /^[^/]+\.(md|mdx)$/.test(rest) || /^[^/]+\/index\.(md|mdx)$/.test(rest);
		})
		.map((e) => e.item)
		.sort(byDateAsc);
}

// Attach children when the entry is a folder index; otherwise an empty list.
function withChildren(entry: Entry): PageItem {
	const isFolder = /\/index\.(md|mdx)$/.test(entry.key);
	return { ...entry.item, children: isFolder ? directChildren(entry.key) : [] };
}

// Every top-level page (src/pages/<slug>.* and src/pages/<slug>/index.*),
// each with its direct children attached.
export function topLevelPages(): PageItem[] {
	return Object.entries(topRaw)
		.map(([k, raw]) => withChildren(toEntry(k, raw)))
		.filter((p) => !EXCLUDE.has(normUrl(p.url)))
		.sort(byDateDesc);
}

// Pages marked `featured: true`, each with its direct children attached.
export function featuredPages(): PageItem[] {
	return allEntries
		.filter((e) => e.item.featured)
		.map(withChildren)
		.sort(byDateDesc);
}
