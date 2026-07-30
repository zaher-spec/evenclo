// scripts/kb-capture-list.mjs
// Regenerate kb/CAPTURE-LIST.md from every image reference in the articles.
//
//   node scripts/kb-capture-list.mjs
//
// Grouped by the dashboard page each guide documents (the `page:` frontmatter
// key), so screenshots can be taken one page at a time in a single sitting
// rather than jumping around the product per article.
//
// Run it after writing or editing articles. The alt text in the markdown IS the
// capture instruction, so there is no second list to keep in sync.

import { writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { captureList, allArticles } from '../kb-renderer.js';

const OUT = join(dirname(fileURLToPath(import.meta.url)), '..', 'kb', 'CAPTURE-LIST.md');
const titleOf = new Map(allArticles('en').map(a => [a.slug, a.title]));

const shots = captureList();
const byPage = new Map();
for (const s of shots) {
  const page = s.page || '(page not set in frontmatter)';
  if (!byPage.has(page)) byPage.set(page, []);
  byPage.get(page).push(s);
}

const pad = Math.min(46, Math.max(0, ...shots.map(s => s.file.length)) + 2);

let md = `# Screenshot capture list

${shots.length} screenshots across ${byPage.size} pages. Generated — do not edit by hand.
Run \`node scripts/kb-capture-list.mjs\` to refresh.

Take them at a consistent window width (1440px works well), signed in as an
owner, on an event with realistic-looking data. Crop to the region the
instruction describes rather than the whole screen.

Upload when done — no deploy needed, the articles pick them up on next view:

\`\`\`bash
gsutil -m cp kb/shots/*.png gs://evenclo-event-assets/knowledge/
\`\`\`
`;

for (const [page, list] of [...byPage].sort()) {
  md += `\n## ${page}\n\n`;
  let lastSlug = null;
  for (const s of list.sort((a, b) => a.slug.localeCompare(b.slug) || a.file.localeCompare(b.file))) {
    if (s.slug !== lastSlug) {
      md += `\n_${titleOf.get(s.slug) || s.slug}_ — \`/a/${s.slug}\`\n\n`;
      lastSlug = s.slug;
    }
    md += `- [ ] \`${s.file}\`${' '.repeat(Math.max(1, pad - s.file.length))}${s.instruction}\n`;
  }
}

writeFileSync(OUT, md);
console.log(`kb: wrote ${shots.length} screenshots across ${byPage.size} pages to kb/CAPTURE-LIST.md`);
