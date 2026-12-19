#!/usr/bin/env node
/**
 * CLI entrypoint for sovereign-oracle-mcp
 *
 * Usage:
 *   npx -y sovereign-oracle-mcp              # Start MCP JSON-RPC 2.0 server over stdio
 *   npx -y sovereign-oracle-mcp --list-tools # Print registered tools & pricing
 *   npx -y sovereign-oracle-mcp --version    # Print version
 *   npx -y sovereign-oracle-mcp --help       # Print help
 */

import { createMcpServer } from "../src/mcp_server.mjs";
import {
  DEFAULT_ORACLE_BASE_URL,
  PACKAGE_VERSION,
  PAID_ROUTE_MAP,
  TOOL_DEFINITIONS,
} from "../src/tools.mjs";

const args = process.argv.slice(2);

if (args.includes("--version") || args.includes("-v")) {
  process.stdout.write(`sovereign-oracle-mcp v${PACKAGE_VERSION}\n`);
  process.exit(0);
}

if (args.includes("--help") || args.includes("-h")) {
  const helpText = `sovereign-oracle-mcp v${PACKAGE_VERSION}
Zero-dependency Model Context Protocol (MCP) server over stdio.

USAGE:
  sovereign-oracle-mcp                Start MCP JSON-RPC 2.0 stdio server
  sovereign-oracle-mcp --list-tools   Print all 7 tools (2 FREE + 5 Paid Pro) as JSON
  sovereign-oracle-mcp --version      Print package version
  sovereign-oracle-mcp --help         Show this help message

ENVIRONMENT VARIABLES:
  SOVEREIGN_ORACLE_URL             Upstream oracle base URL (default: ${DEFAULT_ORACLE_BASE_URL})
  SOVEREIGN_PAYMENT_HEADER         Signed x402 payload sent as X-Payment & PAYMENT-SIGNATURE
  SOVEREIGN_AUTHORIZATION_PAYMENT  Tempo MPP credential sent as Authorization: Payment <token>
  HYPERLIQUID_API_URL              Override Hyperliquid info API URL
  LIGHTER_FUNDING_URL              Override Lighter funding-rates API URL
`;
  process.stdout.write(helpText);
  process.exit(0);
}

if (args.includes("--list-tools")) {
  const summary = TOOL_DEFINITIONS.map((tool) => {
    const paid = PAID_ROUTE_MAP[tool.name];
    return {
      name: tool.name,
      tier: paid ? "paid_x402_mpp" : "free",
      listed_price_usd: paid ? paid.listedPriceUsd : 0,
      upstream_path: paid ? paid.path : null,
      description: tool.description,
    };
  });
  process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
  process.exit(0);
}

const server = createMcpServer({
  toolConfig: {
    allowPrivateUrls: process.env.SOVEREIGN_ALLOW_PRIVATE_URLS === "1",
  },
});

server.start();
