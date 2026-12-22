/**
 * Site-wide configuration. Deployment-specific values come from build-time environment
 * variables (GitHub Actions variables/secrets used by ci.yml, or `.env` locally):
 *
 *   PUBLIC_ADSENSE_CLIENT     "ca-pub-1234567890123456"  — the publisher id in ads.txt
 *   PUBLIC_ADSENSE_ENABLED    "true" — also load the AdSense script and ad slots (off by
 *                             default: AdSense rejected the site on 2026-12-13, PLAN.md D2)
 *   PUBLIC_ADSENSE_SLOT_STORY  ad unit id for story pages
 *   PUBLIC_ADSENSE_SLOT_HUB    ad unit id for hub pages
 *   PUBLIC_CONTACT_EMAIL      address shown on /contact/ and the legal pages
 *   PUBLIC_NEWSLETTER_FORM_ACTION  the newsletter provider's form endpoint (an HTML form POST,
 *                             e.g. Buttondown "…/embed-subscribe/<name>", Kit "…/forms/<id>/subscriptions")
 *   PUBLIC_NEWSLETTER_EMAIL_FIELD  the email field name the provider expects (default "email";
 *                             Kit uses "email_address")
 *   PUBLIC_NEWSLETTER_URL     or a hosted signup page to link to instead (Beehiiv, Substack)
 *   INDEXNOW_KEY              8–128 hex chars; publishes /{key}.txt for IndexNow
 *   SITE_ENV                  "staging" for the staging site; unset = production
 *
 * Anything unset is simply left out of the build (no empty ad boxes, no fake addresses).
 */
import { ENVIRONMENTS, resolveSiteEnvironment } from './environment.ts';

const env = import.meta.env;

const clean = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null);

/**
 * SITE_ENV=staging builds the protected staging site (staging.earthviral.com): every page
 * noindex, a visible STAGING banner, robots.txt disallows everything, and no ads or
 * IndexNow key — whatever the other variables say. See src/lib/environment.ts.
 */
const environment = resolveSiteEnvironment(env.SITE_ENV);
const isStaging = environment === 'staging';

export const SITE = {
  name: 'EarthViral',
  environment,
  isStaging,
  url: ENVIRONMENTS[environment].url,
  tagline: 'Global viral news intelligence, refreshed every 3 hours',
  /** Author entity used in NewsArticle structured data (plan §9.3). */
  desk: 'EarthViral Intelligence Desk',
  locale: 'en',
  contactEmail: clean(env.PUBLIC_CONTACT_EMAIL),
  adsense: {
    client: isStaging ? null : clean(env.PUBLIC_ADSENSE_CLIENT),
    /**
     * Whether pages load AdSense. ads.txt keeps authorising the publisher id either way, so a
     * later re-review starts from a verified site (PLAN.md D2).
     */
    serving:
      !isStaging &&
      Boolean(clean(env.PUBLIC_ADSENSE_CLIENT)) &&
      env.PUBLIC_ADSENSE_ENABLED === 'true',
    slots: { story: clean(env.PUBLIC_ADSENSE_SLOT_STORY), hub: clean(env.PUBLIC_ADSENSE_SLOT_HUB) },
  },
  indexNowKey: isStaging ? null : clean(env.INDEXNOW_KEY),
  /** The weekly newsletter; /newsletter/ and its sign-up boxes exist only once one is set. */
  newsletter: {
    formAction: clean(env.PUBLIC_NEWSLETTER_FORM_ACTION),
    emailField: clean(env.PUBLIC_NEWSLETTER_EMAIL_FIELD) ?? 'email',
    signupUrl: clean(env.PUBLIC_NEWSLETTER_URL),
  },
} as const;

/** Whether a newsletter provider is configured (a form endpoint or a hosted sign-up page). */
export const newsletterEnabled = Boolean(SITE.newsletter.formAction || SITE.newsletter.signupUrl);

export const absoluteUrl = (path: string) => new URL(path, SITE.url).href;

/** Longest `<title>` kept whole in search results (Google cuts at ~600 px, roughly 60–70 chars). */
export const MAX_TITLE = 70;

/**
 * `<title>` from candidate wordings, longest first: the first that fits within MAX_TITLE with
 * " | EarthViral" appended, else the shortest without the brand (Google shows the site name
 * next to results anyway). Keeps titles from being cut off mid-phrase.
 */
export function pageTitle(...variants: string[]): string {
  const brand = ` | ${SITE.name}`;
  const fit = variants.find((v) => v.length + brand.length <= MAX_TITLE);
  if (fit) return fit + brand;
  return variants.reduce((a, b) => (b.length < a.length ? b : a));
}
