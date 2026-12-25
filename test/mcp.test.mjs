import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { spawn } from "node:child_process";
import { PassThrough } from "node:stream";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { createMcpServer } from "../src/mcp_server.mjs";
import {
  TOOL_DEFINITIONS,
  PAID_ROUTE_MAP,
  assertPublicUrl,
  isPrivateOrReservedIp,
  normalizeSymbol,
} from "../src/tools.mjs";
import { MPP_RECEIPT, X402_RECEIPT, base64, base64url, option } from "../test-support/helpers.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CLI_PATH = path.resolve(__dirname, "../bin/cli.mjs");

function encodeX402Header(priceAtomic, resourceUrl, hasBazaar = true) {
  const payload = {
    x402Version: 2,
    resource: { url: resourceUrl, description: "Mock Sovereign Endpoint" },
    accepts: [option(String(priceAtomic))],
    extensions: hasBazaar ? { bazaar: { info: { input: { method: "POST" } } } } : {},
  };
  return base64(payload);
}

async function startMockServer() {
  const seenRequests = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const rawBody = Buffer.concat(chunks).toString("utf8");
      let jsonBody = null;
      try {
        jsonBody = rawBody ? JSON.parse(rawBody) : null;
      } catch {
        jsonBody = null;
      }
      seenRequests.push({
        method: req.method,
        url: req.url,
        headers: req.headers,
        body: jsonBody,
      });

      // Mock Hyperliquid metaAndAssetCtxs
      if (req.url === "/mock/hyperliquid" && req.method === "POST") {
        const hlResp = [
          {
            universe: [
              { name: "ETH" },
              { name: "kPEPE" },
              { name: "ILLIQ" },
              { name: "SOL" },
            ],
          },
          [
            // ETH: +0.00010 / hr -> +87.6% APR
            { funding: "0.0001", markPx: "3200.0", dayNtlVlm: "95000000", openInterest: "15000" },
            // kPEPE -> PEPE: -0.00005 / hr -> -43.8% APR
            { funding: "-0.00005", markPx: "12.5", dayNtlVlm: "8000000", openInterest: "100000" },
            // ILLIQ: low volume filtered out
            { funding: "0.0005", markPx: "1.0", dayNtlVlm: "5000", openInterest: "100" },
            // SOL: +0.00001 / hr -> +8.76% APR
            { funding: "0.00001", markPx: "180.0", dayNtlVlm: "45000000", openInterest: "20000" },
          ],
        ];
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(hlResp));
        return;
      }

      // Mock Lighter funding-rates
      if (req.url === "/mock/lighter" && req.method === "GET") {
        const lighterResp = {
          funding_rates: [
            // ETH on Lighter: -0.0002 / 8h -> -21.9% APR => spread vs HL = 87.6 - (-21.9) = 109.5% APR (both legs pay!)
            { market_id: 0, exchange: "lighter", symbol: "ETH", rate: "-0.0002" },
            // Non-lighter row must be ignored
            { market_id: 0, exchange: "binance", symbol: "ETH", rate: "0.01" },
            // PEPE on Lighter: +0.0004 / 8h -> +43.8% APR => spread vs HL (-43.8%) = 87.6% APR
            { market_id: 4, exchange: "lighter", symbol: "1000PEPE", rate: "0.0004" },
            // ILLIQ on Lighter: huge rate but filtered by HL volume
            { market_id: 90, exchange: "lighter", symbol: "ILLIQ", rate: "-0.005" },
            // SOL on Lighter: +0.00008 / 8h -> +8.76% APR => 0% spread (filtered out)
            { market_id: 2, exchange: "lighter", symbol: "SOL", rate: "0.00008" },
          ],
        };
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(lighterResp));
        return;
      }

      // Mock Lighter orderBookDetails: which markets are open, and what they cost
      if (req.url === "/mock/orderBookDetails?filter=perp" && req.method === "GET") {
        const prices = { 0: "3201.0", 4: "12.51", 90: "1.0", 2: "180.1" };
        const markets = Object.entries(prices).map(([id, mark_price]) => ({
          market_id: Number(id),
          status: "active",
          mark_price,
          daily_quote_token_volume: 50000000,
        }));
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ order_book_details: markets }));
        return;
      }

      // Discovery manifests
      if (
        req.url === "/.well-known/agent-card.json" ||
        req.url === "/.well-known/mcp/server-card.json" ||
        req.url === "/.well-known/agent-registration.json" ||
        req.url === "/.well-known/x402"
      ) {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true, path: req.url }));
        return;
      }

      // Paid Oracle endpoints
      const priceMap = {
        "/v1/base/rug-liquidity-forensics": "35000",
        "/v1/erc8183/evaluate-deliverable": "50000",
        "/v1/alpha/funding-arbitrage": "50000",
        "/v1/x402/seller-arbitrage-audit": "25000",
        "/v1/verify-code": "10000",
      };

      if (Object.prototype.hasOwnProperty.call(priceMap, req.url) && req.method === "POST") {
        const xPayment = req.headers["x-payment"] || req.headers["payment-signature"];
        const authHdr = req.headers["authorization"] || "";
        const hasMppAuth = /^Payment\s+\S+/i.test(authHdr);
        const atomic = priceMap[req.url];

        if (!xPayment && !hasMppAuth) {
          const prHeader = encodeX402Header(atomic, `http://127.0.0.1${req.url}`, true);
          res.writeHead(402, {
            "Content-Type": "application/json",
            "PAYMENT-REQUIRED": prHeader,
            "WWW-Authenticate": `Payment realm="x402.master-painting.com", method="tempo", chainId="4217", amount="${atomic}"`,
          });
          res.end(JSON.stringify({ error: "Payment Required", amount_atomic: atomic }));
          return;
        }

        res.writeHead(200, {
          "Content-Type": "application/json",
          ...(hasMppAuth ? { "Payment-Receipt": base64url(MPP_RECEIPT) } : { "PAYMENT-RESPONSE": base64(X402_RECEIPT) }),
        });
        res.end(
          JSON.stringify({
            status: "settled",
            route: req.url,
            paid_via: hasMppAuth ? "mpp" : "x402",
            received_payload: jsonBody,
            attestation: { algorithm: "Ed25519", signature_hex: "aa".repeat(64) },
          })
        );
        return;
      }

      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Not found" }));
    });
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  return {
    server,
    baseUrl: `http://127.0.0.1:${addr.port}`,
    seenRequests,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

class StdioMcpClient {
  constructor(child) {
    this.child = child;
    this.nextId = 1;
    this.pending = new Map();
    this.buf = "";
    this.stderr = "";

    child.stdout.on("data", (chunk) => {
      this.buf += chunk.toString("utf8");
      let nl;
      while ((nl = this.buf.indexOf("\n")) !== -1) {
        const line = this.buf.slice(0, nl).trim();
        this.buf = this.buf.slice(nl + 1);
        if (!line) continue;
        const msg = JSON.parse(line);
        const resolver = this.pending.get(msg.id);
        if (resolver) {
          this.pending.delete(msg.id);
          resolver(msg);
        }
      }
    });
    child.stderr.on("data", (chunk) => {
      this.stderr += chunk.toString("utf8");
    });
  }

  request(method, params = {}) {
    const id = this.nextId++;
    const payload = { jsonrpc: "2.0", id, method, params };
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Timeout waiting for MCP response to ${method} (id=${id}). stderr=${this.stderr}`));
      }, 8000);
      this.pending.set(id, (msg) => {
        clearTimeout(timer);
        resolve(msg);
      });
      this.child.stdin.write(`${JSON.stringify(payload)}\n`);
    });
  }

  notify(method, params = {}) {
    this.child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method, params })}\n`);
  }

  async close() {
    this.child.stdin.end();
    await new Promise((resolve) => {
      this.child.once("exit", resolve);
      setTimeout(() => {
        this.child.kill();
        resolve();
      }, 1500);
    });
  }
}

test("Unit helpers: symbol normalization & SSRF IP classification", async () => {
  assert.deepEqual(normalizeSymbol("ETH-USD-PERP"), { coin: "ETH", scale: 1 });
  assert.deepEqual(normalizeSymbol("1000PEPE"), { coin: "PEPE", scale: 1000 });
  assert.deepEqual(normalizeSymbol("kFLOKI"), { coin: "FLOKI", scale: 1000 });
  assert.deepEqual(normalizeSymbol("KAVA"), { coin: "KAVA", scale: 1 });

  assert.equal(isPrivateOrReservedIp("127.0.0.1"), true);
  assert.equal(isPrivateOrReservedIp("169.254.169.254"), true);
  assert.equal(isPrivateOrReservedIp("10.0.0.5"), true);
  assert.equal(isPrivateOrReservedIp("172.16.12.1"), true);
  assert.equal(isPrivateOrReservedIp("192.168.1.1"), true);
  assert.equal(isPrivateOrReservedIp("::1"), true);
  assert.equal(isPrivateOrReservedIp("fdaa::1"), true);
  assert.equal(isPrivateOrReservedIp("::ffff:127.0.0.1"), true);
  assert.equal(isPrivateOrReservedIp("1.1.1.1"), false);
  assert.equal(isPrivateOrReservedIp("8.8.8.8"), false);

  await assert.rejects(() => assertPublicUrl("http://127.0.0.1:8000/v1"), /Blocked private/i);
  await assert.rejects(() => assertPublicUrl("http://localhost:3000"), /Blocked non-public host/i);
  await assert.rejects(() => assertPublicUrl("http://169.254.169.254/latest/meta-data/"), /Blocked private/i);
  await assert.rejects(() => assertPublicUrl("https://db.internal/secret"), /Blocked non-public host/i);
  await assert.rejects(() => assertPublicUrl("https://app.flycast/admin"), /Blocked non-public host/i);
  await assert.rejects(() => assertPublicUrl("file:///etc/passwd"), /https:\/\/ or http:\/\//i);
});

test("MCP stdio CLI handshake, tools/list (all 7 tools), free & paid tool routing", async () => {
  const mock = await startMockServer();
  const child = spawn(process.execPath, [CLI_PATH], {
    env: {
      ...process.env,
      SOVEREIGN_ORACLE_URL: mock.baseUrl,
      HYPERLIQUID_API_URL: `${mock.baseUrl}/mock/hyperliquid`,
      LIGHTER_FUNDING_URL: `${mock.baseUrl}/mock/lighter`,
      SOVEREIGN_ALLOW_PRIVATE_URLS: "1",
      SOVEREIGN_PAYMENT_HEADER: "",
      SOVEREIGN_AUTHORIZATION_PAYMENT: "",
    },
    stdio: ["pipe", "pipe", "pipe"],
  });
  const client = new StdioMcpClient(child);

  try {
    // 1. initialize
    const initResp = await client.request("initialize", {
      protocolVersion: "2025-03-26",
      capabilities: {},
      clientInfo: { name: "test-harness", version: "1.0.0" },
    });
    assert.equal(initResp.jsonrpc, "2.0");
    assert.equal(initResp.result.protocolVersion, "2025-03-26");
    assert.equal(initResp.result.serverInfo.name, "sovereign-oracle-mcp");
    assert.ok(initResp.result.capabilities.tools);

    // 2. notifications/initialized (must not reply) + ping
    client.notify("notifications/initialized", {});
    const pingResp = await client.request("ping", {});
    assert.deepEqual(pingResp.result, {});

    // 3. tools/list — verify all 7 required tools
    const listResp = await client.request("tools/list", {});
    const tools = listResp.result.tools;
    assert.equal(tools.length, 7);
    const names = tools.map((t) => t.name);
    assert.deepEqual(names, [
      "funding_arb_preview",
      "x402_endpoint_probe",
      "rug_liquidity_forensics",
      "erc8183_evaluate_deliverable",
      "funding_arbitrage_pro",
      "seller_arbitrage_audit",
      "verify_code_sandbox",
    ]);

    // 4. FREE Tool 1: funding_arb_preview
    const arbResp = await client.request("tools/call", {
      name: "funding_arb_preview",
      arguments: { min_apr_pct: 20, min_volume_usd: 250000, max_results: 5 },
    });
    assert.equal(arbResp.result.isError, false);
    const arbData = JSON.parse(arbResp.result.content[0].text);
    assert.equal(arbData.tier, "free_preview");
    assert.equal(arbData.venue_status.hyperliquid, "ok:4");
    assert.equal(arbData.venue_status.lighter, "ok:4");
    assert.equal(arbData.total_matches, 2); // ETH + PEPE (ILLIQ filtered by vol, SOL by APR)
    assert.equal(arbData.top_spreads[0].coin, "ETH");
    assert.equal(arbData.top_spreads[0].gross_apr_pct, 109.5);
    assert.equal(arbData.top_spreads[0].both_legs_pay, true);
    assert.equal(arbData.top_spreads[0].long_venue, "lighter");
    assert.equal(arbData.top_spreads[0].short_venue, "hyperliquid");
    assert.equal(arbData.top_spreads[0].roundtrip_fee_bps_maker, 3);
    assert.equal(arbData.top_spreads[1].coin, "PEPE");

    // 5. FREE Tool 2: x402_endpoint_probe
    const probeResp = await client.request("tools/call", {
      name: "x402_endpoint_probe",
      arguments: {
        target_url: `${mock.baseUrl}/v1/base/rug-liquidity-forensics`,
        method: "POST",
        expected_max_usd: 0.05,
        check_well_known: true,
      },
    });
    assert.equal(probeResp.result.isError, false);
    const probeData = JSON.parse(probeResp.result.content[0].text);
    assert.equal(probeData.http_status, 402);
    assert.equal(probeData.x402_compliant, true);
    assert.equal(probeData.mpp_header_present, true);
    assert.equal(probeData.price_usd, 0.035);
    assert.equal(probeData.has_bazaar_extension, true);
    assert.equal(probeData.discovery_checks.agent_card, true);
    assert.equal(probeData.discovery_checks.mcp_server_card, true);
    assert.equal(probeData.trust_verdict, "PASS");

    // 6. All 5 Paid Pro tools: unpaid returns clean structured 402 quote
    const paidTestInputs = {
      rug_liquidity_forensics: { token_address: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913" },
      erc8183_evaluate_deliverable: { deliverable_type: "json_payload", deliverable: { ok: true }, required_keys: ["ok"] },
      funding_arbitrage_pro: { min_net_apr_pct: 25, dex_only: true },
      seller_arbitrage_audit: { urls: ["https://x402.master-painting.com/v1/entropy"] },
      verify_code_sandbox: { code: "print(2 + 2)", timeout_sec: 3 },
    };

    for (const [toolName, args] of Object.entries(paidTestInputs)) {
      const unpaid = await client.request("tools/call", { name: toolName, arguments: args });
      assert.equal(unpaid.result.isError, false);
      const quote = JSON.parse(unpaid.result.content[0].text);
      assert.equal(quote.status, "payment_required", `${toolName} should surface 402 quote`);
      assert.equal(quote.http_status, 402);
      assert.equal(quote.endpoint, `${mock.baseUrl}${PAID_ROUTE_MAP[toolName].path}`);
      assert.equal(quote.x402_quote.x402_compliant, true);
      assert.equal(quote.live_price_usd, PAID_ROUTE_MAP[toolName].listedPriceUsd);
      assert.equal(quote.mpp_challenge.chainId, "4217");
    }

    // 7. Paid tool with x402 payment_header passthrough settles and strips payment_header from body
    const paidX402 = await client.request("tools/call", {
      name: "verify_code_sandbox",
      arguments: {
        code: "print(42)",
        timeout_sec: 2,
        payment_header: "signed-base64-x402-payload",
      },
    });
    assert.equal(paidX402.result.isError, false);
    const settledX402 = JSON.parse(paidX402.result.content[0].text);
    assert.equal(settledX402.status, "settled");
    assert.equal(settledX402.data.paid_via, "x402");
    assert.equal(settledX402.payment_receipt_header, base64(X402_RECEIPT));
    assert.deepEqual(settledX402.data.received_payload, { code: "print(42)", timeout_sec: 2 });

    // 8. Paid tool with Tempo MPP authorization_payment passthrough settles via Authorization: Payment
    const paidMpp = await client.request("tools/call", {
      name: "rug_liquidity_forensics",
      arguments: {
        token_address: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
        authorization_payment: "tempo-mpp-signed-token",
      },
    });
    assert.equal(paidMpp.result.isError, false);
    const settledMpp = JSON.parse(paidMpp.result.content[0].text);
    assert.equal(settledMpp.status, "settled");
    assert.equal(settledMpp.data.paid_via, "mpp");
    assert.equal(settledMpp.payment_receipt_header, base64url(MPP_RECEIPT));

    // 9. Unknown tool returns JSON-RPC -32602 Invalid Params
    const badTool = await client.request("tools/call", { name: "does_not_exist", arguments: {} });
    assert.equal(badTool.error.code, -32602);
  } finally {
    await client.close();
    await mock.close();
  }
});

test("MCP server supports Content-Length framing and blocks SSRF by default", async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  const stderr = new PassThrough();
  const server = createMcpServer({ input, output, stderr });
  server.start();

  const received = [];
  let rawOut = Buffer.alloc(0);
  output.on("data", (chunk) => {
    rawOut = Buffer.concat([rawOut, chunk]);
    while (true) {
      const sep = rawOut.indexOf("\r\n\r\n");
      if (sep === -1) break;
      const hdr = rawOut.subarray(0, sep).toString("ascii");
      const m = /Content-Length:\s*(\d+)/i.exec(hdr);
      if (!m) break;
      const len = Number(m[1]);
      if (rawOut.length < sep + 4 + len) break;
      const body = rawOut.subarray(sep + 4, sep + 4 + len).toString("utf8");
      rawOut = rawOut.subarray(sep + 4 + len);
      received.push(JSON.parse(body));
    }
  });

  const sendFramed = (obj) => {
    const json = JSON.stringify(obj);
    input.write(`Content-Length: ${Buffer.byteLength(json, "utf8")}\r\n\r\n${json}`);
  };

  sendFramed({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} });
  sendFramed({
    jsonrpc: "2.0",
    id: 2,
    method: "tools/call",
    params: {
      name: "x402_endpoint_probe",
      arguments: { target_url: "http://127.0.0.1:8000/v1/secret" },
    },
  });

  // Wait up to 2s for both framed replies
  const deadline = Date.now() + 2000;
  while (received.length < 2 && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 20));
  }

  assert.equal(received.length, 2);
  assert.equal(received[0].id, 1);
  assert.equal(received[0].result.tools.length, TOOL_DEFINITIONS.length);
  assert.equal(received[1].id, 2);
  assert.equal(received[1].result.isError, true);
  assert.match(received[1].result.content[0].text, /Blocked private/i);
});

test("CLI --list-tools outputs all 7 tools cleanly", async () => {
  const child = spawn(process.execPath, [CLI_PATH, "--list-tools"], { stdio: ["ignore", "pipe", "pipe"] });
  let out = "";
  child.stdout.on("data", (c) => (out += c.toString("utf8")));
  const exitCode = await new Promise((resolve) => child.once("exit", resolve));
  assert.equal(exitCode, 0);
  const list = JSON.parse(out);
  assert.equal(list.length, 7);
  assert.equal(list.filter((t) => t.tier === "free").length, 2);
  assert.equal(list.filter((t) => t.tier === "paid_x402_mpp").length, 5);
});
