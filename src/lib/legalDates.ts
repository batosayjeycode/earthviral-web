/**
 * When the legal and about pages last really changed: shown as "Last updated" on the page and
 * used as its sitemap lastmod, so search engines recrawl a policy when it changes. Bump the
 * matching date whenever you edit one of those pages.
 */
import { newsletterEnabled } from './site.ts';

/** /about/, /contact/ and /terms/. */
export const STATIC_PAGES_UPDATED = '2026-11-16T14:50:18Z';

/**
 * /privacy/: newsletter section, sign-up locations and the data Kit receives (20 Dec 2026);
 * without a newsletter, the last edit was the analytics disclosure (5 Dec 2026).
 */
export const PRIVACY_UPDATED = newsletterEnabled ? '2026-12-20' : '2026-12-05';

/** "20 December 2026" for a "2026-12-20" day. */
export const formatPolicyDate = (day: string) =>
  new Intl.DateTimeFormat('en-GB', {
    timeZone: 'UTC',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  }).format(new Date(`${day.slice(0, 10)}T00:00:00Z`));
