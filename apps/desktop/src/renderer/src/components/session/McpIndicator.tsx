import { ChevronDown, Plug } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { Account, McpServerInfo, McpServerStatus } from '@shared/models';
import { api } from '../../lib/api';
import { cn } from '../../lib/cn';
import { Popover, PopoverContent, PopoverTrigger } from '../ui/Popover';
import { Spinner } from '../ui/Spinner';

export interface McpIndicatorProps {
  account?: Account;
  cwd?: string;
  /** Live status from the running process (system/init.mcp_servers); when absent the account's configured servers are fetched. */
  liveServers?: McpServerInfo[];
}

const STATUS: Record<McpServerStatus | 'unknown', { label: string; dot: string }> = {
  connected: { label: 'Connected', dot: 'bg-success' },
  failed: { label: 'Failed', dot: 'bg-error' },
  'needs-auth': { label: 'Needs sign-in', dot: 'bg-warning' },
  pending: { label: 'Connecting', dot: 'bg-text-3 animate-shimmer' },
  disabled: { label: 'Disabled', dot: 'bg-text-4' },
  unknown: { label: 'Not started', dot: 'bg-text-4' },
};

const SOURCE: Record<McpServerInfo['source'], string> = {
  user: 'user config', project: '.mcp.json', local: 'local config', plugin: 'plugin', 'claude.ai': 'claude.ai', unknown: '',
};

/** Loads the account's configured MCP servers for the session cwd when there is no live status. */
function useConfiguredServers(accountId: string | undefined, cwd: string | undefined, skip: boolean) {
  const [state, setState] = useState<{ key: string; servers?: McpServerInfo[]; error?: boolean }>({ key: '' });
  const key = `${accountId ?? ''}\u0000${cwd ?? ''}`;
  useEffect(() => {
    if (skip || !accountId) return;
    let cancelled = false;
    setState({ key });
    api.accounts.mcpServers(accountId, cwd).then(
      (servers) => !cancelled && setState({ key, servers }),
      () => !cancelled && setState({ key, error: true }),
    );
    return () => {
      cancelled = true;
    };
  }, [key, accountId, cwd, skip]);
  return state.key === key ? state : { key };
}

/** Toolbar MCP indicator (DESIGN §5): "3 MCP servers · from claude-work ⌄" with a popover of servers and their status. */
export function McpIndicator({ account, cwd, liveServers }: McpIndicatorProps) {
  const configured = useConfiguredServers(account?.id, cwd, !!liveServers);
  const servers = liveServers ?? configured.servers;
  const loading = !liveServers && !configured.servers && !configured.error && !!account;
  const count = servers?.length ?? 0;
  const label = loading ? 'MCP servers' : `${count} MCP ${count === 1 ? 'server' : 'servers'}`;

  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={`${label}${account ? ` from ${account.alias}` : ''}`}
          data-testid="mcp-indicator"
          className="inline-flex h-[26px] min-w-0 shrink items-center gap-1.5 rounded-[7px] border border-border px-2 transition-colors duration-150 hover:bg-surface-2 data-[state=open]:bg-surface-2"
        >
          <Plug size={12} aria-hidden className="shrink-0 text-text-3" />
          {/* In a narrow session toolbar (a small window with the right panel open) only the count shows, beside the plug: with seven tabs
              and the browser chip the words no longer fit, and the button's label still says them. */}
          <span className="shrink-0 text-[11px] leading-none text-[color-mix(in_srgb,var(--mux-text-2)_90%,var(--mux-text-3))] @max-[700px]/tabs:hidden">{label}</span>
          {!loading && (
            <span aria-hidden className="hidden shrink-0 font-mono text-[11px] leading-none text-[color-mix(in_srgb,var(--mux-text-2)_90%,var(--mux-text-3))] tabular @max-[700px]/tabs:inline">
              {count}
            </span>
          )}
          {account && <span className="min-w-0 truncate text-[10.5px] leading-none text-text-4 max-[1180px]:hidden">from {account.alias}</span>}
          <ChevronDown size={11} aria-hidden className="shrink-0 text-text-4" />
        </button>
      </PopoverTrigger>
      <PopoverContent width="sm" align="end" className="w-[300px]">
        <div className="flex items-baseline gap-2 border-b border-border px-3.5 py-2.5">
          <span className="text-[13px] font-semibold text-text">MCP servers</span>
          {account && <span className="min-w-0 truncate text-[11.5px] text-text-3">from <span className="font-mono">{account.alias}</span></span>}
        </div>
        <div className="max-h-[320px] overflow-y-auto p-1.5">
          {loading ? (
            <div className="flex items-center gap-2 px-2 py-3 text-[12px] text-text-3"><Spinner size={12} />Loading servers…</div>
          ) : configured.error && !liveServers ? (
            <div className="px-2 py-3 text-[12px] text-error-text">Couldn't read the MCP configuration.</div>
          ) : count === 0 ? (
            <div className="px-2 py-3 text-[12px] text-text-3">No MCP servers on {account?.alias ?? 'this account'}.</div>
          ) : (
            <ul className="flex flex-col">
              {servers!.map((s) => {
                const st = STATUS[s.status ?? 'unknown'];
                return (
                  <li key={s.name} className="flex h-8 min-w-0 items-center gap-2.5 rounded-[7px] px-2 hover:bg-surface-hover">
                    <span aria-hidden className={cn('size-[7px] shrink-0 rounded-full', st.dot)} />
                    <span className="min-w-0 flex-1 truncate font-mono text-[12px] text-text">{s.name}</span>
                    {SOURCE[s.source] && <span className="shrink-0 text-[10.5px] text-text-4">{SOURCE[s.source]}</span>}
                    <span className="w-[76px] shrink-0 text-right text-[11px] text-text-3">{st.label}</span>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
        <div className="border-t border-border bg-elevated-footer px-3.5 py-2 text-[11px] leading-snug text-text-3">
          MCP servers come from the session account. Switching accounts changes them.
        </div>
      </PopoverContent>
    </Popover>
  );
}
