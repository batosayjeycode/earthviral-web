/**
 * Which outlets may appear as a story's source.
 *
 * Our own feeds (rssSources.ts) are curated one by one. GDELT, the supplementary source,
 * returns whatever it indexed for a country: in December 2026 that put iHeart local radio
 * sites, Breitbart, ZeroHedge, the New York Post and TMZ on story pages, and three stories
 * stood on iHeart sites alone. So an outlet outside our feeds counts only when it is listed
 * here: established national newsrooms and wires in the countries GDELT is queried for, plus
 * former feeds that were dropped for robots.txt AI opt-outs, not for reliability.
 *
 * Left out on purpose: tabloids, hyperpartisan and conspiracy sites, aggregators, local radio
 * networks, investing-tip sites. Add an outlet here only after reviewing it; a subdomain of a
 * listed domain counts (news.republika.co.id, berita.liputan6.com).
 */
import { RSS_SOURCES } from './rssSources.ts';

export const VETTED_OUTLETS: ReadonlySet<string> = new Set([
  // International wires and desks
  'apnews.com',
  'reuters.com',
  'afp.com',
  'bbc.com',
  'bbc.co.uk',
  'theguardian.com',
  'aljazeera.com',
  'france24.com',
  'dw.com',
  'euronews.com',
  'bloomberg.com',
  // Former feeds (dropped for AI opt-outs, still reputable)
  'cbsnews.com',
  'republika.co.id',
  'nation.africa',
  'malaymail.com',
  'tempo.co',
  // Indonesia
  'kompas.com',
  'detik.com',
  'cnnindonesia.com',
  'antaranews.com',
  'liputan6.com',
  'kumparan.com',
  'jawapos.com',
  'sindonews.com',
  'merdeka.com',
  'viva.co.id',
  'metrotvnews.com',
  'koran-jakarta.com',
  'beritasatu.com',
  'bisnis.com',
  'kontan.co.id',
  'thejakartapost.com',
  'jakartaglobe.id',
  // United States
  'nytimes.com',
  'washingtonpost.com',
  'wsj.com',
  'cnn.com',
  'nbcnews.com',
  'abcnews.go.com',
  'foxnews.com',
  'npr.org',
  'pbs.org',
  'usatoday.com',
  'latimes.com',
  'axios.com',
  'politico.com',
  'thehill.com',
  // United Kingdom
  'ft.com',
  'economist.com',
  'telegraph.co.uk',
  'thetimes.co.uk',
  'independent.co.uk',
  'news.sky.com',
  'standard.co.uk',
  'itv.com',
  'channel4.com',
  // India
  'thehindu.com',
  'hindustantimes.com',
  'indianexpress.com',
  'timesofindia.indiatimes.com',
  'economictimes.indiatimes.com',
  'ndtv.com',
  'livemint.com',
  'moneycontrol.com',
  'jagran.com',
  'bhaskar.com',
  'aajtak.in',
  // Australia
  'abc.net.au',
  'smh.com.au',
  'theage.com.au',
  'brisbanetimes.com.au',
  'theaustralian.com.au',
  'sbs.com.au',
  'afr.com',
  // Malaysia
  'thestar.com.my',
  'nst.com.my',
  'malaysiakini.com',
  'freemalaysiatoday.com',
  'bernama.com',
  'thesun.my',
  'utusan.com.my',
  'astroawani.com',
  'bharian.com.my',
  'sinarharian.com.my',
  // Singapore
  'straitstimes.com',
  'channelnewsasia.com',
  'todayonline.com',
  'businesstimes.com.sg',
  // Japan
  'japantimes.co.jp',
  'asahi.com',
  'mainichi.jp',
  'yomiuri.co.jp',
  'nhk.or.jp',
  'kyodonews.net',
  'nikkei.com',
  // Kenya
  'standardmedia.co.ke',
]);

const FEED_DOMAINS = new Set(RSS_SOURCES.map((f) => f.publisherDomain));

/** A domain or one of its parent domains is in `set`. */
function listed(domain: string, set: ReadonlySet<string>): boolean {
  const parts = domain
    .toLowerCase()
    .replace(/^www\./, '')
    .split('.');
  for (let i = 0; i < parts.length - 1; i++) if (set.has(parts.slice(i).join('.'))) return true;
  return false;
}

/** One of our own feeds' publishers. */
export const isFeedOutlet = (domain: string) => listed(domain, FEED_DOMAINS);

/** May appear as a source: one of our feeds, or a vetted outlet (above). */
export const isVettedOutlet = (domain: string) =>
  isFeedOutlet(domain) || listed(domain, VETTED_OUTLETS);
