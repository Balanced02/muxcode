// ACP wire types: JSON-RPC 2.0, one object per line (docs/ARCHITECTURE.md §5.4b, TF 10.5). Pure TS, decoded leniently.
//
// Both sides number their own requests, and an agent's first request carries `id: 0` (TF 10.5): an id is never tested for truthiness
// here, only for its type. `jsonrpc` other than "2.0" is tolerated, unknown fields are ignored, and a message these predicates do not
// recognise is the caller's to log, never an error. Only the shapes MuxCode reads are typed; everything else stays `unknown`.

/** A JSON-RPC id. `null` is only ever an error reply's id (a parse error), never a request's. */
export type JsonRpcId = number | string;

export interface JsonRpcRequest { jsonrpc?: string; id: JsonRpcId; method: string; params?: unknown }
export interface JsonRpcNotification { jsonrpc?: string; method: string; params?: unknown }
export interface JsonRpcErrorObject { code: number; message: string; data?: unknown }
export interface JsonRpcSuccess { jsonrpc?: string; id: JsonRpcId; result: unknown }
export interface JsonRpcFailure { jsonrpc?: string; id: JsonRpcId | null; error: JsonRpcErrorObject }
export type JsonRpcResponse = JsonRpcSuccess | JsonRpcFailure;

/** JSON-RPC's own codes, and the one ACP uses for "Authentication required" (TF 10.3). */
export const JSONRPC_PARSE_ERROR = -32700;
export const JSONRPC_INVALID_REQUEST = -32600;
export const JSONRPC_METHOD_NOT_FOUND = -32601;
export const JSONRPC_INVALID_PARAMS = -32602;
export const JSONRPC_INTERNAL_ERROR = -32603;
export const ACP_AUTH_REQUIRED = -32000;

const isObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
const has = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k);

/** A number or a string: `0` and `''` included. */
export function isJsonRpcId(v: unknown): v is JsonRpcId {
  return (typeof v === 'number' && Number.isFinite(v)) || typeof v === 'string';
}

/** A request from the other side: a string method and an id that is a number or a string (`0` included, TF 10.5). */
export function isRequest(m: unknown): m is JsonRpcRequest {
  return isObject(m) && typeof m.method === 'string' && has(m, 'id') && isJsonRpcId(m.id);
}

/** A notification: a string method and no id (or `id: null`, which JSON-RPC 2.0 does not allow but is read the same way). */
export function isNotification(m: unknown): m is JsonRpcNotification {
  return isObject(m) && typeof m.method === 'string' && (!has(m, 'id') || m.id === null || m.id === undefined);
}

/** A response: no method, an id (a parse error's is `null`), and a `result` or an `error`. */
export function isResponse(m: unknown): m is JsonRpcResponse {
  if (!isObject(m) || has(m, 'method') || !has(m, 'id')) return false;
  if (!isJsonRpcId(m.id) && m.id !== null) return false;
  return has(m, 'result') || has(m, 'error');
}

/**
 * The response's error, read leniently (a missing code is -32603, a missing message the empty string); undefined for a success. A
 * `result` beside `error: null` is a success (JSON-RPC 1.0's shape, which a peer may still send): JSON-RPC 2.0 says `error` is absent
 * then, and a `null` read as a failure would fail every request, `initialize` included. `error: null` with no `result` stays a failure.
 */
export function responseError(m: JsonRpcResponse): JsonRpcErrorObject | undefined {
  const r = m as unknown as Record<string, unknown>;
  if (!has(r, 'error') || r.error === undefined) return undefined;
  if (r.error === null && has(r, 'result')) return undefined;
  const e = isObject(r.error) ? r.error : {};
  return {
    code: typeof e.code === 'number' ? e.code : JSONRPC_INTERNAL_ERROR,
    message: typeof e.message === 'string' ? e.message : '',
    ...(has(e, 'data') ? { data: e.data } : {}),
  };
}

// ---- ACP shapes MuxCode reads (TF 10.5, TF 10.12) ----

/** `session/request_permission` options: `allow_once | allow_always | reject_once | reject_always` on 1.0.62; any other kind is kept. */
export interface AcpPermissionOption { optionId: string; name: string; kind: string }
/** The client's answer to `session/request_permission`. */
export type AcpPermissionOutcome = { outcome: 'selected'; optionId: string } | { outcome: 'cancelled' };

/** `session/update` (and Grok's `_x.ai/session_notification` / `_x.ai/session/update`) params: the kind is `update.sessionUpdate`. */
export interface AcpSessionUpdateParams {
  sessionId: string;
  update: { sessionUpdate: string } & Record<string, unknown>;
  _meta?: Record<string, unknown>;
}

/** The permission options of a `session/request_permission` params, the well-formed ones only (a string id, name and kind). */
export function permissionOptionsOf(params: unknown): AcpPermissionOption[] {
  const options = isObject(params) && Array.isArray(params.options) ? params.options : [];
  const out: AcpPermissionOption[] = [];
  for (const o of options) {
    if (isObject(o) && typeof o.optionId === 'string' && typeof o.name === 'string' && typeof o.kind === 'string') {
      out.push({ optionId: o.optionId, name: o.name, kind: o.kind });
    }
  }
  return out;
}

/** The `sessionId` a session-scoped params object names, else undefined. */
export function sessionIdOf(params: unknown): string | undefined {
  return isObject(params) && typeof params.sessionId === 'string' ? params.sessionId : undefined;
}
