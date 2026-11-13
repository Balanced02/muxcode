// Wire frame types (subset) for the stream-json control protocol spoken by CLI 2.1.273, re-verified on 2.1.284, 2.1.292, 2.1.312, 2.1.316, 2.1.319, 2.1.321 and the
// pinned 2.1.322 (TF 5.6), plus the `get_usage` response (TF 4.3). Pure TS: SDK types are imported with `import type` only
// (ARCHITECTURE §0 rule 5), so nothing from the SDK is bundled.
//
// Decode leniently: every frame may carry unknown fields and unknown `type`/`subtype` values.

import type {
  AccountInfo,
  ModelInfo,
  PermissionUpdate,
  SDKAssistantMessage,
  SDKCompactBoundaryMessage,
  SDKControlGetUsageResponse,
  SDKControlInitializeResponse,
  SDKControlRequest,
  SDKControlResponse,
  SDKMessage,
  SDKPartialAssistantMessage,
  SDKPermissionDeniedMessage,
  SDKRateLimitEvent,
  SDKRateLimitInfo,
  SDKResultMessage,
  SDKSettingsParseError,
  SDKSystemMessage,
  SDKUserMessage,
} from '@anthropic-ai/claude-agent-sdk';

// Re-exported SDK types (types only; the SDK is the source of truth for the documented shapes).
export type {
  AccountInfo,
  ModelInfo,
  PermissionUpdate,
  SDKAssistantMessage,
  SDKCompactBoundaryMessage,
  SDKControlGetUsageResponse,
  SDKControlInitializeResponse,
  SDKControlRequest,
  SDKControlResponse,
  SDKMessage,
  SDKPartialAssistantMessage,
  SDKPermissionDeniedMessage,
  SDKRateLimitEvent,
  SDKRateLimitInfo,
  SDKResultMessage,
  SDKSystemMessage,
  SDKUserMessage,
};

// ---------------------------------------------------------------------------------------------------------------
// get_usage (TF 4.3). Utilization is 0–100 and nullable; resets_at is ISO-8601 (with or without fractions) or null.
// Kept local and lenient instead of aliasing SDKControlGetUsageResponse: the live body carries extra fields
// (limits[], spend, seven_day_breakdown, codename keys) and the SDK type marks some fields non-null that can be null.
// ---------------------------------------------------------------------------------------------------------------

export interface UsageWindowWire {
  utilization: number | null;
  resets_at: string | null;
  limit_dollars?: number | null;
  used_dollars?: number | null;
  remaining_dollars?: number | null;
  locked_reason?: string | null;
  [key: string]: unknown;
}

export interface ModelScopedUsageWire {
  display_name: string;
  utilization: number | null;
  resets_at: string | null;
  [key: string]: unknown;
}

export interface UsageLimitEntryWire {
  kind: string;                    // session | weekly_all | weekly_scoped | …
  group?: string;                  // session | weekly
  percent: number | null;
  severity?: string;
  resets_at: string | null;
  scope?: { model?: { id: string | null; display_name: string | null } | null; surface?: string | null } | null;
  is_active?: boolean;
  [key: string]: unknown;
}

export interface ExtraUsageWire {
  is_enabled: boolean;
  monthly_limit: number | null;
  used_credits: number | null;
  utilization: number | null;
  currency?: string | null;
  [key: string]: unknown;
}

export interface GetUsageResponse {
  subscription_type: string | null;
  rate_limits_available: boolean;
  rate_limits: {
    five_hour?: UsageWindowWire | null;
    seven_day?: UsageWindowWire | null;
    seven_day_oauth_apps?: UsageWindowWire | null;
    seven_day_opus?: UsageWindowWire | null;
    seven_day_sonnet?: UsageWindowWire | null;
    seven_day_overage_included?: UsageWindowWire | null;
    model_scoped?: ModelScopedUsageWire[] | null;
    limits?: UsageLimitEntryWire[] | null;
    extra_usage?: ExtraUsageWire | null;
    [key: string]: unknown;        // codename keys come and go
  } | null;
  session?: {
    total_cost_usd?: number;
    model_usage?: Record<string, unknown>;
    [key: string]: unknown;
  } | null;
  behaviors?: unknown;
  [key: string]: unknown;
}

// ---------------------------------------------------------------------------------------------------------------
// Minimal frame shapes (TF 5.6)
// ---------------------------------------------------------------------------------------------------------------

/** Any NDJSON object read from the CLI's stdout. */
export interface WireFrame {
  type: string;
  [key: string]: unknown;
}

/** Host -> CLI user message (stream-json input). */
export interface UserInputFrame {
  type: 'user';
  message: { role: 'user'; content: string | unknown[] };
  parent_tool_use_id: string | null;
  session_id: string;
}

export interface ControlRequestFrame<R extends { subtype: string } = { subtype: string; [key: string]: unknown }> {
  type: 'control_request';
  request_id: string;
  request: R;
}

export interface ControlSuccessResponse<T = Record<string, unknown>> {
  subtype: 'success';
  request_id: string;
  response?: T;
  pending_permission_requests?: unknown[];
  pending_user_dialog_requests?: unknown[];
}

export interface ControlErrorResponse {
  subtype: 'error';
  request_id: string;
  error: string;
  pending_permission_requests?: unknown[];
  pending_user_dialog_requests?: unknown[];
}

export interface ControlResponseFrame<T = Record<string, unknown>> {
  type: 'control_response';
  response: ControlSuccessResponse<T> | ControlErrorResponse;
}

export interface ControlCancelRequestFrame {
  type: 'control_cancel_request';
  request_id: string;
}

export interface KeepAliveFrame {
  type: 'keep_alive';
}

/** Host -> CLI request subtypes MuxCode sends. Never include `systemPrompt` in initialize (ARCHITECTURE §0 rule 5). */
export type HostControlRequest =
  | { subtype: 'initialize'; appendSystemPrompt?: string; title?: string; supportedDialogKinds?: string[] }
  | { subtype: 'interrupt'; cancel_queued?: boolean }
  | { subtype: 'set_permission_mode'; mode: string }
  | { subtype: 'set_model'; model?: string }
  | { subtype: 'get_usage'; skip_behaviors?: boolean }
  | { subtype: 'get_context_usage'; detail?: unknown }
  | { subtype: 'rename_session'; title: string; source?: string; session_id?: string }   // TF 5.6 (re-apply title after a fork, TF 3.5 step 6)
  | { subtype: 'mcp_status' }
  // Mid-session effort (SDK Query.applyFlagSettings, verified on 2.1.280): `null` resets to the model's default. The success reply
  // carries no `response` member at all (TF 5.6), so read what it applied with get_settings, never out of the reply.
  | { subtype: 'apply_flag_settings'; settings: { effortLevel?: string | null; [key: string]: unknown } }
  | { subtype: 'get_settings' };

/**
 * `get_settings` response subset (`{ effective, sources, applied, errors? }`; TF 5.6, 5.10). On 2.1.284 `applied` is `{ model, effort,
 * advisor, ultracode, ultracodeRequested, ultracodeAvailable }`: `ultracode` is whether ultracode is in effect, `ultracodeRequested`
 * whether the session asked for it (the flag, or `/effort ultracode`) whatever it could do with that, and `ultracodeAvailable` whether it
 * can take effect at all (workflows on and a model that supports it). The last two are new in 2.1.284 and none of the three is in sdk.d.ts.
 * `errors` (2.1.280 and 2.1.284; absent when every file loaded, never `null`: TF 5.6) lists the settings files the CLI SKIPPED WHOLE,
 * each with the key path that failed ('' = the file itself: bad JSON, comments, not an object); the file is then missing from `sources`.
 * Nothing else reports it. Read leniently all the same (claude/settingsErrors.ts takes anything that is not an array as none).
 */
export interface GetSettingsResponse {
  applied?: {
    model?: string; effort?: string | null;
    ultracode?: boolean; ultracodeRequested?: boolean; ultracodeAvailable?: boolean;
    [key: string]: unknown;
  };
  errors?: SDKSettingsParseError[];
  [key: string]: unknown;
}

/** Subset of the initialize response MuxCode reads (full shape: SDKControlInitializeResponse). */
export interface InitializeResponse {
  account?: { email?: string; organization?: string; subscriptionType?: string; apiProvider?: string; [key: string]: unknown };
  models?: {
    value: string; resolvedModel?: string; displayName?: string; description?: string;
    supportsEffort?: boolean; supportedEffortLevels?: string[]; supportsAdaptiveThinking?: boolean;   // absent on models without effort (Haiku)
    [key: string]: unknown;
  }[];
  current_permission_mode?: string;
  session_state?: string;
  pid?: number;
  /** SDK SlashCommand[]: the commands this session can run, already filtered to the non-interactive ones (TF 5.6); names without "/". */
  commands?: { name: string; description?: string; argumentHint?: string; aliases?: string[]; [key: string]: unknown }[];
  /**
   * What became of each sdkMcpServerManifests entry, by server name (TF 5.14; 2.1.292, absent on 2.1.284 and without manifests). Anything
   * but 'parked' means that server handshakes over mcp_message instead — and 'parked' alone does not prove the manifest was replayed.
   */
  sdk_mcp_manifests_parked?: Record<string, McpManifestOutcome>;
  [key: string]: unknown;
}

/** An sdk_mcp_manifests_parked value (SDK 0.3.292 SDKControlInitializeResponse; TF 5.14). */
export type McpManifestOutcome = 'parked' | 'already_connected' | 'protocol_version_mismatch' | 'malformed' | 'not_honoured';

/** CLI -> host `can_use_tool` request (sent with `--permission-prompt-tool stdio`). */
export interface CanUseToolRequest {
  subtype: 'can_use_tool';
  tool_name: string;
  input: Record<string, unknown>;
  tool_use_id: string;
  permission_suggestions?: PermissionUpdate[];
  blocked_path?: string;
  decision_reason?: string;
  decision_reason_type?: string;
  title?: string;
  display_name?: string;
  description?: string;
  agent_id?: string;
  /** No lasting "don't ask again": the CLI's own dialog hides its always-allow row. permission_suggestions still arrive unfiltered (TF 5.5). */
  suppress_always_allow_rule?: boolean;
  /** Confirm deliberately: the CLI's own dialog puts No first, focuses it and hides its digit keys (TF 5.5). */
  default_to_no?: boolean;
  /** The card is the answer (AskUserQuestion; also the Artifact tool's asks and MCP tools marked so, TF 5.5): never auto-allowed. */
  requires_user_interaction?: boolean;
  /** false on a safety check the auto-mode classifier may not approve; the CLI then also sets suppress_always_allow_rule (TF 5.5). */
  classifier_approvable?: boolean;
  [key: string]: unknown;
}

/** Host -> CLI reply payload for `can_use_tool`. */
export type CanUseToolResponse =
  | { behavior: 'allow'; updatedInput?: Record<string, unknown>; updatedPermissions?: PermissionUpdate[] | unknown[]; toolUseID?: string }
  | { behavior: 'deny'; message: string; interrupt?: boolean; toolUseID?: string };

/** `rate_limit_event.rate_limit_info` including untyped extras seen on the wire (TF 4.2). */
export type RateLimitInfoWire = SDKRateLimitInfo & {
  unifiedWindows?: Partial<Record<'five_hour' | 'seven_day' | 'seven_day_overage_included', { utilization: number; resetsAt: number }>>;
  rateLimitGraceActive?: boolean;
  [key: string]: unknown;
};

export interface RateLimitEventFrame {
  type: 'rate_limit_event';
  rate_limit_info: RateLimitInfoWire;
  uuid?: string;
  session_id?: string;
}

/** `system/init` subset MuxCode reads (TF 5.3). Full shape: SDKSystemMessage. */
export interface SystemInitFrame {
  type: 'system';
  subtype: 'init';
  session_id: string;
  cwd: string;                     // realpath
  model?: string;
  permissionMode?: string;
  mcp_servers?: { name: string; status: string; [key: string]: unknown }[];   // status: connected | failed | needs-auth | pending | disabled
  claude_code_version?: string;
  apiKeySource?: string;
  memory_paths?: { auto?: string; [key: string]: unknown };
  effort?: string | null;          // the level the next request sends; absent on stream-json hosts in 2.1.273 (get_settings has it)
  /** 2.1.284: 'default' | 'focus' (the model is told the user sees only each turn's final message). MuxCode refuses /focus (§6), so 'default'. */
  view_mode?: string;
  [key: string]: unknown;
}
