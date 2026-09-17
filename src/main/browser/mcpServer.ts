// MuxCode's in-process MCP servers (TF 5.14): Claude Code 2.1.273 sends a server declared in `initialize.sdkMcpServers` its JSON-RPC messages
// inside `mcp_message` control requests, and the host answers each with `{ mcp_response }`. This is the JSON-RPC side for one process: the
// handshake (every `initialize` starts over), tools/list and tools/call. A failing tool is an `isError` result the model reads, never a
// JSON-RPC error.

export interface McpTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations?: { title?: string; readOnlyHint?: boolean; destructiveHint?: boolean; openWorldHint?: boolean };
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

/** What a tools/call carries besides its arguments: Claude Code 2.1.273 puts the tool_use id in `_meta["claudecode/toolUseId"]` (TF 5.14). */
export interface McpCallMeta { toolUseId?: string }

/** Protocol versions MuxCode's servers speak; the client's is echoed when known (2.1.273 asks for 2025-11-25). */
export const MCP_PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'] as const;

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

export class McpServerSession {
  private initialized = false;

  constructor(private readonly o: McpServerOptions) {}

  /** The answer to one JSON-RPC message: a response for a request (id present), `{}` for a notification or a response. */
  async handle(message: unknown): Promise<Record<string, unknown>> {
    if (!isObj(message) || typeof message.method !== 'string') return {};
    const id = message.id;
    if (id === undefined || id === null) {
      if (message.method === 'notifications/initialized') this.initialized = true;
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
        return ok({
          protocolVersion,
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: this.o.name, version: this.o.version },
          ...(this.o.instructions ? { instructions: this.o.instructions } : {}),
        });
      }
      case 'ping':
        return ok({});
      case 'tools/list':
        return ok({ tools: this.o.tools() });
      case 'tools/call': {
        const name = typeof params.name === 'string' ? params.name : '';
        if (!this.o.tools().some((t) => t.name === name)) return fail(-32602, `Unknown tool: ${name}`);
        const args = isObj(params.arguments) ? params.arguments : {};
        const toolUseId = isObj(params._meta) ? params._meta['claudecode/toolUseId'] : undefined;
        const meta: McpCallMeta = typeof toolUseId === 'string' && toolUseId ? { toolUseId } : {};
        try {
          return ok({ ...(await this.o.call(name, args, meta)) });
        } catch (e) {
          return ok({ content: [{ type: 'text', text: e instanceof Error ? e.message : String(e) }], isError: true });
        }
      }
      default:
        return fail(-32601, `Method not found: ${message.method}`);
    }
  }

  get isInitialized(): boolean {
    return this.initialized;
  }
}
