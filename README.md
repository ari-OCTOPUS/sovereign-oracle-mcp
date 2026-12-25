# sovereign-oracle-mcp

> An MCP server without dependencies, and an OpenClaw skill. Two free tools compare funding rates of perpetual futures, and check what a paid x402 or Tempo MPP endpoint asks for. Five paid tools look at Base tokens, delivered work, funding rates on up to six venues, competing sellers, and short Python programs.

- **No dependencies**: plain Node.js (`>=18.18.0`), started with `npx -y --allow-git=all github:ari-OCTOPUS/sovereign-oracle-mcp#v1.3.0`.
- **2 free tools** that need no account, no key and no payment.
- **5 paid tools** that call the server at `https://x402.master-painting.com` over x402 v2 and Tempo MPP. A paid tool asks for the live price first and sends your payment credential only when the price is within the limit.
- **SSRF-hardened** probe that reaches only public addresses: no loopback, cloud metadata (`169.254.169.254`), RFC 1918 or IPv6 ULA/Fly 6PN. It connects to exactly the address that it checked, and it follows up to three redirects, each checked in the same way.

> **The paid server is off at the moment** (last checked on 25 December 2026), so the five paid tools don't work now. The two free tools don't need it. To see whether it is back, call a paid tool without a payment credential, which costs nothing: `payment_required` means that it is up, `server_unavailable` that it is not.

---

## Tool Catalog

| Tool | Pricing | What It Does |
|---|---|---|
| `funding_arb_preview` | **FREE** | Compares the funding rates of the same coin on **Hyperliquid** and **Lighter**, made yearly: where to be long and where short, the gross difference, the published fees, and the hours until they are earned back. |
| `x402_endpoint_probe` | **FREE** | Asks any public URL for its price, without paying. Reads `PAYMENT-REQUIRED` and `X-PAYMENT-REQUIRED`, the body, and `WWW-Authenticate: Payment` (MPP), compares every offered price with your cap, and looks for the `/.well-known` discovery pages. |
| `rug_liquidity_forensics` | **$0.035 USDC** | `POST /v1/base/rug-liquidity-forensics` — Can this Base token be sold again, and at what cost? Compares Honeypot.is, GoPlus, DexScreener and the contract's code. |
| `erc8183_evaluate_deliverable` | **$0.050 USDC** | `POST /v1/erc8183/evaluate-deliverable` — Checks an agent's work against rules that you give: Python assertions, required JSON keys, words on a web page, or a Base token check. `APPROVE` or `REJECT`, for escrow after ERC-8183 or Virtuals ACP. |
| `funding_arbitrage_pro` | **$0.050 USDC** | `POST /v1/alpha/funding-arbitrage` — The same comparison for 4 venues (Hyperliquid, dYdX, Paradex, Lighter), or 6 with `dex_only: false` (plus Binance and Bybit), with the price gap between them. |
| `seller_arbitrage_audit` | **$0.025 USDC** | `POST /v1/x402/seller-arbitrage-audit` — Compares 1–5 paid endpoints side by side: prices, receiving wallets, answer time and faults of each offer. |
| `verify_code_sandbox` | **$0.010 USDC** | `POST /v1/verify-code` — Runs a short Python 3 program without files or network, and returns what it printed and its exit code. |

The paid server signs its answers. `data.attestation` holds an Ed25519 signature over `data.result`: it shows that this server gave the answer, not that the answer is right.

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
| `price_unreadable` | You gave `expected_max_usd`, and at least one way to pay has a price that can't be read in US dollars, or a payment header or the JSON body can't be read at all. |
| `plain_http` | The address, or a redirect on the way to it, uses `http://`, so others can read and change the offer. |
| `missing_or_invalid_payment_challenge` | The answer is `402`, but it holds neither a complete x402 offer nor an MPP challenge that can be read. |
| `missing_bazaar_extension` | The x402 offer has no `bazaar` extension, the part that describes the tool's input and output. |
| `non_402_status_…` | The address didn't ask for payment. The flag ends with the HTTP status that came instead. |

### What the preview lists

`funding_arb_preview` lists a coin only when both markets are open, have a rate and a price, and have each traded `min_volume_usd` in the last 24 hours. Hyperliquid gives its rates for one hour and Lighter's list for eight, so both are made yearly, without compounding.

- Two prices more than 10% apart count as two coins with one name. The name then stands in `same_name_other_price`, not among the spreads.
- When a venue gives nothing to compare, `warning` says so. An empty list then doesn't mean that there is no spread.
- The yearly difference is gross. The fees stand beside it; slippage and the price gap between the venues don't.

---

## 1-Click & Copy-Paste Setup

Every command below names one version (`#v1.3.0`). A newer version runs only after you change the number yourself. A tag can be moved, so for code that can never change, put a full commit hash in place of `v1.3.0` (needs npm 11 or later).

Since version 12, npm fetches a package from Git only when the command allows it with `--allow-git=all`. This package has no dependencies, so nothing else is fetched.

### 1. Claude Code (CLI)

```bash
claude mcp add sovereign-oracle -- npx -y --allow-git=all github:ari-OCTOPUS/sovereign-oracle-mcp#v1.3.0
```

With an optional agent payment header pre-configured:

```bash
claude mcp add sovereign-oracle \
  -e SOVEREIGN_ORACLE_URL=https://x402.master-painting.com \
  -e SOVEREIGN_PAYMENT_HEADER="YOUR_SIGNED_X402_BASE64_PAYLOAD" \
  -- npx -y --allow-git=all github:ari-OCTOPUS/sovereign-oracle-mcp#v1.3.0
```

### 2. Cursor (`~/.cursor/mcp.json` or `.cursor/mcp.json`)

```json
{
  "mcpServers": {
    "sovereign-oracle": {
      "command": "npx",
      "args": ["-y", "--allow-git=all", "github:ari-OCTOPUS/sovereign-oracle-mcp#v1.3.0"],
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
      "args": ["-y", "--allow-git=all", "github:ari-OCTOPUS/sovereign-oracle-mcp#v1.3.0"],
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
- **Arguments:** `["-y", "--allow-git=all", "github:ari-OCTOPUS/sovereign-oracle-mcp#v1.3.0"]`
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
      "args": ["-y", "--allow-git=all", "github:ari-OCTOPUS/sovereign-oracle-mcp#v1.3.0"]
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
- **Time.** The price must come within 20 seconds. For an answer that is paid for, the tool waits two minutes.
- **One key for each purchase.** A paid call carries an `Idempotency-Key`, made from the address, the arguments, the credential and a random secret that stays in this process. If the answer gets lost and you make the same call once more, the server can tell that it is the same purchase, and give the same answer without another charge. After a restart, the key is a different one.

| `status` | Meaning | `credential_sent` |
|---|---|---|
| `server_unavailable` | The paid server does not answer. Do not sign a payment. The free tools still work. | `false` |
| `payment_required` | The price. `warning` says when it is above the limit or unknown: do not sign a payment then. | `false` |
| `price_above_limit`, `price_unknown` | Not paid. `reason` says why. | `false` |
| `completed_unpaid` | The server answered without asking for payment. | `false` |
| `settled` | Paid: the server's receipt says so. The result is in `data`. When it is an answer that the same credential bought before, `reason` says so. | `true` |
| `completed_unconfirmed` | The result is in `data`, but no receipt confirms the payment. It may have been taken: check before you sign another one. | `true` |
| `payment_refused` | The credential was sent, and the server asked for payment again. There is no result. Check before you sign another one. | `true` |
| `payment_unconfirmed` | The credential was sent, but no full answer came. The payment may have been taken. Make the same call once more with the same credential: it pays only once, and this may bring the answer. Check before you sign another one. | `true` |
| `upstream_error` | The server answered with an error or a redirect. When `credential_sent` is `true`, do the same as after `payment_unconfirmed`. | either |

---

## Settings

| Environment variable | Meaning |
|---|---|
| `SOVEREIGN_ORACLE_URL` | Address of the paid server. |
| `SOVEREIGN_PAYMENT_HEADER`, `SOVEREIGN_AUTHORIZATION_PAYMENT` | Payment credential, see above. |
| `SOVEREIGN_MAX_PRICE_USD` | The most one paid call may cost, in US dollars, such as `0.05`. |
| `SOVEREIGN_STOP_FILE` | Full path of a stop file. While that file exists, no tool sends anything. If its folder can't be read, the tools stop as well. |
| `SOVEREIGN_ALLOW_PRIVATE_URLS` | `1` lets the probe tool reach private addresses. For tests only. |
| `HYPERLIQUID_API_URL`, `LIGHTER_FUNDING_URL` | Other addresses for the two public market APIs. Lighter's list of markets, `orderBookDetails`, is asked at the same place as its `funding-rates`. |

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
            ├── FREE: funding_arb_preview ──► public APIs of Hyperliquid and Lighter
            ├── FREE: x402_endpoint_probe ──► the public address that you name
            └── PAID (price first, then x402 / MPP within the limit)
                      └──► https://x402.master-painting.com
                             ├── /v1/base/rug-liquidity-forensics  ($0.035)
                             ├── /v1/erc8183/evaluate-deliverable  ($0.050)
                             ├── /v1/alpha/funding-arbitrage       ($0.050)
                             ├── /v1/x402/seller-arbitrage-audit   ($0.025)
                             └── /v1/verify-code                   ($0.010)
```

## Changes in 1.3.0

- `x402_endpoint_probe` reads every payment header: `PAYMENT-REQUIRED` and `X-PAYMENT-REQUIRED`, also when one is sent twice. Before, it read only the first, so a price above your cap in a second header could get `PASS`. A payment header or a JSON body that can't be read counts as an unknown price, which never gets `PASS` with a cap. The paid tools read the headers in the same way.
- `funding_arb_preview` no longer lists spreads that nobody can earn: in markets that Lighter has closed, between two coins that only share a name (new: `same_name_other_price`), and between equal rates. `min_volume_usd` holds for both markets; before, it held only for Hyperliquid's. New: `lighter_vol_24h_usd`, and a `warning` when a venue gives nothing to compare.
- Only a small `k` in a market's name means a thousand. Before, coins such as KITE lost their K.
- For an answer that is paid for, the tools wait two minutes. Before, they gave up after 20 seconds, although the server may need longer. When no answer comes, `next_step` says how to ask for it without a second payment.
- A paid call carries an `Idempotency-Key`, so that a server which knows such keys can give a lost answer once more.
- A price inside a list, or a Tempo offer whose details aren't an object, counts as unknown. Before, it was read as a price.
- The descriptions of the tools say what they do, and no more.
- For code that imports `./tools`: `timeoutMs` limits only the price question of a paid tool, and `paidTimeoutMs` the paid call. `parseX402Quote` also returns `header_offers`.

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
