/**
 * Readable labels for the "signed-in devices" list. Deliberately rough: the
 * user agent only needs to be recognisable ("Chrome on Windows"), and the IP
 * address is shown masked, since the list is about spotting a stranger's
 * device, not locating anyone.
 */

const BROWSERS: [RegExp, string][] = [
  [/\bEdg(A|iOS)?\//, 'Edge'],
  [/\b(OPR|Opera)\//, 'Opera'],
  [/\bSamsungBrowser\//, 'Samsung Internet'],
  [/\b(Firefox|FxiOS)\//, 'Firefox'],
  [/\b(Chrome|CriOS)\//, 'Chrome'],
  [/\bVersion\/[\d.]+.*\bSafari\//, 'Safari'],
];

const SYSTEMS: [RegExp, string][] = [
  [/\biPhone\b/, 'iPhone'],
  [/\biPad\b/, 'iPad'],
  [/\bAndroid\b/, 'Android'],
  [/\bCrOS\b/, 'ChromeOS'],
  [/\bWindows NT\b/, 'Windows'],
  [/\bMac OS X\b/, 'macOS'],
  [/\bLinux\b/, 'Linux'],
];

/** "Chrome on Windows", "Safari on iPhone", or "Unknown device". */
export function describeDevice(userAgent: string | null | undefined): string {
  if (!userAgent) return 'Unknown device';
  const browser = BROWSERS.find(([re]) => re.test(userAgent))?.[1];
  const system = SYSTEMS.find(([re]) => re.test(userAgent))?.[1];
  if (browser && system) return `${browser} on ${system}`;
  return browser ?? system ?? 'Unknown device';
}

/** "203.0.113.•" for IPv4, the first three groups for IPv6, null if unknown. */
export function maskIp(ip: string | null | undefined): string | null {
  if (!ip) return null;
  const v4 = ip.replace(/^::ffff:/i, '');
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(v4)) {
    return `${v4.split('.').slice(0, 3).join('.')}.•`;
  }
  if (ip.includes(':')) {
    // Only the groups before a "::" are in place, so "::1" or "fe80::1"
    // must not show "1:…" as if 1 were the first group.
    const head = ip.split('::')[0].split(':').filter(Boolean);
    if (head.length === 0) return null;
    return head.length >= 3
      ? `${head.slice(0, 3).join(':')}:…`
      : `${head.join(':')}::…`;
  }
  return null;
}
