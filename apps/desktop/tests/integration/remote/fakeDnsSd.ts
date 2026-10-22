// A `dns-sd` that is never started (docs/REMOTE.md §5.1): the `spawn` the real `MdnsAdvertiser` is given in an integration test, which
// remembers what it was asked to run and with what environment, and hands back a child that can be signalled and has no process behind
// it. No test starts `/usr/bin/dns-sd` or announces anything on the network the suite runs on.
import { EventEmitter } from 'node:events';
import type { AdvertiserChild, AdvertiserSpawn } from '../../../src/main/remote/advertise';

export class FakeDnsSdChild extends EventEmitter {
  readonly signals: string[] = [];
  /** No pid: the advertiser then keeps no pid file, which is not what these tests are about (advertise.test.ts covers it). */
  readonly pid = undefined;
  kill(signal?: string): boolean {
    this.signals.push(signal ?? 'SIGTERM');
    return true;
  }
  unref(): void {}
}

export interface FakeDnsSd {
  spawn: AdvertiserSpawn;
  /** One entry per `dns-sd` the advertiser started. */
  spawned: { command: string; args: string[]; env: Record<string, string>; child: FakeDnsSdChild }[];
}

export function fakeDnsSd(): FakeDnsSd {
  const spawned: FakeDnsSd['spawned'] = [];
  return {
    spawned,
    spawn: (command, args, options) => {
      const child = new FakeDnsSdChild();
      spawned.push({ command, args, env: options.env, child });
      return child as unknown as AdvertiserChild;
    },
  };
}
