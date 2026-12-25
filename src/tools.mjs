/**
 * Sovereign Oracle MCP Tools — Zero-Dependency ESM Implementation
 *
 * 2 FREE Hook Tools (zero payment friction):
 *   1. funding_arb_preview      — Live Hyperliquid + Lighter no-KYC perp funding spreads
 *   2. x402_endpoint_probe      — SSRF-hardened x402 / Tempo MPP 402 compliance probe
 *
 * 5 Paid Pro Tools (they need the server at https://x402.master-painting.com to be up):
 *   3. rug_liquidity_forensics  — POST /v1/base/rug-liquidity-forensics ($0.035 USDC)
 *   4. erc8183_evaluate_deliverable — POST /v1/erc8183/evaluate-deliverable ($0.050 USDC)
 *   5. funding_arbitrage_pro    — POST /v1/alpha/funding-arbitrage ($0.050 USDC)
 *   6. seller_arbitrage_audit   — POST /v1/x402/seller-arbitrage-audit ($0.025 USDC)
 *   7. verify_code_sandbox      — POST /v1/verify-code ($0.010 USDC)
 */

import dns from "node:dns/promises";
import net from "node:net";

import { refuseIfStopped, sydneyTime } from "./host.mjs";
import {
  livePricesUsd,
  paidEndpointUrl,
  parseX402Quote,
  priceLimitUsd,
  selectCredential,
  signedAmountUsd,
} from "./payments.mjs";

export { decodeBase64Json, parseWwwAuthenticatePayment, parseX402Quote } from "./payments.mjs";

export const PACKAGE_VERSION = "1.1.0";
export const DEFAULT_ORACLE_BASE_URL = "https://x402.master-painting.com";
export const DEFAULT_HYPERLIQUID_URL = "https://api.hyperliquid.xyz/info";
export const DEFAULT_LIGHTER_URL = "https://mainnet.zklighter.elliot.ai/api/v1/funding-rates";

const USER_AGENT = `sovereign-oracle-mcp/${PACKAGE_VERSION} (+https://github.com/ari-OCTOPUS/sovereign-oracle-mcp)`;
const SYBIL_HOSTS = new Set(["centralcity.ai", "www.centralcity.ai"]);
const MAX_REDIRECT_HOPS = 3;

const SCALE_PREFIX_RE = /^(1000000|10000|1000|K)([A-Z0-9]+)$/;
const K_TICKER_EXCEPTIONS = new Set([
  "KAVA", "KAS", "KSM", "KNC", "KDA", "KMNO", "KAIA", "KAITO", "KOMA", "KILO",
]);

const PAYMENT_ARG_PROPS = {
  payment_header: {
    type: "string",
    description:
      "Optional signed x402 v2 payment payload for X-Payment / PAYMENT-SIGNATURE header. Give this or authorization_payment, not both. Either one, even empty, switches the credentials from the environment off for this call. Sent only when the live price and the signed amount are within the limit.",
  },
  authorization_payment: {
    type: "string",
    description:
      "Optional Tempo MPP credential for 'Authorization: Payment ...' header. Give this or payment_header, not both. Same rules as payment_header.",
  },
};

export const TOOL_DEFINITIONS = [
  // -------------------- 2 FREE HOOK TOOLS --------------------
  {
    name: "funding_arb_preview",
    description:
      "[FREE] Live no-KYC perpetual funding rate arbitrage preview across Hyperliquid (1h funding) and Lighter (0-fee DEX, 8h funding). Returns top delta-neutral spreads, round-trip fee drag, and breakeven hours with zero API keys or payment required.",
    inputSchema: {
      type: "object",
      properties: {
        min_apr_pct: {
          type: "number",
          default: 15,
          minimum: 0,
          maximum: 10000,
          description: "Minimum annualized gross funding spread APR (%) to include (default: 15).",
        },
        min_volume_usd: {
          type: "number",
          default: 250000,
          minimum: 0,
          maximum: 1000000000,
          description: "Minimum Hyperliquid 24h notional volume in USD to filter illiquid tails (default: 250000).",
        },
        max_results: {
          type: "integer",
          default: 5,
          minimum: 1,
          maximum: 10,
          description: "Maximum number of top spreads to return in the free preview (1-10, default: 5).",
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "x402_endpoint_probe",
    description:
      "[FREE] SSRF-hardened probe for any public HTTP/HTTPS x402 or Tempo MPP endpoint. Checks HTTP 402 response, decodes PAYMENT-REQUIRED / X-PAYMENT-REQUIRED base64 quote, inspects WWW-Authenticate: Payment (MPP) challenges, and checks /.well-known agent discovery manifests.",
    inputSchema: {
      type: "object",
      required: ["target_url"],
      properties: {
        target_url: {
          type: "string",
          description: "Public HTTP(S) URL of the paid endpoint to probe (private/loopback/internal hosts are blocked).",
        },
        method: {
          type: "string",
          enum: ["POST", "GET"],
          default: "POST",
          description: "HTTP method used for the unpaid 402 probe (default: POST).",
        },
        expected_max_usd: {
          type: "number",
          minimum: 0,
          maximum: 1000,
          description: "Optional max expected price in USD; flags a warning if the live 402 quote exceeds this cap.",
        },
        check_well_known: {
          type: "boolean",
          default: true,
          description: "Also check /.well-known/agent-card.json, mcp/server-card.json, and agent-registration.json (default: true).",
        },
      },
      additionalProperties: false,
    },
  },

  // -------------------- 5 PAID PRO TOOLS (x402.master-painting.com) --------------------
  {
    name: "rug_liquidity_forensics",
    description:
      "[PAID $0.035 USDC via x402/MPP] Deep Base Mainnet ERC-20 rug, honeypot & LP-lock forensics via Sovereign Oracle (Honeypot.is buy/sell simulation + GoPlus taxes/owner/LP holders + DexScreener depth + Base RPC bytecode + Ed25519 receipt). Returns live 402 payment quote if unpaid.",
    inputSchema: {
      type: "object",
      required: ["token_address"],
      properties: {
        token_address: {
          type: "string",
          pattern: "^0x[a-fA-F0-9]{40}$",
          description: "Base Mainnet ERC-20 token contract address (0x + 40 hex characters).",
        },
        ...PAYMENT_ARG_PROPS,
      },
      additionalProperties: false,
    },
  },
  {
    name: "erc8183_evaluate_deliverable",
    description:
      "[PAID $0.050 USDC via x402/MPP] Independent ERC-8183 & Virtuals ACP escrow deliverable evaluator via Sovereign Oracle (Python sandbox assertions, JSON schema validation, Sydney physical-edge URL livecheck, or Base token claim) with Ed25519 APPROVE/REJECT receipt.",
    inputSchema: {
      type: "object",
      required: ["deliverable_type"],
      properties: {
        job_id: {
          type: "string",
          description: "Optional ERC-8183 or Virtuals ACP job identifier.",
        },
        deliverable_type: {
          type: "string",
          enum: ["python_code", "json_payload", "url_livecheck", "token_claim"],
          description: "Category of deliverable to deterministically evaluate.",
        },
        deliverable: {
          description: "Submitted code string, JSON object/string, or summary payload.",
        },
        required_keys: {
          type: "array",
          items: { type: "string" },
          description: "Required top-level keys when deliverable_type is 'json_payload'.",
        },
        test_assertions: {
          type: "string",
          description: "Optional Python assertion code appended for 'python_code' mode.",
        },
        expected_stdout: {
          type: "string",
          description: "Optional expected substring in stdout for 'python_code' mode.",
        },
        target_url: {
          type: "string",
          description: "Public HTTPS URL to verify from Sydney physical edge ('url_livecheck').",
        },
        expected_substring: {
          type: "string",
          description: "Optional expected substring on the live page ('url_livecheck').",
        },
        token_address: {
          type: "string",
          description: "Base ERC-20 address (0x + 40 hex) for 'token_claim' mode.",
        },
        allow_high_risk: {
          type: "boolean",
          default: false,
          description: "Whether CAUTION_HIGH_TAX passes in 'token_claim' mode (default: false).",
        },
        ...PAYMENT_ARG_PROPS,
      },
      additionalProperties: false,
    },
  },
  {
    name: "funding_arbitrage_pro",
    description:
      "[PAID $0.050 USDC via x402/MPP] Full 6-venue delta-neutral perp funding arbitrage oracle via Sovereign Oracle (Hyperliquid + dYdX v4 + Paradex + Lighter + optional Binance/Bybit), exact mark-price basis edge, round-trip fee drag & Ed25519 receipt.",
    inputSchema: {
      type: "object",
      properties: {
        min_net_apr_pct: {
          type: "number",
          default: 20,
          minimum: 1,
          maximum: 10000,
          description: "Minimum annualized gross funding spread APR (%) (default: 20).",
        },
        min_volume_usd: {
          type: "number",
          default: 500000,
          minimum: 0,
          maximum: 1000000000,
          description: "Minimum 24h venue volume floor in USD (default: 500000).",
        },
        dex_only: {
          type: "boolean",
          default: true,
          description: "True = 100% on-chain no-KYC DEXs only; False = include Binance & Bybit (default: true).",
        },
        max_results: {
          type: "integer",
          default: 15,
          minimum: 1,
          maximum: 30,
          description: "Maximum ranked opportunities to return (1-30, default: 15).",
        },
        ...PAYMENT_ARG_PROPS,
      },
      additionalProperties: false,
    },
  },
  {
    name: "seller_arbitrage_audit",
    description:
      "[PAID $0.025 USDC via x402/MPP] Multi-seller x402 & Tempo MPP routing oracle via Sovereign Oracle: benchmarks 1-5 competing paid endpoints in parallel for 402 compliance, live USDC/pathUSD pricing, latency, Bazaar schema & Sybil payTo clustering with Ed25519 receipt.",
    inputSchema: {
      type: "object",
      required: ["urls"],
      properties: {
        urls: {
          type: "array",
          minItems: 1,
          maxItems: 5,
          items: { type: "string" },
          description: "1 to 5 candidate public HTTPS x402/MPP endpoint URLs to audit in parallel.",
        },
        method: {
          type: "string",
          enum: ["GET", "POST"],
          default: "POST",
          description: "HTTP method used to probe candidate endpoints (default: POST).",
        },
        expected_max_usd: {
          type: "number",
          minimum: 0,
          maximum: 1000,
          description: "Optional maximum acceptable price per call in USD.",
        },
        ...PAYMENT_ARG_PROPS,
      },
      additionalProperties: false,
    },
  },
  {
    name: "verify_code_sandbox",
    description:
      "[PAID $0.010 USDC via x402/MPP] Isolated deterministic Python 3 sandbox verification via Sovereign Oracle returning stdout, stderr, exit_code, execution_ms, SHA-256 & Ed25519 receipt.",
    inputSchema: {
      type: "object",
      required: ["code"],
      properties: {
        code: {
          type: "string",
          description: "Pure Python 3 snippet or assertion script to run inside the isolated sandbox.",
        },
        timeout_sec: {
          type: "integer",
          default: 3,
          minimum: 1,
          maximum: 10,
          description: "Sandbox timeout in seconds (1-10, default: 3).",
        },
        ...PAYMENT_ARG_PROPS,
      },
      additionalProperties: false,
    },
  },
];

export const PAID_ROUTE_MAP = {
  rug_liquidity_forensics: {
    path: "/v1/base/rug-liquidity-forensics",
    listedPriceUsd: 0.035,
  },
  erc8183_evaluate_deliverable: {
    path: "/v1/erc8183/evaluate-deliverable",
    listedPriceUsd: 0.05,
  },
  funding_arbitrage_pro: {
    path: "/v1/alpha/funding-arbitrage",
    listedPriceUsd: 0.05,
  },
  seller_arbitrage_audit: {
    path: "/v1/x402/seller-arbitrage-audit",
    listedPriceUsd: 0.025,
  },
  verify_code_sandbox: {
    path: "/v1/verify-code",
    listedPriceUsd: 0.01,
  },
};

/* ------------------------- Symbol & IP Helpers ------------------------- */

export function normalizeSymbol(rawSymbol) {
  let s = String(rawSymbol || "").toUpperCase().trim();
  const suffixes = ["-USD-PERP", "-USDT-PERP", "-PERP", "-USD", "-USDT", "USDT", "USD"];
  for (const suffix of suffixes) {
    if (s.endsWith(suffix) && s.length > suffix.length + 1) {
      s = s.slice(0, -suffix.length);
      break;
    }
  }
  s = s.replace(/[-/]/g, "");
  const match = SCALE_PREFIX_RE.exec(s);
  if (match) {
    const [, prefix, rest] = match;
    if (prefix === "K" && rest.length >= 3 && !K_TICKER_EXCEPTIONS.has(s)) {
      return { coin: rest, scale: 1000 };
    }
    if (/^\d+$/.test(prefix)) {
      return { coin: rest, scale: Number(prefix) };
    }
  }
  return { coin: s, scale: 1 };
}

export function isPrivateOrReservedIp(rawIp) {
  const cleaned = String(rawIp || "").split("%")[0].trim().toLowerCase();
  const version = net.isIP(cleaned);
  if (version === 4) {
    const parts = cleaned.split(".").map(Number);
    if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) {
      return true;
    }
    const [a, b] = parts;
    if (a === 0) return true; // 0.0.0.0/8
    if (a === 10) return true; // 10.0.0.0/8
    if (a === 127) return true; // 127.0.0.0/8 loopback
    if (a === 169 && b === 254) return true; // link-local / cloud metadata
    if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
    if (a === 192 && b === 168) return true; // 192.168.0.0/16
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64.0.0/10
    if (a === 192 && b === 0 && parts[2] === 0) return true; // 192.0.0.0/24
    if (a === 198 && (b === 18 || b === 19)) return true; // benchmarking
    if (a >= 224) return true; // multicast / reserved
    return false;
  }
  if (version === 6) {
    if (cleaned === "::" || cleaned === "::1") return true;
    if (cleaned.startsWith("::ffff:")) {
      const mapped = cleaned.slice("::ffff:".length);
      if (net.isIP(mapped) === 4) return isPrivateOrReservedIp(mapped);
      // Hex form ::ffff:7f00:0001
      const hexParts = mapped.split(":");
      if (hexParts.length === 2) {
        const hi = parseInt(hexParts[0], 16);
        const lo = parseInt(hexParts[1], 16);
        if (!Number.isNaN(hi) && !Number.isNaN(lo)) {
          const ipv4 = `${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`;
          return isPrivateOrReservedIp(ipv4);
        }
      }
      return true;
    }
    if (cleaned.startsWith("fe8") || cleaned.startsWith("fe9") || cleaned.startsWith("fea") || cleaned.startsWith("feb")) {
      return true; // fe80::/10 link-local
    }
    if (cleaned.startsWith("fc") || cleaned.startsWith("fd")) {
      return true; // fc00::/7 ULA (includes Fly.io fdaa::)
    }
    if (cleaned.startsWith("ff")) {
      return true; // multicast
    }
    if (cleaned.startsWith("100::")) {
      return true; // discard prefix
    }
    return false;
  }
  return true;
}

export async function assertPublicUrl(rawUrl, { allowPrivateUrls = false, lookupFn = dns.lookup } = {}) {
  let parsed;
  try {
    parsed = new URL(String(rawUrl || "").trim());
  } catch {
    throw new Error("Invalid URL format");
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new Error("URL must use https:// or http://");
  }
  if (parsed.username || parsed.password) {
    throw new Error("URL userinfo credentials are not permitted");
  }
  const rawHost = parsed.hostname.replace(/^\[|\]$/g, "").trim();
  if (!rawHost) {
    throw new Error("URL hostname is empty");
  }
  if (rawHost.includes("%")) {
    throw new Error("IPv6 zone-scoped addresses are blocked for SSRF protection");
  }
  if (allowPrivateUrls) {
    return parsed.toString();
  }

  const host = rawHost.replace(/\.+$/, "").toLowerCase();
  if (
    host === "localhost" ||
    host === "localhost.localdomain" ||
    host === "metadata.google.internal" ||
    host.endsWith(".localhost") ||
    host.endsWith(".internal") ||
    host.endsWith(".flycast") ||
    host.endsWith(".local")
  ) {
    throw new Error(`Blocked non-public host for SSRF protection: ${host}`);
  }

  if (net.isIP(host)) {
    if (isPrivateOrReservedIp(host)) {
      throw new Error(`Blocked private/non-routable IP for SSRF protection: ${host}`);
    }
    return parsed.toString();
  }

  let resolved;
  try {
    resolved = await lookupFn(host, { all: true });
  } catch (err) {
    throw new Error(`DNS resolution failed for ${host}: ${err.message}`);
  }
  if (!Array.isArray(resolved) || resolved.length === 0) {
    throw new Error(`DNS resolution returned no records for ${host}`);
  }
  for (const rec of resolved) {
    if (isPrivateOrReservedIp(rec.address)) {
      throw new Error(`Blocked host ${host} resolving to private/non-routable IP ${rec.address}`);
    }
  }
  return parsed.toString();
}

export async function safeFetch(
  url,
  {
    method = "GET",
    headers = {},
    body = undefined,
    timeoutMs = 10000,
    maxHops = MAX_REDIRECT_HOPS,
    allowPrivateUrls = false,
    fetchImpl = globalThis.fetch,
    lookupFn = dns.lookup,
  } = {}
) {
  let currentUrl = await assertPublicUrl(url, { allowPrivateUrls, lookupFn });
  let currentMethod = String(method || "GET").toUpperCase();
  let currentBody = body;

  for (let hop = 0; hop <= maxHops; hop += 1) {
    currentUrl = await assertPublicUrl(currentUrl, { allowPrivateUrls, lookupFn });
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let resp;
    try {
      resp = await fetchImpl(currentUrl, {
        method: currentMethod,
        headers: { "User-Agent": USER_AGENT, ...headers },
        body: currentMethod === "POST" || currentMethod === "PUT" ? currentBody : undefined,
        redirect: "manual",
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timer);
    }

    if ([301, 302, 303, 307, 308].includes(resp.status)) {
      const loc = resp.headers.get("location");
      if (!loc) {
        return { finalUrl: currentUrl, response: resp };
      }
      if (hop >= maxHops) {
        throw new Error(`Too many redirects (exceeded ${maxHops} hops)`);
      }
      const nextUrl = new URL(loc, currentUrl).toString();
      await assertPublicUrl(nextUrl, { allowPrivateUrls, lookupFn });
      currentUrl = nextUrl;
      if (resp.status === 303 || ((resp.status === 301 || resp.status === 302) && currentMethod === "POST")) {
        currentMethod = "GET";
        currentBody = undefined;
      }
      continue;
    }

    return { finalUrl: currentUrl, response: resp };
  }

  throw new Error(`Too many redirects (exceeded ${maxHops} hops)`);
}

/* ------------------------- FREE TOOL 1: funding_arb_preview ------------------------- */

async function fetchHyperliquidFunding(url, fetchImpl, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetchImpl(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "User-Agent": USER_AGENT,
      },
      body: JSON.stringify({ type: "metaAndAssetCtxs" }),
      signal: controller.signal,
    });
    if (!resp.ok) {
      throw new Error(`Hyperliquid HTTP ${resp.status}`);
    }
    const data = await resp.json();
    const universe = Array.isArray(data?.[0]?.universe) ? data[0].universe : [];
    const ctxs = Array.isArray(data?.[1]) ? data[1] : [];
    const out = new Map();

    for (let i = 0; i < Math.min(universe.length, ctxs.length); i += 1) {
      const meta = universe[i] || {};
      const ctx = ctxs[i] || {};
      const rawName = String(meta.name || "");
      if (!rawName) continue;
      const { coin, scale } = normalizeSymbol(rawName);
      const fr1h = Number(ctx.funding ?? 0);
      const rawMark = Number(ctx.markPx ?? 0);
      const markPx = rawMark / scale;
      const vol24h = Number(ctx.dayNtlVlm ?? 0);
      const oiUsd = Number(ctx.openInterest ?? 0) * rawMark;
      if (!Number.isFinite(markPx) || markPx <= 0) continue;

      out.set(coin, {
        venue: "hyperliquid",
        raw_symbol: rawName,
        apr_pct: Number((fr1h * 24 * 365 * 100).toFixed(2)),
        hourly_rate_pct: Number((fr1h * 100).toFixed(5)),
        mark_px: markPx,
        vol_24h_usd: Number(vol24h.toFixed(2)),
        oi_usd: Number(oiUsd.toFixed(2)),
        maker_bps: 1.5,
        taker_bps: 4.5,
        no_kyc: true,
      });
    }
    return out;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchLighterFunding(url, fetchImpl, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetchImpl(url, {
      method: "GET",
      headers: { "User-Agent": USER_AGENT },
      signal: controller.signal,
    });
    if (!resp.ok) {
      throw new Error(`Lighter HTTP ${resp.status}`);
    }
    const data = await resp.json();
    const rows = Array.isArray(data?.funding_rates) ? data.funding_rates : [];
    const out = new Map();

    for (const row of rows) {
      if (String(row?.exchange || "").toLowerCase() !== "lighter") continue;
      const rawSym = String(row?.symbol || "");
      if (!rawSym) continue;
      const { coin } = normalizeSymbol(rawSym);
      const fr8h = Number(row?.rate ?? 0);
      if (!Number.isFinite(fr8h)) continue;
      out.set(coin, {
        venue: "lighter",
        raw_symbol: rawSym,
        apr_pct: Number((fr8h * 3 * 365 * 100).toFixed(2)),
        hourly_rate_pct: Number(((fr8h / 8) * 100).toFixed(5)),
        mark_px: null,
        vol_24h_usd: null,
        oi_usd: null,
        maker_bps: 0.0,
        taker_bps: 0.0,
        no_kyc: true,
      });
    }
    return out;
  } finally {
    clearTimeout(timer);
  }
}

export async function runFundingArbPreview(args = {}, config = {}) {
  const t0 = performance.now();
  const minAprPct = Number(args.min_apr_pct ?? 15);
  const minVolumeUsd = Number(args.min_volume_usd ?? 250000);
  const maxResults = Math.max(1, Math.min(10, Math.trunc(Number(args.max_results ?? 5))));
  const fetchImpl = config.fetchImpl || globalThis.fetch;
  const timeoutMs = config.timeoutMs || 10000;
  const hlUrl = config.hyperliquidUrl || process.env.HYPERLIQUID_API_URL || DEFAULT_HYPERLIQUID_URL;
  const lighterUrl = config.lighterUrl || process.env.LIGHTER_FUNDING_URL || DEFAULT_LIGHTER_URL;
  const oracleBaseUrl = (config.oracleBaseUrl || process.env.SOVEREIGN_ORACLE_URL || DEFAULT_ORACLE_BASE_URL).replace(/\/+$/, "");

  const [hlRes, lighterRes] = await Promise.allSettled([
    fetchHyperliquidFunding(hlUrl, fetchImpl, timeoutMs),
    fetchLighterFunding(lighterUrl, fetchImpl, timeoutMs),
  ]);

  const venueStatus = {};
  const hlBook = hlRes.status === "fulfilled" ? hlRes.value : new Map();
  venueStatus.hyperliquid = hlRes.status === "fulfilled" ? `ok:${hlBook.size}` : `error:${hlRes.reason?.message || "fetch_failed"}`;

  const lighterBook = lighterRes.status === "fulfilled" ? lighterRes.value : new Map();
  venueStatus.lighter = lighterRes.status === "fulfilled" ? `ok:${lighterBook.size}` : `error:${lighterRes.reason?.message || "fetch_failed"}`;

  const opportunities = [];
  for (const [coin, hl] of hlBook.entries()) {
    const lt = lighterBook.get(coin);
    if (!lt) continue;
    if (hl.vol_24h_usd < minVolumeUsd) continue;

    const [longLeg, shortLeg] = hl.apr_pct <= lt.apr_pct ? [hl, lt] : [lt, hl];
    const grossAprPct = Number((shortLeg.apr_pct - longLeg.apr_pct).toFixed(2));
    if (grossAprPct < minAprPct) continue;

    const rtMakerBps = Number((2 * (longLeg.maker_bps + shortLeg.maker_bps)).toFixed(2));
    const rtTakerBps = Number((2 * (longLeg.taker_bps + shortLeg.taker_bps)).toFixed(2));
    const hourlyEdgeBps = (grossAprPct / (24 * 365)) * 100;
    const breakevenMakerH = hourlyEdgeBps > 0 ? Number((rtMakerBps / hourlyEdgeBps).toFixed(1)) : 9999;
    const breakevenTakerH = hourlyEdgeBps > 0 ? Number((rtTakerBps / hourlyEdgeBps).toFixed(1)) : 9999;
    const estDaily1k1x = Number(((grossAprPct / 100 / 365) * 1000).toFixed(2));
    const bothLegsPay = longLeg.apr_pct < 0 && shortLeg.apr_pct > 0;

    opportunities.push({
      coin,
      gross_apr_pct: grossAprPct,
      hourly_edge_bps: Number(hourlyEdgeBps.toFixed(3)),
      both_legs_pay: bothLegsPay,
      long_venue: longLeg.venue,
      long_symbol: longLeg.raw_symbol,
      long_apr_pct: longLeg.apr_pct,
      short_venue: shortLeg.venue,
      short_symbol: shortLeg.raw_symbol,
      short_apr_pct: shortLeg.apr_pct,
      hyperliquid_vol_24h_usd: hl.vol_24h_usd,
      roundtrip_fee_bps_maker: rtMakerBps,
      roundtrip_fee_bps_taker: rtTakerBps,
      breakeven_hours_maker: breakevenMakerH,
      breakeven_hours_taker: breakevenTakerH,
      est_daily_usd_per_1k_1x: estDaily1k1x,
      no_kyc_dex_pair: true,
      action: `LONG ${longLeg.venue} (${longLeg.raw_symbol}) / SHORT ${shortLeg.venue} (${shortLeg.raw_symbol})`,
    });
  }

  opportunities.sort((a, b) => b.gross_apr_pct - a.gross_apr_pct || a.breakeven_hours_maker - b.breakeven_hours_maker);
  const scanMs = Number((performance.now() - t0).toFixed(2));
  const now = new Date();

  return {
    tool: "funding_arb_preview",
    tier: "free_preview",
    timestamp_sydney: sydneyTime(now),
    timestamp_utc: now.toISOString(),
    venues_scanned: ["hyperliquid", "lighter"],
    venue_status: venueStatus,
    filters: { min_apr_pct: minAprPct, min_volume_usd: minVolumeUsd, max_results: maxResults },
    total_matches: opportunities.length,
    top_spreads: opportunities.slice(0, maxResults),
    scan_ms: scanMs,
    upgrade_pro: {
      tool: "funding_arbitrage_pro",
      endpoint: `${oracleBaseUrl}/v1/alpha/funding-arbitrage`,
      price_usd: 0.05,
      adds: "Adds dYdX v4 + Paradex + Binance/Bybit, mark-price basis edge, up to 30 results, and an Ed25519 cryptographic attestation receipt.",
    },
    disclaimer: "Live public DEX funding telemetry only. Funding flips dynamically and leveraged positions carry liquidation risk.",
  };
}

/* ------------------------- FREE TOOL 2: x402_endpoint_probe ------------------------- */

export async function runX402EndpointProbe(args = {}, config = {}) {
  const targetUrl = String(args.target_url || "").trim();
  if (!targetUrl) {
    throw new Error("target_url is required");
  }
  const method = String(args.method || "POST").toUpperCase();
  if (method !== "POST" && method !== "GET") {
    throw new Error("method must be POST or GET");
  }
  const expectedMaxUsd = args.expected_max_usd !== undefined && args.expected_max_usd !== null
    ? Number(args.expected_max_usd)
    : null;
  const checkWellKnown = args.check_well_known !== false;

  const allowPrivateUrls = Boolean(config.allowPrivateUrls);
  const fetchImpl = config.fetchImpl || globalThis.fetch;
  const lookupFn = config.lookupFn || dns.lookup;
  const timeoutMs = config.timeoutMs || 10000;
  const oracleBaseUrl = (config.oracleBaseUrl || process.env.SOVEREIGN_ORACLE_URL || DEFAULT_ORACLE_BASE_URL).replace(/\/+$/, "");

  const validated = await assertPublicUrl(targetUrl, { allowPrivateUrls, lookupFn });
  const parsedUrl = new URL(validated);
  const host = parsedUrl.hostname.replace(/\.+$/, "").toLowerCase();
  const origin = parsedUrl.origin;

  const riskFlags = [];
  const sybilFlag = SYBIL_HOSTS.has(host);
  if (sybilFlag) riskFlags.push("known_sybil_cluster_host");

  const t0 = performance.now();
  const { finalUrl, response } = await safeFetch(validated, {
    method,
    headers: method === "POST" ? { "Content-Type": "application/json", Accept: "application/json" } : { Accept: "application/json" },
    body: method === "POST" ? JSON.stringify({}) : undefined,
    timeoutMs,
    allowPrivateUrls,
    fetchImpl,
    lookupFn,
  });
  const latencyMs = Number((performance.now() - t0).toFixed(2));

  let bodyJson = null;
  try {
    const rawText = (await response.text()).slice(0, 16384);
    if (rawText.trim().startsWith("{")) {
      bodyJson = JSON.parse(rawText);
    }
  } catch {
    bodyJson = null;
  }

  const parsedQuote = parseX402Quote(response.headers, bodyJson);

  if (response.status !== 402) {
    riskFlags.push(`non_402_status_${response.status}`);
  } else {
    if (!parsedQuote.x402_compliant && !parsedQuote.mpp_header_present) {
      riskFlags.push("missing_or_invalid_payment_challenge");
    }
    if (parsedQuote.x402_compliant && !parsedQuote.has_bazaar_extension) {
      riskFlags.push("missing_bazaar_extension");
    }
  }

  if (expectedMaxUsd !== null && parsedQuote.price_usd !== null && parsedQuote.price_usd > expectedMaxUsd) {
    riskFlags.push("price_exceeds_expected_max");
  }

  const discovery = {
    agent_card: null,
    mcp_server_card: null,
    erc8004_registration: null,
    well_known_x402: null,
  };

  if (checkWellKnown) {
    const checks = [
      ["agent_card", "/.well-known/agent-card.json"],
      ["mcp_server_card", "/.well-known/mcp/server-card.json"],
      ["erc8004_registration", "/.well-known/agent-registration.json"],
      ["well_known_x402", "/.well-known/x402"],
    ];
    await Promise.all(
      checks.map(async ([key, path]) => {
        try {
          const { response: dResp } = await safeFetch(`${origin}${path}`, {
            method: "GET",
            timeoutMs: Math.min(4000, timeoutMs),
            allowPrivateUrls,
            fetchImpl,
            lookupFn,
          });
          discovery[key] = dResp.status === 200;
        } catch {
          discovery[key] = false;
        }
      })
    );
  }

  const isCompliant = response.status === 402 && (parsedQuote.x402_compliant || parsedQuote.mpp_header_present);
  let trustVerdict = "FAIL";
  if (isCompliant && !sybilFlag && !riskFlags.includes("price_exceeds_expected_max")) {
    trustVerdict = riskFlags.length === 0 ? "PASS" : "WARN";
  }

  return {
    tool: "x402_endpoint_probe",
    tier: "free_probe",
    target_url: finalUrl,
    method,
    http_status: response.status,
    x402_compliant: parsedQuote.x402_compliant,
    mpp_header_present: parsedQuote.mpp_header_present,
    protocol_version: parsedQuote.protocol_version,
    scheme: parsedQuote.scheme,
    network: parsedQuote.network,
    asset: parsedQuote.asset,
    amount_atomic: parsedQuote.amount_atomic,
    price_usd: parsedQuote.price_usd,
    pay_to: parsedQuote.pay_to,
    has_bazaar_extension: parsedQuote.has_bazaar_extension,
    mpp_challenge: parsedQuote.mpp_challenge,
    quote_source: parsedQuote.quote_source,
    sybil_host_flag: sybilFlag,
    discovery_checks: discovery,
    latency_ms: latencyMs,
    trust_verdict: trustVerdict,
    risk_flags: riskFlags,
    upgrade_pro: {
      tool: "seller_arbitrage_audit",
      endpoint: `${oracleBaseUrl}/v1/x402/seller-arbitrage-audit`,
      price_usd: 0.025,
      adds: "Benchmarks up to 5 competing sellers in parallel with Sybil payTo clustering detection and an Ed25519-signed routing verdict.",
    },
  };
}

/* ------------------------- 5 PAID PRO TOOLS ROUTER ------------------------- */

const HOW_TO_PAY = {
  x402: {
    x402_option:
      "Sign an EIP-3009 USDC transferWithAuthorization matching x402_quote, base64-encode the x402 payment payload, and pass it via the tool argument 'payment_header' or env var SOVEREIGN_PAYMENT_HEADER.",
  },
  mpp: {
    mpp_option:
      "Or sign a Tempo MPP credential matching mpp_challenge and pass it via 'authorization_payment' or env var SOVEREIGN_AUTHORIZATION_PAYMENT (sent as 'Authorization: Payment ...').",
  },
};

const AFTER_SENDING =
  "The credential was sent, so the payment may have been taken. Check the wallet or the seller's receipt before you sign another one.";

const WHILE_UNAVAILABLE =
  "No payment was sent. Do not sign one until this tool answers payment_required again. The free tools funding_arb_preview and x402_endpoint_probe work without this server.";

function stripPaymentArgs(args) {
  const clean = {};
  for (const [k, v] of Object.entries(args || {})) {
    if (k === "payment_header" || k === "authorization_payment") continue;
    if (v !== undefined) clean[k] = v;
  }
  return clean;
}

/** One POST to the paid server. The time limit covers the whole answer, and a redirect is never followed. */
async function postOnce(fetchImpl, url, headers, body, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetchImpl(url, { method: "POST", headers, body, redirect: "manual", signal: controller.signal });
    const rawText = await resp.text();
    let parsedBody = null;
    try {
      parsedBody = rawText ? JSON.parse(rawText) : null;
    } catch {
      parsedBody = { raw_text: rawText.slice(0, 4000) };
    }
    return { status: resp.status, ok: resp.ok, headers: resp.headers, body: parsedBody };
  } finally {
    clearTimeout(timer);
  }
}

/** Why no answer came, in plain words. fetch() itself says only "fetch failed" and keeps the reason in `cause`. */
function noAnswerReason(err, timeoutMs) {
  if (err?.name === "AbortError") {
    return `The paid server did not answer within ${timeoutMs / 1000} seconds.`;
  }
  return `The paid server did not answer (${err?.cause?.code || err?.cause?.message || err?.message || err}).`;
}

/** True for the answers of a gateway that finds no server behind it: 502 to 504, and Cloudflare's 520 to 530. */
function isGatewayError(status) {
  return (status >= 502 && status <= 504) || (status >= 520 && status <= 530);
}

/** Why an amount must not be paid, as {status, reason}, or null when it is within the limit. */
function priceProblem(label, usd, limitUsd) {
  if (usd === null) {
    return { status: "price_unknown", reason: `${label} can't be read in US dollars.` };
  }
  if (usd > limitUsd) {
    return { status: "price_above_limit", reason: `${label} is $${usd}, above the limit of $${limitUsd} for one call.` };
  }
  return null;
}

function describeQuote(quote, headers) {
  return {
    x402_quote: {
      x402_compliant: quote.x402_compliant,
      protocol_version: quote.protocol_version,
      scheme: quote.scheme,
      network: quote.network,
      asset: quote.asset,
      amount_atomic: quote.amount_atomic,
      pay_to: quote.pay_to,
      has_bazaar_extension: quote.has_bazaar_extension,
      raw: quote.raw_decoded_quote,
    },
    mpp_challenge: quote.mpp_challenge,
    payment_required_header: headers.get("payment-required") || headers.get("x-payment-required") || null,
    www_authenticate_header: headers.get("www-authenticate") || null,
  };
}

/**
 * Asks for the price first, without a credential. The credential goes out only when the live
 * price and the signed amount are within the limit, and only to the configured server.
 */
export async function runPaidOracleTool(toolName, args = {}, config = {}) {
  const route = PAID_ROUTE_MAP[toolName];
  if (!route) {
    throw new Error(`Unknown paid oracle tool: ${toolName}`);
  }

  const oracleBaseUrl = (config.oracleBaseUrl || process.env.SOVEREIGN_ORACLE_URL || DEFAULT_ORACLE_BASE_URL).replace(/\/+$/, "");
  const endpointUrl = paidEndpointUrl(oracleBaseUrl, route.path);
  const credential = selectCredential(args, config);
  const limitUsd = priceLimitUsd(route.listedPriceUsd, config);
  const fetchImpl = config.fetchImpl || globalThis.fetch;
  const timeoutMs = config.timeoutMs || 20000;

  const headers = {
    "Content-Type": "application/json",
    Accept: "application/json",
    "User-Agent": USER_AGENT,
  };
  const body = JSON.stringify(stripPaymentArgs(args));

  const t0 = performance.now();
  const outcome = (status, answer, details) => ({
    status,
    tool: toolName,
    endpoint: endpointUrl,
    http_status: answer?.status ?? null,
    ...details,
    latency_ms: Number((performance.now() - t0).toFixed(2)),
  });

  const unavailable = (answer, error) =>
    outcome("server_unavailable", answer, { credential_sent: false, error, next_step: WHILE_UNAVAILABLE });

  let asked;
  try {
    asked = await postOnce(fetchImpl, endpointUrl, headers, body, timeoutMs);
  } catch (err) {
    return unavailable(null, noAnswerReason(err, timeoutMs));
  }
  if (isGatewayError(asked.status)) {
    return unavailable(asked, `The address answers, but the paid server behind it does not (HTTP ${asked.status}).`);
  }
  if (asked.ok) {
    return outcome("completed_unpaid", asked, { credential_sent: false, data: asked.body });
  }
  if (asked.status !== 402) {
    return outcome("upstream_error", asked, { credential_sent: false, error: asked.body });
  }

  const quote = parseX402Quote(asked.headers, asked.body);
  const live = livePricesUsd(quote);
  const prices = { listed_price_usd: route.listedPriceUsd, price_limit_usd: limitUsd };

  if (!credential) {
    const offered = Object.keys(live).filter((rail) => live[rail] !== undefined);
    const payable = offered.filter((rail) => !priceProblem("", live[rail], limitUsd));
    const livePriceUsd = live[payable[0] ?? offered[0]] ?? null;
    const problem = payable.length ? null : priceProblem("The live price", livePriceUsd, limitUsd);
    return outcome("payment_required", asked, {
      credential_sent: false,
      ...prices,
      live_price_usd: livePriceUsd,
      warning: problem && `${problem.reason} Do not sign a payment for it: it would not be sent.`,
      ...describeQuote(quote, asked.headers),
      how_to_pay: payable.length ? Object.assign({}, ...payable.map((rail) => HOW_TO_PAY[rail])) : null,
    });
  }

  // A server that names a price only in its x402 quote still says what this call costs.
  const livePriceUsd = (credential.rail === "mpp" && live.mpp !== undefined ? live.mpp : live.x402) ?? null;
  const signedUsd = signedAmountUsd(credential);
  Object.assign(prices, { live_price_usd: livePriceUsd, signed_amount_usd: signedUsd ?? null });

  const problem =
    priceProblem("The live price", livePriceUsd, limitUsd) ??
    (signedUsd === undefined ? null : priceProblem("The signed amount", signedUsd, limitUsd));
  if (problem) {
    return outcome(problem.status, asked, {
      credential_sent: false,
      reason: `${problem.reason} The payment credential was not sent.`,
      ...prices,
      ...describeQuote(quote, asked.headers),
    });
  }

  refuseIfStopped(config); // a stop may have come since the price question

  const sent = { credential_sent: true, ...prices };
  let paid;
  try {
    paid = await postOnce(fetchImpl, endpointUrl, { ...headers, ...credential.headers }, body, timeoutMs);
  } catch (err) {
    return outcome("payment_unconfirmed", null, { ...sent, error: noAnswerReason(err, timeoutMs), next_step: AFTER_SENDING });
  }
  if (paid.status === 402) {
    return outcome("payment_refused", paid, { ...sent, error: paid.body, next_step: AFTER_SENDING });
  }
  if (!paid.ok) {
    return outcome("upstream_error", paid, { ...sent, error: paid.body, next_step: AFTER_SENDING });
  }
  return outcome("settled", paid, {
    ...sent,
    payment_receipt_header:
      paid.headers.get("payment-response") ||
      paid.headers.get("x-payment-response") ||
      paid.headers.get("payment-receipt") ||
      null,
    data: paid.body,
  });
}

/* ------------------------- Master Dispatcher ------------------------- */

export async function executeTool(name, args = {}, config = {}) {
  refuseIfStopped(config);
  if (name === "funding_arb_preview") {
    return runFundingArbPreview(args, config);
  }
  if (name === "x402_endpoint_probe") {
    return runX402EndpointProbe(args, config);
  }
  if (Object.prototype.hasOwnProperty.call(PAID_ROUTE_MAP, name)) {
    return runPaidOracleTool(name, args, config);
  }
  const err = new Error(`Unknown tool: ${name}`);
  err.code = -32602;
  throw err;
}
