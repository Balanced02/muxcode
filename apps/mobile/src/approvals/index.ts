// The approvals half, as the rest of the app sees it.
//
// What a screen needs is `ApprovalCard` — the whole card, its own state, its own failures. Which requests wait, and in what order,
// is the Inbox deck's (src/inbox/deck.ts, over the desktop's own model), not a list of this module's. The pure pieces are exported
// beside it because the session screen's own controls need two of them: `HoldToConfirm` and `DANGER_NOTE.bypass` for the bypass
// switch, and `answerProblem` for any RemoteError that needs a sentence.

export { ApprovalCard, type AnsweredEvent, type ApprovalCardProps } from './ApprovalCard';
export { SessionApprovalCard, type SessionApprovalCardProps } from './SessionApprovalCard';
export { HoldToConfirm, HOLD_MS, type HoldToConfirmProps } from './HoldToConfirm';
export { TextField, type TextFieldProps } from './TextField';

export { sendAnswer, type AnswerApi, type AnswerDeps, type AnswerInput, type AnswerOutcome } from './answer';
export { BYPASS_HOLD_LABEL, BYPASS_NOTE, confirmBypass, type BypassConfirmation } from './bypass';
export { DANGER_NOTE, HOLD_LABEL, dangerOf, gatePrompt, holdReason, type DangerKind } from './danger';
export {
  DENY_MESSAGE,
  EXIT_PLAN_MODE,
  KEEP_PLANNING_MESSAGE,
  allowDecision,
  alwaysAllow,
  alwaysAllowDecision,
  alwaysAllowUpdates,
  answersDecision,
  approvalKind,
  approvalQuestions,
  carriesRules,
  denyDecision,
  isSensitive,
  keepPlanningDecision,
  planDecision,
  skipDecision,
  type AlwaysAllowState,
  type ApprovalKind,
  type PermissionDecision,
  type PlanChoice,
} from './decisions';
export { answerProblem, gateProblem, notConnectedProblem, type AnswerProblem } from './errors';
export {
  asToolItem,
  latestPlanText,
  requestCommand,
  requestDetail,
  requestPaths,
  requestTarget,
  requestTitle,
  requestVerb,
} from './present';
