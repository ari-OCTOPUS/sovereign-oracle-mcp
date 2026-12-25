/**
 * The paid tools need a server that may be switched off. Then the answer must say so in
 * plain words, ask for no payment and send none.
 */
import test from "node:test";
import assert from "node:assert/strict";

import { runPaidOracleTool } from "../src/tools.mjs";
import { base64, callTool, option, quote402, serve, signedPayment, withCredential } from "../test-support/helpers.mjs";

const TOOL = "verify_code_sandbox"; // listed at $0.01
const ARGS = { code: "print(1)" };
const PAY_1_CENT = { payment_header: base64(signedPayment("10000")) };
const ERROR_PAGE = `<!DOCTYPE html><html><head><title>Tunnel error</title></head><body>${"error ".repeat(900)}</body></html>`;

/** The answer for a server that isn't there: nothing sent, nothing asked for, nothing to pay. */
function assertUnavailable({ isError, data }, httpStatus) {
  assert.equal(data.status, "server_unavailable");
  assert.equal(data.http_status, httpStatus);
  assert.equal(data.credential_sent, false);
  assert.equal(isError, true);
  assert.match(data.next_step, /no payment was sent/i);
  assert.match(data.next_step, /do not sign/i);
  assert.match(data.next_step, /funding_arb_preview.*x402_endpoint_probe/);
  for (const field of ["how_to_pay", "x402_quote", "mpp_challenge", "live_price_usd"]) {
    assert.equal(data[field], undefined, field);
  }
}

for (const [name, credential] of [["without a credential", {}], ["with a credential", PAY_1_CENT]]) {
  // 502 to 504 come from a gateway with no server behind it; 520 to 530 are Cloudflare's own.
  for (const status of [502, 503, 504, 520, 530]) {
    test(`an error page (${status}) in place of the server, ${name}`, async (t) => {
      const gateway = await serve(t, () => ({ status, headers: { "Content-Type": "text/html" }, body: ERROR_PAGE }));

      const answer = await callTool(TOOL, { ...ARGS, ...credential }, { SOVEREIGN_ORACLE_URL: gateway.url });

      assertUnavailable(answer, status);
      assert.equal(gateway.requests.length, 1);
      assert.deepEqual(withCredential(gateway.requests), []);
      assert.match(answer.data.error, new RegExp(`HTTP ${status}`));
      assert.doesNotMatch(answer.printed, /DOCTYPE|error error/);
    });
  }

  test(`nothing listens at the address, ${name}`, async (t) => {
    const gone = await serve(t, () => assert.fail("nothing should arrive here"));
    await gone.close();

    const answer = await callTool(TOOL, { ...ARGS, ...credential }, { SOVEREIGN_ORACLE_URL: gone.url });

    assertUnavailable(answer, null);
    assert.match(answer.data.error, /ECONNREFUSED/);
  });

  test(`the connection is cut before an answer, ${name}`, async (t) => {
    const oracle = await serve(t, () => "cut");

    const answer = await callTool(TOOL, { ...ARGS, ...credential }, { SOVEREIGN_ORACLE_URL: oracle.url });

    assertUnavailable(answer, null);
    assert.deepEqual(withCredential(oracle.requests), []);
  });
}

test("no full answer to the price question within the time limit", { timeout: 20_000 }, async (t) => {
  const oracle = await serve(t, () => "hang");

  const result = await runPaidOracleTool(TOOL, { ...ARGS, ...PAY_1_CENT }, { oracleBaseUrl: oracle.url, timeoutMs: 500 });

  assert.equal(result.status, "server_unavailable");
  assert.match(result.error, /within 0\.5 seconds/);
  assert.deepEqual(withCredential(oracle.requests), []);
});

for (const status of [500, 501, 505, 519, 531]) {
  test(`a ${status} answer is an error of a server that is there`, async (t) => {
    const oracle = await serve(t, () => ({ status, body: { error: "a bug" } }));

    const { data } = await callTool(TOOL, ARGS, { SOVEREIGN_ORACLE_URL: oracle.url });

    assert.equal(data.status, "upstream_error");
    assert.deepEqual(data.error, { error: "a bug" });
  });
}

test("a server that goes away after the credential was sent is not called unavailable", async (t) => {
  const oracle = await serve(t, (request) =>
    request.paid ? { status: 530, headers: { "Content-Type": "text/html" }, body: ERROR_PAGE } : quote402([option("10000")])
  );

  const { data } = await callTool(TOOL, { ...ARGS, ...PAY_1_CENT }, { SOVEREIGN_ORACLE_URL: oracle.url });

  assert.equal(data.status, "upstream_error");
  assert.equal(data.credential_sent, true);
  assert.match(data.next_step, /before you sign another/i);
});
