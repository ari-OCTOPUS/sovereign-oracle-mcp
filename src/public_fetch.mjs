/**
 * Requests to addresses that a stranger may have chosen. Only public addresses are reached,
 * and the connection goes to exactly the address that was checked. fetch() can't do that:
 * it asks DNS again, and the second answer may point into this machine or its network.
 */

import dns from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import net from "node:net";

const MAX_REDIRECT_HOPS = 3;
const MAX_BODY_BYTES = 256 * 1024;

/** What a redirect to another site may take along. Everything else could be a credential. */
const HARMLESS_HEADERS = new Set(["accept", "content-type", "user-agent"]);

/** Ports from 1024 up that fetch() refuses as well, because other kinds of servers listen there. */
const NOT_FOR_WEB = new Set([
  1719, 1720, 1723, 2049, 3659, 4045, 4190, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668, 6669, 6679, 6697, 10080,
]);

/* ------------------------- Which addresses are public ------------------------- */

function isInsideIpv4([a, b, c]) {
  return (
    a === 0 || // this network
    a === 10 || // private
    a === 127 || // this machine
    (a === 100 && b >= 64 && b <= 127) || // carrier network
    (a === 169 && b === 254) || // link-local, cloud metadata
    (a === 172 && b >= 16 && b <= 31) || // private
    (a === 192 && b === 0 && c === 0) || // protocol assignments
    (a === 192 && b === 168) || // private
    (a === 198 && (b === 18 || b === 19)) || // benchmarks
    a >= 224 // multicast and reserved
  );
}

/** The eight groups of an IPv6 address, of which the last two may be written as an IPv4 address. */
function ipv6Groups(ip) {
  const hex = ip.replace(/(\d+)\.(\d+)\.(\d+)\.(\d+)$/, (_, a, b, c, d) =>
    [a * 256 + +b, c * 256 + +d].map((group) => group.toString(16)).join(":")
  );
  const [head, tail = ""] = hex.split("::").map((part) => part.split(":").filter(Boolean));
  const zeros = Array(8 - head.length - tail.length).fill("0");
  return [...head, ...zeros, ...tail].map((group) => parseInt(group, 16));
}

function isInsideIpv6(ip) {
  const groups = ipv6Groups(ip);
  const ipv4At = (index) => [groups[index] >> 8, groups[index] & 255, groups[index + 1] >> 8];
  const startsWith = (...first) => first.every((group, index) => groups[index] === group);

  // Three ways to write an IPv4 address as IPv6: mapped, behind a translator (NAT64), and 6to4.
  if (startsWith(0, 0, 0, 0, 0, 0xffff) || startsWith(0x64, 0xff9b, 0, 0, 0, 0)) return isInsideIpv4(ipv4At(6));
  if (startsWith(0x2002)) return isInsideIpv4(ipv4At(1));

  const isGlobal = groups[0] >> 13 === 1; // 2000::/3, the only part of IPv6 in public use
  return !isGlobal || startsWith(0x2001, 0); // Teredo, a tunnel to an address that isn't shown
}

/** True for every address that isn't clearly public. */
export function isPrivateOrReservedIp(rawIp) {
  const ip = String(rawIp || "").split("%")[0].trim().toLowerCase();
  const version = net.isIP(ip);
  if (version === 4) return isInsideIpv4(ip.split(".").map(Number));
  return version === 6 ? isInsideIpv6(ip) : true;
}

const HERE = /^(localhost|127(\.\d{1,3}){3}|\[::1\])$/;

/** True for plain http to another machine: everyone on the way can read and change it. */
export const isUnencrypted = (url) => url.protocol === "http:" && !HERE.test(url.hostname);

/** The URL and the addresses that its host name stands for now. Throws when one of them isn't public. */
async function checkUrl(rawUrl, { allowPrivateUrls = false, lookupFn = dns.lookup } = {}) {
  let url;
  try {
    url = new URL(String(rawUrl || "").trim());
  } catch {
    throw new Error("Invalid URL format");
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new Error("URL must use https:// or http://");
  }
  if (url.username || url.password) {
    throw new Error("URL userinfo credentials are not permitted");
  }
  const port = Number(url.port || 443);
  if ((port < 1024 && port !== 80 && port !== 443) || NOT_FOR_WEB.has(port)) {
    throw new Error(`Blocked port ${port}: web servers don't use it`);
  }

  const host = url.hostname.replace(/^\[|\]$/g, "").replace(/\.+$/, "").toLowerCase();
  if (!host) {
    throw new Error("URL hostname is empty");
  }
  if (!allowPrivateUrls && (/(^|\.)localhost$/.test(host) || /\.(localdomain|internal|flycast|local)$/.test(host))) {
    throw new Error(`Blocked non-public host for SSRF protection: ${host}`);
  }
  if (net.isIP(host)) {
    if (!allowPrivateUrls && isPrivateOrReservedIp(host)) {
      throw new Error(`Blocked private/non-routable IP for SSRF protection: ${host}`);
    }
    return { url, addresses: [] };
  }

  let addresses;
  try {
    addresses = await lookupFn(host, { all: true });
  } catch (err) {
    throw new Error(`DNS resolution failed for ${host}: ${err.message}`);
  }
  if (!Array.isArray(addresses) || addresses.length === 0) {
    throw new Error(`DNS resolution returned no records for ${host}`);
  }
  const inside = allowPrivateUrls ? undefined : addresses.find(({ address }) => isPrivateOrReservedIp(address));
  if (inside) {
    throw new Error(`Blocked host ${host} resolving to private/non-routable IP ${inside.address}`);
  }
  return { url, addresses };
}

export async function assertPublicUrl(rawUrl, options) {
  return (await checkUrl(rawUrl, options)).url.toString();
}

/* ------------------------- One request, and its redirects ------------------------- */

/** One request to one of `addresses`. Time and size are limited for the whole answer. */
function send({ url, addresses }, { method, headers, body, timeoutMs }) {
  const signal = AbortSignal.timeout(timeoutMs);
  // Node calls this in place of DNS. It isn't called when the URL itself holds the address.
  const lookup = (_host, { all }, done) =>
    all ? done(null, addresses) : done(null, addresses[0].address, addresses[0].family);

  return new Promise((resolve, reject) => {
    const fail = (err) =>
      reject(signal.aborted ? new Error(`${url.host} gave no full answer within ${timeoutMs / 1000} seconds`) : err);
    const { request } = url.protocol === "https:" ? https : http;
    const outgoing = request(url, { method, headers, lookup, signal, agent: false }, (incoming) => {
      const chunks = [];
      let size = 0;
      const finish = () => {
        const text = Buffer.concat(chunks).subarray(0, MAX_BODY_BYTES).toString("utf8");
        resolve({
          status: incoming.statusCode,
          headers: { get: (name) => incoming.headers[name.toLowerCase()] ?? null },
          text: async () => text,
        });
        incoming.destroy();
      };
      incoming.on("data", (chunk) => {
        chunks.push(chunk);
        size += chunk.length;
        if (size >= MAX_BODY_BYTES) finish();
      });
      incoming.on("end", finish);
      incoming.on("error", () => fail(new Error(`${url.host} cut the connection in the middle of its answer`)));
    });
    outgoing.on("error", fail);
    outgoing.end(body);
  });
}

/**
 * Follows up to three redirects and checks each address on its own.
 * Returns the last answer, its URL, and whether any part of the way was unencrypted.
 */
export async function safeFetch(
  url,
  { method = "GET", headers = {}, body = undefined, timeoutMs = 10000, maxHops = MAX_REDIRECT_HOPS, ...check } = {}
) {
  let target = await checkUrl(url, check);
  let unencrypted = isUnencrypted(target.url);
  let request = { method: String(method || "GET").toUpperCase(), headers, body, timeoutMs };

  for (let hop = 0; ; hop += 1) {
    const response = await send(target, request);
    const location = [301, 302, 303, 307, 308].includes(response.status) ? response.headers.get("location") : null;
    if (!location) {
      return { finalUrl: target.url.toString(), response, unencrypted };
    }
    if (hop >= maxHops) {
      throw new Error(`Too many redirects (exceeded ${maxHops} hops)`);
    }

    const { origin } = target.url;
    target = await checkUrl(new URL(location, target.url), check);
    unencrypted ||= isUnencrypted(target.url);
    if (target.url.origin !== origin) {
      const harmless = Object.entries(request.headers).filter(([name]) => HARMLESS_HEADERS.has(name.toLowerCase()));
      request = { ...request, headers: Object.fromEntries(harmless) };
    }
    if (response.status === 303 || (response.status < 303 && request.method === "POST")) {
      request = { ...request, method: "GET", body: undefined };
    }
  }
}
