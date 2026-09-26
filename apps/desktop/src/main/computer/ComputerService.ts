// Computer control's service in main (docs/ARCHITECTURE.md §5.21). Phase A is its skeleton: which helper this build has, the
// helper's phase, the permission state the helper reports, MuxCode's own grants (which must stay empty), the fuses, and getState().
// Nothing calls it yet: no IPC channel, no MCP server and no UI reach it until Phase B wires it into services.ts. No electron import;
// the Electron-only readings (systemPreferences, settings) come in as functions.

import { EventEmitter } from 'node:events';
import type { ComputerState, HelperPhase, TccState } from '@shared/computer';
import { HelperClient, type HelperClientOptions, type HelperClientState, type HelperTarget, type HelperTiming } from './HelperClient';
import type { HelperSelection } from './helperPaths';
import { INSPECTOR_OPENED_NOTICE, watchInspector } from './inspectorWatch';
import type { HelperStatus } from './wire';

export interface ComputerServiceOptions {
  selection: () => HelperSelection;
  appVersion: string;
  /** helperEnv.ts helperChildEnv(baseEnv, home): `open` hands it to the helper itself. */
  childEnv: () => Record<string, string>;
  /** settings.computerControl and settings.computerSetupDone (Phase B adds both keys). */
  enabled?: () => boolean;
  setupDone?: () => boolean;
  /** MuxCode.app's own grants, read without prompting (systemPreferences.getMediaAccessStatus('screen'), isTrustedAccessibilityClient(false)). */
  muxcodeHolds?: () => { screen: boolean; accessibility: boolean };
  /** node:inspector url(), for the release-only inspector watch. */
  inspectorUrl?: () => string | undefined;
  notice?: (text: string) => void;
  /** Test seams. */
  client?: (o: HelperClientOptions) => HelperClient;
  timing?: Partial<HelperTiming>;
  log?: (line: string) => void;
}

export class ComputerService extends EventEmitter {
  private readonly o: ComputerServiceOptions;
  private client: HelperClient | undefined;
  private clientState: HelperClientState | undefined;
  private status: HelperStatus | undefined;
  /** The permission state: from `status`, then from each `tcc` event; the latest reading wins. */
  private tcc: { screenRecording: TccState; accessibility: TccState } | undefined;
  private offForThisRun: string | undefined;
  private stopWatch: (() => void) | undefined;

  constructor(o: ComputerServiceOptions) {
    super();
    this.o = o;
  }

  getState(): ComputerState {
    const selection = this.o.selection();
    const client = this.clientState;
    let phase: HelperPhase;
    let error: string | undefined;
    if (this.offForThisRun) {
      phase = 'error';
      error = this.offForThisRun;
    } else if (selection.kind === 'missing') {
      phase = 'off';
      error = selection.reason;
    } else {
      phase = client?.phase ?? 'off';
      error = client?.error;
    }
    const unknown: TccState = 'unknown';
    return {
      included: selection.kind !== 'missing',
      enabled: this.o.enabled?.() ?? false,
      setupDone: this.o.setupDone?.() ?? false,
      helper: {
        phase,
        ...(client?.hello ? { version: client.hello.helperVersion, build: client.hello.build } : {}),
        ...(selection.kind === 'fake' ? { fake: true } : {}),
        ...(error && phase !== 'ready' ? { error } : {}),
        ...(this.status ? { peerRefusals: this.status.peerRefusals } : {}),
      },
      screenRecording: this.tcc?.screenRecording ?? unknown,
      accessibility: this.tcc?.accessibility ?? unknown,
      muxcodeHolds: this.o.muxcodeHolds?.() ?? { screen: false, accessibility: false },
      fuses: this.status?.fuses ?? 'unknown',
    };
  }

  /** Launches the helper (LaunchServices), connects, verifies both ways and says hello; then reads its status. */
  async startHelper(): Promise<ComputerState> {
    if (this.offForThisRun) return this.getState();
    const selection = this.o.selection();
    if (selection.kind === 'missing') {
      this.emitState();
      return this.getState();
    }
    const client = this.ensureClient(selection);
    await client.start();
    if (client.state().phase === 'ready') await this.refreshStatus();
    return this.getState();
  }

  async restartHelper(): Promise<ComputerState> {
    if (!this.client) return this.startHelper();
    await this.client.restart();
    if (this.client.state().phase === 'ready') await this.refreshStatus();
    return this.getState();
  }

  /** Re-reads the helper's status (permission state, fuses, refused peers). */
  async refreshStatus(): Promise<ComputerState> {
    if (this.client?.state().phase === 'ready') {
      try {
        this.status = await this.client.request('status', {});
        this.tcc = { screenRecording: this.status.screenRecording, accessibility: this.status.accessibility };
      } catch (e) {
        this.o.log?.(`[computer] status failed: ${e instanceof Error ? e.message : String(e)}`);
      }
      this.emitState();
    }
    return this.getState();
  }

  /** The helper this service drives, for Phase B's tools. */
  helper(): HelperClient | undefined {
    return this.client;
  }

  async dispose(): Promise<void> {
    this.stopWatch?.();
    this.stopWatch = undefined;
    await this.client?.stop();
  }

  private ensureClient(target: HelperTarget): HelperClient {
    if (this.client) return this.client;
    const options: HelperClientOptions = {
      target,
      appVersion: this.o.appVersion,
      childEnv: this.o.childEnv,
      ...(this.o.timing ? { timing: this.o.timing } : {}),
      ...(this.o.log ? { log: this.o.log } : {}),
    };
    const client = this.o.client?.(options) ?? new HelperClient(options);
    client.on('state', (s: HelperClientState) => {
      this.clientState = s;
      if (s.phase !== 'ready') {
        this.status = undefined;
        this.tcc = undefined;
      }
      this.watchInspectorWhileReady(target, s);
      this.emitState();
    });
    client.on('event', (e: { ev: string; d: Record<string, unknown> }) => {
      if (e.ev !== 'tcc') return;
      const tcc = (v: unknown): TccState => (v === 'granted' || v === 'denied' ? v : 'unknown');
      this.tcc = { screenRecording: tcc(e.d.screenRecording), accessibility: tcc(e.d.accessibility) };
      this.emitState();
    });
    this.client = client;
    this.clientState = client.state();
    return client;
  }

  /** Release helpers only (inspectorWatch.ts): an inspector opened in this running process turns control off for the run. */
  private watchInspectorWhileReady(target: HelperTarget, s: HelperClientState): void {
    const release = target.kind === 'app' && target.build === 'release';
    if (!release || s.phase !== 'ready') {
      this.stopWatch?.();
      this.stopWatch = undefined;
      return;
    }
    if (this.stopWatch) return;
    this.stopWatch = watchInspector({
      ...(this.o.inspectorUrl ? { url: this.o.inspectorUrl } : {}),
      onOpened: () => {
        this.offForThisRun = INSPECTOR_OPENED_NOTICE;
        this.o.notice?.(INSPECTOR_OPENED_NOTICE);
        void this.client?.stop();
        this.emitState();
      },
    });
  }

  private emitState(): void {
    this.emit('state', this.getState());
  }
}
