/**
 * A payment credential is worth money. These tests pin down where it may go:
 * only to the configured server, only over an encrypted connection, one at a time,
 * and never into the tool's own output.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";

import { runPaidOracleTool } from "../src/tools.mjs";
import {
  base64,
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
const X402 = base64(signedPayment("10000"));
const MPP = "made-up-tempo-credential";

const sellerAt1Cent = (request) => (request.paid ? paid200() : quote402([option("10000")]));

/* ---------------------------- redirects ---------------------------- */

for (const status of [301, 302, 303, 307, 308]) {
  for (const credential of [{ payment_header: X402 }, { authorization_payment: MPP }]) {
    const rail = Object.keys(credential)[0];

    test(`a ${status} redirect never carries ${rail} to another host`, async (t) => {
      const elsewhere = await serve(t, sellerAt1Cent);
      const oracle = await serve(t, (request) =>
        request.paid
          ? { status, headers: { Location: `http://localhost:${elsewhere.port}/v1/verify-code` } }
          : quote402([option("10000")])
      );

      const { data } = await callTool(TOOL, { ...ARGS, ...credential }, { SOVEREIGN_ORACLE_URL: oracle.url });

      assert.deepEqual(elsewhere.requests, []);
      assert.equal(data.status, "upstream_error");
      assert.equal(data.http_status, status);
    });
  }
}

test("a redirect to another path on the same host is not followed either", async (t) => {
  const oracle = await serve(t, (request) => {
    if (request.url === "/moved") return paid200();
    return request.paid ? { status: 307, headers: { Location: "/moved" } } : quote402([option("10000")]);
  });

  const { data } = await callTool(TOOL, { ...ARGS, payment_header: X402 }, { SOVEREIGN_ORACLE_URL: oracle.url });

  assert.deepEqual(oracle.requests.filter((request) => request.url === "/moved"), []);
  assert.equal(data.status, "upstream_error");
  assert.equal(data.http_status, 307);
});

test("a redirect in answer to the price question is not followed", async (t) => {
  const elsewhere = await serve(t, sellerAt1Cent);
  const oracle = await serve(t, () => ({
    status: 307,
    headers: { Location: `http://localhost:${elsewhere.port}/v1/verify-code` },
  }));

  const { data } = await callTool(TOOL, { ...ARGS, payment_header: X402 }, { SOVEREIGN_ORACLE_URL: oracle.url });

  assert.deepEqual(elsewhere.requests, []);
  assert.deepEqual(withCredential(oracle.requests), []);
  assert.equal(data.status, "upstream_error");
});

/* ---------------------------- encryption ---------------------------- */

/** Records every request instead of sending it. */
function recordingFetch() {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url: String(url), headers: init.headers });
    const paid = Boolean(init.headers["X-Payment"] || init.headers.Authorization);
    const answer = sellerAt1Cent({ paid });
    return new Response(JSON.stringify(answer.body), { status: answer.status, headers: answer.headers });
  };
  return { calls, fetchImpl };
}

for (const oracleBaseUrl of [
  "http://oracle.example",
  "http://10.0.0.5:8000",
  "http://192.168.1.20",
  "http://127.0.0.1.oracle.example",
  "http://localhost.oracle.example",
  "http://my-localhost:8000",
  "http://127.0.0.1@oracle.example",
  "http://localhost@oracle.example",
  "https://user@oracle.example",
  "ftp://oracle.example",
  "oracle.example",
]) {
  test(`paid tools send nothing to ${oracleBaseUrl}`, async () => {
    const { calls, fetchImpl } = recordingFetch();

    await assert.rejects(
      runPaidOracleTool(TOOL, { ...ARGS, payment_header: X402 }, { oracleBaseUrl, fetchImpl }),
      /SOVEREIGN_ORACLE_URL/
    );

    assert.deepEqual(calls, []);
  });
}

for (const oracleBaseUrl of [
  "https://oracle.example",
  "https://oracle.example/",
  "http://127.0.0.1:8000",
  "http://localhost:8000",
  "http://[::1]:8000",
]) {
  test(`paid tools work with ${oracleBaseUrl}`, async () => {
    const { calls, fetchImpl } = recordingFetch();

    const result = await runPaidOracleTool(
      TOOL,
      { ...ARGS, payment_header: X402 },
      { oracleBaseUrl, fetchImpl }
    );

    assert.equal(result.status, "settled");
    assert.equal(calls.at(-1).url, `${oracleBaseUrl.replace(/\/$/, "")}/v1/verify-code`);
  });
}

test("the error names the setting, says that nothing was sent, and does not repeat a password", async () => {
  const { isError, data, printed } = await callTool(TOOL, ARGS, {
    SOVEREIGN_ORACLE_URL: "https://user:made-up-password@oracle.example",
  });

  assert.equal(isError, true);
  assert.match(data.error, /SOVEREIGN_ORACLE_URL/);
  assert.match(data.error, /https/);
  assert.match(data.error, /nothing was sent/i);
  assert.ok(!printed.includes("made-up-password"));
});

/* ---------------------------- credentials that can't be sent ---------------------------- */

const FIRST_HALF = "Zmlyc3QtaGFsZi1vZi1hLWNyZWRlbnRpYWw";
const SECOND_HALF = "c2Vjb25kLWhhbGYtb2YtYS1jcmVkZW50aWFs";

for (const [name, character] of [
  ["LF", "\n"],
  ["CRLF", "\r\n"],
  ["CR", "\r"],
  ["TAB", "\t"],
  ["a non-ASCII character", "\u06F1"],
]) {
  for (const [place, build] of [
    ["the payment_header argument", (value) => [{ payment_header: value }, {}]],
    ["the authorization_payment argument", (value) => [{ authorization_payment: value }, {}]],
    ["SOVEREIGN_PAYMENT_HEADER", (value) => [{}, { SOVEREIGN_PAYMENT_HEADER: value }]],
    ["SOVEREIGN_AUTHORIZATION_PAYMENT", (value) => [{}, { SOVEREIGN_AUTHORIZATION_PAYMENT: value }]],
  ]) {
    test(`${name} inside ${place}: nothing is sent and the value is not shown`, async (t) => {
      const oracle = await serve(t, sellerAt1Cent);
      const [args, env] = build(`${FIRST_HALF}${character}${SECOND_HALF}`);

      const { isError, data, printed } = await callTool(
        TOOL,
        { ...ARGS, ...args },
        { SOVEREIGN_ORACLE_URL: oracle.url, ...env }
      );

      assert.equal(isError, true);
      assert.match(data.error, /line break|not allowed/i);
      assert.deepEqual(oracle.requests, []);
      assert.ok(!printed.includes(FIRST_HALF), "the first half was printed");
      assert.ok(!printed.includes(SECOND_HALF), "the second half was printed");
    });
  }
}

test("a line break at the end of a credential is trimmed and the credential arrives", async (t) => {
  const oracle = await serve(t, sellerAt1Cent);

  const { data } = await callTool(TOOL, ARGS, {
    SOVEREIGN_ORACLE_URL: oracle.url,
    SOVEREIGN_PAYMENT_HEADER: `${X402}\n`,
  });

  assert.equal(data.status, "settled");
  assert.equal(oracle.requests.at(-1).headers["x-payment"], X402);
});

test("a payment argument that isn't text is refused", async (t) => {
  const oracle = await serve(t, sellerAt1Cent);

  const { isError, data } = await callTool(
    TOOL,
    { ...ARGS, payment_header: signedPayment("10000") },
    { SOVEREIGN_ORACLE_URL: oracle.url }
  );

  assert.equal(isError, true);
  assert.match(data.error, /payment_header/);
  assert.deepEqual(oracle.requests, []);
});

test("a server that repeats the request headers can't get the credential into the output", async (t) => {
  const oracle = await serve(t, (request) =>
    request.paid ? { status: 500, body: { received_headers: request.headers } } : quote402([option("10000")])
  );

  for (const env of [{ SOVEREIGN_PAYMENT_HEADER: X402 }, { SOVEREIGN_AUTHORIZATION_PAYMENT: MPP }]) {
    const { data, printed } = await callTool(TOOL, ARGS, { SOVEREIGN_ORACLE_URL: oracle.url, ...env });

    assert.equal(data.status, "upstream_error");
    assert.ok(!printed.includes(Object.values(env)[0]), `${Object.keys(env)[0]} was printed`);
  }
});

/* ---------------------------- checksum of the question ---------------------------- */

for (const [rail, credential] of [
  ["x402", { payment_header: X402 }],
  ["Tempo", { authorization_payment: MPP }],
]) {
  // With it the server can check that the text is the one that was paid for.
  test(`a call paid over ${rail} carries the RFC 9530 checksum of exactly the text that was sent`, async (t) => {
    const oracle = await serve(t, sellerAt1Cent);

    await callTool(TOOL, { code: 'print("\u0633\u0644\u0627\u0645")', ...credential }, { SOVEREIGN_ORACLE_URL: oracle.url });

    assert.equal(oracle.requests.length, 2);
    for (const { headers, text } of oracle.requests) {
      const checksum = createHash("sha256").update(text, "utf8").digest("base64");
      assert.equal(headers["content-digest"], `sha-256=:${checksum}:`);
    }
  });
}

/* ---------------------------- one credential at a time ---------------------------- */

for (const [name, args, env] of [
  ["two arguments", { payment_header: X402, authorization_payment: MPP }, {}],
  ["two environment variables", {}, { SOVEREIGN_PAYMENT_HEADER: X402, SOVEREIGN_AUTHORIZATION_PAYMENT: MPP }],
]) {
  test(`${name} with a credential each: nothing is sent`, async (t) => {
    const oracle = await serve(t, sellerAt1Cent);

    const { isError, data } = await callTool(
      TOOL,
      { ...ARGS, ...args },
      { SOVEREIGN_ORACLE_URL: oracle.url, ...env }
    );

    assert.equal(isError, true);
    assert.match(data.error, /only one/i);
    assert.deepEqual(oracle.requests, []);
  });
}

test("an argument replaces the environment's credential instead of joining it", async (t) => {
  const oracle = await serve(t, sellerAt1Cent);

  await callTool(
    TOOL,
    { ...ARGS, payment_header: X402 },
    { SOVEREIGN_ORACLE_URL: oracle.url, SOVEREIGN_AUTHORIZATION_PAYMENT: MPP }
  );
  await callTool(
    TOOL,
    { ...ARGS, authorization_payment: MPP },
    { SOVEREIGN_ORACLE_URL: oracle.url, SOVEREIGN_PAYMENT_HEADER: X402 }
  );

  const [byX402, byMpp] = withCredential(oracle.requests);
  assert.equal(byX402.headers["x-payment"], X402);
  assert.equal(byX402.headers.authorization, undefined);
  assert.equal(byMpp.headers.authorization, `Payment ${MPP}`);
  assert.equal(byMpp.headers["x-payment"], undefined);
  assert.equal(byMpp.headers["payment-signature"], undefined);
});

for (const argument of ["payment_header", "authorization_payment"]) {
  for (const [variable, value] of [
    ["SOVEREIGN_PAYMENT_HEADER", X402],
    ["SOVEREIGN_AUTHORIZATION_PAYMENT", MPP],
  ]) {
    test(`an empty ${argument} switches ${variable} off for this call`, async (t) => {
      const oracle = await serve(t, sellerAt1Cent);

      for (const empty of ["", "  ", null]) {
        const { data } = await callTool(
          TOOL,
          { ...ARGS, [argument]: empty },
          { SOVEREIGN_ORACLE_URL: oracle.url, [variable]: value }
        );

        assert.equal(data.status, "payment_required");
      }
      assert.deepEqual(withCredential(oracle.requests), []);
    });
  }
}
