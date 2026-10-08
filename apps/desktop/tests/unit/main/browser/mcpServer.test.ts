// McpServerSession (ARCHITECTURE §5.19, TF 5.14): the JSON-RPC side of an in-process MCP server. The manifest initialize carries (the very
// answers the handshake and tools/list give, at the version the CLI asks), the handshake (a known protocol version echoed, anything else
// answered with the fallback; every initialize starts over), ping, tools/list, tools/call (a thrown error is an isError result the model
// reads, an unknown tool is -32602; the CLI's tool_use id from _meta reaches the call), unknown methods (-32601, the 2026-07-28 revision's
// server/discover too), and messages that need no answer (notifications, responses, anything that is not a request object) answered with {}.
// The tools' flags (alwaysLoad, searchHint) go out as `_meta` in tools/list and the manifest alike, and MuxCode's own two servers send only
// their entry points up front: the browser's navigate and snapshot, computer control's list_apps, request_access and screenshot.
import { describe, expect, it } from 'vitest';
import { browserToolList } from '../../../../src/main/browser/browserTools';
import {
  MCP_MANIFEST_PROTOCOL_VERSION, MCP_PROTOCOL_VERSIONS, MCP_TOOL_META, McpServerSession, listedTool, type McpCallMeta, type McpListedTool, type McpTool,
  type McpToolResult,
} from '../../../../src/main/browser/mcpServer';
import { computerToolList } from '../../../../src/main/computer/computerTools';

const TOOLS: McpTool[] = [
  { name: 'navigate', description: 'Open a URL in the current tab.', inputSchema: { type: 'object', properties: { url: { type: 'string' } }, required: ['url'] } },
  { name: 'snapshot', description: 'Read the page.', inputSchema: { type: 'object', properties: {} }, annotations: { readOnlyHint: true } },
];

function server(o: { instructions?: string; tools?: () => McpTool[]; call?: (name: string, args: Record<string, unknown>) => Promise<McpToolResult> } = {}) {
  const calls: { name: string; args: Record<string, unknown> }[] = [];
  const metas: McpCallMeta[] = [];
  const session = new McpServerSession({
    name: 'muxcode-browser',
    version: '1.4.0',
    ...('instructions' in o ? { instructions: o.instructions } : { instructions: 'Use these tools to drive the Harbor tools Chrome profile.' }),
    tools: o.tools ?? (() => TOOLS),
    call: async (name, args, meta) => {
      calls.push({ name, args });
      metas.push(meta);
      return o.call ? o.call(name, args) : { content: [{ type: 'text', text: `ran ${name}` }] };
    },
  });
  return { session, calls, metas };
}

const request = (id: unknown, method: string, params?: unknown) => ({ jsonrpc: '2.0', id, method, ...(params === undefined ? {} : { params }) });

describe('McpServerSession: initialize', () => {
  it('echoes a protocol version it speaks, with capabilities, serverInfo and instructions', async () => {
    const { session } = server();
    expect(await session.handle(request(0, 'initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'claude-code', version: '2.1.273' } })))
      .toStrictEqual({
        jsonrpc: '2.0', id: 0,
        result: {
          protocolVersion: '2025-11-25',
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: 'muxcode-browser', version: '1.4.0' },
          instructions: 'Use these tools to drive the Harbor tools Chrome profile.',
        },
      });
    for (const v of MCP_PROTOCOL_VERSIONS) {
      const res = await session.handle(request(1, 'initialize', { protocolVersion: v }));
      expect((res.result as { protocolVersion: string }).protocolVersion).toBe(v);
    }
    expect(MCP_PROTOCOL_VERSIONS).toEqual(['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05']);
  });

  it('answers an unknown, missing or malformed protocol version with 2025-06-18', async () => {
    const { session } = server();
    const asked = async (params: unknown) =>
      ((await session.handle(request(1, 'initialize', params))).result as { protocolVersion: string }).protocolVersion;
    expect(await asked({ protocolVersion: '2099-01-01' })).toBe('2025-06-18');
    expect(await asked({ protocolVersion: '2025-11-25 ' })).toBe('2025-06-18');
    expect(await asked({ protocolVersion: 20251125 })).toBe('2025-06-18');
    expect(await asked({ protocolVersion: ['2025-11-25'] })).toBe('2025-06-18');
    expect(await asked({})).toBe('2025-06-18');
    expect(await asked(undefined)).toBe('2025-06-18');
    expect(await asked(null)).toBe('2025-06-18');
    expect(await asked(['2025-11-25'])).toBe('2025-06-18');
    expect(await asked('2025-11-25')).toBe('2025-06-18');
  });

  it('leaves instructions out when the server has none', async () => {
    for (const instructions of [undefined, '']) {
      const { session } = server({ instructions });
      const res = await session.handle(request(1, 'initialize', { protocolVersion: '2025-11-25' }));
      expect(res.result).not.toHaveProperty('instructions');
    }
  });

  it('is initialized only after notifications/initialized, and every initialize starts over', async () => {
    const { session } = server();
    expect(session.isInitialized).toBe(false);
    await session.handle(request(1, 'initialize', { protocolVersion: '2025-11-25' }));
    expect(session.isInitialized).toBe(false);

    expect(await session.handle({ jsonrpc: '2.0', method: 'notifications/initialized' })).toStrictEqual({});
    expect(session.isInitialized).toBe(true);

    await session.handle(request(2, 'initialize', { protocolVersion: '2025-11-25' }));
    expect(session.isInitialized).toBe(false);
    // A null id is a notification too.
    expect(await session.handle({ jsonrpc: '2.0', id: null, method: 'notifications/initialized' })).toStrictEqual({});
    expect(session.isInitialized).toBe(true);
  });

  it('does not treat notifications/initialized sent as a request (with an id) as the handshake', async () => {
    const { session } = server();
    expect(await session.handle(request(7, 'notifications/initialized'))).toStrictEqual({
      jsonrpc: '2.0', id: 7, error: { code: -32601, message: 'Method not found: notifications/initialized' },
    });
    expect(session.isInitialized).toBe(false);
  });
});

describe('McpServerSession: the manifest (TF 5.14)', () => {
  it("is captured at 2025-11-25, the version the pinned CLI's client asks: any other makes 2.1.292 handshake live", () => {
    expect(MCP_MANIFEST_PROTOCOL_VERSION).toBe('2025-11-25');
    expect(MCP_PROTOCOL_VERSIONS).toContain(MCP_MANIFEST_PROTOCOL_VERSION);
  });

  it('carries the very answers the handshake and tools/list give, and marks the session as having sent it', async () => {
    for (const instructions of ['Use these tools to drive the Harbor tools Chrome profile.', undefined]) {
      const { session } = server({ instructions });
      expect(session.manifestSent).toBe(false);
      const manifest = session.manifest();
      expect(session.manifestSent).toBe(true);
      const init = await session.handle(request(0, 'initialize', { protocolVersion: MCP_MANIFEST_PROTOCOL_VERSION, capabilities: {} }));
      const list = await session.handle(request(1, 'tools/list'));
      expect(manifest).toStrictEqual({ initializeResult: init.result, toolsListResult: list.result });
      expect(manifest.toolsListResult.tools).toStrictEqual(TOOLS);
    }
  });

  it('lists the tools as they are when it is taken', () => {
    let tools = TOOLS;
    const { session } = server({ tools: () => tools });
    tools = [TOOLS[0]!];
    expect(session.manifest().toolsListResult).toStrictEqual({ tools: [TOOLS[0]] });
  });
});

describe("McpServerSession: the tools' flags as _meta (TF 5.14)", () => {
  const FLAGGED: McpTool[] = [
    { ...TOOLS[0]!, alwaysLoad: true },
    { ...TOOLS[1]!, searchHint: 'read the text of a web page' },
    { name: 'tabs', description: 'List the tabs.', inputSchema: { type: 'object' }, alwaysLoad: false, searchHint: '' },
  ];

  it('listedTool sends alwaysLoad and searchHint as _meta, never as fields, and no _meta without either', () => {
    expect(MCP_TOOL_META).toEqual({ alwaysLoad: 'anthropic/alwaysLoad', searchHint: 'anthropic/searchHint' });
    expect(FLAGGED.map(listedTool)).toStrictEqual([
      { name: 'navigate', description: 'Open a URL in the current tab.', inputSchema: TOOLS[0]!.inputSchema, _meta: { 'anthropic/alwaysLoad': true } },
      { name: 'snapshot', description: 'Read the page.', inputSchema: { type: 'object', properties: {} }, annotations: { readOnlyHint: true },
        _meta: { 'anthropic/searchHint': 'read the text of a web page' } },
      // alwaysLoad: false is never sent (on a server-wide alwaysLoad it would defer the tool), nor an empty hint.
      { name: 'tabs', description: 'List the tabs.', inputSchema: { type: 'object' } },
    ]);
    expect(listedTool({ ...TOOLS[0]!, alwaysLoad: true, searchHint: 'open a web page' })._meta)
      .toStrictEqual({ 'anthropic/alwaysLoad': true, 'anthropic/searchHint': 'open a web page' });
    expect(TOOLS.map(listedTool)).toStrictEqual(TOOLS);
  });

  it('tools/list and the manifest carry the same _meta: the manifest is still exactly the handshake', async () => {
    const { session } = server({ tools: () => FLAGGED });
    const manifest = session.manifest();
    const init = await session.handle(request(0, 'initialize', { protocolVersion: MCP_MANIFEST_PROTOCOL_VERSION, capabilities: {} }));
    const list = await session.handle(request(1, 'tools/list'));
    expect(manifest).toStrictEqual({ initializeResult: init.result, toolsListResult: list.result });
    expect((list.result as { tools: McpListedTool[] }).tools.map((t) => t._meta)).toStrictEqual([
      { 'anthropic/alwaysLoad': true }, { 'anthropic/searchHint': 'read the text of a web page' }, undefined,
    ]);
    for (const tool of manifest.toolsListResult.tools) {
      expect(tool).not.toHaveProperty('alwaysLoad');
      expect(tool).not.toHaveProperty('searchHint');
    }
  });
});

describe("MuxCode's own servers: which tools the model gets up front (TF 5.14)", () => {
  const SERVERS = [
    { name: 'muxcode-browser', tools: browserToolList, upFront: ['navigate', 'snapshot'] },
    { name: 'muxcode-computer', tools: computerToolList, upFront: ['list_apps', 'request_access', 'screenshot'] },
  ];
  const listOf = async (tools: () => McpTool[]) => {
    const session = new McpServerSession({ name: 'muxcode-test', version: '1', tools, call: async () => ({ content: [] }) });
    const manifest = session.manifest();
    const init = await session.handle(request(0, 'initialize', { protocolVersion: MCP_MANIFEST_PROTOCOL_VERSION, capabilities: {} }));
    const list = await session.handle(request(1, 'tools/list'));
    expect(manifest).toStrictEqual({ initializeResult: init.result, toolsListResult: list.result });
    return (list.result as { tools: McpListedTool[] }).tools;
  };

  it('sends only the entry points with anthropic/alwaysLoad, every other tool with a searchHint, in the manifest and tools/list alike', async () => {
    for (const { name, tools, upFront } of SERVERS) {
      const listed = await listOf(tools);
      expect(listed.filter((t) => t._meta?.['anthropic/alwaysLoad']).map((t) => t.name), name).toEqual(upFront);
      for (const t of listed) {
        if (upFront.includes(t.name)) expect(t._meta, `${name} ${t.name}`).toStrictEqual({ 'anthropic/alwaysLoad': true });
        else expect(Object.keys(t._meta ?? {}), `${name} ${t.name}`).toEqual(['anthropic/searchHint']);
      }
    }
  });

  it('every searchHint is a short phrase of its own: one line, words the full name and description lack', async () => {
    for (const { name, tools } of SERVERS) {
      const hints = (await listOf(tools)).flatMap((t) => (t._meta?.['anthropic/searchHint'] ? [[t, t._meta['anthropic/searchHint']] as const] : []));
      expect(new Set(hints.map(([, h]) => h)).size, name).toBe(hints.length);
      const addsNothing: string[] = [];
      for (const [t, hint] of hints) {
        expect(hint, `${name} ${t.name}`).toMatch(/^[^\s].{8,78}[^\s.]$/);
        expect(hint).not.toMatch(/\n/);
        // It adds a word to search on, matched as 2.1.292's ToolSearch matches (TF 5.14): a word inside the server's or the tool's name
        // (any substring of "muxcode-browser" or "open_tab" for mcp__muxcode-browser__open_tab) or a whole word of the description
        // already finds the tool, so the hint must hold another.
        const names = [name, t.name].map((n) => n.toLowerCase());
        const description = t.description.toLowerCase();
        const added = hint.toLowerCase().split(/[^a-z]+/)
          .filter((w) => w.length > 3 && !names.some((n) => n.includes(w)) && !new RegExp(`\\b${w}\\b`).test(description));
        if (!added.length) addsNothing.push(t.name);
      }
      expect(addsNothing, name).toEqual([]);
    }
  });

  /**
   * Each tool sent up front costs every turn of every session that declares its server. The five come to 1,852 characters of description
   * and schema (about 460 tokens; 2,240 characters as the CLI sends them, names included), out of about 12,000 for all 28 tools.
   */
  it('keeps what goes up front small', () => {
    const cost = (t: McpTool) => t.description.length + JSON.stringify(t.inputSchema).length;
    const upFront = [...browserToolList(), ...computerToolList()].filter((t) => t.alwaysLoad);
    expect(upFront.map((t) => t.name)).toEqual(['navigate', 'snapshot', 'list_apps', 'request_access', 'screenshot']);
    expect(upFront.reduce((sum, t) => sum + cost(t), 0)).toBeLessThanOrEqual(2_400);
  });
});

describe('McpServerSession: messages that need no answer', () => {
  it('answers other notifications with {} and changes nothing', async () => {
    const { session, calls } = server();
    expect(await session.handle({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 3 } })).toStrictEqual({});
    expect(await session.handle({ jsonrpc: '2.0', method: 'tools/call', params: { name: 'navigate', arguments: { url: 'https://example.com' } } })).toStrictEqual({});
    expect(await session.handle({ jsonrpc: '2.0', method: 'initialize' })).toStrictEqual({});
    expect(calls).toEqual([]);
    expect(session.isInitialized).toBe(false);
  });

  it('answers a JSON-RPC response (result or error, no method) with {}', async () => {
    const { session } = server();
    expect(await session.handle({ jsonrpc: '2.0', id: 1, result: {} })).toStrictEqual({});
    expect(await session.handle({ jsonrpc: '2.0', id: 'abc', error: { code: -32000, message: 'no' } })).toStrictEqual({});
  });

  it('answers anything that is not a request object with {}', async () => {
    const { session, calls } = server();
    for (const message of [undefined, null, 0, 42, '', 'ping', true, [], [request(1, 'ping')], () => undefined, { id: 1 }, { id: 1, method: 42 }, { id: 1, method: null }, { id: 1, method: { name: 'ping' } }]) {
      expect(await session.handle(message)).toStrictEqual({});
    }
    expect(calls).toEqual([]);
  });
});

describe('McpServerSession: requests', () => {
  it('ping answers an empty result', async () => {
    const { session } = server();
    expect(await session.handle(request(5, 'ping'))).toStrictEqual({ jsonrpc: '2.0', id: 5, result: {} });
  });

  it('tools/list returns the current tools each time it is asked', async () => {
    let tools = TOOLS;
    const { session } = server({ tools: () => tools });
    expect(await session.handle(request(1, 'tools/list'))).toStrictEqual({ jsonrpc: '2.0', id: 1, result: { tools: TOOLS } });
    tools = [TOOLS[1]!];
    expect(await session.handle(request(2, 'tools/list', { cursor: 'x' }))).toStrictEqual({ jsonrpc: '2.0', id: 2, result: { tools: [TOOLS[1]] } });
  });

  it('tools/call runs the tool with its arguments and returns its result (text and image content)', async () => {
    const result: McpToolResult = {
      content: [{ type: 'text', text: 'Took a screenshot of calendar.example.com' }, { type: 'image', data: 'iVBORw0KGgo=', mimeType: 'image/png' }],
    };
    const { session, calls } = server({ call: async () => result });
    expect(await session.handle(request(9, 'tools/call', { name: 'navigate', arguments: { url: 'https://calendar.example.com', extra: [1, 2] } })))
      .toStrictEqual({ jsonrpc: '2.0', id: 9, result });
    expect(calls).toEqual([{ name: 'navigate', args: { url: 'https://calendar.example.com', extra: [1, 2] } }]);
  });

  it("tools/call passes the CLI's tool_use id from _meta (claudecode/toolUseId), and none when it is missing or not a string", async () => {
    const { session, calls, metas } = server();
    await session.handle(request(3, 'tools/call', { name: 'snapshot', arguments: {}, _meta: { 'claudecode/toolUseId': 'toolu_harbor_01', progressToken: 3 } }));
    expect(calls).toEqual([{ name: 'snapshot', args: {} }]);
    for (const _meta of [undefined, null, 'toolu_harbor_01', ['toolu_harbor_01'], {}, { toolUseId: 'toolu_harbor_01' }, { 'claudecode/toolUseId': 42 }, { 'claudecode/toolUseId': '' }]) {
      await session.handle(request(4, 'tools/call', { name: 'snapshot', ...(_meta === undefined ? {} : { _meta }) }));
    }
    expect(metas.map(({ signal: _signal, ...rest }) => rest)).toStrictEqual([{ toolUseId: 'toolu_harbor_01' }, {}, {}, {}, {}, {}, {}, {}, {}]);
    expect(metas.every((m) => m.signal instanceof AbortSignal && !m.signal.aborted)).toBe(true);
  });

  it('notifications/cancelled aborts the call it names and no other (ARCHITECTURE §5.21: a waiting computer card goes away)', async () => {
    const signals = new Map<string, AbortSignal>();
    const release = new Map<string, () => void>();
    const session = new McpServerSession({
      name: 'muxcode-computer', version: '1', tools: () => [{ name: 'request_access', description: '', inputSchema: {} }],
      call: (_name, args, meta) => new Promise((resolve) => {
        const key = String(args.key);
        signals.set(key, meta.signal);
        release.set(key, () => resolve({ content: [{ type: 'text', text: key }] }));
        meta.signal.addEventListener('abort', () => resolve({ content: [{ type: 'text', text: `${key} cancelled` }], isError: true }));
      }),
    });
    const first = session.handle(request(21, 'tools/call', { name: 'request_access', arguments: { key: 'a' } }));
    const second = session.handle(request(22, 'tools/call', { name: 'request_access', arguments: { key: 'b' } }));
    await new Promise((r) => setTimeout(r, 0));
    expect(await session.handle({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 21, reason: 'The user interrupted' } })).toEqual({});
    expect(signals.get('a')!.aborted).toBe(true);
    expect(signals.get('b')!.aborted).toBe(false);
    expect(await first).toMatchObject({ id: 21, result: { isError: true } });
    // An id nobody is waiting on, or a malformed notification, changes nothing.
    await session.handle({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 99 } });
    await session.handle({ jsonrpc: '2.0', method: 'notifications/cancelled', params: 'nonsense' });
    expect(signals.get('b')!.aborted).toBe(false);
    release.get('b')!();
    expect(await second).toMatchObject({ id: 22, result: { content: [{ type: 'text', text: 'b' }] } });
    // abortAll (the process exited) aborts whatever is left.
    const third = session.handle(request(23, 'tools/call', { name: 'request_access', arguments: { key: 'c' } }));
    await new Promise((r) => setTimeout(r, 0));
    session.abortAll();
    expect(signals.get('c')!.aborted).toBe(true);
    await third;
  });

  it('tools/call passes {} when arguments are missing or not an object', async () => {
    const { session, calls } = server();
    for (const args of [undefined, null, 'https://example.com', 42, true, ['https://example.com']]) {
      const res = await session.handle(request(1, 'tools/call', { name: 'snapshot', ...(args === undefined ? {} : { arguments: args }) }));
      expect(res).toStrictEqual({ jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: 'ran snapshot' }] } });
    }
    expect(calls.map((c) => c.args)).toEqual([{}, {}, {}, {}, {}, {}]);
  });

  it('tools/call turns a thrown error into an isError result, never a JSON-RPC error', async () => {
    const thrown: unknown[] = [new Error('Navigation timed out after 30000ms'), 'plain string', 42, undefined];
    let i = 0;
    const { session } = server({ call: async () => { throw thrown[i++]; } });
    const texts: string[] = [];
    for (const _ of thrown) {
      const res = await session.handle(request('call-1', 'tools/call', { name: 'navigate', arguments: { url: 'https://example.com' } }));
      expect(res).not.toHaveProperty('error');
      expect(res).toMatchObject({ jsonrpc: '2.0', id: 'call-1', result: { isError: true } });
      const content = (res.result as McpToolResult).content;
      expect(content).toHaveLength(1);
      expect(content[0]!.type).toBe('text');
      texts.push((content[0] as { text: string }).text);
    }
    expect(texts).toEqual(['Navigation timed out after 30000ms', 'plain string', '42', 'undefined']);
  });

  it('tools/call for an unknown or missing tool name is -32602 and runs nothing', async () => {
    const { session, calls } = server();
    expect(await session.handle(request(3, 'tools/call', { name: 'delete_everything', arguments: {} }))).toStrictEqual({
      jsonrpc: '2.0', id: 3, error: { code: -32602, message: 'Unknown tool: delete_everything' },
    });
    for (const params of [{}, { name: 42 }, { name: ['navigate'] }, { name: 'Navigate' }, { name: ' navigate' }, { name: '__proto__' }, { name: 'toString' }, undefined, 'navigate']) {
      const res = await session.handle(request(4, 'tools/call', params));
      expect(res).toMatchObject({ jsonrpc: '2.0', id: 4, error: { code: -32602 } });
      expect(res).not.toHaveProperty('result');
    }
    expect(calls).toEqual([]);
  });

  it('an unknown method is -32601', async () => {
    const { session } = server();
    // server/discover is the 2026-07-28 revision's probe (TF 5.14): -32601 says this server speaks only the 2025-era handshake.
    for (const method of ['resources/list', 'prompts/get', 'server/discover', '', 'tools/List', '__proto__', 'constructor']) {
      expect(await session.handle(request(11, method))).toStrictEqual({
        jsonrpc: '2.0', id: 11, error: { code: -32601, message: `Method not found: ${method}` },
      });
    }
  });

  it('echoes the request id exactly: numbers (including 0 and negatives) and strings (including empty)', async () => {
    const { session } = server();
    for (const id of [0, 1, -1, 2 ** 53 - 1, 1.5, 'abc', '', '42', 'a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d']) {
      expect((await session.handle(request(id, 'ping'))).id).toBe(id);
      expect((await session.handle(request(id, 'tools/list'))).id).toBe(id);
      expect((await session.handle(request(id, 'tools/call', { name: 'nope' }))).id).toBe(id);
      expect((await session.handle(request(id, 'nope'))).id).toBe(id);
      expect((await session.handle(request(id, 'initialize', {}))).id).toBe(id);
    }
  });

  it('answers tools requests before the handshake finishes (the CLI decides when to call)', async () => {
    const { session, calls } = server();
    expect(await session.handle(request(1, 'tools/call', { name: 'snapshot' }))).toMatchObject({ result: { content: [{ type: 'text', text: 'ran snapshot' }] } });
    expect(calls).toHaveLength(1);
    expect(session.isInitialized).toBe(false);
  });
});
