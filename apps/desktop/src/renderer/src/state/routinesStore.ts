// Routines (ARCHITECTURE §5.17 · §6): the list from routines.list, kept current by `routines.changed` (lib/bootstrap.ts). Every action
// reports its own failure as a notice and resolves undefined / false. `runsFilter` is the Runs tab's routine filter: kept here, not in
// the route, so it survives opening a run's session and coming Back.

import { create } from 'zustand';
import type { RoutineInput, RoutineRun, RoutineView } from '@shared/routines';
import { api, errorMessage } from '../lib/api';
import { useAppStore, type LoadStatus } from './appStore';

export interface RoutinesState {
  routines: RoutineView[];
  status: LoadStatus;
  error?: string;
  /** The Runs tab shows only this routine's runs; undefined = all routines. */
  runsFilter?: string;
  setRunsFilter(routineId: string | undefined): void;
  load(): Promise<void>;
  applyRoutines(routines: RoutineView[]): void;
  create(input: RoutineInput): Promise<RoutineView | undefined>;
  update(id: string, patch: Partial<RoutineInput>): Promise<RoutineView | undefined>;
  remove(id: string): Promise<boolean>;
  /** Resolves the run as recorded (started, skipped with its reason, or failed). */
  runNow(id: string): Promise<RoutineRun | undefined>;
}

const fail = (message: string, err: unknown) => useAppStore.getState().pushNotice({ level: 'error', message, detail: errorMessage(err) });

export const useRoutinesStore = create<RoutinesState>()((set, get) => ({
  routines: [],
  status: 'idle',

  setRunsFilter(runsFilter) {
    set({ runsFilter });
  },

  async load() {
    set({ status: get().routines.length ? 'ready' : 'loading', error: undefined });
    try {
      set({ routines: await api.routines.list(), status: 'ready' });
    } catch (err) {
      set({ status: 'error', error: errorMessage(err) });
    }
  },

  applyRoutines(routines) {
    set({ routines, status: 'ready' });
  },

  async create(input) {
    try {
      return await api.routines.create(input);
    } catch (err) {
      fail("Couldn't create the routine", err);
      return undefined;
    }
  },

  async update(id, patch) {
    try {
      return await api.routines.update(id, patch);
    } catch (err) {
      fail("Couldn't save the routine", err);
      return undefined;
    }
  },

  async remove(id) {
    try {
      await api.routines.remove(id);
      return true;
    } catch (err) {
      fail("Couldn't delete the routine", err);
      return false;
    }
  },

  async runNow(id) {
    try {
      const run = await api.routines.runNow(id);
      if (run.status !== 'started') {
        useAppStore.getState().pushNotice({ level: 'warn', message: run.status === 'skipped' ? 'The routine was skipped' : "The routine didn't start", detail: run.reason });
      }
      return run;
    } catch (err) {
      fail("Couldn't run the routine", err);
      return undefined;
    }
  },
}));
