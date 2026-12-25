/**
 * A paid tool asks for the price first and sends the payment credential only when
 * the live price and the signed amount are both known and within the limit.
 */
import test from "node:test";
import assert from "node:assert/strict";

import { runPaidOracleTool } from "../src/tools.mjs";
import {
  MPP_RECEIPT,
  SELLER,
  USDC_ON_BASE,
  X402_RECEIPT,
  base64,
  base64url,
  callTool,
  option,
  paid200,
  quote402,
  serve,
  signedPayment,
  withCredential,
} from "../test-support/helpers.mjs";

const TOOL = "verify_code_sandbox"; // listed at $0.01
const ARGS = { code: "print(1)" };
const PAY_1_CENT = { payment_header: base64(signedPayment("10000")) };
const OPAQUE = { payment_header: "a-credential-nobody-can-read" };
const MPP = { authorization_payment: "a-tempo-credential-nobody-can-read" };

/** Calls the tool against a server that asks for payment with `quote` and accepts any credential. */
async function callWithQuote(t, quote, args, env = {}) {
  const oracle = await serve(t, (request) => (request.paid ? paid200() : quote));
  const { isError, data } = await callTool(TOOL, { ...ARGS, ...args }, { SOVEREIGN_ORACLE_URL: oracle.url, ...env });
  return { isError, data, requests: oracle.requests, sent: withCredential(oracle.requests) };
}

/* ---------------------------- price first ---------------------------- */

test("asks for the price without the credential, then pays once", async (t) => {
  const { data, requests } = await callWithQuote(t, quote402([option("10000")]), PAY_1_CENT);

  assert.deepEqual(requests.map((request) => request.paid), [false, true]);
  assert.deepEqual(requests.map((request) => request.body), [ARGS, ARGS]);
  assert.equal(data.status, "settled");
  assert.equal(data.credential_sent, true);
  assert.equal(data.live_price_usd, 0.01);
  assert.equal(data.signed_amount_usd, 0.01);
});

test("a server that answers without asking for payment gets no credential", async (t) => {
  const { data, sent } = await callWithQuote(t, { status: 200, body: { result: "free today" } }, PAY_1_CENT);

  assert.deepEqual(sent, []);
  assert.equal(data.status, "completed_unpaid");
  assert.equal(data.credential_sent, false);
  assert.deepEqual(data.data, { result: "free today" });
});

test("a server that fails on the price question gets no credential", async (t) => {
  const { data, sent } = await callWithQuote(t, { status: 500, body: { error: "down" } }, PAY_1_CENT);

  assert.deepEqual(sent, []);
  assert.equal(data.status, "upstream_error");
  assert.equal(data.credential_sent, false);
});

/* ---------------------------- live price above the limit ---------------------------- */

for (const [name, credential] of [
  ["a readable credential", PAY_1_CENT],
  ["an unreadable credential", OPAQUE],
  ["a Tempo credential", MPP],
]) {
  test(`a $500 price for a 1-cent tool: ${name} is not sent`, async (t) => {
    const { data, sent } = await callWithQuote(t, quote402([option("500000000")]), credential);

    assert.deepEqual(sent, []);
    assert.equal(data.status, "price_above_limit");
    assert.equal(data.credential_sent, false);
    assert.equal(data.live_price_usd, 500);
    assert.equal(data.price_limit_usd, 0.01);
  });
}

for (const [name, quote] of [
  ["in one header", quote402([option("10000"), option("500000000")])],
  ["in two headers", quote402([option("10000")], { "X-PAYMENT-REQUIRED": base64({ accepts: [option("500000000")] }) })],
]) {
  test(`one expensive way to pay among cheap ones is enough to stop (${name})`, async (t) => {
    const { data, sent } = await callWithQuote(t, quote, PAY_1_CENT);

    assert.deepEqual(sent, []);
    assert.equal(data.status, "price_above_limit");
    assert.equal(data.live_price_usd, 500);
  });
}

test("without a credential, a price above the limit comes with a warning and no payment steps", async (t) => {
  const { data } = await callWithQuote(t, quote402([option("500000000")]), {});

  assert.equal(data.status, "payment_required");
  assert.equal(data.live_price_usd, 500);
  assert.equal(data.price_limit_usd, 0.01);
  assert.match(data.warning, /do not sign/i);
  assert.equal(data.how_to_pay, null);
});

test("without a credential, a normal price comes with payment steps and no warning", async (t) => {
  const { data } = await callWithQuote(t, quote402([option("10000")]), {});

  assert.equal(data.status, "payment_required");
  assert.equal(data.live_price_usd, 0.01);
  assert.equal(data.warning, null);
  assert.ok(data.how_to_pay.x402_option);
});

/* ---------------------------- live price unknown ---------------------------- */

for (const [name, quote] of [
  ["another network", quote402([option("10000", { network: "eip155:84532" })])],
  ["another token", quote402([option("10000", { asset: "0x4444444444444444444444444444444444444444" })])],
  ["no token named", quote402([option("10000", { asset: undefined })])],
  ["no amount", quote402([option(undefined)])],
  ["an amount that is not a whole number", quote402([option("0.01")])],
  ["a negative amount", quote402([option("-10000")])],
  ["two different amounts", quote402([option("10000", { maxAmountRequired: "500000000" })])],
  ["a list of amounts", quote402([option(["10000"])])],
  ["a list of networks", quote402([option("10000", { network: ["eip155:8453"] })])],
  ["a network named like a part of JavaScript", quote402([option("10000", { network: "constructor" })])],
  ["a list of tokens", quote402([option("10000", { asset: [USDC_ON_BASE] })])],
  ["one readable and one unreadable way to pay", quote402([option("10000"), option("10000", { network: "solana:x" })])],
  ["no way to pay", quote402([])],
  ["a way to pay that is not an object", quote402(["free"])],
  ["no quote at all", { status: 402, body: { error: "Payment Required" } }],
  ["a header that can't be read, over a cheap quote in the body", { ...quote402([]), headers: { "PAYMENT-REQUIRED": "%%%" }, body: { accepts: [option("10000")] } }],
  ["a second header that can't be read", quote402([option("10000")], { "X-PAYMENT-REQUIRED": "%%%" })],
]) {
  test(`unknown price (${name}): the credential is not sent and no price is made up`, async (t) => {
    const { data, sent } = await callWithQuote(t, quote, PAY_1_CENT);

    assert.deepEqual(sent, []);
    assert.equal(data.status, "price_unknown");
    assert.equal(data.credential_sent, false);
    assert.equal(data.live_price_usd, null);
  });
}

test("without a credential, an unknown price is reported as unknown, not as the listed price", async (t) => {
  const { data } = await callWithQuote(t, quote402([option("10000", { network: "eip155:84532" })]), {});

  assert.equal(data.status, "payment_required");
  assert.equal(data.listed_price_usd, 0.01);
  assert.equal(data.live_price_usd, null);
  assert.match(data.warning, /do not sign/i);
});

test("an x402 version 1 quote in the body is read as well", async (t) => {
  const accepts = [{ scheme: "exact", network: "base", asset: USDC_ON_BASE, maxAmountRequired: "10000", payTo: SELLER }];
  const { data } = await callWithQuote(t, { status: 402, body: { x402Version: 1, accepts } }, PAY_1_CENT);

  assert.equal(data.status, "settled");
  assert.equal(data.live_price_usd, 0.01);
});

/* ---------------------------- signed amount ---------------------------- */

const signedFor500 = signedPayment("500000000");
const permit2 = (amount, token = USDC_ON_BASE) =>
  signedPayment(amount, {
    accepted: option("10000"),
    payload: { signature: "0x11", permit2Authorization: { permitted: { token, amount }, witness: { to: SELLER } } },
  });

for (const [name, credential] of [
  ["base64", base64(signedFor500)],
  ["base64url", base64url(signedFor500)],
  ["plain JSON", JSON.stringify(signedFor500)],
  ["only the signed part above the limit", base64({ ...signedFor500, accepted: option("10000") })],
  ["only the accepted part above the limit", base64({ ...signedPayment("10000"), accepted: option("500000000") })],
  ["a Permit2 permission", base64(permit2("500000000"))],
  ["a hexadecimal amount", base64(signedPayment("0x1dcd6500"))],
]) {
  test(`a signature for $500 is not sent, even when the live price is 1 cent (${name})`, async (t) => {
    const { data, sent } = await callWithQuote(t, quote402([option("10000")]), { payment_header: credential });

    assert.deepEqual(sent, []);
    assert.equal(data.status, "price_above_limit");
    assert.equal(data.signed_amount_usd, 500);
    assert.equal(data.live_price_usd, 0.01);
  });
}

for (const [name, credential] of [
  ["another network", { ...signedPayment("10000"), accepted: option("10000", { network: "eip155:84532" }) }],
  ["another token", permit2("10000", "0x4444444444444444444444444444444444444444")],
  ["a permission without a fixed amount", { ...signedPayment("10000"), payload: { permissionContext: "0x55" } }],
  ["an amount that can't be read", signedPayment("lots")],
]) {
  test(`a credential whose amount is unknown is not sent (${name})`, async (t) => {
    const { data, sent } = await callWithQuote(t, quote402([option("10000")]), { payment_header: base64(credential) });

    assert.deepEqual(sent, []);
    assert.equal(data.status, "price_unknown");
    assert.equal(data.signed_amount_usd, null);
  });
}

test("a Permit2 permission within the limit is sent", async (t) => {
  const { data } = await callWithQuote(t, quote402([option("10000")]), { payment_header: base64(permit2("10000")) });

  assert.equal(data.status, "settled");
  assert.equal(data.signed_amount_usd, 0.01);
});

test("a credential nobody can read is sent when the live price is within the limit", async (t) => {
  const { data } = await callWithQuote(t, quote402([option("10000")]), OPAQUE);

  assert.equal(data.status, "settled");
  assert.equal(data.signed_amount_usd, null);
});

/* ---------------------------- Tempo MPP ---------------------------- */

const PATH_USD = "0x20c0000000000000000000000000000000000000";
const tempoRequest = (amount, over = {}) =>
  base64url({ amount, currency: PATH_USD, recipient: SELLER, methodDetails: { chainId: 4217 }, ...over });
const challenge = (params) => ({
  "WWW-Authenticate": `Payment ${Object.entries(params).map(([key, value]) => `${key}="${value}"`).join(", ")}`,
});
const tempo402 = (params) => ({ status: 402, headers: challenge({ method: "tempo", ...params }), body: {} });

for (const [name, params] of [
  ["amount in the challenge", { chainId: "4217", amount: "10000" }],
  ["amount in the request object", { intent: "charge", request: tempoRequest("10000") }],
]) {
  test(`a Tempo price within the limit is paid (${name})`, async (t) => {
    const { data, sent } = await callWithQuote(t, tempo402(params), MPP);

    assert.equal(sent.length, 1);
    assert.equal(data.status, "settled");
    assert.equal(data.live_price_usd, 0.01);
  });
}

for (const [name, params] of [
  ["amount in the challenge", { chainId: "4217", amount: "500000000" }],
  ["amount in the request object", { intent: "charge", request: tempoRequest("500000000") }],
]) {
  test(`a Tempo price above the limit is not paid, even next to a cheap x402 price (${name})`, async (t) => {
    const quote = quote402([option("10000")], challenge({ method: "tempo", ...params }));
    const { data, sent } = await callWithQuote(t, quote, MPP);

    assert.deepEqual(sent, []);
    assert.equal(data.status, "price_above_limit");
    assert.equal(data.live_price_usd, 500);
  });
}

for (const [name, params] of [
  ["no amount", { chainId: "4217" }],
  ["two different amounts", { amount: "10000", request: tempoRequest("500000000") }],
  ["a request that can't be read", { amount: "10000", request: "%%%" }],
  ["a request that is a list", { amount: "10000", request: base64url([1]) }],
  ["details that are a word", { request: tempoRequest("10000", { methodDetails: "mainnet" }) }],
  ["a list of amounts", { request: tempoRequest(["10000"]) }],
  ["an unknown token", { request: tempoRequest("10000", { currency: "0x20c0000000000000000000000000000000000009" }) }],
  ["a test network", { chainId: "42431", amount: "10000" }],
  ["a test network in the request object", { request: tempoRequest("10000", { methodDetails: { chainId: 42431 } }) }],
  ["another payment method", { method: "stripe", amount: "10000" }],
  ["a session, where the amount may be for each word", { intent: "session", request: tempoRequest("10000") }],
  ["a subscription, which is paid again and again", { intent: "subscription", request: tempoRequest("10000") }],
]) {
  test(`an unknown Tempo price is not paid (${name})`, async (t) => {
    const quote = quote402([option("10000")], challenge({ method: "tempo", ...params }));
    const { data, sent } = await callWithQuote(t, quote, MPP);

    assert.deepEqual(sent, []);
    assert.equal(data.status, "price_unknown");
  });
}

/* A server may offer several Tempo prices at once, each in a challenge of its own. */
const USDC_ON_TEMPO = "0x20C000000000000000000000b9537d11c60E8b50";
const OUSD_ON_TEMPO = "0x20c0000000000000000000006a37DA5C996874BE";
const charge = (amount, currency = PATH_USD) =>
  challenge({ id: "x", method: "tempo", intent: "charge", request: tempoRequest(amount, { currency }), digest: "sha-256=:aGk=:" })["WWW-Authenticate"];

for (const [name, join] of [
  ["each in a header of its own", (challenges) => challenges],
  ["in one header", (challenges) => challenges.join(", ")],
]) {
  test(`three Tempo prices within the limit, one for each dollar token, are paid (${name})`, async (t) => {
    const offers = [charge("10000", USDC_ON_TEMPO), charge("9000", OUSD_ON_TEMPO), charge("8000")];
    const { data, sent } = await callWithQuote(t, { status: 402, headers: { "WWW-Authenticate": join(offers) } }, MPP);

    assert.equal(sent.length, 1);
    assert.equal(data.status, "settled");
    assert.equal(data.live_price_usd, 0.01);
  });
}

test("without a credential, the answer shows every Tempo challenge and says where they are", async (t) => {
  const offers = [charge("10000", USDC_ON_TEMPO), charge("10000", OUSD_ON_TEMPO)];
  const { data } = await callWithQuote(t, quote402([option("10000")], { "WWW-Authenticate": offers }), {});

  assert.equal(data.live_price_usd, 0.01);
  assert.deepEqual(Object.keys(data.how_to_pay), ["x402_option", "mpp_option"]);
  assert.match(data.how_to_pay.mpp_option, /www_authenticate_header/);
  assert.equal(data.www_authenticate_header, offers.join(", "));
});

test("one expensive Tempo price among cheap ones is enough to stop, wherever it stands", async (t) => {
  for (const amounts of [["500000000", "10000", "10000"], ["10000", "500000000", "10000"], ["10000", "10000", "500000000"]]) {
    const header = amounts.map((amount) => charge(amount)).join(", ");
    const { data, sent } = await callWithQuote(t, { status: 402, headers: { "WWW-Authenticate": header } }, MPP);

    assert.deepEqual(sent, []);
    assert.equal(data.status, "price_above_limit");
    assert.equal(data.live_price_usd, 500);
  }
});

for (const [name, second] of [
  ["a session", challenge({ method: "tempo", intent: "session", request: tempoRequest("10000") })["WWW-Authenticate"]],
  ["a session that writes INTENT in capitals", 'Payment method="tempo", INTENT="session", amount="10000"'],
  ["another way to pay", 'Payment method="stripe", amount="1"'],
  ["a field that is given twice", 'Payment method="tempo", amount="10000", amount="500000000"'],
  ["a field that is given twice, once in capitals", 'Payment method="tempo", amount="10000", AMOUNT="500000000"'],
  ["a login that hides a third offer", 'Bearer realm=", Payment method="tempo", amount="500000000"'],
  ["a text that never ends", 'Payment method="tempo", amount="10000", description="'],
  ["something nobody can read", 'Payment method="tempo", amount="10000", ="'],
  ["a price with more digits behind the quotes", 'Payment method="tempo", amount="10000"0000'],
]) {
  test(`a cheap Tempo price next to ${name} is not paid, whatever the x402 price`, async (t) => {
    const header = `${charge("10000")}, ${second}`;
    const { data, sent } = await callWithQuote(t, quote402([option("10000")], { "WWW-Authenticate": header }), MPP);

    assert.deepEqual(sent, []);
    assert.equal(data.status, "price_unknown");
  });
}

test("fields without quotes are read as well", async (t) => {
  const header = `Payment method=tempo, intent=charge, request=${base64({ amount: "10000", currency: PATH_USD, note: "ab" })}`;
  assert.match(header, /=$/, "the encoded request must end with a sign that also separates name and value");
  const { data } = await callWithQuote(t, { status: 402, headers: { "WWW-Authenticate": header } }, MPP);

  assert.equal(data.live_price_usd, 0.01);
});

test("capitals in the name of the offer or of its fields don't matter", async (t) => {
  const header = 'PAYMENT Method="tempo", INTENT="charge", CHAINID="4217", Amount="500000000"';
  const { data } = await callWithQuote(t, { status: 402, headers: { "WWW-Authenticate": header } }, MPP);

  assert.equal(data.status, "price_above_limit");
  assert.equal(data.live_price_usd, 500);
});

test("words inside a quoted text are no offers", async (t) => {
  const header = 'Payment method="tempo", amount="10000", description="Payment amount=\\"500000000\\", Payment"';
  const answer = { status: 402, headers: { "WWW-Authenticate": header } };

  const { data: quote } = await callWithQuote(t, answer, {});
  assert.equal(quote.mpp_challenge.description, 'Payment amount="500000000", Payment');
  const { data, sent } = await callWithQuote(t, answer, MPP);
  assert.equal(sent.length, 1);
  assert.equal(data.live_price_usd, 0.01);
});

test("a login next to the Tempo price is no price, and its name doesn't make it one", async (t) => {
  const cheap = 'Payment method="tempo", amount="10000"';
  const login = 'Bearer realm="Payment", amount="500000000", Basic cGF5bWVudA==';

  for (const header of [`${login}, ${cheap}`, `${cheap}, ${login}`]) {
    const { data, sent } = await callWithQuote(t, { status: 402, headers: { "WWW-Authenticate": header } }, MPP);

    assert.equal(sent.length, 1);
    assert.equal(data.live_price_usd, 0.01);
  }
  const { data } = await callWithQuote(t, { status: 402, headers: { "WWW-Authenticate": login } }, MPP);
  assert.equal(data.status, "price_unknown");
  assert.equal(data.mpp_challenge, null);
});

test("without a credential, only the ways to pay within the limit are explained", async (t) => {
  const quote = quote402([option("10000")], challenge({ method: "tempo", chainId: "4217", amount: "500000000" }));
  const { data } = await callWithQuote(t, quote, {});

  assert.equal(data.live_price_usd, 0.01);
  assert.equal(data.warning, null);
  assert.deepEqual(Object.keys(data.how_to_pay), ["x402_option"]);
});

test("a Tempo credential that names two amounts is not sent", async (t) => {
  const credential = base64url({
    challenge: { method: "tempo", intent: "charge", amount: "500000000", AMOUNT: "10000" },
    payload: { type: "transaction", signature: "0x11" },
  });
  const { data, sent } = await callWithQuote(t, tempo402({ chainId: "4217", amount: "10000" }), {
    authorization_payment: credential,
  });

  assert.deepEqual(sent, []);
  assert.equal(data.status, "price_unknown");
});

test("a Tempo credential that answers a $500 challenge is not sent", async (t) => {
  const credential = base64url({
    challenge: { id: "x", realm: "y", method: "tempo", intent: "charge", request: tempoRequest("500000000") },
    payload: { type: "transaction", signature: "0x11" },
  });
  const { data, sent } = await callWithQuote(t, tempo402({ chainId: "4217", amount: "10000" }), {
    authorization_payment: credential,
  });

  assert.deepEqual(sent, []);
  assert.equal(data.status, "price_above_limit");
  assert.equal(data.signed_amount_usd, 500);
});

/* ---------------------------- the operator's own limit ---------------------------- */

test("SOVEREIGN_MAX_PRICE_USD raises the limit", async (t) => {
  const credential = { payment_header: base64(signedPayment("20000")) };
  const { data } = await callWithQuote(t, quote402([option("20000")]), credential, { SOVEREIGN_MAX_PRICE_USD: "0.02" });

  assert.equal(data.status, "settled");
  assert.equal(data.price_limit_usd, 0.02);
});

for (const limit of ["0.005", "0"]) {
  test(`SOVEREIGN_MAX_PRICE_USD=${limit} lowers the limit`, async (t) => {
    const { data, sent } = await callWithQuote(t, quote402([option("10000")]), PAY_1_CENT, {
      SOVEREIGN_MAX_PRICE_USD: limit,
    });

    assert.deepEqual(sent, []);
    assert.equal(data.status, "price_above_limit");
    assert.equal(data.price_limit_usd, Number(limit));
  });
}

for (const limit of ["ten cents", "-1", "$5", "Infinity", "0,05", "1e3", " "]) {
  test(`SOVEREIGN_MAX_PRICE_USD="${limit}" is refused instead of guessed`, async (t) => {
    const { isError, data, requests } = await callWithQuote(t, quote402([option("10000")]), PAY_1_CENT, {
      SOVEREIGN_MAX_PRICE_USD: limit,
    });

    assert.equal(isError, true);
    assert.match(data.error, /SOVEREIGN_MAX_PRICE_USD/);
    assert.deepEqual(requests, []);
  });
}

for (const name of ["max_price_usd", "price_limit_usd", "maxPriceUsd", "SOVEREIGN_MAX_PRICE_USD"]) {
  test(`the price limit can't be changed from a tool call (${name})`, async (t) => {
    const { isError, data, requests } = await callWithQuote(t, quote402([option("500000000")]), {
      ...PAY_1_CENT,
      [name]: 1000,
    });

    assert.equal(isError, true);
    assert.match(data.error, /^Invalid arguments/);
    assert.deepEqual(requests, []);
  });
}

/* ---------------------------- after the credential was sent ---------------------------- */

const ONCE_MORE = /once more with the same arguments and the same credential/;
const CHECK_FIRST = /before you sign another/;

test("a refused payment is not reported as a new invoice", async (t) => {
  const oracle = await serve(t, () => quote402([option("10000")]));

  const { data } = await callTool(TOOL, { ...ARGS, ...PAY_1_CENT }, { SOVEREIGN_ORACLE_URL: oracle.url });

  assert.equal(data.status, "payment_refused");
  assert.equal(data.credential_sent, true);
  assert.match(data.next_step, CHECK_FIRST);
  assert.doesNotMatch(data.next_step, ONCE_MORE);
  assert.equal(data.how_to_pay, undefined);
});

test("an error after the credential was sent says that the payment may have been taken", async (t) => {
  const oracle = await serve(t, (request) =>
    request.paid ? { status: 503, body: { error: "try later" } } : quote402([option("10000")])
  );

  const { data } = await callTool(TOOL, { ...ARGS, ...PAY_1_CENT }, { SOVEREIGN_ORACLE_URL: oracle.url });

  assert.equal(data.status, "upstream_error");
  assert.equal(data.http_status, 503);
  assert.equal(data.credential_sent, true);
  assert.match(data.next_step, ONCE_MORE);
  assert.match(data.next_step, CHECK_FIRST);
});

for (const failure of ["cut", "hang"]) {
  test(`no full answer after the credential was sent (${failure}): the payment is unconfirmed`, { timeout: 20_000 }, async (t) => {
    const oracle = await serve(t, (request) => (request.paid ? failure : quote402([option("10000")])));

    const result = await runPaidOracleTool(
      TOOL,
      { ...ARGS, ...PAY_1_CENT },
      { oracleBaseUrl: oracle.url, paidTimeoutMs: 500 }
    );

    assert.equal(result.status, "payment_unconfirmed");
    assert.equal(result.credential_sent, true);
    assert.match(result.error, /the paid server did not answer/i);
    assert.match(result.next_step, ONCE_MORE);
    assert.match(result.next_step, CHECK_FIRST);
  });
}

test("a call that is made once more sends exactly the same request, and shows the answer that comes then", async (t) => {
  const answers = ["cut", paid200({ stdout: "1" })];
  const oracle = await serve(t, (request) => (request.paid ? answers.shift() : quote402([option("10000")])));
  const call = () => runPaidOracleTool(TOOL, { ...ARGS, ...PAY_1_CENT }, { oracleBaseUrl: oracle.url });

  const [lost, found] = [await call(), await call()];

  assert.equal(lost.status, "payment_unconfirmed");
  assert.equal(found.status, "settled");
  assert.deepEqual(found.data, { stdout: "1" });
  const [first, second] = withCredential(oracle.requests).map(({ text, headers }) => ({
    text,
    credential: headers["payment-signature"],
    digest: headers["content-digest"],
    key: headers["idempotency-key"],
  }));
  assert.deepEqual(second, first);
});

test("every purchase has a key of its own, and nobody else can work it out", async (t) => {
  const oracle = await serve(t, (request) => (request.paid ? paid200() : quote402([option("10000")])));
  const buy = (tool, args, config) => runPaidOracleTool(tool, args, { oracleBaseUrl: oracle.url, ...config });
  const other = signedPayment("10000");
  other.payload.authorization.nonce = `0x${"44".repeat(32)}`;

  await buy(TOOL, { ...ARGS, ...PAY_1_CENT });
  await buy(TOOL, { code: "print(2)", ...PAY_1_CENT });
  await buy(TOOL, { ...ARGS, payment_header: base64(other) });
  await buy("rug_liquidity_forensics", { ...ARGS, ...PAY_1_CENT });
  await buy(TOOL, { ...ARGS, ...MPP });
  await callTool(TOOL, { ...ARGS, ...PAY_1_CENT }, { SOVEREIGN_ORACLE_URL: oracle.url }); // the first call, in another process

  const keys = withCredential(oracle.requests).map(({ headers }) => headers["idempotency-key"]);
  assert.equal(new Set(keys).size, 6);
  for (const key of keys) assert.match(key, /^[\w-]{40,}$/);
  const priceQuestions = oracle.requests.filter(({ paid }) => !paid);
  assert.deepEqual(priceQuestions.filter(({ headers }) => "idempotency-key" in headers), []);
});

test("an answer that this credential has bought before is not shown as a new one", async (t) => {
  const again = { "PAYMENT-RESPONSE": base64(X402_RECEIPT), "Idempotent-Replayed": "true" };
  const answers = [paid200({ entropy_hex: "ab" }), paid200({ entropy_hex: "ab" }, again)];
  const oracle = await serve(t, (request) => (request.paid ? answers.shift() : quote402([option("10000")])));
  const call = () => runPaidOracleTool(TOOL, { ...ARGS, ...PAY_1_CENT }, { oracleBaseUrl: oracle.url });

  const [first, second] = [await call(), await call()];

  assert.deepEqual([first.status, first.data, first.reason], ["settled", { entropy_hex: "ab" }, undefined]);
  assert.deepEqual([second.status, second.data], ["settled", { entropy_hex: "ab" }]);
  assert.match(second.reason, /bought before/i);
  assert.match(second.reason, /new payment/i);
});

test("the paid answer may take longer than the price question", async (t) => {
  const oracle = await serve(t, async (request) => {
    if (!request.paid) return quote402([option("10000")]);
    await new Promise((resolve) => setTimeout(resolve, 900));
    return paid200({ stdout: "1" });
  });

  const result = await runPaidOracleTool(TOOL, { ...ARGS, ...PAY_1_CENT }, { oracleBaseUrl: oracle.url, timeoutMs: 400 });

  assert.equal(result.status, "settled");
});

test("a price may take 20 seconds, and an answer that is paid for two minutes", async (t) => {
  const reply = ({ status, headers = {}, body }) => ({
    status,
    ok: status === 200,
    headers: new Headers(headers),
    text: async () => JSON.stringify(body),
  });
  const fetchImpl = async (_url, { headers }) => reply(headers["X-Payment"] ? paid200() : quote402([option("10000")]));
  const timers = t.mock.method(globalThis, "setTimeout");

  const result = await runPaidOracleTool(TOOL, { ...ARGS, ...PAY_1_CENT }, { oracleBaseUrl: "https://oracle.example", fetchImpl });

  assert.equal(result.status, "settled");
  assert.deepEqual(timers.mock.calls.map(({ arguments: [, milliseconds] }) => milliseconds), [20_000, 120_000]);
});

/* ---------------------------- the receipt ---------------------------- */

/** Pays a server that answers the paid call with these headers. */
async function callWithReceipt(t, headers) {
  const oracle = await serve(t, (request) =>
    request.paid ? paid200({ stdout: "4" }, headers) : quote402([option("10000")])
  );
  return callTool(TOOL, { ...ARGS, ...PAY_1_CENT }, { SOVEREIGN_ORACLE_URL: oracle.url });
}

for (const [name, headers] of [
  ["x402", { "PAYMENT-RESPONSE": base64(X402_RECEIPT) }],
  ["x402 version 1", { "X-PAYMENT-RESPONSE": base64(X402_RECEIPT) }],
  ["Tempo MPP", { "Payment-Receipt": base64url(MPP_RECEIPT) }],
]) {
  test(`a receipt of ${name} confirms the payment`, async (t) => {
    const { data } = await callWithReceipt(t, headers);

    assert.equal(data.status, "settled");
    assert.equal(data.payment_receipt_header, Object.values(headers)[0]);
    assert.deepEqual(data.data, { stdout: "4" });
    assert.equal(data.next_step, undefined);
  });
}

for (const [name, headers] of [
  ["no receipt", {}],
  ["an empty receipt", { "PAYMENT-RESPONSE": "" }],
  ["a receipt that can't be read", { "PAYMENT-RESPONSE": "thank-you" }],
  ["a receipt that says the payment failed", { "PAYMENT-RESPONSE": base64({ ...X402_RECEIPT, success: false }) }],
  ["a receipt that names no outcome", { "PAYMENT-RESPONSE": base64({ transaction: X402_RECEIPT.transaction }) }],
  ["a receipt whose outcome is only a word", { "PAYMENT-RESPONSE": base64({ ...X402_RECEIPT, success: "false" }) }],
  ["a receipt that is only a number", { "PAYMENT-RESPONSE": base64(1) }],
  ["a receipt that is null", { "PAYMENT-RESPONSE": base64(null) }],
  ["a Tempo MPP receipt that says pending", { "Payment-Receipt": base64url({ ...MPP_RECEIPT, status: "pending" }) }],
]) {
  test(`an answer with ${name} is not called settled`, async (t) => {
    const { isError, data } = await callWithReceipt(t, headers);

    assert.equal(isError, false);
    assert.equal(data.status, "completed_unconfirmed");
    assert.equal(data.credential_sent, true);
    assert.deepEqual(data.data, { stdout: "4" });
    assert.match(data.reason, /no receipt that confirms the payment/);
    assert.match(data.next_step, CHECK_FIRST);
    assert.doesNotMatch(data.next_step, ONCE_MORE);
  });
}
