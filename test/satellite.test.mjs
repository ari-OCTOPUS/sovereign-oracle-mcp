/**
 * What a system that runs this module can rely on: a description it can read
 * (satellite.json), a stop file that is obeyed, and times in Sydney time.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { sydneyTime } from "../src/host.mjs";
import {
  DEFAULT_HYPERLIQUID_URL,
  DEFAULT_LIGHTER_URL,
  DEFAULT_ORACLE_BASE_URL,
  PACKAGE_VERSION,
  TOOL_DEFINITIONS,
  executeTool,
} from "../src/tools.mjs";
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

const read = (file) => readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
const satellite = () => JSON.parse(read("satellite.json"));
const PAYMENT = { payment_header: base64(signedPayment("10000")) };

/** A folder of its own for each test, with the path of a stop file that doesn't exist yet. */
function stopFile(t) {
  const folder = mkdtempSync(path.join(os.tmpdir(), "oracle-stop-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  return path.join(folder, "STOP");
}

/* ---------------------------- satellite.json ---------------------------- */

test("satellite.json describes this version of the package", () => {
  const { satellite: format, name, version, kind, needs } = satellite();
  const pkg = JSON.parse(read("package.json"));

  assert.deepEqual(
    { format, name, version, kind, node: needs.node },
    { format: 1, name: pkg.name, version: PACKAGE_VERSION, kind: "mcp-stdio", node: pkg.engines.node }
  );
  assert.ok(pkg.files.includes("satellite.json"));
});

test("satellite.json lists every setting that the code reads, and marks the credentials as secret", () => {
  const used = new Set();
  for (const file of ["src/tools.mjs", "src/payments.mjs", "src/host.mjs", "src/mcp_server.mjs", "bin/cli.mjs"]) {
    for (const [, name] of read(file).matchAll(/process\.env\.([A-Z_]+)/g)) used.add(name);
    for (const [, name] of read(file).matchAll(/variable: "([A-Z_]+)"/g)) used.add(name);
  }
  const { settings, stop_file_setting: stopSetting } = satellite();

  assert.deepEqual(settings.map(({ name }) => name).sort(), [...used].sort());
  assert.deepEqual(
    settings.filter(({ secret }) => secret).map(({ name }) => name).sort(),
    ["SOVEREIGN_AUTHORIZATION_PAYMENT", "SOVEREIGN_PAYMENT_HEADER"]
  );
  assert.ok(used.has(stopSetting));
});

test("satellite.json lists every host that the code contacts on its own", () => {
  const { hosts } = satellite();

  for (const url of [DEFAULT_ORACLE_BASE_URL, DEFAULT_HYPERLIQUID_URL, DEFAULT_LIGHTER_URL]) {
    assert.ok(hosts.includes(new URL(url).hostname), url);
  }
});

test("satellite.json starts the server and checks it with files that exist", () => {
  const { start, check } = satellite();

  assert.deepEqual(start, ["node", "bin/cli.mjs"]);
  assert.deepEqual(check, ["node", "--test"]);
  assert.ok(read(start[1]));
});

/* ---------------------------- stop file ---------------------------- */

const ANY_CALL = {
  funding_arb_preview: {},
  x402_endpoint_probe: { target_url: "https://example.com" },
  rug_liquidity_forensics: { token_address: `0x${"5".repeat(40)}` },
  erc8183_evaluate_deliverable: { deliverable_type: "json_payload" },
  funding_arbitrage_pro: {},
  seller_arbitrage_audit: { urls: ["https://example.com"] },
  verify_code_sandbox: { code: "print(1)" },
};

test("no tool sends anything while the stop file exists", async (t) => {
  const file = stopFile(t);
  writeFileSync(file, "");
  assert.deepEqual(Object.keys(ANY_CALL), TOOL_DEFINITIONS.map(({ name }) => name));

  for (const [name, args] of Object.entries(ANY_CALL)) {
    const calls = [];
    const fetchImpl = async (url) => calls.push(url);
    const lookupFn = async (host) => calls.push(host);

    await assert.rejects(executeTool(name, args, { stopFile: file, fetchImpl, lookupFn }), /stopped/i, name);
    assert.deepEqual(calls, [], name);
  }
});

test("SOVEREIGN_STOP_FILE: tools work until the stop file appears", async (t) => {
  const oracle = await serve(t, () => quote402([option("10000")]));
  const file = stopFile(t);
  const env = { SOVEREIGN_ORACLE_URL: oracle.url, SOVEREIGN_STOP_FILE: file };

  const before = await callTool("verify_code_sandbox", { code: "print(1)" }, env);
  writeFileSync(file, "");
  const after = await callTool("verify_code_sandbox", { code: "print(1)" }, env);

  assert.equal(before.data.status, "payment_required");
  assert.equal(after.isError, true);
  assert.match(after.data.error, /stopped/i);
  assert.equal(oracle.requests.length, 1);
});

test("a stop that comes between the price and the payment keeps the credential back", async (t) => {
  const file = stopFile(t);
  const oracle = await serve(t, (request) => {
    writeFileSync(file, "");
    return request.paid ? paid200() : quote402([option("10000")]);
  });

  const { isError, data } = await callTool(
    "verify_code_sandbox",
    { code: "print(1)", ...PAYMENT },
    { SOVEREIGN_ORACLE_URL: oracle.url, SOVEREIGN_STOP_FILE: file }
  );

  assert.deepEqual(withCredential(oracle.requests), []);
  assert.equal(isError, true);
  assert.match(data.error, /stopped/i);
});

for (const [name, place] of [
  ["a link that points nowhere", (file) => (symlinkSync("nowhere", file), file)],
  ["a folder that doesn't exist", (file) => path.join(file, "missing", "STOP")],
  ["a folder that is a file", (file) => (writeFileSync(file, ""), path.join(file, "STOP"))],
  ["a relative path", () => "STOP"],
]) {
  test(`a stop file whose state is unclear counts as a stop: ${name}`, async (t) => {
    const stop = place(stopFile(t));

    await assert.rejects(
      executeTool("verify_code_sandbox", { code: "print(1)" }, { stopFile: stop, fetchImpl: assert.fail }),
      /stopped/i
    );
  });
}

/* ---------------------------- clock and name ---------------------------- */

for (const [utc, sydney] of [
  ["2026-12-25T02:45:31.007Z", "2026-12-25T13:45:31.007+11:00"], // summer time
  ["2026-07-01T00:00:00.000Z", "2026-07-01T10:00:00.000+10:00"], // winter time
  ["2027-04-03T15:59:59.999Z", "2027-04-04T02:59:59.999+11:00"], // last moment of summer time
  ["2027-04-03T16:00:00.000Z", "2027-04-04T02:00:00.000+10:00"], // the hour that comes twice
  ["2026-12-31T13:00:00.000Z", "2027-01-01T00:00:00.000+11:00"], // midnight, new year
]) {
  test(`${utc} is ${sydney} in Sydney`, () => {
    assert.equal(sydneyTime(new Date(utc)), sydney);
    assert.equal(Date.parse(sydney), Date.parse(utc));
  });
}

test("the funding preview gives its time in Sydney time", async (t) => {
  const markets = await serve(t, () => ({ status: 200, body: {} }));

  const { data } = await callTool("funding_arb_preview", {}, {
    HYPERLIQUID_API_URL: markets.url,
    LIGHTER_FUNDING_URL: markets.url,
  });

  assert.match(data.timestamp_sydney, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}\+1[01]:00$/);
  assert.equal(Date.parse(data.timestamp_sydney), Date.parse(data.timestamp_utc));
});

test("requests name this module and its public repository, not a business", async (t) => {
  const markets = await serve(t, () => ({ status: 200, body: {} }));

  await callTool("funding_arb_preview", {}, {
    HYPERLIQUID_API_URL: markets.url,
    LIGHTER_FUNDING_URL: markets.url,
  });

  for (const { headers } of markets.requests) {
    assert.equal(
      headers["user-agent"],
      `sovereign-oracle-mcp/${PACKAGE_VERSION} (+https://github.com/ari-OCTOPUS/sovereign-oracle-mcp)`
    );
  }
  assert.equal(markets.requests.length, 2);
});
