// SPDX-License-Identifier: AGPL-3.0-only
import type { TaskReadResult } from '../../../../../packages/core-wire/src/index.ts';
import type { CallResult, OperationsClient } from '../../operations/client.ts';
import {
  initialTimerState,
  type Attempt,
  type ReadFlight,
  type TimerBinding,
  type TimerCustody,
  type TimerState,
  type TimerTask,
} from './task-timer-types.ts';
import {
  answerTo,
  entryIn,
  refusedAsRunning,
  refusedAttempt,
  runningNow,
  settledBinding,
  startingOn,
  stopFoundNothing,
  unheld,
} from './task-timer-recover.ts';
export type { TimerState, TimerTask } from './task-timer-types.ts';

/** One owner's known clock and one exact write envelope; reads cannot settle a lost write. */
export class TaskTimer {
  private state: TimerState = initialTimerState();
  private version = 0;
  private dispatchVersion = 0;
  private readVersion = 0;
  private readonly readers = new Set<Set<string>>();
  private readonly readFloors = new Map<string, ReadFlight>();
  private readonly listeners = new Set<() => void>();
  /** A binding a current read found idle while an attempt was held. */
  private idle: { readonly binding: TimerBinding; readonly version: number } | null = null;
  /** The Start whose task the person left before it answered (#3797): its entry is stopped once known. */
  private left: string | null = null;
  private client: OperationsClient;
  private readonly ownerOn: () => boolean;
  private readonly custody: TimerCustody | undefined;
  constructor(client: OperationsClient, ownerOn: () => boolean, custody?: TimerCustody) {
    this.client = client;
    this.ownerOn = ownerOn;
    this.custody = custody;
    if (custody?.restored !== null && custody?.restored !== undefined)
      this.state = { ...initialTimerState(), ...custody.restored, unavailable: true };
    if (this.ownerOn()) this.state = this.keep(this.state);
  }
  private keep(next: TimerState): TimerState {
    const hold = next.attempt?.status === 'abandoned' ? { ...next, attempt: null } : next;
    const durability =
      this.custody?.write(hold) ??
      (hold.binding === null && hold.attempt === null ? 'none' : 'memory-only');
    const leftBehind = durability === 'memory-only' && this.custody?.durable === true;
    return { ...(leftBehind ? next : hold), durability };
  }
  /** Same owner, new admitted bearer. Old transport replies have no authority here. */
  rebind(client: OperationsClient): void {
    if (!this.ownerOn() || this.client === client) return;
    this.client = client;
    this.state = { ...this.state, stopDenied: false };
    this.version += 1;
    const attempt = this.state.attempt;
    if (attempt?.status === 'pending')
      this.state = this.keep({
        ...this.state,
        attempt: {
          ...attempt,
          status: 'unknown',
          uncertain: true,
          because: 'The sign-in changed before the timer answer arrived.',
        },
      });
  }
  readonly snapshot = (): TimerState => this.state;
  readonly subscribe = (notify: () => void): (() => void) => {
    this.listeners.add(notify);
    return () => {
      this.listeners.delete(notify);
    };
  };
  private put(next: TimerState): void {
    if (!this.ownerOn()) return;
    this.state = this.keep(next);
    for (const notify of this.listeners) notify();
  }
  readonly start = (task: TimerTask): void => {
    if (!this.ownerOn() || this.state.attempt !== null || this.state.binding !== null) return;
    this.begin('time.start', task);
  };
  readonly stop = (taskId?: string): void => {
    const binding = this.state.binding;
    if (!this.ownerOn() || this.state.attempt !== null || binding === null) return;
    if (taskId !== undefined && taskId !== binding.task.id) return;
    if (binding.running === null) return;
    this.begin('time.stop', binding.task, binding.running.entryId);
  };
  /** The person left this task: its timer stops, or its Start's entry does once that has answered. */
  readonly leave = (taskId: string): void => {
    if (startingOn(this.state.attempt, taskId)) this.left = this.state.attempt?.operationId ?? null;
    else this.stop(taskId);
  };
  readonly recover = async (): Promise<void> => {
    const [transport, version] = [this.client, this.version];
    if (!this.ownerOn() || !unheld(this.state)) return;
    const binding = (await runningNow(transport)) ?? null;
    if (binding === null || transport !== this.client || version !== this.version) return;
    if (!unheld(this.state)) return;
    this.put({ ...this.state, binding, attempt: null });
    void this.read(binding.task.id, () => transport === this.client).catch(() => null);
  };
  /** A known refusal is registered under its id, so only a new id is judged afresh. Like begin(), a retry outdates reads already in flight. */
  readonly retry = (): void => {
    const attempt = this.state.attempt;
    if (!this.ownerOn() || (attempt?.status !== 'unknown' && attempt?.status !== 'refused')) return;
    this.version += 1;
    this.left = null;
    const same = attempt.uncertain || attempt.foundNothing === true;
    const operationId = same ? attempt.operationId : this.client.newOperationId();
    this.dispatch({ ...attempt, operationId, status: 'pending', because: null, refusal: false });
  };
  /** Clears a known refusal, or lets go of a refused unknown: `abandoned` until keep() clears its copy. */
  readonly dismiss = (): void => {
    const attempt = this.state.attempt;
    const idle = this.idle?.binding === this.state.binding && this.idle?.version === this.version;
    const binding = idle ? null : this.state.binding;
    if (attempt?.status === 'refused') this.put({ ...this.state, binding, attempt: null });
    else if (attempt?.status === 'abandoned' || (attempt?.status === 'unknown' && attempt.refusal))
      this.put({ ...this.state, binding, attempt: { ...attempt, status: 'abandoned' } });
  };
  private begin(command: Attempt['command'], task: TimerTask, expectedEntryId?: string): void {
    this.version += 1;
    this.dispatch({
      command,
      task: Object.freeze({ ...task }),
      payload: Object.freeze(
        expectedEntryId === undefined ? { taskId: task.id } : { taskId: task.id, expectedEntryId },
      ),
      operationId: this.client.newOperationId(),
      status: 'pending',
      because: null,
      uncertain: false,
      entryId: this.state.binding?.running?.entryId ?? null,
    });
  }
  private dispatch(attempt: Attempt): void {
    this.put({ ...this.state, attempt });
    this.dispatchVersion += 1;
    void this.answer(attempt, this.dispatchVersion);
  }
  private async answer(attempt: Attempt, dispatchVersion: number): Promise<void> {
    const transport = this.client;
    const outcome = await answerTo(transport, attempt);
    if (!this.ownerOn() || transport !== this.client || this.dispatchVersion !== dispatchVersion)
      return;
    const current = this.state.attempt;
    if (current === null) return;
    if (outcome.kind !== 'ok') {
      this.put({
        ...this.state,
        stopDenied:
          this.state.stopDenied === true ||
          (attempt.command === 'time.stop' && outcome.kind === 'closed'),
        attempt: refusedAttempt(attempt, current, outcome),
      });
      if (stopFoundNothing(attempt, outcome)) void this.endedElsewhere(attempt);
      // A refused retry of a lost attempt reads the held task, wherever the
      // person is, so Stop waiting is judged against its timer as it is.
      else if (attempt.uncertain && outcome.kind !== 'unknown')
        void this.read(current.task.id, () => transport === this.client);
      else if (refusedAsRunning(attempt, outcome)) void this.recover();
      return;
    }
    const running = entryIn(outcome.value);
    this.version += 1;
    this.put({
      ...this.state,
      attempt: null,
      changed: this.state.changed + 1,
      stopDenied: false,
      binding: settledBinding(this.state.binding, current, running),
    });
    const landed = this.left === attempt.operationId && running !== null;
    if (landed && this.state.binding?.running?.entryId === running.entryId) this.stop();
  }
  /** The entry this Stop names does not run: show what does, or keep the Stop while that is unknown. */
  private async endedElsewhere(stop: Attempt): Promise<void> {
    const [transport, version] = [this.client, this.version];
    const now = await runningNow(transport);
    if (transport !== this.client || version !== this.version) return;
    const readAgain = (id: string) => void this.read(id, () => transport === this.client);
    if (now === undefined || now?.running?.entryId === stop.entryId) return readAgain(stop.task.id);
    const seen = this.state.binding;
    const binding = seen?.running?.entryId === stop.entryId ? now : seen;
    this.version += 1;
    const replacedBy = binding?.running?.entryId;
    const changed = this.state.changed + 1;
    this.put({ ...this.state, binding, attempt: null, changed, replacedBy });
    if (binding !== null) readAgain(binding.task.id);
  }
  /** Captured before transport: a pre-Start idle answer cannot erase a newer binding. */
  read(key: string, current: () => boolean): Promise<CallResult<TaskReadResult>> {
    const keys = new Set([key]);
    this.readers.add(keys);
    return this.readTask(key, current, keys).finally(() => {
      this.readers.delete(keys);
      for (const flight of this.readFloors.values())
        if (![...this.readers].some((reader) => [...flight.keys].some((id) => reader.has(id))))
          flight.answer = null;
    });
  }
  private async readTask(
    key: string,
    current: () => boolean,
    keys: Set<string>,
  ): Promise<CallResult<TaskReadResult>> {
    const version = this.version;
    const ticket = ++this.readVersion;
    const known = [this.state.binding?.task, this.state.attempt?.task].find(
      (task) => task?.id === key || task?.key === key,
    );
    if (known !== undefined) for (const id of [known.id, known.key ?? known.id]) keys.add(id);
    const latest: ReadFlight = {
      ticket,
      keys,
      answer: this.client.read<TaskReadResult>('task.read', { recordId: key }),
    };
    for (const identity of keys) this.readFloors.set(identity, latest);
    const result = await this.readLatest(keys, latest);
    if (!this.ownerOn() || !current() || version !== this.version)
      return {
        unavailable: true,
        because: 'The task read owner changed before its answer arrived.',
      };
    this.observe(key, result);
    return result;
  }
  /** Join a newer checked answer, including its denial or withheld projections; never re-request. */
  private async readLatest(
    keys: Set<string>,
    flight: ReadFlight,
  ): Promise<CallResult<TaskReadResult>> {
    if (flight.answer === null)
      return { unavailable: true, because: 'A newer task read superseded this answer.' };
    const result = await flight.answer;
    if ('ok' in result && 'task' in result.value)
      for (const id of [result.value.task.id, result.value.task.key]) {
        keys.add(id);
        flight.keys.add(id);
      }
    const newer = [...keys].reduce((latest, identity) => {
      const next = this.readFloors.get(identity);
      return next !== undefined && next.ticket > latest.ticket ? next : latest;
    }, flight);
    return newer === flight ? result : this.readLatest(keys, newer);
  }
  private observe(key: string, result: CallResult<TaskReadResult>): void {
    const binding = this.state.binding;
    const attempt = this.state.attempt;
    const matches = binding !== null && [binding.task.id, binding.task.key].includes(key);
    const attempted = attempt !== null && [attempt.task.id, attempt.task.key].includes(key);
    if ('ok' in result) {
      if (!('task' in result.value)) return;
      const task = result.value.task;
      if (task.time === null || task.time === undefined) {
        if (matches || attempted) this.put({ ...this.state, unavailable: true });
        return;
      }
      const running = task.time.running;
      if (running !== null) {
        this.put({
          ...this.state,
          binding: { task: { id: task.id, key: task.key, title: task.title }, running },
          unavailable: false,
        });
      } else if (binding?.task.id === task.id && attempt === null) {
        this.put({ ...this.state, binding: null, unavailable: false });
      } else if (binding?.task.id === task.id) this.idle = { binding, version: this.version };
      return;
    }
    if (!matches && !attempted) return;
    if ('refused' in result) {
      this.put({
        ...this.state,
        binding: matches ? { ...binding, task: { id: binding.task.id } } : binding,
        attempt: attempted ? { ...attempt, task: { id: attempt.task.id } } : attempt,
        unavailable: true,
      });
    } else this.put({ ...this.state, unavailable: true });
  }
}
