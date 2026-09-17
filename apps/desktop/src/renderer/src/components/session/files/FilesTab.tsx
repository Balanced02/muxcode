// Files tab (DESIGN §6.1 Files · §0 R2; ARCHITECTURE §6 Files tab): the session folder's tree beside an editor, so a file can be changed
// without leaving MuxCode. Changes on disk (git.changed while the tree watches the folder) refresh the tree and the open tabs; a file named
// in the route (`?file=`) opens in a tab.

import { Folder } from 'lucide-react';
import { useEffect, useState } from 'react';
import { onMuxEventType } from '../../../lib/events';
import { useEditorStore } from '../../../state/editorStore';
import { PANE_SIZES, useUiStore } from '../../../state/uiStore';
import { SplitPane } from '../../layout/ResizablePanes';
import { EmptyState } from '../../ui/Surfaces';
import { EditorArea } from './EditorArea';
import { FileTree } from './FileTree';

export interface FilesTabProps {
  cwd?: string;
}

/** A burst of disk changes is handled once (main already debounces its watch). */
export const DISK_CHECK_DEBOUNCE_MS = 150;

export function FilesTab({ cwd }: FilesTabProps) {
  if (!cwd) return <EmptyState className="flex-1" icon={Folder} title="No folder for this session" />;
  return <FilesWorkspace key={cwd} cwd={cwd} />;
}

function FilesWorkspace({ cwd }: { cwd: string }) {
  const active = useEditorStore((s) => s.byCwd[cwd]?.active);
  const open = useEditorStore((s) => s.open);
  const checkDisk = useEditorStore((s) => s.checkDisk);
  const queryFile = useUiStore((s) => s.query.file);
  const [refreshSeq, setRefreshSeq] = useState(0);

  useEffect(() => {
    if (queryFile) void open(cwd, queryFile);
  }, [queryFile, cwd, open]);

  // Files may have changed while the tab was hidden; then follow every change while it shows.
  useEffect(() => {
    void checkDisk(cwd);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const off = onMuxEventType('git.changed', (e) => {
      if (e.cwd !== cwd) return;
      clearTimeout(timer);
      timer = setTimeout(() => {
        setRefreshSeq((n) => n + 1);
        void checkDisk(cwd);
      }, DISK_CHECK_DEBOUNCE_MS);
    });
    return () => {
      off();
      clearTimeout(timer);
    };
  }, [cwd, checkDisk]);

  return (
    <SplitPane
      direction="horizontal"
      side="start"
      storageKey="filesTab.list"
      defaultSize={PANE_SIZES.listPreview.default}
      minSize={PANE_SIZES.listPreview.min}
      maxSize={PANE_SIZES.listPreview.max}
      minOtherSize={240}
      label="Resize file list"
      className="min-h-0 flex-1"
    >
      <FileTree cwd={cwd} activePath={active} refreshSeq={refreshSeq} onOpen={(path) => void open(cwd, path)} />
      <EditorArea cwd={cwd} />
    </SplitPane>
  );
}
