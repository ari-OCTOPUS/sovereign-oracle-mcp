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

import { createHash } from "node:crypto";

import { checkArguments } from "./arguments.mjs";
import { refuseIfStopped, sydneyTime } from "./host.mjs";
import {
  isPaymentReceipt,
  livePricesUsd,
  offeredPricesUsd,
  paidEndpointUrl,
  parseX402Quote,
  priceLimitUsd,
  selectCredential,
  signedAmountUsd,
} from "./payments.mjs";
import { safeFetch } from "./public_fetch.mjs";

export { decodeBase64Json, parseWwwAuthenticatePayment, parseX402Quote } from "./payments.mjs";
export { assertPublicUrl, isPrivateOrReservedIp, safeFetch } from "./public_fetch.mjs";

export const PACKAGE_VERSION = "1.2.0";
export const DEFAULT_ORACLE_BASE_URL = "https://x402.master-painting.com";
export const DEFAULT_HYPERLIQUID_URL = "https://api.hyperliquid.xyz/info";
export const DEFAULT_LIGHTER_URL = "https://mainnet.zklighter.elliot.ai/api/v1/funding-rates";

const USER_AGENT = `sovereign-oracle-mcp/${PACKAGE_VERSION} (+https://github.com/ari-OCTOPUS/sovereign-oracle-mcp)`;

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
      "[FREE] SSRF-hardened probe for any public HTTP/HTTPS x402 or Tempo MPP endpoint. Checks HTTP 402 response, decodes PAYMENT-REQUIRED / X-PAYMENT-REQUIRED base64 quote, inspects WWW-Authenticate: Payment (MPP) challenges, compares every offered price with expected_max_usd, and checks /.well-known agent discovery manifests. trust_verdict is about the offer, not about who the seller is.",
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
          description: "The most you would pay for one call, in US dollars. FAIL when any offered price is higher, and never PASS when one can't be read. Always give it before you pay.",
        },
        check_well_known: {
          type: "boolean",
          default: true,
          description: "Also check /.well-known/agent-card.json, mcp/server-card.json, agent-registration.json and x402 (default: true).",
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
      "[PAID $0.050 USDC via x402/MPP] Independent ERC-8183 & Virtuals ACP escrow deliverable evaluator via Sovereign Oracle (Python sandbox assertions, required JSON keys, Sydney physical-edge URL livecheck, or Base token claim) with Ed25519 APPROVE/REJECT receipt.",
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
      "[PAID $0.050 USDC via x402/MPP] Delta-neutral perp funding arbitrage oracle via Sovereign Oracle for 4 venues (Hyperliquid + dYdX v4 + Paradex + Lighter), or 6 with dex_only false (plus Binance + Bybit), exact mark-price basis edge, round-trip fee drag & Ed25519 receipt.",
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

/* ------------------------- Symbol Helper ------------------------- */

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

/* ------------------------- FREE TOOL 1: funding_arb_preview ------------------------- */

/** A number that a venue gave, also as text. null when it gave none: an unknown rate is not 0. */
function readNumber(value) {
  const number = typeof value === "string" && value.trim() ? Number(value) : value;
  return Number.isFinite(number) ? number : null;
}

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
      const fr1h = readNumber(ctx.funding);
      if (!rawName || meta.isDelisted || fr1h === null || !(readNumber(ctx.markPx) > 0)) continue;
      const vol24h = readNumber(ctx.dayNtlVlm);

      out.set(normalizeSymbol(rawName).coin, {
        venue: "hyperliquid",
        raw_symbol: rawName,
        apr_pct: Number((fr1h * 24 * 365 * 100).toFixed(2)),
        vol_24h_usd: vol24h === null ? null : Number(vol24h.toFixed(2)),
        maker_bps: 1.5,
        taker_bps: 4.5,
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
      const fr8h = readNumber(row?.rate);
      if (!rawSym || fr8h === null) continue;
      out.set(normalizeSymbol(rawSym).coin, {
        venue: "lighter",
        raw_symbol: rawSym,
        apr_pct: Number((fr8h * 3 * 365 * 100).toFixed(2)),
        maker_bps: 0.0,
        taker_bps: 0.0,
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
    if ((hl.vol_24h_usd ?? 0) < minVolumeUsd) continue; // an unknown volume passes no filter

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
      adds: "Adds dYdX v4 + Paradex, and Binance + Bybit with dex_only false, mark-price basis edge, up to 30 results, and an Ed25519 cryptographic attestation receipt.",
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
  const lookupFn = config.lookupFn;
  const timeoutMs = config.timeoutMs || 10000;
  const oracleBaseUrl = (config.oracleBaseUrl || process.env.SOVEREIGN_ORACLE_URL || DEFAULT_ORACLE_BASE_URL).replace(/\/+$/, "");

  const riskFlags = [];
  const headers = { "User-Agent": USER_AGENT, Accept: "application/json" };

  const t0 = performance.now();
  const { finalUrl, response, unencrypted } = await safeFetch(targetUrl, {
    method,
    headers: method === "POST" ? { ...headers, "Content-Type": "application/json" } : headers,
    body: method === "POST" ? "{}" : undefined,
    timeoutMs,
    allowPrivateUrls,
    lookupFn,
  });
  const latencyMs = Number((performance.now() - t0).toFixed(2));

  let bodyJson = null;
  try {
    const rawText = await response.text();
    if (rawText.trim().startsWith("{")) {
      bodyJson = JSON.parse(rawText);
    }
  } catch {
    bodyJson = null;
  }

  const parsedQuote = parseX402Quote(response.headers, bodyJson);
  const hasOffer = parsedQuote.x402_compliant || parsedQuote.mpp_challenges.some(Boolean);

  if (response.status !== 402) {
    riskFlags.push(`non_402_status_${response.status}`);
  } else {
    if (!hasOffer) {
      riskFlags.push("missing_or_invalid_payment_challenge");
    }
    if (parsedQuote.x402_compliant && !parsedQuote.has_bazaar_extension) {
      riskFlags.push("missing_bazaar_extension");
    }
  }

  if (unencrypted) riskFlags.push("plain_http");

  const pricesUsd = offeredPricesUsd(parsedQuote, bodyJson);
  const knownPricesUsd = pricesUsd.filter((usd) => usd !== null);
  const allKnown = knownPricesUsd.length > 0 && knownPricesUsd.length === pricesUsd.length;
  if (expectedMaxUsd !== null) {
    // Written this way round, a cap that isn't a number lets nothing pass.
    if (knownPricesUsd.some((usd) => !(usd <= expectedMaxUsd))) riskFlags.push("price_exceeds_expected_max");
    if (knownPricesUsd.length < pricesUsd.length) riskFlags.push("price_unreadable");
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
          const { response: dResp } = await safeFetch(new URL(path, targetUrl), {
            headers,
            timeoutMs: Math.min(4000, timeoutMs),
            allowPrivateUrls,
            lookupFn,
          });
          discovery[key] = dResp.status === 200;
        } catch {
          discovery[key] = false;
        }
      })
    );
  }

  const isCompliant = response.status === 402 && hasOffer;
  const isUnsafe = riskFlags.includes("price_exceeds_expected_max") || riskFlags.includes("plain_http");
  let trustVerdict = "FAIL";
  if (isCompliant && !isUnsafe) {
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
    price_usd: allKnown ? Math.max(...knownPricesUsd) : null,
    prices_usd: pricesUsd,
    pay_to: parsedQuote.pay_to,
    has_bazaar_extension: parsedQuote.has_bazaar_extension,
    mpp_challenge: parsedQuote.mpp_challenge,
    quote_source: parsedQuote.quote_source,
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
      "Or sign a Tempo MPP credential matching mpp_challenge, or another challenge in www_authenticate_header, and pass it via 'authorization_payment' or env var SOVEREIGN_AUTHORIZATION_PAYMENT (sent as 'Authorization: Payment ...').",
  },
};

const AFTER_SENDING =
  "The credential was sent, so the payment may have been taken. Check the wallet or the seller's receipt before you sign another one.";

const WHILE_UNAVAILABLE =
  "No payment was sent. Do not sign one until this tool answers payment_required again. The free tools funding_arb_preview and x402_endpoint_probe work without this server.";

/** What the paid server gets to see: the arguments that were given, without the payment. */
function stripPaymentArgs(args) {
  const { payment_header: _x402, authorization_payment: _mpp, ...others } = args;
  return Object.fromEntries(Object.entries(others).filter(([, value]) => value !== undefined && value !== null));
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

  const body = JSON.stringify(stripPaymentArgs(args));
  const headers = {
    "Content-Type": "application/json",
    "Content-Digest": `sha-256=:${createHash("sha256").update(body).digest("base64")}:`, // RFC 9530; shows that this is the text that was paid for
    Accept: "application/json",
    "User-Agent": USER_AGENT,
  };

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
  const receipt =
    paid.headers.get("payment-response") ||
    paid.headers.get("x-payment-response") ||
    paid.headers.get("payment-receipt") ||
    null;
  const result = { ...sent, payment_receipt_header: receipt, data: paid.body };
  if (!isPaymentReceipt(receipt)) {
    const reason = "The answer has no receipt that confirms the payment.";
    return outcome("completed_unconfirmed", paid, { ...result, reason, next_step: AFTER_SENDING });
  }
  return outcome("settled", paid, result);
}

/* ------------------------- Master Dispatcher ------------------------- */

export async function executeTool(name, args = {}, config = {}) {
  refuseIfStopped(config);
  const definition = TOOL_DEFINITIONS.find((tool) => tool.name === name);
  if (!definition) {
    const err = new Error(`Unknown tool: ${name}`);
    err.code = -32602;
    throw err;
  }
  checkArguments(definition.inputSchema, args);
  if (name === "funding_arb_preview") {
    return runFundingArbPreview(args, config);
  }
  if (name === "x402_endpoint_probe") {
    return runX402EndpointProbe(args, config);
  }
  return runPaidOracleTool(name, args, config);
}
