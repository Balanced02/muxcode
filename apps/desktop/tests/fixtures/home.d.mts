// Type declarations for home.mjs (so strict TS tests can import it).

export declare const FIXTURES_DIR: string;
export declare const FAKE_CLAUDE_BIN: string;
export declare const FAKE_CLAUDE_VERSION: string;

export interface TempHome {
  home: string;
  path(...parts: string[]): string;
  cleanup(): void;
}
export declare function makeTempDir(prefix?: string): string;
export declare function makeTempHome(opts?: { prefix?: string }): TempHome;
export declare function profileDirOf(home: string, configDir: string | null): string;
export declare function globalConfigPathOf(home: string, configDir: string | null): string;
export declare function projectSlug(realPath: string): string;
export declare function uuidFrom(seed: string): string;

export type OrgType = 'claude_max' | 'claude_pro' | 'claude_team' | 'claude_enterprise' | (string & {});
export interface OauthAccountSpec {
  email?: string;
  orgName?: string;
  orgType?: OrgType;
  accountUuid?: string;
  organizationUuid?: string;
  displayName?: string;
  organizationRole?: string;
  extra?: Record<string, unknown>;
}
export declare function makeOauthAccount(spec?: OauthAccountSpec): Record<string, unknown> & {
  accountUuid: string;
  emailAddress: string;
  organizationUuid: string;
  organizationName: string;
  organizationType: string;
  displayName: string;
};

export type FakeScenario = 'ok' | 'limit_on_first_turn' | 'limit_after_n' | 'permission' | 'auth_failed' | 'slow' | 'todo' | 'edit' | 'agents' | 'plan' | 'question' | 'chrome' | 'browser' | 'monitors' | 'computer' | 'shells' | 'bash' | 'background';
export interface ProfileSpec {
  account?: OauthAccountSpec | false;
  loggedOut?: boolean;
  globalConfig?: Record<string, unknown>;
  settings?: Record<string, unknown>;
  claudeMd?: string;
  policyLimits?: Record<string, unknown>;
  plaintextCredentials?: boolean;
  scenario?: FakeScenario;
  usage?: unknown;
  subscription?: string;
  models?: { value: string; displayName?: string; description?: string }[];
}
export interface ProfileInfo {
  configDir: string | null;
  dir: string;
  globalConfigPath: string;
  oauthAccount?: ReturnType<typeof makeOauthAccount>;
}
export declare function writeDefaultProfile(home: string, spec?: ProfileSpec): ProfileInfo;
export declare function writeProfileDir(dir: string, spec?: ProfileSpec): ProfileInfo;
export declare function addProfile(home: string, name: string, spec?: ProfileSpec): ProfileInfo;
export declare function writeTypicalHome(home: string, opts?: { personal?: ProfileSpec; work?: ProfileSpec }): { personal: ProfileInfo; work: ProfileInfo };

export declare function setScenario(profileDir: string, scenario: FakeScenario | null): void;
export declare function setUsage(profileDir: string, usage: unknown | null): void;
export declare function setSubscription(profileDir: string, subscriptionType: string | null): void;
export declare function setModels(profileDir: string, models: unknown[] | null): void;
export declare function setHooks(profileDir: string, hooks: Record<string, unknown> | null): void;
export declare function setLoggedOut(profileDir: string, loggedOut: boolean): void;
export declare function setAuthFailure(profileDir: string, kind: 'revoked' | 'expired' | 'failed' | 'time_limit' | null): void;
export declare function setLoginExpiresAt(profileDir: string, iso: string | 'none' | null): void;

export declare function isoPy(ms: number): string;
export interface MakeUsageOptions {
  fiveHour?: number | null;
  sevenDay?: number | null;
  fiveHourResetsAt?: number | null;
  sevenDayResetsAt?: number | null;
  sevenDayOpus?: number | null;
  sevenDaySonnet?: number | null;
  modelScoped?: { display_name: string; utilization: number | null; resetsAt?: number | null }[];
  subscriptionType?: string;
  extraUsageEnabled?: boolean;
  now?: number;
}
export declare function makeUsage(o?: MakeUsageOptions): any;
export declare function makeCachedUsage(accountUuid: string, usage?: any, fetchedAtMs?: number): { fetchedAtMs: number; accountUuid: string; utilization: any };

export declare function writeRcFile(home: string, relFile: string, content: string | string[]): string;
export type AliasStyle = 'alias' | 'export' | 'inline' | 'fish-set' | 'fish-alias' | 'function';
export declare function aliasLine(name: string, dir: string, style?: AliasStyle): string;

export interface TranscriptOptions {
  cwd: string;
  sessionId?: string;
  turns?: { user: string; assistant?: string }[];
  model?: string;
  entrypoint?: string;
  version?: string;
  gitBranch?: string;
  limit?: { rateLimitType?: string; resetsAt?: number; text?: string };
  customTitle?: string;
  aiTitle?: string;
  startTime?: number;
  mtimeMs?: number;
  extraRecords?: object[];
}
export declare function writeTranscript(profileDir: string, o: TranscriptOptions): { sessionId: string; path: string; records: any[] };
export declare function readJsonl(file: string): any[];
export declare function listTranscripts(profileDir: string): { slug: string; sessionId: string; path: string }[];
export declare function writeLiveSession(profileDir: string, o: { sessionId: string; cwd: string; pid?: number; startedAt?: number; kind?: string; entrypoint?: string }): string;

export declare function fakeClaudeEnv(home: string, o?: { configDir?: string | null; extra?: Record<string, string>; delayMs?: number }): Record<string, string>;
export declare function writeBrowserCapture(dir: string, name?: string): { script: string; urlFile: string };
export interface InvocationLogLine {
  argv: string[];
  cwd: string;
  CLAUDE_CONFIG_DIR: string | null;
  CLAUDE_CODE_ENTRYPOINT: string | null;
  hasUser: boolean;
  hasHome: boolean;
  // Keys matching ^CLAUDE or ^ANTHROPIC_ other than CLAUDE_CONFIG_DIR, CLAUDE_CODE_ENTRYPOINT, CLAUDE_AGENT_SDK_CLIENT_APP and
  // CLAUDE_CODE_STARTUP_FAILURE_RESULTS;
  // plus AI_AGENT, NODE_OPTIONS, DEBUG (ARCHITECTURE §0 rule 3).
  leakedKeys: string[];
  pid: number;
  effort: string | null;             // the --effort value, else null
  permissionMode: string | null;     // the --permission-mode value, else null
  allowBypass: boolean;              // --allow-dangerously-skip-permissions (the bypass gate) was passed
  envKeys: string[];                 // the names (never the values) of the child's env, sorted
}
export declare function readInvocationLog(file: string): InvocationLogLine[];
export declare function stripOsc8(s: string): string;

// ---- Grok (fake-grok.mjs, docs/ARCHITECTURE.md §7b) ----

export declare const FAKE_GROK_BIN: string;
export declare const FAKE_GROK_VERSION: string;
export declare const GROK_COMPAT_CELLS: string[];
export declare function grokHomeOf(home: string, configDir: string | null): string;

export type FakeGrokScenario = 'ok' | 'long' | 'think' | 'write' | 'edit' | 'bash' | 'cancelled_outcome' | 'slow' | 'limit' | 'overload'
  | 'retried' | 'retry_exhausted' | 'limit_kind' | 'parrot' | 'auth_lost' | 'crash' | 'title' | 'fs_request' | 'subagent_ask' | 'resolved_elsewhere'
  | 'yolo_flip' | 'resume_unsupported' | 'background' | 'no_access' | 'unprompted' | 'plan_mode' | 'auto_mode' | 'model_switch' | 'login_refused'
  | 'turn_error' | 'error_kind';
export interface FakeGrokIdentity {
  email?: string;
  firstName?: string;
  lastName?: string;
  principalId?: string;
  teamId?: string | null;
  teamName?: string | null;
  teamRole?: string | null;
  isTeamPrincipal?: boolean;
  tier?: string;
  /** auth/info's and check_subscription's refusals (a blocked or gated account); absent = none. */
  userBlockedReason?: string | null;
  teamBlockedReasons?: string[];
  gate?: unknown;
}
export interface FakeGrokBilling {
  pct?: number;
  periodType?: string;
  startMs?: number;
  endMs?: number;
  prepaidBalance?: number;
  error?: 'meter_unavailable' | 'crash';
}
export interface GrokHomeSpec {
  signedIn?: boolean;
  loggedOut?: boolean;
  identity?: FakeGrokIdentity;
  scenario?: FakeGrokScenario;
  billing?: FakeGrokBilling;
  models?: { modelId: string; name?: string; description?: string }[];
  model?: string;
  effort?: string;
}
export declare function addGrokHome(home: string, name?: string | null, spec?: GrokHomeSpec): { configDir: string | null; dir: string };
export declare function setGrokScenario(grokHome: string, scenario: FakeGrokScenario | null): void;
export declare function setGrokBilling(grokHome: string, billing: FakeGrokBilling | null): void;
export declare function setGrokLoggedOut(grokHome: string, loggedOut: boolean): void;
export declare function setGrokIdentity(grokHome: string, identity: FakeGrokIdentity | null): void;
export declare function setGrokLoginIdentity(grokHome: string, identity: FakeGrokIdentity | null): void;
export declare function approveGrokLogin(grokHome: string): void;
export declare function fakeGrokEnv(home: string, o?: { grokHome?: string | null; extra?: Record<string, string>; delayMs?: number }): Record<string, string>;
export declare function grokCwdDirName(cwd: string): string;
export declare function grokSessionDirOf(grokHome: string, sessionId: string): string | undefined;
export declare function readGrokUpdates(grokHome: string, sessionId: string): any[];
export interface GrokLogLine {
  event: 'start' | 'rule_break' | 'not_emulated' | 'real_profile';
  pid: number;
  // event 'start'
  argv?: string[];
  cwd?: string;
  grokHome?: string | null;
  /** CLAUDE*, ANTHROPIC_*, XAI_*, GROK_*, GROVE_*, OTEL_*, CODEX_HOME, AI_AGENT, NODE_OPTIONS, DEBUG, minus GROK_HOME,
   *  GROK_DISABLE_AUTOUPDATER, the compat cells (D23) and a `false` GROK_TELEMETRY_ENABLED / _TRACE_UPLOAD (an owner's opt-out). */
  leakedKeys?: string[];
  autoUpdaterOff?: boolean;
  compatOff?: boolean;
  envKeys?: string[];
  // the other events
  exit?: 3 | 64 | 97;
  rule?: string;
}
export declare function readGrokLog(file: string): GrokLogLine[];
export declare function readGrokWire(file: string): any[];
export declare function readGrokStarts(grokHome: string): {
  starts: { pid: number; cmd: string; at: number }[];
  ends: { pid: number; at: number }[];
  overlaps: { pid: number; with: number[] }[];
};
export declare function readGrokOutcomes(grokHome: string): { requestId: number; toolCallId: string; response: any }[];
