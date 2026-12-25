/**
 * The free funding preview. What a venue doesn't say is unknown, never 0: a 0 that nobody quoted, next to
 * a real rate, looks like a profit that nobody can earn. So does a closed market, or two coins with one name.
 */
import test from "node:test";
import assert from "node:assert/strict";

import { normalizeSymbol } from "../src/tools.mjs";
import { callTool, serve } from "../test-support/helpers.mjs";

const MARKET_LIST = "/orderBookDetails?filter=perp";
const EVERYTHING = { min_apr_pct: 0, min_volume_usd: 0 };

/** Runs the preview on these markets. Hyperliquid's rates are for one hour, and Lighter's for eight. */
async function compare(t, { hyperliquid, rates, markets, args = {}, listStatus = 200 }) {
  const venues = await serve(t, ({ method, url }) => {
    if (method === "POST") return { status: 200, body: [{ universe: hyperliquid }, hyperliquid] };
    if (url === MARKET_LIST) return { status: listStatus, body: { order_book_details: markets } };
    return { status: 200, body: { funding_rates: rates } };
  });
  const { isError, data } = await callTool("funding_arb_preview", args, {
    HYPERLIQUID_API_URL: venues.url,
    LIGHTER_FUNDING_URL: venues.url,
  });
  assert.equal(isError, false);
  return { data, requests: venues.requests };
}

/** One coin on both venues: ETH, 87.6% a year on Hyperliquid and 0% on Lighter. */
async function preview(t, { hyperliquid = {}, lighter = {}, market = {}, args = {} }) {
  const { data } = await compare(t, {
    hyperliquid: [{ name: "ETH", funding: "0.0001", markPx: "3200.0", dayNtlVlm: "95000000.0", ...hyperliquid }],
    rates: [{ market_id: 0, exchange: "lighter", symbol: "ETH", rate: 0, ...lighter }],
    markets: [{ market_id: 0, status: "active", mark_price: "3201.5", daily_quote_token_volume: 700000000.25, ...market }],
    args,
  });
  return data;
}

const NOT_A_NUMBER = [undefined, null, "", " ", "abc", "NaN", "Infinity", false, true, [], ["0.0001"], {}];
const NOT_A_PRICE = [undefined, null, "", "abc", "0", "-1"];
const shown = (value) => (value === undefined ? "nothing" : JSON.stringify(value));

/* ---------------------------- rates ---------------------------- */

for (const [name, rates] of [
  ["a rate of exactly 0 is a rate", { lighter: { rate: 0 } }],
  ["a rate of 0 can come as text", { lighter: { rate: "0" } }],
  ["a small rate can come as 0E-8", { lighter: { rate: "0E-8" } }],
]) {
  test(name, async (t) => {
    const data = await preview(t, rates);

    assert.equal(data.total_matches, 1);
    assert.equal(data.top_spreads[0].gross_apr_pct, 87.6);
    assert.equal(data.top_spreads[0].hyperliquid_vol_24h_usd, 95_000_000);
    assert.equal(data.top_spreads[0].lighter_vol_24h_usd, 700_000_000.25);
    assert.deepEqual(data.venue_status, { hyperliquid: "ok:1", lighter: "ok:1" });
    assert.equal(data.warning, null);
  });
}

for (const value of NOT_A_NUMBER) {
  test(`no spread is made up when Lighter gives ${shown(value)} as its rate`, async (t) => {
    const data = await preview(t, { lighter: { rate: value } });

    assert.deepEqual(data.top_spreads, []);
    assert.deepEqual(data.venue_status, { hyperliquid: "ok:1", lighter: "ok:0" });
  });

  test(`no spread is made up when Hyperliquid gives ${shown(value)} as its rate`, async (t) => {
    const data = await preview(t, { hyperliquid: { funding: value }, lighter: { rate: 0.0008 } });

    assert.deepEqual(data.top_spreads, []);
    assert.deepEqual(data.venue_status, { hyperliquid: "ok:0", lighter: "ok:1" });
  });

  for (const [venue, override] of [
    ["hyperliquid", { hyperliquid: { dayNtlVlm: value } }],
    ["lighter", { market: { daily_quote_token_volume: value } }],
  ]) {
    test(`a volume of ${shown(value)} on ${venue} is unknown`, async (t) => {
      const filtered = await preview(t, { ...override, args: { min_volume_usd: 1 } });
      const unfiltered = await preview(t, { ...override, args: { min_volume_usd: 0 } });

      assert.deepEqual(filtered.top_spreads, []);
      assert.equal(unfiltered.top_spreads[0][`${venue}_vol_24h_usd`], null);
    });
  }
}

test("two equal rates are no spread, whatever the filter says", async (t) => {
  const data = await preview(t, { lighter: { rate: 0.0008 }, args: EVERYTHING });

  assert.equal(data.total_matches, 0);
  assert.deepEqual(data.top_spreads, []);
});

/* ---------------------------- markets that are open and traded ---------------------------- */

test("a market that Hyperliquid has delisted is left out", async (t) => {
  const data = await preview(t, { hyperliquid: { isDelisted: true }, args: EVERYTHING });

  assert.deepEqual(data.top_spreads, []);
});

for (const status of ["inactive", "in-settlement", "waiting-for-settlement", "settled", undefined]) {
  test(`a market whose status on Lighter is ${shown(status)} is left out`, async (t) => {
    const data = await preview(t, { market: { status }, args: EVERYTHING });

    assert.deepEqual(data.top_spreads, []);
    assert.equal(data.venue_status.lighter, "ok:0");
  });
}

test("a rate for a market that isn't on Lighter's list is left out", async (t) => {
  const data = await preview(t, { lighter: { market_id: 7 }, args: EVERYTHING });

  assert.deepEqual(data.top_spreads, []);
});

for (const price of NOT_A_PRICE) {
  for (const [venue, override] of [
    ["Hyperliquid", { hyperliquid: { markPx: price } }],
    ["Lighter", { market: { mark_price: price } }],
  ]) {
    test(`a market with ${shown(price)} as its price on ${venue} is left out`, async (t) => {
      const data = await preview(t, { ...override, args: EVERYTHING });

      assert.deepEqual(data.top_spreads, []);
      assert.deepEqual(data.same_name_other_price, []);
    });
  }
}

for (const name of [undefined, null, "", " "]) {
  test(`two markets with ${shown(name)} as their name are not one coin`, async (t) => {
    const data = await preview(t, { hyperliquid: { name }, lighter: { symbol: name }, args: EVERYTHING });

    assert.deepEqual(data.top_spreads, []);
    assert.deepEqual(data.venue_status, { hyperliquid: "ok:0", lighter: "ok:0" });
  });
}

for (const [name, override, matches] of [
  ["both have it", { hyperliquid: { dayNtlVlm: "250000" }, market: { daily_quote_token_volume: 250000 } }, 1],
  ["Hyperliquid has less", { hyperliquid: { dayNtlVlm: "249999" } }, 0],
  ["Lighter has less", { market: { daily_quote_token_volume: 249999 } }, 0],
]) {
  test(`min_volume_usd is for each of the two markets: ${name}`, async (t) => {
    const data = await preview(t, { ...override, args: { min_volume_usd: 250000 } });

    assert.equal(data.total_matches, matches);
  });
}

/* ---------------------------- the same coin ---------------------------- */

for (const [name, coin, scale] of [
  ["ETH", "ETH", 1],
  ["ETH-USD-PERP", "ETH", 1],
  ["BTCUSDT", "BTC", 1],
  ["kPEPE", "PEPE", 1000],
  ["kFLOKI", "FLOKI", 1000],
  ["1000PEPE", "PEPE", 1000],
  ["1000000MOG", "MOG", 1000000],
  // A capital K belongs to the name.
  ["KAVA", "KAVA", 1],
  ["KITE", "KITE", 1],
  ["KORU", "KORU", 1],
  ["KERNEL", "KERNEL", 1],
  ["KLAC", "KLAC", 1],
]) {
  test(`${name} is ${scale === 1 ? "" : `${scale} of `}the coin ${coin}`, () => {
    assert.deepEqual(normalizeSymbol(name), { coin, scale });
  });
}

/** One market on each venue, with a yearly difference of 87.6%. */
const pair = (t, [name, markPx], [symbol, mark_price]) =>
  compare(t, {
    hyperliquid: [{ name, funding: "0.0001", markPx, dayNtlVlm: "1000000" }],
    rates: [{ market_id: 5, exchange: "lighter", symbol, rate: 0 }],
    markets: [{ market_id: 5, status: "active", mark_price, daily_quote_token_volume: 1000000 }],
  });

for (const [coin, onHyperliquid, onLighter] of [
  ["KITE", ["KITE", "0.08"], ["KITE", "0.0801"]],
  ["PEPE", ["kPEPE", "0.0041"], ["1000PEPE", "0.00411"]],
  ["PEPE", ["kPEPE", "0.0041"], ["PEPE", "0.00000411"]],
  ["ETH", ["ETH", "3000"], ["ETH", "3300"]], // exactly 10% apart
]) {
  test(`${onHyperliquid.join(" at $")} and ${onLighter.join(" at $")} are one coin, ${coin}`, async (t) => {
    const { data } = await pair(t, onHyperliquid, onLighter);

    assert.deepEqual(data.top_spreads.map((spread) => spread.coin), [coin]);
    assert.deepEqual(data.same_name_other_price, []);
  });
}

for (const [onHyperliquid, onLighter] of [
  [["ETH", "3000"], ["ETH", "3301"]],
  [["ETH", "3301"], ["ETH", "3000"]],
  [["PEPE", "0.0041"], ["1000PEPE", "0.0041"]],
]) {
  test(`${onHyperliquid.join(" at $")} and ${onLighter.join(" at $")} are two coins with one name`, async (t) => {
    const { data } = await pair(t, onHyperliquid, onLighter);

    assert.equal(data.total_matches, 0);
    assert.deepEqual(data.top_spreads, []);
    assert.deepEqual(data.same_name_other_price, [normalizeSymbol(onHyperliquid[0]).coin]);
  });
}

/* ---------------------------- the table ---------------------------- */

test("a spread says where to be long and where short, what it pays and what it costs", async (t) => {
  const data = await preview(t, { lighter: { rate: "-0.0002" } });

  assert.deepEqual(data.top_spreads, [
    {
      coin: "ETH",
      gross_apr_pct: 109.5,
      hourly_edge_bps: 1.25,
      both_legs_pay: true,
      long_venue: "lighter",
      long_symbol: "ETH",
      long_apr_pct: -21.9,
      short_venue: "hyperliquid",
      short_symbol: "ETH",
      short_apr_pct: 87.6,
      hyperliquid_vol_24h_usd: 95_000_000,
      lighter_vol_24h_usd: 700_000_000.25,
      roundtrip_fee_bps_maker: 3,
      roundtrip_fee_bps_taker: 9,
      breakeven_hours_maker: 2.4,
      breakeven_hours_taker: 7.2,
      est_daily_usd_per_1k_1x: 3,
      no_kyc_dex_pair: true,
      action: "LONG lighter (ETH) / SHORT hyperliquid (ETH)",
    },
  ]);
});

test("the highest spreads come first, and max_results cuts only the list", async (t) => {
  const coins = { ETH: "0.00002", SOL: "-0.0001", BTC: "0.00005", DOGE: "0.0000001" };
  const names = Object.keys(coins);

  const { data } = await compare(t, {
    hyperliquid: names.map((name) => ({ name, funding: coins[name], markPx: "10", dayNtlVlm: "1000000" })),
    rates: names.map((symbol, market_id) => ({ market_id, exchange: "lighter", symbol, rate: 0 })),
    markets: names.map((_, market_id) => ({ market_id, status: "active", mark_price: "10", daily_quote_token_volume: 1000000 })),
    args: { max_results: 2 },
  });

  assert.deepEqual(
    data.top_spreads.map(({ coin, gross_apr_pct, long_venue, both_legs_pay }) => [coin, gross_apr_pct, long_venue, both_legs_pay]),
    [["SOL", 87.6, "hyperliquid", false], ["BTC", 43.8, "lighter", false]]
  );
  assert.equal(data.total_matches, 3); // DOGE is below min_apr_pct
});

test("rates that Lighter lists for other exchanges are not its own", async (t) => {
  const data = await preview(t, { lighter: { exchange: "binance" }, args: EVERYTHING });

  assert.deepEqual(data.top_spreads, []);
});

/* ---------------------------- when a venue says nothing ---------------------------- */

for (const [name, venues, silent] of [
  ["Lighter's market list fails", { listStatus: 503 }, "lighter"],
  ["Lighter's market list is empty", { markets: [] }, "lighter"],
  ["Lighter gives no rates", { rates: [] }, "lighter"],
  ["Hyperliquid gives no markets", { hyperliquid: [] }, "hyperliquid"],
]) {
  test(`no comparison is not the same as no spread: ${name}`, async (t) => {
    const { data } = await compare(t, {
      hyperliquid: [{ name: "ETH", funding: "0.0001", markPx: "3200", dayNtlVlm: "95000000" }],
      rates: [{ market_id: 0, exchange: "lighter", symbol: "ETH", rate: 0 }],
      markets: [{ market_id: 0, status: "active", mark_price: "3200", daily_quote_token_volume: 95000000 }],
      ...venues,
    });

    assert.equal(data.total_matches, 0);
    assert.match(data.warning, new RegExp(`${silent}.*nothing could be compared`, "i"));
    assert.match(data.venue_status[silent], venues.listStatus ? /^error:.*503/ : /^ok:0$/);
  });
}

test("Lighter's market list is asked at the same place as its rates", async (t) => {
  const venues = await serve(t, () => ({ status: 200, body: {} }));

  await callTool("funding_arb_preview", {}, {
    HYPERLIQUID_API_URL: `${venues.url}/info`,
    LIGHTER_FUNDING_URL: `${venues.url}/api/v1/funding-rates`,
  });

  assert.deepEqual(
    venues.requests.map(({ method, url }) => `${method} ${url}`).sort(),
    [`GET /api/v1${MARKET_LIST}`, "GET /api/v1/funding-rates", "POST /info"].sort()
  );
});
