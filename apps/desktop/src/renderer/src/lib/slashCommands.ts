// Composer slash commands, now shared with the phone (docs/REMOTE.md §7: the clients must not diverge on what "/" offers or on
// which commands MuxCode refuses).
//
// The implementation is `packages/shared/src/slashCommands.ts`. `nativeSlashAction` takes its "go here instead" wording as an
// optional parameter and defaults to the desktop's, so the renderer's call site and its refusal copy are unchanged.

export {
  activeSlash, namesCommand, nativeSlashAction, rankSlashCommands, startsCommand,
  type NativeSlash, type NativeSlashHints,
} from '@shared/slashCommands';
