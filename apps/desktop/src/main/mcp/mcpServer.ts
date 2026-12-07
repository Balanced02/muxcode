// MuxCode's in-process MCP servers (TF 5.14): Claude Code (2.1.273 through the pinned 2.1.292) sends a server declared in
// `initialize.sdkMcpServers` its JSON-RPC messages inside `mcp_message` control requests, and the host answers each with
// `{ mcp_response }`. This is the JSON-RPC side for one process: the manifest `initialize` carries (so the CLI connects the server with no
// round trip), the handshake (every `initialize` starts over), tools/list and tools/call. A failing tool is an `isError` result the model
// reads, never a JSON-RPC error. A `notifications/cancelled {requestId}` aborts that call's signal (the CLI sends it on an interrupt or
// when its own tool timeout runs out): a computer control card waiting for the owner goes away with it (ARCHITECTURE §5.21).
//
// Only the 2025-era handshake: the CLI's sdk-control client negotiates the legacy way (TF 5.14), so the 2026-07-28 revision (server/discover,
// per-request `_meta` envelopes, input_required results) is deliberately not spoken; server/discover is an unknown method (-32601).

/**
 * A tool as a server defines it. `alwaysLoad` and `searchHint` are MuxCode's own flags, which tools/list (and the manifest) send as the
 * tool's `_meta` (listedTool): with tool search on — a first-party session's default — the pinned CLI defers every MCP tool behind
 * ToolSearch, and the model only sees its name until it searches (TF 5.14).
 */
export interface McpTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations?: { title?: string; readOnlyHint?: boolean; destructiveHint?: boolean; openWorldHint?: boolean };
  /**
   * Sent to the model in full, not deferred (`_meta["anthropic/alwaysLoad"]: true`), from the first turn of a conversation that declares
   * the server from its start. On `--resume` (and `--fork-session`) only if the transcript's recorded tool set already held the tool: 2.1.292
   * defers every tool outside it whatever its alwaysLoad, so a server switched on mid-conversation stays behind ToolSearch (TF 5.14). Only
   * the entry points nearly every use of the server starts with carry it: each one sent up front costs every turn of every session that
   * declares the server.
   */
  alwaysLoad?: boolean;
  /**
   * A short phrase ToolSearch's keyword search matches a deferred tool on, besides its name and description (`_meta["anthropic/searchHint"]`):
   * the words a model would search with that the full name and description lack. It is never sent to the API unless `CLAUDE_CODE_SIMPLE` is
   * set (`--bare`, or an account's settings `env`), where 2.1.292 sends it in place of the tool's description (TF 5.14), so it must still
   * read as a correct one-line description of the tool.
   */
  searchHint?: string;
}

/** The `_meta` keys the pinned CLI reads on an MCP tool for McpTool's flags (2.1.292's `anthropic/*` names, TF 5.14). */
export const MCP_TOOL_META = { alwaysLoad: 'anthropic/alwaysLoad', searchHint: 'anthropic/searchHint' } as const;

/** A tool as tools/list and a manifest's toolsListResult carry it: McpTool with its flags turned into `_meta` (listedTool). */
export interface McpListedTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations?: McpTool['annotations'];
  _meta?: { 'anthropic/alwaysLoad'?: true; 'anthropic/searchHint'?: string };
}

/**
 * The tool as MCP lists it: `alwaysLoad: true` becomes `_meta["anthropic/alwaysLoad"]: true` and a non-empty `searchHint` becomes
 * `_meta["anthropic/searchHint"]`; no `_meta` at all without either. `alwaysLoad: false` is never sent (on a server-wide alwaysLoad it would
 * defer the tool, TF 5.14; MuxCode's servers have none).
 */
export function listedTool(tool: McpTool): McpListedTool {
  const { alwaysLoad, searchHint, ...listed } = tool;
  const meta: NonNullable<McpListedTool['_meta']> = {
    ...(alwaysLoad === true ? { [MCP_TOOL_META.alwaysLoad]: true as const } : {}),
    ...(searchHint ? { [MCP_TOOL_META.searchHint]: searchHint } : {}),
  };
  return Object.keys(meta).length ? { ...listed, _meta: meta } : listed;
}

export type McpContent = { type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string };
export interface McpToolResult { content: McpContent[]; isError?: boolean }

export interface McpServerOptions {
  name: string;
  version: string;
  /** Shown to the model with the server (MCP `instructions`). */
  instructions?: string;
  tools: () => McpTool[];
  /** Runs a tool; `meta.toolUseId` is the model's tool_use id when the client sent it. */
  call(name: string, args: Record<string, unknown>, meta: McpCallMeta): Promise<McpToolResult>;
}

/**
 * What a tools/call carries besides its arguments: Claude Code (2.1.273 through 2.1.292) puts the tool_use id in
 * `_meta["claudecode/toolUseId"]` (TF 5.14); `signal` aborts when the client cancels the call (`notifications/cancelled`).
 */
export interface McpCallMeta { toolUseId?: string; signal: AbortSignal }

/**
 * The most characters of a server's `instructions`, and of each tool's `description`, the model reads: the pinned CLI cuts either to
 * `CLAUDE_CODE_MAX_MCP_DESCRIPTION_LENGTH`, default 2048, and adds "… [truncated]" — for sdk servers too, on the connect path that
 * replays a manifest (TF 5.14). `buildChildEnv` never passes a CLAUDE* variable, so the default holds; the servers' tests keep every
 * text within it (a rule past the cut is a rule the model never reads).
 */
export const MCP_TEXT_MAX = 2048;

/** Protocol versions MuxCode's servers speak; the client's is echoed when known (2.1.273 through 2.1.292 ask for 2025-11-25). */
export const MCP_PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'] as const;

/**
 * The protocol version a manifest's initializeResult is captured with: the version the pinned CLI's sdk-control client asks (2.1.292's
 * `Cme`, the first of the versions it accepts). Any other value makes 2.1.292 report the server `protocol_version_mismatch` in
 * initialize's `sdk_mcp_manifests_parked`, and the server handshakes live (TF 5.14). A literal, not MCP_PROTOCOL_VERSIONS[0], so that
 * reordering the versions the server speaks never moves it.
 */
export const MCP_MANIFEST_PROTOCOL_VERSION = '2025-11-25' as const;

/**
 * What `initialize.sdkMcpServerManifests` carries for one server (TF 5.14): the answers to the client's initialize and tools/list, as the
 * SDK's own captureSdkMcpServerManifests takes them — verbatim results for an initialize at MCP_MANIFEST_PROTOCOL_VERSION with
 * capabilities {}. The tools' `_meta` must keep it a valid ListToolsResult (an object), or 2.1.292 drops the manifest at connect time.
 */
export interface McpServerManifest {
  initializeResult: Record<string, unknown>;
  toolsListResult: { tools: McpListedTool[] };
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

export class McpServerSession {
  private initialized = false;
  private manifestOut = false;
  /** In-flight tools/call requests by JSON-RPC id, so a cancellation can reach the one it names. */
  private readonly inflight = new Map<string | number, AbortController>();

  constructor(private readonly o: McpServerOptions) {}

  /**
   * The manifest for `initialize.sdkMcpServerManifests` (TF 5.14): the same initialize result the handshake gives at
   * MCP_MANIFEST_PROTOCOL_VERSION, and the tools tools/list gives, so the two cannot drift. Taking it marks the session (manifestSent).
   */
  manifest(): McpServerManifest {
    this.manifestOut = true;
    return { initializeResult: this.initializeResult(MCP_MANIFEST_PROTOCOL_VERSION), toolsListResult: this.toolsListResult() };
  }

  /** Whether manifest() was taken: an `initialize` over mcp_message after it means the CLI did not replay it (TF 5.14). */
  get manifestSent(): boolean {
    return this.manifestOut;
  }

  private initializeResult(protocolVersion: string): Record<string, unknown> {
    return {
      protocolVersion,
      capabilities: { tools: { listChanged: false } },
      serverInfo: { name: this.o.name, version: this.o.version },
      ...(this.o.instructions ? { instructions: this.o.instructions } : {}),
    };
  }

  /** The tools as tools/list gives them, each with its flags as `_meta` (listedTool): the manifest carries the very same. */
  private toolsListResult(): { tools: McpListedTool[] } {
    return { tools: this.o.tools().map(listedTool) };
  }

  /** The answer to one JSON-RPC message: a response for a request (id present), `{}` for a notification or a response. */
  async handle(message: unknown): Promise<Record<string, unknown>> {
    if (!isObj(message) || typeof message.method !== 'string') return {};
    const id = message.id;
    if (id === undefined || id === null) {
      if (message.method === 'notifications/initialized') this.initialized = true;
      if (message.method === 'notifications/cancelled' && isObj(message.params)) {
        const requestId = message.params.requestId;
        if (typeof requestId === 'string' || typeof requestId === 'number') this.inflight.get(requestId)?.abort();
      }
      return {};
    }
    const params = isObj(message.params) ? message.params : {};
    const ok = (result: Record<string, unknown>) => ({ jsonrpc: '2.0', id, result });
    const fail = (code: number, text: string) => ({ jsonrpc: '2.0', id, error: { code, message: text } });
    switch (message.method) {
      case 'initialize': {
        this.initialized = false;
        const asked = typeof params.protocolVersion === 'string' ? params.protocolVersion : '';
        const protocolVersion = (MCP_PROTOCOL_VERSIONS as readonly string[]).includes(asked) ? asked : MCP_PROTOCOL_VERSIONS[1];
        return ok(this.initializeResult(protocolVersion));
      }
      case 'ping':
        return ok({});
      case 'tools/list':
        return ok(this.toolsListResult());
      case 'tools/call': {
        const name = typeof params.name === 'string' ? params.name : '';
        if (!this.o.tools().some((t) => t.name === name)) return fail(-32602, `Unknown tool: ${name}`);
        const args = isObj(params.arguments) ? params.arguments : {};
        const toolUseId = isObj(params._meta) ? params._meta['claudecode/toolUseId'] : undefined;
        const controller = new AbortController();
        const key = typeof id === 'string' || typeof id === 'number' ? id : undefined;
        if (key !== undefined) this.inflight.set(key, controller);
        const meta: McpCallMeta = typeof toolUseId === 'string' && toolUseId ? { toolUseId, signal: controller.signal } : { signal: controller.signal };
        try {
          return ok({ ...(await this.o.call(name, args, meta)) });
        } catch (e) {
          return ok({ content: [{ type: 'text', text: e instanceof Error ? e.message : String(e) }], isError: true });
        } finally {
          if (key !== undefined && this.inflight.get(key) === controller) this.inflight.delete(key);
        }
      }
      default:
        return fail(-32601, `Method not found: ${message.method}`);
    }
  }

  get isInitialized(): boolean {
    return this.initialized;
  }

  /** Aborts every call in flight (the process is gone): their results would have nowhere to go. */
  abortAll(): void {
    for (const c of this.inflight.values()) c.abort();
    this.inflight.clear();
  }
}
