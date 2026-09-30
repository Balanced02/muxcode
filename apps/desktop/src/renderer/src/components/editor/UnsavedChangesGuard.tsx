// Unsaved edits survive closing the window or quitting (ARCHITECTURE §6 Files tab): while an editor tab has unsaved edits, the window's
// beforeunload is refused and this dialog asks what to do — save them all and close, close without saving, or stay. Staying (Cancel, or
// the dialog dismissed) tells main (windows.keepOpen): a session window's Move back that asked for the close is called off, while Save
// All and Don't Save let it go on (main comes forward at the session, DESIGN §6.20).

import { useEffect, useRef, useState } from 'react';
import { api } from '../../lib/api';
import { useEditorStore } from '../../state/editorStore';
import { Button } from '../ui/Button';
import { Dialog } from '../ui/Dialog';

export function UnsavedChangesGuard() {
  const [asking, setAsking] = useState(false);
  const [saving, setSaving] = useState(false);
  const allowClose = useRef(false);
  useEditorStore((s) => s.byCwd);   // re-render as tabs are saved
  const dirty = asking ? useEditorStore.getState().dirtyTabs() : [];

  useEffect(() => {
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (allowClose.current || useEditorStore.getState().dirtyTabs().length === 0) return;
      e.preventDefault();
      e.returnValue = false;
      setAsking(true);
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, []);

  const closeWindow = () => {
    allowClose.current = true;
    setAsking(false);
    window.close();
  };
  const stay = () => {
    setAsking(false);
    api.windows.keepOpen().catch(() => undefined);   // no windows binding (a headless graph): nothing was asked of main
  };

  return (
    <Dialog
      open={asking}
      onOpenChange={(o) => !o && stay()}
      title={dirty.length === 1 ? 'Save your changes before closing?' : `Save changes to ${dirty.length} files before closing?`}
      description="Files with unsaved edits in the Files tab:"
      showTitle
      width={480}
      placement="center"
      actions={
        <>
          <Button variant="secondary" onClick={closeWindow} data-testid="unsaved-discard">Don't Save</Button>
          <span className="flex-1" />
          <Button variant="secondary" onClick={stay} data-testid="unsaved-cancel">Cancel</Button>
          <Button
            variant="primary"
            disabled={saving}
            data-testid="unsaved-save-all"
            onClick={async () => {
              setSaving(true);
              const saved = await useEditorStore.getState().saveAll();
              setSaving(false);
              if (saved) closeWindow();
            }}
          >
            Save All
          </Button>
        </>
      }
    >
      <ul className="flex max-h-[200px] flex-col gap-1 overflow-y-auto px-5 pb-1 font-mono text-[11.5px] text-text-2" data-testid="unsaved-files">
        {dirty.map((t) => (
          <li key={`${t.cwd}:${t.path}`} className="truncate" title={`${t.cwd}/${t.path}`}>{t.path}</li>
        ))}
      </ul>
    </Dialog>
  );
}
