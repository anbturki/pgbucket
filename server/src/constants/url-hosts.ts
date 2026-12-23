/** The WHATWG URL parser writes every IPv4 host (`127.1`, `2130706433`, `0x7f.1`) as four decimal parts and every IPv6 host in brackets. */
const IPV4_HOST = /^\d+\.\d+\.\d+\.\d+$/;
const IPV6_HOST_START = "[";
const IPV4_LOOPBACK_START = "127.";
const IPV6_LOOPBACK = "[::1]";
/** RFC 6761 section 6.3: `localhost` names the loopback interface. */
const LOOPBACK_NAME = "localhost";

function isIpLiteral(hostname: string): boolean {
  return IPV4_HOST.test(hostname) || hostname.startsWith(IPV6_HOST_START);
}

/** A `URL.hostname` that can only reach this machine: `localhost`, `127.0.0.0/8` or `[::1]`. */
export function isLoopbackHost(hostname: string): boolean {
  if (IPV4_HOST.test(hostname)) return hostname.startsWith(IPV4_LOOPBACK_START);
  return hostname === IPV6_LOOPBACK || hostname === LOOPBACK_NAME;
}

/**
 * A `URL.hostname` that is a DNS name or a loopback address. Any other IP
 * literal is refused: it reaches a client in forms a host check does not
 * match (`10.1`, `::ffff:a00:1`), and a configured URL names a service by name.
 */
export function isNamedOrLoopbackHost(hostname: string): boolean {
  return !isIpLiteral(hostname) || isLoopbackHost(hostname);
}
