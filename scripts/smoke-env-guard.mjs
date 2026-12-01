/**
 * Environment guards for smoke scripts.
 * No easy bypass for Production destructive flows.
 */

const PRODUCTION_HOSTS = new Set([
  'hk-property.vercel.app',
  'www.hk-property.vercel.app'
]);

export function normalizeUrl(raw) {
  const text = String(raw || '').trim();
  if (!text) return '';
  try {
    const u = new URL(text.includes('://') ? text : `https://${text}`);
    return u.origin;
  } catch {
    return '';
  }
}

export function hostnameOf(raw) {
  try {
    return new URL(normalizeUrl(raw)).hostname.toLowerCase();
  } catch {
    return '';
  }
}

export function isProductionUrl(raw) {
  const host = hostnameOf(raw);
  return PRODUCTION_HOSTS.has(host);
}

/**
 * Preview targets: non-production https host (e.g. *.vercel.app deployment)
 * or explicit localhost for local gateway tests.
 */
export function isPreviewUrl(raw) {
  const host = hostnameOf(raw);
  if (!host) return false;
  if (PRODUCTION_HOSTS.has(host)) return false;
  if (host === 'localhost' || host === '127.0.0.1') return true;
  if (host.endsWith('.vercel.app')) return true;
  return false;
}

/** Abort if URL is Production. Used by destructive / Preview-only scripts. */
export function assertNotProduction(raw, label = 'target') {
  const url = normalizeUrl(raw);
  if (!url) {
    console.error(`ABORT: ${label} URL is required.`);
    process.exit(2);
  }
  if (isProductionUrl(url)) {
    console.error(`ABORT: refusing destructive smoke against Production (${url}).`);
    console.error('Use scripts/phase3-prod-nondestructive-smoke.mjs for Production.');
    process.exit(2);
  }
}

/** Require a Preview-classified URL. */
export function assertPreviewOnly(raw) {
  const url = normalizeUrl(raw);
  assertNotProduction(url, 'Preview');
  if (!isPreviewUrl(url)) {
    console.error(`ABORT: URL is not recognized as Preview: ${url || '(empty)'}`);
    console.error('Set PREVIEW_URL to a Vercel Preview deployment origin.');
    process.exit(2);
  }
  return url;
}
