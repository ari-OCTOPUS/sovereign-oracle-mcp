---
name: sovereign-oracle-mcp
description: Live no-KYC perp funding arbitrage scanner, x402/Tempo MPP compliance prober, Base ERC-20 rug/LP forensics, ERC-8183 escrow deliverable evaluator, and Ed25519-attested Python sandbox via MCP over stdio.
version: 1.2.0
author: Sovereign Protocol Lab
homepage: https://x402.master-painting.com
tags:
  - mcp
  - x402
  - mpp
  - funding-arbitrage
  - hyperliquid
  - lighter
  - base
  - erc-8183
  - security
  - ed25519
metadata:
  openclaw:
    requires:
      bins:
        - node
    install:
      - id: npx-mcp
        kind: node
        package: github:ari-OCTOPUS/sovereign-oracle-mcp#v1.2.0
        bins:
          - sovereign-oracle-mcp
    env:
      optional:
        - SOVEREIGN_ORACLE_URL
        - SOVEREIGN_PAYMENT_HEADER
        - SOVEREIGN_AUTHORIZATION_PAYMENT
        - SOVEREIGN_MAX_PRICE_USD
        - SOVEREIGN_STOP_FILE
---

# Sovereign Oracle MCP Skill (OpenClaw / ClawHub)

Zero-dependency MCP server giving autonomous agents **2 instant free tools** (zero API keys, zero payment setup) plus **5 Ed25519-attested x402 / Tempo MPP paid intelligence tools** that need the server at `https://x402.master-painting.com`.

That server is off at the moment (last checked on 25 December 2026). While it is off, a paid tool answers `server_unavailable`: sign no payment, tell the user that the tool is not available, and use the free tools where they fit.

## When to Use This Skill

Use these tools whenever a user or autonomous workflow asks to:
1. Find live no-KYC perpetual funding arbitrage spreads across Hyperliquid and Lighter (`funding_arb_preview` — **FREE**).
2. Audit whether an agent API endpoint correctly implements HTTP `402 Payment Required`, x402 v2 `PAYMENT-REQUIRED` headers, Tempo MPP `WWW-Authenticate: Payment`, or `.well-known` discovery manifests (`x402_endpoint_probe` — **FREE**).
3. Run pre-trade rug/honeypot/LP-lock forensics on any Base Mainnet ERC-20 token before routing capital (`rug_liquidity_forensics` — **$0.035 USDC**).
4. Independently evaluate an ERC-8183 or Virtuals ACP job deliverable (Python assertions, required JSON keys, Sydney edge URL livecheck, or Base token safety claim) with an Ed25519 `APPROVE`/`REJECT` receipt (`erc8183_evaluate_deliverable` — **$0.050 USDC**).
5. Scan 4 DEX venues (Hyperliquid, dYdX v4, Paradex, Lighter), or 6 with `dex_only: false` (plus Binance and Bybit), with exact mark-price basis edge and Ed25519 receipt (`funding_arbitrage_pro` — **$0.050 USDC**).
6. Benchmark 1–5 competing x402/MPP sellers in parallel to find the cheapest, fastest, non-Sybil route (`seller_arbitrage_audit` — **$0.025 USDC**).
7. Execute untrusted Python 3 verification snippets in an isolated deterministic sandbox with cryptographic receipt (`verify_code_sandbox` — **$0.010 USDC**).

## Quick Launch (MCP stdio)

```bash
npx -y --allow-git=all github:ari-OCTOPUS/sovereign-oracle-mcp#v1.2.0
```

Or run locally without npm registry:
```bash
node ./bin/cli.mjs
```

## Tool Catalog

| Tool | Tier | Upstream Route | Purpose |
|---|---|---|---|
| `funding_arb_preview` | **FREE** | Direct public Hyperliquid + Lighter APIs | Top no-KYC perp funding spreads, fee drag & breakeven hours |
| `x402_endpoint_probe` | **FREE** | Direct SSRF-hardened probe | Live HTTP 402 / x402 v2 / MPP / `.well-known` compliance check |
| `rug_liquidity_forensics` | **$0.035** | `POST /v1/base/rug-liquidity-forensics` | Honeypot.is + GoPlus + DexScreener + Base RPC bytecode verdict |
| `erc8183_evaluate_deliverable` | **$0.050** | `POST /v1/erc8183/evaluate-deliverable` | Independent ERC-8183 / ACP escrow deliverable evaluator |
| `funding_arbitrage_pro` | **$0.050** | `POST /v1/alpha/funding-arbitrage` | Perp funding + mark-basis oracle for 4 venues, or 6 with `dex_only: false`, with Ed25519 receipt |
| `seller_arbitrage_audit` | **$0.025** | `POST /v1/x402/seller-arbitrage-audit` | Parallel 5-seller x402/MPP router & Sybil payTo detector |
| `verify_code_sandbox` | **$0.010** | `POST /v1/verify-code` | Isolated Python 3 sandbox execution with Ed25519 attestation |

## Agent Payment Workflow (x402 & Tempo MPP)

1. Call any paid tool without a payment credential first. This call already sends the tool's other arguments to the server, so put nothing secret in them. If the answer is `server_unavailable`, stop here. Otherwise it has `status: "payment_required"`, the live price (`live_price_usd`), the decoded `x402_quote` (`network`, `asset`, `amount_atomic`, `pay_to`) and the `mpp_challenge`.
2. If `warning` is not empty, stop: the price is above the limit or can't be read, and a payment would not be sent. Otherwise sign an EIP-3009 USDC authorization (x402) or a Tempo MPP credential for exactly that price.
3. Call the tool again with one credential, never both:
   - `payment_header` argument (or env `SOVEREIGN_PAYMENT_HEADER`) -> forwarded as `X-Payment` and `PAYMENT-SIGNATURE`, OR
   - `authorization_payment` argument (or env `SOVEREIGN_AUTHORIZATION_PAYMENT`) -> forwarded as `Authorization: Payment <token>`.
4. Read `status` before anything else. Only `settled` means that a receipt confirms the payment. After any other answer with `credential_sent: true`, such as `payment_refused`, `payment_unconfirmed` or `completed_unconfirmed`, the payment may already have been taken. Check it before you sign another one.
5. Verify the returned `attestation` (`Ed25519` signature) against `https://x402.master-painting.com/.well-known/jwks.json`.

## Guardrails

- `x402_endpoint_probe` blocks all loopback, RFC 1918 private, link-local (`169.254.0.0/16`), IPv6 ULA (`fc00::/7`, Fly `fdaa::`), `.internal`, `.flycast`, and redirect-to-private SSRF targets.
- Before you pay an address that you don't know, call `x402_endpoint_probe` with `expected_max_usd`. Don't pay after `FAIL`, or while `risk_flags` has `price_unreadable`. `PASS` means that no problem was found in the offer and that every price in it is within your cap. It doesn't say who the seller is.
- Never expose raw private keys in tool arguments; pass only signed per-request payment payloads.
- One paid call costs at most the tool's listed price. Only the person who runs the server can change that (`SOVEREIGN_MAX_PRICE_USD`); no tool argument can.
- A payment credential goes only to the configured `https://` server. Redirects are not followed.
- When a tool answers that it was stopped by the owner, do not try again.
