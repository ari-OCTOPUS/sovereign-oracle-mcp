/**
 * The free funding preview. A rate or a volume that a venue doesn't give is unknown, never 0:
 * a 0 that nobody quoted, next to a real rate, looks like a profit that nobody can earn.
 */
import test from "node:test";
import assert from "node:assert/strict";

import { callTool, serve } from "../test-support/helpers.mjs";

/** Runs the preview on two venues with one market, ETH: 87.6% a year on Hyperliquid, 0% on Lighter. */
async function preview(t, { meta = {}, hyperliquid = {}, lighter = {}, args = {} }) {
  const venues = await serve(t, ({ method }) => ({
    status: 200,
    body:
      method === "POST"
        ? [
            { universe: [{ name: "ETH", ...meta }] },
            [{ funding: "0.0001", markPx: "3200.0", dayNtlVlm: "95000000.0", openInterest: "15000.0", ...hyperliquid }],
          ]
        : { funding_rates: [{ exchange: "lighter", symbol: "ETH", rate: 0, ...lighter }] },
  }));
  const { isError, data } = await callTool("funding_arb_preview", args, {
    HYPERLIQUID_API_URL: venues.url,
    LIGHTER_FUNDING_URL: venues.url,
  });
  assert.equal(isError, false);
  return data;
}

const NOT_A_NUMBER = [undefined, null, "", " ", "abc", "NaN", "Infinity", false, true, [], ["0.0001"], {}];
const shown = (value) => (value === undefined ? "nothing" : JSON.stringify(value));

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
    assert.deepEqual(data.venue_status, { hyperliquid: "ok:1", lighter: "ok:1" });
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

  test(`a volume of ${shown(value)} is unknown`, async (t) => {
    const filtered = await preview(t, { hyperliquid: { dayNtlVlm: value }, args: { min_volume_usd: 1 } });
    const unfiltered = await preview(t, { hyperliquid: { dayNtlVlm: value }, args: { min_volume_usd: 0 } });

    assert.deepEqual(filtered.top_spreads, []);
    assert.equal(unfiltered.top_spreads[0].hyperliquid_vol_24h_usd, null);
  });
}

test("a market that Hyperliquid has delisted is left out", async (t) => {
  const data = await preview(t, { meta: { isDelisted: true }, args: { min_volume_usd: 0 } });

  assert.deepEqual(data.top_spreads, []);
});

for (const markPx of [undefined, null, "", "abc", "0", "-1"]) {
  test(`a market with ${shown(markPx)} as its price is left out`, async (t) => {
    const data = await preview(t, { hyperliquid: { markPx } });

    assert.deepEqual(data.top_spreads, []);
  });
}
