/**
 * The newsletter provider behind the configured sign-up endpoint (src/lib/site.ts), named on the
 * privacy page as the processor of subscribers' email addresses. Pure, so it is unit-tested.
 */
const PROVIDERS: Array<[RegExp, string, string]> = [
  [/(^|\.)(kit|convertkit)\.com$/, 'Kit', 'https://kit.com/privacy'],
  [/(^|\.)buttondown\.(email|com)$/, 'Buttondown', 'https://buttondown.com/legal/privacy'],
  [/(^|\.)beehiiv\.com$/, 'beehiiv', 'https://www.beehiiv.com/privacy'],
  [/(^|\.)substack\.com$/, 'Substack', 'https://substack.com/privacy'],
];

/** From the endpoint's host; an unknown host is named by host, without a policy link. */
export function newsletterProvider(
  endpoint: string | null | undefined,
): { name: string; privacyUrl: string | null } | null {
  if (!endpoint) return null;
  let host: string;
  try {
    host = new URL(endpoint).hostname;
  } catch {
    return null;
  }
  const known = PROVIDERS.find(([re]) => re.test(host));
  return known ? { name: known[1], privacyUrl: known[2] } : { name: host, privacyUrl: null };
}
