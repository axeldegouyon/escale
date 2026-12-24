import { lookup as dnsLookup, type LookupAddress } from 'node:dns';
import { BlockList, isIP, type LookupFunction } from 'node:net';
import { Agent } from 'undici';

const PRIVATE = new BlockList();
for (const [network, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
] as const) {
  PRIVATE.addSubnet(network, prefix, 'ipv4');
}
for (const [network, prefix] of [
  ['::', 128],
  ['::1', 128],
  ['64:ff9b::', 96],
  ['64:ff9b:1::', 48],
  ['100::', 64],
  ['2001::', 23],
  ['2001:db8::', 32],
  ['2002::', 16],
  ['fc00::', 7],
  ['fe80::', 10],
  ['ff00::', 8],
] as const) {
  PRIVATE.addSubnet(network, prefix, 'ipv6');
}
/** Cloud metadata services: never the host app, even inside an allowed private network. */
const METADATA = new BlockList();
METADATA.addAddress('169.254.169.254');
METADATA.addAddress('169.254.170.2');
METADATA.addAddress('fd00:ec2::254', 'ipv6');

/** A request was about to leave for an address it must not reach. */
export class EgressError extends Error {}

/** Decides which hosts and addresses an outgoing request may reach. */
export class EgressGuard {
  readonly #allowedHosts: ReadonlySet<string> | null;
  readonly #allowPrivateNetwork: boolean;

  /** @param allowedHosts host names allowed, or `null` for any public host. */
  constructor(allowedHosts: readonly string[] | null, allowPrivateNetwork: boolean) {
    this.#allowedHosts = allowedHosts && new Set(allowedHosts.map((host) => host.toLowerCase()));
    this.#allowPrivateNetwork = allowPrivateNetwork;
  }

  /** Tells whether a resolved address may be reached. */
  checkResolvedAddress(address: string): boolean {
    const version = isIP(address);
    if (version === 0) return false;
    // A block list also knows an IPv4 address written as an IPv6 one
    const family = version === 6 ? 'ipv6' : 'ipv4';
    if (METADATA.check(address, family)) return false;
    return this.#allowPrivateNetwork || !PRIVATE.check(address, family);
  }

  /** Checks a URL before it is requested. @throws EgressError when it is not allowed. */
  assertUrl(url: URL): void {
    if (url.protocol !== 'https:' && url.protocol !== 'http:') {
      throw new EgressError('Only HTTP and HTTPS are allowed');
    }
    if (url.username || url.password) throw new EgressError('Credentials in a URL are not allowed');
    const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
    if (this.#allowedHosts && !this.#allowedHosts.has(host)) {
      throw new EgressError('This host is not allowed');
    }
    // A literal address is connected to directly, without going through the lookup below
    if (isIP(host) && !this.checkResolvedAddress(host)) {
      throw new EgressError('This address is not allowed');
    }
  }

  /**
   * Builds an HTTP client whose every connection goes to a checked address.
   * The check runs on the address that is used, so a DNS answer cannot change in between.
   */
  createAgent(timeoutMs: number): Agent {
    const lookup: LookupFunction = (hostname, options, callback) => {
      dnsLookup(hostname, { ...options, all: true }, (error, addresses: LookupAddress[]) => {
        if (error) {
          callback(error, '', 0);
          return;
        }
        const allowed = addresses.filter(({ address }) => this.checkResolvedAddress(address));
        const first = allowed[0];
        if (!first) callback(new EgressError('This address is not allowed'), '', 0);
        else if (options.all) callback(null, allowed);
        else callback(null, first.address, first.family);
      });
    };
    return new Agent({
      connect: { lookup, timeout: Math.min(timeoutMs, 5_000) },
      headersTimeout: timeoutMs,
      bodyTimeout: timeoutMs,
      keepAliveTimeout: 10_000,
    });
  }
}
