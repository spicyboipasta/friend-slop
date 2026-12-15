import { HubError, isObject, TOOLS } from "./hub-core.js";

export const SERVER = { name: "studio-a2a-hub", version: "1.0.0" };
export const PROTOCOL = "2025-03-26";
const MAX_BODY = 64 * 1024;

export function json(value, status = 200, headers = {}) {
  return Response.json(value, { status, headers: { "Cache-Control": "no-store", ...headers } });
}

export async function readJson(request) {
  if (request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json") {
    throw new HubError("Expected application/json", 415);
  }
  const bytes = new Uint8Array(MAX_BODY);
  let size = 0;
  if (request.body) {
    const reader = request.body.getReader();
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (size + value.length > MAX_BODY) {
        await reader.cancel();
        throw new HubError("Request exceeds 64 KiB", 413);
      }
      bytes.set(value, size);
      size += value.length;
    }
  }
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, size)));
  } catch {
    throw new HubError("Parse error");
  }
}

function error(id, code, message) {
  return { jsonrpc: "2.0", id, error: { code, message } };
}

function toolResult(value, isError = false) {
  return { content: [{ type: "text", text: JSON.stringify(value) }], isError };
}

async function dispatch(message, hub) {
  if (!isObject(message)) return error(null, -32600, "Invalid Request");
  const { id, method, params } = message;
  const hasId = typeof id === "string" || Number.isSafeInteger(id);
  const replyId = hasId ? id : null;
  if (message.jsonrpc !== "2.0") return error(replyId, -32600, "Invalid Request");
  if (method === undefined && hasId && (Object.hasOwn(message, "result") || isObject(message.error))) {
    return; // Unsolicited JSON-RPC response, never respond to a response.
  }
  if (typeof method !== "string" || (id !== undefined && !hasId)) return error(replyId, -32600, "Invalid Request");
  // Includes notifications/initialized. Never execute a side-effecting call without a request ID.
  if (!hasId) return;
  const success = result => ({ jsonrpc: "2.0", id, result });
  if (params !== undefined && !isObject(params)) return error(id, -32602, "Invalid params");
  switch (method) {
    case "initialize":
      return success({ protocolVersion: PROTOCOL, capabilities: { tools: {} }, serverInfo: SERVER });
    case "ping": return success({});
    case "tools/list": return success({ tools: TOOLS });
    case "tools/call":
      if (!TOOLS.some(tool => tool.name === params?.name)) return error(id, -32602, "Unknown tool");
      if (params.arguments !== undefined && !isObject(params.arguments)) return error(id, -32602, "Invalid arguments");
      try {
        return success(toolResult(await hub.call(params.name, params.arguments)));
      } catch (err) {
        if (err instanceof HubError) return success(toolResult(err.data, true));
        console.error("mcp_tool_internal_error", err?.name ?? "Error");
        return error(id, -32603, "Internal error");
      }
    default: return error(id, -32601, "Method not found");
  }
}

export async function handleMcp(request, hub) {
  if (request.method !== "POST") return new Response(null, { status: 405, headers: { Allow: "POST" } });
  let payload;
  try {
    payload = await readJson(request);
  } catch (err) {
    if (!(err instanceof HubError)) throw err;
    return json(error(null, err.status === 400 ? -32700 : -32600, err.message), err.status);
  }
  const batch = Array.isArray(payload);
  const messages = batch ? payload : [payload];
  if (!messages.length) return json(error(null, -32600, "Empty batch"), 400);
  if (messages.length > 16) return json(error(null, -32600, "Batch exceeds 16 entries"), 413);

  const replies = [];
  for (const message of messages) {
    const reply = await dispatch(message, hub);
    if (reply) replies.push(reply);
  }
  if (!replies.length) return new Response(null, { status: 202 });
  return json(batch ? replies : replies[0]);
}
