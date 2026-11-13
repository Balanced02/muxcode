// One session, full screen: what a phone pushes over its list (docs/REMOTE.md §8 phase 5, DESIGN §6.1).
//
// The screen itself is src/session/SessionView.tsx, because a tablet draws the same view as the detail pane of its Sessions split
// (DESIGN §6.17 "On a tablet") and a route file is not a component to import. This route is still how a phone opens a session, and
// how a tablet opens one wherever the split is not on screen; on a wide window the view holds its text to the readable measure
// itself.

import { useLocalSearchParams } from 'expo-router';

import { LiveRemote } from '../../src/session/live';
import { SessionView } from '../../src/session/SessionView';

export default function SessionScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  return (
    <LiveRemote>
      <SessionView conversationId={typeof id === 'string' ? id : ''} />
    </LiveRemote>
  );
}
