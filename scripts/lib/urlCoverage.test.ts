/** "No URL left behind" check: live sitemap URLs must still be served or redirected. */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { checkCoverage, parseRedirects, sitemapLocs } from './urlCoverage.ts';

describe('URL coverage', () => {
  const redirects = parseRedirects(
    '# Generated — do not edit.\n/news/it/old-meta/ /news/it/meta-fine/ 301\n\n/topic/stf/ /country/brazil/ 301\n',
  );
  const pages = new Set(['/', '/news/it/meta-fine/']);
  const exists = (p: string) => pages.has(p);

  it('accepts URLs that are still pages or redirect', () => {
    const r = checkCoverage(
      ['/', '/news/it/meta-fine/', '/news/it/old-meta/', '/topic/stf/'],
      exists,
      redirects,
    );
    assert.deepEqual(r, { checked: 4, missing: [], redirected: 2 });
  });

  it('reports a live URL the new build would 404', () => {
    const r = checkCoverage(['/', '/topic/knesset/'], exists, redirects);
    assert.deepEqual(r.missing, ['/topic/knesset/']);
  });

  it('reads sitemap and sitemap-index locations', () => {
    const xml =
      '<urlset><url><loc>https://earthviral.com/</loc></url><url><loc> https://earthviral.com/news/it/meta-fine/ </loc></url></urlset>';
    assert.deepEqual(sitemapLocs(xml), [
      'https://earthviral.com/',
      'https://earthviral.com/news/it/meta-fine/',
    ]);
  });
});
