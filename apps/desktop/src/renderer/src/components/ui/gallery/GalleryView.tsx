// #/gallery: every primitive and state, for visual QA against DESIGN §2–§4. Placeholder data only.

import {
  Bell, FolderOpen, FolderPlus, GitBranch, Plus, RefreshCw, Search, Settings, SquareTerminal, Star, Terminal, Trash2, UserPlus, UserRound, Users, Pencil,
  CircleAlert, Plug, ListFilter, FileSearch, GitCommitHorizontal, LogOut, CircleStop, Info, MessageSquareText, RotateCcw, Timer,
} from 'lucide-react';
import { useState, type ReactNode } from 'react';
import type { Account, AccountUsageState } from '@shared/models';
import { ACCOUNT_COLORS } from '@shared/accounts';
import { SplitPane } from '../../layout/ResizablePanes';
import { modelOptionName } from '../../../lib/models';
import { useAccountsStore } from '../../../state/accountsStore';
import { useAppStore } from '../../../state/appStore';
import { PANE_SIZES, readPaneSize } from '../../../state/uiStore';
import { useUsageStore } from '../../../state/usageStore';
import { AccountChip, AccountLabel, AccountMonogram, AccountTag, type MonogramSize } from '../Account';
import { Badge, StatusDot } from '../Badge';
import { Button } from '../Button';
import { CheckList, CheckRow, CheckStatusBadge } from '../CheckRow';
import { Chip } from '../Chip';
import { CodeBlock } from '../CodeBlock';
import { Checkbox, RadioCard, RadioCardGroup, SegmentedControl, Switch } from '../Controls';
import { Dialog, DialogContextChip, DialogSearchHeader, DialogSection } from '../Dialog';
import { DiffView } from '../DiffView';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '../DropdownMenu';
import { IconButton } from '../IconButton';
import { InputField, TextArea } from '../InputField';
import { Kbd, KeyHint, ShortcutHint } from '../Kbd';
import { Markdown } from '../Markdown';
import { NavRow } from '../NavRow';
import { Popover, PopoverBody, PopoverContent, PopoverFooter, PopoverHeader, PopoverTrigger } from '../Popover';
import { SectionLabel } from '../SectionLabel';
import { Select } from '../Select';
import { Spinner } from '../Spinner';
import { MenuNote, SplitButton } from '../SplitButton';
import { Banner, Card, CardHeader, ClaudeMark, Divider, EmptyState, ScrollArea, Skeleton } from '../Surfaces';
import { Tooltip } from '../Tooltip';
import { UsageMini } from '../UsageMini';

const FALLBACK_ACCOUNTS: Pick<Account, 'id' | 'alias' | 'monogram' | 'color'>[] = [
  { id: 'g-cl', alias: 'claude', monogram: 'CL', color: ACCOUNT_COLORS[0]! },
  { id: 'g-cw', alias: 'claude-work', monogram: 'CW', color: ACCOUNT_COLORS[1]! },
  { id: 'g-cc', alias: 'claude-client', monogram: 'CC', color: ACCOUNT_COLORS[2]! },
  { id: 'g-co', alias: 'claude-ops', monogram: 'CO', color: ACCOUNT_COLORS[3]! },
];

const SAMPLE_PATCH = `diff --git a/src/screens/CarerHome.tsx b/src/screens/CarerHome.tsx
--- a/src/screens/CarerHome.tsx
+++ b/src/screens/CarerHome.tsx
@@ -61,6 +61,7 @@ export function CarerHome({ carer }: Props) {
 export function CarerHome({ carer }: Props) {
-  <View style={styles.header}>
-    <Text style={styles.greeting}>Good morning</Text>
+  <View style={[styles.header, compact && styles.compact]}>
+    <Avatar size={40} source={carer.photo} />
+    <Text style={styles.greeting} numberOfLines={1}>
       {greeting}, {carer.firstName}
     </Text>
`;

const SAMPLE_MARKDOWN = `### Header layout
The header uses a **fixed height** with absolute positioning, so the avatar pushes the greeting over the shift card once the window drops below \`900px\`.

- Make it a flex row with a \`12px\` gap
- Let the greeting truncate

\`\`\`tsx
<View style={[styles.header, compact && styles.compact]}>
  <Avatar size={40} source={carer.photo} />
</View>
\`\`\`

| Window | Used |
|---|---|
| 5h | 12% |
| wk | 40% |

See the [layout guide](https://example.com/layout) or [a relative link](docs/layout.md).`;

function Section({ title, children, note }: { title: string; children: ReactNode; note?: string }) {
  return (
    <section className="flex flex-col gap-3 border-b border-border-soft py-6 first:pt-2" aria-labelledby={`g-${title}`}>
      <div className="flex items-baseline gap-3">
        <h2 id={`g-${title}`} className="type-section">{title}</h2>
        {note && <span className="text-[11.5px] text-text-3">{note}</span>}
      </div>
      {children}
    </section>
  );
}

function Row({ children, label }: { children: ReactNode; label?: string }) {
  return (
    <div className="flex flex-wrap items-center gap-3">
      {label && <span className="w-24 shrink-0 font-mono text-[11px] text-text-3">{label}</span>}
      {children}
    </div>
  );
}

const TOKENS = [
  'bg', 'surface', 'surface-2', 'surface-3', 'terminal', 'elevated', 'border', 'border-soft', 'border-strong',
  'text', 'text-2', 'text-3', 'text-4', 'primary', 'primary-soft', 'success', 'warning', 'error', 'purple', 'blue', 'diff-add', 'diff-del',
];

export function GalleryView() {
  const storeAccounts = useAccountsStore((s) => s.accounts);
  const usageStates = useUsageStore((s) => s.states);
  const pushNotice = useAppStore((s) => s.pushNotice);
  const toggleTheme = useAppStore((s) => s.toggleTheme);
  const theme = useAppStore((s) => s.theme);
  const accounts = storeAccounts.length ? storeAccounts : FALLBACK_ACCOUNTS;
  const [cl, cw, cc, co] = [accounts[0], accounts[1] ?? accounts[0], accounts[2] ?? accounts[0], accounts[3] ?? accounts[0]];
  const usageOf = (id?: string): AccountUsageState | undefined => (id ? usageStates[id] : undefined);

  const [text, setText] = useState('Availability calendar sync');
  const [selectValue, setSelectValue] = useState<string>(cl?.id ?? '');
  const [model, setModel] = useState('default');
  // Model names from the account's CLI initialize response (mock: the 2.1.273 lineup); nothing is hardcoded here.
  const modelOptions = ((cl as Account | undefined)?.models ?? []).map((m, i) => ({ value: m.value, label: modelOptionName(m), textValue: modelOptionName(m), description: m.description, disabled: i === 4 }));
  const [switchOn, setSwitchOn] = useState(true);
  const [checkA, setCheckA] = useState(true);
  const [checkB, setCheckB] = useState(false);
  const [mode, setMode] = useState('summary');
  const [scope, setScope] = useState<'session' | 'project' | 'all'>('session');
  const [dialogOpen, setDialogOpen] = useState(false);
  const [formOpen, setFormOpen] = useState(false);
  const [loading, setLoading] = useState(false);

  return (
    <ScrollArea className="flex-1">
      <div className="mx-auto flex max-w-[1080px] flex-col px-8 pb-16">
        <div className="flex items-center gap-3 pt-7 pb-2">
          <ClaudeMark size={24} />
          <h1 className="type-page-title flex-1">Component gallery</h1>
          <Button variant="secondary" size="sm" onClick={() => void toggleTheme()}>Theme: {theme}</Button>
        </div>

        <Section title="Tokens" note="DESIGN §2">
          <div className="grid grid-cols-[repeat(auto-fill,minmax(120px,1fr))] gap-2">
            {TOKENS.map((t) => (
              <div key={t} className="flex items-center gap-2 rounded-control border border-border bg-surface p-1.5">
                <span className="size-6 shrink-0 rounded-[5px] border border-border" style={{ backgroundColor: `var(--mux-${t})` }} />
                <span className="truncate font-mono text-[10.5px] text-text-2">{t}</span>
              </div>
            ))}
          </div>
          <Row label="accounts">
            {ACCOUNT_COLORS.map((c) => (
              <span key={c} className="flex items-center gap-1.5 font-mono text-[10.5px] text-text-3">
                <span className="size-4 rounded-[4px]" style={{ backgroundColor: c }} />
                {c}
              </span>
            ))}
          </Row>
        </Section>

        <Section title="Typography" note="Geist Sans / Geist Mono (DESIGN §3)">
          <div className="flex flex-col gap-2">
            <div className="type-display">Let's set up MuxCode</div>
            <div className="type-page-title">Good morning, Alex</div>
            <div className="type-session-title">Carer home layout pass</div>
            <div className="type-transcript max-w-[640px]">The header uses a fixed height with absolute positioning, so the avatar pushes the greeting over the shift card.</div>
            <div className="type-ui">UI default 13/500</div>
            <div className="type-secondary">alex@example.com · secondary 12/400</div>
            <div className="type-section">Connected accounts</div>
            <div className="type-meta">14 messages · 38k context · Saved locally</div>
            <div className="type-mono text-text-2">src/screens/CarerHome.tsx · feature/carer-home</div>
          </div>
        </Section>

        <Section title="Resizable panes" note="DESIGN §0 R2 · SplitPane + ResizeHandle">
          <ResizableDemo />
        </Section>

        <Section title="Buttons">
          <Row label="primary">
            <Button variant="primary" icon={Plus} shortcut="⌘N">New project</Button>
            <Button variant="primary" size="sm">Reconnect</Button>
            <Button variant="primary" size="lg" shortcut="↵">Continue</Button>
            <Button variant="primary" loading>Creating</Button>
            <Button variant="primary" disabled>Disabled</Button>
          </Row>
          <Row label="secondary">
            <Button variant="secondary" icon={GitCommitHorizontal}>Commit 9 files</Button>
            <Button variant="secondary" size="sm">Switch account</Button>
            <Button variant="secondary" size="lg">Review detected setup</Button>
            <Button variant="secondary" loading={loading} onClick={() => { setLoading(true); setTimeout(() => setLoading(false), 1500); }}>Click to load</Button>
          </Row>
          <Row label="ghost / danger">
            <Button variant="ghost">Cancel</Button>
            <Button variant="ghost" size="sm" icon={Settings}>Settings</Button>
            <Button variant="danger" icon={LogOut}>Disconnect</Button>
            <Button variant="danger" size="sm" icon={Trash2}>Remove</Button>
          </Row>
          <Row label="icon">
            <IconButton icon={ListFilter} label="Filter" size="sm" />
            <IconButton icon={RefreshCw} label="Refresh" size="sm" />
            <IconButton icon={Pencil} label="Rename alias" />
            <IconButton icon={RefreshCw} label="Reconnect" iconClassName="text-warning" />
            <IconButton icon={Star} label="Set default" active />
            <IconButton icon={Search} label="Search" variant="outline" shortcut="⌘F" />
            <IconButton icon={RefreshCw} label="Refreshing" loading />
            <IconButton icon={Bell} label="Disabled" disabled />
          </Row>
          <Row label="split">
            <SplitButton
              icon={RotateCcw}
              onClick={() => pushNotice({ level: 'info', message: 'Restart: run it in a terminal' })}
              menuLabel="More ways to restart"
              menu={
                <>
                  <DropdownMenuItem icon={SquareTerminal} shortcut="↵" description="Opens a terminal tab in ~/Projects/harbor with npm run dev typed in. Terminals have no time limit.">
                    Run it in a terminal
                  </DropdownMenuItem>
                  <DropdownMenuItem icon={MessageSquareText} description="Sends Claude a message to run it again in the background with a longer timeout. It stops again after 2 hours at most.">
                    Ask Claude to start it again
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <MenuNote>Restart on its own runs it in a terminal. Claude Code stops a background command after 30 minutes unless Claude sets a timeout, 2 hours at most.</MenuNote>
                </>
              }
            >
              Restart
            </SplitButton>
            <SplitButton size="sm" onClick={() => undefined} menuLabel="More" menu={<DropdownMenuItem>Other choice</DropdownMenuItem>}>Default action</SplitButton>
            <SplitButton disabled onClick={() => undefined} menuLabel="More" menu={null}>Disabled</SplitButton>
          </Row>
        </Section>

        <Section title="Badges, dots, shortcuts">
          <Row label="status">
            <Badge tone="success">Connected</Badge>
            <Badge tone="warning">Disconnected</Badge>
            <Badge tone="warning">Limited · resets 3:45 PM</Badge>
            <Badge tone="neutral">Available</Badge>
            <Badge tone="primary" dot>Current</Badge>
            <Badge tone="error">Failed</Badge>
          </Row>
          <Row label="soft / found">
            <Badge variant="soft" tone="primary">Recommended</Badge>
            <Badge variant="soft" tone="neutral">editable</Badge>
            <Badge variant="soft" tone="purple">3 MCP</Badge>
            <CheckRowBadges />
            <Badge variant="count">9</Badge>
          </Row>
          <Row label="dots">
            <StatusDot tone="success" label="Running" />
            <StatusDot tone="warning" label="Awaiting you" />
            <StatusDot tone="purple" label="Ready to review" />
            <StatusDot tone="neutral" label="Idle" />
            <StatusDot tone="success" size={8} pulse label="Running (pulse)" />
          </Row>
          <Row label="keys">
            <Kbd>⌘K</Kbd>
            <Kbd>⌘⇧A</Kbd>
            <Kbd>esc</Kbd>
            <ShortcutHint>⌘⇧N</ShortcutHint>
            <ShortcutHint variant="pill">⌘J</ShortcutHint>
            <KeyHint keys="↑↓" label="Navigate" />
            <KeyHint keys="↵" label="Select" />
            <KeyHint keys="esc" label="Close" />
          </Row>
        </Section>

        <Section title="Accounts">
          <Row label="monogram">
            {([16, 17, 20, 22, 26, 28, 30, 32] as MonogramSize[]).map((size) => <AccountMonogram key={size} account={cw} size={size} />)}
            <Divider orientation="vertical" />
            {[cl, cw, cc, co].map((a) => <AccountMonogram key={a?.id} account={a} size={28} />)}
            <Divider orientation="vertical" />
            {[cl, cw, cc, co].map((a) => <AccountMonogram key={`o-${a?.id}`} account={a} size={28} variant="outline" />)}
            <AccountMonogram account={cl} size={28} shape="circle" />
            <AccountMonogram size={28} />
          </Row>
          <Row label="chip">
            <AccountChip account={cw} />
            <AccountChip account={cl} showChevron={false} />
            <AccountChip account={null} />
            <AccountChip account={cw} variant="session" />
            <AccountChip account={cl} variant="session" />
          </Row>
          <Row label="label / tag">
            <AccountLabel account={cw} />
            <AccountLabel account={cl} mono={false} />
            <AccountTag account={cw} />
            <AccountTag account={cl} />
            <AccountTag account={cc} />
            <AccountTag account={co} />
          </Row>
          <Row label="usage">
            <UsageMini usage={usageOf(cl?.id)} />
            <UsageMini usage={usageOf(cw?.id)} />
            <UsageMini fiveHourPct={92} weekPct={64} />
            <UsageMini fiveHourPct={null} weekPct={null} />
            <UsageMini fiveHourPct={12} weekPct={40} bars={false} />
          </Row>
        </Section>

        <Section title="Chips, nav rows, section labels">
          <Row label="chip">
            <Chip kind="branch">feature/carer-home</Chip>
            <Chip kind="file" shape="rounded">CarerHome.tsx</Chip>
            <Chip icon={Plug} onClick={() => undefined}>3 MCP · linear · github</Chip>
            <Chip mono={false}>Carer home layout pass</Chip>
          </Row>
          <div className="grid grid-cols-[248px_1fr] gap-6">
            <div className="flex flex-col gap-0.5 rounded-card border border-border bg-surface p-2">
              <SectionLabel className="px-[7px]" action={<IconButton icon={Plus} label="New session in Harbor" size="xs" />}>Harbor</SectionLabel>
              <NavRow variant="session" selected leading={<StatusDot tone="success" />} label="Carer home layout pass" trailing={<AccountMonogram account={cw} size={17} decorative />} />
              <NavRow variant="session" leading={<GitBranch size={13} className="text-text-3" />} label="Routine editor work" trailing={<AccountMonogram account={cw} size={17} decorative />} />
              <NavRow variant="session" leading={<CircleAlert size={13} className="text-warning" />} label="Availability sync fix" trailing={<AccountMonogram account={cl} size={17} decorative />} />
              <NavRow variant="session" icon={Plus} label={<span className="text-[12px] font-normal text-text-3">New session</span>} trailing={<ShortcutHint>⌘⇧N</ShortcutHint>} />
              <Divider soft className="my-1.5" />
              <NavRow icon={Users} label="Accounts" trailing={<span className="font-mono text-[11px]">3</span>} />
              <NavRow icon={Settings} label="Settings" trailing={<ShortcutHint className="text-[11px]">⌘,</ShortcutHint>} />
              <NavRow icon={Terminal} label="Disabled row" disabled />
            </div>
            <div className="flex flex-col gap-3">
              <SectionLabel>Connected accounts</SectionLabel>
              <SectionLabel action={<span className="font-mono">~/Projects</span>}>Recent projects</SectionLabel>
              <SectionLabel action={<button type="button" className="hover:text-text">View all</button>}>Projects</SectionLabel>
            </div>
          </div>
        </Section>

        <Section title="Check rows" note="A AmE5L">
          <CheckList className="max-w-[680px]">
            <CheckRow icon={SquareTerminal} title="Claude Code" detail="Existing installation detected" meta="v2.1.284" status="found" />
            <CheckRow icon={UserRound} title="Existing Claude account" detail="default profile" meta="alex@example.com" status="found" />
            <CheckRow icon={UserRound} title="claude-ops" detail="found in ~/.claude-ops" meta="ops@example.com" status="needs_signin" />
            <CheckRow icon={GitBranch} title="Git" detail="Installation and global identity" status="loading" />
            <CheckRow icon={FolderOpen} title="Projects" detail="Recently used repositories" meta="0 in ~/Projects" status="missing" />
            <CheckRow icon={FileSearch} title="Shell environment" detail="Could not read ~/.zshrc" status="error" />
          </CheckList>
        </Section>

        <Section title="Inputs">
          <div className="grid max-w-[760px] grid-cols-2 gap-4">
            <InputField label="Session name" value={text} onChange={(e) => setText(e.target.value)} />
            <InputField label="Search" icon={Search} placeholder="Search sessions…" trailing={<ShortcutHint>⌘F</ShortcutHint>} />
            <InputField label="Branch" mono size="sm" defaultValue="session/availability-sync" trailing="from main" icon={GitBranch} />
            <InputField label="Alias" defaultValue="Claude Work" error="Use lowercase letters, digits and dashes" />
            <InputField label="Disabled" defaultValue="claude" disabled hint="The default profile keeps its alias" />
            <Select
              label="Account for this session"
              size="rich"
              value={selectValue}
              onValueChange={setSelectValue}
              options={[cl, cw, cc].filter(Boolean).map((a) => ({
                value: a!.id, label: a!.alias, textValue: a!.alias,
                leading: <AccountMonogram account={a} size={26} decorative />,
                description: (a as Account).mcpServers ? `${(a as Account).mcpServers!.length} MCP servers · ${(a as Account).mcpServers!.map((m) => m.name).join(', ')}` : 'No MCP servers',
              }))}
            />
            <Select label="Model" value={model} onValueChange={setModel} options={modelOptions} placeholder="No models yet" />
            <div className="flex items-end gap-3">
              <Select aria-label="Model" size="pill" value={model} onValueChange={setModel} options={modelOptions.map(({ description: _d, disabled: _x, ...o }) => o)} placeholder="Default" />
            </div>
            <TextArea label="Commit message" placeholder="fix(carer-home): responsive header row" rows={3} className="col-span-2" />
          </div>
          <div className="flex max-w-[760px] flex-wrap items-start gap-6">
            <Switch checked={switchOn} onCheckedChange={setSwitchOn} aria-label="Import" />
            <Switch checked={!switchOn} onCheckedChange={(v) => setSwitchOn(!v)} label="Offer shell aliases" description="Add a claude-client alias to ~/.zshrc" className="w-[300px]" />
            <Checkbox checked={checkA} onCheckedChange={setCheckA} label="Create git worktree" />
            <Checkbox checked={checkB} onCheckedChange={setCheckB} label="I understand this conversation's history is sent to Acme Ltd" />
            <Checkbox checked tone="success" onCheckedChange={() => undefined} label="Current objective" description="Fix carer home header overlap" />
            <Checkbox checked="indeterminate" onCheckedChange={() => undefined} aria-label="Some included" />
          </div>
          <Row label="segmented">
            <SegmentedControl
              aria-label="Apply to"
              value={scope}
              onValueChange={setScope}
              options={[{ value: 'session', label: 'This session' }, { value: 'project', label: 'Project default' }, { value: 'all', label: 'All new sessions' }]}
            />
            <SegmentedControl aria-label="Filter" size="sm" value={'all' as 'all' | 'running'} onValueChange={() => undefined} options={[{ value: 'all', label: 'All 11' }, { value: 'running', label: 'Running 3' }]} />
          </Row>
          <RadioCardGroup aria-label="Handoff mode" value={mode} onValueChange={setMode} className="max-w-[760px]">
            <RadioCard value="full_history" title="Continue with full history" description="The new account resumes the complete conversation." detail="Slower first reply: ~38k tokens of context are rebuilt on claude." />
            <RadioCard value="summary" recommended title="Continue with summary" badge={<Badge variant="soft" tone="primary">Recommended</Badge>} description="Start a fresh Claude session using a compact summary of the current work." />
            <RadioCard value="clean" title="Start clean" description="Keep the repository open, but don't pass any previous conversation context." />
            <RadioCard value="disabled" title="Disabled option" description="Not available for this account." disabled />
          </RadioCardGroup>
        </Section>

        <Section title="Overlays">
          <Row>
            <Popover>
              <PopoverTrigger asChild>
                <Button variant="secondary" icon={Plus}>New session popover</Button>
              </PopoverTrigger>
              <PopoverContent align="start">
                <PopoverHeader icon={<Plus size={14} />} title="New session" subtitle="in Harbor · ~/Projects/harbor" aside="⌘⇧N" />
                <PopoverBody>
                  <InputField label="Session name" size="sm" defaultValue="Availability calendar sync" />
                  <Checkbox checked onCheckedChange={() => undefined} label="Create git worktree" />
                </PopoverBody>
                <PopoverFooter>
                  <Button variant="secondary" size="sm">Cancel</Button>
                  <Button variant="primary" size="sm" shortcut="⌘↵">Create session</Button>
                </PopoverFooter>
              </PopoverContent>
            </Popover>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="secondary">Row menu</Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent>
                <DropdownMenuLabel>claude-work</DropdownMenuLabel>
                <DropdownMenuItem icon={Pencil}>Rename alias</DropdownMenuItem>
                <DropdownMenuItem icon={RefreshCw}>Reconnect</DropdownMenuItem>
                <DropdownMenuItem icon={Star} checked>Set as default for project</DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem icon={LogOut} destructive>Disconnect</DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
            <Tooltip content="Toggle terminal" shortcut="⌘J">
              <Button variant="ghost">Hover for tooltip</Button>
            </Tooltip>
            <Button variant="secondary" onClick={() => setDialogOpen(true)}>Open modal</Button>
            <Button variant="secondary" onClick={() => setFormOpen(true)}>Open form dialog</Button>
            <Button variant="secondary" onClick={() => pushNotice({ level: 'info', message: 'Summarised session for handoff' })}>Info toast</Button>
            <Button variant="secondary" onClick={() => pushNotice({ level: 'error', message: "Couldn't commit", detail: 'nothing to commit, working tree clean' })}>Error toast</Button>
          </Row>
          <Dialog open={dialogOpen} onOpenChange={setDialogOpen} title="Account switcher" footerLabel="Account switcher">
            <DialogSearchHeader icon={UserRound} placeholder="Search accounts for this session…" context={<DialogContextChip>Carer home layout pass</DialogContextChip>} />
            <DialogSection title="Connected accounts">
              {[cl, cw, cc].map((a, i) => (
                <div key={a?.id} className={`flex h-[52px] items-center gap-[11px] rounded-input px-2.5 ${i === 0 ? 'bg-surface-hover' : ''}`}>
                  <AccountMonogram account={a} size={30} decorative />
                  <div className="min-w-0 flex-1">
                    <div className="font-mono text-[13px] font-medium text-text">{a?.alias}</div>
                    <div className="text-[11.5px] text-text-3">{a?.alias === 'claude' ? 'alex@example.com' : `${a?.alias.replace('claude-', '')}@example.com`}</div>
                  </div>
                  <UsageMini usage={usageOf(a?.id)} />
                </div>
              ))}
            </DialogSection>
            <DialogSection title="Account actions">
              <NavRow icon={Plus} label="Connect another account…" />
              <NavRow icon={UserPlus} label="Rename alias for claude-work" />
            </DialogSection>
            <div className="h-2" />
          </Dialog>
          <Dialog
            open={formOpen}
            onOpenChange={setFormOpen}
            title="New project"
            description="Open a folder or clone a Git repository."
            showTitle
            width={480}
            placement="center"
            actions={
              <>
                <Button variant="secondary" onClick={() => setFormOpen(false)}>Cancel</Button>
                <Button variant="primary" icon={FolderPlus}>Add project</Button>
              </>
            }
          >
            <div className="flex flex-col gap-3 p-5">
              <InputField label="Git URL" placeholder="https://example.com/acme/harbor.git" mono />
            </div>
          </Dialog>
        </Section>

        <Section title="Feedback">
          <Row label="spinner">
            <Spinner size={12} />
            <Spinner size={14} className="text-primary" />
            <Spinner size={16} className="text-text-3" label="Loading" />
          </Row>
          <div className="grid max-w-[760px] grid-cols-2 gap-4">
            <Card padding="md" className="flex flex-col gap-3">
              <Skeleton height={14} width="60%" />
              <Skeleton lines={3} height={10} />
            </Card>
            <Card>
              <CardHeader title="Accounts" aside={<IconButton icon={Plus} label="Connect another account" size="sm" />} />
              <div className="p-3.5 text-[12px] text-text-2">Card with header. <Divider className="my-2" />Divider above.</div>
            </Card>
          </div>
          <div className="grid grid-cols-3 gap-4">
            <Card><EmptyState icon={FolderOpen} action={<Button variant="secondary" icon={FolderPlus}>Add project…</Button>}>Add a project folder to start working with Claude.</EmptyState></Card>
            <Card><EmptyState icon={UserPlus} size="sm" action={<Button variant="primary" size="sm">Add account</Button>}>Connect another authorised Claude account when you need a separate work or personal identity.</EmptyState></Card>
            <Card><EmptyState icon={CircleAlert} tone="error" size="sm" title="Couldn't load changes" action={<Button variant="secondary" size="sm" icon={RefreshCw}>Retry</Button>}>git status failed</EmptyState></Card>
          </div>
          <div className="flex max-w-[840px] flex-col gap-3">
            <Banner
              title="claude-work isn't available for new requests"
              actions={<><Button size="sm" variant="secondary">Switch account</Button><Button size="sm" variant="ghost">View account</Button></>}
              onDismiss={() => undefined}
            >
              Session limit resets at 3:45 PM (in 1h 12m). You can wait, or continue this session with another connected account.
            </Banner>
            <Banner tone="error" title="claude-work needs to be connected again" actions={<Button size="sm" variant="primary">Reconnect</Button>}>
              It can't run new sessions until you sign in.
            </Banner>
            <Banner tone="info" title="Handoff summaries use the target account's allowance" />
            <Banner tone="success" title="Committed 4 files on feat/routines" onDismiss={() => undefined} />
          </div>
          {/* Compact: the background time-limit notice above the composer (DESIGN §6.1), state by state. */}
          <div className="flex max-w-[800px] flex-col gap-3">
            <Banner
              size="compact"
              icon={Timer}
              title="The dev server stops in about 5 min"
              detailAside={<Info size={12} aria-hidden className="shrink-0 text-text-4" />}
              actions={<><Button size="sm" variant="secondary" icon={SquareTerminal}>Move it to a terminal</Button><Button size="sm" variant="ghost">Let it stop</Button></>}
            >
              <span className="font-mono text-[11px] text-text-2">npm run dev</span> · started 2:02 PM · ≈ 30 min limit
            </Banner>
            <Banner
              size="compact"
              tone="info"
              icon={CircleStop}
              title="The dev server stopped at its time limit"
              wrapBelow="wide"
              actions={<><Button size="sm" variant="secondary" icon={SquareTerminal}>Run it in a terminal</Button><Button size="sm" variant="ghost">Ask Claude to start it again</Button><Button size="sm" variant="ghost">Show in Agents</Button></>}
              onDismiss={() => undefined}
            >
              <span className="font-mono text-[11px] text-text-2">npm run dev</span>
            </Banner>
            <Banner size="compact" tone="info" icon={SquareTerminal} title="The dev server is ready in a terminal" onDismiss={() => undefined}>
              press ↵ there to start it · no time limit in a terminal
            </Banner>
            <Banner size="compact" icon={Timer} title="2 background commands stop in about 5 min" actions={<Button size="sm" variant="secondary">Show in Agents</Button>} onDismiss={() => undefined} />
          </div>
        </Section>

        <Section title="Code" note="DiffView · CodeBlock · Markdown">
          <div className="grid max-w-[760px] gap-4">
            <DiffView patch={SAMPLE_PATCH} />
            <DiffView
              path="src/screens/CarerHome.tsx"
              startLine={62}
              oldString={'  <View style={styles.header}>\n    <Text style={styles.greeting}>Good morning</Text>'}
              newString={'  <View style={[styles.header, compact && styles.compact]}>\n    <Avatar size={40} source={carer.photo} />\n    <Text style={styles.greeting} numberOfLines={1}>'}
            />
            <DiffView
              path="src/hooks/useBreakpoint.ts"
              oldString=""
              newString={Array.from({ length: 28 }, (_, i) => `export const line${i + 1} = ${i + 1};`).join('\n')}
            />
            <DiffView path="assets/logo.png" patch={'diff --git a/assets/logo.png b/assets/logo.png\nBinary files a/assets/logo.png and b/assets/logo.png differ\n'} />
            <CodeBlock language="bash" code={'npm test -- CarerHome\nPASS  __tests__/CarerHome.test.tsx'} />
            <Card padding="md">
              <Markdown>{SAMPLE_MARKDOWN}</Markdown>
            </Card>
          </div>
        </Section>
      </div>
    </ScrollArea>
  );
}

const DEMO_FILES: [string, string, string][] = [
  ['M', 'src/screens/', 'CarerHome.tsx'],
  ['M', 'src/components/', 'ShiftCard.tsx'],
  ['A', 'src/components/', 'Avatar.tsx'],
  ['M', 'src/theme/', 'spacing.ts'],
  ['A', 'src/hooks/', 'useBreakpoint.ts'],
];

/**
 * R2 recipes in miniature: list | preview (PANE_SIZES.listPreview, self-persisting, collapses below 160) and a terminal dock
 * (vertical, 120 px .. 75 %). Sizes persist under muxcode.pane.gallery.*; double-click a handle to reset, or focus it and use arrows.
 */
function ResizableDemo() {
  const L = PANE_SIZES.listPreview;
  const T = PANE_SIZES.terminalDock;
  const [listOpen, setListOpen] = useState(true);
  const [dockOpen, setDockOpen] = useState(true);
  const [listWidth, setListWidth] = useState(() => readPaneSize('gallery.listPreview', L.default, L.min, L.max));
  const [dockHeight, setDockHeight] = useState(() => readPaneSize('gallery.terminalDock', 160, T.min));
  return (
    <div className="flex flex-col gap-2.5">
      <Row>
        <Button variant="secondary" size="sm" onClick={() => setListOpen((o) => !o)}>{listOpen ? 'Hide list' : 'Show list'}</Button>
        <Button variant="secondary" size="sm" icon={Terminal} onClick={() => setDockOpen((o) => !o)}>{dockOpen ? 'Hide terminal' : 'Show terminal'}</Button>
        <span className="font-mono text-[11px] text-text-3">
          list {listOpen ? `${listWidth} px` : 'collapsed'} · dock {dockOpen ? `${dockHeight} px` : 'hidden'} · drag, double-click or use arrow keys
        </span>
      </Row>
      <Card className="flex h-[400px] overflow-hidden" data-testid="gallery-split">
        <SplitPane
          direction="horizontal"
          side="start"
          storageKey="gallery.listPreview"
          defaultSize={L.default}
          minSize={L.min}
          maxSize={L.max}
          minOtherSize={240}
          collapseBelow={160}
          onCollapse={() => setListOpen(false)}
          onSizeChange={(v) => setListWidth(v)}
          label="Resize file list"
          className="flex-1"
        >
          {listOpen && (
            <div className="flex flex-1 flex-col bg-surface">
              <div className="flex h-9 shrink-0 items-center gap-2 border-b border-border px-3 text-[12.5px] font-semibold text-text">
                Changes <Badge variant="count">{DEMO_FILES.length}</Badge>
              </div>
              <div className="flex flex-col gap-px p-1.5">
                {DEMO_FILES.map(([status, dir, name], i) => (
                  <div key={name} className={`flex h-7 items-center gap-2 rounded-control px-2 font-mono text-[11.5px] ${i === 0 ? 'bg-surface-3' : ''}`}>
                    <span className={`w-3 text-center text-[10.5px] ${status === 'A' ? 'text-success' : 'text-warning'}`}>{status}</span>
                    <span className="min-w-0 truncate"><span className="text-text-3">{dir}</span><span className="text-text">{name}</span></span>
                  </div>
                ))}
              </div>
            </div>
          )}
          <SplitPane
            direction="vertical"
            side="end"
            storageKey="gallery.terminalDock"
            defaultSize={160}
            minSize={T.min}
            maxSize={T.max}
            onSizeChange={(v) => setDockHeight(v)}
            label="Resize terminal"
            className="flex-1"
          >
            <div className="flex flex-1 flex-col gap-1 bg-bg p-4 font-mono text-[11.5px] leading-[1.6] text-text-2">
              <span className="text-text-3">src/screens/CarerHome.tsx</span>
              <span><span className="text-error">-</span>  {'<View style={styles.header}>'}</span>
              <span><span className="text-success">+</span>  {'<View style={[styles.header, compact && styles.compact]}>'}</span>
              <span><span className="text-success">+</span>    {'<Avatar size={40} source={carer.photo} />'}</span>
            </div>
            {dockOpen && (
              <div className="flex flex-1 flex-col bg-terminal">
                <div className="flex h-8 shrink-0 items-center gap-2 px-3 text-[12px] text-text">
                  <SquareTerminal size={13} className="text-text-3" aria-hidden />
                  zsh <span className="font-mono text-[11px] text-text-3">harbor</span>
                </div>
                <div className="px-3 font-mono text-[11.5px] leading-[1.6] text-text-2">
                  <div><span className="text-text-3">❯</span> npm run test -- CarerHome</div>
                  <div><span className="text-success">PASS</span> __tests__/CarerHome.test.tsx</div>
                </div>
              </div>
            )}
          </SplitPane>
        </SplitPane>
      </Card>
    </div>
  );
}

function CheckRowBadges() {
  return (
    <>
      <CheckStatusBadge status="found" />
      <CheckStatusBadge status="needs_signin" />
    </>
  );
}
