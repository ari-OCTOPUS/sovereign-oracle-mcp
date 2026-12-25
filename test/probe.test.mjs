/**
 * An agent may pay a stranger because the free probe says PASS. So PASS needs a price that can
 * be read, below the agent's own cap for every way to pay, over an encrypted connection.
 */
import test from "node:test";
import assert from "node:assert/strict";

import { runX402EndpointProbe } from "../src/tools.mjs";
import { base64, base64url, option, serve } from "../test-support/helpers.mjs";

const CAP = { expected_max_usd: 0.01 };
/** Made-up host names, all on this machine. */
const LOCAL = { allowPrivateUrls: true, lookupFn: async () => [{ address: "127.0.0.1", family: 4 }] };

/** The text of a header with these ways to pay. */
const encoded = (accepts, more = {}) => base64({ x402Version: 2, accepts, extensions: { bazaar: {} }, ...more });
/** A 402 answer that is complete in every other respect. */
const offer = (accepts, headers = {}) => ({ status: 402, headers: { "PAYMENT-REQUIRED": encoded(accepts), ...headers } });
const tempo = (amount) => ({ "WWW-Authenticate": `Payment realm="shop", method="tempo", chainId="4217", amount="${amount}"` });
const tempoRequest = (amount, intent = "charge") => ({
  "WWW-Authenticate": `Payment realm="shop", method="tempo", intent="${intent}", request="${base64url({ amount, currency: "0x20c0000000000000000000000000000000000000", methodDetails: { chainId: 4217 } })}"`,
});
/** One challenge for each dollar token on Tempo, each in a header of its own. */
const tempoOffers = (...amounts) =>
  ["0x20C000000000000000000000b9537d11c60E8b50", "0x20c0000000000000000000006a37DA5C996874BE", "0x20c0000000000000000000000000000000000000"].map(
    (currency, i) => `Payment realm="shop", method="tempo", intent="charge", request="${base64url({ amount: amounts[i], currency })}"`
  );
/** The version 1 way to say it: in the body. */
const bodyOffer = (amount) => ({ x402Version: 1, accepts: [option(undefined, { network: "base", maxAmountRequired: amount })] });
const [CHEAP, DEAR] = [encoded([option("10000")]), encoded([option("99000000")])];
const EURC = { asset: "0x60a3E35Cc302bFA44Cb288Bc5a4F316Fdb1adb42" };

async function probe(t, answer, args = {}, host = "127.0.0.1") {
  const seller = await serve(t, () => answer);
  return runX402EndpointProbe({ target_url: `http://${host}:${seller.port}/paid`, check_well_known: false, ...args }, LOCAL);
}

for (const [name, answer, priceUsd] of [
  ["one way to pay, at the cap", offer([option("10000")]), 0.01],
  ["two ways to pay, both below the cap", offer([option("5000"), option("7000")]), 0.007],
  ["only a Tempo challenge", { status: 402, headers: tempo("10000") }, 0.01],
  ["x402 and Tempo", offer([option("5000")], tempoRequest("10000")), 0.01],
  ["x402, next to a login that can't be read", offer([option("10000")], { "WWW-Authenticate": 'Bearer realm="' }), 0.01],
  ["one Tempo challenge for each dollar token", { status: 402, headers: { "WWW-Authenticate": tempoOffers("10000", "9000", "8000") } }, 0.01],
]) {
  test(`PASS: ${name}`, async (t) => {
    const result = await probe(t, answer, CAP);

    assert.deepEqual(result.risk_flags, []);
    assert.equal(result.trust_verdict, "PASS");
    assert.equal(result.price_usd, priceUsd);
  });
}

for (const [name, answer] of [
  ["the only way to pay", offer([option("99000000")])],
  ["the second way to pay", offer([option("10000"), option("99000000")])],
  ["a Tempo challenge alone", { status: 402, headers: tempo("99000000") }],
  ["a Tempo challenge next to a cheap x402 offer", offer([option("10000")], tempo("99000000"))],
  ["the encoded request of a Tempo challenge", offer([option("10000")], tempoRequest("99000000"))],
  ["the last of three Tempo challenges", { status: 402, headers: { "WWW-Authenticate": tempoOffers("10000", "9000", "99000000") } }],
  ["one way to pay, next to one that can't be read", offer([option("99000000"), option("1", EURC)])],
  ["an offer in the body", { status: 402, body: bodyOffer("99000000") }],
  ["the body, under a cheap offer in the header", { ...offer([option("10000")]), body: bodyOffer("99000000") }],
  ["the older header, beside a cheap offer in the newer one", offer([option("10000")], { "X-PAYMENT-REQUIRED": DEAR })],
  ["the newer header, beside a cheap offer in the older one", offer([option("99000000")], { "X-PAYMENT-REQUIRED": CHEAP })],
  // The encoding of the first offer ends with no sign, one or two. After such a sign, a careless reader stops.
  ...["", "a", "ab"].map((note) => [
    `the same header, sent twice (${encoded([option("10000")], { note }).match(/=*$/)[0].length} signs at the end)`,
    offer([], { "PAYMENT-REQUIRED": [encoded([option("10000")], { note }), DEAR] }),
  ]),
]) {
  test(`FAIL: $99 against a cap of one cent, in ${name}`, async (t) => {
    const result = await probe(t, answer, CAP);

    assert.equal(result.trust_verdict, "FAIL");
    assert.ok(result.risk_flags.includes("price_exceeds_expected_max"), String(result.risk_flags));
    assert.ok(result.prices_usd.includes(99));
  });
}

for (const [name, answer] of [
  ["another token", offer([option("10000", EURC)])],
  ["another network", offer([option("10000", { network: "eip155:1" })])],
  ["two amounts that differ", offer([option("10000", { maxAmountRequired: "99000000" })])],
  ["a second way to pay in another token", offer([option("10000"), option("10000", EURC)])],
  ["a Tempo challenge without an amount", offer([option("10000")], { "WWW-Authenticate": 'Payment method="tempo"' })],
  ["a card payment", offer([option("10000")], { "WWW-Authenticate": 'Payment method="stripe", amount="1"' })],
  ["a Tempo session, where the amount may be for each word", offer([option("10000")], tempoRequest("10000", "session"))],
  ["another token in the body", { ...offer([option("10000")]), body: { accepts: [option("10000", EURC)] } }],
  ["a second header that can't be read", offer([option("10000")], { "X-PAYMENT-REQUIRED": "10000" })],
  ["a second header that lists no way to pay", offer([option("10000")], { "X-PAYMENT-REQUIRED": base64({ price: "$99" }) })],
  ["a body that breaks off", { ...offer([option("10000")]), body: `${JSON.stringify(bodyOffer("99000000")).slice(0, -1)}` }],
]) {
  test(`WARN, never PASS: a cap, and a price that can't be read: ${name}`, async (t) => {
    const result = await probe(t, answer, CAP);

    assert.equal(result.trust_verdict, "WARN");
    assert.deepEqual(result.risk_flags, ["price_unreadable"]);
    assert.equal(result.price_usd, null);
    assert.ok(result.prices_usd.includes(null));
  });
}

test("WARN, never PASS: a header that can't be read, over a cheap offer in the body", async (t) => {
  const answer = { status: 402, headers: { "PAYMENT-REQUIRED": "%%%" }, body: { ...bodyOffer("10000"), extensions: { bazaar: {} } } };
  const result = await probe(t, answer, CAP);

  assert.equal(result.quote_source, "body");
  assert.equal(result.trust_verdict, "WARN");
  assert.deepEqual(result.risk_flags, ["price_unreadable"]);
  assert.deepEqual(result.prices_usd, [null, 0.01]);
  assert.equal(result.price_usd, null);
});

test("PASS: a page for people in the body is no offer", async (t) => {
  const result = await probe(t, { ...offer([option("10000")]), body: "<html>Payment required</html>" }, CAP);

  assert.equal(result.trust_verdict, "PASS");
});

test("a price that stands in the header and in the body is shown once", async (t) => {
  const result = await probe(t, { ...offer([option("10000")]), body: bodyOffer("10000") }, CAP);

  assert.equal(result.quote_source, "header");
  assert.equal(result.trust_verdict, "PASS");
  assert.deepEqual(result.prices_usd, [0.01]);
});

test("without a cap, a price in another token is no fault, but it isn't shown as dollars", async (t) => {
  const result = await probe(t, offer([option("10000", EURC)]));

  assert.equal(result.trust_verdict, "PASS");
  assert.equal(result.price_usd, null);
});

for (const [name, incomplete] of [
  ["an amount that isn't a whole number", option("0.01")],
  ["no amount", option(undefined)],
  ["no receiver", option("10000", { payTo: undefined })],
  ["no network", option("10000", { network: undefined })],
]) {
  test(`FAIL: an offer with ${name} is incomplete`, async (t) => {
    const result = await probe(t, offer([incomplete]));

    assert.equal(result.x402_compliant, false);
    assert.equal(result.trust_verdict, "FAIL");
    assert.deepEqual(result.risk_flags, ["missing_or_invalid_payment_challenge"]);
  });
}

test("FAIL: an encoded offer with more text behind it is no offer", async (t) => {
  const result = await probe(t, offer([], { "PAYMENT-REQUIRED": `${encoded([option("10000")], { note: "a" })}${DEAR}` }));

  assert.equal(result.trust_verdict, "FAIL");
  assert.deepEqual(result.risk_flags, ["missing_or_invalid_payment_challenge"]);
  assert.deepEqual(result.prices_usd, [null]);
});

for (const [name, header] of [
  ["contradicts itself", 'Payment method="tempo", amount="10000", amount="99000000"'],
  ["never ends", 'Payment method="tempo", amount="10000", description="'],
  ["comes after a price of nobody", 'amount="99000000", Payment method="tempo", amount="10000"'],
]) {
  test(`FAIL: a Tempo challenge that ${name} is no offer`, async (t) => {
    const result = await probe(t, { status: 402, headers: { "WWW-Authenticate": header } });

    assert.equal(result.trust_verdict, "FAIL");
    assert.deepEqual(result.risk_flags, ["missing_or_invalid_payment_challenge"]);
    assert.equal(result.price_usd, null);
  });
}

test("a cap that isn't a number lets nothing pass", async (t) => {
  const result = await probe(t, offer([option("10000")]), { expected_max_usd: "one cent" });

  assert.equal(result.trust_verdict, "FAIL");
});

/* ---------------------------- encryption ---------------------------- */

test("FAIL: plain http, where everyone on the way can change who gets the money", async (t) => {
  const result = await probe(t, offer([option("10000")]), CAP, "shop.example");

  assert.equal(result.trust_verdict, "FAIL");
  assert.deepEqual(result.risk_flags, ["plain_http"]);
});

test("FAIL: plain http on the way to the offer", async (t) => {
  const seller = await serve(t, () => offer([option("10000")]));
  const door = await serve(t, () => ({ status: 307, headers: { Location: `${seller.url}/paid` } }));

  const result = await runX402EndpointProbe(
    { target_url: `http://shop.example:${door.port}/`, check_well_known: false, ...CAP },
    LOCAL
  );

  assert.equal(result.target_url, `${seller.url}/paid`);
  assert.equal(result.trust_verdict, "FAIL");
  assert.deepEqual(result.risk_flags, ["plain_http"]);
});

/* ---------------------------- answers that aren't an offer ---------------------------- */

test("FAIL: an answer that asks for no payment", async (t) => {
  const result = await probe(t, { status: 200, headers: tempo("10000") }, CAP);

  assert.equal(result.trust_verdict, "FAIL");
  assert.deepEqual(result.risk_flags, ["non_402_status_200"]);
});

test("the well-known pages are looked for on the same site", async (t) => {
  const seller = await serve(t, ({ url }) =>
    url === "/paid" ? offer([option("10000")]) : { status: url === "/.well-known/agent-card.json" ? 200 : 404 }
  );

  const result = await runX402EndpointProbe({ target_url: `${seller.url}/paid` }, LOCAL);

  assert.deepEqual(result.discovery_checks, {
    agent_card: true,
    mcp_server_card: false,
    erc8004_registration: false,
    well_known_x402: false,
  });
});
