// Transcript block grouping (DESIGN §6.1). The rules live in `@shared/transcript/blocks`, because the phone renders the same
// transcript from the same items (docs/REMOTE.md §7) and two groupings would be two transcripts. Re-exported here so the
// renderer's call sites keep importing it from beside the components that draw it.

export { buildTranscript, limitErrorNotes } from '@shared/transcript/blocks';
export type { TranscriptBlock, TranscriptModel, TurnPart } from '@shared/transcript/blocks';
