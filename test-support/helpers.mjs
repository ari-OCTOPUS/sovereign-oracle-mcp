/**
 * Shared helpers for the tests. Everything runs on this machine: local servers,
 * made-up addresses and made-up signatures. No test contacts a real service.
 */
import http from "node:http";
import { spawn } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

const CLI = fileURLToPath(new URL("../bin/cli.mjs", import.meta.url));
const NOTHING_LISTENS_HERE = "http://127.0.0.1:9";

export const USDC_ON_BASE = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
export const SELLER = "0x1111111111111111111111111111111111111111";

export const base64 = (value) => Buffer.from(JSON.stringify(value), "utf8").toString("base64");
export const base64url = (value) => Buffer.from(JSON.stringify(value), "utf8").toString("base64url");

/** One way to pay in an x402 quote. The amount is in millionths of a dollar. */
export const option = (amount, over = {}) => ({
  scheme: "exact",
  network: "eip155:8453",
  asset: USDC_ON_BASE,
  amount,
  payTo: SELLER,
  maxTimeoutSeconds: 60,
  ...over,
});

/** A 402 answer that offers these ways to pay. */
export const quote402 = (accepts, headers = {}) => ({
  status: 402,
  headers: { "PAYMENT-REQUIRED": base64({ x402Version: 2, accepts }), ...headers },
  body: { error: "Payment Required" },
});

/** What a receipt of each kind says when the payment went through. The transactions are made up. */
export const X402_RECEIPT = {
  success: true,
  transaction: `0x${"77".repeat(32)}`,
  network: "eip155:8453",
  payer: "0x2222222222222222222222222222222222222222",
};
export const MPP_RECEIPT = {
  status: "success",
  method: "tempo",
  reference: `0x${"88".repeat(32)}`,
  timestamp: "2026-01-01T00:00:00Z",
};

/** The answer of a server that took the payment. */
export const paid200 = (body = { ok: true }, headers = { "PAYMENT-RESPONSE": base64(X402_RECEIPT) }) => ({
  status: 200,
  headers,
  body,
});

/** A signed x402 payment in the form a wallet produces. The signature is made up. */
export const signedPayment = (value, over = {}) => ({
  x402Version: 2,
  accepted: option(value),
  payload: {
    signature: `0x${"11".repeat(65)}`,
    authorization: {
      from: "0x2222222222222222222222222222222222222222",
      to: SELLER,
      value,
      validAfter: "0",
      validBefore: "9999999999",
      nonce: `0x${"33".repeat(32)}`,
    },
  },
  ...over,
});

/** The text of every program file. */
export const allCode = () =>
  ["src/", "bin/"]
    .map((folder) => new URL(`../${folder}`, import.meta.url))
    .flatMap((folder) => readdirSync(folder).map((file) => readFileSync(new URL(file, folder), "utf8")))
    .join("\n");

/** The names of all environment variables that the code reads. */
export const settingsInCode = () =>
  new Set([...allCode().matchAll(/(?:process\.env\.|variable: ")([A-Z_]+)/g)].map(([, name]) => name));

const hasCredential = (request) =>
  Boolean(request.headers["x-payment"] || request.headers["payment-signature"] || request.headers.authorization);

export const withCredential = (requests) => requests.filter(hasCredential);

/**
 * Local HTTP server. reply(request) returns {status, headers, body}, "hang" to
 * send headers and never finish, or "cut" to drop the connection. It may take its time.
 */
export async function serve(t, reply) {
  const requests = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", async () => {
      const text = Buffer.concat(chunks).toString("utf8");
      const request = {
        method: req.method,
        url: req.url,
        headers: req.headers,
        text,
        body: text ? JSON.parse(text) : null,
      };
      request.paid = hasCredential(request);
      requests.push(request);
      const answer = await reply(request);
      if (answer === "cut") {
        req.socket.destroy();
        return;
      }
      if (answer === "hang") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.write("{");
        return;
      }
      res.writeHead(answer.status, { "Content-Type": "application/json", ...answer.headers });
      res.end(typeof answer.body === "string" ? answer.body : JSON.stringify(answer.body ?? {}));
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const close = () =>
    new Promise((resolve) => {
      server.close(resolve);
      server.closeAllConnections();
    });
  t.after(close);
  return { requests, port, url: `http://127.0.0.1:${port}`, close };
}

/**
 * Starts the real command line server, makes one tools/call and returns the reply
 * with everything the process printed. The environment is built from scratch, so a
 * real credential on the developer's machine can never reach a test.
 */
export async function callTool(name, args, env = {}) {
  const child = spawn(process.execPath, [CLI], {
    env: {
      PATH: process.env.PATH,
      SystemRoot: process.env.SystemRoot,
      SOVEREIGN_ORACLE_URL: NOTHING_LISTENS_HERE,
      HYPERLIQUID_API_URL: NOTHING_LISTENS_HERE,
      LIGHTER_FUNDING_URL: NOTHING_LISTENS_HERE,
      ...env,
    },
    stdio: ["pipe", "pipe", "pipe"],
  });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk) => (stdout += chunk));
  child.stderr.on("data", (chunk) => (stderr += chunk));
  child.stdin.end(
    `${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } })}\n`
  );
  await new Promise((resolve) => child.once("close", resolve));
  const { result } = JSON.parse(stdout);
  return {
    isError: result.isError,
    data: JSON.parse(result.content[0].text),
    printed: stdout + stderr,
  };
}
