/**
 * Every tool says in its inputSchema which arguments it takes. A call that doesn't fit is
 * refused before anything is sent, and the refusal never repeats a value: it may be a credential.
 */
import test from "node:test";
import assert from "node:assert/strict";

import { TOOL_DEFINITIONS, executeTool } from "../src/tools.mjs";
import { callTool, option, quote402, serve } from "../test-support/helpers.mjs";

const TOKEN = `0x${"5".repeat(40)}`;
const SECRET = "made-up-credential-1234567890";

/** Runs a tool that must not send anything, and returns the refusal. */
async function refusal(name, args) {
  const sent = [];
  const note = async (...call) => sent.push(call);
  let message;
  await assert.rejects(executeTool(name, args, { fetchImpl: note, lookupFn: note }), (err) => {
    message = err.message;
    return true;
  });
  assert.deepEqual(sent, []);
  assert.match(message, /^Invalid arguments: .*Nothing was sent\.$/);
  return message;
}

for (const [tool, args, words] of [
  ["funding_arb_preview", { min_volume_usd: "abc" }, "min_volume_usd must be a number from 0 to 1000000000"],
  ["funding_arb_preview", { min_volume_usd: "250000" }, "min_volume_usd must be a number"],
  ["funding_arb_preview", { min_apr_pct: -1 }, "min_apr_pct must be a number from 0 to 10000"],
  ["funding_arb_preview", { min_apr_pct: Number.NaN }, "min_apr_pct must be a number"],
  ["funding_arb_preview", { max_results: 2.5 }, "max_results must be a whole number from 1 to 10"],
  ["funding_arb_preview", { max_results: 11 }, "max_results must be a whole number from 1 to 10"],
  ["x402_endpoint_probe", { target_url: "https://shop.example", expected_max_usd: "0.01" }, "expected_max_usd must be a number"],
  ["x402_endpoint_probe", { target_url: "https://shop.example", check_well_known: "no" }, "check_well_known must be true or false"],
  ["x402_endpoint_probe", { target_url: "https://shop.example", method: "DELETE" }, "method must be POST or GET"],
  ["x402_endpoint_probe", { target_url: ["https://shop.example"] }, "target_url must be text"],
  ["x402_endpoint_probe", {}, "target_url is missing"],
  ["x402_endpoint_probe", { target_url: null }, "target_url is missing"],
  ["rug_liquidity_forensics", { token_address: "0x1234" }, "token_address must be text"],
  ["rug_liquidity_forensics", { token_address: `${TOKEN}\n` }, "token_address must be text"],
  ["erc8183_evaluate_deliverable", { deliverable_type: "json_payload", required_keys: "ok" }, "required_keys must be a list"],
  ["erc8183_evaluate_deliverable", { deliverable_type: "json_payload", required_keys: ["ok", 1] }, "required_keys must be a list"],
  ["seller_arbitrage_audit", { urls: [] }, "urls must be a list of 1 to 5"],
  ["seller_arbitrage_audit", { urls: Array(6).fill("https://shop.example") }, "urls must be a list of 1 to 5"],
  ["verify_code_sandbox", { code: "print(1)", timeout_sec: "5" }, "timeout_sec must be a whole number from 1 to 10"],
  ["verify_code_sandbox", { code: 5 }, "code must be text"],
]) {
  test(`${tool} refuses ${JSON.stringify(args).slice(0, 70)}`, async () => {
    const message = await refusal(tool, args);

    assert.ok(message.includes(words), message);
  });
}

test("a refusal never repeats what was given", async () => {
  const wrongValue = await refusal("verify_code_sandbox", { code: "print(1)", timeout_sec: SECRET });
  const wrongName = await refusal("verify_code_sandbox", { code: "print(1)", [SECRET]: true });

  assert.ok(!wrongValue.includes(SECRET), wrongValue);
  assert.ok(!wrongName.includes(SECRET), wrongName);
  assert.match(wrongName, /takes only .*code, timeout_sec, payment_header/);
});

for (const name of ["__proto__", "constructor", "toString"]) {
  test(`an argument called ${name} is unknown, like any other`, async () => {
    const message = await refusal("funding_arb_preview", JSON.parse(`{"${name}": {"max_results": 1}}`));

    assert.match(message, /takes only/);
  });
}

for (const [name, args] of [
  ["a list", ["https://shop.example"]],
  ["an empty list", []],
  ["a text", "https://shop.example"],
  ["a number", 5],
]) {
  test(`arguments that are ${name} are refused, not replaced by the defaults`, async (t) => {
    const markets = await serve(t, () => ({ status: 200, body: {} }));

    const { isError, data } = await callTool("funding_arb_preview", args, {
      HYPERLIQUID_API_URL: markets.url,
      LIGHTER_FUNDING_URL: markets.url,
    });

    assert.equal(isError, true);
    assert.match(data.error, /^Invalid arguments/);
    assert.deepEqual(markets.requests, []);
  });
}

test("null means that an optional argument was left out", async (t) => {
  const oracle = await serve(t, () => quote402([option("10000")]));

  const { data } = await callTool(
    "verify_code_sandbox",
    { code: "print(1)", timeout_sec: null, payment_header: null },
    { SOVEREIGN_ORACLE_URL: oracle.url }
  );

  assert.equal(data.status, "payment_required");
  assert.deepEqual(oracle.requests[0].body, { code: "print(1)" });
});

test("values at the edge of what a schema allows are taken", async (t) => {
  const markets = await serve(t, () => ({ status: 200, body: {} }));
  const env = { HYPERLIQUID_API_URL: markets.url, LIGHTER_FUNDING_URL: markets.url };

  for (const args of [
    { min_apr_pct: 0, min_volume_usd: 0, max_results: 1 },
    { min_apr_pct: 10000, min_volume_usd: 1000000000, max_results: 10 },
  ]) {
    const { isError, data } = await callTool("funding_arb_preview", args, env);

    assert.equal(isError, false);
    assert.deepEqual(data.filters, args);
  }
});

test("the schemas use no rule that isn't checked", () => {
  const CHECKED = new Set(["type", "enum", "minimum", "maximum", "minItems", "maxItems", "items", "pattern"]);
  const TEXT_ONLY = new Set(["description", "default"]);
  const walk = (schema, place) => {
    for (const rule of Object.keys(schema)) {
      assert.ok(CHECKED.has(rule) || TEXT_ONLY.has(rule), `${place}: ${rule}`);
    }
    if (schema.items) walk(schema.items, `${place}[]`);
  };

  for (const { name, inputSchema } of TOOL_DEFINITIONS) {
    const { type, required = [], properties, additionalProperties, ...others } = inputSchema;
    assert.deepEqual([type, additionalProperties, others], ["object", false, {}], name);
    assert.deepEqual(required.filter((key) => !(key in properties)), [], name);
    for (const [key, schema] of Object.entries(properties)) walk(schema, `${name}.${key}`);
  }
});
