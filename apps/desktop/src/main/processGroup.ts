// Process groups of the processes MuxCode starts (docs/ARCHITECTURE.md §5.4, §5.9). The claude CLI starts MCP servers as its children;
// killing the CLI alone with SIGKILL leaves them running. So the CLI runs as the leader of its own process group (ClaudeProcess spawns
// it `detached`, i.e. setsid) and ptys lead their own session and group (node-pty uses setsid), and a SIGKILL escalation goes to the
// whole group: kill(-pid). The CLI's Bash tool commands each lead a group of their own, out of reach of kill(-pid): only the CLI's
// SIGTERM handling stops them (TF 5.4 Exit).

/**
 * Sends `signal` to the process group whose id is `pid` (the group leader's pid). Returns false, sending nothing, for an unusable pid
 * (not a positive integer above 1, or this process) or when no such group exists (ESRCH) or it is not ours (EPERM).
 */
export function killProcessGroup(pid: number | undefined, signal: NodeJS.Signals): boolean {
  if (typeof pid !== 'number' || !Number.isInteger(pid) || pid <= 1 || pid === process.pid) return false;
  try {
    process.kill(-pid, signal);
    return true;
  } catch {
    return false;
  }
}
