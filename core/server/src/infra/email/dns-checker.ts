import { Resolver } from 'node:dns/promises';
import type { EmailDnsChecker } from '../../domain/ports/communication.ts';
import type { EmailDnsCheck } from '../../domain/settings.ts';

/** Names most mail services give to their signing key. */
const COMMON_SELECTORS = [
  'default',
  'dkim',
  'mail',
  'smtp',
  'google',
  'selector1',
  'selector2',
  's1',
  's2',
  'k1',
  'k2',
  'mandrill',
  'mailjet',
  'pm',
  'resend',
  'scph',
  'zoho',
];

/** Looks for the DNS records that make an email trusted: SPF, DKIM and DMARC. */
export class DnsEmailChecker implements EmailDnsChecker {
  readonly #resolver = new Resolver({ timeout: 3_000, tries: 2 });

  async check(domain: string, dkimSelector: string | undefined): Promise<EmailDnsCheck> {
    const selectors = dkimSelector ? [dkimSelector] : COMMON_SELECTORS;
    const [spf, dmarc, ...keys] = await Promise.all([
      this.#find(domain, /^v=spf1\b/i),
      this.#find(`_dmarc.${domain}`, /^v=DMARC1\b/i),
      ...selectors.map((name) => this.#find(`${name}._domainkey.${domain}`, /\bp=[A-Za-z0-9+/]/)),
    ]);
    const found = keys.findIndex((key) => key !== null);
    const selector = selectors[found];
    return {
      domain,
      records: [
        {
          kind: 'spf',
          ok: spf !== null,
          found: spf ?? null,
          advice: spf
            ? 'The record exists. Check that it includes your mail service.'
            : `Add a TXT record on ${domain}: "v=spf1 include:<your mail service> -all".`,
        },
        {
          kind: 'dkim',
          ok: found >= 0,
          found: selector ? `${selector}._domainkey.${domain}` : null,
          advice: selector
            ? 'The signing key is published.'
            : `Add the TXT or CNAME record your mail service gives for ` +
              `<selector>._domainkey.${domain}. If it exists under another selector, enter that one.`,
        },
        {
          kind: 'dmarc',
          ok: dmarc !== null,
          found: dmarc ?? null,
          advice: dmarc
            ? 'The record exists.'
            : `Add a TXT record on _dmarc.${domain}: "v=DMARC1; p=quarantine".`,
        },
      ],
    };
  }

  /** Finds the TXT record that matches, or gives `null`. */
  async #find(name: string, pattern: RegExp): Promise<string | null> {
    try {
      const records = await this.#resolver.resolveTxt(name);
      return records.map((parts) => parts.join('')).find((text) => pattern.test(text)) ?? null;
    } catch {
      return null;
    }
  }
}
