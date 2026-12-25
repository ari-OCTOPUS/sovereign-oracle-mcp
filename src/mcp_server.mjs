/**
 * Sovereign Oracle MCP Server — Full JSON-RPC 2.0 over stdio (Zero Dependencies)
 *
 * Supports both:
 *   1. Official MCP stdio transport (newline-delimited JSON-RPC 2.0)
 *   2. Content-Length framed JSON-RPC 2.0 (auto-detected per stream)
 *
 * Protocol coverage:
 *   - initialize
 *   - notifications/initialized (and all notifications/*)
 *   - ping
 *   - tools/list
 *   - tools/call
 *   - resources/list, prompts/list
 */

import { hideCredentials } from "./payments.mjs";
import { PACKAGE_VERSION, TOOL_DEFINITIONS, executeTool } from "./tools.mjs";

const SUPPORTED_PROTOCOL_VERSIONS = new Set([
  "2024-11-05",
  "2025-03-26",
  "2025-06-18",
  "2025-11-25",
]);
const DEFAULT_PROTOCOL_VERSION = "2025-03-26";

export class McpStdioServer {
  constructor(options = {}) {
    this.input = options.input || process.stdin;
    this.output = options.output || process.stdout;
    this.stderr = options.stderr || process.stderr;
    this.toolConfig = options.toolConfig || {};
    this.serverInfo = {
      name: "sovereign-oracle-mcp",
      version: PACKAGE_VERSION,
    };
    this.initialized = false;
    this.clientInfo = null;
    this.negotiatedProtocolVersion = DEFAULT_PROTOCOL_VERSION;
    this._buffer = Buffer.alloc(0);
    this._framingMode = "ndjson"; // switches to "content-length" if client sends Content-Length headers
    this._inFlight = new Set();
    this._started = false;
  }

  log(msg) {
    if (this.stderr && typeof this.stderr.write === "function") {
      this.stderr.write(`[sovereign-oracle-mcp] ${msg}\n`);
    }
  }

  start() {
    if (this._started) return this;
    this._started = true;
    this.input.on("data", (chunk) => this._onData(chunk));
    this.input.on("error", (err) => this.log(`stdin error: ${err.message}`));
    this.input.on("end", () => {
      // Wait for in-flight tool calls before letting process naturally exit
    });
    if (typeof this.input.resume === "function") {
      this.input.resume();
    }
    return this;
  }

  _send(message) {
    const json = JSON.stringify(message);
    if (this._framingMode === "content-length") {
      const byteLen = Buffer.byteLength(json, "utf8");
      this.output.write(`Content-Length: ${byteLen}\r\n\r\n${json}`);
    } else {
      this.output.write(`${json}\n`);
    }
  }

  _sendResult(id, result) {
    this._send({
      jsonrpc: "2.0",
      id,
      result,
    });
  }

  _sendError(id, code, message, data = undefined) {
    const error = { code, message };
    if (data !== undefined) error.data = data;
    this._send({
      jsonrpc: "2.0",
      id: id ?? null,
      error,
    });
  }

  _onData(chunk) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, "utf8");
    this._buffer = Buffer.concat([this._buffer, buf]);
    this._drainBuffer();
  }

  _drainBuffer() {
    while (this._buffer.length > 0) {
      // Skip leading whitespace / blank lines
      let start = 0;
      while (
        start < this._buffer.length &&
        (this._buffer[start] === 0x20 ||
          this._buffer[start] === 0x09 ||
          this._buffer[start] === 0x0d ||
          this._buffer[start] === 0x0a)
      ) {
        start += 1;
      }
      if (start > 0) {
        this._buffer = this._buffer.subarray(start);
      }
      if (this._buffer.length === 0) return;

      // Detect Content-Length header framing
      const headPreview = this._buffer.subarray(0, Math.min(32, this._buffer.length)).toString("ascii");
      if (/^content-length:/i.test(headPreview)) {
        const sepIdx = this._buffer.indexOf("\r\n\r\n");
        const altSepIdx = sepIdx === -1 ? this._buffer.indexOf("\n\n") : -1;
        const headerEnd = sepIdx !== -1 ? sepIdx : altSepIdx;
        const sepLen = sepIdx !== -1 ? 4 : 2;
        if (headerEnd === -1) return; // wait for complete headers

        const headerText = this._buffer.subarray(0, headerEnd).toString("ascii");
        const lenMatch = /content-length:\s*(\d+)/i.exec(headerText);
        if (!lenMatch) {
          this._sendError(null, -32700, "Parse error: missing Content-Length value");
          this._buffer = this._buffer.subarray(headerEnd + sepLen);
          continue;
        }
        const contentLength = Number(lenMatch[1]);
        const bodyStart = headerEnd + sepLen;
        if (this._buffer.length < bodyStart + contentLength) {
          return; // wait for full body
        }
        this._framingMode = "content-length";
        const bodyBytes = this._buffer.subarray(bodyStart, bodyStart + contentLength);
        this._buffer = this._buffer.subarray(bodyStart + contentLength);
        this._dispatchRaw(bodyBytes.toString("utf8"));
        continue;
      }

      // Standard newline-delimited JSON-RPC
      const nlIdx = this._buffer.indexOf(0x0a);
      if (nlIdx === -1) return; // wait for trailing newline
      const line = this._buffer.subarray(0, nlIdx).toString("utf8").trim();
      this._buffer = this._buffer.subarray(nlIdx + 1);
      if (!line) continue;
      this._dispatchRaw(line);
    }
  }

  _dispatchRaw(rawJson) {
    let parsed;
    try {
      parsed = JSON.parse(rawJson);
    } catch (err) {
      this._sendError(null, -32700, `Parse error: ${err.message}`);
      return;
    }

    if (Array.isArray(parsed)) {
      if (parsed.length === 0) {
        this._sendError(null, -32600, "Invalid Request: empty batch");
        return;
      }
      for (const item of parsed) {
        this._enqueueMessage(item);
      }
      return;
    }

    this._enqueueMessage(parsed);
  }

  _enqueueMessage(msg) {
    const task = this.handleMessage(msg)
      .catch((err) => {
        this.log(`unhandled message error: ${err?.stack || err}`);
      })
      .finally(() => {
        this._inFlight.delete(task);
      });
    this._inFlight.add(task);
  }

  async handleMessage(msg) {
    if (!msg || typeof msg !== "object" || msg.jsonrpc !== "2.0") {
      this._sendError(msg?.id ?? null, -32600, "Invalid Request: expected JSON-RPC 2.0 object");
      return;
    }

    const hasId = Object.prototype.hasOwnProperty.call(msg, "id") && msg.id !== undefined;
    const method = msg.method;

    // Notifications (no id) must never produce a JSON-RPC response
    if (!hasId) {
      if (method === "notifications/initialized") {
        this.initialized = true;
      }
      return;
    }

    if (typeof method !== "string" || !method) {
      this._sendError(msg.id, -32600, "Invalid Request: missing method");
      return;
    }

    const params = msg.params && typeof msg.params === "object" ? msg.params : {};

    switch (method) {
      case "initialize": {
        const requestedVersion = typeof params.protocolVersion === "string" ? params.protocolVersion : "";
        this.negotiatedProtocolVersion = SUPPORTED_PROTOCOL_VERSIONS.has(requestedVersion)
          ? requestedVersion
          : DEFAULT_PROTOCOL_VERSION;
        this.clientInfo = params.clientInfo || null;
        this._sendResult(msg.id, {
          protocolVersion: this.negotiatedProtocolVersion,
          capabilities: {
            tools: { listChanged: false },
          },
          serverInfo: this.serverInfo,
          instructions:
            "Sovereign Oracle MCP exposes 2 FREE tools (funding_arb_preview, x402_endpoint_probe) with zero auth friction, plus 5 paid Pro tools that need the server at https://x402.master-painting.com. While that server is off they answer server_unavailable, and no payment is asked for or sent. Paid tools ask the server for the live x402/MPP price first. They send a payment credential (SOVEREIGN_PAYMENT_HEADER, SOVEREIGN_AUTHORIZATION_PAYMENT or a per-call argument) only when the price and the signed amount are within the limit for one call. Never sign a new payment after payment_refused, payment_unconfirmed or upstream_error with credential_sent true before the first payment has been checked.",
        });
        return;
      }

      case "ping": {
        this._sendResult(msg.id, {});
        return;
      }

      case "tools/list": {
        this._sendResult(msg.id, {
          tools: TOOL_DEFINITIONS,
        });
        return;
      }

      case "resources/list": {
        this._sendResult(msg.id, { resources: [] });
        return;
      }

      case "prompts/list": {
        this._sendResult(msg.id, { prompts: [] });
        return;
      }

      case "tools/call": {
        const toolName = typeof params.name === "string" ? params.name : "";
        const toolArgs = params.arguments && typeof params.arguments === "object" ? params.arguments : {};

        if (!toolName) {
          this._sendError(msg.id, -32602, "Invalid params: tools/call requires 'name'");
          return;
        }
        const exists = TOOL_DEFINITIONS.some((t) => t.name === toolName);
        if (!exists) {
          this._sendError(msg.id, -32602, `Unknown tool: ${toolName}`);
          return;
        }

        let payload;
        let isError = false;
        try {
          payload = await executeTool(toolName, toolArgs, this.toolConfig);
          isError = payload.status === "server_unavailable";
        } catch (err) {
          payload = { error: err?.message || String(err), tool: toolName };
          isError = true;
        }
        // The answer goes into a chat, so a credential in it is hidden, whoever put it there.
        const text = hideCredentials(JSON.stringify(payload, null, 2), toolArgs, this.toolConfig);
        this._sendResult(msg.id, {
          content: [{ type: "text", text }],
          structuredContent: JSON.parse(text),
          isError,
        });
        return;
      }

      default: {
        this._sendError(msg.id, -32601, `Method not found: ${method}`);
      }
    }
  }
}

export function createMcpServer(options = {}) {
  return new McpStdioServer(options);
}
