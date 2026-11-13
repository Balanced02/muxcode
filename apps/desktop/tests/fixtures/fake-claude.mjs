#!/usr/bin/env node
// fake-claude.mjs: a dependency-free emulation of the parts of claude CLI 2.1.322 (the pin; most shapes were first taken from 2.1.273
// and re-checked since, TF header) that MuxCode uses.
// Contract: docs/ARCHITECTURE.md §7. Shapes: docs/technical-findings.md (TF) §1.6, §1.8, §3.2-3.4, §4.2-4.3, §5.3-5.6, §5.14, §5.15.
//
// Surface
//   --version | -v                          -> "2.1.322 (Claude Code)"
//   auth status [--text]                    TF 1.6 (exit 0 logged in, 1 not)
//   auth login [--claudeai|--console] [--email e] [--sso]   TF 1.8 (127.0.0.1 /callback listener, BROWSER <autoUrl>, stdin code#state)
//   auth logout                             removes oauthAccount (+ account caches) from the global config
//   --input-format stream-json ...          control protocol session (TF 5.6); with --no-session-persistence no transcript is written
//   -p/--print [prompt]                     one turn, text | json | stream-json output
//   (no mode flags)                         minimal line-based "interactive" mode for node-pty terminal tests
//
// Custom commands (TF 5.6): initialize.commands lists <configDir>/{skills,commands} "(user)" and the .claude/{skills,commands} of the
//   folders from the cwd to the git root (never $HOME) and of each --add-dir "(project)", ahead of the built-ins (commandList)
//
// Profile resolution (TF 1.1)
//   configDir    = CLAUDE_CONFIG_DIR (non-empty) else $HOME/.claude
//   globalConfig = <configDir>/.config.json if present, else default: $HOME/.claude.json, custom: <configDir>/.claude.json
//   logged in    = oauthAccount present AND <configDir>/.fake-logged-out absent AND the login not ended (.fake-auth-failure time_limit)
//   subscription = <configDir>/.fake-subscription, else organizationType claude_max->max, claude_team->team,
//                  claude_enterprise->enterprise, anything else->pro
//
// Control files in <configDir> (checked on every use, so tests can change them while a process runs)
//   .fake-scenario      ok | limit_on_first_turn | limit_after_n | permission | auth_failed | slow | todo | edit | agents | plan | question | monitors
//                       | shells | bash | background   (beats FAKE_CLAUDE_SCENARIO)
//                       bash: a foreground Bash (`sleep`, FAKE_CLAUDE_BASH_MS, default 4000) with task_started is_backgrounded:false
//                             (at once; 2.1.292 registers one about 3 s in). Finished where it started, it ends with task_notification
//                             completed (output_file '', summary = its description) before its tool result; an interrupt kills it
//                             (task_updated killed, a stopped notification). A "now" message from a person (origin human, not a slash
//                             command; 2.1.292) moves it to the background — background_tasks_changed, task_updated is_backgrounded:true,
//                             the tool result "Command was moved to the background (ID: b…) … it was not interrupted …" with
//                             tool_use_result {backgroundTaskId, backgroundedToDeliverMessage:true}, a success result terminal_reason
//                             aborted_tools — and it finishes later as a background task (task_notification completed, then a wake turn).
//                             Any other "now" waits for the command, then ends the turn aborted_tools (TF 5.4)
//                       background: one background agent ("Index the berths": the level, then task_started is_backgrounded:true, an
//                             async_launched launch result), then the reply and the result. FAKE_CLAUDE_BG_MS later (default 1500) it
//                             finishes: task_updated completed, task_notification completed, background_tasks_changed, then the turn the
//                             CLI starts by itself (a wake turn, below). On /permission/i in the prompt it first asks to write
//                             berth-index.txt AFTER the turn's result — can_use_tool with agent_id, the background agent's ask 2.1.292
//                             sends (TF 5.4) — and finishes FAKE_CLAUDE_BG_MS after the answer; stop_task (or an undeclared interrupt) withdraws the ask
//                             (control_cancel_request) and stops it
//                       question: an AskUserQuestion call (a single-choice and a multi-select question) raised as can_use_tool with
//                             requires_user_interaction (asked in every mode but dontAsk); the allow's updatedInput.answers become the
//                             CLI's tool result text, none at all "The user did not answer the questions." (TF 5.5)
//                       todo: a TodoWrite call (1 completed, 1 in progress, 1 pending), its tool_result, then a short reply
//                       edit: an Edit call (no permission prompt) that really appends " // edited" to the first line of
//                             FAKE_CLAUDE_EDIT_FILE (cwd-relative, default src/app.ts; a missing file is a tool error), then a reply
//                       plan: writes a short plan as an assistant text block, then raises a real ExitPlanMode can_use_tool request whose
//                             permission_suggestions offer BOTH setMode acceptEdits AND setMode default (research §6). Approving applies
//                             the chosen setMode to the session mode; "keep planning" (deny) leaves it in plan and emits permission_denied.
//                       agents: launches SYNTHETIC background work — one sub-agent + one dynamic workflow (3 phases) — emitting real
//                             task_started / task_progress (workflow_progress) / task_notification / background_tasks_changed frames and
//                             writing journal.jsonl + agent .meta.json + a run snapshot under the session dir; the tasks stay running
//                             after the turn idles (so the session stays "running") and settle on the stop_task control request. If the
//                             prompt matches /permission/i, it also raises a Write permission (pending) so "awaiting" can win over them.
//                       monitors: launches ONE standalone background sub-agent ("Research berth pricing", type researcher; task_started /
//                             background_tasks_changed / task_progress + its .meta.json), replies "Started a researcher for: <prompt>",
//                             then a stepper APPENDS its transcript (subagents/agent-<id>.jsonl, isSidechain records, tool_use ids
//                             toolu_mon_<n>) in 13 steps: 1 WebSearch "harbor berth pricing", 2 its result (TF 5.16 text, three Links),
//                             3 WebFetch FAKE_CLAUDE_MONITOR_URL (default https://example.com/berths), 4 its markdown result, 5 a thinking
//                             block + Read <cwd>/src/berths.ts offset 6 limit 3 + the real lines, 6 an MCP call
//                             (mcp__harbor_docs__lookup_berth_rates, a name longer than the ACTIVITY tool column) + its result, then
//                             Read <cwd>/.env + a placeholder line,
//                             7 Grep freeBerths in <cwd>/src (content, -n) + the real matches, 8 Glob src/**/*.ts + the real files,
//                             9 WebFetch FAKE_CLAUDE_MONITOR_URL2 (default https://example.org/fees), 10 its result, 11 WebFetch
//                             http://192.168.1.1/admin, 12 its tool_use_error, 13 the final text (end_turn), then a `completed`
//                             task_notification and background_tasks_changed []. Pacing: FAKE_CLAUDE_MONITOR_GATE=<dir> writes step n only
//                             once <dir>/go-<n> exists, then creates <dir>/done-<n>; without it a step every FAKE_CLAUDE_MONITOR_STEP_MS
//                             (default 1500), steps 4 and 10 after FAKE_CLAUDE_MONITOR_FETCH_MS (default 4000). stop_task stops it (`stopped`).
//                       shells: CLI 2.1.292's background shells, a nested agent and runs (TF 5.8). The first prompt: an Agent call "Survey the
//                             berths" (researcher, run_in_background, effort 'high'; its .meta.json says effort too) whose forwarded frames
//                             (parent_tool_use_id = its call, agent_id, subagent_type, task_description) start a nested agent "Check the
//                             fees" (spawn_depth 2, parent_task_id; meta parentAgentId) and a shell "Watch the build" (local_bash,
//                             parent_task_id, owned_by_subagent), then a main-thread Bash "Start the dev server" (run_in_background;
//                             tool_use_result.backgroundTaskId), and the reply "Started the dev server and a researcher for: <prompt>". Every
//                             FAKE_CLAUDE_SHELL_STEP_MS (default 1000): step 1 the dev server prints its banner (ANSI colours; plus
//                             FAKE_CLAUDE_SHELL_FLOOD bytes of log lines) and the nested agent and the researcher's run end; step 2 the build
//                             prints "build ok", ends ("[exited with code 0]") and wakes the researcher (task_started again, a new run_id);
//                             step 3 that run ends; then one dev-server line per step (up to 200). Later prompts start nothing new: /resume/i
//                             sends SendMessage to the researcher (2.1.292's backfilled type/recipient/recipient_kind/content; the result
//                             {success, message, resumedAgentId}) and a new run whose tool_use_id is the SendMessage's, ending a step later;
//                             one with /\bagain\b/i that names `npm run dev` (MuxCode's "Ask Claude to start it again") starts the dev
//                             server again: a new main-thread Bash, run_in_background, its `timeout` the first "<n> ms" the prompt names
//                             (else 7200000), a new task, and the reply "Started the dev server again."; any other prompt gets
//                             "Noted: <prompt>". FAKE_CLAUDE_SHELL_TIMEOUT_MS gives the first dev server's Bash call that `timeout` (none by
//                             default: the 30-minute default applies). FAKE_CLAUDE_BG_LIMIT_MS stops the dev server that long after it started
//                             the way 2.1.292's background time limit does: "[killed]" on its output, task_updated killed, a `stopped`
//                             notification 'Background command "Start the dev server" was stopped after reaching its background time limit',
//                             the level, then a turn the CLI starts itself (a task-notification user record with <status>killed</status> and
//                             the CLI's <note>, no user frame, a reply, a result whose `origin` names the run). stop_task stops any of them.
//                       Background-task frames (every scenario) are 2.1.292's: run_id on every task_* frame and level entry,
//                       monotonic per task; a starting task joins the level before its task_started; a task ends with task_updated
//                       (completed | killed, end_time) -> task_notification -> background_tasks_changed, stop_task included.
//   .fake-usage.json    get_usage response (beats FAKE_USAGE_JSON); a bare rate_limits object is wrapped automatically
//   .fake-models.json   initialize/list_models models array (beats FAKE_MODELS_JSON); default: the 2.1.321 lineup (loadModels)
//   .fake-max-effort    organisation effort cap (low|medium|high|xhigh|max; beats FAKE_CLAUDE_MAX_EFFORT): get_settings applies at most it
//   .fake-hooks.json    hooks the profile has (beats FAKE_CLAUDE_HOOKS, JSON), reported as 2.1.284 reports them (TF 5.3; loadHooks):
//                       { "userPromptSubmit": { "block": "<reason>" } } the prompt never runs: system/informational (level warning,
//                             prevent_continuation, "UserPromptSubmit operation blocked by hook:\n<reason>\n\nOriginal prompt: <prompt>")
//                             with its system record (same uuid), no user record, and a result of num_turns 0 whose `result` is that text;
//                       { "userPromptSubmit": { "systemMessage": "<m>" } } system/informational level notice "UserPromptSubmit says:
//                             <m>" + its hook_system_message attachment (same uuid), then the turn as usual;
//                       { "stop": { "block": "<reason>" } } after the reply (ok scenario): a synthetic user frame "Stop hook
//                             feedback:\n<reason>\n" + its isMeta record (same uuid), system/notification stop-hook-error, then a second
//                             reply "Addressed the Stop hook: <reason>";
//                       { "stop": { "continue": false, "stopReason": "<r>" } } the result carries terminal_reason stop_hook_prevented;
//                             only the transcript's hook_stopped_continuation attachment names <r>
//
// Models (2.1.321, TF 5.6): the lineup is default / opus (Opus 5.5), fable (Fable 5.2), sonnet (Sonnet 5.5) and haiku (Haiku 5.5), each row
//   naming the id it runs (resolvedModel) and every row carrying supportsThinkingOff:false. `fable` runs claude-fable-5-2 on 2.1.321 (its row
//   captured signed out, TF 5.6); 2.1.292 to 2.1.319 ran claude-fable-5-1 there, 2.1.284 listed claude-fable-5-1 itself and 2.1.280
//   claude-fable-5-1[1m], and a 2.1.284 subscriber seven older rows besides (TF 5.6). A stored claude-fable-5-1[1m] or claude-fable-5-1 is no
//   row's value or resolvedModel in that lineup (a probe's catalog), so it runs as given: still Fable 5.1. A session on it lists a row of its
//   own, as 2.1.321 does: "Fable 5.1" (value and resolvedModel the id, no price, no fast mode) right after the Fable row (modelsFor; captured
//   for claude-fable-5-1, the same rule read from the binary for its [1m] form). A session runs the RESOLVED id: --model /
//   set_model `sonnet` runs claude-sonnet-5-5 and system/init, get_settings.applied.model and the transcript's assistant records say so;
//   `opus[1m]` runs claude-opus-5-5[1m]; no model runs the plan default, claude-opus-5-5. A value no row resolves runs as given
//   (`sonnet-5-5` is no alias). Each id has its own window and default effort (MODEL_CATALOG): 1M and medium for Opus 5.5, Sonnet 5.5 and
//   Fable 5.2, 1M and high for Sonnet 5 and Fable 5.1, 200k (ASSUMED, not measured) and medium for Haiku 5.5, 200k and high for an unknown id,
//   1M for any `[1m]` id. Haiku 5.5 lists all five effort levels (so it can run ultracode); Haiku 4.5 (2.1.292's `haiku`) is only
//   reachable by naming claude-haiku-4-5-20251001: as on the real CLI, a row for it is appended (initialize / list_models of a session on that
//   id) with no effort fields, and ultracode is unavailable there. Tests that need a model without effort or xhigh name that id, or use
//   FAKE_MODELS_JSON.
//
// Effort (verified against the pinned 2.1.273): --effort <low|medium|high|xhigh|max> (an unknown value warns on stderr and is ignored);
//   control request apply_flag_settings { settings: { effortLevel } } (null resets to the model's default, an unknown value is ignored);
//   get_settings -> { effective, sources, errors?, applied: { model, effort, advisor: null, ultracode } } (errors: the profile's
//   settings.json skipped whole — invalid JSON, not an object, or a non-number cleanupPeriodDays — else no key, TF 5.6).
//   applied.effort is the session level (default: the model's own, MODEL_CATALOG) downgraded for the model (no effort -> null; a level
//   the model lacks -> 'high'), then capped. system/init carries no effort field on stream-json (like the real CLI).
//
// Ultracode (SDK Settings.ultracode = standing workflow orchestration; session-scoped), as the pinned 2.1.284 does it (TF 5.10): control
//   request apply_flag_settings { settings: { ultracode } } (true = requested; null/false = off keeping the current effort). It never
//   touches the effort: { ultracode: true } keeps the session's level (2.1.280 forced xhigh), and a request carrying both keys applies both
//   ({ ultracode: true, effortLevel: 'low' } = low + ultracode). An effortLevel sent WITHOUT an ultracode key that moves the session's level
//   — null (the model default) included — turns ultracode off; one naming the current level leaves it; an unknown level changes neither.
//   get_settings reports applied.ultracode = requested AND available, applied.ultracodeRequested = the flag, applied.ultracodeAvailable =
//   workflows on (FAKE_CLAUDE_ULTRACODE_UNAVAILABLE unset) and a model whose row lists 'xhigh'. Over stream-json the real CLI never refuses:
//   an unavailable { ultracode: true } answers success and stays off. FAKE_CLAUDE_ULTRACODE_UNAVAILABLE=reject instead stands for a CLI
//   that refuses it with a control_response error "apply_flag_settings: ultracode is not available for this session (…)" (code
//   ultracode_unavailable; the Remote Control bridge's reply) and whose get_settings has no availability keys (as 2.1.280's had none), so
//   the host's lenient text match stays covered. { effortLevel: 'ultracode' } turns it on at xhigh. Turning it off always succeeds.
//   The profile's settings.json `"ultracode": true` (unless the file is skipped) starts the session with ultracode requested, at the
//   session's own level: --effort, else the model's default (2.1.284; 2.1.280 raised it to xhigh). set_model keeps the session's level and
//   the ultracode flag, so applied.ultracode follows the new model's availability with nothing else sent (TF 5.10's set_model rows).
//   .fake-subscription  subscription type string
//   .fake-logged-out    marker: treat the profile as signed out
//   .fake-auth-failure  revoked | expired | failed | time_limit (beats FAKE_CLAUDE_AUTH_FAILURE; default revoked): which of 2.1.292's
//                       texts a signed-in profile's `auth_failed` turn carries (authFailedText), always with error authentication_failed.
//                       time_limit is instead 2.1.318's ended login, which the CLI blanks (TF 1.6): the stored claude.ai login no longer
//                       counts (auth status: loggedIn false, authMethod none, loginExpiresAt null, exit 1), and every turn, any scenario,
//                       fails with the time-limit text an SDK host gets, refused before any request (no request id, api_error_status
//                       null, no credential_expires_at). A key or token in the env still signs in; `auth login` clears it
//   .fake-login-expires-at  an ISO instant, or `none` (beats FAKE_CLAUDE_LOGIN_EXPIRES_AT; default FAKE_LOGIN_EXPIRES_AT): when the
//                       stored claude.ai login ends (2.1.318+, TF 1.6), as `auth status` loginExpiresAt and every result's
//                       credential_expires_at say it (loginExpiresAt), for a claude.ai login only; `none` is a login the CLI cannot date
//   .fake-permission-flags  comma list (beats FAKE_CLAUDE_PERMISSION_FLAGS; re-read per ask) of the TF 5.5 flags the `permission`
//                       scenario's Write ask, the `plan` scenario's ExitPlanMode ask and every SDK server tool ask (sdkToolCall) carry, as
//                       2.1.292 emits them: `suppress` suppress_always_allow_rule; `default_to_no` default_to_no WITH suppress and
//                       requires_user_interaction (every source of it sets all three); `safety` a safety check the classifier may not
//                       approve (decision_reason "Dangerous rm operation on critical path: /", decision_reason_type safetyCheck,
//                       classifier_approvable false) WITH suppress, as the CLI derives it. The asks keep their permission_suggestions —
//                       the CLI never filters them by the flag. An allow's updatedPermissions on a suppressed ask go through the CLI's
//                       own narrow strip (only whole-tool allow rules for the asked tool are dropped); the rest applies (setMode).
//
// Env
//   FAKE_CLAUDE_SCENARIO, FAKE_CLAUDE_LIMIT_AFTER (default 1), FAKE_CLAUDE_LIMIT_TYPE (default five_hour),
//   FAKE_CLAUDE_NO_SEND_NOW (an older CLI, above), FAKE_CLAUDE_BASH_MS (default 4000), FAKE_CLAUDE_BG_MS (default 1500),
//   FAKE_CLAUDE_LIMIT_TEXT, FAKE_CLAUDE_DELAY_MS (default 5), FAKE_CLAUDE_SLOW_MS (default 5000),
//   FAKE_CLAUDE_INIT_DELAY_MS (the initialize answer waits this long; default 0),
//   FAKE_CLAUDE_SLOW_TICK_MS (default 200), FAKE_CLAUDE_RESUME_CACHE_TOKENS (default 9485),
//   FAKE_CLAUDE_HANG (comma list of control subtypes never answered, e.g. "get_usage"),
//   FAKE_CLAUDE_FAIL (comma list of control subtypes answered with a control_response error, as a CLI that lacks them, e.g. "list_models";
//     "get_task_output" is 2.1.284, which lacks it: the request otherwise answers as 2.1.292 does, see `shells`),
//   FAKE_CLAUDE_SHELL_STEP_MS, FAKE_CLAUDE_SHELL_FLOOD, FAKE_CLAUDE_BG_LIMIT_MS, FAKE_CLAUDE_SHELL_TIMEOUT_MS (the `shells` scenario's clock,
//     cut tail, time limit and the dev server's own `timeout`),
//   FAKE_CLAUDE_EXIT_ON_START (exit code; stderr FAKE_CLAUDE_EXIT_MESSAGE), FAKE_CLAUDE_DEFAULT_MODEL,
//   FAKE_CLAUDE_STARTUP_FAILURE (a startup_failure_reason, TF 5.15: a stream-json start fails the way 2.1.292's does — stderr, exit 1,
//     never an initialize answer — and writes the zeroed error_during_execution result naming the reason first ONLY when the child env
//     sets CLAUDE_CODE_STARTUP_FAILURE_RESULTS; the kill switch's five stderr lines for cli_version_too_old (requiring 2.1.300, above
//     VERSION), the proxy text naming HTTPS_PROXY and its value for proxy_invalid, 2.1.292's allowedProviders refusal of a claude.ai
//     sign-in (managed settings that allow only Amazon Bedrock) for provider_not_allowed, synthetic texts for the two 2.1.312 org_config_*
//     reasons and for 2.1.314's sandbox_required_unavailable, else FAKE_CLAUDE_STARTUP_FAILURE_TEXT),
//   FAKE_CLAUDE_MCP_CLIENT_PROTOCOL (the MCP protocol version the fake's sdk-control client asks an SDK MCP server for, default
//     2025-11-25 as 2.1.292 asks it, TF 5.14): a manifest captured with another version is `protocol_version_mismatch` and that server
//     handshakes live, asking this version (connectSdkServer),
//   FAKE_CLAUDE_UNKNOWN_COMMAND=reply (an unknown `/x` is answered "Unknown command: /x[. Did you mean /y?]" as a local command's output,
//     with local_command_outcome {kind:'unknown', suggestion} and no model turn, as 2.1.284 does when the server kill switch
//     tengu_polished_quill_killswitch is on (TF 5.6); unset, it goes to the model like any prompt),
//   FAKE_CLAUDE_AI_TITLE (after the first ok reply of a process, append an `ai-title` record with this title),
//   FAKE_CLAUDE_LOG (append one JSON line per invocation: argv, cwd, CLAUDE_CONFIG_DIR, CLAUDE_CODE_ENTRYPOINT, hasUser,
//     hasHome, leakedKeys = CLAUDE*/ANTHROPIC_* minus the recipe's own keys, plus GROK_*/XAI_*/GROVE_* and AI_AGENT/NODE_OPTIONS/DEBUG/
//     CODEX_HOME; pid),
//     plus effort = the --effort value or null, permissionMode = the --permission-mode value or null,
//     allowBypass = true when --allow-dangerously-skip-permissions (the bypass availability GATE) is present, and envKeys = the names
//     (never the values) of every variable in the child's env, sorted,
//   FAKE_CLAUDE_SET_MODE_ERROR (when non-empty, every control set_permission_mode returns a control_response error with this exact
//     text — used to exercise the host's revert-on-rejection path; the real §2 strings match /cannot set permission mode/i etc.),
//   FAKE_CLAUDE_ULTRACODE_UNAVAILABLE (when non-empty, ultracode cannot run on the session: get_settings reports ultracodeAvailable false
//     and enabling it answers success but stays off, as 2.1.284 does; the value `reject` refuses it with the "ultracode is not available"
//     error instead — exercises the host's ultracode revert + warn path either way),
//   FAKE_CLAUDE_FLAGS_LOG (append one JSON line { settings, pid } per apply_flag_settings control request, so tests assert the exact
//     wire shape, e.g. { ultracode: true } vs { ultracode: null }),
//   FAKE_CLAUDE_PERMISSION_FLAGS (see .fake-permission-flags), FAKE_CLAUDE_PERMISSIONS_LOG (append one JSON line { toolName, decision,
//     pid } per permission answer of the permission scenario's Write ask and of an SDK server tool ask, as the host sent it),
//   FAKE_CLAUDE_MCP_LOG (append one JSON line { server, handshake: 'none' | 'tools/list' | 'full', tools, failed?, pid } per SDK MCP
//     server connected: what went over mcp_message, and its tools verbatim, `_meta` included — e.g. a manifest replayed with no handshake),
//   FAKE_CLAUDE_STDIN_LOG (append every line a stream-json session reads from stdin, verbatim and in arrival order, blank and
//     unparsable lines included; no pid or framing is added, so the processes of one test share the file and each starts at its
//     `initialize`. The golden traces of tests/integration/sessions/goldens.test.ts are built from it),
//   FAKE_CLAUDE_HOLD_TURNS (a file path: while that file exists a queued turn waits to start, polled every 10 ms; control requests are
//     still answered at once and a "now" message still ends a running turn. A test holds the turn a spawn's first message starts, lets
//     the host's own start-up requests finish, then removes the file: what the turn emits never races them),
//   FAKE_USAGE_JSON, FAKE_MODELS_JSON, FAKE_CLAUDE_MAX_EFFORT, FAKE_CLAUDE_HOOKS (see .fake-hooks.json),
//   FAKE_LOGIN_AUTO_COMPLETE_MS (alias FAKE_LOGIN_DELAY_MS), FAKE_LOGIN_EMAIL, FAKE_LOGIN_ORG, FAKE_LOGIN_ORG_TYPE,
//   FAKE_LOGIN_ACCOUNT_UUID, FAKE_LOGIN_ORG_UUID, FAKE_LOGIN_DISPLAY_NAME, FAKE_LOGIN_RESULT (success|fail)
//
// Turns, priorities and stopping (stream-json; as probed on 2.1.292 and 2.1.284, TF 5.4 and 5.8)
//   capabilities: system/init carries 2.1.312's list (INIT_CAPABILITIES, interrupt_send_now_v1 among them), the initialize answer
//     ['ui_surface_v1', 'mcp_call_result_not_for_model_v1', 'mcp_call_check_permissions_v1'], hook_on_failure_supported and claude_code_version. FAKE_CLAUDE_NO_SEND_NOW=1 stands for an older CLI: no interrupt_send_now_v1, and "now" never moves a tool.
//   user frames queue by `priority`: now < next (the default) < later, first-in-first-out within one; a frame with a uuid gets
//     command_lifecycle {command_uuid, state} queued / started / completed, or cancelled when an interrupt or a "now" message ended its
//     turn. A "now" frame while a turn runs ends that turn: with origin {kind:'human'} and no slash command (2.1.292) a running `bash`
//     command moves to the background, a streaming reply is cut (success, terminal_reason aborted_streaming), a pending permission is
//     withdrawn (control_cancel_request, tool result "Tool permission request aborted", aborted_tools); otherwise a running command
//     finishes first. Never touches background work. Results carry user_message_uuids (the uuid of the input they ran), origin {kind:
//     'human'} for a person's input, and queued_turn_count (the person's messages still queued).
//   wake turns: when a background task of the `bash` or `background` scenario finishes (not when it is stopped), the CLI queues its
//     `<task-notification>` and runs a turn by itself: system/init, "Noted: <summary>", a result with origin {kind:'task-notification'} and
//     no user_message_uuids (a transcript user record with that origin). None once stdin is closed.
//   interrupt: aborts the running turn; without initialize.perTaskStopAffordance it also sweeps every running synthetic background agent
//     and workflow (`agents`, `monitors`, `background`, the `shells` researcher and nested agent with the researcher's build shell):
//     task_updated {status:'killed'}, a stopped task_notification, background_tasks_changed — at idle too. A main-thread background command
//     is spared, and so is everything when the flag was declared or the request is `send_now`.
//   session_state_changed: only when the env sets CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS or CLAUDE_CODE_SDK_READS_SESSION_STATE (the latter
//     adds sdk_host_only:true); its idle then waits for the last running background task, as 2.1.292 reports it. MuxCode's env sets neither.
//   stdin closed: exits 0 once idle — but while a background task runs it holds until the task ends or a SIGTERM (exit 143).
//
// Safety: refuses (exit 3) to touch any <real home>/.claude* profile or <real home>/.claude.json, whatever HOME says.
// It never opens a real browser: BROWSER unset means nothing is launched.

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import crypto from 'node:crypto';
import readline from 'node:readline';
import { spawn } from 'node:child_process';

const VERSION = '2.1.322';
const CLIENT_ID = '9d1c250a-e61b-44d9-88ed-5944d1962f5e';
const MANUAL_REDIRECT = 'https://platform.claude.com/oauth/code/callback';
const OAUTH_SCOPES =
  'org:create_api_key user:profile user:inference user:sessions:claude_code user:mcp_servers user:file_upload user:plugins';
const PERMISSION_MODES = ['acceptEdits', 'auto', 'bypassPermissions', 'default', 'dontAsk', 'plan'];
const ACCOUNT_CACHE_KEYS = [
  'oauthAccount', 'additionalModelOptionsCache', 'additionalModelOptionsAnsweredAt', 'additionalModelCostsCache',
  'modelAccessCache', 'orgModelDefaultCache', 'cachedArtifactRoster', 'lastSeenOrgDefaultUpdatedAt', 'clientDataCache',
  'clientDataCacheSlots', 'autoCompactWindowsCache', 'cachedUsageUtilization', 'githubWebConnectionStatusCache',
  'startupPrefetchedAt',
];

const env = process.env;
const ARGV = process.argv.slice(2);
const HOME = env.HOME || os.homedir();
const DELAY_MS = intEnv('FAKE_CLAUDE_DELAY_MS', 5);

// ---------------------------------------------------------------------------------------------------------------
// small utils

function intEnv(name, def) {
  const v = env[name];
  if (v === undefined || v === '') return def;
  const n = Number(v);
  return Number.isFinite(n) ? n : def;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const uuid = () => crypto.randomUUID();
const rand = (n = 12) => crypto.randomBytes(n).toString('base64url').replace(/[-_]/g, 'x').slice(0, n * 2);
const hex = (n) => crypto.randomBytes(Math.ceil(n / 2)).toString('hex').slice(0, n);
const b64url = (buf) => Buffer.from(buf).toString('base64url');
const isUuid = (s) => typeof s === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s);
/** A local_bash task id: `b` + 8 base36 (TF 5.8 task ids). */
const shellId = () => `b${Array.from(crypto.randomBytes(8), (b) => (b % 36).toString(36)).join('')}`;
/** get_task_output reads at most this many bytes, the end of the output (CLI 2.1.292). */
const TASK_OUTPUT_TAIL_BYTES = 8192;
/** The `shells` dev server's first output, colours and all (SYNTHETIC). */
const DEV_SERVER_BANNER =
  '\n> harbor@0.0.0 dev\n> vite\n\n  \x1b[32m\x1b[1mVITE\x1b[22m v5.4.2\x1b[39m  ready in \x1b[1m312\x1b[22m ms\n\n  \x1b[32m➜\x1b[39m  \x1b[1mLocal\x1b[22m:   \x1b[36mhttp://localhost:5173/\x1b[39m\n';
/** `n` bytes of numbered log lines (FAKE_CLAUDE_SHELL_FLOOD), so a tail can be cut. */
function floodLines(n) {
  let out = '';
  for (let i = 1; out.length < n; i++) out += `log line ${String(i).padStart(5, '0')} ${'.'.repeat(40)}\n`;
  return out.slice(0, n);
}

function uuidFrom(seed) {
  const h = crypto.createHash('sha256').update(seed).digest('hex');
  const variant = ((parseInt(h[16], 16) & 0x3) | 0x8).toString(16);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-${variant}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

// get_usage style ISO: microseconds + "+00:00" (TF 4.3)
function isoPy(ms) {
  const d = new Date(ms);
  return `${d.toISOString().slice(0, 19)}.${String(d.getUTCMilliseconds()).padStart(3, '0')}000+00:00`;
}
function parseIsoMs(s) {
  if (typeof s !== 'string' || !s) return null;
  const m = s.match(/^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d+))?(Z|[+-]\d{2}:?\d{2})?$/);
  if (!m) {
    const t = Date.parse(s);
    return Number.isFinite(t) ? t : null;
  }
  const frac = m[2] ? `.${m[2].slice(0, 3).padEnd(3, '0')}` : '';
  const t = Date.parse(`${m[1]}${frac}${m[3] ?? 'Z'}`);
  return Number.isFinite(t) ? t : null;
}

/** <configDir>/.fake-auth-failure, else FAKE_CLAUDE_AUTH_FAILURE: revoked | expired | failed | time_limit (see authFailedText). */
function authFailureKind() {
  return (readText(path.join(CONFIG_DIR, '.fake-auth-failure')) ?? env.FAKE_CLAUDE_AUTH_FAILURE ?? '').trim();
}

/**
 * A signed-in profile's `auth_failed` text, in a session that is not interactive (TF 1.6), as authFailureKind picks it: `revoked` (the
 * default) a revoked token (the terminal says "OAuth token revoked · Please run /login"), `expired` a session the CLI could not refresh
 * (the terminal: "Login expired · Please run /login"), `failed` any other 401, here the API's "Invalid bearer token" (the terminal: "Please
 * run /login · API Error: 401 Invalid bearer token"). `time_limit` is no text of a signed-in profile: it ends the login (loadAccount,
 * LOGIN_TIME_LIMIT_TEXT); a key or token from the env that is sent instead gets the revoked text here.
 */
function authFailedText() {
  const kind = authFailureKind();
  if (kind === 'expired') return 'Failed to authenticate: OAuth session expired and could not be refreshed';
  if (kind === 'failed') return 'Failed to authenticate. API Error: 401 Invalid bearer token';
  return 'Failed to authenticate: OAuth token revoked. Please log in again or contact your administrator.';
}

/**
 * 2.1.318's text for a stored claude.ai login whose refresh chain ended, as an SDK host (CLAUDE_CODE_ENTRYPOINT sdk-ts, MuxCode's) gets it
 * (TF 1.6; other hosts: "Failed to authenticate: this login reached its time limit · Sign in again to continue"; the terminal: "Login
 * reached its time limit · Please run /login"). The CLI says it before any request: it blanked the stored login when the chain ended.
 */
const LOGIN_TIME_LIMIT_TEXT = 'Failed to authenticate: this login reached its time limit and cannot be renewed. Run `claude auth login` to sign '
  + 'in again, or use `claude setup-token` and set CLAUDE_CODE_OAUTH_TOKEN for unattended jobs';

/** The fake's default sign-in end: a fixed placeholder far ahead, so no test's account reads as ending unless it asks to (TF 1.6). */
const FAKE_LOGIN_EXPIRES_AT = '2099-06-15T12:00:00.000Z';

/**
 * When the stored claude.ai login ends (2.1.318+, TF 1.6): <configDir>/.fake-login-expires-at, else FAKE_CLAUDE_LOGIN_EXPIRES_AT, else
 * FAKE_LOGIN_EXPIRES_AT; `none` is a login the CLI cannot date (null in `auth status`, no credential_expires_at on results). Only a stored
 * claude.ai login has one: null for a signed-out profile, an API key or a token from the env.
 */
function loginExpiresAt(acct) {
  if (!acct.oauthLoggedIn || acct.tokenOverride) return null;
  const v = (readText(path.join(CONFIG_DIR, '.fake-login-expires-at')) ?? env.FAKE_CLAUDE_LOGIN_EXPIRES_AT ?? FAKE_LOGIN_EXPIRES_AT).trim();
  return v && v !== 'none' ? v : null;
}

function readText(p) {
  try {
    return fs.readFileSync(p, 'utf8');
  } catch {
    return null;
  }
}
function readJson(p) {
  const t = readText(p);
  if (t == null) return null;
  try {
    return JSON.parse(t);
  } catch {
    return null;
  }
}
function writeJsonAtomic(p, obj) {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  const tmp = `${p}.fake-${process.pid}-${rand(4)}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(obj, null, 2)}\n`, { mode: 0o600 });
  fs.renameSync(tmp, p);
}
function exists(p) {
  try {
    fs.accessSync(p);
    return true;
  } catch {
    return false;
  }
}

let stdoutBroken = false;
process.stdout.on('error', () => {
  stdoutBroken = true;
});
function out(s) {
  if (!stdoutBroken) process.stdout.write(s);
}
function err(s) {
  process.stderr.write(s);
}

const exitHooks = [];
let exiting = false;
function finish(code) {
  if (exiting) return;
  exiting = true;
  for (const h of exitHooks) {
    try {
      h();
    } catch {
      /* ignore */
    }
  }
  // Pipes are async on macOS: let stdout drain before exiting.
  const done = () => process.exit(code);
  if (stdoutBroken) return done();
  process.stdout.write('', () => process.stderr.write('', done));
  setTimeout(done, 1000).unref();
}

// ---------------------------------------------------------------------------------------------------------------
// invocation log (FAKE_CLAUDE_LOG)

/** The value of `--flag v` / `--flag=v` in raw argv (before parseArgs runs), else undefined. */
function argValue(argv, flag) {
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === flag) return argv[i + 1];
    if (argv[i].startsWith(`${flag}=`)) return argv[i].slice(flag.length + 1);
  }
  return undefined;
}

function logInvocation() {
  const file = env.FAKE_CLAUDE_LOG;
  if (!file) return;
  // Keys the child env recipe may SET (TF 1.5); every other CLAUDE*/ANTHROPIC_* key, every GROK_*/XAI_*/GROVE_* key (a Claude child
  // gets none, TF 10.2), and the other keys ARCHITECTURE §0 rule 3 drops (AI_AGENT, NODE_OPTIONS, DEBUG, CODEX_HOME), counts as leaked.
  const allowed = new Set(['CLAUDE_CONFIG_DIR', 'CLAUDE_CODE_ENTRYPOINT', 'CLAUDE_AGENT_SDK_CLIENT_APP', 'CLAUDE_CODE_STARTUP_FAILURE_RESULTS']);
  const dropped = new Set(['AI_AGENT', 'NODE_OPTIONS', 'DEBUG', 'CODEX_HOME']);
  const leakedKeys = Object.keys(env)
    .filter((k) => ((/^CLAUDE|^ANTHROPIC_/.test(k) && !allowed.has(k)) || /^(GROK_|XAI_|GROVE_)/.test(k) || dropped.has(k)))
    .sort();
  const line = {
    argv: ARGV,
    cwd: process.cwd(),
    CLAUDE_CONFIG_DIR: Object.prototype.hasOwnProperty.call(env, 'CLAUDE_CONFIG_DIR') ? env.CLAUDE_CONFIG_DIR : null,
    // Allowed but still worth asserting: an inherited `cli` value means the env was not rebuilt (TF 1.5 sets sdk-ts).
    CLAUDE_CODE_ENTRYPOINT: env.CLAUDE_CODE_ENTRYPOINT ?? null,
    hasUser: env.USER !== undefined,
    hasHome: env.HOME !== undefined,
    leakedKeys,
    pid: process.pid,
    effort: argValue(ARGV, '--effort') ?? null,
    // Permission mode + the bypass availability GATE (research §Bypass): the flag is `--allow-dangerously-skip-permissions`, a boolean.
    permissionMode: argValue(ARGV, '--permission-mode') ?? null,
    allowBypass: ARGV.includes('--allow-dangerously-skip-permissions'),
    // Names only: the env MuxCode built (§0 rule 3), pinned by the golden traces without any value in it.
    envKeys: Object.keys(env).sort(),
  };
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, `${JSON.stringify(line)}\n`);
  } catch {
    /* ignore */
  }
}

/** FAKE_CLAUDE_FLAGS_LOG: one JSON line per apply_flag_settings control request, so tests assert the exact wire shape it received. */
function recordFlagSettings(settings) {
  const file = env.FAKE_CLAUDE_FLAGS_LOG;
  if (!file) return;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, `${JSON.stringify({ settings, pid: process.pid })}\n`);
  } catch {
    /* ignore */
  }
}

/** FAKE_CLAUDE_STDIN_LOG: one stdin line of a stream-json session, appended verbatim as it arrives (the golden traces). */
function recordStdinLine(line) {
  const file = env.FAKE_CLAUDE_STDIN_LOG;
  if (!file) return;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, `${line}\n`);
  } catch {
    /* ignore */
  }
}

/** FAKE_CLAUDE_PERMISSIONS_LOG: one JSON line per permission answer the host sent (to prove what reached the CLI). */
function recordPermissionAnswer(toolName, decision) {
  const file = env.FAKE_CLAUDE_PERMISSIONS_LOG;
  if (!file) return;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, `${JSON.stringify({ toolName, decision, pid: process.pid })}\n`);
  } catch {
    /* ignore */
  }
}

/**
 * FAKE_CLAUDE_MCP_LOG: one JSON line { server, handshake, tools, failed?, pid } per SDK MCP server the fake connects, so tests see what a
 * manifest gave it. `handshake` is what went over mcp_message: 'none' (the manifest replayed), 'tools/list' (only its initialize
 * replayed) or 'full'; `tools` are the tools it connected with, verbatim (each tool's `_meta` included).
 */
function recordSdkConnect(server, handshake, tools, failed) {
  const file = env.FAKE_CLAUDE_MCP_LOG;
  if (!file) return;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, `${JSON.stringify({ server, handshake, tools, ...(failed ? { failed: true } : {}), pid: process.pid })}\n`);
  } catch {
    /* ignore */
  }
}

// ---------------------------------------------------------------------------------------------------------------
// argv parsing (commander-like: "--flag value" and "--flag=value")

const VALUE_FLAGS = new Set([
  '--model', '--permission-mode', '--resume', '-r', '--session-id', '--permission-prompt-tool', '--settings',
  '--output-format', '--input-format', '--fallback-model', '--setting-sources', '--resume-session-at', '--max-turns',
  '--effort', '--thinking', '--max-thinking-tokens', '--allowedTools', '--allowed-tools', '--disallowedTools',
  '--disallowed-tools', '--tools', '--append-system-prompt', '--system-prompt', '--email', '--agents',
  '--debug-file', '--managed-settings', '--thinking-display', '--max-budget-usd', '--task-budget',
  '--resume-drops-turn', '--betas', '--json-schema', '--name', '--agent',
]);
const VARIADIC_FLAGS = new Set(['--add-dir', '--mcp-config', '--plugin-dir']);

function parseArgs(args) {
  const values = {};
  const multi = {};
  const bools = new Set();
  const positionals = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--') {
      positionals.push(...args.slice(i + 1));
      break;
    }
    if (a.startsWith('--') && a.includes('=')) {
      const k = a.slice(0, a.indexOf('='));
      const v = a.slice(a.indexOf('=') + 1);
      if (VARIADIC_FLAGS.has(k)) (multi[k] ??= []).push(v);
      else values[k] = v;
      continue;
    }
    if (VALUE_FLAGS.has(a)) {
      const v = args[i + 1];
      if (v === undefined || (v.startsWith('-') && v.length > 1)) {
        if (a === '--resume' || a === '-r') {
          values[a] = '';
          continue;
        }
        err(`error: option '${a} <value>' argument missing\n`);
        finish(1);
        return null;
      }
      values[a] = v;
      i++;
      continue;
    }
    if (VARIADIC_FLAGS.has(a)) {
      const list = (multi[a] ??= []);
      while (i + 1 < args.length && !args[i + 1].startsWith('-')) list.push(args[++i]);
      continue;
    }
    if (a.startsWith('-') && a.length > 1) {
      bools.add(a);
      continue;
    }
    positionals.push(a);
  }
  const get = (...names) => {
    for (const n of names) if (values[n] !== undefined) return values[n];
    return undefined;
  };
  return { values, multi, bools, positionals, get, has: (...names) => names.some((n) => bools.has(n)) };
}

// ---------------------------------------------------------------------------------------------------------------
// profile

const cfgRaw = env.CLAUDE_CONFIG_DIR;
const customDir = cfgRaw !== undefined && cfgRaw !== '';
const CONFIG_DIR = (customDir ? cfgRaw : path.join(HOME, '.claude')).normalize('NFC');

function globalConfigPath() {
  const legacy = path.join(CONFIG_DIR, '.config.json');
  if (exists(legacy)) return legacy;
  return customDir ? path.join(CONFIG_DIR, '.claude.json') : path.join(HOME, '.claude.json');
}

function realProfileGuard() {
  let realHome;
  try {
    realHome = os.userInfo().homedir;
  } catch {
    return;
  }
  if (!realHome) return;
  const isReal = (home, p) => {
    const rel = path.relative(home, p);
    return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel) && rel.split(path.sep)[0].startsWith('.claude');
  };
  const refuse = (target) => {
    err(`fake-claude: refusing to use real Claude profile ${target} (tests must use a temp HOME / CLAUDE_CONFIG_DIR)\n`);
    process.exit(3);
  };
  // Candidate paths computed lexically: <configDir> (which also holds a legacy .config.json) and the global config.
  // No filesystem access happens before the lexical check, so a real profile is never even stat'ed.
  const targets = [CONFIG_DIR, customDir ? path.join(CONFIG_DIR, '.claude.json') : path.join(HOME, '.claude.json')];
  const lexHome = path.resolve(realHome);
  for (const target of targets) if (isReal(lexHome, path.resolve(target))) refuse(target);
  // Then resolve symlinks (e.g. a temp dir that links into the real home).
  const norm = (p) => {
    try {
      return fs.realpathSync.native(p);
    } catch {
      return path.resolve(p);
    }
  };
  const rh = norm(realHome);
  for (const target of targets) if (isReal(rh, norm(target))) refuse(target);
}

function deriveSubscription(orgType) {
  switch (orgType) {
    case 'claude_max':
      return 'max';
    case 'claude_team':
      return 'team';
    case 'claude_enterprise':
      return 'enterprise';
    default:
      return 'pro';
  }
}
const SUBSCRIPTION_LABEL = { max: 'Claude Max', team: 'Claude Team', pro: 'Claude Pro', enterprise: 'Claude Enterprise' };

function loadAccount() {
  const gcPath = globalConfigPath();
  const gc = readJson(gcPath) || {};
  const oa = gc.oauthAccount && typeof gc.oauthAccount === 'object' ? gc.oauthAccount : null;
  const loggedOutMarker = exists(path.join(CONFIG_DIR, '.fake-logged-out'));
  const subFile = readText(path.join(CONFIG_DIR, '.fake-subscription'));
  const subscriptionType = subFile && subFile.trim() ? subFile.trim() : deriveSubscription(oa?.organizationType);
  const apiKeySource = env.ANTHROPIC_API_KEY ? 'ANTHROPIC_API_KEY' : undefined;
  const tokenOverride = env.ANTHROPIC_AUTH_TOKEN ? 'ANTHROPIC_AUTH_TOKEN' : env.CLAUDE_CODE_OAUTH_TOKEN ? 'CLAUDE_CODE_OAUTH_TOKEN' : undefined;
  // 2.1.318's ended login (TF 1.6): the CLI blanked the stored tokens, so the login no longer counts and has no date.
  const loginEnded = !!oa && !loggedOutMarker && authFailureKind() === 'time_limit';
  return {
    gcPath,
    gc,
    oa,
    loggedIn: (!!oa && !loggedOutMarker && !loginEnded) || !!apiKeySource || !!tokenOverride,
    oauthLoggedIn: !!oa && !loggedOutMarker && !loginEnded,
    loginEnded,
    subscriptionType,
    apiKeySource,
    tokenOverride,
  };
}

// ---------------------------------------------------------------------------------------------------------------
// TF 3.2 slug rule

function projectSlug(p) {
  const s = p.replace(/[^a-zA-Z0-9]/g, '-');
  if (s.length <= 200) return s;
  let h = 0;
  for (let i = 0; i < p.length; i++) h = ((h << 5) - h + p.charCodeAt(i)) | 0;
  return `${s.slice(0, 200)}-${Math.abs(h).toString(36)}`;
}

function realCwd() {
  try {
    return fs.realpathSync.native(process.cwd());
  } catch {
    return process.cwd();
  }
}

function gitBranch(dir) {
  let d = dir;
  for (;;) {
    const head = readText(path.join(d, '.git', 'HEAD'));
    if (head != null) {
      const m = head.match(/^ref: refs\/heads\/(.+)\s*$/);
      return m ? m[1].trim() : 'HEAD';
    }
    const parent = path.dirname(d);
    if (parent === d) return '';
    d = parent;
  }
}

// ---------------------------------------------------------------------------------------------------------------
// usage data (TF 4.3 get_usage; TF 4.2 rate_limit_event)

function defaultUsage(sub) {
  const now = Date.now();
  const fiveReset = Math.ceil((now + 2 * 3600e3 + 13 * 60e3) / 60e3) * 60e3;
  const weekReset = Math.ceil((now + 3 * 86400e3) / 3600e3) * 3600e3;
  const win = (u, r) => ({ utilization: u, resets_at: isoPy(r), limit_dollars: null, used_dollars: null, remaining_dollars: null, locked_reason: null });
  return {
    subscription_type: sub,
    rate_limits_available: true,
    rate_limits: {
      five_hour: win(12, fiveReset),
      seven_day: win(40, weekReset),
      seven_day_oauth_apps: null,
      seven_day_opus: null,
      seven_day_sonnet: null,
      model_scoped: [],
      limits: [
        { kind: 'session', group: 'session', percent: 12, severity: 'normal', resets_at: isoPy(fiveReset), scope: null, is_active: false },
        { kind: 'weekly_all', group: 'weekly', percent: 40, severity: 'normal', resets_at: isoPy(weekReset), scope: null, is_active: true },
      ],
      extra_usage: { is_enabled: false, monthly_limit: null, used_credits: null, utilization: null, currency: null },
      member_dashboard_available: false,
    },
    session: { total_cost_usd: 0, model_usage: {} },
    behaviors: null,
  };
}

function loadUsage(acct, session) {
  let u = readJson(path.join(CONFIG_DIR, '.fake-usage.json'));
  if (!u && env.FAKE_USAGE_JSON) {
    try {
      u = JSON.parse(env.FAKE_USAGE_JSON);
    } catch {
      u = null;
    }
  }
  if (u && !u.rate_limits && (u.five_hour || u.seven_day)) u = { subscription_type: acct.subscriptionType, rate_limits_available: true, rate_limits: u };
  if (!u) u = defaultUsage(acct.subscriptionType);
  u = structuredClone(u);
  if (!acct.oauthLoggedIn || acct.apiKeySource) {
    return { subscription_type: null, rate_limits_available: false, rate_limits: null, session: { total_cost_usd: 0, model_usage: {} }, behaviors: null };
  }
  if (session) {
    u.session = { ...(u.session || {}), total_cost_usd: round6(session.totalCost), model_usage: u.session?.model_usage ?? {} };
    if (session.limitedType && u.rate_limits && u.rate_limits[session.limitedType]) {
      u.rate_limits[session.limitedType].utilization = 100;
    }
  }
  return u;
}

// get_usage side effect (TF 4.3): write cachedUsageUtilization when the last write is >= 5 min old and accountUuid matches.
function cacheUsage(acct, usage) {
  if (!acct.oauthLoggedIn || !usage?.rate_limits_available || !usage.rate_limits) return;
  try {
    const gc = readJson(acct.gcPath);
    if (!gc?.oauthAccount) return;
    const prev = gc.cachedUsageUtilization;
    const sameAccount = !prev || prev.accountUuid === gc.oauthAccount.accountUuid;
    if (sameAccount && prev && Date.now() - (Number(prev.fetchedAtMs) || 0) < 5 * 60e3) return;
    gc.cachedUsageUtilization = { fetchedAtMs: Date.now(), accountUuid: gc.oauthAccount.accountUuid, utilization: usage.rate_limits };
    writeJsonAtomic(acct.gcPath, gc);
  } catch {
    /* best effort */
  }
}

function unifiedWindowsFrom(usage) {
  const rl = usage?.rate_limits || {};
  const now = Date.now();
  const windows = {};
  for (const k of ['five_hour', 'seven_day', 'seven_day_overage_included']) {
    const w = rl[k];
    const ms = w ? parseIsoMs(w.resets_at) : null;
    if (w && ms && ms > now && ms < now + 365 * 86400e3) {
      windows[k] = { utilization: (Number(w.utilization) || 0) / 100, resetsAt: Math.floor(ms / 1000) };
    }
  }
  return windows;
}

function limitResetSeconds(usage, type) {
  const w = usage?.rate_limits?.[type];
  const ms = w ? parseIsoMs(w.resets_at) : null;
  if (ms && ms > Date.now()) return Math.floor(ms / 1000);
  const ahead = type === 'five_hour' ? 2 * 3600 : 3 * 86400;
  return Math.ceil((Date.now() / 1000 + ahead) / 3600) * 3600;
}

function rateLimitInfo(usage, limitedType) {
  const unifiedWindows = unifiedWindowsFrom(usage);
  const base = { overageStatus: 'rejected', overageDisabledReason: 'org_level_disabled', isUsingOverage: false };
  if (limitedType) {
    const resetsAt = limitResetSeconds(usage, limitedType);
    if (['five_hour', 'seven_day', 'seven_day_overage_included'].includes(limitedType)) {
      unifiedWindows[limitedType] = { utilization: 1, resetsAt };
    }
    return { status: 'rejected', resetsAt, rateLimitType: limitedType, utilization: 1, ...base, unifiedWindows };
  }
  const five = unifiedWindows.five_hour;
  const week = unifiedWindows.seven_day;
  if (five && five.utilization >= 0.9) {
    return { status: 'allowed_warning', resetsAt: five.resetsAt, rateLimitType: 'five_hour', utilization: five.utilization, ...base, unifiedWindows };
  }
  if (week && week.utilization >= 0.75) {
    return { status: 'allowed_warning', resetsAt: week.resetsAt, rateLimitType: 'seven_day', utilization: week.utilization, ...base, unifiedWindows };
  }
  return {
    status: 'allowed',
    resetsAt: five?.resetsAt ?? limitResetSeconds(usage, 'five_hour'),
    rateLimitType: 'five_hour',
    ...base,
    unifiedWindows,
  };
}

const LIMIT_TEXT = {
  five_hour: "You've hit your 5-hour limit · resets 3pm (UTC)",
  seven_day: "You've hit your weekly limit · resets Sep 18 at 9pm (UTC)",
  seven_day_opus: "You've hit your Opus limit · resets Sep 18 at 9pm (UTC)",
  seven_day_sonnet: "You've hit your Sonnet limit · resets Sep 18 at 9pm (UTC)",
  // 2.1.292's text in a session that is not interactive (TF 4.2): the link is https://, the sentence ends ", to continue.".
  seven_day_overage_included: "You've reached your Fable limit. Switch to another model, or manage usage credits at https://claude.ai/settings/usage?from=cc_cli_limit_message, to continue.",
  overage: "You're out of extra usage · resets Oct 1 (UTC)",
};

function loadModels() {
  let m = readJson(path.join(CONFIG_DIR, '.fake-models.json'));
  if (!m && env.FAKE_MODELS_JSON) {
    try {
      m = JSON.parse(env.FAKE_MODELS_JSON);
    } catch {
      m = null;
    }
  }
  if (Array.isArray(m)) return m;
  // The CLI 2.1.321 lineup (TF 5.6), each row with the id it runs (resolvedModel): Opus 5.5 on `default` and `opus` (the row 2.1.283
  // renamed from `opus[1m]` "Opus (1M context)"), Fable 5.2 on `fable` (Fable 5.1 there from 2.1.292 to 2.1.319; 2.1.284 listed
  // `claude-fable-5-1`, signed out and for a subscriber, and a subscriber seven older rows besides, TF 5.6), Sonnet 5.5 on `sonnet`, Haiku
  // 5.5 on `haiku`. Verified with the 2.1.312 binary signed out, where the rows also carry a "· $x/$y per Mtok" price the subscriber lineup
  // of 2.1.280 did not: every row lists low..max with adaptive thinking and auto mode (Haiku 5.5 too, since 2.1.312), the Opus rows fast
  // mode too, and every row (2.1.312) supportsThinkingOff:false. The Fable 5.2 row is 2.1.321's, captured signed out (1M, $8/$40 per Mtok,
  // low..max, fast mode, default effort medium; TF 5.6).
  const effort = { supportsEffort: true, supportedEffortLevels: [...EFFORT_LEVELS], supportsAdaptiveThinking: true, supportsAutoMode: true, supportsThinkingOff: false };
  const opus = 'Opus 5.5 · Best for everyday, complex tasks · $4/$20 per Mtok';
  return [
    { value: 'default', resolvedModel: 'claude-opus-5-5', displayName: 'Default (recommended)', description: 'Use the default model (currently Opus 5.5) · $4/$20 per Mtok', ...effort, supportsFastMode: true },
    { value: 'opus', resolvedModel: 'claude-opus-5-5', displayName: 'Opus', description: opus, ...effort, supportsFastMode: true },
    { value: 'fable', resolvedModel: 'claude-fable-5-2', displayName: 'Fable', description: 'Fable 5.2 · Most capable for your hardest and longest-running tasks · $8/$40 per Mtok', ...effort, supportsFastMode: true },
    { value: 'sonnet', resolvedModel: 'claude-sonnet-5-5', displayName: 'Sonnet', description: 'Sonnet 5.5 · Efficient for routine tasks · $2/$10 per Mtok', ...effort },
    { value: 'haiku', resolvedModel: 'claude-haiku-5-5', displayName: 'Haiku', description: 'Haiku 5.5 · Fastest for quick answers · $0.10/$0.50 per Mtok ($0.50/$2.50 for prompts over 100k)', ...effort },
  ];
}

/** Haiku 4.5, which 2.1.312 no longer lists: naming it appends this row (no effort levels). The displayName is assumed. */
const LEGACY_HAIKU = 'claude-haiku-4-5-20251001';
const legacyHaikuRow = () => ({
  value: LEGACY_HAIKU, resolvedModel: LEGACY_HAIKU, displayName: 'Haiku 4.5', description: 'Haiku 4.5 · Fastest for quick answers', supportsThinkingOff: false,
});
/**
 * Fable 5.1, which 2.1.321's `fable` no longer runs: a session on its id (or the id's [1m] form) gets this row of its own (TF 5.6). Captured
 * for claude-fable-5-1: the catalog's name, its description without a price, low..max, no fast mode.
 */
const FABLE_5_1 = 'claude-fable-5-1';
const fable51Row = (value) => ({
  value, resolvedModel: value, displayName: 'Fable 5.1', description: 'Fable 5.1 · Most capable for your hardest and longest-running tasks',
  supportsEffort: true, supportedEffortLevels: [...EFFORT_LEVELS], supportsAdaptiveThinking: true, supportsAutoMode: true, supportsThinkingOff: false,
});
/**
 * The lineup plus the row a session's own model adds, as 2.1.321 adds it: Haiku 4.5's appended (de-duped by value), or Fable 5.1's right
 * after the last Fable row (the end when there is none) unless a row already names that id by value or resolvedModel, `[1m]` aside.
 */
function modelsFor(model) {
  const models = loadModels();
  if (model === LEGACY_HAIKU) return models.some((m) => m?.value === LEGACY_HAIKU) ? models : [...models, legacyHaikuRow()];
  const base = (v) => String(v ?? '').replace(ONE_M, '');
  if (typeof model !== 'string' || base(model) !== FABLE_5_1) return models;
  if (models.some((m) => base(m?.value) === FABLE_5_1 || base(m?.resolvedModel) === FABLE_5_1)) return models;
  let at = models.length;
  models.forEach((m, i) => {
    if (/^fable(\[1m\])?$/i.test(String(m?.value ?? '')) || String(m?.resolvedModel ?? m?.value ?? '').includes('claude-fable-')) at = i + 1;
  });
  return [...models.slice(0, at), fable51Row(model), ...models.slice(at)];
}

/** The hooks the header's .fake-hooks.json describes (beats FAKE_CLAUDE_HOOKS); {} when none or unreadable. Read on every turn. */
function loadHooks() {
  const fromFile = readJson(path.join(CONFIG_DIR, '.fake-hooks.json'));
  if (fromFile && typeof fromFile === 'object') return fromFile;
  if (env.FAKE_CLAUDE_HOOKS) {
    try {
      const parsed = JSON.parse(env.FAKE_CLAUDE_HOOKS);
      if (parsed && typeof parsed === 'object') return parsed;
    } catch { /* none */ }
  }
  return {};
}

/**
 * What each model id runs with on 2.1.284 and 2.1.312 (TF 5.6, measured through get_settings and get_context_usage): its context window and its
 * default effort. Sonnet 5.5, Opus 5.5 and Haiku 5.5 default to medium, Sonnet 5 and Fable 5.1 to high; the 1M models need no `[1m]`. Fable 5.2
 * (2.1.321's `fable`) is 1M and medium, measured the same way on 2.1.321, where a stored Fable 5.1 still runs 1M and high. Haiku 5.5 is 1M
 * too, measured signed out on 2.1.321 and 2.1.322 (it was assumed 200k until then), so Haiku 4.5 by id is the only 200k model here. An id
 * not here (`sonnet-5-5`, which is no alias, or a model this CLI does not know) runs with the unknown-model defaults: 200k and high.
 */
const MODEL_CATALOG = {
  'claude-opus-5-5': { window: 1_000_000, defaultEffort: 'medium' },
  'claude-sonnet-5-5': { window: 1_000_000, defaultEffort: 'medium' },
  'claude-sonnet-5': { window: 1_000_000, defaultEffort: 'high' },
  'claude-fable-5-2': { window: 1_000_000, defaultEffort: 'medium' },
  'claude-fable-5-1': { window: 1_000_000, defaultEffort: 'high' },   // what a stored claude-fable-5-1[1m] or claude-fable-5-1 still runs
  'claude-haiku-5-5': { window: 1_000_000, defaultEffort: 'medium' },   // measured signed out on 2.1.321 and 2.1.322 (TF 5.6; assumed 200k before)
  'claude-haiku-4-5-20251001': { window: 200_000, defaultEffort: null },
};
const ONE_M = /\[1m\]$/i;
function catalogEntry(model) {
  return MODEL_CATALOG[String(model ?? '').replace(ONE_M, '')];
}
/** get_context_usage's window for a session model: its catalog window, 1M for any `[1m]` id, else 200k. */
function modelWindow(model) {
  return ONE_M.test(String(model ?? '')) ? 1_000_000 : catalogEntry(model)?.window ?? 200_000;
}

/**
 * The id a `--model` / set_model value runs, as system/init, get_settings.applied.model and the transcript's assistant records name it
 * (2.1.284: `sonnet` → claude-sonnet-5-5, `opus[1m]` → claude-opus-5-5[1m], nothing / `default` → claude-opus-5-5). A value whose row
 * names a resolvedModel runs that, keeping a `[1m]` the value asked for; `X[1m]` without a row of its own takes X's row. A value no row
 * resolves (a full id, a model the list lacks, a custom .fake-models.json without resolvedModel) runs as given; `default` then runs Opus 5.5.
 */
function resolveModel(value) {
  const v = typeof value === 'string' && value ? value : 'default';
  const models = loadModels();
  const row = models.find((m) => m?.value === v) ?? (ONE_M.test(v) ? models.find((m) => m?.value === v.replace(ONE_M, '')) : undefined);
  const resolved = typeof row?.resolvedModel === 'string' && row.resolvedModel ? row.resolvedModel : undefined;
  if (!resolved) return v === 'default' ? 'claude-opus-5-5' : v;
  return ONE_M.test(v) && !ONE_M.test(resolved) ? `${resolved}[1m]` : resolved;
}

// ---------------------------------------------------------------------------------------------------------------
// effort (see the header)

const EFFORT_LEVELS = ['low', 'medium', 'high', 'xhigh', 'max'];
const isEffort = (v) => typeof v === 'string' && EFFORT_LEVELS.includes(v);

/**
 * The models row a session model refers to: same value, else the row that runs that id (resolvedModel, the plan default aside), else same
 * family (fable/opus/sonnet/haiku) and [1m] suffix, else same family.
 */
function modelRowFor(model) {
  const models = modelsFor(typeof model === 'string' ? model : '');
  const value = typeof model === 'string' ? model : '';
  const exact = models.find((m) => m?.value === value);
  if (exact) return exact;
  const resolved = models.find((m) => m?.value !== 'default' && m?.resolvedModel === value);
  if (resolved) return resolved;
  const family = (s) => ['fable', 'opus', 'sonnet', 'haiku'].find((f) => String(s).toLowerCase().includes(f));
  const f = family(value);
  if (!f) return undefined;
  const same = models.filter((m) => m?.value !== 'default' && family(m?.value) === f);
  const oneM = (s) => /\[1m\]$/i.test(String(s));
  return same.find((m) => oneM(m.value) === oneM(value)) ?? same[0];
}

/**
 * get_settings applied.effort: the session level (none: the model's own default — medium for Opus 5.5, Sonnet 5.5 and Fable 5.2, high for
 * Fable 5.1, Sonnet 5 and an unknown id, MODEL_CATALOG) downgraded for the model, then capped by the organisation.
 */
function appliedEffort(model, sessionLevel) {
  const row = modelRowFor(model);
  if (row && row.supportsEffort !== true && !Array.isArray(row.supportedEffortLevels)) return null;
  const supported = Array.isArray(row?.supportedEffortLevels) ? row.supportedEffortLevels.filter(isEffort) : ['low', 'medium', 'high'];
  if (supported.length === 0) return null;
  let level = isEffort(sessionLevel) ? sessionLevel : catalogEntry(model)?.defaultEffort ?? 'high';
  if (!supported.includes(level)) level = supported.includes('high') ? 'high' : supported[supported.length - 1];
  const capRaw = (readText(path.join(CONFIG_DIR, '.fake-max-effort')) ?? env.FAKE_CLAUDE_MAX_EFFORT ?? '').trim();
  if (isEffort(capRaw) && EFFORT_LEVELS.indexOf(level) > EFFORT_LEVELS.indexOf(capRaw)) level = capRaw;
  return level;
}

/**
 * Whether an effortLevel request moves the session's level (2.1.284's `Wun`, TF 5.10): a session level is compared with the level asked
 * for, also as the model would run it; the model's default (no session level) by what each resolves to.
 */
function effortMoves(model, sessionLevel, level) {
  if (isEffort(sessionLevel)) return !(level === sessionLevel || (isEffort(level) && appliedEffort(model, level) === sessionLevel));
  return appliedEffort(model, sessionLevel) !== appliedEffort(model, level);
}

/** 'unavailable' | 'reject' | '' — FAKE_CLAUDE_ULTRACODE_UNAVAILABLE (see the header). */
function ultracodeBlock() {
  const v = (env.FAKE_CLAUDE_ULTRACODE_UNAVAILABLE || '').trim();
  return !v ? '' : v === 'reject' ? 'reject' : 'unavailable';
}

/** get_settings applied.ultracodeAvailable (2.1.284): workflows on and a model that supports ultracode, i.e. its row lists 'xhigh'. */
function ultracodeAvailable(model) {
  if (ultracodeBlock()) return false;
  const row = modelRowFor(model);
  return !row || (Array.isArray(row.supportedEffortLevels) && row.supportedEffortLevels.includes('xhigh'));
}

/**
 * get_settings `errors` for the profile's settings.json (TF 5.6; 2.1.280 and 2.1.284 skip a file that fails validation WHOLE and say so
 * only here): invalid JSON or not an object -> path '', a `cleanupPeriodDays` that is not a number -> that key, each with the CLI's
 * unhelpful message; null when the file loads (or there is none), and get_settings then has no `errors` key at all, as 2.1.280 and 2.1.284
 * answer (TF 5.6). Only these two rules of the CLI's schema are emulated.
 */
function settingsErrors() {
  const file = path.join(CONFIG_DIR, 'settings.json');
  const text = readText(file);
  if (text === undefined || text === null) return null;
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = undefined;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return [{ file, path: '', message: 'Expected object, but received undefined' }];
  if ('cleanupPeriodDays' in parsed && typeof parsed.cleanupPeriodDays !== 'number') {
    return [{ file, path: 'cleanupPeriodDays', message: 'Expected number, but received undefined' }];
  }
  return null;
}

/** settings.json `"ultracode": true` (unless the file is skipped): 2.1.284 starts the session with ultracode requested, at its own level (TF 5.10). */
function settingsUltracode() {
  const s = settingsErrors() ? null : readJson(path.join(CONFIG_DIR, 'settings.json'));
  return !!s && s.ultracode === true;
}

/** The model a session without --model runs: FAKE_CLAUDE_DEFAULT_MODEL, else settings.json `model` (unless skipped), else the plan default; resolved. */
function defaultModel() {
  if (env.FAKE_CLAUDE_DEFAULT_MODEL) return resolveModel(env.FAKE_CLAUDE_DEFAULT_MODEL);
  const s = settingsErrors() ? null : readJson(path.join(CONFIG_DIR, 'settings.json'));
  if (s && typeof s.model === 'string' && s.model) return resolveModel(s.model);
  return resolveModel('default');
}

function currentScenario() {
  const f = readText(path.join(CONFIG_DIR, '.fake-scenario'));
  if (f && f.trim()) return f.trim();
  return env.FAKE_CLAUDE_SCENARIO || 'ok';
}

/**
 * The tail of a can_use_tool ask from its tool_use_id on, with the TF 5.5 flags of <configDir>/.fake-permission-flags, else
 * FAKE_CLAUDE_PERMISSION_FLAGS (a comma list of suppress | default_to_no | safety). Keys in 2.1.292's emission order: a safety check's
 * decision keys before tool_use_id, the flags after it; tool_use_id alone when the list is empty.
 */
function permissionTail(toolUseId) {
  const raw = readText(path.join(CONFIG_DIR, '.fake-permission-flags')) ?? env.FAKE_CLAUDE_PERMISSION_FLAGS ?? '';
  const set = new Set(raw.split(',').map((x) => x.trim()).filter(Boolean));
  const out = {};
  if (set.has('safety')) {
    out.decision_reason = 'Dangerous rm operation on critical path: /';
    out.decision_reason_type = 'safetyCheck';
    out.classifier_approvable = false;
  }
  out.tool_use_id = toolUseId;
  // classifier_approvable:false implies suppress (2.1.292's Man()); every default_to_no source also sets suppress and
  // requires_user_interaction (the Artifact tool's asks, the repository-trust question).
  if (set.has('suppress') || set.has('safety') || set.has('default_to_no')) out.suppress_always_allow_rule = true;
  if (set.has('default_to_no')) {
    out.default_to_no = true;
    out.requires_user_interaction = true;
  }
  return out;
}

/**
 * The updates an allow applies (TF 5.5): on a suppressed ask the CLI drops whole-tool allow rules (no ruleContent) for the asked tool,
 * and nothing else — a content rule, another tool's rule, addDirectories and setMode still apply.
 */
function appliedUpdates(updates, toolName, suppressed) {
  const list = Array.isArray(updates) ? updates : [];
  if (!suppressed) return list;
  return list.flatMap((u) => {
    if (!u || (u.type !== 'addRules' && u.type !== 'replaceRules') || u.behavior !== 'allow' || !Array.isArray(u.rules)) return [u];
    const rules = u.rules.filter((r) => !(r?.toolName === toolName && r?.ruleContent === undefined));
    return rules.length ? [{ ...u, rules }] : [];
  });
}

// ---------------------------------------------------------------------------------------------------------------
// transcripts (TF 3.1, 3.3, 3.4)

function readRecords(file) {
  const t = readText(file);
  if (t == null) return null;
  const recs = [];
  for (const line of t.split('\n')) {
    if (!line.trim()) continue;
    try {
      recs.push(JSON.parse(line));
    } catch {
      /* tolerate partial lines */
    }
  }
  return recs;
}

const CHAIN_TYPES = new Set(['user', 'assistant', 'attachment', 'system']);
function isChainRecord(r) {
  return r && typeof r === 'object' && typeof r.uuid === 'string' && CHAIN_TYPES.has(r.type);
}

// Leaf = newest non-sidechain chain record; walk parentUuid back (stops at a compact boundary).
function loadChain(records) {
  const chainRecs = records.filter(isChainRecord);
  const byUuid = new Map(chainRecs.map((r) => [r.uuid, r]));
  const leaf = [...chainRecs].reverse().find((r) => !r.isSidechain);
  if (!leaf) return [];
  const chain = [];
  const seen = new Set();
  let cur = leaf;
  while (cur && !seen.has(cur.uuid)) {
    seen.add(cur.uuid);
    chain.push(cur);
    cur = cur.parentUuid ? byUuid.get(cur.parentUuid) : undefined;
  }
  return chain.reverse();
}

function lastSessionId(records) {
  for (let i = records.length - 1; i >= 0; i--) {
    const r = records[i];
    if (isChainRecord(r) && typeof r.sessionId === 'string') return r.sessionId;
  }
  for (let i = records.length - 1; i >= 0; i--) if (typeof records[i]?.sessionId === 'string') return records[i].sessionId;
  return null;
}

function findTranscriptById(id, cwd) {
  const projects = path.join(CONFIG_DIR, 'projects');
  const slug = projectSlug(cwd);
  const direct = path.join(projects, slug, `${id}.jsonl`);
  if (exists(direct)) return direct;
  let dirs = [];
  try {
    dirs = fs.readdirSync(projects, { withFileTypes: true }).filter((d) => d.isDirectory() || d.isSymbolicLink()).map((d) => d.name);
  } catch {
    return null;
  }
  if (slug.length > 200) {
    for (const d of dirs) {
      if (d !== slug && d.startsWith(slug.slice(0, 200))) {
        const p = path.join(projects, d, `${id}.jsonl`);
        if (exists(p)) return p;
      }
    }
  }
  // Cross-project scan: only if exactly one match, and only compact JSON is detected (TF 3.3).
  const matches = [];
  for (const d of dirs) {
    const p = path.join(projects, d, `${id}.jsonl`);
    const t = readText(p);
    if (t != null && t.includes(`"sessionId":"${id}"`)) matches.push(p);
  }
  return matches.length === 1 ? matches[0] : null;
}

function userText(content) {
  if (typeof content === 'string') return { text: content, images: 0, toolResultOnly: false };
  if (!Array.isArray(content)) return { text: '', images: 0, toolResultOnly: false };
  let text = '';
  let images = 0;
  let toolResults = 0;
  for (const b of content) {
    if (b?.type === 'text') text += (text ? '\n' : '') + (b.text ?? '');
    else if (b?.type === 'image') images++;
    else if (b?.type === 'tool_result') toolResults++;
  }
  return { text, images, toolResultOnly: toolResults > 0 && !text };
}

class Session {
  constructor(o) {
    this.sid = o.sid;
    this.cwd = o.cwd;
    this.transcriptPath = o.transcriptPath;
    this.chain = o.chain ?? []; // records already on disk (resume) or to be copied (fork)
    this.initialWrite = o.initialWrite ?? null; // records to write when the file is first materialized
    this.materialized = false;
    this.lastUuid = this.chain.length ? this.chain[this.chain.length - 1].uuid : null;
    this.resumed = !!o.resumed;
    this.crossProfile = !!o.crossProfile;
    this.noPersist = !!o.noPersist; // --no-session-persistence: the chain lives in memory only, no transcript is written
    this.written = [];
    this.pendingMeta = [];
    this.entrypoint = env.CLAUDE_CODE_ENTRYPOINT || o.defaultEntrypoint || 'cli';
    this.branch = gitBranch(this.cwd);
    this.model = o.model;
    this.permissionMode = o.permissionMode;
    this.stdioPermissions = !!o.stdioPermissions;
    this.partial = !!o.partial;
    this.totalCost = 0;
    this.turns = 0;
    this.okTurns = 0;
    this.resultCount = 0;
    this.limitedType = null;
    this.lastContextTokens = 0;
    this.permissionDenials = [];
    this.apiErrorTailPending = false;
    const last = this.chain[this.chain.length - 1];
    if (this.resumed && last && last.type === 'assistant' && last.isApiErrorMessage) this.apiErrorTailPending = true;
  }

  materialize() {
    if (this.materialized) return;
    if (this.noPersist) {
      this.materialized = true;
      this.pendingMeta.length = 0;
      return;
    }
    fs.mkdirSync(path.dirname(this.transcriptPath), { recursive: true });
    fs.mkdirSync(path.join(CONFIG_DIR, 'projects', projectSlug(this.cwd), 'memory'), { recursive: true });
    if (this.initialWrite && !exists(this.transcriptPath)) {
      fs.writeFileSync(this.transcriptPath, this.initialWrite.map((r) => `${JSON.stringify(r)}\n`).join(''));
    }
    this.materialized = true;
    for (const m of this.pendingMeta.splice(0)) this.appendMeta(m);
  }

  base(type) {
    return {
      parentUuid: this.lastUuid,
      isSidechain: false,
      userType: 'external',
      cwd: this.cwd,
      sessionId: this.sid,
      version: VERSION,
      gitBranch: this.branch,
      entrypoint: this.entrypoint,
      type,
    };
  }

  append(type, fields) {
    this.materialize();
    const rec = { ...this.base(type), ...fields, uuid: uuid(), timestamp: new Date().toISOString() };
    if (!this.noPersist) fs.appendFileSync(this.transcriptPath, `${JSON.stringify(rec)}\n`);
    this.lastUuid = rec.uuid;
    this.written.push(rec);
    return rec;
  }

  appendMeta(rec) {
    if (!this.materialized) {
      this.pendingMeta.push(rec);
      return;
    }
    if (!this.noPersist) fs.appendFileSync(this.transcriptPath, `${JSON.stringify(rec)}\n`);
  }

  allChain() {
    return [...this.chain, ...this.written];
  }

  // Earliest user record in the loaded chain that mentions "codeword"; returns the word after it.
  recallCodeword(excludeUuid) {
    for (const r of this.allChain()) {
      if (r.type !== 'user' || r.uuid === excludeUuid) continue;
      const { text } = userText(r.message?.content);
      const m = text.match(/codeword\b\s*(?:is\b|was\b|=|:)?\s*["'“‘]?([A-Za-z0-9][A-Za-z0-9_-]*)/i);
      if (m) return m[1];
    }
    return null;
  }
}

// Resolve --resume/--fork-session/--session-id into a Session. Returns { session } or { notFound }.
function resolveSession(args, o) {
  const cwd = realCwd();
  const resumeVal = args.get('--resume', '-r');
  const fork = args.has('--fork-session');
  const sessionIdFlag = args.get('--session-id');
  const cont = args.has('--continue', '-c');
  const common = {
    cwd,
    model: o.model,
    permissionMode: o.permissionMode,
    stdioPermissions: o.stdioPermissions,
    partial: o.partial,
    defaultEntrypoint: o.defaultEntrypoint,
    noPersist: args.has('--no-session-persistence'),
  };
  const slugDir = path.join(CONFIG_DIR, 'projects', projectSlug(cwd));

  if (sessionIdFlag !== undefined) {
    if ((resumeVal !== undefined || cont) && !fork) {
      err('Error: --session-id can only be used with --continue or --resume if --fork-session is also specified.\n');
      return { exit: 1 };
    }
    if (!isUuid(sessionIdFlag)) {
      err('Error: Invalid session ID. Must be a valid UUID.\n');
      return { exit: 1 };
    }
    if (exists(path.join(slugDir, `${sessionIdFlag}.jsonl`))) {
      err(`Error: Session ID ${sessionIdFlag} is already in use.\n`);
      return { exit: 1 };
    }
  }

  let sourcePath = null;
  let wanted = resumeVal;
  if (resumeVal !== undefined) {
    if (resumeVal === '') {
      err('Error: --resume requires a session id or transcript path in non-interactive mode.\n');
      return { exit: 1 };
    }
    if (path.isAbsolute(resumeVal) || resumeVal.endsWith('.jsonl')) {
      const abs = path.resolve(resumeVal);
      sourcePath = exists(abs) ? abs : null;
    } else {
      sourcePath = findTranscriptById(resumeVal, cwd);
    }
  } else if (cont) {
    try {
      const files = fs
        .readdirSync(slugDir)
        .filter((f) => f.endsWith('.jsonl'))
        .map((f) => ({ f, m: fs.statSync(path.join(slugDir, f)).mtimeMs }))
        .sort((a, b) => b.m - a.m);
      if (files.length) sourcePath = path.join(slugDir, files[0].f);
    } catch {
      /* none */
    }
    wanted = '(most recent)';
    if (!sourcePath) {
      err('No conversation found to continue\n');
      return { exit: 1, notFound: null };
    }
  }

  if (resumeVal === undefined && !cont) {
    const sid = sessionIdFlag ?? uuid();
    return { session: new Session({ ...common, sid, transcriptPath: path.join(slugDir, `${sid}.jsonl`) }) };
  }

  const records = sourcePath ? readRecords(sourcePath) : null;
  const srcSid = records ? lastSessionId(records) : null;
  if (!records || !srcSid) return { notFound: wanted };
  const chain = loadChain(records);
  const real = (p) => {
    try {
      return fs.realpathSync.native(p);
    } catch {
      return path.resolve(p);
    }
  };
  const crossProfile = !real(sourcePath).startsWith(real(CONFIG_DIR) + path.sep);

  if (fork) {
    const sid = sessionIdFlag ?? uuid();
    const copied = chain.map((r) => ({ ...r, sessionId: sid, cwd }));
    return {
      session: new Session({
        ...common,
        sid,
        transcriptPath: path.join(slugDir, `${sid}.jsonl`),
        chain: copied,
        initialWrite: copied,
        resumed: true,
        crossProfile,
      }),
    };
  }
  if (path.basename(sourcePath) === `${srcSid}.jsonl`) {
    // Resume in place: append to the same file, keep the session id.
    return { session: new Session({ ...common, sid: srcSid, transcriptPath: sourcePath, chain, resumed: true, crossProfile }) };
  }
  // Basename mismatch: write dirname/<sid>.jsonl with the re-serialized chain (cwd rewritten).
  const target = path.join(path.dirname(sourcePath), `${srcSid}.jsonl`);
  const copied = chain.map((r) => ({ ...r, cwd }));
  return {
    session: new Session({ ...common, sid: srcSid, transcriptPath: target, chain: copied, initialWrite: copied, resumed: true, crossProfile }),
  };
}

// ---------------------------------------------------------------------------------------------------------------
// sessions/<pid>.json registry

function registerLiveSession(session, kind) {
  const dir = path.join(CONFIG_DIR, 'sessions');
  const file = path.join(dir, `${process.pid}.json`);
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      file,
      `${JSON.stringify({ pid: process.pid, sessionId: session.sid, cwd: session.cwd, startedAt: Date.now(), kind, entrypoint: session.entrypoint, version: VERSION })}\n`,
    );
  } catch {
    /* ignore */
  }
  exitHooks.push(() => {
    try {
      fs.unlinkSync(file);
    } catch {
      /* ignore */
    }
  });
}

function installSignalHandlers() {
  for (const [sig, code] of [
    ['SIGTERM', 143],
    ['SIGINT', 130],
    ['SIGHUP', 129],
  ]) {
    process.on(sig, () => finish(code));
  }
  process.on('exit', () => {
    if (!exiting) for (const h of exitHooks) {
      try {
        h();
      } catch {
        /* ignore */
      }
    }
  });
}

// ---------------------------------------------------------------------------------------------------------------
// turn engine (shared by stream-json, print and interactive modes)

class Aborted extends Error {}

class Turn {
  constructor() {
    this.aborted = false;
    this.listeners = [];
    /** A `priority: "now"` message ended this turn early (TF 5.4): `{ move }`, see preempt. */
    this.preempted = null;
    /** A foreground tool (the `bash` scenario's command) is running: a "now" that does not move it waits for it. */
    this.holdingTool = false;
    /** Set by the running foreground tool: moves it to the background (2.1.292's send now). */
    this.onPreempt = null;
  }
  abort() {
    if (this.aborted) return;
    this.aborted = true;
    for (const l of this.listeners.splice(0)) l();
  }
  /**
   * A `priority: "now"` message arrived while this turn runs (TF 5.4). `move`: a person's message on 2.1.292 (origin human, no slash
   * command): a running foreground command moves to the background and the turn ends at once (aborted_tools), a streaming reply is cut
   * (aborted_streaming), a pending permission is withdrawn. Otherwise (no origin, a slash command, FAKE_CLAUDE_NO_SEND_NOW) the command
   * runs to its end first; the turn still ends there. Never touches background work.
   */
  preempt(o) {
    if (this.preempted || this.aborted) return;
    this.preempted = o;
    if (this.holdingTool) {
      if (o.move && this.onPreempt) this.onPreempt();
      return;
    }
    this.abort();
  }
  onAbort(fn) {
    if (this.aborted) fn();
    else this.listeners.push(fn);
  }
  async pause(ms = DELAY_MS) {
    if (this.aborted) throw new Aborted();
    await new Promise((resolve) => {
      const t = setTimeout(resolve, ms);
      this.onAbort(() => {
        clearTimeout(t);
        resolve();
      });
    });
    if (this.aborted) throw new Aborted();
  }
}

function round6(n) {
  return Math.round(n * 1e6) / 1e6;
}

const TOOLS = [
  'Task', 'Bash', 'Glob', 'Grep', 'ExitPlanMode', 'Read', 'Edit', 'Write', 'NotebookEdit', 'WebFetch', 'TodoWrite',
  'WebSearch', 'BashOutput', 'KillShell', 'SlashCommand',
];
// The capabilities 2.1.312 advertises (TF 5.3, probed 2026-10-28): system/init's list, and the initialize answer's (2.1.292's was
// ['ui_surface_v1'] alone, 2.1.284's had none there). FAKE_CLAUDE_NO_SEND_NOW stands for an older CLI: no interrupt_send_now_v1, and a
// "now" message never moves a running tool to the background (TF 5.4).
const INIT_CAPABILITIES = [
  'interrupt_receipt_v1', 'interrupt_cancel_queued_v1', 'interrupt_send_now_v1', 'interrupt_requeue_taken_v1', 'msg_lifecycle_v1',
  'request_marker_lists_v1', 'ask_user_question_unanswered_v1', 'lifecycle_wakeup_source_v1', 'sdk_mcp_tools_list_changed',
  'sdk_mcp_manifests', 'mcp_read_resource_v1', 'mcp_tool_ui_meta_v1', 'ui_surface_v1', 'mcp_call_result_not_for_model_v1',
  'mcp_call_check_permissions_v1',   // since 2.1.319 (TF 8.4): mcp_call's check_permissions; MuxCode reads none of them
];
const INITIALIZE_CAPABILITIES = ['ui_surface_v1', 'mcp_call_result_not_for_model_v1', 'mcp_call_check_permissions_v1'];
const sendNowOn = () => !envTruthy(env.FAKE_CLAUDE_NO_SEND_NOW);
/** session_state_changed only when the env opts in (TF 5.3): MuxCode's never does. */
const stateEventsOn = () => envTruthy(env.CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS) || envTruthy(env.CLAUDE_CODE_SDK_READS_SESSION_STATE);
/** Queue order of a stdin `user` frame's priority (TF 5.4): now < next (the default) < later, first-in-first-out within one. */
const PRIORITY_RANK = { now: 0, next: 1, later: 2 };
const SLASH_COMMANDS = ['clear', 'code-review', 'compact', 'context', 'init', 'security-review', 'usage'];
// Claude in Chrome (TF 5.13): with --chrome the CLI wires its in-process `claude-in-chrome` MCP server. The fake lists that server and its
// tools, answers `mcp_call` list_connected_browsers / select_browser (browsers from FAKE_CLAUDE_CHROME_BROWSERS, a JSON array; default one
// Chrome; `[]` = none connected) and plays the `chrome` scenario: navigate, then a screenshot, each asking per site unless allowed.
// FAKE_CLAUDE_CHROME_UNWIRED: --chrome is accepted but not wired (as for an account without a claude.ai sign-in).
const CHROME_SERVER = 'claude-in-chrome';
const CHROME_TOOLS = [
  'navigate', 'computer', 'find', 'read_page', 'form_input', 'get_page_text', 'javascript_tool', 'tabs_context_mcp', 'tabs_create_mcp',
  'tabs_close_mcp', 'list_connected_browsers', 'select_browser', 'switch_browser',
].map((t) => `mcp__${CHROME_SERVER}__${t}`);
const CHROME_NOT_CONNECTED = 'Browser extension is not connected. Please ensure the Claude browser extension is installed and running (https://claude.ai/chrome), and that you are logged into claude.ai with the same account as Claude Code.';
const CHROME_SCREENSHOT_PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAQAAAADCAIAAAA7ljmRAAAAEElEQVR4nGO4WR4ORww4OQCI9BPV/7AqoAAAAABJRU5ErkJggg==';

function chromeWired(args) {
  return args.has('--chrome') && !(env.FAKE_CLAUDE_CHROME_UNWIRED || '').trim();
}

function chromeBrowsers() {
  const raw = (env.FAKE_CLAUDE_CHROME_BROWSERS || '').trim();
  if (!raw) return [{ deviceId: 'fake-chrome-1', name: 'Chrome', osPlatform: 'macOS', connectedAt: Date.now(), isLocal: true }];
  try {
    const list = JSON.parse(raw);
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}
// initialize.commands (SDK SlashCommand; CLI 2.1.273 lists names without "/", an empty argumentHint as "", and folds /cost and /stats into
// usage and /review into code-review as aliases). Already filtered to what a stream-json session can run.
const COMMANDS = [
  { name: 'clear', description: 'Clear conversation history and free up context', argumentHint: '', aliases: ['reset', 'new'] },
  { name: 'code-review', description: 'Review a pull request', argumentHint: '', aliases: ['review'] },
  { name: 'compact', description: 'Clear conversation history but keep a summary in context', argumentHint: '<optional custom summarization instructions>' },
  { name: 'context', description: 'Visualize current context usage as a colored grid', argumentHint: '' },
  // New in 2.1.284 (TF 5.6): a local command a stream-json session can run. MuxCode neither offers nor sends it (shared/slashCommands).
  { name: 'focus', description: 'Toggle focus view: just your prompt, summary, and response', argumentHint: '[on|off]' },
  { name: 'init', description: 'Initialize a new CLAUDE.md file with codebase documentation', argumentHint: '' },
  { name: 'security-review', description: 'Complete a security review of the pending changes on the current branch', argumentHint: '' },
  { name: 'usage', description: 'Show plan usage limits', argumentHint: '', aliases: ['cost', 'stats'] },
];

/** The built-in (or alias) nearest to `name` within 2 edits, as 2.1.284's "Did you mean /y?" suggests one; undefined when none is. */
function nearestCommand(name) {
  const distance = (a, b) => {
    const row = Array.from({ length: b.length + 1 }, (_, j) => j);
    for (let i = 1; i <= a.length; i++) {
      let prev = row[0];
      row[0] = i;
      for (let j = 1; j <= b.length; j++) {
        const next = Math.min(row[j] + 1, row[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
        prev = row[j];
        row[j] = next;
      }
    }
    return row[b.length];
  };
  let best;
  for (const c of COMMANDS) {
    for (const n of [c.name, ...(c.aliases ?? [])]) {
      const d = distance(name, n);
      if (d <= 2 && (!best || d < best.d)) best = { n, d };
    }
  }
  return best?.n;
}

/**
 * initialize.commands with the custom commands and skills first (TF 5.6, as CLI 2.1.273 lists them): skills from <configDir>/skills
 * "(user)", then .claude/skills from the cwd up to the git root (never $HOME) and from each --add-dir "(project)"; then .claude/commands
 * from the same places sorted by name. A command is named by its path under commands/ with ":" for "/", a skill by its frontmatter `name`
 * else its folder; the description is the frontmatter `description`, else the first body line without "# " (100 chars), else "Custom
 * command" / "Skill"; `argument-hint` becomes argumentHint; `user-invocable` other than true hides it. The first of a name wins, custom
 * entries ahead of the built-ins. Not emulated: plugins, managed folders, the worktree fallback to the main checkout.
 */
function commandList(args) {
  const read = (file) => {
    let text;
    try {
      text = fs.readFileSync(file, 'utf8');
    } catch {
      return undefined;
    }
    const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text);
    const fields = {};
    for (const line of m ? m[1].split(/\r?\n/) : []) {
      const i = line.indexOf(':');
      if (i > 0) fields[line.slice(0, i).trim()] = line.slice(i + 1).trim().replace(/^(["'])(.*)\1$/, '$2');
    }
    const body = m ? text.slice(m[0].length) : text;
    const first = body.split(/\r?\n/).map((l) => l.trim()).find(Boolean)?.replace(/^#+\s*/, '').slice(0, 100);
    return { fields, first };
  };
  const isDir = (p) => {
    try {
      return fs.statSync(p).isDirectory();
    } catch {
      return false;
    }
  };
  const entry = (name, info, fallback, source) => {
    if (!info || (info.fields['user-invocable'] !== undefined && info.fields['user-invocable'] !== 'true')) return undefined;
    return { name, description: `${info.fields.description || info.first || fallback} (${source})`, argumentHint: info.fields['argument-hint'] ?? '' };
  };
  const skillsIn = (dir, source) => (isDir(dir) ? fs.readdirSync(dir).sort() : [])
    .map((folder) => {
      const info = read(path.join(dir, folder, 'SKILL.md'));
      return entry(info?.fields.name || folder, info, 'Skill', source);
    })
    .filter(Boolean);
  const commandsIn = (dir, source, prefix = '') => (isDir(dir) ? fs.readdirSync(dir).sort() : []).flatMap((name) => {
    const abs = path.join(dir, name);
    if (isDir(abs)) return commandsIn(abs, source, `${prefix}${name}:`);
    return name.endsWith('.md') ? [entry(`${prefix}${name.slice(0, -3)}`, read(abs), 'Custom command', source)].filter(Boolean) : [];
  });

  const projectDirs = [];
  let cwd = process.cwd();
  try {
    cwd = fs.realpathSync(cwd);
  } catch {
    /* keep it */
  }
  let home = HOME;
  try {
    home = fs.realpathSync(HOME);
  } catch {
    /* keep it */
  }
  const underHome = cwd === home || cwd.startsWith(`${home}${path.sep}`);
  for (let dir = cwd; !(underHome && dir === home);) {
    projectDirs.push(dir);
    if (fs.existsSync(path.join(dir, '.git'))) break;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  projectDirs.push(...(args?.multi['--add-dir'] ?? []));
  const custom = [
    ...skillsIn(path.join(CONFIG_DIR, 'skills'), 'user'),
    ...projectDirs.flatMap((d) => skillsIn(path.join(d, '.claude', 'skills'), 'project')),
    ...[...commandsIn(path.join(CONFIG_DIR, 'commands'), 'user'), ...projectDirs.flatMap((d) => commandsIn(path.join(d, '.claude', 'commands'), 'project'))]
      .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)),
  ];
  const seen = new Set();
  return [...custom, ...COMMANDS].filter((c) => !seen.has(c.name) && seen.add(c.name));
}

/**
 * Built-in commands that only a terminal can run (TF 5.6): not listed, and over stream-json answered "/x isn't available in this
 * environment." without a model call (2.1.284: local_command_outcome {kind:'unavailable_headless'}).
 */
const TERMINAL_ONLY_COMMANDS = ['theme'];

/** The isMeta user record 2.1.284 writes before the typed line of a local command that ran (TF 5.6; `$ae()` in the binary). */
const LOCAL_COMMAND_CAVEAT = '<local-command-caveat>Caveat: The messages below were generated by the user while running local commands. DO NOT respond to these messages or otherwise consider them in your response unless the user explicitly asks you to.</local-command-caveat>';

/** Local commands run without a model call (TF 5.6): their output is what the CLI echoes back (synthetic text). */
const LOCAL_COMMAND_OUTPUT = {
  context: (S) => `## Context Usage\n\n**Model:** ${S.model}\n**Tokens:** ${Math.round((S.lastContextTokens || 13000) / 100) / 10}k / ${modelWindow(S.model) / 1000}k`,
  usage: (S) => `Total cost:            $${S.totalCost.toFixed(4)}\nTotal duration (API):  0s`,
};

class Engine {
  constructor(session, host, args) {
    this.S = session;
    this.host = host;
    this.args = args;
    this.current = null;
    /** The queued input the running turn is for (its uuid and origin go on the result, TF 5.4). */
    this.input = null;
    /** The `background` scenario's agent, and the commands a send now moved to the background (the `bash` scenario), by task id. */
    this.bgAgent = null;
    this.shells = new Map();
    /** An idle (state events on) that waits for the background work to end, as 2.1.292 reports it (TF 5.8). */
    this.idlePending = false;
  }

  emit(frame) {
    this.host.emit(frame);
  }

  stateChanged(state) {
    if (!stateEventsOn()) return;
    if (state !== 'idle') this.idlePending = false;
    const hostOnly = envTruthy(env.CLAUDE_CODE_SDK_READS_SESSION_STATE) ? { sdk_host_only: true } : {};
    this.emit({ type: 'system', subtype: 'session_state_changed', state, ...hostOnly, session_id: this.S.sid, uuid: uuid() });
  }

  /** The turn ended: idle now, or (CLAUDE_CODE_BG_TASKS_REPORT_RUNNING's default, TF 5.8) once the last background task has ended. */
  idleIfDone() {
    if (this.bgRunning() > 0) {
      this.idlePending = stateEventsOn();
      return;
    }
    this.stateChanged('idle');
  }

  /** Synthetic background tasks still running: what holds the idle and the process after stdin closes (TF 5.8). */
  bgRunning() {
    const mon = this.monitorState;
    return (this.agentsState?.live.size ?? 0) + (mon && !mon.stopped && !mon.done ? 1 : 0)
      + (this.bgAgent && !this.bgAgent.stopped && !this.bgAgent.done ? 1 : 0) + this.shells.size + this.shellsLive().length;
  }

  /** The `shells` scenario's tasks still in the level (its researcher, nested agent, build and dev server; ended ones leave it). */
  shellsLive() {
    const st = this.shellsState;
    return st ? [st.agent.id, st.nested.id, ...st.shells.keys()].filter((id) => this.level?.has(id)) : [];
  }

  /** A background task ended: the held idle goes out once none runs, and a closed stdin may exit now. */
  bgChanged() {
    if (this.bgRunning() > 0) return;
    if (this.idlePending && !this.current) {
      this.idlePending = false;
      this.stateChanged('idle');
    }
    this.host.bgSettled?.();
  }

  /**
   * An interrupt without perTaskStopAffordance (TF 5.8): every running background agent and workflow is killed — task_updated killed, a
   * stopped task_notification, the level signal — at idle as well, an agent's own shell with it. The main thread's background commands
   * are spared.
   */
  sweepBackground() {
    const ids = [...(this.agentsState?.live ?? [])];
    const mon = this.monitorState;
    if (mon && !mon.stopped && !mon.done) ids.push(mon.agentId);
    if (this.bgAgent && !this.bgAgent.stopped && !this.bgAgent.done) ids.push(this.bgAgent.taskId);
    const st = this.shellsState;
    if (st) ids.push(...this.shellsLive().filter((id) => id === st.agent.id || id === st.nested.id || id === st.build.id));
    for (const id of ids) this.handleStopTask(id);   // each stop emits task_updated killed first (2.1.292's order)
  }

  mcpServers() {
    const names = new Set();
    for (const cfg of this.args.multi['--mcp-config'] ?? []) {
      let parsed = null;
      try {
        parsed = JSON.parse(cfg);
      } catch {
        parsed = readJson(path.resolve(cfg));
      }
      for (const n of Object.keys(parsed?.mcpServers ?? {})) names.add(n);
    }
    if (!this.args.has('--strict-mcp-config')) {
      for (const n of Object.keys(loadAccount().gc.mcpServers ?? {})) names.add(n);
    }
    if (chromeWired(this.args)) names.add(CHROME_SERVER);
    const servers = [...names].map((name) => ({ name, status: 'connected' }));
    for (const [name, s] of this.sdkServers ?? []) servers.push({ name, status: s.failed ? 'failed' : 'connected' });
    return servers;
  }

  systemInit(acct) {
    const S = this.S;
    return {
      type: 'system',
      subtype: 'init',
      cwd: S.cwd,
      session_id: S.sid,
      tools: [
        ...TOOLS, ...(chromeWired(this.args) ? CHROME_TOOLS : []),
        ...[...(this.sdkServers ?? [])].flatMap(([server, s]) => s.tools.map((t) => `mcp__${server}__${t.name}`)),
      ],
      mcp_servers: this.mcpServers(),
      model: S.model,
      permissionMode: S.permissionMode,
      slash_commands: [...new Set([...commandList(this.args).map((c) => c.name), ...SLASH_COMMANDS])],
      apiKeySource: acct.apiKeySource ?? 'none',
      ultrathink_available: false,   // since 2.1.316 (TF 8.4): as read signed out; MuxCode reads it nowhere
      ultrathink_typed_raises: false,   // since 2.1.319 (TF 8.4): not read
      claude_code_version: VERSION,
      original_cwd: S.cwd,
      additional_directories: [...(this.args.multi['--add-dir'] ?? [])],
      output_style: 'default',
      agents: ['general-purpose', 'statusline-setup', 'Explore', 'Plan'],
      skills: [],
      plugins: [],
      capabilities: sendNowOn() ? INIT_CAPABILITIES : INIT_CAPABILITIES.filter((c) => c !== 'interrupt_send_now_v1'),
      memory_paths: { auto: `${path.join(CONFIG_DIR, 'projects', projectSlug(S.cwd), 'memory')}/` },
      fast_mode_state: 'off',
      uuid: uuid(),
    };
  }

  usageFor(outputTokens, promptChars) {
    const S = this.S;
    const first = S.resultCount === 0;
    let cc;
    let cr;
    if (first && S.resumed) {
      cc = intEnv('FAKE_CLAUDE_RESUME_CACHE_TOKENS', 9485);
      cr = 13607;
    } else if (first) {
      cc = 1843;
      cr = 11764;
    } else {
      cc = 60 + Math.ceil(promptChars / 4);
      cr = 13607 + 150 * S.resultCount;
    }
    return { input_tokens: 4, cache_creation_input_tokens: cc, cache_read_input_tokens: cr, output_tokens: outputTokens };
  }

  resultFrame({ subtype = 'success', isError = false, text, usage, numTurns = 1, stopReason = 'end_turn', started, extra = {} }) {
    const S = this.S;
    const u = usage ?? { input_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 0 };
    const cost = (u.input_tokens * 3 + u.output_tokens * 15 + u.cache_creation_input_tokens * 3.75 + u.cache_read_input_tokens * 0.3) / 1e6;
    S.totalCost += cost;
    S.resultCount++;
    const ctx = u.input_tokens + u.cache_creation_input_tokens + u.cache_read_input_tokens + u.output_tokens;
    if (ctx > 0) S.lastContextTokens = ctx;
    const duration = Date.now() - started;
    const frame = {
      type: 'result',
      subtype,
      is_error: isError,
      duration_ms: duration,
      duration_api_ms: Math.max(0, duration - 1),
      num_turns: numTurns,
    };
    if (subtype === 'success') frame.result = text ?? '';
    frame.stop_reason = stopReason;
    frame.session_id = S.sid;
    frame.total_cost_usd = round6(S.totalCost);
    frame.usage = {
      ...u,
      server_tool_use: { web_search_requests: 0, web_fetch_requests: 0 },
      service_tier: 'standard',
      cache_creation: { ephemeral_1h_input_tokens: u.cache_creation_input_tokens, ephemeral_5m_input_tokens: 0 },
    };
    frame.modelUsage =
      ctx > 0
        ? {
            [S.model]: {
              inputTokens: u.input_tokens,
              outputTokens: u.output_tokens,
              cacheReadInputTokens: u.cache_read_input_tokens,
              cacheCreationInputTokens: u.cache_creation_input_tokens,
              webSearchRequests: 0,
              costUSD: round6(cost),
              contextWindow: 200000,
              maxOutputTokens: 32000,
            },
          }
        : {};
    frame.permission_denials = S.permissionDenials.splice(0);
    // TF 5.4 (2.1.292): the prompts this turn ran, its origin, and the person's messages still queued behind it. A wake turn the CLI started
    // by itself names no prompt and carries origin task-notification.
    const input = this.input;
    if (input?.wake) frame.origin = { kind: 'task-notification', producer: 'session-task' };
    else if (input?.uuid) {
      frame.user_message_uuids = [input.uuid];
      if (input.human) frame.origin = { kind: 'human' };
    }
    if (this.host.queuedHuman) frame.queued_turn_count = this.host.queuedHuman();
    // 2.1.318+ (TF 1.6): the stored claude.ai login's end, read as the result is written; absent for an API key, a token or no date.
    const acct = loadAccount();
    const ends = acct.apiKeySource ? null : loginExpiresAt(acct);
    if (ends) frame.credential_expires_at = ends;
    Object.assign(frame, extra);
    frame.uuid = uuid();
    return frame;
  }

  // Streams one assistant message; one committed `assistant` frame + JSONL record per content block (TF 5.3).
  async assistantMessage(turn, blocks, { stopReason = 'end_turn', usage, chunkDelay = DELAY_MS } = {}) {
    const S = this.S;
    const msgId = `msg_${rand(12)}`;
    const requestId = `req_${rand(12)}`;
    const partial = S.partial;
    const se = (event) => this.emit({ type: 'stream_event', event, session_id: S.sid, parent_tool_use_id: null, uuid: uuid() });
    const msgUsage = {
      input_tokens: usage.input_tokens,
      cache_creation_input_tokens: usage.cache_creation_input_tokens,
      cache_read_input_tokens: usage.cache_read_input_tokens,
      output_tokens: usage.output_tokens,
      service_tier: 'standard',
    };
    if (partial) {
      se({
        type: 'message_start',
        message: { id: msgId, type: 'message', role: 'assistant', model: S.model, content: [], stop_reason: null, stop_sequence: null, usage: { ...msgUsage, output_tokens: 1 } },
      });
      await turn.pause();
    }
    for (let index = 0; index < blocks.length; index++) {
      const block = blocks[index];
      if (partial) {
        const start = block.type === 'tool_use' ? { type: 'tool_use', id: block.id, name: block.name, input: {} } : { type: 'text', text: '' };
        se({ type: 'content_block_start', index, content_block: start });
        await turn.pause();
        if (block.type === 'text') {
          for (const piece of block.text.match(/\S+\s*|\s+/g) ?? []) {
            se({ type: 'content_block_delta', index, delta: { type: 'text_delta', text: piece } });
            await turn.pause(chunkDelay);
          }
        } else if (block.type === 'tool_use') {
          const json = JSON.stringify(block.input);
          const mid = Math.floor(json.length / 2);
          for (const part of [json.slice(0, mid), json.slice(mid)]) {
            se({ type: 'content_block_delta', index, delta: { type: 'input_json_delta', partial_json: part } });
            await turn.pause();
          }
        }
      } else {
        await turn.pause(block.type === 'text' ? chunkDelay : DELAY_MS);
      }
      const message = { id: msgId, type: 'message', role: 'assistant', model: S.model, content: [block], stop_reason: null, stop_sequence: null, usage: msgUsage };
      const rec = S.append('assistant', { message, requestId });
      this.emit({ type: 'assistant', message, parent_tool_use_id: null, session_id: S.sid, uuid: rec.uuid });
      if (partial) se({ type: 'content_block_stop', index });
      await turn.pause();
    }
    if (partial) {
      se({ type: 'message_delta', delta: { stop_reason: stopReason, stop_sequence: null }, usage: { output_tokens: usage.output_tokens } });
      se({ type: 'message_stop' });
    }
  }

  async runTurn(input) {
    if (input?.wake && !input.message) return this.wakeTurn(input);   // a finished `bash`/`background` task; a time-limit stop's prompt runs below
    const S = this.S;
    const turn = new Turn();
    this.current = turn;
    this.input = input;
    const started = Date.now();
    const content = input?.message?.content ?? '';
    const { text: promptText } = userText(content);
    if (input.lifecycle) this.host.lifecycle?.(input.uuid, 'started');
    try {
      if (input.shouldQuery === false) {
        S.append('user', { message: { role: 'user', content } });
        return;
      }
      S.turns++;
      this.stateChanged('running');
      const acct = loadAccount();
      this.emit(this.systemInit(acct));
      S.materialize();
      if (input.wake) return await this.wokenTurn(turn, started, input);   // a turn the CLI starts itself (TF 5.8)
      if (S.apiErrorTailPending) {
        // TF 3.4 "API-error tail"
        S.apiErrorTailPending = false;
        S.append('user', { message: { role: 'user', content: 'Continue from where you left off.' } });
        S.append('assistant', {
          message: { id: uuid(), type: 'message', role: 'assistant', model: '<synthetic>', content: [{ type: 'text', text: 'No response requested.' }], stop_reason: 'stop_sequence', stop_sequence: '', usage: { input_tokens: 0, output_tokens: 0 } },
        });
      }
      if (S.crossProfile && S.turns === 1 && acct.oa?.emailAddress) {
        S.append('attachment', { attachment: { type: 'session_context', context: { userEmail: acct.oa.emailAddress }, changed: true, reason: 'session_start' } });
      }
      // A slash command (string content starting with "/"): a local one answers without a model call; a prompt command (init,
      // code-review, a custom one) expands into an ordinary turn, which the echo below stands in for. An unknown name is no command at
      // all: the real CLI (2.1.280 and 2.1.284, TF 5.6) sends it to the model as the prompt, with no "Unknown command" reply — unless
      // 2.1.284's server kill switch is on, which FAKE_CLAUDE_UNKNOWN_COMMAND=reply stands for.
      const slash = typeof content === 'string' ? /^\/(\S+)(?:\s+([\s\S]*))?$/.exec(content.trim()) : null;
      if (slash) {
        const command = COMMANDS.find((c) => c.name === slash[1] || (c.aliases ?? []).includes(slash[1]));
        const local = command && LOCAL_COMMAND_OUTPUT[command.name];
        if (local) return await this.localCommandTurn(started, command.name, (slash[2] ?? '').trim(), local(S));
        if (!command && TERMINAL_ONLY_COMMANDS.includes(slash[1])) {
          return await this.localCommandTurn(started, slash[1], (slash[2] ?? '').trim(), `/${slash[1]} isn't available in this environment.`, { kind: 'unavailable_headless' });
        }
        if (!command && env.FAKE_CLAUDE_UNKNOWN_COMMAND === 'reply') {
          const suggestion = nearestCommand(slash[1]);
          const text = suggestion ? `Unknown command: /${slash[1]}. Did you mean /${suggestion}?` : `Unknown command: /${slash[1]}`;
          return await this.localCommandTurn(started, slash[1], (slash[2] ?? '').trim(), text, { kind: 'unknown', ...(suggestion ? { suggestion } : {}) });
        }
      }
      const ups = loadHooks().userPromptSubmit;
      if (typeof ups?.block === 'string') return this.promptBlockedTurn(started, ups.block, promptText);
      const userRec = S.append('user', { message: { role: 'user', content } });
      S.appendMeta({ type: 'last-prompt', lastPrompt: promptText.slice(0, 200), leafUuid: userRec.uuid, sessionId: S.sid });
      if (typeof ups?.systemMessage === 'string') this.hookNotice('UserPromptSubmit', 'UserPromptSubmit', ups.systemMessage);

      const scenario = currentScenario();
      if (!acct.loggedIn || scenario === 'auth_failed') return await this.authFailedTurn(turn, started, acct);

      const limitAfter = intEnv('FAKE_CLAUDE_LIMIT_AFTER', 1);
      if (
        S.limitedType ||
        scenario === 'limit_on_first_turn' ||
        (scenario === 'limit_after_n' && S.okTurns >= limitAfter)
      ) {
        return await this.limitTurn(turn, started, acct);
      }

      if (!acct.apiKeySource && !acct.tokenOverride) {
        this.emit({ type: 'rate_limit_event', rate_limit_info: rateLimitInfo(loadUsage(acct, S), null), uuid: uuid(), session_id: S.sid });
        await turn.pause();
      }

      if (scenario === 'permission') await this.permissionTurn(turn, started, promptText);
      else if (scenario === 'slow') await this.slowTurn(turn, started, promptText);
      else if (scenario === 'todo') await this.todoTurn(turn, started, promptText);
      else if (scenario === 'edit') await this.editTurn(turn, started, promptText);
      else if (scenario === 'agents') await this.agentsTurn(turn, started, promptText);
      else if (scenario === 'monitors') await this.monitorsTurn(turn, started, promptText);
      else if (scenario === 'shells') await this.shellsTurn(turn, started, promptText);
      else if (scenario === 'plan') await this.planTurn(turn, started, promptText);
      else if (scenario === 'question') await this.questionTurn(turn, started, promptText);
      else if (scenario === 'chrome') await this.chromeTurn(turn, started, promptText);
      else if (scenario === 'browser') await this.browserTurn(turn, started, promptText);
      else if (scenario === 'computer') await this.computerTurn(turn, started, promptText);
      else if (scenario === 'bash') await this.bashTurn(turn, started, promptText);
      else if (scenario === 'background') await this.backgroundTurn(turn, started, promptText);
      else await this.okTurn(turn, started, promptText, userRec.uuid);
    } catch (e) {
      if (!(e instanceof Aborted)) throw e;
      if (turn.preempted) {
        // A "now" message ended the turn (TF 5.4): no interruption, a success result naming why, and the message runs next. A pending
        // permission was withdrawn (control_cancel_request, then this tool result).
        if (turn.pendingToolUseId) {
          const blocks = [{ type: 'tool_result', content: 'Tool permission request aborted', is_error: true, tool_use_id: turn.pendingToolUseId }];
          const rec = S.append('user', { message: { role: 'user', content: blocks }, toolUseResult: 'Error: Tool permission request aborted' });
          this.emit({ type: 'user', message: { role: 'user', content: blocks }, parent_tool_use_id: null, session_id: S.sid, uuid: rec.uuid, timestamp: rec.timestamp });
        }
        const reason = turn.pendingToolUseId ? 'aborted_tools' : 'aborted_streaming';
        this.emit(this.resultFrame({ text: '', started, numTurns: 1, stopReason: null, extra: { terminal_reason: reason } }));
        return;
      }
      if (turn.pendingToolUseId) {
        const blocks = [{ type: 'tool_result', content: 'Interrupted by user', is_error: true, tool_use_id: turn.pendingToolUseId }];
        const rec = S.append('user', { message: { role: 'user', content: blocks }, toolUseResult: 'Error: Interrupted by user' });
        this.emit({ type: 'user', message: { role: 'user', content: blocks }, parent_tool_use_id: null, session_id: S.sid, uuid: rec.uuid, timestamp: rec.timestamp });
      }
      const note = turn.pendingToolUseId ? '[Request interrupted by user for tool use]' : '[Request interrupted by user]';
      S.append('user', { message: { role: 'user', content: [{ type: 'text', text: note }] } });
      this.emit(this.resultFrame({ subtype: 'error_during_execution', isError: true, started, numTurns: 1, stopReason: null, extra: { errors: [] } }));
    } finally {
      this.current = null;
      this.input = null;
      // TF 5.4: a command the turn ran to its end is `completed`; one interrupted or ended early by a "now" message, `cancelled`.
      if (input.lifecycle) this.host.lifecycle?.(input.uuid, turn.aborted || turn.endedEarly ? 'cancelled' : 'completed');
      if (input.shouldQuery !== false) this.idleIfDone();
    }
  }

  /**
   * The turn 2.1.292 starts by itself when a background task finishes (TF 5.4, probed): system/init, Claude's reply to the
   * `<task-notification>`, and a result with origin task-notification that names no prompt. No command_lifecycle (no stdin uuid).
   */
  async wakeTurn(input) {
    const S = this.S;
    const turn = new Turn();
    this.current = turn;
    this.input = input;
    const started = Date.now();
    try {
      this.stateChanged('running');
      this.emit(this.systemInit(loadAccount()));
      S.materialize();
      S.append('user', { message: { role: 'user', content: input.notification }, origin: { kind: 'task-notification' } });
      const reply = `Noted: ${input.summary}`;
      const usage = this.usageFor(Math.max(1, Math.ceil(reply.length / 4)), input.notification.length);
      await this.assistantMessage(turn, [{ type: 'text', text: reply }], { usage });
      this.emit(this.resultFrame({ text: reply, usage, started }));
    } catch (e) {
      if (!(e instanceof Aborted)) throw e;
      // A "now" message cut the reply (TF 5.4: success, aborted_streaming), or an interrupt stopped it.
      if (turn.preempted) this.emit(this.resultFrame({ text: '', started, numTurns: 1, stopReason: null, extra: { terminal_reason: 'aborted_streaming' } }));
      else this.emit(this.resultFrame({ subtype: 'error_during_execution', isError: true, started, numTurns: 1, stopReason: null, extra: { errors: [] } }));
    } finally {
      this.current = null;
      this.input = null;
      this.idleIfDone();
    }
  }

  /**
   * A local slash command (TF 5.6, as 2.1.284 sends it over stream-json): live, the output arrives as an `assistant` frame of model
   * `<synthetic>` whose text is the output, with `local_command_source` (the `<local-command-stdout>` wrapper) and `local_command_run` beside
   * the message and the SAME uuid as the transcript's output record, and the turn ends with a result of num_turns 0 carrying the same text.
   * (TF 5.6 once said a replayed `isReplay` user message; the binary never sends one.) The transcript of a command that ran gets two `user`
   * records for the typed line — an isMeta `<local-command-caveat>`, then the `<command-name>` wrapper naming the command by its canonical
   * name (`/cost` is `/usage`) — and the output as a `system/local_command` record with `commandRun` (seen for /context, /effort low and
   * /cost on the pinned 2.1.284, 2026-09-30; a session that is not interactive always writes the typed line as a user record, and only the
   * terminal's writes it as a system/local_command `<command-name>` record).
   * `outcome`: a command that did not run (a terminal-only one, `unavailable_headless`; the kill switch's unknown name, `unknown`; 2.1.284):
   * the transcript keeps the typed line as a PLAIN `/x[ args]` system/local_command record — no caveat, no `<command-name>` wrapper — and the
   * output as another with `commandOutcome` (the binary's one builder for both, `{type:'system', subtype:'local_command', content,
   * level:'info'}`; seen for /theme on the pinned 2.1.284), and the frame carries `local_command_outcome` instead of `local_command_run`.
   */
  async localCommandTurn(started, name, args, output, outcome) {
    const S = this.S;
    const stdout = `<local-command-stdout>${output}</local-command-stdout>`;
    let rec;
    if (outcome) {
      S.append('system', { subtype: 'local_command', level: 'info', isMeta: false, content: `/${name}${args ? ` ${args}` : ''}` });
      rec = S.append('system', { subtype: 'local_command', level: 'info', isMeta: false, content: stdout, commandOutcome: outcome });
    } else {
      S.append('user', { isMeta: true, message: { role: 'user', content: LOCAL_COMMAND_CAVEAT } });
      S.append('user', { message: { role: 'user', content: `<command-name>/${name}</command-name>\n            <command-message>${name}</command-message>\n            <command-args>${args}</command-args>` } });
      rec = S.append('system', { subtype: 'local_command', level: 'info', isMeta: false, content: stdout, commandRun: { command: name, args } });
    }
    this.emit({
      type: 'assistant',
      message: {
        id: uuid(), type: 'message', role: 'assistant', model: '<synthetic>', content: [{ type: 'text', text: output }],
        stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
      },
      parent_tool_use_id: null, local_command_source: stdout,
      ...(outcome ? { local_command_outcome: outcome } : { local_command_run: { command: name, args } }),
      session_id: S.sid, uuid: rec.uuid, timestamp: rec.timestamp,
    });
    this.emit(this.resultFrame({ text: output, started, numTurns: 0, stopReason: null }));
  }

  /**
   * `question` scenario (TF 5.5): an AskUserQuestion tool call (one single-choice and one multi-select question). It needs user
   * interaction, so it is asked in every mode — bypassPermissions and acceptEdits too — except dontAsk, which denies it. The allow's
   * updatedInput.answers become the CLI's tool result text; none at all is "The user did not answer the questions.".
   */
  async questionTurn(turn, started, promptText) {
    const S = this.S;
    const toolUseId = `toolu_${rand(12)}`;
    const questions = [
      { question: 'Which sign-in should the berth planner use?', header: 'Sign-in', multiSelect: false,
        options: [{ label: 'Harbour account', description: 'One sign-in for every berth' }, { label: 'Email link', description: 'A link per visitor' }] },
      { question: 'Which screens need the new header?', header: 'Screens', multiSelect: true,
        options: [{ label: 'Home' }, { label: 'Berths' }, { label: 'Settings' }] },
    ];
    const input = { questions };
    const usage1 = this.usageFor(30, promptText.length);
    await this.assistantMessage(
      turn,
      [{ type: 'text', text: 'Two quick questions first.' }, { type: 'tool_use', id: toolUseId, name: 'AskUserQuestion', input }],
      { stopReason: 'tool_use', usage: usage1 },
    );
    const assistantUuid = S.lastUuid;
    turn.pendingToolUseId = toolUseId;
    let decision;
    if (S.permissionMode === 'dontAsk') {
      decision = { behavior: 'deny', message: "Permission to use AskUserQuestion has been denied because Claude Code is running in don't ask mode." };
    } else {
      this.stateChanged('requires_action');
      decision = await this.host.askPermission(turn, {
        subtype: 'can_use_tool', tool_name: 'AskUserQuestion', display_name: 'AskUserQuestion', input, tool_use_id: toolUseId,
        requires_user_interaction: true,
      });
      if (turn.aborted || decision?.cancelled) throw new Aborted();
      this.stateChanged('running');
    }
    turn.pendingToolUseId = null;

    let resultText;
    let isError = false;
    let toolUseResult;
    if (decision?.behavior === 'allow') {
      const effective = decision.updatedInput && Object.keys(decision.updatedInput).length ? decision.updatedInput : input;
      const answers = effective.answers && typeof effective.answers === 'object' ? effective.answers : {};
      const answered = questions.filter((q) => typeof answers[q.question] === 'string' && answers[q.question] !== '');
      const pairs = answered.map((q) => `"${q.question}"="${answers[q.question]}"`).join(', ');
      const labelsOnly = answered.every((q) => answers[q.question].split(', ').every((a) => q.options.some((o) => o.label === a)));
      resultText = answered.length === 0 ? 'The user did not answer the questions.'
        : labelsOnly ? `Your questions have been answered: ${pairs}. You can now continue with these answers in mind.`
        : `The user answered: ${pairs}. Read the answers carefully — they may request clarification, changes, or that you not proceed — and follow what they actually say.`;
      toolUseResult = { questions, answers };
    } else {
      resultText = decision?.message || "The user doesn't want to proceed with this tool use.";
      isError = true;
      toolUseResult = `Error: ${resultText}`;
      this.emit({ type: 'system', subtype: 'permission_denied', tool_name: 'AskUserQuestion', tool_use_id: toolUseId, message: resultText, session_id: S.sid, uuid: uuid() });
    }
    const blocks = [{ tool_use_id: toolUseId, type: 'tool_result', content: resultText, ...(isError ? { is_error: true } : {}) }];
    const rec = S.append('user', { message: { role: 'user', content: blocks }, toolUseResult, sourceToolAssistantUUID: assistantUuid });
    this.emit({ type: 'user', message: { role: 'user', content: blocks }, parent_tool_use_id: null, session_id: S.sid, uuid: rec.uuid, timestamp: rec.timestamp, tool_use_result: toolUseResult });
    await turn.pause();
    if (isError && decision?.interrupt) {
      S.append('user', { message: { role: 'user', content: [{ type: 'text', text: '[Request interrupted by user for tool use]' }] } });
      this.emit(this.resultFrame({ subtype: 'error_during_execution', isError: true, usage: usage1, started, stopReason: null, extra: { errors: [] } }));
      return;
    }
    const reply = isError ? 'Understood, I will not ask.' : `Noted: ${resultText}`;
    const usage2 = this.usageFor(10, 0);
    await this.assistantMessage(turn, [{ type: 'text', text: reply }], { usage: usage2 });
    S.okTurns++;
    this.emit(this.resultFrame({ text: reply, usage: sumUsage(usage1, usage2), started, numTurns: 2 }));
  }

  async okTurn(turn, started, promptText, userUuid) {
    const S = this.S;
    let reply;
    if (/codeword/i.test(promptText)) {
      const word = S.recallCodeword(userUuid);
      reply = word ? `The codeword is ${word}.` : `Echo: ${promptText}`;
    } else {
      reply = `Echo: ${promptText}`;
    }
    let usage = this.usageFor(Math.max(1, Math.ceil(reply.length / 4)), promptText.length);
    await this.assistantMessage(turn, [{ type: 'text', text: reply }], { usage });
    S.okTurns++;
    if (env.FAKE_CLAUDE_AI_TITLE && !S.aiTitleWritten) {
      // The real CLI writes a generated `ai-title` metadata record after the first reply (TF 3.1, 3.4).
      S.aiTitleWritten = true;
      S.appendMeta({ type: 'ai-title', aiTitle: env.FAKE_CLAUDE_AI_TITLE, sessionId: S.sid });
    }
    // Stop hooks (the header's .fake-hooks.json, TF 5.3): a block sends its reason back to Claude, which replies once more; `continue:
    // false` ends the turn with terminal_reason stop_hook_prevented and names its stopReason in the transcript only.
    const stop = loadHooks().stop;
    let numTurns = 1;
    const extra = {};
    if (typeof stop?.block === 'string') {
      const feedback = `Stop hook feedback:\n${stop.block}\n`;
      const rec = S.append('user', { message: { role: 'user', content: [{ type: 'text', text: feedback }] }, isMeta: true });
      this.emit({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: feedback }] }, parent_tool_use_id: null, session_id: S.sid, uuid: rec.uuid, timestamp: rec.timestamp, isSynthetic: true });
      this.emit({ type: 'system', subtype: 'notification', key: 'stop-hook-error', text: 'Stop hook error occurred · ctrl+o to see', priority: 'immediate', session_id: S.sid, uuid: uuid() });
      S.append('system', { subtype: 'stop_hook_summary', level: 'suggestion', stopReason: '', hookErrors: [`${stop.block}\n`], preventedContinuation: false });
      reply = `Addressed the Stop hook: ${stop.block}`;
      const usage2 = this.usageFor(Math.max(1, Math.ceil(reply.length / 4)), feedback.length);
      await this.assistantMessage(turn, [{ type: 'text', text: reply }], { usage: usage2 });
      usage = sumUsage(usage, usage2);
      numTurns = 2;
    } else if (stop?.continue === false) {
      const stopReason = typeof stop.stopReason === 'string' ? stop.stopReason : '';
      S.append('attachment', { attachment: { type: 'hook_stopped_continuation', message: stopReason, hookName: 'Stop', toolUseID: uuid(), hookEvent: 'Stop' } });
      S.append('system', { subtype: 'stop_hook_summary', level: 'suggestion', stopReason, hookErrors: [], preventedContinuation: true });
      extra.terminal_reason = 'stop_hook_prevented';
    }
    this.emit(this.resultFrame({ text: reply, usage, started, numTurns, extra }));
  }

  /**
   * A UserPromptSubmit hook blocked the prompt (TF 5.3, 2.1.284): no user record and no model call. The warning goes out as
   * system/informational with prevent_continuation, and into the transcript as its system record (same uuid), and the turn ends with a
   * zeroed result of num_turns 0 whose `result` is the same text.
   */
  promptBlockedTurn(started, reason, promptText) {
    const S = this.S;
    const content = `UserPromptSubmit operation blocked by hook:\n${reason}\n\nOriginal prompt: ${promptText}`;
    const rec = S.append('system', { subtype: 'informational', content, isMeta: false, level: 'warning', preventContinuation: true });
    this.emit({ type: 'system', subtype: 'informational', content, level: 'warning', prevent_continuation: true, uuid: rec.uuid, session_id: S.sid });
    this.emit(this.resultFrame({ text: content, started, numTurns: 0, stopReason: null }));
  }

  /** A hook's systemMessage (TF 5.3): a notice to the user, live and as the transcript's hook_system_message attachment (same uuid). */
  hookNotice(event, hookName, message) {
    const S = this.S;
    const rec = S.append('attachment', { attachment: { type: 'hook_system_message', content: message, hookName, toolUseID: uuid(), hookEvent: event } });
    this.emit({ type: 'system', subtype: 'informational', content: `${hookName} says: ${message}`, level: 'notice', uuid: rec.uuid, session_id: S.sid });
  }

  async slowTurn(turn, started, promptText) {
    const S = this.S;
    const total = intEnv('FAKE_CLAUDE_SLOW_MS', 5000);
    const tick = intEnv('FAKE_CLAUDE_SLOW_TICK_MS', 200);
    const n = Math.max(1, Math.round(total / tick));
    const words = [];
    for (let i = 0; i < n; i++) words.push(`word${i + 1} `);
    const reply = `Slow reply to: ${promptText}. ${words.join('')}`.trimEnd();
    const usage = this.usageFor(n + 6, promptText.length);
    const keepAlive = setInterval(() => this.emit({ type: 'keep_alive' }), 1000);
    try {
      await this.assistantMessage(turn, [{ type: 'text', text: reply }], { usage, chunkDelay: S.partial ? tick : total });
    } finally {
      clearInterval(keepAlive);
    }
    S.okTurns++;
    this.emit(this.resultFrame({ text: reply, usage, started }));
  }

  // Scenario `todo`: one TodoWrite call with its successful tool_result (the CLI's `toolUseResult` {oldTodos, newTodos}), then a reply.
  async todoTurn(turn, started, promptText) {
    const S = this.S;
    const toolUseId = `toolu_${rand(12)}`;
    const todos = [
      { content: 'Read the berth schedule', status: 'completed', activeForm: 'Reading the berth schedule' },
      { content: 'Add the availability check', status: 'in_progress', activeForm: 'Adding the availability check' },
      { content: 'Update the README', status: 'pending', activeForm: 'Updating the README' },
    ];
    const usage1 = this.usageFor(30, promptText.length);
    await this.assistantMessage(
      turn,
      [
        { type: 'text', text: "I'll track this in a task list." },
        { type: 'tool_use', id: toolUseId, name: 'TodoWrite', input: { todos } },
      ],
      { stopReason: 'tool_use', usage: usage1 },
    );
    const assistantUuid = S.lastUuid;
    const resultText =
      'Todos have been modified successfully. Ensure that you continue to use the todo list to track your progress. Please proceed with the current tasks if applicable';
    const toolUseResult = { oldTodos: [], newTodos: todos };
    const blocks = [{ tool_use_id: toolUseId, type: 'tool_result', content: resultText }];
    const rec = S.append('user', { message: { role: 'user', content: blocks }, toolUseResult, sourceToolAssistantUUID: assistantUuid });
    this.emit({ type: 'user', message: { role: 'user', content: blocks }, parent_tool_use_id: null, session_id: S.sid, uuid: rec.uuid, timestamp: rec.timestamp, tool_use_result: toolUseResult });
    await turn.pause();
    const reply = 'Task list ready: 1 done, 1 in progress, 1 to do.';
    const usage2 = this.usageFor(12, 0);
    await this.assistantMessage(turn, [{ type: 'text', text: reply }], { usage: usage2 });
    S.okTurns++;
    this.emit(this.resultFrame({ text: reply, usage: sumUsage(usage1, usage2), started, numTurns: 2 }));
  }

  // Scenario `edit`: one Edit call that changes a file in the cwd (like the CLI in acceptEdits mode), its tool_result, then a reply.
  async editTurn(turn, started, promptText) {
    const S = this.S;
    const toolUseId = `toolu_${rand(12)}`;
    const filePath = path.join(S.cwd, env.FAKE_CLAUDE_EDIT_FILE || path.join('src', 'app.ts'));
    let original = null;
    try {
      original = fs.readFileSync(filePath, 'utf8');
    } catch {
      /* reported as a tool error below */
    }
    const oldString = (original ?? '').split('\n')[0];
    const input = { file_path: filePath, old_string: oldString, new_string: `${oldString} // edited` };
    const usage1 = this.usageFor(30, promptText.length);
    await this.assistantMessage(turn, [
      { type: 'text', text: `I'll edit ${path.basename(filePath)}.` },
      { type: 'tool_use', id: toolUseId, name: 'Edit', input },
    ], { stopReason: 'tool_use', usage: usage1 });
    const assistantUuid = S.lastUuid;
    let blocks;
    let toolUseResult;
    if (original === null || oldString === '') {
      const error = '<tool_use_error>File does not exist.</tool_use_error>';
      blocks = [{ tool_use_id: toolUseId, type: 'tool_result', content: error, is_error: true }];
      toolUseResult = `Error: ${error}`;
    } else {
      fs.writeFileSync(filePath, original.replace(oldString, input.new_string));
      blocks = [{ tool_use_id: toolUseId, type: 'tool_result', content: `The file ${filePath} has been updated successfully.` }];
      toolUseResult = {
        filePath, oldString, newString: input.new_string, originalFile: original, replaceAll: false, userModified: false,
        structuredPatch: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: [`-${oldString}`, `+${input.new_string}`] }],
      };
    }
    const rec = S.append('user', { message: { role: 'user', content: blocks }, toolUseResult, sourceToolAssistantUUID: assistantUuid });
    this.emit({ type: 'user', message: { role: 'user', content: blocks }, parent_tool_use_id: null, session_id: S.sid, uuid: rec.uuid, timestamp: rec.timestamp, tool_use_result: toolUseResult });
    await turn.pause();
    const reply = original === null ? `I couldn't find ${path.basename(filePath)}.` : `Edited ${path.basename(filePath)}.`;
    const usage2 = this.usageFor(8, 0);
    await this.assistantMessage(turn, [{ type: 'text', text: reply }], { usage: usage2 });
    S.okTurns++;
    this.emit(this.resultFrame({ text: reply, usage: sumUsage(usage1, usage2), started, numTurns: 2 }));
  }

  async limitTurn(turn, started, acct) {
    const S = this.S;
    const type = env.FAKE_CLAUDE_LIMIT_TYPE || S.limitedType || 'five_hour';
    const usageData = loadUsage(acct, null);
    const info = rateLimitInfo(usageData, type);
    S.limitedType = type;
    this.emit({ type: 'rate_limit_event', rate_limit_info: info, uuid: uuid(), session_id: S.sid });
    await turn.pause();
    const text = env.FAKE_CLAUDE_LIMIT_TEXT || LIMIT_TEXT[type] || LIMIT_TEXT.five_hour;
    const requestId = `req_${rand(12)}`;
    const message = {
      id: uuid(),
      type: 'message',
      role: 'assistant',
      model: '<synthetic>',
      content: [{ type: 'text', text }],
      stop_reason: 'stop_sequence',
      stop_sequence: '',
      usage: { input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
    };
    const extra = { error: 'rate_limit', isApiErrorMessage: true, apiErrorStatus: 429, requestId };
    if (type === 'seven_day_overage_included') {
      extra.errorDetails = '429 {"type":"error","error":{"type":"rate_limit_error","message":"Rate limited"}}';
    } else {
      extra.quotaLimits = {
        status: 'rejected',
        resetsAt: info.resetsAt,
        unifiedRateLimitFallbackAvailable: false,
        rateLimitType: type,
        overageStatus: 'rejected',
        overageDisabledReason: 'org_level_disabled',
        isUsingOverage: false,
      };
    }
    const rec = S.append('assistant', { message, ...extra });
    this.emit({ type: 'assistant', message, parent_tool_use_id: null, session_id: S.sid, uuid: rec.uuid, error: 'rate_limit', request_id: requestId });
    await turn.pause();
    this.emit(
      this.resultFrame({ isError: true, text, started, stopReason: 'stop_sequence', extra: { api_error_status: 429, terminal_reason: 'api_error' } }),
    );
  }

  async authFailedTurn(turn, started, acct) {
    const S = this.S;
    // MuxCode goes by `error: 'authentication_failed'`; the text only tells it why (TF 1.6). A profile with no credential at all (no
    // oauthAccount, or the .fake-logged-out marker, and no key or token in the env) is told so without an API call: no request id and a
    // null api_error_status; so is a login 2.1.318 ended (time_limit), in its own words. An API key's 401 (the API's "invalid x-api-key")
    // has 2.1.292's own text; an OAuth login's or a token's, authFailedText's.
    const sent = acct.loggedIn;
    const unsent = acct.loginEnded ? LOGIN_TIME_LIMIT_TEXT : 'Not logged in · Please run /login';
    const text = !sent ? unsent : acct.apiKeySource ? 'Invalid API key · Fix external API key' : authFailedText();
    const requestId = sent ? `req_${rand(12)}` : undefined;
    const message = {
      id: uuid(),
      type: 'message',
      role: 'assistant',
      model: '<synthetic>',
      content: [{ type: 'text', text }],
      stop_reason: 'stop_sequence',
      stop_sequence: '',
      usage: { input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
    };
    const rec = S.append('assistant', { message, error: 'authentication_failed', isApiErrorMessage: true, ...(sent ? { apiErrorStatus: 401, requestId } : {}) });
    this.emit({
      type: 'assistant', message, parent_tool_use_id: null, session_id: S.sid, uuid: rec.uuid, error: 'authentication_failed', ...(sent ? { request_id: requestId } : {}),
    });
    await turn.pause();
    this.emit(
      this.resultFrame({ isError: true, text, started, stopReason: 'stop_sequence', extra: { api_error_status: sent ? 401 : null, terminal_reason: 'api_error' } }),
    );
  }

  /**
   * SDK MCP servers (TF 5.14): the host declares them in initialize.sdkMcpServers. `manifest` is the entry initialize reported `parked`
   * (undefined for any other outcome, or none): it is replayed — the server connected with its tools at once, or with only its initialize
   * replayed when it lists no tools — unless the connect-time check drops it (mcpManifestReplay), which 2.1.292 does with only a debug
   * line, so `parked` is not proof of a replay. Every other server runs the handshake over mcp_message: initialize asking
   * MCP_CLIENT_PROTOCOL with capabilities {}, notifications/initialized, tools/list. A server that answers a version outside
   * MCP_LEGACY_VERSIONS fails ("Server's protocol version is not supported"). The tools are kept as listed, `_meta` and all (2.1.292 reads
   * `anthropic/alwaysLoad` and `anthropic/searchHint` there for its tool search, which the fake does not emulate); every connect is
   * logged to FAKE_CLAUDE_MCP_LOG.
   */
  async connectSdkServer(name, manifest) {
    this.sdkServers ??= new Map();
    const replay = manifest === undefined ? 'drop' : mcpManifestReplay(manifest);
    const handshake = replay === 'both' ? 'none' : replay === 'initialize' ? 'tools/list' : 'full';
    const connected = (tools, failed) => {
      this.sdkServers.set(name, failed ? { tools, failed: true } : { tools });
      recordSdkConnect(name, handshake, tools, failed);
    };
    if (replay === 'both') return connected(manifest.toolsListResult.tools);
    const mcp = (message) => this.host.request({ subtype: 'mcp_message', server_name: name, message });
    if (replay === 'drop') {
      const init = await mcp({ jsonrpc: '2.0', id: 0, method: 'initialize', params: { protocolVersion: MCP_CLIENT_PROTOCOL, capabilities: {}, clientInfo: { name: 'claude-code', version: VERSION } } });
      if (init.error || !init.mcp_response?.result || !MCP_LEGACY_VERSIONS.includes(init.mcp_response.result.protocolVersion)) {
        return connected([], true);
      }
      await mcp({ jsonrpc: '2.0', method: 'notifications/initialized' });
    }
    const list = await mcp({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
    return connected(Array.isArray(list.mcp_response?.result?.tools) ? list.mcp_response.result.tools : []);
  }

  /**
   * A tools/call on an SDK server; MCP image blocks become API image blocks, like the CLI (TF 5.14). The call carries its tool_use id in
   * `_meta["claudecode/toolUseId"]`, as 2.1.273 does on every MCP tools/call.
   */
  async callSdkTool(server, tool, args, toolUseId) {
    this.mcpSeq = (this.mcpSeq ?? 1) + 1;
    const params = { name: tool, arguments: args, _meta: { 'claudecode/toolUseId': toolUseId, progressToken: this.mcpSeq } };
    // An interrupt while the call waits sends notifications/cancelled for it, as the CLI does (the host ends a waiting card with it).
    this.pendingMcp = { server, requestId: this.mcpSeq };
    const r = await this.host.request({ subtype: 'mcp_message', server_name: server, message: { jsonrpc: '2.0', id: this.mcpSeq, method: 'tools/call', params } })
      .finally(() => { this.pendingMcp = undefined; });
    if (r.error) return { isError: true, content: [{ type: 'text', text: String(r.error) }] };
    const res = r.mcp_response;
    if (res?.error) return { isError: true, content: [{ type: 'text', text: String(res.error.message) }] };
    const result = res?.result ?? { isError: true, content: [{ type: 'text', text: 'No result' }] };
    return {
      isError: result.isError === true,
      content: (Array.isArray(result.content) ? result.content : []).map((b) => (b?.type === 'image'
        ? { type: 'image', source: { type: 'base64', media_type: b.mimeType, data: b.data } }
        : b)),
    };
  }

  /** One call of an SDK server's tool, asking the host like any MCP tool (allow rules aside). Returns whether it ran without an error. */
  async sdkToolCall(turn, server, tool, input) {
    const S = this.S;
    const toolUseId = `toolu_${rand(12)}`;
    const toolName = `mcp__${server}__${tool}`;
    await this.assistantMessage(turn, [{ type: 'tool_use', id: toolUseId, name: toolName, input }], { stopReason: 'tool_use', usage: this.usageFor(20, 0) });
    const assistantUuid = S.lastUuid;
    let allowed = S.permissionMode === 'bypassPermissions';
    let effective = input;
    let decision;
    if (!allowed && S.stdioPermissions && S.permissionMode !== 'dontAsk') {
      turn.pendingToolUseId = toolUseId;
      this.stateChanged('requires_action');
      decision = await this.host.askPermission(turn, {
        subtype: 'can_use_tool', tool_name: toolName, input,
        permission_suggestions: [{ type: 'addRules', rules: [{ toolName }], behavior: 'allow', destination: 'localSettings' }],
        ...permissionTail(toolUseId),
      });
      if (turn.aborted || decision?.cancelled) throw new Aborted();
      recordPermissionAnswer(toolName, decision);
      this.stateChanged('running');
      turn.pendingToolUseId = null;
      allowed = decision?.behavior === 'allow';
      if (allowed && decision.updatedInput && typeof decision.updatedInput === 'object') effective = decision.updatedInput;
    }
    const denied = typeof decision?.message === 'string' && decision.message ? decision.message : 'Permission to use this tool was denied';
    const res = allowed ? await this.callSdkTool(server, tool, effective, toolUseId) : { isError: true, content: [{ type: 'text', text: denied }] };
    const blocks = [{ tool_use_id: toolUseId, type: 'tool_result', content: res.content, ...(res.isError ? { is_error: true } : {}) }];
    const rec = S.append('user', { message: { role: 'user', content: blocks }, toolUseResult: res.content, sourceToolAssistantUUID: assistantUuid });
    this.emit({ type: 'user', message: { role: 'user', content: blocks }, parent_tool_use_id: null, session_id: S.sid, uuid: rec.uuid, timestamp: rec.timestamp, tool_use_result: res.content });
    await turn.pause();
    return allowed && !res.isError;
  }

  /**
   * `browser` scenario: the agent browser (muxcode-browser) opens https://example.com/berths and takes a screenshot. FAKE_CLAUDE_BROWSER_CALLS
   * (a JSON array of {tool, args?}) replaces them with those calls, one after another whatever each one answers. It may also be an object
   * of such arrays keyed by a phrase of the prompt (the first key the prompt contains wins; '*' for any other prompt), so one launch can
   * script several turns.
   */
  async browserTurn(turn, started, promptText) {
    const S = this.S;
    const usage = this.usageFor(30, promptText.length);
    const server = 'muxcode-browser';
    const known = this.sdkServers?.get(server);
    if (!known || known.failed) {
      const reply = "The agent browser isn't connected in this session.";
      await this.assistantMessage(turn, [{ type: 'text', text: reply }], { usage });
      S.okTurns++;
      this.emit(this.resultFrame({ text: reply, usage, started, numTurns: 1 }));
      return;
    }
    await this.assistantMessage(turn, [{ type: 'text', text: "I'll open the berths page in the browser." }], { stopReason: 'tool_use', usage });
    const scripted = (env.FAKE_CLAUDE_BROWSER_CALLS || '').trim();
    if (scripted) {
      const parsed = JSON.parse(scripted);
      const calls = Array.isArray(parsed)
        ? parsed
        : (Object.entries(parsed).find(([phrase]) => phrase !== '*' && promptText.includes(phrase))?.[1] ?? parsed['*'] ?? []);
      for (const c of calls) await this.sdkToolCall(turn, server, String(c.tool), c.args && typeof c.args === 'object' ? c.args : {});
      const reply = 'Done in the browser.';
      await this.assistantMessage(turn, [{ type: 'text', text: reply }], { usage: this.usageFor(8, 0) });
      S.okTurns++;
      this.emit(this.resultFrame({ text: reply, usage, started, numTurns: 3 }));
      return;
    }
    // FAKE_CLAUDE_BROWSER_URL: the page to open (E2E points it at a local server); default https://example.com/berths.
    const opened = await this.sdkToolCall(turn, server, 'navigate', { url: (env.FAKE_CLAUDE_BROWSER_URL || '').trim() || 'https://example.com/berths' });
    if (opened) await this.sdkToolCall(turn, server, 'screenshot', {});
    const reply = opened ? 'The berths page is open.' : "I couldn't open the page.";
    await this.assistantMessage(turn, [{ type: 'text', text: reply }], { usage: this.usageFor(8, 0) });
    S.okTurns++;
    this.emit(this.resultFrame({ text: reply, usage, started, numTurns: 3 }));
  }

  /**
   * `computer` scenario: MuxCode's computer control (muxcode-computer, ARCHITECTURE §5.21): list_apps, then request_access for Preview at
   * `see`, then a screenshot of it. FAKE_CLAUDE_COMPUTER_CALLS (a JSON array of {tool, args?}, or an object of such arrays keyed by a
   * phrase of the prompt, '*' for any other) replaces them, exactly like FAKE_CLAUDE_BROWSER_CALLS.
   */
  async computerTurn(turn, started, promptText) {
    const S = this.S;
    const usage = this.usageFor(30, promptText.length);
    const server = 'muxcode-computer';
    const known = this.sdkServers?.get(server);
    if (!known || known.failed) {
      const reply = "Computer control isn't connected in this session.";
      await this.assistantMessage(turn, [{ type: 'text', text: reply }], { usage });
      S.okTurns++;
      this.emit(this.resultFrame({ text: reply, usage, started, numTurns: 1 }));
      return;
    }
    await this.assistantMessage(turn, [{ type: 'text', text: "I'll look at the report in Preview." }], { stopReason: 'tool_use', usage });
    const scripted = (env.FAKE_CLAUDE_COMPUTER_CALLS || '').trim();
    let calls = [
      { tool: 'list_apps', args: {} },
      { tool: 'request_access', args: { app: 'com.apple.Preview', level: 'see', reason: 'To read the chart in the report you have open.' } },
      { tool: 'screenshot', args: { app: 'com.apple.Preview' } },
    ];
    if (scripted) {
      const parsed = JSON.parse(scripted);
      calls = Array.isArray(parsed)
        ? parsed
        : (Object.entries(parsed).find(([phrase]) => phrase !== '*' && promptText.includes(phrase))?.[1] ?? parsed['*'] ?? []);
    }
    for (const c of calls) await this.sdkToolCall(turn, server, String(c.tool), c.args && typeof c.args === 'object' ? c.args : {});
    const reply = 'Done on the Mac.';
    await this.assistantMessage(turn, [{ type: 'text', text: reply }], { usage: this.usageFor(8, 0) });
    S.okTurns++;
    this.emit(this.resultFrame({ text: reply, usage, started, numTurns: calls.length + 1 }));
  }

  /** One Claude in Chrome call: asks per site (can_use_tool, tool_kind browser) unless the mode or a session rule allows it (TF 5.13). */
  async chromeCall(turn, name, input, host, resultContent) {
    const S = this.S;
    const toolUseId = `toolu_${rand(12)}`;
    const toolName = `mcp__${CHROME_SERVER}__${name}`;
    await this.assistantMessage(turn, [{ type: 'tool_use', id: toolUseId, name: toolName, input }], { stopReason: 'tool_use', usage: this.usageFor(20, 0) });
    const assistantUuid = S.lastUuid;
    S.chromeAllowed ??= new Set();
    let allowed = S.permissionMode === 'bypassPermissions' || S.chromeAllowed.has(host);
    if (!allowed && S.stdioPermissions && S.permissionMode !== 'dontAsk') {
      turn.pendingToolUseId = toolUseId;
      this.stateChanged('requires_action');
      const action = name === 'navigate' ? 'navigate' : input.action === 'screenshot' ? 'take a screenshot' : 'click';
      const decision = await this.host.askPermission(turn, {
        subtype: 'can_use_tool', tool_name: toolName, display_name: name, input, tool_use_id: toolUseId, tool_kind: 'browser',
        description: `Allow Claude in Chrome to ${action} on ${host}?`,
        permission_suggestions: [{ type: 'addRules', rules: [{ toolName: 'ClaudeInChromeDomain', ruleContent: host }], behavior: 'allow', destination: 'session' }],
      });
      if (turn.aborted || decision?.cancelled) throw new Aborted();
      this.stateChanged('running');
      turn.pendingToolUseId = null;
      allowed = decision?.behavior === 'allow';
      if (allowed && (decision.updatedPermissions ?? []).some((u) => u?.rules?.some?.((r) => r?.toolName === 'ClaudeInChromeDomain' && r.ruleContent === host))) {
        S.chromeAllowed.add(host);
      }
    }
    const content = !allowed
      ? [{ type: 'text', text: 'Permission denied by user' }]
      : chromeBrowsers().length === 0 ? [{ type: 'text', text: CHROME_NOT_CONNECTED }] : resultContent;
    const blocks = [{ tool_use_id: toolUseId, type: 'tool_result', content, ...(allowed ? {} : { is_error: true }) }];
    const rec = S.append('user', { message: { role: 'user', content: blocks }, toolUseResult: content, sourceToolAssistantUUID: assistantUuid });
    this.emit({ type: 'user', message: { role: 'user', content: blocks }, parent_tool_use_id: null, session_id: S.sid, uuid: rec.uuid, timestamp: rec.timestamp, tool_use_result: content });
    await turn.pause();
    return allowed;
  }

  /** `chrome` scenario: open example.com/pricing and take a screenshot in Claude in Chrome (needs --chrome). */
  async chromeTurn(turn, started, promptText) {
    const S = this.S;
    if (!chromeWired(this.args)) {
      const reply = "Claude in Chrome isn't connected in this session.";
      await this.assistantMessage(turn, [{ type: 'text', text: reply }], { usage: this.usageFor(10, promptText.length) });
      S.okTurns++;
      this.emit(this.resultFrame({ text: reply, usage: this.usageFor(10, promptText.length), started, numTurns: 1 }));
      return;
    }
    const usage = this.usageFor(30, promptText.length);
    await this.assistantMessage(turn, [{ type: 'text', text: "I'll open the pricing page in Chrome." }], { stopReason: 'tool_use', usage });
    const url = 'https://example.com/pricing';
    const opened = await this.chromeCall(turn, 'navigate', { url, tabId: 101 }, 'example.com', [{ type: 'text', text: `Navigated to ${url}` }]);
    if (opened) {
      await this.chromeCall(turn, 'computer', { action: 'screenshot', tabId: 101 }, 'example.com', [
        { type: 'text', text: 'Successfully captured screenshot (4x3, png)' },
        { type: 'image', source: { type: 'base64', media_type: 'image/png', data: CHROME_SCREENSHOT_PNG } },
      ]);
    }
    const reply = opened ? 'The pricing page is open.' : "I couldn't open the page.";
    await this.assistantMessage(turn, [{ type: 'text', text: reply }], { usage: this.usageFor(8, 0) });
    S.okTurns++;
    this.emit(this.resultFrame({ text: reply, usage, started, numTurns: 3 }));
  }

  async permissionTurn(turn, started, promptText) {
    const S = this.S;
    const toolUseId = `toolu_${rand(12)}`;
    const filePath = path.join(S.cwd, 'fake-output.txt');
    const input = { file_path: filePath, content: `Written for: ${promptText}\n` };
    const usage1 = this.usageFor(40, promptText.length);
    await this.assistantMessage(
      turn,
      [
        { type: 'text', text: "I'll create fake-output.txt." },
        { type: 'tool_use', id: toolUseId, name: 'Write', input },
      ],
      { stopReason: 'tool_use', usage: usage1 },
    );
    const assistantUuid = S.lastUuid;
    turn.pendingToolUseId = toolUseId;

    let decision;
    let suppressed = false;
    if (S.permissionMode === 'bypassPermissions' || S.permissionMode === 'acceptEdits') {
      decision = { behavior: 'allow' };
    } else if (S.permissionMode === 'dontAsk') {
      // dontAsk is an interactive session that denies by permission-mode policy (not the non-interactive fallback below).
      decision = { behavior: 'deny', message: `Permission to use Write has been denied by the "don't ask" permission mode.` };
    } else if (!S.stdioPermissions) {
      decision = { behavior: 'deny', message: `Permission to use Write has been denied because Claude Code is running in a non-interactive mode.` };
    } else {
      this.stateChanged('requires_action');
      const tail = permissionTail(toolUseId);
      suppressed = tail.suppress_always_allow_rule === true;
      decision = await this.host.askPermission(turn, {
        subtype: 'can_use_tool',
        tool_name: 'Write',
        display_name: 'Write',
        input,
        description: `Write ${path.basename(filePath)}`,
        title: `Claude wants to create ${path.basename(filePath)}`,
        // Kept under suppress too: the CLI never filters its suggestions by the flag (TF 5.5).
        permission_suggestions: [{ type: 'setMode', mode: 'acceptEdits', destination: 'session' }],
        blocked_path: filePath,
        ...tail,
      });
      if (turn.aborted || decision?.cancelled) throw new Aborted();
      recordPermissionAnswer('Write', decision);
      this.stateChanged('running');
    }
    turn.pendingToolUseId = null;

    const behavior = decision?.behavior === 'allow' ? 'allow' : 'deny';
    if (behavior === 'allow') {
      for (const upd of appliedUpdates(decision.updatedPermissions, 'Write', suppressed)) {
        if (upd?.type === 'setMode' && PERMISSION_MODES.includes(upd.mode)) S.permissionMode = upd.mode;
      }
      const effectiveInput = decision.updatedInput && Object.keys(decision.updatedInput).length ? decision.updatedInput : input;
      const resultText = `File created successfully at: ${effectiveInput.file_path ?? filePath}`;
      const toolUseResult = { type: 'create', filePath: effectiveInput.file_path ?? filePath, content: effectiveInput.content ?? '', structuredPatch: [] };
      const blocks = [{ tool_use_id: toolUseId, type: 'tool_result', content: resultText }];
      const rec = S.append('user', { message: { role: 'user', content: blocks }, toolUseResult, sourceToolAssistantUUID: assistantUuid });
      this.emit({ type: 'user', message: { role: 'user', content: blocks }, parent_tool_use_id: null, session_id: S.sid, uuid: rec.uuid, timestamp: rec.timestamp, tool_use_result: toolUseResult });
      await turn.pause();
      const reply = 'Created fake-output.txt.';
      const usage2 = this.usageFor(8, 0);
      await this.assistantMessage(turn, [{ type: 'text', text: reply }], { usage: usage2 });
      S.okTurns++;
      this.emit(this.resultFrame({ text: reply, usage: sumUsage(usage1, usage2), started, numTurns: 2 }));
      return;
    }

    const denyMessage =
      decision?.message ||
      "The user doesn't want to proceed with this tool use. The tool use was rejected (eg. if it was a file edit, the new_string was NOT written to the file). STOP what you are doing and wait for the user to tell you how to proceed.";
    this.emit({ type: 'system', subtype: 'permission_denied', tool_name: 'Write', tool_use_id: toolUseId, message: denyMessage, session_id: S.sid, uuid: uuid() });
    S.permissionDenials.push({ tool_name: 'Write', tool_use_id: toolUseId, tool_input: input });
    const blocks = [{ type: 'tool_result', content: denyMessage, is_error: true, tool_use_id: toolUseId }];
    const rec = S.append('user', { message: { role: 'user', content: blocks }, toolUseResult: `Error: ${denyMessage}`, sourceToolAssistantUUID: assistantUuid });
    this.emit({ type: 'user', message: { role: 'user', content: blocks }, parent_tool_use_id: null, session_id: S.sid, uuid: rec.uuid, timestamp: rec.timestamp, tool_use_result: `Error: ${denyMessage}` });
    await turn.pause();
    if (decision?.interrupt) {
      S.append('user', { message: { role: 'user', content: [{ type: 'text', text: '[Request interrupted by user for tool use]' }] } });
      this.emit(this.resultFrame({ subtype: 'error_during_execution', isError: true, usage: usage1, started, stopReason: null, extra: { errors: [] } }));
      return;
    }
    const reply = "Understood, I won't write the file.";
    const usage2 = this.usageFor(10, 0);
    await this.assistantMessage(turn, [{ type: 'text', text: reply }], { usage: usage2 });
    S.okTurns++;
    this.emit(this.resultFrame({ text: reply, usage: sumUsage(usage1, usage2), started, numTurns: 2 }));
  }

  // Scenario `plan`: write a short plan, then raise a real ExitPlanMode can_use_tool request offering BOTH setMode answers (research §6).
  async planTurn(turn, started, promptText) {
    const S = this.S;
    const toolUseId = `toolu_${rand(12)}`;
    const plan = [
      "Here's my plan:",
      '',
      '1. Read the berth schedule and the availability model.',
      '2. Add the availability check to the scheduler.',
      '3. Update the README and add a unit test.',
    ].join('\n');
    const usage1 = this.usageFor(40, promptText.length);
    // The plan text is the most recent assistant text (the host reads it from the transcript; ExitPlanMode input carries no plan, research §6).
    await this.assistantMessage(
      turn,
      [
        { type: 'text', text: plan },
        { type: 'tool_use', id: toolUseId, name: 'ExitPlanMode', input: {} },
      ],
      { stopReason: 'tool_use', usage: usage1 },
    );
    const assistantUuid = S.lastUuid;
    turn.pendingToolUseId = toolUseId;

    let decision;
    if (!S.stdioPermissions) {
      decision = { behavior: 'deny', message: 'Plan approval is not available in non-interactive mode.' };
    } else {
      this.stateChanged('requires_action');
      decision = await this.host.askPermission(turn, {
        subtype: 'can_use_tool',
        tool_name: 'ExitPlanMode',
        display_name: 'Exit plan mode',
        input: {},
        description: 'Exit plan mode and start on the plan',
        title: 'Claude is ready to start',
        // BOTH documented answers (research §6): "approve & auto-accept edits" and "approve & keep asking".
        permission_suggestions: [
          { type: 'setMode', mode: 'acceptEdits', destination: 'session' },
          { type: 'setMode', mode: 'default', destination: 'session' },
        ],
        ...permissionTail(toolUseId),
      });
      if (turn.aborted || decision?.cancelled) throw new Aborted();
      this.stateChanged('running');
    }
    turn.pendingToolUseId = null;

    const behavior = decision?.behavior === 'allow' ? 'allow' : 'deny';
    if (behavior === 'allow') {
      for (const upd of Array.isArray(decision.updatedPermissions) ? decision.updatedPermissions : []) {
        if (upd?.type === 'setMode' && PERMISSION_MODES.includes(upd.mode)) S.permissionMode = upd.mode;
      }
      const resultText = '[Plan Approved] The user approved your plan. You can now start coding.';
      const blocks = [{ tool_use_id: toolUseId, type: 'tool_result', content: resultText }];
      const rec = S.append('user', { message: { role: 'user', content: blocks }, sourceToolAssistantUUID: assistantUuid });
      this.emit({ type: 'user', message: { role: 'user', content: blocks }, parent_tool_use_id: null, session_id: S.sid, uuid: rec.uuid, timestamp: rec.timestamp });
      await turn.pause();
      const reply = `Plan approved. Starting the work in ${S.permissionMode} mode.`;
      const usage2 = this.usageFor(12, 0);
      await this.assistantMessage(turn, [{ type: 'text', text: reply }], { usage: usage2 });
      S.okTurns++;
      this.emit(this.resultFrame({ text: reply, usage: sumUsage(usage1, usage2), started, numTurns: 2 }));
      return;
    }

    // Keep planning: a denial leaves the session in plan mode. The CLI marks it "[Plan Rejected] …".
    const denyMessage = decision?.message || '[Plan Rejected] The user wants to keep refining the plan first.';
    this.emit({ type: 'system', subtype: 'permission_denied', tool_name: 'ExitPlanMode', tool_use_id: toolUseId, message: denyMessage, session_id: S.sid, uuid: uuid() });
    const blocks = [{ type: 'tool_result', content: denyMessage, is_error: true, tool_use_id: toolUseId }];
    const rec = S.append('user', { message: { role: 'user', content: blocks }, toolUseResult: `Error: ${denyMessage}`, sourceToolAssistantUUID: assistantUuid });
    this.emit({ type: 'user', message: { role: 'user', content: blocks }, parent_tool_use_id: null, session_id: S.sid, uuid: rec.uuid, timestamp: rec.timestamp, tool_use_result: `Error: ${denyMessage}` });
    await turn.pause();
    const reply = 'Understood — I will keep planning and refine the approach.';
    const usage2 = this.usageFor(12, 0);
    await this.assistantMessage(turn, [{ type: 'text', text: reply }], { usage: usage2 });
    S.okTurns++;
    this.emit(this.resultFrame({ text: reply, usage: sumUsage(usage1, usage2), started, numTurns: 2 }));
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Scenario `agents`: background sub-agents + a dynamic workflow (research-agents §1–2). All labels/ids/paths are SYNTHETIC.

  /** A system frame with the standard envelope fields the reducer ignores (session_id, uuid). */
  sys(subtype, extra) {
    return { type: 'system', subtype, session_id: this.S.sid, uuid: uuid(), ...extra };
  }

  // Background-task frames as CLI 2.1.292 sends them (TF 5.8): a `run_id` on every task_* frame and every level entry, monotonic per
  // task; the level signal lists a starting task before its task_started; a task ends with task_updated {status, end_time} →
  // task_notification → background_tasks_changed without it (2.1.284 sent the level first and had no run ids).

  /** A task's current run id (9 base36 chars of max(now, previous + 1), a dash, 8 hex); `next` opens a new run of the same task. */
  runIdOf(taskId, next = false) {
    const runs = (this.runIds ??= new Map());
    const prev = runs.get(taskId);
    if (prev && !next) return prev;
    const at = Math.max(Date.now(), prev ? parseInt(prev.split('-')[0], 36) + 1 : 0);
    const id = `${at.toString(36).padStart(9, '0')}-${hex(8)}`;
    runs.set(taskId, id);
    return id;
  }

  /**
   * The level signal: every live task (replace semantics), each entry with its run_id and, when it has one, its parent_task_id; then the
   * `bash` scenario's moved commands and the `background` scenario's agent, which keep their own state (with their run_ids too).
   */
  emitLevel() {
    const tasks = [...(this.level ?? new Map()).values()].map((e) => ({
      task_id: e.task_id, run_id: this.runIdOf(e.task_id), task_type: e.task_type, description: e.description,
      ...(e.parent_task_id ? { parent_task_id: e.parent_task_id } : {}),
    }));
    for (const [id, sh] of this.shells) tasks.push({ task_id: id, run_id: this.runIdOf(id), task_type: 'local_bash', description: sh.description });
    const a = this.bgAgent;
    if (a && !a.stopped && !a.done) tasks.push({ task_id: a.taskId, run_id: this.runIdOf(a.taskId), task_type: 'local_agent', description: a.description });
    this.emit(this.sys('background_tasks_changed', { tasks }));
  }

  /** A task, or a new run of one (`resume`), starts: it joins the level, then its task_started. `frame`: the rest of task_started. */
  startTask(entry, frame = {}, { resume = false } = {}) {
    const runId = this.runIdOf(entry.task_id, resume);
    (this.level ??= new Map()).set(entry.task_id, entry);
    this.emitLevel();
    this.emit(this.sys('task_started', {
      task_id: entry.task_id, run_id: runId, ...(entry.parent_task_id ? { parent_task_id: entry.parent_task_id } : {}),
      task_type: entry.task_type, description: entry.description, ...frame,
    }));
  }

  /** A task_progress frame of the task's current run. */
  taskProgress(taskId, frame) {
    this.emit(this.sys('task_progress', { task_id: taskId, run_id: this.runIdOf(taskId), ...frame }));
  }

  /**
   * A task's run ends, in 2.1.292's order: task_updated (completed | failed | killed, end_time), task_notification (completed | failed |
   * stopped, with `n`: summary, tool_use_id, usage, reason…), then the level without it.
   */
  endTask(taskId, status, n = {}) {
    const runId = this.runIdOf(taskId);
    this.emit(this.sys('task_updated', { task_id: taskId, run_id: runId, patch: { status: status === 'stopped' ? 'killed' : status, end_time: Date.now() } }));
    this.emit(this.sys('task_notification', { task_id: taskId, run_id: runId, status, output_file: this.outputFile(taskId), summary: '', ...n }));
    this.level?.delete(taskId);
    this.emitLevel();
  }

  /** Where the CLI keeps a task's output (`/private/tmp/claude-<uid>/<slug>/<sid>/tasks/<id>.output`; TF 5.8). Named, never written. */
  outputFile(taskId) {
    return path.join('/private/tmp', `claude-${process.getuid?.() ?? 0}`, projectSlug(this.S.cwd), this.S.sid, 'tasks', `${taskId}.output`);
  }

  /** A main-thread tool result: the transcript record and its `user` frame (with `tool_use_result` when given). */
  toolResult(toolUseId, content, toolUseResult, assistantUuid) {
    const S = this.S;
    const blocks = [{ tool_use_id: toolUseId, type: 'tool_result', content, is_error: false }];
    const rec = S.append('user', { message: { role: 'user', content: blocks }, ...(toolUseResult ? { toolUseResult } : {}), sourceToolAssistantUUID: assistantUuid });
    this.emit({ type: 'user', message: { role: 'user', content: blocks }, parent_tool_use_id: null, session_id: S.sid, uuid: rec.uuid, timestamp: rec.timestamp, ...(toolUseResult ? { tool_use_result: toolUseResult } : {}) });
  }

  /**
   * Launch one background sub-agent (local_agent) and one dynamic workflow (local_workflow) with phases/agents. Emits the real
   * task_started / background_tasks_changed / task_progress (with workflow_progress) frames and writes the on-disk journal, agent
   * metas, per-agent transcripts and the persisted script's `meta` literal. The tasks stay running until stop_task settles them.
   */
  launchBackgroundAgents() {
    const S = this.S;
    const sessionDir = path.join(path.dirname(S.transcriptPath), S.sid);
    const workflowId = `w${hex(8)}`;
    const agentId = `a${hex(16)}`;
    const runId = `wf_${hex(8)}-${hex(3)}`;
    const wfa = [`a${hex(16)}`, `a${hex(16)}`, `a${hex(16)}`];
    const toolUseId = `toolu_${rand(8)}`;
    const startedAtMs = Date.now();
    const model = 'claude-sonnet-4-6';
    // workflow_progress: one done, one running, one queued (research-agents §1.2 `start` with queuedAt and no startedAt = queued).
    const wfProgress = [
      { type: 'workflow_phase', index: 0, title: 'Plan' },
      { type: 'workflow_phase', index: 1, title: 'Implement' },
      { type: 'workflow_phase', index: 2, title: 'Verify' },
      { type: 'workflow_agent', index: 0, label: 'Draft the plan', state: 'done', phaseIndex: 0, phaseTitle: 'Plan', agentId: wfa[0], model, durationMs: 4200, tokens: 1200, toolCalls: 3, cached: false },
      { type: 'workflow_agent', index: 1, label: 'Add the repeat helper', state: 'progress', phaseIndex: 1, phaseTitle: 'Implement', agentId: wfa[1], startedAt: startedAtMs, model, lastToolName: 'Edit', lastToolSummary: 'Edited src/app.ts', tokens: 800, toolCalls: 2, isolation: 'worktree' },
      { type: 'workflow_agent', index: 2, label: 'Run the tests', state: 'start', phaseIndex: 2, phaseTitle: 'Verify', queuedAt: startedAtMs, agentId: wfa[2] },
    ];

    // The CLI persists the run's script and the agent's meta before the tasks start, so a host's disk read never sees a run's journal
    // without its script (the merge names a live run's disk twin by the script's `meta.name`).
    writeAgentsDisk(sessionDir, { agentId, runId, wfa, toolUseId, model, sid: S.sid, cwd: S.cwd, branch: S.branch });

    // Live frames. For a workflow `prompt` is the whole script and for an agent the full prompt — both are placeholders that must
    // never be stored anywhere on the task (the reducer drops them after deriving a title).
    this.startTask({ task_id: workflowId, task_type: 'local_workflow', description: 'Verify the changes' }, { workflow_name: 'Verify', spawn_depth: 1, prompt: 'WORKFLOW SCRIPT SOURCE — export const meta = {…} — MUST NOT BE STORED' });
    this.startTask({ task_id: agentId, task_type: 'local_agent', description: 'Review the diff' }, { subagent_type: 'reviewer', is_backgrounded: true, spawn_depth: 1, tool_use_id: toolUseId, prompt: 'AGENT PROMPT — MUST NOT BE STORED' });
    this.taskProgress(workflowId, { description: 'Implement: Add the repeat helper', usage: { total_tokens: 2000, tool_uses: 5, duration_ms: Date.now() - startedAtMs }, workflow_progress: wfProgress });
    this.taskProgress(agentId, { tool_use_id: toolUseId, description: 'Reading src/app.ts', subagent_type: 'reviewer', last_tool_name: 'Read', usage: { total_tokens: 900, tool_uses: 2, duration_ms: Date.now() - startedAtMs } });

    this.agentsState = {
      runId, workflowId, agentId, toolUseId, sessionDir, startedAtMs, wfProgress, model,
      scriptPath: path.join(sessionDir, 'workflows', 'scripts', `Verify-${runId}.js`),
      agentMetaPath: path.join(sessionDir, 'subagents', `agent-${agentId}.meta.json`),
      live: new Set([workflowId, agentId]),
    };
  }

  /** Scenario `agents`: launch background work, then finish the main turn (leaving it running) — or, on /permission/i, raise a Write permission. */
  async agentsTurn(turn, started, promptText) {
    const S = this.S;
    this.launchBackgroundAgents();
    if (/permission/i.test(promptText)) {
      // Leaves a pending permission while the background tasks run, so `awaiting` can win over the running-background rule.
      await this.permissionTurn(turn, started, promptText);
      return;
    }
    const reply = `Started background work (a sub-agent and the Verify workflow) for: ${promptText}`;
    const usage = this.usageFor(24, promptText.length);
    await this.assistantMessage(turn, [{ type: 'text', text: reply }], { usage });
    S.okTurns++;
    this.emit(this.resultFrame({ text: reply, usage, started }));
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Scenario `monitors`: one background researcher whose transcript grows step by step (ARCHITECTURE §5.8f; TF 5.16 result formats).
  // All labels, URLs and file contents are SYNTHETIC placeholders.

  /** Launch the researcher, reply, end the turn; the stepper keeps writing its transcript after the turn (the task stays running). */
  async monitorsTurn(turn, started, promptText) {
    const S = this.S;
    this.launchMonitorAgent();
    const reply = `Started a researcher for: ${promptText}`;
    const usage = this.usageFor(24, promptText.length);
    await this.assistantMessage(turn, [{ type: 'text', text: reply }], { usage });
    S.okTurns++;
    this.emit(this.resultFrame({ text: reply, usage, started }));
  }

  launchMonitorAgent() {
    const S = this.S;
    const sessionDir = path.join(path.dirname(S.transcriptPath), S.sid);
    const agentId = `a${hex(16)}`;
    const toolUseId = `toolu_${rand(8)}`;
    const model = 'claude-sonnet-4-6';
    const startedAtMs = Date.now();
    const description = 'Research berth pricing';
    this.startTask({ task_id: agentId, task_type: 'local_agent', description }, { subagent_type: 'researcher', is_backgrounded: true, spawn_depth: 1, tool_use_id: toolUseId, prompt: 'AGENT PROMPT — MUST NOT BE STORED' });
    this.taskProgress(agentId, { tool_use_id: toolUseId, description: 'Searching the web', subagent_type: 'researcher', last_tool_name: 'WebSearch', usage: { total_tokens: 400, tool_uses: 1, duration_ms: 10 } });
    const subagents = path.join(sessionDir, 'subagents');
    fs.mkdirSync(subagents, { recursive: true });
    writeJsonAtomic(path.join(subagents, `agent-${agentId}.meta.json`), { agentType: 'researcher', description, toolUseId, spawnDepth: 1, requestShape: 'background', requestNonInteractive: true, model });
    const st = {
      agentId, toolUseId, model, startedAtMs, description, cwd: S.cwd, sid: S.sid, branch: S.branch,
      file: path.join(subagents, `agent-${agentId}.jsonl`), lastUuid: null, stopped: false, done: false,
    };
    this.monitorState = st;
    void this.runMonitorSteps(st).catch(() => undefined);
  }

  /** Writes the researcher's 13 steps, each when its gate opens (or on the clock). */
  async runMonitorSteps(st) {
    const gate = env.FAKE_CLAUDE_MONITOR_GATE || '';
    const stepMs = intEnv('FAKE_CLAUDE_MONITOR_STEP_MS', 1500);
    const fetchMs = intEnv('FAKE_CLAUDE_MONITOR_FETCH_MS', 4000);
    const unrefSleep = (ms) => new Promise((r) => setTimeout(r, ms).unref());
    for (let n = 1; n <= 13; n++) {
      if (gate) {
        while (!st.stopped && !exists(path.join(gate, `go-${n}`))) await unrefSleep(50);
      } else {
        await unrefSleep(n === 4 || n === 10 ? fetchMs : stepMs);
      }
      if (st.stopped) return;
      writeMonitorStep(st, n);
      if (gate) {
        try {
          fs.mkdirSync(gate, { recursive: true });
          fs.writeFileSync(path.join(gate, `done-${n}`), '');
        } catch {
          /* the test cleans its gate dir up */
        }
      }
    }
    if (st.stopped) return;
    st.done = true;
    this.endTask(st.agentId, 'completed', { tool_use_id: st.toolUseId, summary: `${st.description} finished`, usage: { total_tokens: 3200, tool_uses: 8, duration_ms: Date.now() - st.startedAtMs } });
    this.bgChanged();
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Scenario `bash`: a foreground command a send now moves to the background (TF 5.4, as 2.1.292 does it). SYNTHETIC labels.

  /**
   * A foreground Bash (`sleep`, FAKE_CLAUDE_BASH_MS long, default 4000) with its task_started `is_backgrounded:false`. An interrupt kills
   * it. A "now" message from a person (2.1.292) moves it to the background: background_tasks_changed, task_updated is_backgrounded, the
   * "moved to the background" tool result with `backgroundedToDeliverMessage`, and the turn ends aborted_tools; the command finishes later
   * as a background task (task_notification completed, then the CLI's own wake turn). Any other "now" waits for it, then ends the turn
   * aborted_tools.
   */
  async bashTurn(turn, started, promptText) {
    const S = this.S;
    const ms = intEnv('FAKE_CLAUDE_BASH_MS', 4000);
    const toolUseId = `toolu_${rand(12)}`;
    const input = { command: `sleep ${Math.max(1, Math.ceil(ms / 1000))}`, description: 'Run the berth import' };
    const usage1 = this.usageFor(30, promptText.length);
    await this.assistantMessage(turn, [{ type: 'text', text: 'Running the berth import.' }, { type: 'tool_use', id: toolUseId, name: 'Bash', input }],
      { stopReason: 'tool_use', usage: usage1 });
    const assistantUuid = S.lastUuid;
    const taskId = `b${hex(8)}`;
    const t0 = Date.now();
    this.emit(this.sys('task_started', { task_id: taskId, run_id: this.runIdOf(taskId), tool_use_id: toolUseId, description: input.description, is_backgrounded: false, task_type: 'local_bash' }));
    turn.holdingTool = true;
    const outcome = await new Promise((resolve) => {
      const timer = setTimeout(() => resolve('done'), ms);
      turn.onAbort(() => {
        clearTimeout(timer);
        resolve('aborted');
      });
      turn.onPreempt = () => {
        clearTimeout(timer);
        resolve('moved');
      };
    });
    turn.holdingTool = false;
    turn.onPreempt = null;
    if (outcome === 'aborted') {
      // An interrupt kills a foreground command (Exit code 137 in the real CLI); its task ends with it, or a host would list it running.
      this.emit(this.sys('task_updated', { task_id: taskId, run_id: this.runIdOf(taskId), patch: { status: 'killed', end_time: Date.now() } }));
      this.emit(this.sys('task_notification', { task_id: taskId, run_id: this.runIdOf(taskId), tool_use_id: toolUseId, status: 'stopped', output_file: '', summary: input.description }));
      turn.pendingToolUseId = toolUseId;
      throw new Aborted();
    }
    const tool = (content, toolUseResult) => {
      const blocks = [{ tool_use_id: toolUseId, type: 'tool_result', content, is_error: false }];
      const rec = S.append('user', { message: { role: 'user', content: blocks }, toolUseResult, sourceToolAssistantUUID: assistantUuid });
      this.emit({ type: 'user', message: { role: 'user', content: blocks }, parent_tool_use_id: null, session_id: S.sid, uuid: rec.uuid, timestamp: rec.timestamp, tool_use_result: toolUseResult });
    };
    const plain = { stdout: '', stderr: '', interrupted: false, isImage: false, noOutputExpected: false };
    if (outcome === 'moved') {
      this.emit(this.sys('background_tasks_changed', { tasks: [...this.shells.keys(), taskId].map((id) => ({ task_id: id, run_id: this.runIdOf(id), task_type: 'local_bash', description: input.description })) }));
      this.emit(this.sys('task_updated', { task_id: taskId, run_id: this.runIdOf(taskId), patch: { is_backgrounded: true } }));
      const outputFile = path.join(os.tmpdir(), 'claude-fake', S.sid, 'tasks', `${taskId}.output`);
      tool(`Command was moved to the background (ID: ${taskId}) so that a message that arrived while it was running can reach you; it was not interrupted. Output is being written to: ${outputFile}. You will be notified when it completes. If it is still running after 30m in the background, it will be stopped and you will be notified. To check interim output, use Read on that file path.`,
        { ...plain, backgroundTaskId: taskId, backgroundedToDeliverMessage: true });
      const left = Math.max(50, ms - (Date.now() - t0));
      this.shells.set(taskId, { toolUseId, description: input.description, timer: setTimeout(() => this.shellDone(taskId), left) });
      turn.endedEarly = true;
      this.emit(this.resultFrame({ text: '', usage: usage1, started, numTurns: 2, stopReason: 'tool_use', extra: { terminal_reason: 'aborted_tools' } }));
      return;
    }
    // Finished where it started (bash-now-292): the registered task's notification, then the tool result.
    this.emit(this.sys('task_notification', { task_id: taskId, run_id: this.runIdOf(taskId), tool_use_id: toolUseId, status: 'completed', output_file: '', summary: input.description }));
    tool('(Bash completed with no output)', plain);
    if (turn.preempted) {
      // A "now" that did not move the command waited for it, and ends the turn here (TF 5.4: aborted_tools after the tool returned).
      turn.endedEarly = true;
      this.emit(this.resultFrame({ text: '', usage: usage1, started, numTurns: 2, stopReason: 'tool_use', extra: { terminal_reason: 'aborted_tools' } }));
      return;
    }
    await turn.pause();
    const reply = 'The berth import finished.';
    const usage2 = this.usageFor(8, 0);
    await this.assistantMessage(turn, [{ type: 'text', text: reply }], { usage: usage2 });
    S.okTurns++;
    this.emit(this.resultFrame({ text: reply, usage: sumUsage(usage1, usage2), started, numTurns: 2 }));
  }

  /** A command moved to the background finished: its notification, the level signal, then the CLI's wake turn (TF 5.4). */
  shellDone(taskId) {
    const sh = this.shells.get(taskId);
    if (!sh) return;
    this.shells.delete(taskId);
    const summary = `Background command "${sh.description}" completed (exit code 0)`;
    this.emit(this.sys('task_updated', { task_id: taskId, run_id: this.runIdOf(taskId), patch: { status: 'completed', end_time: Date.now() } }));
    this.emit(this.sys('task_notification', { task_id: taskId, run_id: this.runIdOf(taskId), tool_use_id: sh.toolUseId, status: 'completed', output_file: '', summary }));
    this.emitLevel();
    this.bgChanged();
    this.host.wake?.({ taskId, toolUseId: sh.toolUseId, taskType: 'local_bash', status: 'completed', summary });
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Scenario `background`: one background agent that finishes on its own and wakes the CLI (TF 5.4). SYNTHETIC labels.

  /**
   * Launches one background agent ("Index the berths"), replies and ends the turn. The agent finishes FAKE_CLAUDE_BG_MS later (default
   * 1500): task_updated completed, task_notification completed, background_tasks_changed, then the turn 2.1.292 starts by itself for it. On
   * /permission/i in the prompt it first asks to write a file AFTER the turn's result — can_use_tool with `agent_id` (TF 5.4, probed) — and
   * finishes FAKE_CLAUDE_BG_MS after the answer (allow or deny; a withdrawn ask ends it as stopped).
   */
  async backgroundTurn(turn, started, promptText) {
    const S = this.S;
    const taskId = `a${hex(16)}`;
    const toolUseId = `toolu_${rand(12)}`;
    const description = 'Index the berths';
    const usage1 = this.usageFor(30, promptText.length);
    await this.assistantMessage(turn, [{ type: 'tool_use', id: toolUseId, name: 'Agent', input: { description, prompt: 'AGENT PROMPT — MUST NOT BE STORED', subagent_type: 'general-purpose', run_in_background: true } }],
      { stopReason: 'tool_use', usage: usage1 });
    const assistantUuid = S.lastUuid;
    // 2.1.292's order: the level lists the starting task, then its task_started.
    const st = { taskId, toolUseId, description, ask: /permission/i.test(promptText), stopped: false, done: false, cancelAsk: null, timer: null };
    this.bgAgent = st;
    this.emitLevel();
    this.emit(this.sys('task_started', { task_id: taskId, run_id: this.runIdOf(taskId), tool_use_id: toolUseId, description, subagent_type: 'general-purpose', is_backgrounded: true, spawn_depth: 1, task_type: 'local_agent', prompt: 'AGENT PROMPT — MUST NOT BE STORED' }));
    const launched = { isAsync: true, status: 'async_launched', agentId: taskId, description, resolvedModel: S.model };
    const blocks = [{ tool_use_id: toolUseId, type: 'tool_result', content: [{ type: 'text', text: `Async agent launched successfully.\nagentId: ${taskId}` }] }];
    const rec = S.append('user', { message: { role: 'user', content: blocks }, toolUseResult: launched, sourceToolAssistantUUID: assistantUuid });
    this.emit({ type: 'user', message: { role: 'user', content: blocks }, parent_tool_use_id: null, session_id: S.sid, uuid: rec.uuid, timestamp: rec.timestamp, tool_use_result: launched });
    await turn.pause();
    const reply = `Started a background agent for: ${promptText}`;
    const usage2 = this.usageFor(12, 0);
    await this.assistantMessage(turn, [{ type: 'text', text: reply }], { usage: usage2 });
    S.okTurns++;
    this.emit(this.resultFrame({ text: reply, usage: sumUsage(usage1, usage2), started, numTurns: 2 }));
    // After the result: the agent works on (and maybe asks) with no turn running.
    st.timer = setTimeout(() => void this.runBackgroundAgent(st).catch(() => undefined), st.ask ? 50 : intEnv('FAKE_CLAUDE_BG_MS', 1500));
  }

  async runBackgroundAgent(st) {
    if (st.stopped || st.done) return;
    if (st.ask) {
      const filePath = path.join(this.S.cwd, 'berth-index.txt');
      const decision = await this.host.askDetached({
        subtype: 'can_use_tool', tool_name: 'Write', display_name: 'Write', input: { file_path: filePath, content: 'berth index\n' },
        description: 'Write berth-index.txt', blocked_path: filePath, tool_use_id: `toolu_${rand(12)}`, agent_id: st.taskId,
      }, st);
      if (st.stopped || st.done || decision?.cancelled) return;
      await new Promise((resolve) => {
        st.timer = setTimeout(resolve, intEnv('FAKE_CLAUDE_BG_MS', 1500));
      });
      if (st.stopped || st.done) return;
    }
    st.done = true;
    const summary = `${st.description} finished`;
    this.emit(this.sys('task_updated', { task_id: st.taskId, run_id: this.runIdOf(st.taskId), patch: { status: 'completed', end_time: Date.now() } }));
    this.emit(this.sys('task_notification', { task_id: st.taskId, run_id: this.runIdOf(st.taskId), tool_use_id: st.toolUseId, status: 'completed', output_file: '', summary, usage: { total_tokens: 1200, tool_uses: 3, duration_ms: 1500 } }));
    this.emitLevel();
    this.bgChanged();
    this.host.wake?.({ taskId: st.taskId, toolUseId: st.toolUseId, taskType: 'local_agent', status: 'completed', summary });
  }

  /**
   * Honour a stop_task control request: settle the named background task in 2.1.292's order (task_updated killed, a `stopped`
   * task_notification, the level without it). MuxCode's own stop names no cause: `Agent "<d>" was stopped`, `Background command "<d>"
   * was stopped` (TF 5.8).
   */
  handleStopTask(taskId) {
    const a = this.bgAgent;
    if (a && a.taskId === taskId) {
      if (a.stopped || a.done) return;
      a.stopped = true;
      clearTimeout(a.timer);
      a.cancelAsk?.();
      this.emit(this.sys('task_updated', { task_id: taskId, run_id: this.runIdOf(taskId), patch: { status: 'killed', end_time: Date.now() } }));
      this.emit(this.sys('task_notification', { task_id: taskId, run_id: this.runIdOf(taskId), tool_use_id: a.toolUseId, status: 'stopped', summary: `Agent "${a.description}" was stopped` }));
      this.emitLevel();
      this.bgChanged();
      return;
    }
    const sh = this.shells.get(taskId);
    if (sh) {
      clearTimeout(sh.timer);
      this.shells.delete(taskId);
      this.emit(this.sys('task_updated', { task_id: taskId, run_id: this.runIdOf(taskId), patch: { status: 'killed', end_time: Date.now() } }));
      this.emit(this.sys('task_notification', { task_id: taskId, run_id: this.runIdOf(taskId), tool_use_id: sh.toolUseId, status: 'stopped', summary: `Background command "${sh.description}" was stopped` }));
      this.emitLevel();
      this.bgChanged();
      return;
    }
    const mon = this.monitorState;
    if (mon && mon.agentId === taskId) {
      if (mon.stopped || mon.done) return;
      mon.stopped = true;
      this.endTask(taskId, 'stopped', { tool_use_id: mon.toolUseId, summary: `Agent "${mon.description}" was stopped`, usage: { total_tokens: 900, tool_uses: 2, duration_ms: Date.now() - mon.startedAtMs } });
      this.bgChanged();
      return;
    }
    if (this.stopShellsTask(taskId)) return;
    const st = this.agentsState;
    if (!st || !st.live.has(taskId)) return;
    st.live.delete(taskId);
    if (taskId === st.workflowId) {
      // The run has ended: write the snapshot (status killed -> stopped) so the disk view agrees, then notify.
      writeRunSnapshot(st, 'killed');
      this.endTask(taskId, 'stopped', { summary: 'Dynamic workflow "Verify" was stopped' });
    } else if (taskId === st.agentId) {
      // A stopped agent's authoritative marker is stoppedByUser in its meta (research-agents §1.3).
      try {
        const m = readJson(st.agentMetaPath) || {};
        m.stoppedByUser = true;
        writeJsonAtomic(st.agentMetaPath, m);
      } catch {
        /* best effort */
      }
      this.endTask(taskId, 'stopped', { tool_use_id: st.toolUseId, summary: 'Agent "Review the diff" was stopped', usage: { total_tokens: 900, tool_uses: 2, duration_ms: 3200 } });
    }
    this.bgChanged();
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Scenario `shells`: CLI 2.1.292's background shells, a nested agent and an agent's runs (TF 5.8). Labels, ids and output are SYNTHETIC.

  /**
   * The first prompt launches the work (header: `shells`). Later prompts start nothing new: one matching /resume/i resumes the
   * researcher with SendMessage once its run has ended, any other gets a short reply (a second turn, with its own system/init).
   */
  async shellsTurn(turn, started, promptText) {
    const S = this.S;
    if (!this.shellsState) return this.launchShells(turn, started, promptText);
    if (/resume/i.test(promptText)) return this.resumeResearcher(turn, started, promptText);
    if (/\bagain\b/i.test(promptText) && promptText.includes(this.shellsState.dev.command)) return this.restartDevServer(turn, started, promptText);
    const reply = `Noted: ${promptText}`;
    const usage = this.usageFor(8, promptText.length);
    await this.assistantMessage(turn, [{ type: 'text', text: reply }], { usage });
    S.okTurns++;
    this.emit(this.resultFrame({ text: reply, usage, started }));
  }

  async launchShells(turn, started, promptText) {
    const S = this.S;
    const subagents = path.join(path.dirname(S.transcriptPath), S.sid, 'subagents');
    const model = 'claude-sonnet-4-6';
    const agent = { id: `a${hex(16)}`, toolUseId: `toolu_${rand(8)}`, description: 'Survey the berths', type: 'researcher', startedAtMs: Date.now() };
    agent.lastToolUseId = agent.toolUseId; // the registry's tool_use_id: a SendMessage that resumes the agent replaces it
    const nested = { id: `a${hex(16)}`, toolUseId: `toolu_${rand(8)}`, description: 'Check the fees', type: 'general-purpose' };
    const build = { id: shellId(), toolUseId: `toolu_${rand(8)}`, description: 'Watch the build', command: 'npm run build -- --watch', out: '' };
    const dev = { id: shellId(), toolUseId: `toolu_${rand(8)}`, description: 'Start the dev server', command: 'npm run dev', out: '' };
    const st = { agent, nested, build, dev, shells: new Map([[build.id, build], [dev.id, dev]]) };
    this.shellsState = st;
    const bgText = (id) => this.bgLaunchText(id);
    // A sub-agent's frames reach the host with its Agent call as parent_tool_use_id, and on 2.1.292 its agent_id, type and description.
    const fwd = (role, content) =>
      this.emit({
        type: role, message: role === 'assistant' ? { id: `msg_${rand(12)}`, type: 'message', role, model, content, stop_reason: 'tool_use', stop_sequence: null, usage: { input_tokens: 4, output_tokens: 12 } } : { role, content },
        parent_tool_use_id: agent.toolUseId, agent_id: agent.id, subagent_type: agent.type, task_description: agent.description, session_id: S.sid, uuid: uuid(),
      });

    // 1. The main thread starts the researcher in the background and asks for high effort (2.1.292's Agent `effort`; its meta says so).
    const agentInput = { description: agent.description, prompt: 'AGENT PROMPT — MUST NOT BE STORED', subagent_type: agent.type, run_in_background: true, effort: 'high' };
    const usage1 = this.usageFor(30, promptText.length);
    await this.assistantMessage(turn, [{ type: 'tool_use', id: agent.toolUseId, name: 'Agent', input: agentInput }], { stopReason: 'tool_use', usage: usage1 });
    const agentAssistant = S.lastUuid;
    writeJsonAtomic(path.join(subagents, `agent-${agent.id}.meta.json`), { agentType: agent.type, description: agent.description, toolUseId: agent.toolUseId, spawnDepth: 1, requestShape: 'background', requestNonInteractive: true, model, effort: 'high' });
    writeJsonl(path.join(subagents, `agent-${agent.id}.jsonl`), agentTranscriptRecords({ sid: S.sid, cwd: S.cwd, branch: S.branch, agentId: agent.id, model, userText: 'Survey the berth pricing pages', assistantText: 'Started on the fee schedule.' }));
    this.startTask({ task_id: agent.id, task_type: 'local_agent', description: agent.description }, { tool_use_id: agent.toolUseId, is_backgrounded: true, spawn_depth: 1, subagent_type: agent.type, prompt: agentInput.prompt });
    this.toolResult(agent.toolUseId, [{ type: 'text', text: `Async agent launched successfully.\nagentId: ${agent.id} (internal ID - do not mention to user. Use SendMessage with to: '${agent.id}' to continue this agent.)\nThe agent is working in the background. You will be notified automatically when it completes.` }],
      { isAsync: true, status: 'async_launched', agentId: agent.id, description: agent.description, resolvedModel: model, prompt: agentInput.prompt, outputFile: this.outputFile(agent.id) }, agentAssistant);
    await turn.pause();

    // 2. The researcher starts a nested agent (spawn_depth 2, parent_task_id; its meta names the parent) and a shell of its own.
    fwd('assistant', [{ type: 'tool_use', id: nested.toolUseId, name: 'Agent', input: { description: nested.description, prompt: 'NESTED PROMPT — MUST NOT BE STORED', subagent_type: nested.type, run_in_background: true } }]);
    writeJsonAtomic(path.join(subagents, `agent-${nested.id}.meta.json`), { agentType: nested.type, description: nested.description, toolUseId: nested.toolUseId, parentAgentId: agent.id, spawnDepth: 2, requestShape: 'background', requestNonInteractive: true, model });
    writeJsonl(path.join(subagents, `agent-${nested.id}.jsonl`), agentTranscriptRecords({ sid: S.sid, cwd: S.cwd, branch: S.branch, agentId: nested.id, model, userText: 'Check the mooring fees', assistantText: 'Checked the fee table.' }));
    this.startTask({ task_id: nested.id, task_type: 'local_agent', description: nested.description, parent_task_id: agent.id }, { tool_use_id: nested.toolUseId, is_backgrounded: true, spawn_depth: 2, subagent_type: nested.type, prompt: 'NESTED PROMPT — MUST NOT BE STORED' });
    fwd('user', [{ tool_use_id: nested.toolUseId, type: 'tool_result', content: [{ type: 'text', text: `Async agent launched successfully.\nagentId: ${nested.id}` }] }]);
    await turn.pause();
    fwd('assistant', [{ type: 'tool_use', id: build.toolUseId, name: 'Bash', input: { command: build.command, description: build.description, run_in_background: true } }]);
    this.startTask({ task_id: build.id, task_type: 'local_bash', description: build.description, parent_task_id: agent.id }, { owned_by_subagent: true, tool_use_id: build.toolUseId, is_backgrounded: true });
    fwd('user', [{ tool_use_id: build.toolUseId, type: 'tool_result', content: bgText(build.id), is_error: false }]);
    await turn.pause();

    // 3. The main thread starts the dev server in the background.
    const usage2 = this.usageFor(20, 0);
    const devTimeout = intEnv('FAKE_CLAUDE_SHELL_TIMEOUT_MS', 0);
    const devInput = { command: dev.command, description: dev.description, run_in_background: true, ...(devTimeout > 0 ? { timeout: devTimeout } : {}) };
    await this.assistantMessage(turn, [{ type: 'tool_use', id: dev.toolUseId, name: 'Bash', input: devInput }], { stopReason: 'tool_use', usage: usage2 });
    const devAssistant = S.lastUuid;
    this.startTask({ task_id: dev.id, task_type: 'local_bash', description: dev.description }, { tool_use_id: dev.toolUseId, is_backgrounded: true });
    this.toolResult(dev.toolUseId, bgText(dev.id), { stdout: '', stderr: '', interrupted: false, isImage: false, noOutputExpected: false, backgroundTaskId: dev.id }, devAssistant);
    await turn.pause();
    const reply = `Started the dev server and a researcher for: ${promptText}`;
    const usage3 = this.usageFor(16, 0);
    await this.assistantMessage(turn, [{ type: 'text', text: reply }], { usage: usage3 });
    S.okTurns++;
    this.emit(this.resultFrame({ text: reply, usage: sumUsage(sumUsage(usage1, usage2), usage3), started, numTurns: 3 }));

    const limitMs = intEnv('FAKE_CLAUDE_BG_LIMIT_MS', 0);
    if (limitMs > 0) setTimeout(() => this.shellTimeLimit(st, dev), limitMs).unref();
    void this.runShellSteps(st).catch(() => undefined);
  }

  /** A background Bash's tool result text (2.1.292; TF 5.8): the launch line naming the task and its output file. */
  bgLaunchText(id) {
    return `Command running in background with ID: ${id}. Output is being written to: ${this.outputFile(id)}. You will be notified when it completes. To check interim output, use Read on that file path.`;
  }

  /**
   * MuxCode's "Ask Claude to start it again" (DESIGN §6.1): the model starts the dev server again in the background, with the timeout the
   * message asks for — a new Bash call and a new task (nothing in the protocol restarts a task, TF 5.8). The new shell joins the level.
   */
  async restartDevServer(turn, started, promptText) {
    const S = this.S;
    const st = this.shellsState;
    const ms = /(\d{4,})\s*ms\b/.exec(promptText);
    const timeout = ms ? Number(ms[1]) : 7_200_000;
    const dev = { id: shellId(), toolUseId: `toolu_${rand(8)}`, description: st.dev.description, command: st.dev.command, out: '' };
    const usage1 = this.usageFor(20, promptText.length);
    await this.assistantMessage(turn, [{ type: 'tool_use', id: dev.toolUseId, name: 'Bash', input: { command: dev.command, description: dev.description, run_in_background: true, timeout } }],
      { stopReason: 'tool_use', usage: usage1 });
    const assistantUuid = S.lastUuid;
    st.shells.set(dev.id, dev);
    this.startTask({ task_id: dev.id, task_type: 'local_bash', description: dev.description }, { tool_use_id: dev.toolUseId, is_backgrounded: true });
    this.toolResult(dev.toolUseId, this.bgLaunchText(dev.id), { stdout: '', stderr: '', interrupted: false, isImage: false, noOutputExpected: false, backgroundTaskId: dev.id }, assistantUuid);
    await turn.pause();
    const reply = 'Started the dev server again.';
    const usage2 = this.usageFor(8, 0);
    await this.assistantMessage(turn, [{ type: 'text', text: reply }], { usage: usage2 });
    S.okTurns++;
    this.emit(this.resultFrame({ text: reply, usage: sumUsage(usage1, usage2), started, numTurns: 2 }));
  }

  /** The shells' clock (header: `shells`): runs end, the build wakes the researcher, the dev server's output grows. */
  async runShellSteps(st) {
    const stepMs = intEnv('FAKE_CLAUDE_SHELL_STEP_MS', 1000);
    const flood = intEnv('FAKE_CLAUDE_SHELL_FLOOD', 0);
    const unrefSleep = (ms) => new Promise((r) => setTimeout(r, ms).unref());
    const { agent, nested, build, dev } = st;
    for (let n = 1; n <= 200; n++) {
      await unrefSleep(stepMs);
      if (this.shellsState !== st) return;
      if (n === 1) {
        if (this.level?.has(dev.id)) dev.out += DEV_SERVER_BANNER + (flood > 0 ? floodLines(flood) : '');
        this.endIfLive(nested.id, 'completed', { tool_use_id: nested.toolUseId, summary: 'Checked the fee table', usage: { total_tokens: 640, tool_uses: 1, duration_ms: Date.now() - agent.startedAtMs } });
        this.endIfLive(agent.id, 'completed', { tool_use_id: agent.lastToolUseId, summary: 'Surveyed the berth pages', usage: { total_tokens: 1200, tool_uses: 4, duration_ms: Date.now() - agent.startedAtMs } });
      } else if (n === 2) {
        if (!this.level?.has(build.id)) continue;
        build.out += 'build ok\n\n[exited with code 0]\n';
        this.endIfLive(build.id, 'completed', { tool_use_id: build.toolUseId, summary: `Background command "${build.description}" completed (exit code 0)` });
        // The shell's notification wakes the agent that launched it: a new run of the same task (TF 5.8).
        if (!this.level?.has(agent.id)) {
          this.startTask({ task_id: agent.id, task_type: 'local_agent', description: agent.description }, { tool_use_id: agent.lastToolUseId, is_backgrounded: true, spawn_depth: 1, subagent_type: agent.type, prompt: `<task-notification>\n<task-id>${build.id}</task-id>\n<status>completed</status>\n</task-notification>` }, { resume: true });
        }
      } else if (n === 3) {
        this.endIfLive(agent.id, 'completed', { tool_use_id: agent.lastToolUseId, summary: 'Read the build result', usage: { total_tokens: 300, tool_uses: 1, duration_ms: Date.now() - agent.startedAtMs } });
      } else if (this.level?.has(dev.id)) {
        dev.out += `\x1b[2m12:00:${String(n % 60).padStart(2, '0')}\x1b[22m \x1b[36m[vite]\x1b[39m page reload src/App.tsx\n`;
      }
    }
  }

  /**
   * endTask for a task that is still in the level; false when it already ended (a stop or the clock got there first). The held idle and a
   * closed stdin hear of it (bgChanged).
   */
  endIfLive(taskId, status, n) {
    if (!this.level?.has(taskId)) return false;
    this.endTask(taskId, status, n);
    this.bgChanged();
    return true;
  }

  /** On a /resume/i prompt: SendMessage to the researcher, which starts a new run of its task (TF 5.8), ending a step later. */
  async resumeResearcher(turn, started, promptText) {
    const S = this.S;
    const st = this.shellsState;
    const a = st.agent;
    const usage1 = this.usageFor(20, promptText.length);
    if (this.level?.has(a.id)) {
      const busy = 'The researcher is still working.';
      await this.assistantMessage(turn, [{ type: 'text', text: busy }], { usage: usage1 });
      S.okTurns++;
      this.emit(this.resultFrame({ text: busy, usage: usage1, started }));
      return;
    }
    const sendId = `toolu_${rand(8)}`;
    const message = 'Check the weekend rates too';
    // 2.1.292 appends the observable fields after the model's own keys (type, recipient, recipient_kind, content cut to 50 chars).
    const input = { to: a.id, message, summary: 'resume the survey', type: 'message', recipient: a.id, recipient_kind: 'agent', content: message.slice(0, 50) };
    await this.assistantMessage(turn, [{ type: 'tool_use', id: sendId, name: 'SendMessage', input }], { stopReason: 'tool_use', usage: usage1 });
    const assistantUuid = S.lastUuid;
    a.lastToolUseId = sendId;
    this.startTask({ task_id: a.id, task_type: 'local_agent', description: a.description }, { tool_use_id: sendId, is_backgrounded: true, spawn_depth: 1, subagent_type: a.type, prompt: message }, { resume: true });
    const result = { success: true, message: `Resuming agent ${a.id.slice(0, 7)}`, resumedAgentId: a.id };
    this.toolResult(sendId, [{ type: 'text', text: JSON.stringify(result) }], result, assistantUuid);
    await turn.pause();
    const reply = 'Resumed the researcher.';
    const usage2 = this.usageFor(8, 0);
    await this.assistantMessage(turn, [{ type: 'text', text: reply }], { usage: usage2 });
    S.okTurns++;
    this.emit(this.resultFrame({ text: reply, usage: sumUsage(usage1, usage2), started, numTurns: 2 }));
    setTimeout(() => {
      if (this.shellsState === st) this.endIfLive(a.id, 'completed', { tool_use_id: sendId, summary: 'Checked the weekend rates', usage: { total_tokens: 400, tool_uses: 2, duration_ms: Date.now() - a.startedAtMs } });
    }, intEnv('FAKE_CLAUDE_SHELL_STEP_MS', 1000)).unref();
  }

  /**
   * CLI 2.1.292 stops a chat session's background command at its background time limit (TF 5.8; FAKE_CLAUDE_BG_LIMIT_MS after the dev
   * server started): the output's closing "[killed]" line, task_updated killed → a `stopped` notification whose summary names the limit →
   * the level, then a turn the CLI starts on its own with the notification.
   */
  shellTimeLimit(st, sh) {
    if (this.shellsState !== st || !this.level?.has(sh.id)) return;
    sh.out += '\n[killed]\n';
    const runId = this.runIdOf(sh.id);
    const summary = `Background command "${sh.description}" was stopped after reaching its background time limit`;
    this.endTask(sh.id, 'stopped', { tool_use_id: sh.toolUseId, summary });
    const content = [
      '<task-notification>', `<task-id>${sh.id}</task-id>`, `<tool-use-id>${sh.toolUseId}</tool-use-id>`, `<output-file>${this.outputFile(sh.id)}</output-file>`,
      '<status>killed</status>', `<summary>${summary}</summary>`,
      '<note>If the work in progress still needs it, start it again with `run_in_background` and a longer `timeout`. If it already had the longest `timeout` allowed, do not restart it. Either way, report that it was stopped.</note>',
      '</task-notification>',
    ].join('\n');
    this.host.wake?.({ type: 'user', message: { role: 'user', content }, wake: true, origin: { kind: 'task-notification', producer: 'session-task', runId } });
    this.bgChanged();   // after the wake: its turn holds the idle; with stdin closed (no wake) the process may exit now
  }

  /**
   * A turn the CLI starts on its own for a task notification (TF 5.8): the notification becomes a `user` record of origin
   * task-notification (no `user` frame), the model answers, and the result carries the same origin.
   */
  async wokenTurn(turn, started, input) {
    const S = this.S;
    S.append('user', { message: { role: 'user', content: input.message.content }, origin: input.origin, promptSource: 'system', turnOrigin: 'task_notification' });
    const reply = 'The dev server was stopped at its background time limit. Start it again with a longer timeout if it is still needed.';
    const usage = this.usageFor(24, 0);
    await this.assistantMessage(turn, [{ type: 'text', text: reply }], { usage });
    S.okTurns++;
    this.emit(this.resultFrame({ text: reply, usage, started, extra: { origin: input.origin } }));
  }

  /**
   * get_task_output (CLI 2.1.292; SDK 0.3.292; TF 5.8): the last 8 KiB of a background shell's output decoded as UTF-8, `truncated`
   * when that is only the end, readable after the shell ended. An unknown id shaped like a shell's (`b` + 8 base36) reads as empty;
   * anything else (an agent's id) is refused: undefined.
   */
  taskOutput(taskId) {
    const sh = this.shellsState?.shells.get(taskId);
    if (sh) {
      const buf = Buffer.from(sh.out, 'utf8');
      const tail = buf.length > TASK_OUTPUT_TAIL_BYTES ? buf.subarray(buf.length - TASK_OUTPUT_TAIL_BYTES) : buf;
      return { output: tail.toString('utf8'), total_bytes: buf.length, truncated: tail.length < buf.length };
    }
    return /^b[0-9a-z]{8}$/.test(taskId) ? { output: '', total_bytes: 0, truncated: false } : undefined;
  }

  /** stop_task for a `shells` task (TF 5.8): `Background command "<d>" was stopped` or `Agent "<d>" was stopped`. False: not one of them. */
  stopShellsTask(taskId) {
    const st = this.shellsState;
    if (!st) return false;
    const sh = st.shells.get(taskId);
    const ag = [st.agent, st.nested].find((a) => a.id === taskId);
    if (!sh && !ag) return false;
    if (sh) this.endIfLive(taskId, 'stopped', { tool_use_id: sh.toolUseId, summary: `Background command "${sh.description}" was stopped` });
    else this.endIfLive(taskId, 'stopped', { tool_use_id: ag.lastToolUseId ?? ag.toolUseId, summary: `Agent "${ag.description}" was stopped` });
    return true;
  }
}

// ---------------------------------------------------------------------------------------------------------------
// agents scenario disk fixtures (SYNTHETIC; research-agents §2). All under the session dir projects/<slug>/<sid>/.

function writeJsonl(file, records) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${records.map((r) => JSON.stringify(r)).join('\n')}\n`);
}

/** A tiny two-record sub-agent transcript (isSidechain:true, agentId on every record; research-agents §2.2). */
function agentTranscriptRecords(o) {
  const base = (type, parentUuid) => ({
    parentUuid, isSidechain: true, userType: 'external', cwd: o.cwd, sessionId: o.sid, version: VERSION,
    gitBranch: o.branch, entrypoint: 'cli', type, agentId: o.agentId,
  });
  const t0 = Date.now() - 5000;
  const u = uuid();
  const a = uuid();
  return [
    { ...base('user', null), uuid: u, promptId: `prompt_${rand(6)}`, message: { role: 'user', content: o.userText }, timestamp: new Date(t0).toISOString() },
    { ...base('assistant', u), uuid: a, requestId: `req_${rand(8)}`, message: { id: `msg_${rand(8)}`, type: 'message', role: 'assistant', model: o.model, content: [{ type: 'text', text: o.assistantText }], stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 4, cache_creation_input_tokens: 100, cache_read_input_tokens: 2000, output_tokens: 20 } }, timestamp: new Date(t0 + 1000).toISOString() },
  ];
}

function writeAgentsDisk(sessionDir, o) {
  const subagents = path.join(sessionDir, 'subagents');
  const runDir = path.join(subagents, 'workflows', o.runId);
  // Standalone Agent-tool sub-agent: transcript + meta (no status/end time in the meta; §2.3).
  writeJsonl(path.join(subagents, `agent-${o.agentId}.jsonl`), agentTranscriptRecords({ sid: o.sid, cwd: o.cwd, branch: o.branch, agentId: o.agentId, model: o.model, userText: 'Review the diff for regressions', assistantText: 'I reviewed the diff and left a couple of notes.' }));
  writeJsonAtomic(path.join(subagents, `agent-${o.agentId}.meta.json`), { agentType: 'reviewer', description: 'Review the diff', toolUseId: o.toolUseId, spawnDepth: 1, requestShape: 'background', requestNonInteractive: true, model: o.model });
  // Workflow journal: agent 0 done, agents 1 & 2 started without a result (still running; §2.4).
  writeJsonl(path.join(runDir, 'journal.jsonl'), [
    { type: 'launched', runId: o.runId, timestamp: new Date().toISOString() },
    { type: 'started', key: '0', agentId: o.wfa[0], label: 'Draft the plan', phase: 'Plan' },
    { type: 'result', key: '0', agentId: o.wfa[0], result: 'ok' },
    { type: 'started', key: '1', agentId: o.wfa[1], label: 'Add the repeat helper', phase: 'Implement' },
    { type: 'started', key: '2', agentId: o.wfa[2], label: 'Run the tests', phase: 'Verify' },
  ]);
  // One workflow-agent transcript + meta (drawer target, resolved by runId + agentId).
  writeJsonl(path.join(runDir, `agent-${o.wfa[1]}.jsonl`), agentTranscriptRecords({ sid: o.sid, cwd: o.cwd, branch: o.branch, agentId: o.wfa[1], model: o.model, userText: 'Add the repeat helper to the scheduler', assistantText: 'Added the helper and a unit test.' }));
  writeJsonAtomic(path.join(runDir, `agent-${o.wfa[1]}.meta.json`), { agentType: 'workflow-subagent', description: 'Add the repeat helper', spawnDepth: 2, workflowPhase: 1, requestShape: 'background', requestNonInteractive: true, model: o.model });
  // Persisted workflow script with the `meta` literal the disk reader regex-matches for name/phases (the reader never keeps the text).
  const script = "export const meta = {\n  name: 'Verify',\n  description: 'Verify the changes',\n  phases: [\n    { title: 'Plan' },\n    { title: 'Implement' },\n    { title: 'Verify' },\n  ],\n};\nexport default async function run() { /* placeholder */ }\n";
  fs.mkdirSync(path.join(sessionDir, 'workflows', 'scripts'), { recursive: true });
  fs.writeFileSync(path.join(sessionDir, 'workflows', 'scripts', `Verify-${o.runId}.js`), script);
}

/** One `monitors` step: the records it appends to the researcher's transcript (see the scenario in the header). */
function writeMonitorStep(st, n) {
  const records = [];
  const base = (type) => ({
    parentUuid: st.lastUuid, isSidechain: true, userType: 'external', cwd: st.cwd, sessionId: st.sid, version: VERSION,
    gitBranch: st.branch, entrypoint: 'cli', type, agentId: st.agentId,
  });
  const push = (rec) => {
    records.push(rec);
    st.lastUuid = rec.uuid;
  };
  const usage = { input_tokens: 4, cache_creation_input_tokens: 100, cache_read_input_tokens: 2000, output_tokens: 20 };
  const assistant = (content, stopReason) => push({
    ...base('assistant'), uuid: uuid(), requestId: `req_${rand(8)}`, timestamp: new Date().toISOString(),
    message: { id: `msg_${rand(8)}`, type: 'message', role: 'assistant', model: st.model, content, stop_reason: stopReason, stop_sequence: null, usage },
  });
  const call = (id, name, input) => {
    assistant([{ type: 'tool_use', id, name, input }], 'tool_use');
    st.lastCallUuid = st.lastUuid;
  };
  const result = (id, content, isError = false) => push({
    ...base('user'), uuid: uuid(), timestamp: new Date().toISOString(), sourceToolAssistantUUID: st.lastCallUuid,
    message: { role: 'user', content: [{ tool_use_id: id, type: 'tool_result', content, ...(isError ? { is_error: true } : {}) }] },
  });
  const src = path.join(st.cwd, 'src');
  switch (n) {
    case 1:
      push({ ...base('user'), uuid: uuid(), promptId: `prompt_${rand(6)}`, timestamp: new Date().toISOString(), message: { role: 'user', content: 'Find what a 12 m berth costs per night.' } });
      call('toolu_mon_1', 'WebSearch', { query: 'harbor berth pricing' });
      break;
    case 2:
      result('toolu_mon_1', 'Web search results for query: "harbor berth pricing"\n\nLinks: [{"title":"Berth pricing guide","url":"https://docs.example.com/berths"},{"title":"Harbor fees","url":"https://example.org/fees"},{"title":"Marina rates","url":"https://www.example.net/rates"}]\n\nThe berth pricing guide lists nightly rates by length.\n\nREMINDER: You MUST include the sources above in your response to the user using markdown hyperlinks.');
      break;
    case 3:
      call('toolu_mon_3', 'WebFetch', { url: env.FAKE_CLAUDE_MONITOR_URL || 'https://example.com/berths', prompt: 'What does a 12 m berth cost per night?' });
      break;
    case 4:
      result('toolu_mon_3', 'A **12 m berth** costs 42 per night in high season.\n\n- Low season: 30 per night\n- Power hook-up included');
      break;
    case 5: {
      assistant([{ type: 'thinking', thinking: 'The page gives the rate; check how the app computes free berths.', signature: '' }], null);
      const file = path.join(src, 'berths.ts');
      call('toolu_mon_5', 'Read', { file_path: file, offset: 6, limit: 3 });
      const text = readText(file);
      if (text === null || text === undefined) result('toolu_mon_5', 'File does not exist.', true);
      else result('toolu_mon_5', text.split('\n').slice(5, 8).map((line, i) => `${String(i + 6).padStart(6)}\t${line}`).join('\n'));
      break;
    }
    case 6:
      call('toolu_mon_6m', 'mcp__harbor_docs__lookup_berth_rates', { length: '12 m' });
      result('toolu_mon_6m', 'A 12 m berth: 42 per night in high season.');
      call('toolu_mon_6', 'Read', { file_path: path.join(st.cwd, '.env') });
      result('toolu_mon_6', '     1\tHARBOR_MODE=placeholder');
      break;
    case 7: {
      call('toolu_mon_7', 'Grep', { pattern: 'freeBerths', path: src, output_mode: 'content', '-n': true });
      const lines = [];
      for (const f of monitorFiles(src)) {
        (readText(f) ?? '').split('\n').forEach((line, i) => {
          if (line.includes('freeBerths')) lines.push(`${f}:${i + 1}:${line}`);
        });
      }
      result('toolu_mon_7', lines.length ? lines.join('\n') : 'No matches found');
      break;
    }
    case 8: {
      call('toolu_mon_8', 'Glob', { pattern: 'src/**/*.ts' });
      const files = monitorFiles(src).filter((f) => f.endsWith('.ts'));
      result('toolu_mon_8', files.length ? files.join('\n') : 'No files found');
      break;
    }
    case 9:
      call('toolu_mon_9', 'WebFetch', { url: env.FAKE_CLAUDE_MONITOR_URL2 || 'https://example.org/fees', prompt: 'List the harbour fees.' });
      break;
    case 10:
      result('toolu_mon_9', 'Harbour dues are 5 per metre per night.');
      break;
    case 11:
      call('toolu_mon_11', 'WebFetch', { url: 'http://192.168.1.1/admin', prompt: 'Read the router page.' });
      break;
    case 12:
      result('toolu_mon_11', '<tool_use_error>Could not fetch http://192.168.1.1/admin</tool_use_error>', true);
      break;
    case 13:
      assistant([{ type: 'text', text: 'A 12 m berth costs 42 per night.' }], 'end_turn');
      break;
    default:
      return;
  }
  fs.mkdirSync(path.dirname(st.file), { recursive: true });
  fs.appendFileSync(st.file, records.map((r) => `${JSON.stringify(r)}\n`).join(''));
}

/** Every file under `dir` (node_modules and dot-dirs skipped), sorted: the `monitors` Grep and Glob results. */
function monitorFiles(dir) {
  const out = [];
  const walk = (d) => {
    let entries = [];
    try {
      entries = fs.readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) {
        if (e.name !== 'node_modules' && !e.name.startsWith('.')) walk(p);
      } else if (e.isFile()) {
        out.push(p);
      }
    }
  };
  walk(dir);
  return out.sort();
}

/** The run snapshot workflows/<runId>.json, written only when the run ends (§2.5). status: completed | failed | killed. */
function writeRunSnapshot(st, status) {
  writeJsonAtomic(path.join(st.sessionDir, 'workflows', `${st.runId}.json`), {
    runId: st.runId, timestamp: new Date().toISOString(), taskId: st.workflowId, scriptPath: st.scriptPath,
    status, workflowName: 'Verify', summary: 'Verify the changes', title: 'Verify', startTime: st.startedAtMs,
    defaultModel: st.model, phases: [{ title: 'Plan' }, { title: 'Implement' }, { title: 'Verify' }],
    agentCount: 3, durationMs: Math.max(0, Date.now() - st.startedAtMs), totalTokens: 2000, totalToolCalls: 5,
    logs: [], workflowProgress: st.wfProgress,
  });
}

function sumUsage(a, b) {
  return {
    input_tokens: a.input_tokens + b.input_tokens,
    cache_creation_input_tokens: a.cache_creation_input_tokens + b.cache_creation_input_tokens,
    cache_read_input_tokens: a.cache_read_input_tokens + b.cache_read_input_tokens,
    output_tokens: a.output_tokens + b.output_tokens,
  };
}

// ---------------------------------------------------------------------------------------------------------------
// session option parsing shared by all session modes

function sessionOptions(args, defaultEntrypoint) {
  const mode = args.get('--permission-mode') ?? 'default';
  if (!PERMISSION_MODES.includes(mode)) {
    err(`error: option '--permission-mode <mode>' argument '${mode}' is invalid. Allowed choices are ${PERMISSION_MODES.join(', ')}.\n`);
    return null;
  }
  let effort = args.get('--effort');
  if (effort !== undefined && !isEffort(effort)) {
    // The real CLI warns and runs on the default effort (2.1.273).
    err(`Warning: Unknown --effort value '${effort}' — ignoring it and using the default effort. Valid values: ${EFFORT_LEVELS.join(', ')}.\n`);
    effort = undefined;
  }
  return {
    model: args.get('--model') ? resolveModel(args.get('--model')) : defaultModel(),
    permissionMode: mode,
    stdioPermissions: args.get('--permission-prompt-tool') === 'stdio',
    partial: args.has('--include-partial-messages'),
    defaultEntrypoint,
    effort: effort ?? null,
  };
}

function notFoundExit(id, streamJson) {
  const msg = `No conversation found with session ID: ${id}`;
  if (streamJson) {
    out(
      `${JSON.stringify({
        type: 'result',
        subtype: 'error_during_execution',
        duration_ms: 0,
        duration_api_ms: 0,
        is_error: true,
        num_turns: 0,
        stop_reason: null,
        session_id: id,
        total_cost_usd: 0,
        usage: { input_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 0, server_tool_use: { web_search_requests: 0, web_fetch_requests: 0 }, service_tier: 'standard' },
        modelUsage: {},
        permission_denials: [],
        errors: [msg],
        uuid: uuid(),
      })}\n`,
    );
  }
  err(`${msg}\n`);
  finish(1);
}

// ---------------------------------------------------------------------------------------------------------------
// stream-json mode (TF 5.4, 5.6)

/** The CLI's `Le()` truthiness for an env switch: 1, true, yes, on (any case). */
const envTruthy = (v) => typeof v === 'string' && ['1', 'true', 'yes', 'on'].includes(v.trim().toLowerCase());

/**
 * 2.1.292's provider_not_allowed text (TF 5.15) for a claude.ai sign-in on a machine whose managed settings list only Amazon Bedrock in
 * allowedProviders: the allowed providers, the cause, a blank line, the fix and the admins' line, as `KC()` in the binary builds them.
 */
const PROVIDER_NOT_ALLOWED_TEXT = [
  "Your organization's managed settings allow Claude Code to use: Amazon Bedrock.",
  'This session would go to the Anthropic API directly (a claude.ai or Console sign-in, or an Anthropic API key).',
  '',
  'To continue: configure an allowed provider — Amazon Bedrock: set CLAUDE_CODE_USE_BEDROCK=1 with AWS credentials (https://code.claude.com/docs/en/amazon-bedrock) — then run claude again, or ask your administrator.',
  'Admins: add "anthropic" to allowedProviders to permit it.',
].join('\n');

/**
 * The two 2.1.312 reasons for an organisation that requires its policy limits and managed settings before a session starts (TF 5.15).
 * The SDK's description of each (SDKStartupFailureReason) stands in for the CLI's own stderr text, which was not captured: SYNTHETIC.
 */
const ORG_CONFIG_REQUIRED_UNAVAILABLE_TEXT = "Your organization requires its policy limits and managed settings before a session starts, and they could not be loaded. Check your network or proxy and try again.";
const ORG_CONFIG_REFUSED_TEXT = "Your organization's policy limits and managed settings could not be loaded: Anthropic refused them for this sign-in. Sign in again, or ask your administrator.";

/**
 * 2.1.314's sandbox_required_unavailable (TF 5.15): a working sandbox is required and cannot run in the session. SYNTHETIC, like the two
 * above: the SDK's description stands in for the CLI's own stderr text, which was not captured.
 */
const SANDBOX_REQUIRED_UNAVAILABLE_TEXT = "A working sandbox is required, but it cannot run in this session (bubblewrap is missing or this platform is not supported). Make the sandbox available, or ask your administrator to change the requirement.";

/**
 * FAKE_CLAUDE_STARTUP_FAILURE (the header): the start-up failure 2.1.314 reports for that reason. Its text goes to stderr; with
 * CLAUDE_CODE_STARTUP_FAILURE_RESULTS set (stream-json only, as here) a zeroed result carrying it and the reason comes first, before any
 * initialize answer (the kill switch's without a result_index). Then exit 1. The kill switch asks for 2.1.300, a version above VERSION.
 */
function startupFailureExit(reason) {
  const text = reason === 'cli_version_too_old'
    ? `It looks like your version of Claude Code (${VERSION}) needs an update.\nA newer version (2.1.300 or higher) is required to continue.\n\nTo update, please run:\n    claude update\n\nThis will ensure you have access to the latest features and improvements.`
    : reason === 'proxy_invalid'
      ? `Invalid proxy URL in HTTPS_PROXY: "${env.HTTPS_PROXY ?? ''}" cannot be parsed as a URL.\nProxy settings must be a complete URL including the scheme, e.g. "http://proxy.example.com:8080".\nFix or unset HTTPS_PROXY and restart Claude Code.`
      : reason === 'provider_not_allowed'
        ? PROVIDER_NOT_ALLOWED_TEXT
        : reason === 'org_config_required_unavailable'
          ? ORG_CONFIG_REQUIRED_UNAVAILABLE_TEXT
          : reason === 'org_config_refused'
            ? ORG_CONFIG_REFUSED_TEXT
            : reason === 'sandbox_required_unavailable'
              ? SANDBOX_REQUIRED_UNAVAILABLE_TEXT
              : env.FAKE_CLAUDE_STARTUP_FAILURE_TEXT || `Claude Code could not start (${reason}).`;
  if (envTruthy(env.CLAUDE_CODE_STARTUP_FAILURE_RESULTS)) {
    const zero = { input_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 0 };
    out(`${JSON.stringify({
      type: 'result', subtype: 'error_during_execution', is_error: true, duration_ms: 0, duration_api_ms: 0, num_turns: 0, stop_reason: null,
      session_id: '', total_cost_usd: 0, usage: zero, modelUsage: {}, permission_denials: [], errors: [text], startup_failure_reason: reason,
      ...(reason === 'cli_version_too_old' ? {} : { result_index: 0 }), uuid: uuid(),
    })}\n`);
  }
  err(`\n${text}\n`);
  return finish(1);
}

// SDK MCP servers (TF 5.14). The CLI's sdk-control client negotiates the legacy way only: it asks one version (2025-11-25 on 2.1.292,
// FAKE_CLAUDE_MCP_CLIENT_PROTOCOL here) and accepts a server answering any of MCP_LEGACY_VERSIONS — never 2026-07-28.
const MCP_LEGACY_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05', '2024-10-07'];
const MCP_CLIENT_PROTOCOL = env.FAKE_CLAUDE_MCP_CLIENT_PROTOCOL || '2025-11-25';
const isRecord = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * initialize.sdk_mcp_manifests_parked as 2.1.292 answers it (TF 5.14), for each declared name with a manifest entry, checked in the
 * CLI's order: `malformed` when the field is not an object (every declared name), or the entry or its initializeResult is not one, or its
 * toolsListResult is neither absent (null counts as absent) nor an object; `already_connected` for a server this process has connected
 * (`connected(name)`: a second initialize); `protocol_version_mismatch` when initializeResult's protocolVersion is not exactly the version
 * the client asks; else `parked`. Undefined (no key) when initialize carried no manifests (absent or null) or named no servers.
 */
function mcpManifestOutcomes(manifests, names, connected) {
  if (manifests === undefined || manifests === null || names.length === 0) return undefined;
  const outcomes = {};
  for (const name of names) {
    if (isRecord(manifests) && !Object.prototype.hasOwnProperty.call(manifests, name)) continue;
    const entry = isRecord(manifests) ? manifests[name] : undefined;
    const list = isRecord(entry) ? entry.toolsListResult ?? undefined : undefined;
    outcomes[name] = !isRecord(entry) || !isRecord(entry.initializeResult) || (list !== undefined && !isRecord(list)) ? 'malformed'
      : connected(name) ? 'already_connected'
        : entry.initializeResult.protocolVersion !== MCP_CLIENT_PROTOCOL ? 'protocol_version_mismatch'
          : 'parked';
  }
  return outcomes;
}

/**
 * The connect-time check a parked manifest still has to pass before it is replayed (2.1.292 runs the MCP SDK's InitializeResult and
 * ListToolsResult schemas and the version list; approximated here). `drop` — the whole handshake goes over mcp_message — unless
 * initializeResult has the version the client asks (one it knows), capabilities, serverInfo {name, version} and, if any, string
 * instructions, and a toolsListResult that is there is a tools array whose every tool has a name, an object inputSchema and, if any, an
 * object `_meta` (2.1.292 drops a manifest whose tool's `_meta` is a string, TF 5.14 [E]). Then `initialize` when there is no
 * toolsListResult (null counts as none) or it is paginated (nextCursor): only initialize is replayed and tools/list goes over
 * mcp_message; else `both`.
 */
function mcpManifestReplay(m) {
  const init = m?.initializeResult;
  const list = m?.toolsListResult ?? undefined;
  const initOk = isRecord(init) && init.protocolVersion === MCP_CLIENT_PROTOCOL && MCP_LEGACY_VERSIONS.includes(init.protocolVersion)
    && isRecord(init.capabilities) && isRecord(init.serverInfo) && typeof init.serverInfo.name === 'string'
    && typeof init.serverInfo.version === 'string' && (init.instructions === undefined || typeof init.instructions === 'string');
  if (!initOk) return 'drop';
  if (list === undefined) return 'initialize';
  const listOk = isRecord(list) && Array.isArray(list.tools)
    && list.tools.every((t) => isRecord(t) && typeof t.name === 'string' && isRecord(t.inputSchema) && t.inputSchema.type === 'object'
      && (t._meta === undefined || isRecord(t._meta)));
  if (!listOk) return 'drop';
  return list.nextCursor !== undefined ? 'initialize' : 'both';
}

function streamJsonMode(args) {
  if (args.get('--output-format') !== 'stream-json') {
    err('Error: --input-format=stream-json requires output-format=stream-json.\n');
    return finish(1);
  }
  if (!args.has('--verbose')) {
    err('Error: When using --print, --output-format=stream-json requires --verbose\n');
    return finish(1);
  }
  if (env.FAKE_CLAUDE_STARTUP_FAILURE) return startupFailureExit(env.FAKE_CLAUDE_STARTUP_FAILURE.trim());
  const opts = sessionOptions(args, 'sdk-cli');
  if (!opts) return finish(1);
  const resolved = resolveSession(args, opts);
  if (resolved.exit) return finish(resolved.exit);
  if (!resolved.session) return notFoundExit(resolved.notFound, true);
  const S = resolved.session;
  registerLiveSession(S, 'sdk');
  S.effortLevel = opts.effort;   // session effort (flag layer): --effort, then apply_flag_settings; null = the model's default
  S.ultracode = settingsUltracode();   // session ultracode (SDK Settings.ultracode); no launch flag: settings.json at start, then apply_flag_settings

  const hang = new Set((env.FAKE_CLAUDE_HANG || '').split(',').map((s) => s.trim()).filter(Boolean));
  const fail = new Set((env.FAKE_CLAUDE_FAIL || '').split(',').map((s) => s.trim()).filter(Boolean));
  const pending = new Map(); // our outbound control requests (can_use_tool) -> resolver
  const send = (frame) => out(`${JSON.stringify(frame)}\n`);
  /** initialize flags: perTaskStopAffordance spares background agents and workflows from an interrupt (TF 5.8). */
  const initFlags = { perTaskStopAffordance: false };

  const host = {
    emit: send,
    /** command_lifecycle for a stdin frame that carried a uuid (TF 5.4; both 2.1.284 and 2.1.292 send it). */
    lifecycle(commandUuid, state) {
      send({ type: 'command_lifecycle', command_uuid: commandUuid, state, uuid: uuid(), session_id: S.sid });
    },
    /** result.queued_turn_count: a person's messages still queued (only origin human counts, TF 5.4). */
    queuedHuman: () => queue.filter((q) => q.human).length,
    /** A background agent's ask: no turn to abort it; stopping the agent withdraws it (control_cancel_request). */
    askDetached(request, st) {
      const requestId = uuid();
      send({ type: 'control_request', request_id: requestId, request });
      return new Promise((resolve) => {
        pending.set(requestId, resolve);
        st.cancelAsk = () => {
          if (pending.delete(requestId)) {
            send({ type: 'control_cancel_request', request_id: requestId });
            resolve({ cancelled: true });
          }
        };
      });
    },
    /**
     * A turn the CLI starts on its own, queued like a prompt and never once stdin closed (TF 5.4, TF 5.8): a finished `bash`/`background`
     * task ({ taskId, toolUseId, taskType, status, summary }: its notification is built here), or a ready-made task-notification prompt
     * ({ type: 'user', message, wake: true, origin }: the `shells` scenario's time-limit stop).
     */
    wake(arg) {
      if (stdinClosed) return;
      if (arg?.type === 'user') enqueue({ ...arg, priority: 'later' });
      else {
        const { taskId, toolUseId, taskType, status, summary } = arg;
        const notification = `<task-notification>\n<task-id>${taskId}</task-id>\n<tool-use-id>${toolUseId}</tool-use-id>\n<task-type>${taskType}</task-type>\n<status>${status}</status>\n<summary>${summary}</summary>\n</task-notification>`;
        enqueue({ wake: true, priority: 'later', notification, summary });
      }
      void pump();
    },
    bgSettled: () => maybeExit(),
    /** A control request to the host (mcp_message): the success response, or `{ error }`. */
    request(request) {
      const requestId = uuid();
      send({ type: 'control_request', request_id: requestId, request });
      return new Promise((resolve) => pending.set(requestId, resolve));
    },
    askPermission(turn, request) {
      const requestId = uuid();
      send({ type: 'control_request', request_id: requestId, request });
      return new Promise((resolve) => {
        pending.set(requestId, resolve);
        turn.onAbort(() => {
          if (pending.delete(requestId)) {
            send({ type: 'control_cancel_request', request_id: requestId });
            resolve({ cancelled: true });
          }
        });
      });
    },
  };
  const engine = new Engine(S, host, args);
  const sdkDeclared = new Set();   // the SDK MCP servers an initialize declared (a later one connects none of them again)
  let stdinClosed = false;
  let running = false;
  let hold = null;
  const queue = [];
  /** Into the queue by priority (TF 5.4): now < next < later, first-in-first-out within one. */
  function enqueue(item) {
    const at = queue.findIndex((q) => PRIORITY_RANK[q.priority] > PRIORITY_RANK[item.priority]);
    queue.splice(at < 0 ? queue.length : at, 0, item);
  }

  const success = (requestId, response, extra = {}) =>
    send({ type: 'control_response', response: { subtype: 'success', request_id: requestId, response, ...extra } });
  const failure = (requestId, error) => send({ type: 'control_response', response: { subtype: 'error', request_id: requestId, error } });

  /**
   * stdin closed: exit once idle. With background tasks running the process holds (2.1.284 and 2.1.292, TF 5.8: the CLI waits for them),
   * until they end or the host's SIGTERM.
   */
  function maybeExit() {
    if (!stdinClosed || running || queue.length > 0) return;
    if (engine.bgRunning() > 0) {
      hold ??= setInterval(() => undefined, 60_000);
      return;
    }
    if (hold) clearInterval(hold);
    finish(0);
  }

  /** FAKE_CLAUDE_HOLD_TURNS: a turn waits to start while the hold file exists (the golden traces; control requests are not held). */
  const turnsHeld = () => !!env.FAKE_CLAUDE_HOLD_TURNS && fs.existsSync(env.FAKE_CLAUDE_HOLD_TURNS);

  async function pump() {
    if (running) return;
    running = true;
    try {
      while (queue.length) {
        // Checked synchronously: with no hold the turn starts in the same tick as before, so a control request read with it (an
        // interrupt in the same chunk) still finds it running.
        while (turnsHeld()) await new Promise((resolve) => setTimeout(resolve, 10));
        await engine.runTurn(queue.shift());
      }
    } catch (e) {
      err(`fake-claude: turn failed: ${e?.stack || e}\n`);
    } finally {
      running = false;
    }
    maybeExit();
  }

  function handleControl(msg) {
    const req = msg.request ?? {};
    const id = msg.request_id;
    const subtype = req.subtype;
    if (hang.has(subtype)) return;
    if (fail.has(subtype)) return failure(id, `Unsupported control request subtype: ${subtype}`);
    const acct = loadAccount();
    switch (subtype) {
      case 'initialize': {
        // A second initialize answers success like the first, as the real CLI does (2.1.284 and 2.1.292, TF 5.14).
        if (Object.prototype.hasOwnProperty.call(req, 'systemPrompt')) {
          err('fake-claude: warning: initialize contained systemPrompt (MuxCode must never send it)\n');
        }
        initFlags.perTaskStopAffordance = req.perTaskStopAffordance === true;
        const account = { apiProvider: 'firstParty' };
        if (acct.oauthLoggedIn) {
          account.email = acct.oa.emailAddress;
          account.organization = acct.oa.organizationName;
          account.subscriptionType = SUBSCRIPTION_LABEL[acct.subscriptionType] ?? acct.subscriptionType;
        }
        if (acct.apiKeySource) account.apiKeySource = acct.apiKeySource;
        // SDK MCP servers (TF 5.14) connect after the answer, in the background, like the CLI: a parked manifest is replayed, any other
        // server handshakes live, and one an earlier initialize declared is not connected again.
        const sdkServers = Array.isArray(req.sdkMcpServers) ? req.sdkMcpServers.filter((n) => typeof n === 'string' && n) : [];
        const connected = (name) => engine.sdkServers?.has(name) === true && !engine.sdkServers.get(name).failed;
        const parked = mcpManifestOutcomes(req.sdkMcpServerManifests, sdkServers, connected);
        const connect = [...new Set(sdkServers)].filter((name) => !sdkDeclared.has(name));
        for (const name of connect) sdkDeclared.add(name);
        queueMicrotask(() => {
          for (const name of connect) {
            void engine.connectSdkServer(name, parked?.[name] === 'parked' ? req.sdkMcpServerManifests[name] : undefined).catch(() => undefined);
          }
        });
        // FAKE_CLAUDE_INIT_DELAY_MS: the answer waits this long (a CLI that is slow to start).
        const initDelay = intEnv('FAKE_CLAUDE_INIT_DELAY_MS', 0);
        const answer = (...a) => (initDelay > 0 ? void setTimeout(() => success(...a), initDelay) : success(...a));
        return answer(
          id,
          {
            claude_code_version: VERSION,
            hook_on_failure_supported: true,   // since 2.1.319 (TF 8.4): not read
            commands: commandList(args),
            agents: [{ name: 'general-purpose', description: 'General-purpose agent' }],
            output_style: 'default',
            available_output_styles: ['default', 'Explanatory', 'Learning'],
            models: modelsFor(S.model),
            account,
            current_permission_mode: S.permissionMode,
            ...(parked ? { sdk_mcp_manifests_parked: parked } : {}),
            session_state: running ? 'running' : 'idle',
            pid: process.pid,
            fast_mode_state: 'off',
            analytics_disabled: false,
            capabilities: INITIALIZE_CAPABILITIES,
          },
          { pending_permission_requests: [], pending_user_dialog_requests: [] },
        );
      }
      case 'interrupt': {
        const dropped = req.cancel_queued ? queue.splice(0) : undefined;
        for (const q of dropped ?? []) if (q.lifecycle) host.lifecycle(q.uuid, 'cancelled');
        const cancelled = dropped ? dropped.length : undefined;
        const waiting = engine.pendingMcp;
        if (waiting) {
          void engine.host.request({
            subtype: 'mcp_message', server_name: waiting.server,
            message: { jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: waiting.requestId, reason: 'The user interrupted' } },
          }).catch(() => undefined);
        }
        // TF 5.8: without perTaskStopAffordance the interrupt also kills every background agent and workflow — at idle too. The @internal
        // send_now variant never does.
        if (!initFlags.perTaskStopAffordance && req.send_now !== true) engine.sweepBackground();
        if (engine.current) engine.current.abort();
        return success(id, { still_queued: queue.map((q) => q.uuid).filter(Boolean), ...(cancelled !== undefined ? { cancelled } : {}) });
      }
      case 'set_permission_mode': {
        if (!PERMISSION_MODES.includes(req.mode)) {
          // The real unknown-mode string (research §2); matches the host's /cannot set permission mode/i revert check.
          return failure(id, `Cannot set permission mode: must be one of ${PERMISSION_MODES.join(', ')}`);
        }
        // Tests can force a mid-session rejection (research §2) to exercise the host's revert + notice path.
        const forced = (env.FAKE_CLAUDE_SET_MODE_ERROR || '').trim();
        if (forced) return failure(id, forced);
        // bypassPermissions cannot be entered mid-session unless the process was LAUNCHED with the availability gate flag
        // (`--allow-dangerously-skip-permissions`); the real error text is verified in research §2.
        if (req.mode === 'bypassPermissions' && !args.has('--allow-dangerously-skip-permissions')) {
          return failure(id, 'Cannot set permission mode to bypassPermissions because the session was not launched with --dangerously-skip-permissions');
        }
        S.permissionMode = req.mode;
        return success(id, {});
      }
      case 'set_model':
        // The session's level (S.effortLevel) and ultracode flag (S.ultracode) stay as they are (TF 5.10's set_model rows).
        S.model = !req.model || req.model === 'default' ? defaultModel() : resolveModel(req.model);
        return success(id, {});
      case 'get_usage': {
        const usage = loadUsage(acct, S);
        cacheUsage(acct, usage);
        return success(id, usage);
      }
      case 'get_context_usage': {
        const total = S.lastContextTokens || 13000 + Math.ceil(JSON.stringify(S.allChain()).length / 4);
        // SPEC FEATURE 1 (TF 5.6, read from the 2.1.273 binary): maxTokens = rawMaxTokens = the resolved autocompact window (here the
        // model's window: 1M for Opus 5.5, Sonnet 5.5, Sonnet 5, Fable and any `[1m]` id, else 200k, as 2.1.284 measures them) and
        // autoCompactThreshold = window - min(max output, 20000) - 13000, so MuxCode's autoCompactPct is 84 at 200k and 97 at 1M.
        // `detail` ('summary' | 'full') changes only how the categories are counted.
        const window = modelWindow(S.model);
        return success(id, {
          categories: [{ name: 'Messages', tokens: total, color: 'purple' }],
          totalTokens: total,
          maxTokens: window,
          rawMaxTokens: window,
          autocompactSource: 'auto',
          percentage: Math.round((total / window) * 100),
          autoCompactThreshold: window - 20_000 - 13_000,
          isAutoCompactEnabled: true,
          model: S.model,
          memoryFiles: [],
          mcpTools: [],
          agents: [],
        });
      }
      case 'rename_session': {
        const title = String(req.title ?? '');
        S.appendMeta({ type: 'custom-title', customTitle: title, sessionId: S.sid });
        return success(id, {});
      }
      case 'get_session_cost':
        return success(id, { total_cost_usd: round6(S.totalCost) });
      case 'list_models': {
        // SPEC FEATURE 2: list_models is the session's full selectable catalog. It advertises one model the initialize lineup omits
        // (SYNTHETIC claude-opus-4-8) so SessionManager.listModels and the probe merge can be proven to surface a model initialize did
        // not. De-duped against loadModels() by value, so a custom .fake-models.json that already lists it stays a no-op.
        const catalog = modelsFor(S.model);
        const legacyEffort = { supportsEffort: true, supportedEffortLevels: [...EFFORT_LEVELS], supportsAdaptiveThinking: true };
        const extra = { value: 'claude-opus-4-8', displayName: 'Opus 4.8', description: 'synthetic legacy model', ...legacyEffort };
        const models = catalog.some((m) => m?.value === extra.value) ? catalog : [...catalog, extra];
        return success(id, { models });
      }
      case 'get_binary_version':
        return success(id, { version: VERSION });
      case 'mcp_status':
        return success(id, { mcpServers: engine.mcpServers() });
      case 'mcp_call': {
        // Claude in Chrome's tools answer without a model turn (TF 5.13); any other server is "not connected" here.
        const tool = typeof req.tool === 'string' ? req.tool : '';
        if (!chromeWired(engine.args) || !tool.startsWith(`mcp__${CHROME_SERVER}__`)) return failure(id, `MCP server not connected: ${tool.split('__')[1] ?? tool}`);
        const browsers = chromeBrowsers();
        if (tool.endsWith('__list_connected_browsers')) {
          return success(id, { content: [{ type: 'text', text: browsers.length ? JSON.stringify(browsers) : CHROME_NOT_CONNECTED }] });
        }
        if (tool.endsWith('__select_browser')) {
          const deviceId = req.arguments?.deviceId;
          if (!browsers.some((b) => b.deviceId === deviceId)) return success(id, { isError: true, content: [{ type: 'text', text: `No connected browser with id ${deviceId}` }] });
          try {
            const gcPath = globalConfigPath();
            const gc = readJson(gcPath) || {};
            gc.chromeExtension = { pairedDeviceId: deviceId, pairedDeviceName: browsers.find((b) => b.deviceId === deviceId)?.name };
            writeJsonAtomic(gcPath, gc);
          } catch {
            /* best effort, like the CLI */
          }
          return success(id, { content: [{ type: 'text', text: `Selected browser ${deviceId}` }] });
        }
        return failure(id, `Unsupported Claude in Chrome tool in the fake: ${tool}`);
      }
      case 'apply_flag_settings': {
        const settings = req.settings && typeof req.settings === 'object' ? req.settings : {};
        recordFlagSettings(settings);   // FAKE_CLAUDE_FLAGS_LOG: capture the exact wire shape (e.g. { ultracode: true } vs { ultracode: null })
        // Session ultracode as 2.1.284 applies it (see the header, TF 5.10). A stream-json CLI never refuses it; `reject` stands for one that does.
        const wantsUltracode = settings.ultracode === true || (!('ultracode' in settings) && settings.effortLevel === 'ultracode');
        if (wantsUltracode && ultracodeBlock() === 'reject') {
          return failure(id, 'apply_flag_settings: ultracode is not available for this session (dynamic workflows are off)');
        }
        if (settings.effortLevel === 'ultracode' && !('ultracode' in settings)) {
          S.effortLevel = 'xhigh';   // /effort ultracode: on, at xhigh (both versions)
          S.ultracode = true;
        } else if ('effortLevel' in settings && (settings.effortLevel === null || isEffort(settings.effortLevel))) {
          // A level that moves the session's level turns ultracode off unless the same request names ultracode; the current level keeps it.
          if (!('ultracode' in settings) && effortMoves(S.model, S.effortLevel, settings.effortLevel)) S.ultracode = false;
          S.effortLevel = settings.effortLevel;
        }
        // true = requested (on when it can run); null/false = off keeping the effort. Neither touches the level (2.1.280 forced xhigh).
        if ('ultracode' in settings) S.ultracode = settings.ultracode === true;
        return success(id, {});
      }
      case 'get_settings': {
        // 2.1.284: ultracode = requested and available; ultracodeRequested / ultracodeAvailable beside it (`reject`: a CLI without them).
        const available = ultracodeAvailable(S.model);
        const requested = S.ultracode === true;
        const skipped = settingsErrors();
        return success(id, {
          effective: S.effortLevel && S.effortLevel !== 'max' ? { effortLevel: S.effortLevel } : {},
          sources: [],
          ...(skipped ? { errors: skipped } : {}),   // no key when every file loaded, never null (TF 5.6)
          applied: {
            model: S.model, effort: appliedEffort(S.model, S.effortLevel), advisor: null, ultracode: requested && available,
            ...(ultracodeBlock() === 'reject' ? {} : { ultracodeRequested: requested, ultracodeAvailable: available }),
            ultrathinkAvailable: false,   // since 2.1.316 (TF 8.4)
          },
        });
      }
      case 'get_task_output': {
        // CLI 2.1.292 (TF 5.8): FAKE_CLAUDE_FAIL=get_task_output answers as 2.1.284 does ("Unsupported control request subtype").
        const taskId = req.task_id;
        if (typeof taskId !== 'string') return failure(id, 'get_task_output: task_id must be a string');
        const r = engine.taskOutput(taskId);
        return r ? success(id, r) : failure(id, 'get_task_output: no shell or Monitor task with that task_id in this session');
      }
      case 'stop_task': {
        // research-agents §1.3: response is {}, errors on a non-string id; afterwards a `stopped` task_notification arrives.
        const taskId = req.task_id;
        if (typeof taskId !== 'string' || !taskId) return failure(id, 'stop_task requires a string task_id');
        engine.handleStopTask(taskId);
        return success(id, {});
      }
      case 'set_max_thinking_tokens':
      case 'reload_plugins':
      case 'reload_skills':
      case 'reload_output_styles':
      case 'set_color':
        return success(id, {});
      default:
        return failure(id, `Unsupported control request subtype: ${subtype}`);
    }
  }

  function handleLine(line) {
    recordStdinLine(line);
    if (!line.trim()) return;
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      err(`Error parsing streaming input line: ${line.slice(0, 200)}\n`);
      return;
    }
    switch (msg?.type) {
      case 'control_request':
        handleControl(msg);
        break;
      case 'control_response': {
        const r = msg.response ?? {};
        const resolve = pending.get(r.request_id);
        if (!resolve) break;
        pending.delete(r.request_id);
        if (r.subtype === 'success') resolve(r.response ?? {});
        else resolve({ behavior: 'deny', message: r.error || 'Permission request failed', error: r.error || 'failed' });
        break;
      }
      case 'user': {
        // TF 5.4: priority now / next (the default) / later orders the queue; a uuid gets command_lifecycle frames; origin human marks a
        // person's message (queued_turn_count, and 2.1.292's send now).
        const priority = Object.prototype.hasOwnProperty.call(PRIORITY_RANK, msg.priority) ? msg.priority : 'next';
        const item = { ...msg, priority, uuid: typeof msg.uuid === 'string' ? msg.uuid : uuid(), lifecycle: typeof msg.uuid === 'string', human: msg.origin?.kind === 'human' };
        if (item.lifecycle) host.lifecycle(item.uuid, 'queued');
        enqueue(item);
        if (priority === 'now' && engine.current && running) {
          const content = msg.message?.content;
          const slash = typeof content === 'string' && content.trimStart().startsWith('/');
          engine.current.preempt({ move: sendNowOn() && item.human && !slash });
        }
        void pump();
        break;
      }
      case 'control_cancel_request':
      case 'keep_alive':
      default:
        break;
    }
  }

  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  rl.on('line', handleLine);
  rl.on('close', () => {
    stdinClosed = true;
    // Nobody can answer a pending permission request any more: abort that turn.
    if (pending.size && engine.current) engine.current.abort();
    maybeExit();
  });
}

// ---------------------------------------------------------------------------------------------------------------
// print mode (-p)

function printMode(args) {
  const format = args.get('--output-format') ?? 'text';
  if (format === 'stream-json' && !args.has('--verbose')) {
    err('Error: When using --print, --output-format=stream-json requires --verbose\n');
    return finish(1);
  }
  const opts = sessionOptions(args, 'sdk-cli');
  if (!opts) return finish(1);
  const resolved = resolveSession(args, opts);
  if (resolved.exit) return finish(resolved.exit);
  if (!resolved.session) return notFoundExit(resolved.notFound, format === 'stream-json');
  const S = resolved.session;
  registerLiveSession(S, 'sdk');
  let result = null;
  const host = {
    emit(frame) {
      if (format === 'stream-json') out(`${JSON.stringify(frame)}\n`);
      if (frame.type === 'result') result = frame;
    },
    askPermission: async () => ({ behavior: 'deny', message: 'Permission prompts are not available in print mode.' }),
  };
  const engine = new Engine(S, host, args);
  const run = async (prompt) => {
    await engine.runTurn({ type: 'user', message: { role: 'user', content: prompt } });
    if (format === 'text') out(`${result?.result ?? ''}\n`);
    else if (format === 'json') out(`${JSON.stringify(result)}\n`);
    finish(result?.is_error ? 1 : 0);
  };
  const positional = args.positionals.join(' ');
  if (positional) return void run(positional);
  let buf = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (d) => (buf += d));
  process.stdin.on('end', () => void run(buf.trim()));
}

// ---------------------------------------------------------------------------------------------------------------
// interactive mode (for node-pty terminal tests; line based, no TUI)

function interactiveMode(args) {
  const opts = sessionOptions(args, 'cli');
  if (!opts) return finish(1);
  opts.stdioPermissions = true; // the TUI asks the human directly
  const resolved = resolveSession(args, opts);
  if (resolved.exit) return finish(resolved.exit);
  if (!resolved.session) return notFoundExit(resolved.notFound, false);
  const S = resolved.session;
  registerLiveSession(S, 'interactive');
  const acct = loadAccount();
  out(`Claude Code v${VERSION} (fake)\n${acct.oauthLoggedIn ? acct.oa.emailAddress : 'Not logged in'} · ${S.model} · ${S.cwd}\nsession ${S.sid}\n\n> `);
  // Every input line is consumed in order, by the prompt loop or by a pending permission question.
  const lines = [];
  let lineWaiter = null;
  let eof = false;
  const nextLine = () =>
    new Promise((resolve) => {
      if (lines.length) return resolve(lines.shift());
      if (eof) return resolve(null);
      lineWaiter = resolve;
    });
  const host = {
    emit(frame) {
      if (frame.type === 'assistant') {
        for (const b of frame.message.content) {
          if (b.type === 'text') out(frame.error ? `  ⎿  ${b.text}\n` : `⏺ ${b.text}\n`);
          if (b.type === 'tool_use') out(`⏺ ${b.name}(${b.input?.file_path ?? ''})\n`);
        }
      } else if (frame.type === 'system' && frame.subtype === 'permission_denied') {
        out(`  ⎿  Denied: ${frame.message}\n`);
      } else if (frame.type === 'user' && Array.isArray(frame.message?.content)) {
        for (const b of frame.message.content) if (b.type === 'tool_result' && !b.is_error) out(`  ⎿  ${b.content}\n`);
      }
    },
    async askPermission(turn) {
      out('\nDo you want to create fake-output.txt?\n❯ 1. Yes\n  2. No\n');
      const line = await Promise.race([nextLine(), new Promise((resolve) => turn.onAbort(() => resolve(null)))]);
      if (line == null) return { cancelled: true };
      return /^(1|y|yes)$/i.test(line.trim()) ? { behavior: 'allow' } : { behavior: 'deny', message: 'User denied' };
    },
  };
  const engine = new Engine(S, host, args);
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  rl.on('line', (line) => {
    if (lineWaiter) {
      const w = lineWaiter;
      lineWaiter = null;
      w(line);
    } else lines.push(line);
  });
  rl.on('close', () => {
    eof = true;
    if (lineWaiter) {
      const w = lineWaiter;
      lineWaiter = null;
      w(null);
    }
  });
  (async () => {
    for (;;) {
      const line = await nextLine();
      if (line == null) return finish(0);
      const t = line.trim();
      if (!t) {
        out('> ');
        continue;
      }
      if (t === '/exit' || t === '/quit') return finish(0);
      await engine.runTurn({ type: 'user', message: { role: 'user', content: t } });
      out('\n> ');
    }
  })();
}

// ---------------------------------------------------------------------------------------------------------------
// auth (TF 1.6, 1.8, 1.9)

function authStatus(args) {
  const acct = loadAccount();
  const projectsDirectory = path.join(CONFIG_DIR, 'projects');
  let status;
  if (acct.apiKeySource || acct.tokenOverride || acct.oauthLoggedIn) {
    // authMethod (TF 1.6): oauth_token for token env vars; claude.ai when stored creds exist (still claude.ai with
    // ANTHROPIC_API_KEY on top, TF 1.5); api_key when only ANTHROPIC_API_KEY is present [I].
    const authMethod = acct.tokenOverride ? 'oauth_token' : acct.oauthLoggedIn ? 'claude.ai' : 'api_key';
    status = { loggedIn: true, authMethod, apiProvider: 'firstParty' };
    if (acct.apiKeySource) status.apiKeySource = acct.apiKeySource;
    if (acct.oauthLoggedIn && !acct.tokenOverride) {
      status.email = acct.oa.emailAddress;
      status.orgId = acct.oa.organizationUuid;
      status.orgName = acct.oa.organizationName;
      status.subscriptionType = acct.apiKeySource ? null : acct.subscriptionType;
    }
    status.analyticsDisabled = false;
    status.projectsDirectory = projectsDirectory;
    status.configDirectory = CONFIG_DIR;
  } else {
    status = { loggedIn: false, authMethod: 'none', apiProvider: 'firstParty', analyticsDisabled: false, projectsDirectory, configDirectory: CONFIG_DIR };
  }
  // 2.1.318+ (TF 1.6): always present, null when no stored claude.ai login can be dated.
  status.loginExpiresAt = loginExpiresAt(acct);
  if (args.has('--text')) {
    if (!status.loggedIn) out('Not logged in. Run claude auth login to authenticate.\n');
    else if (acct.tokenOverride) out(`Auth token: ${acct.tokenOverride}\n`);
    else {
      const label = SUBSCRIPTION_LABEL[status.subscriptionType] ?? 'Claude';
      out(`Login method: ${label} account\n`);
      if (status.orgName) out(`Organization: ${status.orgName}\n`);
      if (status.email) out(`Email: ${status.email}\n`);
      if (acct.apiKeySource) out(`API key: ${acct.apiKeySource}\n`);
    }
  } else {
    out(`${JSON.stringify(status, null, 2)}\n`);
  }
  finish(status.loggedIn ? 0 : 1);
}

function hyperlinkTriggers() {
  const terms = ['iTerm.app', 'iTerm2', 'ghostty', 'kitty', 'alacritty', 'Hyper'];
  const truthy = (v) => v !== undefined && v !== '' && v !== '0' && v.toLowerCase() !== 'false';
  return (
    terms.includes(env.TERM_PROGRAM ?? '') ||
    terms.includes(env.LC_TERMINAL ?? '') ||
    (env.TERM ?? '').includes('kitty') ||
    env.WT_SESSION !== undefined ||
    env.TERMINAL_EMULATOR === 'JetBrains-JediTerm' ||
    truthy(env.FORCE_HYPERLINK)
  );
}

async function authLogin(args) {
  fs.mkdirSync(CONFIG_DIR, { recursive: true });
  const emailHint = args.get('--email');
  const consoleLogin = args.has('--console');
  const sso = args.has('--sso');
  const state = b64url(crypto.randomBytes(32));
  const verifier = b64url(crypto.randomBytes(32));
  const challenge = b64url(crypto.createHash('sha256').update(verifier).digest());
  let done = false;
  let server;

  const buildUrl = (redirectUri) => {
    const u = new URL(consoleLogin ? 'https://platform.claude.com/oauth/authorize' : 'https://claude.com/cai/oauth/authorize');
    const p = u.searchParams;
    p.append('code', 'true');
    p.append('client_id', CLIENT_ID);
    p.append('response_type', 'code');
    p.append('redirect_uri', redirectUri);
    p.append('scope', OAUTH_SCOPES);
    p.append('code_challenge', challenge);
    p.append('code_challenge_method', 'S256');
    p.append('state', state);
    if (emailHint) p.append('login_hint', emailHint);
    if (sso) p.append('login_method', 'sso');
    return u.toString();
  };

  const fail = (message) => {
    if (done) return;
    done = true;
    err(`Login failed: ${message}\n`);
    server?.close();
    finish(1);
  };

  const complete = async (code) => {
    if (done) return;
    done = true;
    await sleep(Math.max(DELAY_MS, 10));
    if (code === 'badcode' || env.FAKE_LOGIN_RESULT === 'fail') {
      done = false;
      return fail('Request failed with status code 400');
    }
    const email = env.FAKE_LOGIN_EMAIL || emailHint || 'new.user@example.com';
    const orgType = env.FAKE_LOGIN_ORG_TYPE || 'claude_max';
    const orgName = env.FAKE_LOGIN_ORG || `${email}'s Organization`;
    const personal = orgType === 'claude_max' || orgType === 'claude_pro';
    const oauthAccount = {
      accountUuid: env.FAKE_LOGIN_ACCOUNT_UUID || uuidFrom(`account:${email}`),
      emailAddress: email,
      organizationUuid: env.FAKE_LOGIN_ORG_UUID || uuidFrom(personal ? `org:${email}` : `org:${orgName}`),
      hasExtraUsageEnabled: false,
      billingType: 'stripe_subscription',
      displayName: env.FAKE_LOGIN_DISPLAY_NAME || email.split('@')[0],
      organizationRole: personal ? 'admin' : 'user',
      workspaceRole: null,
      organizationName: orgName,
      organizationType: orgType,
    };
    if (orgType === 'claude_max') oauthAccount.organizationRateLimitTier = 'default_claude_max_20x';
    if (orgType === 'claude_team') {
      oauthAccount.organizationRateLimitTier = 'default_raven';
      oauthAccount.userRateLimitTier = 'default_claude_max_5x';
      oauthAccount.seatTier = 'team_tier_1';
    }
    const gcPath = globalConfigPath();
    const gc = readJson(gcPath) || {};
    gc.oauthAccount = oauthAccount;
    writeJsonAtomic(gcPath, gc);
    try {
      fs.unlinkSync(path.join(CONFIG_DIR, '.fake-logged-out'));
    } catch {
      /* absent */
    }
    // A new login replaces one 2.1.318 ended (TF 1.6); a turn-text choice (revoked, expired, failed) stays.
    const failure = path.join(CONFIG_DIR, '.fake-auth-failure');
    if (readText(failure)?.trim() === 'time_limit') fs.rmSync(failure, { force: true });
    out('Login successful.\n');
    server?.close();
    finish(0);
  };

  server = http.createServer((req, res) => {
    const u = new URL(req.url ?? '/', 'http://localhost');
    if (u.pathname !== '/callback') {
      res.writeHead(404);
      res.end();
      return;
    }
    const code = u.searchParams.get('code');
    if (!code) {
      res.writeHead(400, { 'content-type': 'text/plain', connection: 'close' });
      res.end('Authorization code not found', () => fail('No authorization code received'));
      return;
    }
    if (u.searchParams.get('state') !== state) {
      res.writeHead(400, { 'content-type': 'text/plain', connection: 'close' });
      res.end('Invalid state parameter', () => fail('Invalid state parameter'));
      return;
    }
    // The real CLI redirects to a claude.com success page; the fake answers locally so tests never hit the network.
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', connection: 'close' });
    res.end('<!doctype html><title>Login successful</title><p>Login successful. You can close this window.</p>', () => void complete(code));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const autoUrl = buildUrl(`http://localhost:${port}/callback`);
  const manualUrl = buildUrl(MANUAL_REDIRECT);

  out('Opening browser to sign in…\n');
  if (env.BROWSER) {
    // Single executable, no shell, URL as argv[1]; a value with arguments fails silently (TF 1.8 step 2).
    try {
      const child = spawn(env.BROWSER, [autoUrl], { stdio: 'ignore' });
      child.on('error', () => {});
      child.unref();
    } catch {
      /* silent */
    }
  }
  const shown = hyperlinkTriggers() ? `\x1b]8;;${manualUrl}\x07${manualUrl}\x1b]8;;\x07` : manualUrl;
  out(`If the browser didn't open, visit: ${shown}\n`);
  out('Paste code here if prompted > ');

  const autoMs = env.FAKE_LOGIN_AUTO_COMPLETE_MS ?? env.FAKE_LOGIN_DELAY_MS;
  if (autoMs !== undefined && autoMs !== '') {
    setTimeout(() => void complete(`fakecode_${rand(8)}`), Number(autoMs) || 0);
  }

  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  rl.on('line', (line) => {
    const t = line.trim();
    if (!t || done) return;
    if (!t.includes('#')) {
      err('Invalid code. Please make sure the full code was copied.\n');
      return;
    }
    void complete(t.slice(0, t.indexOf('#')));
  });
  // Stdin EOF does not end the process (TF 1.8 step 6).
}

function authLogout() {
  const gcPath = globalConfigPath();
  const gc = readJson(gcPath);
  if (gc) {
    for (const k of ACCOUNT_CACHE_KEYS) delete gc[k];
    writeJsonAtomic(gcPath, gc);
  }
  try {
    fs.unlinkSync(path.join(CONFIG_DIR, '.credentials.json'));
  } catch {
    /* absent */
  }
  out('Successfully logged out from your Anthropic account.\n');
  finish(0);
}

// ---------------------------------------------------------------------------------------------------------------
// main

function main() {
  logInvocation();
  if (ARGV.includes('--version') || ARGV.includes('-v')) {
    out(`${VERSION} (Claude Code)\n`);
    return finish(0);
  }
  const args = parseArgs(ARGV);
  if (!args) return;
  realProfileGuard();
  installSignalHandlers();
  if (env.FAKE_CLAUDE_EXIT_ON_START) {
    err(`${env.FAKE_CLAUDE_EXIT_MESSAGE || 'fake-claude: startup failure'}\n`);
    return finish(Number(env.FAKE_CLAUDE_EXIT_ON_START) || 1);
  }
  const [cmd, sub] = args.positionals;
  if (cmd === 'auth' && !args.has('-p', '--print')) {
    if (sub === 'status') return authStatus(args);
    if (sub === 'login') return void authLogin(args);
    if (sub === 'logout') return authLogout();
    err(`error: unknown command 'auth ${sub ?? ''}'\n`);
    return finish(1);
  }
  if (['mcp', 'doctor', 'update', 'install', 'setup-token', 'plugin', 'migrate-installer'].includes(cmd) && !args.has('-p', '--print')) {
    err(`fake-claude: '${cmd}' is not emulated\n`);
    return finish(2);
  }
  if (args.get('--input-format') === 'stream-json') return streamJsonMode(args);
  if (args.has('-p', '--print')) return printMode(args);
  // TUI invocations (terminal tests): fake-claude-interactive.mjs, which reuses this file's engine; the built-in mode is the fallback.
  const internals = { VERSION, sessionOptions, resolveSession, notFoundExit, registerLiveSession, loadAccount, Engine, out, finish };
  return void import('./fake-claude-interactive.mjs').then((m) => m.runInteractive(args, internals), () => interactiveMode(args));
}

main();
