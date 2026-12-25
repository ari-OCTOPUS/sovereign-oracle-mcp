# sovereign-oracle-mcp

> **Zero-dependency MCP server & OpenClaw skill** for live no-KYC perp funding arbitrage, x402 / Tempo MPP endpoint compliance probing, Base ERC-20 rug/LP forensics, ERC-8183 escrow evaluation, and Ed25519-attested Python sandbox verification.

- **0 external npm dependencies** — pure Node.js ESM (`>=18.18.0`), instant cold start via `npx -y --allow-git=all github:ari-OCTOPUS/sovereign-oracle-mcp#v1.2.0`.
- **2 FREE Hook Tools** (zero signup, zero API key, zero payment) so any developer or agent gets immediate value on install.
- **5 Paid Pro Tools** that call the server at `https://x402.master-painting.com` over x402 v2 and Tempo MPP. A paid tool asks for the live price first and sends your payment credential only when the price is within the limit.
- **SSRF-hardened** probe that reaches only public addresses: no loopback, cloud metadata (`169.254.169.254`), RFC 1918 or IPv6 ULA/Fly 6PN. It connects to exactly the address that it checked, and it follows up to three redirects, each checked in the same way.

> **The paid server is off at the moment** (last checked on 25 December 2026), so the five paid tools don't work now. The two free tools don't need it. To see whether it is back, call a paid tool without a payment credential, which costs nothing: `payment_required` means that it is up, `server_unavailable` that it is not.

---

## Tool Catalog

| Tool | Pricing | What It Does |
|---|---|---|
| `funding_arb_preview` | **FREE** | Queries live public **Hyperliquid** (1h) + **Lighter** (0-fee DEX, 8h) funding rates and ranks top no-KYC delta-neutral spreads with fee drag & breakeven hours. |
| `x402_endpoint_probe` | **FREE** | Probes any public URL for HTTP `402`, decodes `PAYMENT-REQUIRED` / `X-PAYMENT-REQUIRED` base64 JSON, parses `WWW-Authenticate: Payment` (MPP), compares every offered price with your cap, and checks `/.well-known` discovery cards. |
| `rug_liquidity_forensics` | **$0.035 USDC** | `POST /v1/base/rug-liquidity-forensics` — Honeypot.is buy/sell sim + GoPlus taxes/LP locks/owner checks + DexScreener depth + Base RPC bytecode + Ed25519 receipt. |
| `erc8183_evaluate_deliverable` | **$0.050 USDC** | `POST /v1/erc8183/evaluate-deliverable` — Independent ERC-8183 / Virtuals ACP deliverable evaluator (Python assertions, required JSON keys, Sydney edge URL livecheck, Base token claim) with Ed25519 `APPROVE`/`REJECT` receipt. |
| `funding_arbitrage_pro` | **$0.050 USDC** | `POST /v1/alpha/funding-arbitrage` — Scanner for 4 venues (Hyperliquid, dYdX v4, Paradex, Lighter), or 6 with `dex_only: false` (plus Binance and Bybit), with mark-price basis edge & Ed25519 receipt. |
| `seller_arbitrage_audit` | **$0.025 USDC** | `POST /v1/x402/seller-arbitrage-audit` — Benchmarks 1–5 competing x402/MPP sellers in parallel for price, latency, Bazaar schema & Sybil `payTo` clustering. |
| `verify_code_sandbox` | **$0.010 USDC** | `POST /v1/verify-code` — Isolated deterministic Python 3 verification sandbox returning stdout, exit code, SHA-256 & Ed25519 receipt. |

Every argument is checked against the tool's `inputSchema` before anything is sent. A wrong type, a value out of range or an unknown name is an error. `null` counts as left out.

### What the probe's verdict means

`x402_endpoint_probe` pays nothing. Give it `expected_max_usd`, the most you would pay for one call.

| `trust_verdict` | Meaning |
|---|---|
| `PASS` | An x402 offer or an MPP challenge, and no flag. If you gave `expected_max_usd`, every price can be read and is within it. |
| `WARN` | An offer, but `risk_flags` names a problem with it. |
| `FAIL` | No usable offer, a price above `expected_max_usd`, or a connection without encryption. |

The verdict is about the offer. It doesn't say who the seller is, or whether the result is worth the money.

A server can offer several ways to pay. `prices_usd` holds the price of each in US dollars, or `null` for one that can't be read, such as a price in another token. `price_usd` is the highest of them, or `null` when one can't be read.

| `risk_flags` | Meaning |
|---|---|
| `price_exceeds_expected_max` | At least one way to pay costs more than `expected_max_usd`. |
| `price_unreadable` | You gave `expected_max_usd`, and at least one way to pay has a price that can't be read in US dollars. |
| `plain_http` | The address, or a redirect on the way to it, uses `http://`, so others can read and change the offer. |
| `missing_or_invalid_payment_challenge` | The answer is `402`, but it holds neither a complete x402 offer nor an MPP challenge that can be read. |
| `missing_bazaar_extension` | The x402 offer has no `bazaar` extension, the part that describes the tool's input and output. |
| `non_402_status_…` | The address didn't ask for payment. The flag ends with the HTTP status that came instead. |

---

## 1-Click & Copy-Paste Setup

Every command below names one version (`#v1.2.0`). A newer version runs only after you change the number yourself. A tag can be moved, so for code that can never change, put a full commit hash in place of `v1.2.0` (needs npm 11 or later).

Since version 12, npm fetches a package from Git only when the command allows it with `--allow-git=all`. This package has no dependencies, so nothing else is fetched.

### 1. Claude Code (CLI)

```bash
claude mcp add sovereign-oracle -- npx -y --allow-git=all github:ari-OCTOPUS/sovereign-oracle-mcp#v1.2.0
```

With an optional agent payment header pre-configured:

```bash
claude mcp add sovereign-oracle \
  -e SOVEREIGN_ORACLE_URL=https://x402.master-painting.com \
  -e SOVEREIGN_PAYMENT_HEADER="YOUR_SIGNED_X402_BASE64_PAYLOAD" \
  -- npx -y --allow-git=all github:ari-OCTOPUS/sovereign-oracle-mcp#v1.2.0
```

### 2. Cursor (`~/.cursor/mcp.json` or `.cursor/mcp.json`)

```json
{
  "mcpServers": {
    "sovereign-oracle": {
      "command": "npx",
      "args": ["-y", "--allow-git=all", "github:ari-OCTOPUS/sovereign-oracle-mcp#v1.2.0"],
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
      "args": ["-y", "--allow-git=all", "github:ari-OCTOPUS/sovereign-oracle-mcp#v1.2.0"],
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
- **Arguments:** `["-y", "--allow-git=all", "github:ari-OCTOPUS/sovereign-oracle-mcp#v1.2.0"]`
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
      "args": ["-y", "--allow-git=all", "github:ari-OCTOPUS/sovereign-oracle-mcp#v1.2.0"]
    }
  }
}
```

---

## Payment Passthrough (x402 v2 & Tempo MPP)

While the paid server is up, calling any of the 5 paid tools without a payment credential returns a structured JSON object (`status: "payment_required"`) with the live price (`live_price_usd`), the decoded `x402_quote` (`network`, `asset`, `amount_atomic`, `pay_to`) and the `mpp_challenge` from the server's HTTP `402` answer. A server that takes several tokens over Tempo sends one challenge for each: `mpp_challenge` is the first, and `www_authenticate_header` holds them all.

To pay for a call, give one credential, either in the environment or in the tool call:

| Rail | Environment Variable | Tool Argument | Outbound HTTP Header |
|---|---|---|---|
| **x402 v2 (Base USDC)** | `SOVEREIGN_PAYMENT_HEADER` | `payment_header` | `X-Payment` & `PAYMENT-SIGNATURE` |
| **Tempo MPP (pathUSD, USDC.e or OUSD)** | `SOVEREIGN_AUTHORIZATION_PAYMENT` | `authorization_payment` | `Authorization: Payment <token>` |

### Rules for sending a credential

- **Price first.** The tool asks for the price without the credential. It sends the credential only when the live price and the signed amount are both within the limit. If your way of paying has several prices, the highest counts. This first question already holds the tool's other arguments, such as your code or the addresses, so the server sees them even if you never pay.
- **Limit.** One call may cost at most the tool's listed price. Only the person who runs the server can change that, with `SOVEREIGN_MAX_PRICE_USD`. `0` blocks every payment.
- **Unknown means no.** A price in another token or on another network, a price that isn't for one call (an MPP `session` or `subscription`), or a credential without a readable amount, is not paid. The one exception is a credential that can't be opened at all: there, only the live price is checked.
- **One credential.** Two credentials for one call are refused. A payment argument, even an empty one, switches the credentials from the environment off for that call.
- **Encrypted, one server.** The credential goes only to `SOVEREIGN_ORACLE_URL`, which must be `https://` (plain `http://` works only for this machine). Redirects are not followed.
- **Not in the chat.** The credential is taken out of the tool's answer, even when it is malformed or when the server sends it back unchanged.

| `status` | Meaning | `credential_sent` |
|---|---|---|
| `server_unavailable` | The paid server does not answer. Do not sign a payment. The free tools still work. | `false` |
| `payment_required` | The price. `warning` says when it is above the limit or unknown: do not sign a payment then. | `false` |
| `price_above_limit`, `price_unknown` | Not paid. `reason` says why. | `false` |
| `completed_unpaid` | The server answered without asking for payment. | `false` |
| `settled` | Paid: the server's receipt says so. The result is in `data`. | `true` |
| `completed_unconfirmed` | The result is in `data`, but no receipt confirms the payment. It may have been taken: check before you sign another one. | `true` |
| `payment_refused`, `payment_unconfirmed` | The credential was sent, but there is no result. The payment may have been taken: check before you sign another one. | `true` |
| `upstream_error` | The server answered with an error or a redirect. When `credential_sent` is `true`, check before you sign another one. | either |

---

## Settings

| Environment variable | Meaning |
|---|---|
| `SOVEREIGN_ORACLE_URL` | Address of the paid server. |
| `SOVEREIGN_PAYMENT_HEADER`, `SOVEREIGN_AUTHORIZATION_PAYMENT` | Payment credential, see above. |
| `SOVEREIGN_MAX_PRICE_USD` | The most one paid call may cost, in US dollars, such as `0.05`. |
| `SOVEREIGN_STOP_FILE` | Full path of a stop file. While that file exists, no tool sends anything. If its folder can't be read, the tools stop as well. |
| `SOVEREIGN_ALLOW_PRIVATE_URLS` | `1` lets the probe tool reach private addresses. For tests only. |
| `HYPERLIQUID_API_URL`, `LIGHTER_FUNDING_URL` | Other addresses for the two public market APIs. |

[`satellite.json`](./satellite.json) holds the same facts for a program that runs this module: how to start, stop and check it, which hosts it contacts, and which settings are secret.

---

## Local Development & Verification

```bash
# Inspect all 7 registered tools
node ./bin/cli.mjs --list-tools

# Run every test (zero dependencies, local servers and made-up payments only)
node --test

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
            └── PAID (price first, then x402 / MPP within the limit)
                      └──► https://x402.master-painting.com
                             ├── /v1/base/rug-liquidity-forensics  ($0.035)
                             ├── /v1/erc8183/evaluate-deliverable  ($0.050)
                             ├── /v1/alpha/funding-arbitrage       ($0.050)
                             ├── /v1/x402/seller-arbitrage-audit   ($0.025)
                             └── /v1/verify-code                   ($0.010)
```

## Changes in 1.2.0

- `x402_endpoint_probe` compares `expected_max_usd` with every way to pay: each x402 option, in the header and in the body, and Tempo MPP. Before, it read only the first x402 option, so an offer above your cap could get `PASS`. A price that can't be read never gets `PASS` with a cap, and `http://` gets `FAIL`. New: `prices_usd` and the flags `price_unreadable` and `plain_http`.
- The probe connects to exactly the address that it checked, and its time limit covers the whole answer. A redirect to another site takes no credential along.
- Arguments are checked against `inputSchema` before anything is sent.
- `settled` now needs a receipt that says so. Without one, the status is `completed_unconfirmed`.
- `funding_arb_preview` leaves out a market when a venue gives no rate for it. Before, the missing rate counted as 0 and could look like a profit. A market with an unknown volume no longer passes a volume filter.
- A payment over Tempo MPP works. Every paid call now carries the checksum of its text (`Content-Digest`, RFC 9530), so the server can check that the text is the one that was paid for.
- Several Tempo challenges in one answer, one for each token, are read one by one, and the highest price counts. Before, such a price was unknown, and nothing was paid. OUSD on Tempo counts as a dollar, like pathUSD and USDC.e.
- Paid tools don't pay an MPP `session` or `subscription`, because its amount is not the price of one call.
- The probe no longer calls a site a Sybil: `sybil_host_flag` is gone.
- For code that imports `./tools`: `safeFetch` takes no `fetchImpl` any more, and its `response` has only `status`, `headers.get()` and `text()`.

## Changes in 1.1.0

- Paid tools ask for the price first and pay at most the listed price, unless `SOVEREIGN_MAX_PRICE_USD` says otherwise.
- `SOVEREIGN_ORACLE_URL` must be `https://`, except on this machine.
- Paid calls no longer follow redirects, and a call never sends two credentials.
- An empty payment argument switches the credentials from the environment off for that call.
- A malformed credential is refused without showing it.
- New `status` values: `server_unavailable`, `price_above_limit`, `price_unknown`, `completed_unpaid`, `payment_refused` and `payment_unconfirmed`. `live_price_usd` is `null` when the price can't be read.
- New `SOVEREIGN_STOP_FILE`, `satellite.json` and `timestamp_sydney` (in `funding_arb_preview`).
- Every install command names one version and works with npm 12.

## License

MIT
