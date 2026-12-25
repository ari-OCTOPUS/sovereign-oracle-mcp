---
name: sovereign-oracle-mcp
description: Compare funding rates of perpetual futures on Hyperliquid and Lighter, and check what an x402 or Tempo MPP endpoint asks for before you pay it. Both are free. Paid tools check Base tokens, delivered work, competing sellers and short Python programs.
version: 1.3.0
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
        package: github:ari-OCTOPUS/sovereign-oracle-mcp#v1.3.0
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

An MCP server without dependencies: **2 free tools** that need no key and no payment, and **5 paid tools** (x402 or Tempo MPP) that need the server at `https://x402.master-painting.com`.

That server is off at the moment (last checked on 25 December 2026). While it is off, a paid tool answers `server_unavailable`: sign no payment, tell the user that the tool is not available, and use the free tools where they fit.

## When to Use This Skill

Use these tools whenever a user or autonomous workflow asks to:
1. Compare the funding rates of perpetual futures on Hyperliquid and Lighter (`funding_arb_preview` — **FREE**).
2. See what an endpoint that asks for payment (HTTP `402`, x402, Tempo MPP) wants, before anything is paid (`x402_endpoint_probe` — **FREE**).
3. Find out whether a Base token can be sold again, and at what cost, before buying it (`rug_liquidity_forensics` — **$0.035 USDC**).
4. Check delivered work against fixed rules: Python assertions, required JSON keys, words on a web page, or a Base token check (`erc8183_evaluate_deliverable` — **$0.050 USDC**). `APPROVE` means that the rules hold, not that the work is good.
5. Compare funding rates on 4 venues (Hyperliquid, dYdX, Paradex, Lighter), or 6 with `dex_only: false` (plus Binance and Bybit), with the price gap between them (`funding_arbitrage_pro` — **$0.050 USDC**).
6. Compare 1–5 paid endpoints by price, receiving wallet, answer time and faults of the offer (`seller_arbitrage_audit` — **$0.025 USDC**).
7. Run a short Python 3 program without files or network, and get its output signed (`verify_code_sandbox` — **$0.010 USDC**).

## Quick Launch (MCP stdio)

```bash
npx -y --allow-git=all github:ari-OCTOPUS/sovereign-oracle-mcp#v1.3.0
```

Or run locally without npm registry:
```bash
node ./bin/cli.mjs
```

## Tool Catalog

| Tool | Tier | Upstream Route | Purpose |
|---|---|---|---|
| `funding_arb_preview` | **FREE** | Public APIs of Hyperliquid and Lighter | Funding rate differences, published fees, hours until they are earned back |
| `x402_endpoint_probe` | **FREE** | The public address that you name | Every offered price against your cap, and the `.well-known` pages |
| `rug_liquidity_forensics` | **$0.035** | `POST /v1/base/rug-liquidity-forensics` | Verdict from Honeypot.is, GoPlus, DexScreener and the contract's code |
| `erc8183_evaluate_deliverable` | **$0.050** | `POST /v1/erc8183/evaluate-deliverable` | `APPROVE` or `REJECT` by the rules that you give |
| `funding_arbitrage_pro` | **$0.050** | `POST /v1/alpha/funding-arbitrage` | Funding rate differences on 4 venues, or 6 with `dex_only: false`, and their price gap |
| `seller_arbitrage_audit` | **$0.025** | `POST /v1/x402/seller-arbitrage-audit` | 1–5 offers side by side, and wallets that several hosts share |
| `verify_code_sandbox` | **$0.010** | `POST /v1/verify-code` | Output and exit code of a short Python 3 program |

## Agent Payment Workflow (x402 & Tempo MPP)

1. Call any paid tool without a payment credential first. This call already sends the tool's other arguments to the server, so put nothing secret in them. If the answer is `server_unavailable`, stop here. Otherwise it has `status: "payment_required"`, the live price (`live_price_usd`), the decoded `x402_quote` (`network`, `asset`, `amount_atomic`, `pay_to`) and the `mpp_challenge`.
2. If `warning` is not empty, stop: the price is above the limit or can't be read, and a payment would not be sent. Otherwise sign an EIP-3009 USDC authorization (x402) or a Tempo MPP credential for exactly that price.
3. Call the tool again with one credential, never both:
   - `payment_header` argument (or env `SOVEREIGN_PAYMENT_HEADER`) -> forwarded as `X-Payment` and `PAYMENT-SIGNATURE`, OR
   - `authorization_payment` argument (or env `SOVEREIGN_AUTHORIZATION_PAYMENT`) -> forwarded as `Authorization: Payment <token>`.
4. Read `status` before anything else. Only `settled` means that a receipt confirms the payment. After any other answer with `credential_sent: true`, the payment may already have been taken, so do what `next_step` says:
   - `payment_unconfirmed` or `upstream_error`: there is no result yet. Make the same call once more, with the same arguments and the same credential. It pays only once.
   - `payment_refused` or `completed_unconfirmed`: don't send this credential again.
   - In every case, check the wallet before you sign another payment.
5. The result stands in `data.result`. `data.attestation` is an Ed25519 signature over its SHA-256 digest, written as RFC 8785 JSON, and the key stands at `https://x402.master-painting.com/.well-known/jwks.json`. The signature shows that this server gave the answer, not that the answer is right.

## Guardrails

- `x402_endpoint_probe` blocks all loopback, RFC 1918 private, link-local (`169.254.0.0/16`), IPv6 ULA (`fc00::/7`, Fly `fdaa::`), `.internal`, `.flycast`, and redirect-to-private SSRF targets.
- Before you pay an address that you don't know, call `x402_endpoint_probe` with `expected_max_usd`. Don't pay after `FAIL`, or while `risk_flags` has `price_unreadable`. `PASS` means that no problem was found in the offer and that every price in it is within your cap. It doesn't say who the seller is.
- When `funding_arb_preview` has a `warning`, a venue gave nothing to compare. Don't tell the user that there is no spread.
- Never expose raw private keys in tool arguments; pass only signed per-request payment payloads.
- One paid call costs at most the tool's listed price. Only the person who runs the server can change that (`SOVEREIGN_MAX_PRICE_USD`); no tool argument can.
- A payment credential goes only to the configured `https://` server. Redirects are not followed.
- When a tool answers that it was stopped by the owner, do not try again.
