/**
 * SEO and integrity checks against the production build in dist/.
 * Run `npm run build` first, then `npm test` (or `npm run test:dist`).
 *
 * Data-dependent: the page set comes from whatever batch is committed, so assertions are
 * structural (every story page has NewsArticle data, sitemaps list exactly the indexable
 * pages, …) rather than fixed route lists.
 */
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { gzipSync } from 'node:zlib';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { ENVIRONMENTS, resolveSiteEnvironment } from '../src/lib/environment.ts';
import { isRestricted } from '../src/lib/publisherPolicy.ts';
import { isEnglishStory } from '../src/lib/language.ts';
import { formatDate } from '../src/lib/format.ts';
import { DIVERSE_TOP, MAX_PER_COUNTRY, hubOrder } from '../src/lib/globalTrending.ts';
import { isReferenceOutlet } from '../src/lib/blindspots.ts';
import { isVettedOutlet } from '../scripts/lib/fetchers/vettedOutlets.ts';

// Run with the same SITE_ENV as the build (staging.yml sets SITE_ENV=staging for both).
const ENVIRONMENT = resolveSiteEnvironment(process.env.SITE_ENV);
const STAGING = ENVIRONMENT === 'staging';
const ORIGIN = ENVIRONMENTS[ENVIRONMENT].url;
const dist = fileURLToPath(new URL('../dist', import.meta.url));

assert.ok(existsSync(dist), 'dist/ is missing: run `npm run build` first');

const batchMeta = JSON.parse(
  readFileSync(new URL('../src/data/generated/batch-meta.json', import.meta.url), 'utf8'),
);
const isSeed = batchMeta.isSeed === true;

const clustersDir = fileURLToPath(new URL('../src/data/generated/clusters', import.meta.url));
/** Every stored story, as the batch wrote it. */
const allStories = (existsSync(clustersDir) ? readdirSync(clustersDir) : []).flatMap((dir) =>
  readdirSync(join(clustersDir, dir))
    .filter((f) => f.endsWith('.json'))
    .map((f) => JSON.parse(readFileSync(join(clustersDir, dir, f), 'utf8'))),
);
/** Story paths whose stored AI text is not in English (noindex until a batch rewrites them). */
const nonEnglishPaths = new Set(
  allStories.filter((c) => !isEnglishStory(c)).map((c) => c.canonicalPath),
);

function walk(dir) {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}

/** URL path for a built HTML file: dist/about/index.html -> /about/ */
function urlPath(file) {
  const rel = relative(dist, file).replaceAll('\\', '/');
  if (rel === 'index.html') return '/';
  if (rel === '404.html') return '/404/';
  return `/${rel.replace(/index\.html$/, '')}`;
}

const pages = walk(dist)
  .filter((f) => f.endsWith('.html') && !f.includes(`${join(dist, 'pagefind')}`))
  .map((file) => ({ file, path: urlPath(file), html: readFileSync(file, 'utf8') }));

const isNoindex = (html) => /<meta name="robots" content="noindex/.test(html);
const indexable = pages.filter((p) => !isNoindex(p.html));
// Staging is noindex everywhere; its would-be-indexable pages are the ones with a canonical.
const canonicalPages = STAGING ? pages.filter((p) => /rel="canonical"/.test(p.html)) : indexable;
const stories = pages.filter((p) => p.path.startsWith('/news/'));
const hubs = pages.filter((p) => /^\/(country|category|region|topic|digest)\//.test(p.path));

const attr = (tag, name) => tag.match(new RegExp(`\\s${name}="([^"]*)"`))?.[1];
const meta = (html, key) => {
  const tag = html.match(new RegExp(`<meta (?:name|property)="${key}" content="[^"]*"[^>]*>`))?.[0];
  return tag && attr(tag, 'content');
};
const decode = (s) =>
  s
    .replaceAll('&amp;', '&')
    .replaceAll('&quot;', '"')
    .replaceAll('&#39;', "'")
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>');
const jsonLd = (html) =>
  [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map((m) =>
    JSON.parse(m[1]),
  );
const graphTypes = (html) => jsonLd(html).flatMap((d) => d['@graph'].map((n) => n['@type']));
const fileForPath = (p) => {
  const clean = decodeURI(p.split(/[?#]/)[0]);
  return clean.endsWith('/') ? join(dist, clean, 'index.html') : join(dist, clean);
};
const locs = (xml) => [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => decode(m[1]));
const pngSize = (file) => {
  const b = readFileSync(file);
  assert.equal(b.toString('ascii', 1, 4), 'PNG', `${file} is not a PNG`);
  return { width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
};

describe('build output', () => {
  test('core routes are built', () => {
    const paths = new Set(pages.map((p) => p.path));
    for (const p of ['/', '/404/', '/about/', '/contact/', '/privacy/', '/terms/', '/search/']) {
      assert.ok(paths.has(p), `missing ${p}`);
    }
    assert.ok(stories.length > 0, 'no story pages');
    assert.ok(hubs.length > 0, 'no hub pages');
  });

  test('Pagefind index and client data are present', () => {
    assert.ok(existsSync(join(dist, 'pagefind', 'pagefind.js')), 'pagefind.js');
    assert.ok(existsSync(join(dist, 'data', 'map-pulse.json')), 'map-pulse.json');
    assert.ok(existsSync(join(dist, 'geo', 'countries-110m.topo.json')), 'TopoJSON');
    // News flows for the map: optional for the map itself, but the build must emit valid JSON.
    const flows = JSON.parse(readFileSync(join(dist, 'data', 'map-flows.json'), 'utf8'));
    assert.ok(Array.isArray(flows.flows), 'map-flows.json has flows');
    for (const f of flows.flows) {
      assert.notEqual(f.from.code, f.to.code, 'a flow joins two countries');
      assert.ok(f.hours >= 0, 'flows run forward in time');
    }
    const pulse = JSON.parse(readFileSync(join(dist, 'data', 'map-pulse.json'), 'utf8'));
    for (const c of pulse.countries) {
      assert.ok(
        existsSync(join(dist, 'data', 'countries', `${c.code.toLowerCase()}.json`)),
        `drawer payload for ${c.code}`,
      );
    }
  });
});

describe('pages', () => {
  for (const page of pages) {
    describe(page.path, () => {
      test('has lang, one h1 and no skipped heading levels inside <main>', () => {
        assert.match(page.html, /<html lang="en"/);
        const main = page.html.match(/<main[\s\S]*<\/main>/)?.[0];
        assert.ok(main, '<main> landmark');
        const levels = [...main.matchAll(/<h([1-6])[\s>]/g)].map((m) => Number(m[1]));
        assert.equal(levels.filter((l) => l === 1).length, 1, 'exactly one h1');
        assert.equal(levels[0], 1, 'h1 comes first');
        for (let i = 1; i < levels.length; i++) {
          assert.ok(
            levels[i] <= levels[i - 1] + 1,
            `heading jumps from h${levels[i - 1]} to h${levels[i]}`,
          );
        }
      });

      test('has a title and a description of sensible length', () => {
        const title = page.html.match(/<title>([^<]+)<\/title>/)?.[1];
        assert.ok(title, 'title');
        const description = meta(page.html, 'description');
        assert.ok(description, 'description');
        const len = decode(description).length;
        assert.ok(len >= 25 && len <= 170, `description length ${len}`);
      });

      test('internal links and anchors resolve', () => {
        for (const [, href] of page.html.matchAll(/<a\b[^>]*\shref="([^"]+)"/g)) {
          if (/^(https?:|mailto:)/.test(href)) continue;
          const [path, hash] = href.split('#');
          if (path === '') {
            assert.match(page.html, new RegExp(`id="${hash}"`), `missing anchor ${href}`);
            continue;
          }
          assert.ok(path.startsWith('/'), `relative link ${href}`);
          if (!/\.[a-z0-9]+$/.test(path)) {
            assert.ok(path.endsWith('/'), `missing trailing slash: ${href}`);
          }
          const file = fileForPath(path);
          assert.ok(existsSync(file), `broken link ${href} on ${page.path}`);
          if (hash) {
            assert.match(
              readFileSync(file, 'utf8'),
              new RegExp(`id="${hash}"`),
              `missing #${hash}`,
            );
          }
        }
      });

      test('referenced local assets exist', () => {
        for (const [, src] of page.html.matchAll(/\s(?:src|href)="(\/[^"#?]+\.[a-z0-9]+)"/g)) {
          assert.ok(existsSync(join(dist, decodeURI(src))), `missing asset ${src}`);
        }
      });

      test('outbound links open safely', () => {
        for (const [tag] of page.html.matchAll(/<a\b[^>]*target="_blank"[^>]*>/g)) {
          assert.match(
            attr(tag, 'rel') ?? '',
            /noopener/,
            `target=_blank without noopener: ${tag}`,
          );
        }
      });
    });
  }
});

describe('freshness labels', () => {
  // Relative labels ("just now", "7h ago") are computed in the browser against the reader's
  // clock. Computed at build time they stay frozen for the life of the deploy, and crawlers,
  // AI readers and cached copies would quote them. Inline scripts may contain the words.
  const withoutScripts = (html) => html.replace(/<script[\s\S]*?<\/script>/g, '');
  const timeTexts = (html) =>
    [...withoutScripts(html).matchAll(/<time\b([^>]*)>([\s\S]*?)<\/time>/g)].map((m) => ({
      attrs: m[1],
      text: m[2].replace(/<[^>]+>/g, '').trim(),
    }));

  test('no <time> carries a relative label in the static HTML', () => {
    const frozen = pages.flatMap((p) =>
      timeTexts(p.html)
        .filter((t) => /^(just now|\d+\s*[mhd]( \d+m)? ago)$/i.test(t.text))
        .map((t) => `${p.path}: "${t.text}"`),
    );
    assert.deepEqual(frozen.slice(0, 10), [], `${frozen.length} frozen relative labels`);
  });

  test('<time data-relative> shows an absolute day and time', () => {
    const relative = pages.flatMap((p) =>
      timeTexts(p.html).filter((t) => /\sdata-relative(?=[\s>=]|$)/.test(t.attrs)),
    );
    assert.ok(relative.length > 0, 'cards use data-relative');
    for (const t of relative)
      assert.match(
        t.text,
        /^[A-Z][a-z]{2} \d{1,2}, \d{2}:\d{2} WIB$/,
        `absolute label: "${t.text}"`,
      );
  });

  test('the "Data delayed" notice is not in the static HTML', () => {
    const shipped = pages.filter((p) => /Data delayed|running late/i.test(withoutScripts(p.html)));
    assert.deepEqual(shipped.map((p) => p.path).slice(0, 10), []);
  });
});

describe('quiet countries', () => {
  // "0 topics" next to a tracked country reads as a broken feed (PLAN.md T1.5).
  test('no page labels a country with "0 topics"', () => {
    const zero = pages.filter((p) => />\s*0\s+(viral\s+)?topics\b/.test(p.html)).map((p) => p.path);
    assert.deepEqual(zero.slice(0, 10), [], `${zero.length} pages`);
  });

  test('homepage region cards list only countries with live stories', () => {
    const home = pages.find((p) => p.path === '/');
    const masters = JSON.parse(
      readFileSync(new URL('../src/data/generated/countries-master.json', import.meta.url), 'utf8'),
    );
    const quiet = masters.filter((c) => c.topicCount === 0);
    const regions = home.html.match(/<section id="regions"[\s\S]*?<\/section>/)?.[0];
    assert.ok(regions, 'regions section');
    for (const c of quiet)
      assert.ok(
        !regions.includes(`href="/country/${c.slug}/"`),
        `${c.name} listed in a region card`,
      );
    // Every hub is still one click from home (All Countries), quiet ones included.
    for (const c of masters) assert.ok(home.html.includes(`href="/country/${c.slug}/"`), c.name);
  });
});

describe('homepage trending balance', () => {
  // PLAN.md T1.4: at most two stories per country; one card per event (unit-tested in
  // scripts/lib/globalTrending.test.ts).
  test('Global Trending has 9 cards and no country more than twice', { skip: isSeed }, () => {
    const home = pages.find((p) => p.path === '/');
    const section = home.html.match(/<section id="trending"[\s\S]*?<\/section>/)?.[0];
    assert.ok(section, 'trending section');
    const cards = [...section.matchAll(/<article[\s\S]*?<\/article>/g)].map((m) => m[0]);
    assert.equal(cards.length, 9);
    const countries = cards.map((card) => card.match(/href="\/news\/([a-z]{2})\//)?.[1]);
    const perCountry = Object.groupBy(countries, (c) => c);
    for (const [code, list] of Object.entries(perCountry))
      assert.ok(list.length <= 2, `${code} has ${list.length} cards`);
  });
});

describe('canonical and social metadata', () => {
  const titles = new Map();
  const descriptions = new Map();

  for (const page of canonicalPages) {
    test(`${page.path} canonical, Open Graph and Twitter`, () => {
      const canonical = page.html.match(/<link rel="canonical" href="([^"]+)"/)?.[1];
      assert.equal(canonical, `${ORIGIN}${page.path}`);
      assert.equal(meta(page.html, 'og:url'), canonical);
      assert.ok(meta(page.html, 'og:title'));
      assert.ok(meta(page.html, 'og:description'));
      assert.equal(meta(page.html, 'twitter:card'), 'summary_large_image');
      const image = meta(page.html, 'og:image');
      assert.ok(image?.startsWith(`${ORIGIN}/`), 'og:image must be absolute');
      const file = join(dist, new URL(image).pathname);
      assert.ok(existsSync(file), `og:image file exists: ${image}`);
      assert.deepEqual(pngSize(file), { width: 1200, height: 630 });

      const title = page.html.match(/<title>([^<]+)<\/title>/)[1];
      assert.ok(!titles.has(title), `duplicate title with ${titles.get(title)}: ${title}`);
      titles.set(title, page.path);
      const description = meta(page.html, 'description');
      assert.ok(
        !descriptions.has(description),
        `duplicate description with ${descriptions.get(description)}`,
      );
      descriptions.set(description, page.path);
    });
  }

  test('titles fit search results: the brand is added only when it fits, never after a cut', () => {
    for (const page of indexable) {
      const title = decode(page.html.match(/<title>([^<]+)<\/title>/)[1]);
      if (title.endsWith(' | EarthViral'))
        assert.ok(title.length <= 70, `${page.path}: ${title.length} chars: ${title}`);
      assert.doesNotMatch(title, /… \| EarthViral$/, page.path);
    }
  });

  test('story pages use their own social card', () => {
    for (const page of stories) {
      assert.match(meta(page.html, 'og:image'), /\/og\/[a-z]{2}-\d{8}-[a-z0-9-]+\.png$/, page.path);
      assert.equal(meta(page.html, 'og:type'), 'article', page.path);
    }
  });

  test('404 and search are noindex without a canonical', () => {
    for (const path of ['/404/', '/search/']) {
      const page = pages.find((p) => p.path === path);
      assert.ok(isNoindex(page.html), `${path} noindex`);
      assert.doesNotMatch(page.html, /rel="canonical"/, `${path} canonical`);
    }
  });

  test('sample-data builds are noindex everywhere', { skip: !isSeed }, () => {
    for (const page of pages) assert.ok(isNoindex(page.html), page.path);
  });
});

describe('environment isolation', () => {
  const headers = readFileSync(join(dist, '_headers'), 'utf8');
  const textFiles = walk(dist).filter(
    (f) => /\.(html|xml|txt|json)$/.test(f) && !f.includes(`${join(dist, 'pagefind')}`),
  );

  test(
    'staging: every page is noindex, nofollow and shows the STAGING banner',
    { skip: !STAGING },
    () => {
      for (const page of pages) {
        assert.match(page.html, /<meta name="robots" content="noindex, nofollow"/, page.path);
        assert.match(page.html, /data-environment-banner="staging"/, page.path);
      }
    },
  );

  test('staging: site-wide X-Robots-Tag noindex header', { skip: !STAGING }, () => {
    assert.match(headers, /^\/\*\s+X-Robots-Tag: noindex, nofollow$/m);
  });

  test('staging: no ads, no IndexNow key, never the production origin', { skip: !STAGING }, () => {
    for (const page of pages) {
      assert.doesNotMatch(
        page.html,
        /pagead2\.googlesyndication\.com|<ins class="adsbygoogle/,
        page.path,
      );
      assert.doesNotMatch(
        page.html,
        /<link rel="canonical" href="https:\/\/earthviral\.com/,
        page.path,
      );
    }
    const keyFiles = readdirSync(dist).filter((f) => /^[a-zA-Z0-9-]{8,128}\.txt$/.test(f));
    assert.deepEqual(
      keyFiles.filter((f) => f !== 'robots.txt'),
      [],
    );
  });

  test(
    'production: no staging URL, banner or site-wide noindex anywhere',
    { skip: STAGING },
    () => {
      for (const file of textFiles) {
        const body = readFileSync(file, 'utf8');
        assert.ok(!body.includes(ENVIRONMENTS.staging.url), `${file} references staging`);
        assert.ok(!body.includes('data-environment-banner'), `${file} has the staging banner`);
      }
      assert.doesNotMatch(headers, /^\/\*\s+X-Robots-Tag/m);
    },
  );
});

describe('publisher content policy', () => {
  // Restricted (headline-only) sources present in the committed data, if any.
  const clustersDir = fileURLToPath(new URL('../src/data/generated/clusters', import.meta.url));
  const restricted = (existsSync(clustersDir) ? walk(clustersDir) : [])
    .filter((f) => f.endsWith('.json'))
    .flatMap((f) => JSON.parse(readFileSync(f, 'utf8')).sources)
    .filter((s) => isRestricted(s.publisherDomain));
  const read = (path) =>
    existsSync(join(dist, path)) ? readFileSync(join(dist, path), 'utf8') : '';
  const downstream = [
    read('rss.xml'),
    ...walk(dist)
      .filter((f) => /sitemap.*\.xml$/.test(f) || f.includes(`${join(dist, 'data')}`))
      .map((f) => readFileSync(f, 'utf8')),
  ].join('\n');

  test('restricted headlines never appear in RSS, sitemaps or public JSON', () => {
    for (const s of restricted) {
      assert.ok(!downstream.includes(s.articleTitle), `redistributed: ${s.articleTitle}`);
      assert.ok(!downstream.includes(s.articleUrl), `redistributed: ${s.articleUrl}`);
    }
  });

  const restrictedItems = (html) =>
    html.match(/<li[^>]*data-source-policy="restricted"[^>]*>[\s\S]*?<\/li>/g) ?? [];

  test('restricted headlines appear only as attributed source links, outside search and JSON-LD', () => {
    for (const page of pages) {
      const ld = jsonLd(page.html)
        .map((d) => JSON.stringify(d))
        .join('');
      for (const s of restricted) {
        assert.ok(!ld.includes(s.articleUrl), `${page.path}: restricted URL in JSON-LD`);
        const href = s.articleUrl.replaceAll('&', '&amp;');
        if (!page.html.includes(href)) continue;
        const items = restrictedItems(page.html);
        assert.ok(
          items.some((li) => li.includes(href) && li.includes(s.publisherName)),
          `${page.path}: restricted source without an attributed source item`,
        );
        for (const li of items) assert.match(li, /data-pagefind-ignore="all"/, page.path);
        // Outside those items the headline and URL appear nowhere on the page.
        const rest = items.reduce((html, li) => html.replace(li, ''), page.html);
        assert.ok(!rest.includes(href), `${page.path}: restricted URL outside its source item`);
      }
    }
  });
});

describe('structured data', () => {
  test('every JSON-LD block is valid JSON with a schema.org @graph', () => {
    for (const page of pages) {
      for (const doc of jsonLd(page.html)) {
        assert.equal(doc['@context'], 'https://schema.org', page.path);
        assert.ok(Array.isArray(doc['@graph']) && doc['@graph'].length > 0, page.path);
      }
    }
  });

  test('homepage has WebSite (with SearchAction), Organization and ItemList', () => {
    const home = pages.find((p) => p.path === '/');
    assert.deepEqual(graphTypes(home.html).sort(), ['ItemList', 'Organization', 'WebSite']);
    const site = jsonLd(home.html)[0]['@graph'].find((n) => n['@type'] === 'WebSite');
    assert.match(site.potentialAction.target.urlTemplate, /\/search\/\?q=\{search_term_string\}$/);
    const org = jsonLd(home.html)[0]['@graph'].find((n) => n['@type'] === 'Organization');
    assert.ok(existsSync(join(dist, new URL(org.logo.url).pathname)), 'logo exists');
  });

  test('story pages have NewsArticle + BreadcrumbList with real targets', () => {
    for (const page of stories) {
      assert.deepEqual(graphTypes(page.html).sort(), ['BreadcrumbList', 'NewsArticle'], page.path);
      const graph = jsonLd(page.html)[0]['@graph'];
      const article = graph.find((n) => n['@type'] === 'NewsArticle');
      assert.ok(article.headline.length <= 110, `${page.path} headline > 110 chars`);
      assert.ok(article.isBasedOn.length > 0, `${page.path} cites its sources`);
      assert.ok(Date.parse(article.dateModified) >= Date.parse(article.datePublished), page.path);
      for (const img of article.image) {
        assert.ok(existsSync(join(dist, new URL(img).pathname)), `${page.path} image ${img}`);
      }
      const crumbs = graph.find((n) => n['@type'] === 'BreadcrumbList').itemListElement;
      crumbs.forEach((item, i) => {
        assert.equal(item.position, i + 1);
        if (item.item) assert.ok(existsSync(fileForPath(new URL(item.item).pathname)), item.item);
      });
    }
  });

  test('hub pages have CollectionPage, BreadcrumbList and ItemList pointing at real stories', () => {
    for (const page of hubs) {
      assert.deepEqual(
        graphTypes(page.html).sort(),
        ['BreadcrumbList', 'CollectionPage', 'ItemList'],
        page.path,
      );
      const list = jsonLd(page.html)[0]['@graph'].find((n) => n['@type'] === 'ItemList');
      for (const item of list.itemListElement) {
        assert.ok(
          existsSync(fileForPath(new URL(item.url).pathname)),
          `${page.path} → ${item.url}`,
        );
      }
    }
  });
});

describe('sitemaps, robots and feeds', () => {
  const index = readFileSync(join(dist, 'sitemap-index.xml'), 'utf8');
  const children = locs(index);
  const all = new Set(
    children.flatMap((url) => locs(readFileSync(join(dist, new URL(url).pathname), 'utf8'))),
  );

  test('sitemap index lists core, news and monthly story sitemaps that exist', () => {
    assert.ok(children.includes(`${ORIGIN}/sitemap-core.xml`));
    assert.ok(children.includes(`${ORIGIN}/sitemap-news.xml`));
    assert.ok(children.some((u) => /\/sitemap-stories-\d{4}-\d{2}\.xml$/.test(u)));
    for (const url of children) assert.ok(existsSync(join(dist, new URL(url).pathname)), url);
  });

  test('sitemaps list exactly the indexable pages', { skip: isSeed }, () => {
    assert.deepEqual([...all].sort(), canonicalPages.map((p) => `${ORIGIN}${p.path}`).sort());
  });

  test('sitemap URLs are canonical (https, own origin, trailing slash)', () => {
    for (const loc of all) {
      assert.ok(loc.startsWith(`${ORIGIN}/`), loc);
      assert.match(new URL(loc).pathname, /^\/([a-z0-9-]+\/)*$/);
    }
  });

  test('Google News sitemap only lists stories from the last 48 hours', () => {
    const xml = readFileSync(join(dist, 'sitemap-news.xml'), 'utf8');
    const cutoff = Date.parse(batchMeta.generatedAt) - 48 * 3_600_000;
    for (const [, date] of xml.matchAll(/<news:publication_date>([^<]+)</g)) {
      assert.ok(Date.parse(date) >= cutoff, `stale news entry ${date}`);
    }
    for (const loc of locs(xml)) assert.match(loc, /\/news\/[a-z]{2}\//);
  });

  test('robots.txt matches the data mode', () => {
    const robots = readFileSync(join(dist, 'robots.txt'), 'utf8');
    if (STAGING) {
      assert.match(robots, /^Disallow: \/$/m);
      assert.doesNotMatch(robots, /Sitemap:/);
    } else if (isSeed) {
      assert.match(robots, /^Disallow: \/$/m);
    } else {
      assert.doesNotMatch(robots, /^Disallow:\s*\/\s*$/m);
      assert.match(robots, /^Sitemap: https:\/\/earthviral\.com\/sitemap-index\.xml$/m);
    }
  });

  test(
    'fallback, non-English, under-3-outlet and low-confidence stories are noindex and kept out of sitemaps and RSS',
    // Staging: every page is noindex (see 'staging: every page is noindex, nofollow').
    { skip: isSeed || STAGING },
    () => {
      const rss = readFileSync(join(dist, 'rss.xml'), 'utf8');
      for (const page of stories) {
        const fallback = page.html.includes('This summary was generated without an AI model');
        const outlets = Number(/data-outlets="(\d+)"/.exec(page.html)?.[1]);
        assert.ok(outlets >= 1, `${page.path} shows how the story spread`);
        const lowConfidence = /data-confidence="low"/.test(page.html);
        const thin = fallback || outlets < 3 || lowConfidence || nonEnglishPaths.has(page.path);
        assert.equal(isNoindex(page.html), thin, `${page.path} noindex only when thin`);
        if (!thin) continue;
        assert.doesNotMatch(page.html, /rel="canonical"/, `${page.path} canonical`);
        assert.ok(!all.has(`${ORIGIN}${page.path}`), `${page.path} in a sitemap`);
        assert.ok(!rss.includes(`${ORIGIN}${page.path}<`), `${page.path} in RSS`);
      }
    },
  );

  test('RSS items link to built story pages', () => {
    const rss = readFileSync(join(dist, 'rss.xml'), 'utf8');
    const links = [...rss.matchAll(/<item>[\s\S]*?<link>([^<]+)<\/link>/g)].map((m) => m[1]);
    assert.ok(links.length > 0, 'RSS has items');
    for (const link of links) assert.ok(existsSync(fileForPath(new URL(link).pathname)), link);
  });

  test('ads.txt exists, and keeps the publisher id when one is configured', () => {
    assert.ok(existsSync(join(dist, 'ads.txt')));
    const client = process.env.PUBLIC_ADSENSE_CLIENT?.trim();
    if (client && !STAGING)
      assert.match(
        readFileSync(join(dist, 'ads.txt'), 'utf8'),
        new RegExp(`^google\\.com, ${client.replace(/^ca-/, '')}, DIRECT`, 'm'),
      );
  });

  test(
    'AdSense is not loaded unless PUBLIC_ADSENSE_ENABLED is "true" (PLAN.md D2)',
    {
      skip: process.env.PUBLIC_ADSENSE_ENABLED === 'true',
    },
    () => {
      for (const page of pages)
        assert.doesNotMatch(
          page.html,
          /pagead2\.googlesyndication\.com|<ins class="adsbygoogle/,
          page.path,
        );
      const privacy = pages.find((p) => p.path === '/privacy/');
      assert.match(privacy.html, /does not currently show advertising/);
    },
  );
});

describe('hosting configuration', () => {
  const headers = readFileSync(join(dist, '_headers'), 'utf8');

  test('*.pages.dev deployments are noindex', () => {
    assert.match(headers, /https:\/\/:project\.pages\.dev\/\*\s+X-Robots-Tag: noindex/);
    assert.match(headers, /https:\/\/:version\.:project\.pages\.dev\/\*\s+X-Robots-Tag: noindex/);
  });

  test('generated redirects point at real pages and never shadow a live page', () => {
    const file = join(dist, '_redirects');
    if (!existsSync(file)) return; // only written by the batch pipeline
    for (const line of readFileSync(file, 'utf8').split('\n')) {
      if (!line.trim() || line.startsWith('#')) continue;
      const [from, to, status] = line.trim().split(/\s+/);
      assert.equal(status, '301', line);
      // A retired story, a daily digest day that dropped out, or a removed hub (country,
      // country × category, country archive page or topic).
      assert.match(
        from,
        /^\/(news\/[a-z]{2}\/[a-z0-9-]+|digest\/\d{4}-\d{2}-\d{2}|country\/[a-z-]+(\/[a-z-]+|\/archive(\/\d+)?)?|topic\/[a-z0-9-]+)\/$/,
        line,
      );
      assert.ok(!existsSync(fileForPath(from)), `redirect shadows a live page: ${from}`);
      // Country hub or its archive, the live story covering the same event (deduplicated
      // stories), the digest list (removed digest days), or the homepage (country gone).
      assert.match(
        to,
        /^\/((country\/[a-z-]+(\/archive)?|news\/[a-z]{2}\/[a-z0-9-]+|digest)\/)?$/,
        line,
      );
      assert.ok(existsSync(fileForPath(to)), `redirect target missing: ${to}`);
    }
  });

  test('privacy policy discloses Cloudflare Web Analytics (injected at the edge)', () => {
    const privacy = readFileSync(join(dist, 'privacy', 'index.html'), 'utf8');
    assert.match(privacy, /<h2[^>]*>Analytics<\/h2>/);
    assert.ok(privacy.includes('Cloudflare Web Analytics'));
    assert.ok(!privacy.includes('we do not run analytics'));
  });

  test('privacy policy: its sitemap lastmod is its "Last updated" day', () => {
    // A policy edit must move the lastmod, or search engines keep the old text indexed.
    const privacy = readFileSync(join(dist, 'privacy', 'index.html'), 'utf8');
    const shown = privacy.match(/Last updated (\d{1,2} [A-Z][a-z]+ \d{4})/)?.[1];
    assert.ok(shown, 'privacy page shows a Last updated date');
    const core = readFileSync(join(dist, 'sitemap-core.xml'), 'utf8');
    const lastmod = core.match(/<loc>[^<]*\/privacy\/<\/loc><lastmod>([^<]+)</)?.[1];
    assert.ok(lastmod, 'privacy page is in sitemap-core.xml');
    assert.equal(new Date(`${shown} UTC`).toISOString().slice(0, 10), lastmod.slice(0, 10));
    // "comments.The": text nodes once ran together in the rendered paragraphs.
    const text = [...privacy.matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>/g)]
      .map((m) => m[1].replace(/<[^>]+>/g, ''))
      .join(' ');
    assert.doesNotMatch(text, /[a-z]\.[A-Z]/);
  });

  test('batch data is never cached as immutable', () => {
    assert.match(headers, /\/data\/\*\s+Cache-Control: public, max-age=300, must-revalidate/);
  });
});

describe('hub "today" grids show only live stories', () => {
  test("every card in a hub's live grid has coverage from the last 48 h", () => {
    const batchAt = Date.parse(
      JSON.parse(readFileSync(new URL('../src/data/generated/batch-meta.json', import.meta.url)))
        .generatedAt,
    );
    // A card shows the last update (ongoing story) or the first detection (≤ 1 day before it).
    const limit = (48 + 24) * 3_600_000;
    const hubs = pages.filter((p) =>
      /^\/(category|region|country|topic)\/[^/]+\/([^/]+\/)?$/.test(p.path),
    );
    let checked = 0;
    for (const p of hubs) {
      for (const grid of p.html.split('data-live-grid').slice(1)) {
        const end = grid.search(/data-earlier-grid|<\/section>/);
        for (const [, iso] of grid.slice(0, end).matchAll(/<time datetime="([^"]+)"/g)) {
          checked++;
          assert.ok(batchAt - Date.parse(iso) <= limit, `${p.path}: card from ${iso}`);
        }
      }
    }
    assert.ok(checked > 100, `checked ${checked} cards`);
  });
});

describe('my countries radar (T4.1)', () => {
  test('static HTML is unchanged for crawlers: the radar is empty and hidden, pins are hidden', () => {
    const home = pages.find((p) => p.path === '/');
    assert.match(home.html, /<section id="radar"[^>]*\shidden/);
    assert.match(home.html, /<ol[^>]*data-radar-list[^>]*><\/ol>/, 'no rows pre-rendered');
    const hub = pages.find((p) => p.path === '/country/indonesia/');
    assert.match(hub.html, /<button[^>]*\shidden[^>]*data-pin="ID"/);
  });

  test('added JS stays under 3 KB gzipped, and the privacy page explains the storage', () => {
    const js = readdirSync(join(dist, '_astro')).filter((f) =>
      /^(radar|Radar\.astro|PinButton\.astro)[._].*\.js$/.test(f),
    );
    assert.ok(js.length >= 2, js.join());
    const inline = [
      ...pages.find((p) => p.path === '/').html.matchAll(/<script>([\s\S]*?)<\/script>/g),
    ]
      .map((m) => m[1])
      .find((js) => js.includes('ev-radar'));
    const bytes =
      js.reduce((n, f) => n + gzipSync(readFileSync(join(dist, '_astro', f))).length, 0) +
      gzipSync(inline).length;
    assert.ok(bytes <= 3072, `${bytes} bytes`);
    const privacy = pages.find((p) => p.path === '/privacy/');
    assert.match(privacy.html, /pin to your radar/);
  });
});

describe('named metrics (T4.2)', () => {
  test('one name per metric: no "Global Index" left, the index links to its /about/ anchor', () => {
    for (const p of pages) {
      assert.ok(!/Global Index/i.test(p.html), `${p.path} still says Global Index`);
    }
    const home = pages.find((p) => p.path === '/');
    assert.match(home.html, /href="\/about\/#attention-index"[^>]*>EarthViral Attention Index</);
  });

  test('/about/ has an anchor, formula and citation line for each metric', () => {
    const about = pages.find((p) => p.path === '/about/');
    for (const id of ['viral-activity-score', 'attention-index']) {
      assert.match(about.html, new RegExp(`id="${id}"`), id);
      assert.match(about.html, new RegExp(`data-cite="${id}"[^>]*>[\\s\\S]*?/about/#${id}`), id);
    }
    assert.match(about.html, /id="score"/, 'old #score links still land');
  });
});

describe('global category hubs: no single-country skew', () => {
  test('the first 12 cards hold at most two stories per country, unless the hub ran short', () => {
    const categoryHubs = pages.filter((p) => /^\/category\/[a-z-]+\/$/.test(p.path));
    assert.ok(categoryHubs.length >= 5);
    for (const p of categoryHubs) {
      const grid = p.html.slice(p.html.indexOf('>Trending '));
      const cards = [...grid.matchAll(/<article[\s\S]*?href="\/news\/([a-z]{2})\//g)]
        .map((m) => m[1])
        .slice(0, DIVERSE_TOP);
      const per = {};
      for (const c of cards) per[c] = (per[c] ?? 0) + 1;
      const over = Object.values(per).reduce((n, k) => n + Math.max(0, k - MAX_PER_COUNTRY), 0);
      if (over === 0) continue;
      // Too few countries with stories left (one card per event, labelled foreign stories give
      // way) to fill 12 within the cap: the list is filled by score, and each card past the cap
      // must be one of those. Ruling by distinct countries alone failed a Christmas batch whose
      // 7 countries could fill only 11 places. The earlier stories filling a short live list
      // count too (hubOrder).
      const slug = p.path.split('/')[2];
      const short = hubOrder(
        allStories.filter((c) => c.categorySlug === slug),
        allStories,
        batchMeta.generatedAt,
      ).relaxed.size;
      assert.ok(over <= short, `${p.path}: ${over} card(s) past the country cap, ${short} short`);
    }
  });
});

describe('monthly reports (T3.3)', () => {
  const reportPages = pages.filter((p) => /^\/reports\/\d{4}-\d{2}\/$/.test(p.path));
  const sitemap = existsSync(join(dist, 'sitemap-core.xml'))
    ? readFileSync(join(dist, 'sitemap-core.xml'), 'utf8')
    : '';

  test('each report: 5+ charts with table views, CSV, methodology, in the sitemap', () => {
    for (const p of reportPages) {
      const charts = [...p.html.matchAll(/<figure[^>]*data-chart/g)].length;
      assert.ok(charts >= 5, `${p.path}: ${charts} charts`);
      assert.equal([...p.html.matchAll(/<summary[^>]*>Table<\/summary>/g)].length, charts, p.path);
      assert.ok(p.html.includes('id="methodology"'), `${p.path}: no methodology`);
      const csvHref = p.html.match(/href="([^"]+\.csv)"[^>]*data-report-csv/)[1];
      const csv = readFileSync(join(dist, csvHref), 'utf8').trim().split('\n');
      assert.match(csv[0], /^country_code,country,region,stories,/);
      const rows = p.html
        .slice(p.html.indexOf('data-countries-table'))
        .match(/<tbody>([\s\S]*?)<\/tbody>/)[1];
      assert.equal(
        csv.length - 1,
        [...rows.matchAll(/<tr/g)].length,
        `${p.path}: CSV rows vs table`,
      );
      if (!STAGING) assert.ok(sitemap.includes(`${ORIGIN}${p.path}<`), `${p.path} not in sitemap`);
      assert.ok(!/\[WRITE/.test(p.html), `${p.path}: unwritten prompt`);
    }
  });

  test('the reports index lists every report and is noindex while empty', () => {
    const index = pages.find((p) => p.path === '/reports/');
    assert.ok(index, 'no /reports/ page');
    assert.equal(isNoindex(index.html), reportPages.length === 0);
    for (const p of reportPages) assert.ok(index.html.includes(`href="${p.path}"`), p.path);
  });
});

describe('country hub top (T3.2)', () => {
  const countryHubs = pages.filter((p) => /^\/country\/[a-z-]+\/$/.test(p.path));
  const withTop = countryHubs.filter((p) => p.html.includes('data-top-now'));
  const storyPaths = new Set(stories.map((p) => p.path));
  const block = (html) =>
    html.slice(
      html.indexOf('data-top-now'),
      html.indexOf('</section>', html.indexOf('data-top-now')),
    );

  test('hubs with live stories lead with Top 5 right now, before every other section', () => {
    // How many hubs have a live story depends on the news (36 of 41 on 25 Dec); a quiet holiday
    // must not block a batch, so only require that the block renders at all.
    assert.ok(withTop.length > 0, `no hub shows Top 5 (${countryHubs.length} hubs)`);
    for (const p of withTop) {
      const at = p.html.indexOf('data-top-now');
      const firstSection = p.html.indexOf('<section', p.html.indexOf('data-pagefind-body'));
      assert.ok(firstSection < at && at - firstSection < 80, `${p.path}: Top 5 is not first`);
    }
  });

  test('Top 5: at most five live stories, highest score first, not repeated below', () => {
    for (const p of withTop) {
      const b = block(p.html);
      const items = [...b.matchAll(/<li[\s\S]*?<\/li>/g)].map((m) => m[0]);
      assert.ok(items.length >= 1 && items.length <= 5, p.path);
      const scores = items.map((li) => Number(li.match(/score (\d+)/)[1]));
      assert.deepEqual(
        scores,
        [...scores].sort((x, y) => y - x),
        `${p.path}: not ranked`,
      );
      const g = p.html.indexOf('>More trending in ');
      const grid = g < 0 ? '' : p.html.slice(g, p.html.indexOf('</section>', g));
      for (const li of items) {
        const href = attr(li.match(/<a [^>]*>/)[0], 'href');
        assert.ok(storyPaths.has(href), `${p.path}: ${href} is not a story page`);
        assert.ok(!grid.includes(`href="${href}"`), `${p.path}: ${href} repeated in the grid`);
      }
    }
  });

  test('intro, cross-border line and freshness come from the data', () => {
    for (const p of withTop) {
      const b = block(p.html);
      assert.match(
        b,
        /data-hub-intro>\s*(\d+ new stor(y|ies)|No new stories) surfaced in /,
        p.path,
      );
      assert.match(b, new RegExp(`<time datetime="${batchMeta.generatedAt}"[^>]*data-hub-updated`));
      const graph = p.html.match(/"@type":"CollectionPage"[^}]*/)[0];
      assert.ok(graph.includes(`"dateModified":"${batchMeta.generatedAt}"`), p.path);
      const crossed = b.match(/data-crossed>([\s\S]*?)<\/p>/)?.[1];
      for (const m of crossed?.matchAll(/href="([^"]+)"/g) ?? [])
        assert.ok(storyPaths.has(m[1]), `${p.path}: crossed link ${m[1]}`);
      // In running text a link must not rely on colour alone (axe link-in-text-block): QA
      // only visits a few hubs, so check every hub that has the line.
      for (const m of crossed?.matchAll(/<a\b[^>]*>/g) ?? [])
        assert.match(
          m[0],
          /class="(?:[^"]*\s)?underline[\s"]/,
          `${p.path}: crossed link not underlined`,
        );
    }
    assert.ok(
      withTop.some((p) => p.html.includes('data-crossed')),
      'no hub has a cross-border line',
    );
  });
});

describe('outlet counts (editorial accuracy E1)', () => {
  test('every card shows the outlet count of the story page it links to', () => {
    const onPage = new Map();
    for (const p of stories) {
      const n = p.html.match(/<section[^>]*data-outlets="(\d+)"/)?.[1];
      if (n) onPage.set(p.path, Number(n));
    }
    assert.ok(onPage.size > 100, `story pages with a count: ${onPage.size}`);
    let checked = 0;
    for (const p of pages)
      for (const m of p.html.matchAll(
        /<(article|li)\b[^>]*data-outlets="(\d+)"[^>]*>([\s\S]*?)<\/\1>/g,
      )) {
        const path = m[3].match(/href="(\/news\/[a-z]{2}\/[^"#?]+\/)"/)?.[1];
        if (!path || !onPage.has(path)) continue;
        checked++;
        assert.equal(Number(m[2]), onPage.get(path), `${p.path} → ${path}`);
      }
    assert.ok(checked > 500, `cards checked: ${checked}`);
  });
});

describe('newsletter sign-up', () => {
  const page = (path) => pages.find((p) => p.path === path)?.html ?? '';
  const boxes = (html) => [...html.matchAll(/data-newsletter="([^"]+)"/g)].map((m) => m[1]);
  // /newsletter/ is noindex until a provider is configured (src/lib/site.ts).
  const enabled = !/<meta name="robots" content="noindex/.test(page('/newsletter/'));
  const story = stories[0]?.path;
  const country = pages.find((p) => /^\/country\/[^/]+\/$/.test(p.path))?.path;
  const digest = pages.find((p) => /^\/digest\/\d{4}-\d{2}-\d{2}\/$/.test(p.path))?.path;

  test('one sign-up box on the homepage, story, country hub and digest pages (when enabled)', () => {
    for (const [path, id] of [
      ['/', 'newsletter-home'],
      [story, 'newsletter-story'],
      [country, 'newsletter-country'],
      [digest, 'newsletter-digest'],
    ]) {
      if (!path) continue;
      assert.deepEqual(boxes(page(path)), enabled ? [id] : [], path);
    }
  });

  test('forms post to the provider with no script; the privacy page names it', () => {
    if (!enabled) return;
    const forms = [...page('/').matchAll(/<form class="nl-form"[^>]*>/g)].map((m) => m[0]);
    assert.equal(forms.length, 1);
    assert.match(forms[0], /action="https:\/\/[^"]+" method="post" target="_blank"/);
    assert.doesNotMatch(page('/'), /<script[^>]+src="https:\/\/[^"]*(kit|convertkit)\.com/);
    const host = new URL(forms[0].match(/action="([^"]+)"/)[1]).hostname;
    if (/(^|\.)kit\.com$/.test(host))
      assert.match(page('/privacy/'), /href="https:\/\/kit\.com\/privacy"/);
  });

  test('the privacy policy discloses the sign-up forms and where they appear (when enabled)', () => {
    const privacy = page('/privacy/');
    if (!enabled) {
      assert.match(privacy, /no sign-up forms/);
      return;
    }
    assert.doesNotMatch(privacy, /no sign-up forms/);
    assert.match(privacy, /<h2[^>]*>Newsletter<\/h2>/);
    for (const where of ['homepage', 'story', 'country', 'digest', 'weekly analysis'])
      assert.ok(privacy.includes(where), `privacy page names ${where} sign-up forms`);
    assert.match(privacy, /IP address and browser/);
  });
});

describe('how the world covers it', () => {
  const blocks = pages
    .map((p) => {
      const i = p.html.indexOf('>How the world covers it<');
      if (i < 0) return undefined;
      const start = p.html.lastIndexOf('<section', i);
      return { path: p.path, html: p.html.slice(start, p.html.indexOf('</section>', i) + 10) };
    })
    .filter(Boolean);

  test('rows for at least three countries, one of them the page, under 8 KB', () => {
    for (const b of blocks) {
      const rows = b.html.match(/<li\b/g) ?? [];
      assert.ok(rows.length >= 3, `${b.path}: ${rows.length} rows`);
      assert.equal((b.html.match(/aria-current="page"/g) ?? []).length, 1, b.path);
      assert.ok(Buffer.byteLength(b.html) < 8 * 1024, `${b.path}: block too large`);
    }
  });

  test('foreign stories (T2.4): labelled, kept out of their country trending grid', () => {
    const byPath = new Map(pages.map((p) => [p.path, p]));
    const labelled = new Set(
      readdirSync(clustersDir).flatMap((d) =>
        readdirSync(join(clustersDir, d))
          .map((f) => JSON.parse(readFileSync(join(clustersDir, d, f), 'utf8')))
          .filter((c) => c.aboutCountry)
          .map((c) => c.canonicalPath),
      ),
    );
    let shown = 0;
    for (const p of pages.filter((x) => x.path.startsWith('/news/'))) {
      const m = p.html.match(/data-foreign[^>]*>\s*<span[^>]*>([^<]+)\.<\/span>/);
      assert.equal(!!m, labelled.has(p.path), `${p.path}: label vs stored aboutCountry`);
      if (!m) continue;
      shown++;
      assert.match(
        m[1].replaceAll('&#39;', "'"),
        /^(News about [A-Z][\w .'-]+|International news), from .+'s outlets$/,
        p.path,
      );
      // The subject comes first, then whose outlets carried it (never the outlets' flag alone).
      const header = p.html.slice(p.html.indexOf('data-pagefind-body'), p.html.indexOf('<h1'));
      assert.ok(
        header.indexOf('data-foreign-badge') > -1 &&
          header.indexOf('data-foreign-badge') < header.indexOf('href="/country/'),
        `${p.path}: subject badge before the outlets' country`,
      );
      assert.match(header, /(?:'|&#39;)s outlets\s*<\/a>/, `${p.path}: outlets' country link`);
      const slug = p.html.match(/href="\/country\/([a-z-]+)\/" class="text-ink-muted/)[1];
      const hub = byPath.get(`/country/${slug}/`).html;
      const grid = hub.slice(hub.indexOf('data-top-now'), hub.indexOf('data-watching-abroad'));
      assert.ok(hub.includes('data-watching-abroad'), `${slug}: no abroad strip`);
      assert.ok(!grid.includes(`href="${p.path}"`), `${p.path} in its country's trending grid`);
    }
    assert.equal(shown, labelled.size);
    // Cards: the same order wherever a labelled story is listed.
    let cards = 0;
    for (const p of pages)
      for (const m of p.html.matchAll(/<article[^>]*data-outlets[\s\S]*?<\/article>/g)) {
        const card = m[0];
        if (!card.includes('data-foreign')) continue;
        cards++;
        assert.ok(
          card.indexOf('data-foreign') < card.indexOf('data-via'),
          `${p.path}: card subject before "via"`,
        );
      }
    assert.ok(labelled.size === 0 || cards > 0, 'labelled stories appear on cards');
  });

  test('framing notes: labelled as AI, at least two per block, descriptive only', () => {
    for (const b of blocks) {
      const notes = [...b.html.matchAll(/data-fn[^>]*>([\s\S]*?)<\/p>/g)].map((m) => m[1].trim());
      if (!notes.length) continue;
      assert.match(b.html, /AI-assisted comparison of headlines/, b.path);
      assert.ok(notes.length >= 2, `${b.path}: ${notes.length} note`);
      for (const note of notes) {
        assert.match(note, /^Headlines\b/, `${b.path}: ${note}`);
        assert.doesNotMatch(note, /\b(bias|propaganda|downplay|ignor)/i, `${b.path}: ${note}`);
      }
    }
  });

  test('quotes no headline-only (restricted) publisher', () => {
    const quoted = blocks.flatMap((b) =>
      [...b.html.matchAll(/href="(https?:[^"]+)"/g)].map((m) => m[1]),
    );
    const restricted = (existsSync(clustersDir) ? walk(clustersDir) : [])
      .filter((f) => f.endsWith('.json'))
      .flatMap((f) => JSON.parse(readFileSync(f, 'utf8')).sources)
      .filter((s) => isRestricted(s.publisherDomain))
      .map((s) => s.articleUrl.replace(/&/g, '&amp;'));
    for (const url of quoted) assert.ok(!restricted.includes(url), `quoted: ${url}`);
  });
});

describe('sources', () => {
  test('every story cites only our feeds and vetted outlets', () => {
    const unvetted = allStories.flatMap((c) =>
      c.sources
        .filter((s) => !isVettedOutlet(s.publisherDomain))
        .map((s) => `${c.canonicalPath} ${s.publisherDomain}`),
    );
    assert.deepEqual(unvetted, []);
  });
});

describe('global blindspots', () => {
  const blocks = pages
    .map((p) => {
      const i = p.html.indexOf('data-blindspots');
      return i < 0
        ? undefined
        : { path: p.path, html: p.html.slice(i, p.html.indexOf('</section>', i)) };
    })
    .filter(Boolean);

  test('every block states the data-only claim, without "Western media" wording', () => {
    for (const b of blocks) {
      assert.match(
        b.html,
        /no matching story among the US and UK stories EarthViral tracks/,
        b.path,
      );
      assert.doesNotMatch(
        b.html.replace(/<a [^>]*>[\s\S]*?<\/a>/g, ''),
        /western|ignored/i,
        b.path,
      );
    }
  });

  test('no listed story cites a US or UK outlet among its own sources', () => {
    const byPath = new Map(allStories.map((c) => [c.canonicalPath, c]));
    for (const b of blocks)
      for (const [, path] of b.html.matchAll(/href="(\/news\/[^"]+)"/g)) {
        const story = byPath.get(path);
        if (!story) continue;
        const cited = story.sources.filter((s) => isReferenceOutlet(s.publisherDomain));
        assert.deepEqual(
          cited.map((s) => s.publisherDomain),
          [],
          `${b.path} lists ${path} as a blindspot`,
        );
      }
  });

  test('the homepage strip, when shown, lists 2 or 3 stories from different countries', () => {
    const home = blocks.find((b) => b.path === '/');
    if (!home) return;
    const flags = [...home.html.matchAll(/<li\b/g)].length;
    assert.ok(flags >= 2 && flags <= 3, `${flags} stories`);
  });
});

describe('daily digest', () => {
  const file = new URL('../src/data/generated/digest-summaries.json', import.meta.url);
  const summaries = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : [];
  const decodeHtml = (s) =>
    s
      .replace(/&#39;|&apos;/g, "'")
      .replace(/&quot;/g, '"')
      .replace(/&amp;/g, '&');

  test('a stored AI summary is shown on its day page, and only there', () => {
    const byDay = new Map(summaries.map((s) => [s.day, s.summary]));
    for (const page of pages.filter((p) => /^\/digest\/\d{4}-\d{2}-\d{2}\/$/.test(p.path))) {
      const summary = byDay.get(page.path.slice(8, 18));
      const html = decodeHtml(page.html);
      assert.equal(html.includes('The day in brief'), Boolean(summary), page.path);
      if (summary) assert.ok(html.includes(summary), `${page.path} summary text`);
    }
  });
});

describe('coverage timeline', () => {
  test('a story whose first report is no longer listed never names a "first" outlet', () => {
    const truncated = stories.filter((p) =>
      p.html.includes('The earliest report still listed for this story was published on'),
    );
    // Rare since stories are dated by their earliest listed report (withListedFirstDetected).
    for (const p of truncated) {
      assert.doesNotMatch(p.html, /First reported by|was the first outlet to report/, p.path);
      assert.match(p.html, /Covered since/, p.path);
    }
  });

  test('"Covered since" is the date of the earliest report on the coverage timeline', () => {
    for (const p of stories) {
      const since = p.html.match(/Covered since<\/dt>\s*<dd[^>]*>([^<]+)</);
      if (!since) continue;
      const section = p.html.match(/<section[^>]*data-sources=[\s\S]*?<\/section>/)?.[0] ?? '';
      const times = [...section.matchAll(/<time datetime="([^"]+)"/g)].map((m) => m[1]).sort();
      assert.ok(times.length > 0, `${p.path} lists no dated sources`);
      assert.equal(since[1].trim(), formatDate(times[0]), p.path);
    }
  });

  test('"First detected" and datePublished are the earliest report on the coverage timeline', () => {
    let checked = 0;
    for (const p of stories) {
      const detected = p.html.match(/First detected\s*<time datetime="([^"]+)"/)?.[1];
      if (!detected) continue;
      const section = p.html.match(/<section[^>]*data-sources=[\s\S]*?<\/section>/)?.[0] ?? '';
      const times = [...section.matchAll(/<time datetime="([^"]+)"/g)].map((m) => Date.parse(m[1]));
      assert.ok(times.length > 0, `${p.path} lists no dated sources`);
      assert.equal(Date.parse(detected), Math.min(...times), p.path);
      const published = p.html.match(/"datePublished":"([^"]+)"/)?.[1];
      if (published)
        assert.equal(Date.parse(published), Date.parse(detected), `${p.path} datePublished`);
      checked++;
    }
    assert.ok(checked > 0, 'story pages show "First detected"');
  });

  test('long source lists show 8 sources and keep the rest in a closed native <details>', () => {
    let collapsed = 0;
    for (const page of stories) {
      const section = page.html.match(/<section[^>]*data-sources="(\d+)"[\s\S]*?<\/section>/);
      if (!section) continue;
      const total = Number(section[1]);
      const links = (section[0].match(/<a\b[^>]*target="_blank"/g) ?? []).length;
      assert.equal(links, total, `every source is linked in the HTML on ${page.path}`);
      const details = section[0].match(/<details\b[^>]*data-sources-more[^>]*>/)?.[0];
      if (total > 9) {
        collapsed++;
        assert.ok(details, `${page.path}: ${total} sources need a "Show more"`);
        assert.doesNotMatch(details, /\sopen\b/, 'closed on first paint');
        const visible = section[0].slice(0, section[0].indexOf('<details'));
        assert.equal((visible.match(/<li\b/g) ?? []).length, 8);
        assert.match(section[0], new RegExp(`Show ${total - 8} more sources`));
      } else {
        assert.equal(details, undefined, `${page.path}: short lists are shown whole`);
      }
    }
    assert.ok(collapsed > 0, 'some story has a long source list');
  });
});

describe('weekly analysis', () => {
  const index = pages.find((p) => p.path === '/weekly/');
  const articles = pages.filter((p) => /^\/weekly\/[^/]+\/$/.test(p.path));

  test('the index is built, and noindex until an article is published', () => {
    assert.ok(index, '/weekly/');
    // Staging: every page is noindex (see 'staging: every page is noindex, nofollow').
    assert.equal(isNoindex(index.html), STAGING || articles.length === 0);
    for (const a of articles) assert.match(index.html, new RegExp(`href="${a.path}"`));
  });

  test('articles have an Article by EarthViral, a dated byline and no leftover prompts', () => {
    for (const a of articles) {
      const article = jsonLd(a.html)
        .flatMap((d) => d['@graph'])
        .find((n) => n['@type'] === 'Article');
      assert.ok(article, `Article JSON-LD on ${a.path}`);
      assert.equal(article.author['@type'], 'Organization');
      assert.match(a.html, /<time datetime="\d{4}-\d{2}-\d{2}"/);
      assert.doesNotMatch(a.html, /\[WRITE/);
    }
  });

  test('the footer links the weekly index only once an article is published', () => {
    const home = pages.find((p) => p.path === '/');
    assert.equal(home.html.includes('href="/weekly/"'), articles.length > 0);
  });
});

describe('crawl paths', () => {
  test('every story is linked from its country archive (home → country → archive → story)', () => {
    const linked = new Set();
    for (const page of pages.filter((p) => /^\/country\/[^/]+\/archive\/(\d+\/)?$/.test(p.path))) {
      for (const [, href] of page.html.matchAll(/<a\b[^>]*href="(\/news\/[^"]+)"/g))
        linked.add(href);
    }
    const missing = stories.filter((p) => !linked.has(p.path)).map((p) => p.path);
    assert.deepEqual(missing.slice(0, 5), [], `${missing.length} stories missing from archives`);
  });

  test('every country hub links each of its archive pages, and home links every country hub', () => {
    const home = pages.find((p) => p.path === '/').html;
    for (const page of pages.filter((p) => /^\/country\/[^/]+\/archive\/(\d+\/)?$/.test(p.path))) {
      const hub = page.path.replace(/archive\/(\d+\/)?$/, '');
      assert.ok(home.includes(`href="${hub}"`), `home does not link ${hub}`);
      const hubHtml = pages.find((p) => p.path === hub)?.html ?? '';
      assert.ok(hubHtml.includes(`href="${page.path}"`), `${hub} does not link ${page.path}`);
    }
  });

  test('story cards describe what happened: the AI summary under the title', () => {
    const home = pages.find((p) => p.path === '/').html;
    const cards = [...home.matchAll(/<article\b[^>]*data-category[\s\S]*?<\/article>/g)].map(
      (m) => m[0],
    );
    assert.ok(cards.length > 12);
    const withSpread = cards.filter((c) =>
      /First reported by|Reported by [^<]*; no other outlet/.test(c),
    );
    assert.deepEqual(
      withSpread.length,
      0,
      'the homepage shows only AI-written stories, so no card needs the spread fallback',
    );
    // The feature card (first) summarises with its key points plus its coverage panel, not the
    // snippet, so nothing repeats.
    const feature = cards[0];
    assert.match(feature, /data-feature/);
    assert.match(feature, /Key points[\s\S]*<ul\b/);
    assert.match(feature, /aria-label="How this story spread"/);
    assert.match(feature, /role="meter"[^>]*aria-valuenow="\d+"/);
    assert.doesNotMatch(feature, /line-clamp-3/);
    const snippet = (c) => c.match(/<p class="[^"]*line-clamp-3[^"]*">([\s\S]*?)<\/p>/)?.[1];
    assert.ok(cards.slice(1).every(snippet), 'every other card has its summary');
  });

  test('the homepage lists only AI-written stories (no untranslated fallback headlines)', () => {
    const home = pages.find((p) => p.path === '/').html;
    const fallback = stories.filter((p) =>
      p.html.includes('This summary was generated without an AI model'),
    );
    for (const page of fallback)
      assert.ok(!home.includes(`href="${page.path}"`), `home links fallback story ${page.path}`);
  });

  test('"Show more" only collapses Latest on phones: every card stays in the HTML', () => {
    const home = pages.find((p) => p.path === '/').html;
    const list = home.match(/<div[^>]*data-latest-list[^>]*>([\s\S]*?)<\/section>/)?.[1] ?? '';
    const cards = (list.match(/<article\b/g) ?? []).length;
    assert.ok(cards > 12, `Latest renders ${cards} cards in the HTML`);
    // The button ships hidden and the list uncollapsed; the script sets both up after load,
    // so without JavaScript every card is visible.
    assert.match(home, /<button[^>]*data-latest-more[^>]*hidden/);
    assert.doesNotMatch(home, /data-latest-list[^>]*data-collapsed/);
  });

  test('"Rising Now": the telemetry count matches the homepage list, labels need 2+ outlets', () => {
    const home = pages.find((p) => p.path === '/').html;
    // The site computes both from one list (getRisingNow): one story per event, so the count
    // can be below the batch's raw totals.risingStories.
    const section = home.match(/<section id="rising"[\s\S]*?<\/section>/)?.[0] ?? '';
    const count = (section.match(/<li\b/g) ?? []).length;
    assert.ok(count <= (batchMeta.totals.risingStories ?? 0), 'never more than the batch found');
    const bar = home.match(/data-rising-count[^>]*>([\s\S]*?)<\/a>/)?.[1];
    if (count > 0) {
      assert.equal(bar?.replace(/<[^>]+>|↑/g, '').trim(), String(count), 'telemetry count');
      assert.match(home, /<a[^>]*href="\/#rising"/);
    } else assert.equal(bar, undefined, 'no "Rising Now" item without rising stories');
    for (const page of pages)
      for (const [, n] of page.html.matchAll(/data-rising[^>]*>[\s\S]*?(\d+) outlets since/g))
        assert.ok(Number(n) >= 2, `${page.path}: rising label with ${n} outlets`);
  });

  test('the homepage stays light: a capped story list, not the whole archive', () => {
    const home = pages.find((p) => p.path === '/').html;
    const cards = (home.match(/<article\b[^>]*data-category=/g) ?? []).length;
    assert.ok(cards <= 60, `homepage renders ${cards} story cards`);
    assert.ok(home.length < 400_000, `homepage HTML is ${Math.round(home.length / 1024)} KB`);
  });
});

describe('header edition (geo)', () => {
  const countries = JSON.parse(
    readFileSync(new URL('../src/data/generated/countries-master.json', import.meta.url), 'utf8'),
  );

  test('the HTML is the same for every visitor: Indonesia, with the picker hidden', () => {
    for (const { path, html } of pages) {
      const link = html.match(/<a\b[^>]*\bdata-edition\b[^>]*>/)?.[0];
      assert.ok(link, `${path}: no edition link`);
      assert.equal(attr(link, 'href'), '/country/indonesia/', path);
      assert.equal(attr(link, 'data-current'), 'ID', path);
      assert.match(html, /<button\b[^>]*\bhidden\b[^>]*\bdata-edition-toggle\b/, path);
      // The menu is built in the browser: no per-country links are added to the HTML.
      assert.match(html, /<ul\b[^>]*data-edition-list[^>]*><\/ul>/, path);
    }
  });

  test('every tracked country with a hub page is an edition', () => {
    const html = pages.find((p) => p.path === '/').html;
    const link = html.match(/<a\b[^>]*\bdata-edition\b[^>]*>/)[0];
    const editions = JSON.parse(attr(link, 'data-editions').replaceAll('&quot;', '"'));
    assert.equal(Object.keys(editions).length, countries.length);
    for (const c of countries) {
      assert.deepEqual(editions[c.code], [c.slug, c.name], c.code);
      assert.ok(existsSync(fileForPath(`/country/${c.slug}/`)), `missing hub for ${c.code}`);
    }
  });

  // Production only: staging disallows everything (see 'robots.txt matches the data mode').
  test(
    'robots.txt keeps crawlers off /api/ and /pagefind/ and nothing else',
    { skip: STAGING },
    () => {
      if (isSeed) return;
      const robots = readFileSync(join(dist, 'robots.txt'), 'utf8');
      assert.deepEqual(
        robots.split('\n').filter((l) => /^(Allow|Disallow):/.test(l)),
        ['Allow: /', 'Disallow: /api/', 'Disallow: /pagefind/'],
      );
    },
  );

  // Staging: every page is noindex (see 'staging: every page is noindex, nofollow').
  test(
    'country × category hubs with too few stories are noindex',
    { skip: isSeed || STAGING },
    () => {
      const dataDir = fileURLToPath(new URL('../src/data/generated/clusters', import.meta.url));
      const storyData = walk(dataDir)
        .filter((f) => f.endsWith('.json'))
        .map((f) => JSON.parse(readFileSync(f, 'utf8')));
      for (const page of hubs) {
        const m = /^\/country\/([a-z-]+)\/([a-z-]+)\/$/.exec(page.path);
        if (!m || m[2] === 'archive') continue;
        const cards = storyData.filter((c) => c.countrySlug === m[1] && c.categorySlug === m[2]);
        assert.equal(
          isNoindex(page.html),
          cards.length < 3,
          `${page.path} (${cards.length} stories)`,
        );
      }
    },
  );

  test('no static file is served under /api/ (it belongs to the Pages Function)', () => {
    assert.ok(!existsSync(join(dist, 'api')));
  });
});

describe('content honesty', () => {
  // Site copy only: the static pages, the homepage minus its story cards, and the site-wide
  // header and footer. Stories are AI summaries of real news and can legitimately say
  // "new testimonials emerged" or "2 million users", so story text is out of scope.
  const SITE_PAGES = new Set([
    '/',
    '/about/',
    '/contact/',
    '/privacy/',
    '/terms/',
    '/search/',
    '/404/',
  ]);
  const toText = (html) =>
    html
      .replace(/<(script|style)\b[\s\S]*?<\/\1>/g, ' ') // code isn't copy (and its `<` breaks tag stripping)
      .replace(/<article\b[^>]*\bdata-category=[\s\S]*?<\/article>/g, ' ') // story cards (NewsCard)
      .replace(/<[^>]+>/g, ' ');
  const chrome = new Set(
    pages.flatMap((p) =>
      [
        p.html.match(/<header class="glass[\s\S]*?<\/header>/)?.[0],
        p.html.match(/<footer class="mt-24[\s\S]*?<\/footer>/)?.[0],
      ].filter(Boolean),
    ),
  );
  const text = [...pages.filter((p) => SITE_PAGES.has(p.path)).map((p) => p.html), ...chrome]
    .map(toText)
    .join(' ');

  test('the site copy check covers the static pages and the shared chrome', () => {
    assert.equal(pages.filter((p) => SITE_PAGES.has(p.path)).length, SITE_PAGES.size);
    assert.ok(chrome.size >= 2, 'site header/footer not found');
    assert.match(text, /Methodology/);
    assert.doesNotMatch(text, /GEO_KEY/); // scripts are excluded
  });

  test('no page shows a replacement character (U+FFFD) from a mis-decoded feed', () => {
    // Folha titles stored before the feed charset fix rendered as "ser\uFFFDo" for "serão".
    const broken = pages.filter((p) => p.html.includes('\uFFFD')).map((p) => p.path);
    assert.deepEqual(broken.slice(0, 5), [], `${broken.length} page(s) contain U+FFFD`);
  });

  test('no placeholder or fake-proof copy', () => {
    for (const phrase of [
      /coming soon/i,
      /lorem ipsum/i,
      /trusted by/i,
      /\d[\d,.]*\+?\s+(users|readers|subscribers)/i,
      /testimonial/i,
      /\bTODO\b/,
    ]) {
      assert.doesNotMatch(text, phrase);
    }
  });

  test(
    'real builds ship the hidden "data delayed" note (revealed client-side)',
    { skip: isSeed },
    () => {
      const home = pages.find((p) => p.path === '/');
      assert.match(home.html, /<div[^>]*data-stale-note[^>]*hidden/);
      assert.match(home.html, /data-stale-after-hours="\d+"/);
    },
  );

  test('real builds contain no sample stories', { skip: isSeed }, () => {
    assert.doesNotMatch(text, /\[Sample\]|Sample story:/);
  });
});
