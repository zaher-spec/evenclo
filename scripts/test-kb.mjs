// scripts/test-kb.mjs
// Knowledge base renderer + content tests.
//
// Follows scripts/test-page-lang.mjs: pure functions, node:assert/strict, no
// framework, and NO DATABASE — the KB has no database, so nothing here needs one.
//
//   node scripts/test-kb.mjs
//
// The content checks matter as much as the code ones. With a hundred-plus
// hand-written markdown files, the failures that actually happen are a typo'd
// cross-link, a category that does not exist, and an emoji slipping in — none of
// which any amount of careful writing prevents on its own.

import assert from 'node:assert/strict';
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CATEGORIES, mdToHtml, getArticle, allArticles, byCategory, searchIndex, captureList, loadErrors, renderKbHome, renderKbArticle, renderKbCategory, renderKbNotFound, renderSitemap, META_MAX, sitePageFor,
} from '../kb-renderer.js';
import { dirFor } from '../i18n.js';

const KB = join(dirname(fileURLToPath(import.meta.url)), '..', 'kb');
let pass = 0;
const t = (name, fn) => {
  try { fn(); pass++; console.log(`  ok  ${name}`); }
  catch (e) { console.error(`FAIL  ${name}\n      ${e.message}`); process.exitCode = 1; }
};

console.log('\nkb: content loads');

t('every article parses (no frontmatter errors)', () => {
  assert.deepEqual(loadErrors(), []);
});

t('there is at least one English article', () => {
  assert.ok(allArticles('en').length > 0);
});

t('every article has a title, summary and known category', () => {
  for (const a of allArticles('en')) {
    assert.ok(a.title, `${a.slug}: no title`);
    assert.ok(a.summary, `${a.slug}: no summary`);
    assert.ok(CATEGORIES.some(c => c.key === a.category), `${a.slug}: unknown category ${a.category}`);
  }
});

t('every category referenced by an article exists in CATEGORIES', () => {
  const keys = new Set(CATEGORIES.map(c => c.key));
  for (const a of allArticles('en')) assert.ok(keys.has(a.category), `${a.slug} -> ${a.category}`);
});

t('slugs are unique per language', () => {
  for (const lang of ['en', 'ar']) {
    const dir = join(KB, lang);
    if (!existsSync(dir)) continue;
    const files = readdirSync(dir).filter(f => f.endsWith('.md'));
    assert.equal(new Set(files).size, files.length);
  }
});

console.log('\nkb: content is internally consistent');

t('every internal cross-link points at a real article', () => {
  const slugs = new Set(allArticles('en').map(a => a.slug));
  const bad = [];
  for (const a of allArticles('en')) {
    for (const m of a.body.matchAll(/\[[^\]]+\]\(([^)\s]+)\)/g)) {
      const href = m[1];
      if (/^(https?:\/\/|\/|mailto:|#)/.test(href)) continue; // external / absolute / anchor
      if (/\.(png|jpe?g|gif|webp|svg)$/i.test(href)) continue; // image, checked separately
      if (!slugs.has(href)) bad.push(`${a.slug} -> ${href}`);
    }
  }
  assert.deepEqual(bad, [], `dead cross-links:\n      ${bad.join('\n      ')}`);
});

t('no emoji anywhere in article source', () => {
  // A flat brand rule: the dot is the only icon-as-punctuation, no emoji ever.
  const emoji = /[\u{1F300}-\u{1FAFF}\u{1F000}-\u{1F2FF}\u{2600}-\u{27BF}\u{FE0F}]/u;
  const bad = [];
  for (const lang of ['en', 'ar']) {
    const dir = join(KB, lang);
    if (!existsSync(dir)) continue;
    for (const f of readdirSync(dir).filter(x => x.endsWith('.md'))) {
      const raw = readFileSync(join(dir, f), 'utf8');
      if (emoji.test(raw)) bad.push(`${lang}/${f}`);
    }
  }
  assert.deepEqual(bad, []);
});

t('every article is reachable from its category listing', () => {
  const listed = new Set(byCategory('en').flatMap(g => g.articles.map(a => a.slug)));
  for (const a of allArticles('en')) assert.ok(listed.has(a.slug), `${a.slug} not listed`);
});

console.log('\nkb: markdown subset');

t('headings render with anchors and feed the contents list', () => {
  const { html, headings } = mdToHtml('## Steps\n\ntext\n\n### Detail\n');
  assert.match(html, /<h2 id="steps" class="kb-h2">Steps<\/h2>/);
  assert.match(html, /<h3 id="detail"/);
  assert.equal(headings.length, 1); // h3 is not a contents entry
  assert.equal(headings[0].id, 'steps');
});

t('bold, code and links render', () => {
  const { html } = mdToHtml('Click **Save** then `npm start` and see [the guide](sign-in).');
  assert.match(html, /<strong>Save<\/strong>/);
  assert.match(html, /<code class="kb-code">npm start<\/code>/);
  assert.match(html, /<a class="kb-link" href="\/a\/sign-in">the guide<\/a>/);
});

t('an external link opens in a new tab, an internal one does not', () => {
  const { html } = mdToHtml('[out](https://example.com) and [in](sign-in)');
  assert.match(html, /href="https:\/\/example\.com" target="_blank" rel="noopener"/);
  assert.ok(!/href="\/a\/sign-in"[^>]*target=/.test(html));
});

t('a number in prose is not eaten by the code-span placeholder', () => {
  // Regression: an index wrapped in spaces used to collide with ordinary numbers,
  // so "under 10 % of" tried to restore code span 10 and rendered "undefined".
  const { html } = mdToHtml('Keep ember under 10 % of any surface, `like this` and 3 more times.');
  assert.match(html, /under 10 % of/);
  assert.match(html, /3 more times/);
  assert.ok(!/undefined/.test(html));
});

t('ordered lists render, and an indented image stays inside its step', () => {
  const { html } = mdToHtml('1. Click **Add**.\n   ![the button](shot-01.png)\n2. Save it.\n');
  assert.match(html, /<ol class="kb-ol">/);
  assert.equal((html.match(/<li>/g) || []).length, 2, 'the image must not split the list');
  assert.equal((html.match(/<ol/g) || []).length, 1, 'numbering must not restart');
  const [firstItem] = html.split('</li>');
  assert.match(firstItem, /<figure class="kb-shot">/, 'the screenshot belongs to step 1');
  assert.match(firstItem, /<strong>Add<\/strong>/);
});

t('unordered lists render', () => {
  assert.match(mdToHtml('- one\n- two\n').html, /<ul class="kb-ul">.*<li>one<\/li><li>two<\/li>/s);
});

t('callouts render, and a kind prefix picks the tone', () => {
  assert.match(mdToHtml('> plain note\n').html, /kb-callout kb-callout-note/);
  assert.match(mdToHtml('> warning: be careful\n').html, /kb-callout-warning/);
  assert.match(mdToHtml('> tip: try this\n').html, /kb-callout-tip/);
  assert.ok(!/warning:/.test(mdToHtml('> warning: be careful\n').html), 'the prefix is consumed');
});

t('tables render inside a horizontally scrollable wrapper', () => {
  const { html } = mdToHtml('| Role | Can |\n|---|---|\n| Owner | Yes |\n');
  assert.match(html, /<div class="kb-table-wrap"><table class="kb-table">/);
  assert.match(html, /<th>Role<\/th><th>Can<\/th>/);
  assert.match(html, /<td>Owner<\/td><td>Yes<\/td>/);
});

// The webhook reference is the reason fences exist: a JSON body and an HMAC
// check cannot be written as prose. Everything inside one goes out verbatim.
t('a fenced code block renders and keeps its language as a class', () => {
  const { html } = mdToHtml('```json\n{ "a": 1 }\n```\n');
  assert.match(html, /<pre class="kb-pre kb-lang-json"><code>/);
  assert.match(html, /\{ &quot;a&quot;: 1 \}/);   // quotes escaped, like everywhere else
  assert.ok(!/<p class="kb-p">/.test(html), 'the fence leaked into a paragraph');
});

t('a fence with no language still renders', () => {
  assert.match(mdToHtml('```\nPOST /hook\n```\n').html, /<pre class="kb-pre"><code>POST \/hook<\/code><\/pre>/);
});

t('markdown inside a fence is left exactly as typed', () => {
  const { html } = mdToHtml('```\n**not bold** and [not a link](x) and `not code`\n```\n');
  assert.ok(!/<strong>/.test(html), 'bold was applied inside a code block');
  assert.ok(!/kb-link/.test(html), 'a link was applied inside a code block');
  assert.ok(html.includes('**not bold**'), 'the asterisks were eaten');
});

t('a fence cannot smuggle HTML past the escaper', () => {
  const { html } = mdToHtml('```\n<script>alert(1)</script>\n```\n');
  assert.ok(!/<script>/.test(html), 'a script tag survived inside a code block');
  assert.match(html, /&lt;script&gt;/);
});

t('an unclosed fence ends at the article rather than eating the parser', () => {
  const { html } = mdToHtml('## Heading\n\n```\nstill open\n');
  assert.match(html, /<pre class="kb-pre"><code>still open<\/code><\/pre>/);
});

t('multi-line indentation and blank lines survive a fence', () => {
  const { html } = mdToHtml('```js\nif (a) {\n\n  return b;\n}\n```\n');
  assert.match(html, /if \(a\) \{\n\n {2}return b;\n\}/);
});

t('a horizontal rule renders', () => {
  assert.match(mdToHtml('a\n\n---\n\nb\n').html, /<hr class="kb-hr">/);
});

t('a lone image becomes a figure, not a paragraph wrapping a figure', () => {
  const { html } = mdToHtml('![a shot](x-01.png)\n');
  assert.match(html, /^<figure class="kb-shot">/);
  assert.ok(!/<p class="kb-p"><figure/.test(html));
});

console.log('\nkb: escaping');

t('author-supplied HTML is escaped, never executed', () => {
  const { html } = mdToHtml('<script>alert(1)</script> and <b>bold</b>');
  assert.ok(!/<script>/.test(html), 'a script tag survived');
  assert.ok(!/<b>/.test(html), 'raw HTML survived');
  assert.match(html, /&lt;script&gt;/);
});

t('an image alt and src cannot break out of the attribute', () => {
  const { html } = mdToHtml('![" onload="alert(1)](x.png)');
  assert.ok(!/onload="alert/.test(html));
});

t('a quote in a title is escaped in the rendered page', () => {
  const page = renderKbArticle('en', {
    slug: 'x', title: 'He said "hi"', summary: 'a <b>summary</b>', category: 'getting-started',
    order: 1, keywords: [], roles: [], body: 'text',
  });
  assert.ok(!/<b>summary<\/b>/.test(page));
  assert.match(page, /&quot;hi&quot;|&#39;/);
});

console.log('\nkb: screenshots');

t('an image resolves against the GCS asset base', () => {
  const { html } = mdToHtml('![the attendees page](attendees-add-01.png)');
  assert.match(html, /src="https:\/\/storage\.googleapis\.com\/evenclo-event-assets\/knowledge\/attendees-add-01\.png"/);
});

t('a missing image degrades to a labelled placeholder, not a broken icon', () => {
  const { html } = mdToHtml('![the attendees page](nope.png)');
  assert.match(html, /onerror="[^"]*kb-shot-missing/);
  assert.match(html, /class="kb-shot-ph"[^>]*data-label="Screenshot coming soon"/);
});

t('the alt text is also the caption, so an unphotographed step still reads', () => {
  const { html } = mdToHtml('![Attendees page, Add attendee button top right](a-01.png)');
  assert.match(html, /<figcaption>Attendees page, Add attendee button top right<\/figcaption>/);
});

t('every screenshot reference appears in the capture list', () => {
  const shots = captureList();
  const referenced = allArticles('en')
    .flatMap(a => [...a.body.matchAll(/!\[[^\]]*\]\(([^)\s]+)\)/g)].map(m => m[1]))
    .filter(f => !/^https?:\/\//.test(f));
  assert.equal(shots.length, referenced.length);
  for (const s of shots) assert.ok(s.instruction, `${s.file} has no alt text to capture from`);
});

t('screenshot filenames are unique per file, or intentionally shared', () => {
  // Two articles may legitimately reuse a shot; what must not happen is the same
  // filename standing for two different instructions, which makes the capture
  // list ambiguous for whoever is taking them.
  const byFile = new Map();
  for (const s of captureList()) {
    if (byFile.has(s.file)) {
      assert.equal(byFile.get(s.file), s.instruction,
        `${s.file} is used with two different instructions`);
    } else byFile.set(s.file, s.instruction);
  }
});

console.log('\nkb: search');

t('the index covers every article', () => {
  assert.equal(searchIndex('en').length, allArticles('en').length);
  for (const row of searchIndex('en')) {
    assert.ok(row.s && row.t && row.g, 'index row missing slug/title/category label');
  }
});

t('a plain-language query finds the right guide first', () => {
  const rank = (q) => {
    const toks = q.toLowerCase().split(/\s+/);
    return searchIndex('en')
      .map(r => {
        const title = r.t.toLowerCase();
        const rest = (r.d + ' ' + r.k + ' ' + r.g).toLowerCase();
        let s = 0;
        for (const tk of toks) {
          if (title.includes(tk)) s += title.indexOf(tk) === 0 ? 12 : 8;
          else if (rest.includes(tk)) s += 2;
          else return { r, s: 0 };
        }
        return { r, s };
      })
      .filter(x => x.s > 0).sort((a, b) => b.s - a.s).map(x => x.r.s);
  };
  assert.equal(rank('forgot password')[0], 'reset-password');
  assert.equal(rank('create event')[0], 'create-event');
  assert.equal(rank('roles')[0], 'roles-permissions');
  assert.deepEqual(rank('zzzznotathing'), []);
});

console.log('\nkb: bilingual');

t('dirFor is rtl for Arabic and ltr for English', () => {
  assert.equal(dirFor('ar'), 'rtl');
  assert.equal(dirFor('en'), 'ltr');
});

t('an Arabic page is rtl and uses IBM Plex Sans Arabic, not Cairo alone', () => {
  // Asserting Plex specifically is the point: i18n.js#fontFor() would answer
  // 'Cairo' here and quietly take the KB off-brand. If someone wires fontFor()
  // into this renderer, this test is what catches it.
  const page = renderKbHome('ar');
  assert.match(page, /<html lang="ar" dir="rtl">/);
  assert.match(page, /--ev-font-arabic/);
  assert.match(page, /body\[dir="rtl"\]\s*\{\s*font-family:\s*var\(--ev-font-arabic\)/);
});

t('the Arabic page uses translated chrome, not English fallthrough', () => {
  const page = renderKbHome('ar');
  assert.match(page, /مركز مساعدة evenclo|مركز المساعدة/);
  assert.match(page, /ابحث في الأدلة/);
});

t('an untranslated article falls back to English with a notice', () => {
  const enOnly = allArticles('en').find(a => !existsSync(join(KB, 'ar', `${a.slug}.md`)));
  if (!enOnly) return; // everything is translated; nothing to check
  const a = getArticle('ar', enOnly.slug);
  assert.ok(a, 'Arabic must never 404 for an article that exists in English');
  assert.equal(a.untranslated, true);
  assert.match(renderKbArticle('ar', a), /لم يُترجم هذا الدليل بعد/);
});

console.log('\nkb: pages render');

t('the home page lists categories and carries a search box', () => {
  const page = renderKbHome('en');
  assert.match(page, /<html lang="en" dir="ltr">/);
  assert.match(page, /class="kb-search"/);
  assert.match(page, /Getting started/);
  assert.match(page, /browse by category/);
});

t('the home page has exactly two search boxes and the script wires both', () => {
  // Regression: both were given the same element id, so only the header one
  // worked and the hero box — the primary one — was dead.
  const page = renderKbHome('en');
  assert.equal((page.match(/class="kb-search"/g) || []).length, 2);
  assert.match(page, /querySelectorAll\('\.kb-search'\)/);
  assert.ok(!/id="kb-q"/.test(page), 'search boxes must not be addressed by a shared id');
});

t('the exhibitor guide is presented separately from the organizer catalogue', () => {
  const cat = CATEGORIES.find(c => c.key === 'exhibitor-guide');
  assert.equal(cat.audience, 'exhibitor');
  if (byCategory('en').some(g => g.cat.key === 'exhibitor-guide')) {
    assert.match(renderKbHome('en'), /For your exhibitors/);
  }
});

t('an article page renders its title, roles and body', () => {
  const a = getArticle('en', 'roles-permissions');
  assert.ok(a, 'roles-permissions article is missing');
  const page = renderKbArticle('en', a);
  assert.match(page, /What each team role can do/);
  assert.match(page, /Who can do this/);
  assert.match(page, /kb-table/);
  assert.match(page, /canonical" href="https:\/\/knowledge\.evenclo\.com\/a\/roles-permissions"/);
});

t('a category page links every one of its articles', () => {
  const page = renderKbCategory('en', 'getting-started');
  assert.ok(page);
  assert.match(page, /Getting started/);
  // Match on the link, not the title text: titles are HTML-escaped on the way
  // out, so an apostrophe in "your event's name" is &#39; in the page.
  for (const a of byCategory('en').find(g => g.cat.key === 'getting-started').articles) {
    assert.ok(page.includes(`href="/a/${a.slug}"`), `${a.slug} missing from its category page`);
  }
});

t('an unknown category renders nothing so the router can 404', () => {
  assert.equal(renderKbCategory('en', 'no-such-category'), null);
});

t('the not-found page offers a way onward', () => {
  const page = renderKbNotFound('en');
  assert.match(page, /could not find that guide/);
  assert.match(page, /class="kb-search"/);
});

t('the sitemap lists the home page, every category and every article', () => {
  const xml = renderSitemap('https://knowledge.evenclo.com');
  assert.match(xml, /<loc>https:\/\/knowledge\.evenclo\.com\/<\/loc>/);
  for (const a of allArticles('en')) assert.match(xml, new RegExp(`/a/${a.slug}<`));
  for (const g of byCategory('en')) assert.match(xml, new RegExp(`/c/${g.cat.key}<`));
});

t('no page inlines a bare JSON payload into a script block', () => {
  // script-json.js exists because JSON.stringify happily emits </script>.
  for (const page of [renderKbHome('en'), renderKbHome('ar')]) {
    const scripts = page.match(/<script>[\s\S]*?<\/script>/g) || [];
    for (const s of scripts) assert.ok(!/<\/script>/.test(s.slice(8, -9)));
  }
});

t('articles and categories carry structured data', () => {
  const a = getArticle('en', 'checkin-scan');
  for (const [page, types] of [
    [renderKbArticle('en', a), ['TechArticle', 'BreadcrumbList']],
    [renderKbCategory('en', 'onsite'), ['CollectionPage', 'ItemList', 'BreadcrumbList']],
  ]) {
    const m = page.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/);
    assert.ok(m, 'no ld+json block');
    const graph = JSON.parse(m[1])['@graph'];
    for (const type of types) assert.ok(graph.some(n => n['@type'] === type), `missing ${type}`);
    // JSON.stringify will happily emit </script> and end the block early.
    assert.ok(!/<\/script>/.test(m[1]));
  }
});

t('hreflang is absolute, reciprocal and self-referencing', () => {
  // A relative hreflang href is ignored outright, and a cluster that does not
  // include the page itself is dropped. Both were true here before.
  for (const [lang, page] of [['en', renderKbArticle('en', getArticle('en', 'checkin-scan'))],
    ['ar', renderKbArticle('ar', getArticle('ar', 'checkin-scan'))]]) {
    const links = [...page.matchAll(/hreflang="([a-z-]+)" href="([^"]+)"/g)].map(m => [m[1], m[2]]);
    assert.equal(links.length, 3, `${lang}: expected en, ar and x-default`);
    for (const [, href] of links) assert.match(href, /^https:\/\/knowledge\.evenclo\.com\//, 'hreflang must be absolute');
    assert.ok(links.some(([l]) => l === 'x-default'));
    const canon = page.match(/rel="canonical" href="([^"]+)"/)[1];
    assert.ok(links.some(([, href]) => href === canon), `${lang}: no self-referencing alternate`);
  }
});

t('an Arabic article canonicalises to its own ?lang=ar URL, paired with en and x-default', () => {
  const slug = allArticles('ar')[0].slug;
  const page = renderKbArticle('ar', getArticle('ar', slug));
  const u = `https://knowledge.evenclo.com/a/${slug}`;
  assert.ok(page.includes(`rel="canonical" href="${u}?lang=ar"`));
  assert.ok(page.includes(`hreflang="en" href="${u}"`));
  assert.ok(page.includes(`hreflang="ar" href="${u}?lang=ar"`));
  assert.ok(page.includes(`hreflang="x-default" href="${u}"`));
  assert.ok(renderKbHome('ar').includes('rel="canonical" href="https://knowledge.evenclo.com/?lang=ar"'));
});

t('the sitemap lists both language URLs, each with the full xhtml:link pair', () => {
  const xml = renderSitemap('https://knowledge.evenclo.com');
  assert.match(xml, /xmlns:xhtml="http:\/\/www\.w3\.org\/1999\/xhtml"/);
  const slug = allArticles('en')[0].slug;
  const u = `https://knowledge.evenclo.com/a/${slug}`;
  assert.ok(xml.includes(`<loc>${u}</loc>`) && xml.includes(`<loc>${u}?lang=ar</loc>`));
  const urlCount = (xml.match(/<url>/g) || []).length;
  assert.equal((xml.match(/hreflang="ar"/g) || []).length, urlCount);
  assert.equal((xml.match(/hreflang="x-default"/g) || []).length, urlCount);
});


console.log('\nkb: links to the marketing site');

t('every article links to one evenclo.com page and the talk form, EN and AR', () => {
  for (const lang of ['en', 'ar']) for (const a of allArticles(lang)) {
    const links = [.../class="kb-site">(.*?)<\/p>/.exec(renderKbArticle(lang, a))[1].matchAll(/href="([^"]+)"/g)].map(m => m[1]);
    const root = `https://evenclo.com${lang === 'ar' ? '/ar' : ''}`;
    const page = sitePageFor(a);
    assert.deepEqual(links, [root + (page === 'overview' ? '/overview/' : `/solutions/${page}/`), `${root}/#talk`], a.slug);
  }
});

t('a page built on staging links to staging', () => {
  process.env.BASE_DOMAIN = 'dev.evenclo.com';
  try { assert.ok(renderKbArticle('en', getArticle('en', 'meetings')).includes('https://dev.evenclo.com/solutions/meetings/')); }
  finally { delete process.env.BASE_DOMAIN; }
});

console.log('\nkb: meta descriptions');

// Bing Webmaster flags descriptions under ~120 chars; 11 help pages shipped that
// way because the description was the one-line summary / category blurb.
t('every help page description is 120-160 characters, EN and AR', () => {
  const descriptionOf = (html) => /<meta name="description" content="([^"]*)"/.exec(html)[1]
    .replace(/&amp;/g, '&').replace(/&#39;/g, "'").replace(/&quot;/g, '"');
  const bad = [];
  for (const lang of ['en', 'ar']) {
    const pages = [['home', renderKbHome(lang)]];
    for (const g of byCategory(lang)) pages.push([`/c/${g.cat.key}`, renderKbCategory(lang, g.cat.key)]);
    for (const a of allArticles(lang)) pages.push([`/a/${a.slug}`, renderKbArticle(lang, a)]);
    for (const [name, html] of pages) {
      const n = descriptionOf(html).length;
      if (n < 120 || n > META_MAX) bad.push(`${lang} ${name} (${n})`);
    }
  }
  assert.deepEqual(bad, []);
});

console.log(`\n${pass} passed${process.exitCode ? ', with failures above' : ''}\n`);
