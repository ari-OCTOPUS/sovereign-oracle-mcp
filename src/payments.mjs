/**
 * Payment rules for the paid tools: where a credential may go, which one is used,
 * what the server asks for, what the credential allows, and the most one call may cost.
 *
 * Every rule fails closed. What can't be read counts as unknown, and an unknown
 * price is never paid.
 */

/* ------------------------- x402 & MPP Header Decoders ------------------------- */

export function decodeBase64Json(rawHeader) {
  if (!rawHeader || typeof rawHeader !== "string") return null;
  const trimmed = rawHeader.trim();
  if (!trimmed) return null;
  // Some servers may send raw JSON directly; handle gracefully
  if (trimmed.startsWith("{")) {
    try {
      return JSON.parse(trimmed);
    } catch {
      return null;
    }
  }
  const normalized = trimmed.replace(/-/g, "+").replace(/_/g, "/");
  const padded = normalized + "=".repeat((4 - (normalized.length % 4)) % 4);
  try {
    const decoded = Buffer.from(padded, "base64").toString("utf8");
    return JSON.parse(decoded);
  } catch {
    return null;
  }
}

export function parseWwwAuthenticatePayment(headerValue) {
  if (!headerValue || typeof headerValue !== "string") {
    return { present: false, raw: "", params: {} };
  }
  const idx = headerValue.search(/\bPayment\b/i);
  if (idx === -1) {
    return { present: false, raw: headerValue, params: {} };
  }
  const segment = headerValue.slice(idx + "Payment".length).trim();
  const params = {};
  let repeated = false; // a field given twice: two challenges, or one that contradicts itself
  const kvRe = /([a-zA-Z0-9_-]+)\s*=\s*(?:"([^"]*)"|([^,\s]+))/g;
  let m;
  while ((m = kvRe.exec(segment)) !== null) {
    repeated ||= m[1] in params;
    params[m[1]] = m[2] !== undefined ? m[2] : m[3];
  }
  return {
    present: true,
    raw: headerValue,
    params,
    repeated,
  };
}

export function parseX402Quote(headers, bodyJson = null) {
  const prHeader =
    headers.get("payment-required") ||
    headers.get("x-payment-required") ||
    "";
  const wwwAuth = headers.get("www-authenticate") || "";
  const mpp = parseWwwAuthenticatePayment(wwwAuth);

  let decoded = decodeBase64Json(prHeader);
  let quoteSource = prHeader ? "header" : "none";
  if (!decoded && bodyJson && typeof bodyJson === "object") {
    if (Array.isArray(bodyJson.accepts) || bodyJson.x402Version !== undefined) {
      decoded = bodyJson;
      quoteSource = "body";
    }
  }

  let x402Compliant = false;
  let protocolVersion = null;
  let network = "";
  let asset = "";
  let scheme = "";
  let amountAtomic = "";
  let priceUsd = null;
  let payTo = "";
  let hasBazaar = false;
  let acceptsCount = 0;

  if (decoded && typeof decoded === "object") {
    protocolVersion = decoded.x402Version ?? null;
    const accepts = Array.isArray(decoded.accepts) ? decoded.accepts : [];
    acceptsCount = accepts.length;
    if (accepts.length > 0 && typeof accepts[0] === "object" && accepts[0] !== null) {
      const first = accepts[0];
      scheme = String(first.scheme || "");
      network = String(first.network || "");
      asset = String(first.asset || "");
      amountAtomic = String(first.amount ?? first.maxAmountRequired ?? "");
      payTo = String(first.payTo || "");
      if (/^\d+$/.test(amountAtomic)) {
        priceUsd = Number((Number(amountAtomic) / 1_000_000).toFixed(6));
      }
      hasBazaar = Boolean(decoded.extensions && typeof decoded.extensions === "object" && "bazaar" in decoded.extensions);
      x402Compliant = Boolean(network && amountAtomic && payTo);
    }
  }

  return {
    quote_source: quoteSource,
    x402_compliant: x402Compliant,
    protocol_version: protocolVersion,
    scheme,
    network,
    asset,
    amount_atomic: amountAtomic,
    price_usd: priceUsd,
    pay_to: payTo,
    accepts_count: acceptsCount,
    has_bazaar_extension: hasBazaar,
    mpp_header_present: mpp.present,
    mpp_challenge: mpp.present ? mpp.params : null,
    mpp_repeated: Boolean(mpp.repeated),
    raw_decoded_quote: decoded,
  };
}

/* ------------------------- Where a credential may go ------------------------- */

const THIS_MACHINE = /^(localhost|127(\.\d{1,3}){3}|\[::1\])$/;

/** The full address of a paid route. Plain http would show the credential to everyone on the way. */
export function paidEndpointUrl(baseUrl, path) {
  let url = null;
  try {
    url = new URL(`${baseUrl}${path}`);
  } catch {
    // Reported below without repeating the address, which may hold a password.
  }
  const encrypted = url?.protocol === "https:";
  const local = url?.protocol === "http:" && THIS_MACHINE.test(url.hostname);
  if (!(encrypted || local) || url.username || url.password) {
    throw new Error(
      "SOVEREIGN_ORACLE_URL must be an https:// address without a user name or password. " +
        "Plain http:// is allowed only for this machine (127.0.0.1, localhost or [::1]). Nothing was sent."
    );
  }
  return url.href;
}

/* ------------------------- Which credential is used ------------------------- */

const CREDENTIAL_SOURCES = [
  {
    rail: "x402",
    argument: "payment_header",
    variable: "SOVEREIGN_PAYMENT_HEADER",
    setting: "paymentHeader",
  },
  {
    rail: "mpp",
    argument: "authorization_payment",
    variable: "SOVEREIGN_AUTHORIZATION_PAYMENT",
    setting: "authorizationPayment",
  },
];

const PAYMENT_SCHEME = /^Payment\s+/i;

const standingValue = (source, config) => config[source.setting] ?? process.env[source.variable];

function readCredential({ rail, name, value }) {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") {
    throw new Error(`${name} must be text: the encoded payment credential. Nothing was sent.`);
  }
  const text = value.trim();
  if (!text) return null;
  if (!/^[\x20-\x7e]+$/.test(text)) {
    throw new Error(
      `${name} contains a line break or another character that is not allowed in an HTTP header. ` +
        'Nothing was sent. On Linux, "base64 -w 0" writes the credential on one line.'
    );
  }
  if (rail === "mpp" || PAYMENT_SCHEME.test(text)) {
    const token = text.replace(PAYMENT_SCHEME, "");
    return { rail: "mpp", token, headers: { Authorization: `Payment ${token}` } };
  }
  return { rail: "x402", token: text, headers: { "X-Payment": text, "PAYMENT-SIGNATURE": text } };
}

/**
 * The one credential for this call, or null. A payment argument, even an empty one,
 * switches the credentials from the environment off for the call.
 */
export function selectCredential(args, config) {
  const inCall = CREDENTIAL_SOURCES.filter(({ argument }) => args[argument] !== undefined);
  const candidates = inCall.length
    ? inCall.map((source) => ({ rail: source.rail, name: source.argument, value: args[source.argument] }))
    : CREDENTIAL_SOURCES.map((source) => ({
        rail: source.rail,
        name: source.variable,
        value: standingValue(source, config),
      }));
  const found = candidates.map(readCredential).filter(Boolean);
  if (found.length > 1) {
    throw new Error(
      `Give only one payment credential: ${candidates.map(({ name }) => name).join(" or ")}. ` +
        "With two, one call could be charged twice. Nothing was sent."
    );
  }
  return found[0] ?? null;
}

/** Removes the call's and the environment's credentials from text that goes to the client. */
export function hideCredentials(text, args, config) {
  let clean = text;
  for (const source of CREDENTIAL_SOURCES) {
    for (const value of [args[source.argument], standingValue(source, config)]) {
      const token = typeof value === "string" ? value.trim().replace(PAYMENT_SCHEME, "") : "";
      // A shorter value is no credential, and replacing it would garble the answer.
      if (token.length < 8) continue;
      clean = clean.replaceAll(JSON.stringify(token).slice(1, -1), "[payment credential]");
    }
  }
  return clean;
}

/* ------------------------- What a call costs ------------------------- */

const BASE = "eip155:8453";
const TEMPO = "eip155:4217";
const USDC_ON_BASE = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
const PATH_USD = "0x20c0000000000000000000000000000000000000";
const USDC_ON_TEMPO = "0x20c000000000000000000000b9537d11c60e8b50";

/** The tokens this module can price. Each is worth one dollar and counted in millionths. */
const DOLLAR_TOKENS = {
  [BASE]: [USDC_ON_BASE],
  [TEMPO]: [PATH_USD, USDC_ON_TEMPO],
};

const isGiven = (value) => value !== undefined && value !== null;

/** Dollars for an amount of a token. null when the network, the token or the amount can't be read. */
function toUsd(network, token, amount) {
  const chain = network === "base" ? BASE : network; // x402 version 1 says "base"
  if (!DOLLAR_TOKENS[chain]?.includes(String(token).toLowerCase())) return null;
  return /^(\d+|0x[0-9a-f]+)$/i.test(String(amount)) ? Number(amount) / 1_000_000 : null;
}

/** The highest of several prices. null when there is none, or when one of them is unknown. */
const highest = (prices) => (prices.length && !prices.includes(null) ? Math.max(...prices) : null);

/** The price of one x402 way to pay. Version 1 calls the amount maxAmountRequired. */
function x402OptionUsd(option) {
  const amounts = [option?.amount, option?.maxAmountRequired].filter(isGiven);
  if (new Set(amounts.map(String)).size > 1) return null;
  return highest(amounts.map((amount) => toUsd(option.network, option.asset, amount)));
}

/**
 * The price in a Tempo MPP challenge. The amount stands in the challenge itself or in its
 * encoded request object. A challenge that names no token means a dollar token: every
 * Tempo token counts in millionths.
 */
function tempoChallengeUsd({ method, request, amount, currency, chainId }) {
  const details = isGiven(request) ? decodeBase64Json(request) : {};
  if (method !== "tempo" || !details) return null;
  const chain = `eip155:${details.methodDetails?.chainId ?? chainId ?? 4217}`;
  if (chain !== TEMPO) return null;
  const amounts = [details.amount, amount].filter(isGiven);
  if (new Set(amounts.map(String)).size > 1) return null;
  return highest(amounts.map((value) => toUsd(TEMPO, details.currency ?? currency ?? PATH_USD, value)));
}

/**
 * The live price for each way to pay in a 402 answer: dollars, null when it can't be read,
 * or undefined when the server doesn't offer that way.
 */
export function livePricesUsd(quote) {
  const accepts = quote.raw_decoded_quote?.accepts;
  const x402 = Array.isArray(accepts) ? highest(accepts.map(x402OptionUsd)) : undefined;
  if (!quote.mpp_header_present) return { x402, mpp: undefined };
  return { x402, mpp: quote.mpp_repeated ? null : tempoChallengeUsd(quote.mpp_challenge) };
}

/**
 * The most a credential allows the seller to take: dollars, null when it can be opened but
 * names no amount we can read, or undefined when it can't be opened at all.
 */
export function signedAmountUsd({ rail, token }) {
  const credential = decodeBase64Json(token);
  if (rail === "mpp") {
    return credential?.challenge ? tempoChallengeUsd(credential.challenge) : undefined;
  }
  if (!credential?.payload) return undefined;

  const { accepted, payload } = credential;
  const network = accepted?.network ?? credential.network ?? BASE;
  const permitted = payload.permit2Authorization?.permitted;
  const signed = [
    { token: accepted?.asset ?? USDC_ON_BASE, amount: payload.authorization?.value },
    { token: permitted?.token, amount: permitted?.amount },
  ].filter(({ amount }) => isGiven(amount));
  if (!signed.length) return null;

  const amounts = signed.map(({ token: asset, amount }) => toUsd(network, asset, amount));
  if (accepted) amounts.push(x402OptionUsd(accepted));
  return highest(amounts);
}

/** The most one call may cost: the operator's own limit, or else the tool's listed price. */
export function priceLimitUsd(listedPriceUsd, config) {
  const limit = config.maxPriceUsd ?? process.env.SOVEREIGN_MAX_PRICE_USD;
  if (!isGiven(limit) || limit === "") return listedPriceUsd;
  if (!/^\d+(\.\d+)?$/.test(String(limit))) {
    throw new Error(
      "SOVEREIGN_MAX_PRICE_USD must be a plain number of US dollars, such as 0.05. Nothing was sent."
    );
  }
  return Number(limit);
}
