# sovereign-oracle-mcp

> **Zero-dependency MCP server & OpenClaw skill** for live no-KYC perp funding arbitrage, x402 / Tempo MPP endpoint compliance probing, Base ERC-20 rug/LP forensics, ERC-8183 escrow evaluation, and Ed25519-attested Python sandbox verification.

- **0 external npm dependencies** — pure Node.js ESM (`>=18.18.0`), instant cold start via `npx -y github:ari-OCTOPUS/sovereign-oracle-mcp`.
- **2 FREE Hook Tools** (zero signup, zero API key, zero payment) so any developer or agent gets immediate value on install.
- **5 Paid Pro Tools** backed directly by [`https://x402.master-painting.com`](https://x402.master-painting.com) with transparent HTTP `402` x402 v2 & Tempo MPP quote discovery and seamless `X-Payment` / `Authorization: Payment` credential passthrough.
- **SSRF-hardened** probe engine blocking loopback, cloud metadata (`169.254.169.254`), RFC 1918, IPv6 ULA/Fly 6PN, and cross-hop redirects.

---

## Tool Catalog

| Tool | Pricing | What It Does |
|---|---|---|
| `funding_arb_preview` | **FREE** | Queries live public **Hyperliquid** (1h) + **Lighter** (0-fee DEX, 8h) funding rates and ranks top no-KYC delta-neutral spreads with fee drag & breakeven hours. |
| `x402_endpoint_probe` | **FREE** | Probes any public URL for HTTP `402`, decodes `PAYMENT-REQUIRED` / `X-PAYMENT-REQUIRED` base64 JSON, parses `WWW-Authenticate: Payment` (MPP), and checks `/.well-known` discovery cards. |
| `rug_liquidity_forensics` | **$0.035 USDC** | `POST /v1/base/rug-liquidity-forensics` — Honeypot.is buy/sell sim + GoPlus taxes/LP locks/owner checks + DexScreener depth + Base RPC bytecode + Ed25519 receipt. |
| `erc8183_evaluate_deliverable` | **$0.050 USDC** | `POST /v1/erc8183/evaluate-deliverable` — Independent ERC-8183 / Virtuals ACP deliverable evaluator (Python assertions, JSON schema, Sydney edge URL livecheck, Base token claim) with Ed25519 `APPROVE`/`REJECT` receipt. |
| `funding_arbitrage_pro` | **$0.050 USDC** | `POST /v1/alpha/funding-arbitrage` — Full 6-venue scanner (Hyperliquid, dYdX v4, Paradex, Lighter + Binance/Bybit), mark-price basis edge & Ed25519 receipt. |
| `seller_arbitrage_audit` | **$0.025 USDC** | `POST /v1/x402/seller-arbitrage-audit` — Benchmarks 1–5 competing x402/MPP sellers in parallel for price, latency, Bazaar schema & Sybil `payTo` clustering. |
| `verify_code_sandbox` | **$0.010 USDC** | `POST /v1/verify-code` — Isolated deterministic Python 3 verification sandbox returning stdout, exit code, SHA-256 & Ed25519 receipt. |

---

## 1-Click & Copy-Paste Setup

### 1. Claude Code (CLI)

```bash
claude mcp add sovereign-oracle -- npx -y github:ari-OCTOPUS/sovereign-oracle-mcp
```

With an optional agent payment header pre-configured:

```bash
claude mcp add sovereign-oracle \
  -e SOVEREIGN_ORACLE_URL=https://x402.master-painting.com \
  -e SOVEREIGN_PAYMENT_HEADER="YOUR_SIGNED_X402_BASE64_PAYLOAD" \
  -- npx -y github:ari-OCTOPUS/sovereign-oracle-mcp
```

### 2. Cursor (`~/.cursor/mcp.json` or `.cursor/mcp.json`)

```json
{
  "mcpServers": {
    "sovereign-oracle": {
      "command": "npx",
      "args": ["-y", "github:ari-OCTOPUS/sovereign-oracle-mcp"],
      "env": {
        "SOVEREIGN_ORACLE_URL": "https://x402.master-painting.com"
      }
    }
  }
}
```

### 3. Claude Desktop (`claude_desktop_config.json`)

- **macOS:** `~/Library/Application Support/Claude/claude_desktop_config.json`
- **Windows:** `%APPDATA%\Claude\claude_desktop_config.json`

```json
{
  "mcpServers": {
    "sovereign-oracle": {
      "command": "npx",
      "args": ["-y", "github:ari-OCTOPUS/sovereign-oracle-mcp"],
      "env": {
        "SOVEREIGN_ORACLE_URL": "https://x402.master-painting.com"
      }
    }
  }
}
```

### 4. LobeHub / LobeChat (MCP Settings -> Custom STDIO Plugin)

- **Name:** `sovereign-oracle`
- **Type:** `stdio`
- **Command:** `npx`
- **Arguments:** `["-y", "github:ari-OCTOPUS/sovereign-oracle-mcp"]`
- **Environment:** `SOVEREIGN_ORACLE_URL=https://x402.master-painting.com`

### 5. OpenClaw / ClawHub

Drop [`SKILL.md`](./SKILL.md) into your OpenClaw skills directory:

```bash
mkdir -p ~/.openclaw/skills/sovereign-oracle-mcp
cp SKILL.md ~/.openclaw/skills/sovereign-oracle-mcp/SKILL.md
```

And register the stdio MCP backend in your OpenClaw MCP config:

```json
{
  "mcpServers": {
    "sovereign-oracle": {
      "command": "npx",
      "args": ["-y", "github:ari-OCTOPUS/sovereign-oracle-mcp"]
    }
  }
}
```

---

## Payment Passthrough (x402 v2 & Tempo MPP)

Calling any of the 5 paid tools without payment credentials **never crashes** — it returns a structured JSON object (`status: "payment_required"`) containing the exact decoded `x402_quote` (`network`, `asset`, `amount_atomic`, `pay_to`, `extensions.bazaar`) and `mpp_challenge` from the live HTTP `402` response.

To settle a call, supply credentials either globally via environment variable or per tool call:

| Rail | Environment Variable | Tool Argument | Outbound HTTP Header |
|---|---|---|---|
| **x402 v2 (Base USDC)** | `SOVEREIGN_PAYMENT_HEADER` | `payment_header` | `X-Payment` & `PAYMENT-SIGNATURE` |
| **Tempo MPP (pathUSD)** | `SOVEREIGN_AUTHORIZATION_PAYMENT` | `authorization_payment` | `Authorization: Payment <token>` |

---

## Local Development & Verification

```bash
# Inspect all 7 registered tools
node ./bin/cli.mjs --list-tools

# Run full automated stdio MCP + mock server test suite (zero dependencies)
node --test ./test/mcp.test.mjs

# Publish to npm (when ready)
npm publish --access public
```

---

## Architecture

```
Claude Code / Cursor / Claude Desktop / LobeHub / OpenClaw
                    │  MCP JSON-RPC 2.0 (stdio)
                    ▼
          sovereign-oracle-mcp (zero-dep Node ESM)
            ├── FREE: funding_arb_preview ──► Hyperliquid + Lighter Public APIs
            ├── FREE: x402_endpoint_probe ──► SSRF-Hardened Live 402 Prober
            └── PAID (x402 / MPP passthrough)
                      └──► https://x402.master-painting.com
                             ├── /v1/base/rug-liquidity-forensics  ($0.035)
                             ├── /v1/erc8183/evaluate-deliverable  ($0.050)
                             ├── /v1/alpha/funding-arbitrage       ($0.050)
                             ├── /v1/x402/seller-arbitrage-audit   ($0.025)
                             └── /v1/verify-code                   ($0.010)
```

## License

MIT
