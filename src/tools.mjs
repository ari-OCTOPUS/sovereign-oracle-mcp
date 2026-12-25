/**
 * The tools of the Sovereign Oracle MCP server, without dependencies.
 *
 * 2 free tools:
 *   1. funding_arb_preview      — funding rates on Hyperliquid and Lighter, compared
 *   2. x402_endpoint_probe      — what a paid endpoint asks for, without paying
 *
 * 5 paid tools (they need the server at https://x402.master-painting.com to be up):
 *   3. rug_liquidity_forensics  — POST /v1/base/rug-liquidity-forensics ($0.035 USDC)
 *   4. erc8183_evaluate_deliverable — POST /v1/erc8183/evaluate-deliverable ($0.050 USDC)
 *   5. funding_arbitrage_pro    — POST /v1/alpha/funding-arbitrage ($0.050 USDC)
 *   6. seller_arbitrage_audit   — POST /v1/x402/seller-arbitrage-audit ($0.025 USDC)
 *   7. verify_code_sandbox      — POST /v1/verify-code ($0.010 USDC)
 */

import { createHash, createHmac, randomBytes } from "node:crypto";

import { checkArguments } from "./arguments.mjs";
import { refuseIfStopped, sydneyTime } from "./host.mjs";
import {
  decodeBase64Json,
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

export const PACKAGE_VERSION = "1.3.0";
export const DEFAULT_ORACLE_BASE_URL = "https://x402.master-painting.com";
export const DEFAULT_HYPERLIQUID_URL = "https://api.hyperliquid.xyz/info";
export const DEFAULT_LIGHTER_URL = "https://mainnet.zklighter.elliot.ai/api/v1/funding-rates";

const USER_AGENT = `sovereign-oracle-mcp/${PACKAGE_VERSION} (+https://github.com/ari-OCTOPUS/sovereign-oracle-mcp)`;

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

const UNTIL_PAID = "Without a payment, this tool only tells its live price.";

/** An agent chooses a tool, and pays for it, by these words. So they promise only what the tool does. */
export const TOOL_DEFINITIONS = [
  // -------------------- 2 free tools --------------------
  {
    name: "funding_arb_preview",
    description:
      "[FREE] Compares the funding rates of perpetual futures on Hyperliquid and Lighter, coin by coin and made yearly: where to be long and where short, the gross yearly difference, the published fees, and the hours until they are earned back. Public data, no key, no payment. Not advice: rates turn within hours, and a leveraged leg can be liquidated.",
    inputSchema: {
      type: "object",
      properties: {
        min_apr_pct: {
          type: "number",
          default: 15,
          minimum: 0,
          maximum: 10000,
          description: "The smallest yearly difference to list, in per cent. It is gross: fees are not taken off (default: 15).",
        },
        min_volume_usd: {
          type: "number",
          default: 250000,
          minimum: 0,
          maximum: 1000000000,
          description: "What each of the two markets must have traded in the last 24 hours, in US dollars (default: 250000).",
        },
        max_results: {
          type: "integer",
          default: 5,
          minimum: 1,
          maximum: 10,
          description: "The most spreads to list (1-10, default: 5).",
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "x402_endpoint_probe",
    description:
      "[FREE] Asks an x402 or Tempo MPP endpoint for its price, without paying. Shows every way to pay with its price in US dollars, compares each one with expected_max_usd, and looks for the discovery pages under /.well-known. Reaches only public addresses. trust_verdict is about the offer, not about who the seller is.",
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
          description: "How to ask. POST sends an empty JSON object (default: POST).",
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

  // -------------------- 5 paid tools --------------------
  {
    name: "rug_liquidity_forensics",
    description: `[PAID $0.035 USDC via x402/MPP] Can this Base token be sold again, and at what cost? Compares Honeypot.is (trial buy and sale), GoPlus (taxes, owner's rights, holders, locked liquidity), DexScreener and the contract's code. Verdict SAFE_TO_ROUTE, CAUTION, CAUTION_HIGH_TAX (5% or more) or DO_NOT_TRADE, with the reasons, signed. What nobody knows is listed as unknown. ${UNTIL_PAID}`,
    inputSchema: {
      type: "object",
      required: ["token_address"],
      properties: {
        token_address: {
          type: "string",
          pattern: "^0x[a-fA-F0-9]{40}$",
          description: "The token's contract on Base Mainnet (0x and 40 hex digits).",
        },
        ...PAYMENT_ARG_PROPS,
      },
      additionalProperties: false,
    },
  },
  {
    name: "erc8183_evaluate_deliverable",
    description: `[PAID $0.050 USDC via x402/MPP] Checks an agent's work against rules that you give: a Python program with your assertions, a JSON object with required keys, a web page with expected words, or a Base token that passes rug_liquidity_forensics. Returns APPROVE or REJECT with every check, signed. Meant for escrow after ERC-8183 or Virtuals ACP; it writes nothing to a chain. It knows only your rules: APPROVE doesn't mean that the work is good. ${UNTIL_PAID}`,
    inputSchema: {
      type: "object",
      required: ["deliverable_type"],
      properties: {
        job_id: {
          type: "string",
          description: "The job's number at the escrow. The answer repeats it, and that is all.",
        },
        deliverable_type: {
          type: "string",
          enum: ["python_code", "json_payload", "url_livecheck", "token_claim"],
          description: "What was delivered: Python code, a JSON object, a web page, or a token on Base.",
        },
        deliverable: {
          description:
            "The work itself: the code, or the JSON object, which may also be written as a text. For a page or a token its address, if target_url or token_address isn't given.",
        },
        required_keys: {
          type: "array",
          items: { type: "string" },
          description: "For json_payload: keys that must be there, and not be empty.",
        },
        test_assertions: {
          type: "string",
          description: "For python_code: lines that run after the code, such as assert f(2) == 4.",
        },
        expected_stdout: {
          type: "string",
          description: "For python_code: what must stand in its output.",
        },
        target_url: {
          type: "string",
          description: "For url_livecheck: public address of the page.",
        },
        expected_substring: {
          type: "string",
          description: "For url_livecheck: words that must stand on the page. Capitals and line breaks don't matter.",
        },
        token_address: {
          type: "string",
          description: "For token_claim: the token's contract on Base Mainnet (0x and 40 hex digits).",
        },
        allow_high_risk: {
          type: "boolean",
          default: false,
          description: "For token_claim: also approve the verdicts CAUTION and CAUTION_HIGH_TAX (default: false).",
        },
        ...PAYMENT_ARG_PROPS,
      },
      additionalProperties: false,
    },
  },
  {
    name: "funding_arbitrage_pro",
    description: `[PAID $0.050 USDC via x402/MPP] Like funding_arb_preview, for Hyperliquid, dYdX, Paradex and Lighter (dex_only false adds Binance and Bybit), with the price gap between the venues and up to 30 spreads, signed. Not advice: rates turn within hours, and a leveraged leg can be liquidated. ${UNTIL_PAID}`,
    inputSchema: {
      type: "object",
      properties: {
        min_net_apr_pct: {
          type: "number",
          default: 20,
          minimum: 1,
          maximum: 10000,
          description:
            "The smallest yearly difference to list, in per cent. Despite the name it is gross: fees are not taken off (default: 20).",
        },
        min_volume_usd: {
          type: "number",
          default: 500000,
          minimum: 0,
          maximum: 1000000000,
          description:
            "One of the two markets has traded this much in 24 hours, in US dollars, and neither is known to have traded under 15% of it (default: 500000).",
        },
        dex_only: {
          type: "boolean",
          default: true,
          description:
            "true: only the four venues that ask for no identity papers. false: Binance and Bybit too (default: true).",
        },
        max_results: {
          type: "integer",
          default: 15,
          minimum: 1,
          maximum: 30,
          description: "The most spreads to list (1-30, default: 15).",
        },
        ...PAYMENT_ARG_PROPS,
      },
      additionalProperties: false,
    },
  },
  {
    name: "seller_arbitrage_audit",
    description: `[PAID $0.025 USDC via x402/MPP] Compares 1 to 5 paid endpoints (x402 or Tempo MPP) side by side: prices, receiving wallets, answer time and faults of each offer, and the cheapest one that passes, signed. Wallets that are paid by several hosts are listed. It compares offers, not the quality of what is sold. ${UNTIL_PAID}`,
    inputSchema: {
      type: "object",
      required: ["urls"],
      properties: {
        urls: {
          type: "array",
          minItems: 1,
          maxItems: 5,
          items: { type: "string" },
          description: "Public addresses of the paid endpoints (1 to 5).",
        },
        method: {
          type: "string",
          enum: ["GET", "POST"],
          default: "POST",
          description: "How to ask them. POST sends an empty JSON object (default: POST).",
        },
        expected_max_usd: {
          type: "number",
          minimum: 0,
          maximum: 1000,
          description: "The most that one call may cost, in US dollars. A dearer offer fails.",
        },
        ...PAYMENT_ARG_PROPS,
      },
      additionalProperties: false,
    },
  },
  {
    name: "verify_code_sandbox",
    description: `[PAID $0.010 USDC via x402/MPP] Runs a short Python 3 program on the paid server and returns what it printed and its exit code, signed. The program has no files, no network and no other programs, at most 10 seconds and 256 MB, and can import only modules such as math, json, re, hashlib, datetime and statistics. ${UNTIL_PAID}`,
    inputSchema: {
      type: "object",
      required: ["code"],
      properties: {
        code: {
          type: "string",
          description: "The program, in Python 3. What it prints is the answer.",
        },
        timeout_sec: {
          type: "integer",
          default: 3,
          minimum: 1,
          maximum: 10,
          description: "Stop it after this many seconds (1-10, default: 3).",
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

/* ------------------------- Free tool 1: funding_arb_preview ------------------------- */

const VENUE_SUFFIX = /(?<=.)-(USDT?-PERP|USDT?|PERP)$|(?<=.)USDT$|(?<=...)USD$/;
const SCALED_NAME = /^(k|1000000|10000|1000)([A-Z0-9]+)$/;

/**
 * The coin that a venue's market is about, and how many coins its price is for.
 * Only a small k means a thousand (kPEPE). A capital K belongs to the name (KITE, KORU).
 */
export function normalizeSymbol(rawSymbol) {
  const name = String(rawSymbol ?? "").trim().replace(VENUE_SUFFIX, "");
  const [, units, coin] = SCALED_NAME.exec(name) ?? [];
  if (coin) return { coin, scale: units === "k" ? 1000 : Number(units) };
  return { coin: name.replace(/[-/]/g, "").toUpperCase(), scale: 1 };
}

/** Fees for one order in basis points: each venue's lowest tier, in its own documentation. */
const FEES_READ_ON = "25 December 2026";
const FEES_BPS = {
  hyperliquid: { maker: 1.5, taker: 4.5 },
  lighter: { maker: 0, taker: 0 },
};

/** A coin doesn't cost 10% more on another venue. Those are two coins with one name. */
const MOST_PRICE_RATIO = 1.1;

const round = (number, digits) => Number(number.toFixed(digits));

/** A number that a venue gave, also as text. null when it gave none: an unknown rate is not 0. */
function readNumber(value) {
  const number = typeof value === "string" && value.trim() ? Number(value) : value;
  return Number.isFinite(number) ? number : null;
}

const readList = (value) => (Array.isArray(value) ? value : []);

/** What a venue answers. The time limit covers all of it. */
async function askVenue(fetchImpl, timeoutMs, url, { headers, ...options } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetchImpl(url, {
      ...options,
      headers: { ...headers, "User-Agent": USER_AGENT },
      signal: controller.signal,
    });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    return await resp.json();
  } finally {
    clearTimeout(timer);
  }
}

/** Hyperliquid's markets that are open. Its rates are for one hour. */
async function askHyperliquid(url, ask) {
  const [about, states] = readList(
    await ask(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ type: "metaAndAssetCtxs" }),
    })
  );
  const now = readList(states);
  return readList(about?.universe)
    .map((market, i) => ({ ...market, ...now[i] }))
    .filter(({ isDelisted }) => !isDelisted)
    .map(({ name, funding, markPx, dayNtlVlm }) => ({ name, rate: funding, hours: 1, price: markPx, volume: dayNtlVlm }));
}

/**
 * Lighter's markets that are open. Its rates are for eight hours, and stand in one list. Whether a market is open,
 * what it costs and how much is traded stands in another, at the same place.
 */
async function askLighter(url, ask) {
  const [rates, details] = await Promise.all([ask(url), ask(new URL("orderBookDetails?filter=perp", url).href)]);
  const open = new Map(
    readList(details?.order_book_details)
      .filter((market) => market?.status === "active")
      .map((market) => [market.market_id, market])
  );
  return readList(rates?.funding_rates)
    .filter((row) => row?.exchange === "lighter" && open.has(row.market_id))
    .map(({ symbol, rate, market_id: id }) => {
      const { mark_price: price, daily_quote_token_volume: volume } = open.get(id);
      return { name: symbol, rate, hours: 8, price, volume };
    });
}

/** A venue's markets by coin, without those that miss a rate or a price. The rates are made yearly. */
function readBook(venue, markets) {
  const book = new Map();
  for (const { name, rate, hours, price, volume } of markets) {
    const { coin, scale } = normalizeSymbol(name);
    const [ratePerPeriod, coinPrice, vol24h] = [readNumber(rate), readNumber(price) / scale, readNumber(volume)];
    if (!coin || ratePerPeriod === null || !(coinPrice > 0)) continue;
    book.set(coin, {
      venue,
      symbol: name,
      apr_pct: round((ratePerPeriod / hours) * 24 * 365 * 100, 2),
      price: coinPrice,
      vol_24h_usd: vol24h === null ? null : round(vol24h, 2),
    });
  }
  return book;
}

/** Long where funding is lower and short where it is higher: what that pays, and what it costs. */
function describeSpread(coin, long, short, grossAprPct) {
  const hourlyEdgeBps = (grossAprPct / (24 * 365)) * 100;
  const makerBps = 2 * (FEES_BPS[long.venue].maker + FEES_BPS[short.venue].maker);
  const takerBps = 2 * (FEES_BPS[long.venue].taker + FEES_BPS[short.venue].taker);
  return {
    coin,
    gross_apr_pct: grossAprPct,
    hourly_edge_bps: round(hourlyEdgeBps, 3),
    both_legs_pay: long.apr_pct < 0 && short.apr_pct > 0,
    long_venue: long.venue,
    long_symbol: long.symbol,
    long_apr_pct: long.apr_pct,
    short_venue: short.venue,
    short_symbol: short.symbol,
    short_apr_pct: short.apr_pct,
    [`${long.venue}_vol_24h_usd`]: long.vol_24h_usd,
    [`${short.venue}_vol_24h_usd`]: short.vol_24h_usd,
    roundtrip_fee_bps_maker: round(makerBps, 2),
    roundtrip_fee_bps_taker: round(takerBps, 2),
    breakeven_hours_maker: round(makerBps / hourlyEdgeBps, 1),
    breakeven_hours_taker: round(takerBps / hourlyEdgeBps, 1),
    est_daily_usd_per_1k_1x: round((grossAprPct / 100 / 365) * 1000, 2),
    no_kyc_dex_pair: true,
    action: `LONG ${long.venue} (${long.symbol}) / SHORT ${short.venue} (${short.symbol})`,
  };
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

  const ask = (url, options) => askVenue(fetchImpl, timeoutMs, url, options);
  const venues = ["hyperliquid", "lighter"];
  const answers = await Promise.allSettled([askHyperliquid(hlUrl, ask), askLighter(lighterUrl, ask)]);
  const books = answers.map(({ value = [] }, i) => readBook(venues[i], value));
  const venueStatus = Object.fromEntries(
    answers.map(({ reason }, i) => [venues[i], reason ? `error:${reason.message}` : `ok:${books[i].size}`])
  );
  const silent = venues.filter((_, i) => !books[i].size);
  const [hlBook, lighterBook] = books;

  const opportunities = [];
  const otherCoins = [];
  for (const [coin, hl] of hlBook) {
    const lt = lighterBook.get(coin);
    if (!lt) continue;
    const [long, short] = hl.apr_pct <= lt.apr_pct ? [hl, lt] : [lt, hl];
    const grossAprPct = round(short.apr_pct - long.apr_pct, 2);
    const volumeUsd = Math.min(hl.vol_24h_usd ?? 0, lt.vol_24h_usd ?? 0); // an unknown volume passes no filter
    if (grossAprPct <= 0 || grossAprPct < minAprPct || volumeUsd < minVolumeUsd) continue;

    if (Math.max(hl.price, lt.price) > Math.min(hl.price, lt.price) * MOST_PRICE_RATIO) {
      otherCoins.push(coin);
    } else {
      opportunities.push(describeSpread(coin, long, short, grossAprPct));
    }
  }

  opportunities.sort((a, b) => b.gross_apr_pct - a.gross_apr_pct || a.breakeven_hours_maker - b.breakeven_hours_maker);
  const scanMs = round(performance.now() - t0, 2);
  const now = new Date();

  return {
    tool: "funding_arb_preview",
    tier: "free_preview",
    timestamp_sydney: sydneyTime(now),
    timestamp_utc: now.toISOString(),
    venues_scanned: venues,
    venue_status: venueStatus,
    warning: silent.length
      ? `No readable market came from ${silent.join(" and ")}, so nothing could be compared. That doesn't mean that there is no spread.`
      : null,
    filters: { min_apr_pct: minAprPct, min_volume_usd: minVolumeUsd, max_results: maxResults },
    total_matches: opportunities.length,
    top_spreads: opportunities.slice(0, maxResults),
    same_name_other_price: otherCoins,
    scan_ms: scanMs,
    upgrade_pro: {
      tool: "funding_arbitrage_pro",
      endpoint: `${oracleBaseUrl}/v1/alpha/funding-arbitrage`,
      price_usd: 0.05,
      adds: "dYdX and Paradex, and with dex_only false Binance and Bybit; the price gap between the venues; up to 30 spreads; a signed answer.",
    },
    disclaimer: `Not advice. The yearly rates are gross: before slippage, and before the fees listed beside them, which are each venue's lowest tier as published on ${FEES_READ_ON}. Rates change every hour, and a leveraged leg can be liquidated.`,
  };
}

/* ------------------------- Free tool 2: x402_endpoint_probe ------------------------- */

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

  const bodyText = (await response.text()).trim();
  const bodyJson = bodyText.startsWith("{") ? decodeBase64Json(bodyText) : undefined;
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
      adds: "Up to 5 sellers side by side, the cheapest offer that passes, the wallets that are paid by several of them, and a signed answer.",
    },
  };
}

/* ------------------------- The 5 paid tools ------------------------- */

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

const MAYBE_TAKEN = "The credential was sent, so the payment may have been taken.";
const CHECK_FIRST = "Check the wallet or the seller's receipt before you sign another one.";
const AFTER_SENDING = `${MAYBE_TAKEN} ${CHECK_FIRST}`;
const ANSWER_LOST =
  `${MAYBE_TAKEN} Call this tool once more with the same arguments and the same credential: ` +
  `a credential pays only once, and this may bring the answer. ${CHECK_FIRST}`;

const BOUGHT_BEFORE =
  "This is the answer that the same credential bought before, not a new one. For a new answer, sign a new payment.";

const WHILE_UNAVAILABLE =
  "No payment was sent. Do not sign one until this tool answers payment_required again. The free tools funding_arb_preview and x402_endpoint_probe work without this server.";

/** What the paid server gets to see: the arguments that were given, without the payment. */
function stripPaymentArgs(args) {
  const { payment_header: _x402, authorization_payment: _mpp, ...others } = args;
  return Object.fromEntries(Object.entries(others).filter(([, value]) => value !== undefined && value !== null));
}

/** Only this process knows it. Without it, nobody can work out the key of a purchase. */
const PURCHASE_SECRET = randomBytes(32);

/**
 * The Idempotency-Key of a paid call. The same call with the same credential is the same purchase, so a server that
 * knows the key can give a lost answer once more without another charge. Another credential stands for a new purchase.
 */
function purchaseKey(url, credential, body) {
  return createHmac("sha256", PURCHASE_SECRET).update(JSON.stringify([url, credential.token, body])).digest("base64url");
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
  const paidTimeoutMs = config.paidTimeoutMs || 120000; // the work and the payment may take the server over a minute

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
    const paying = { ...headers, ...credential.headers, "Idempotency-Key": purchaseKey(endpointUrl, credential, body) };
    paid = await postOnce(fetchImpl, endpointUrl, paying, body, paidTimeoutMs);
  } catch (err) {
    return outcome("payment_unconfirmed", null, { ...sent, error: noAnswerReason(err, paidTimeoutMs), next_step: ANSWER_LOST });
  }
  if (paid.status === 402) {
    return outcome("payment_refused", paid, { ...sent, error: paid.body, next_step: AFTER_SENDING });
  }
  if (!paid.ok) {
    return outcome("upstream_error", paid, { ...sent, error: paid.body, next_step: ANSWER_LOST });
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
  if (paid.headers.get("idempotent-replayed") === "true") {
    return outcome("settled", paid, { ...result, reason: BOUGHT_BEFORE });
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
