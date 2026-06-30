import { defineCollection } from 'astro:content';
import { glob } from 'astro/loaders';
import { z } from 'astro/zod';

const blog = defineCollection({
	// Load Markdown and MDX files in the `src/content/blog/` directory.
	loader: glob({ base: './src/content/blog', pattern: '**/*.{md,mdx}' }),
	// Type-check frontmatter using a schema
	schema: () =>
		z.object({
			title: z.string(),
			description: z.string().default(''),
			// Transform string to Date object
			pubDate: z.coerce.date(),
			updatedDate: z.coerce.date().optional(),
			// Canonical URL slug (we route on this, decoupled from the file path)
			slug: z.string(),
			// Category names this post belongs to (used for /category pages)
			categories: z.array(z.string()).default([]),
			// Public path under /images, e.g. "/images/2013/10/hero.jpg"
			heroImage: z.string().optional(),
			// WordPress provenance / status
			wpId: z.number().optional(),
			status: z.string().optional(),
			draft: z.boolean().default(false),
		}),
});

export const collections = { blog };
