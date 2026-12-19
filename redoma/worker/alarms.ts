// deps.alarms on Durable Object alarms: one object per (group, key), holding
// only what it needs to ring. It erases itself once it has rung and nothing
// set it again, so a million past alarms cost nothing.
import { DurableObject } from "cloudflare:workers";
import type { Alarm } from "../../deps/alarms.ts";
import type { Env } from "./env.ts";

interface Pending {
  name: string;
  key: string;
  time: number;
}

const SLOT = "alarm";

/** The Durable Object behind one alarm. The Worker entry subclasses it to say where a ring goes. */
export abstract class AlarmObject extends DurableObject<Env> {
  /** Run the app's handler for this alarm. */
  protected abstract ring(name: string, key: string, time: number): Promise<void>;

  async set(name: string, key: string, time: number): Promise<void> {
    await this.ctx.storage.put<Pending>(SLOT, { name, key, time });
    await this.ctx.storage.setAlarm(time);
  }

  async pending(): Promise<number | null> {
    // Asked of the platform, not of the stored slot: while a ring is being handled nothing is pending.
    return this.ctx.storage.getAlarm();
  }

  async cancel(): Promise<void> {
    await this.ctx.storage.deleteAlarm();
    await this.ctx.storage.deleteAll();
  }

  /** Called by the platform at the alarm's time. If it throws, the platform calls it again, a few times. */
  override async alarm(): Promise<void> {
    const slot = await this.ctx.storage.get<Pending>(SLOT);
    if (!slot) return;
    await this.ring(slot.name, slot.key, slot.time);
    // The handler may have set this same alarm again: then the object stays.
    if ((await this.ctx.storage.getAlarm()) === null) await this.ctx.storage.deleteAll();
  }
}

export type AlarmHandler = (key: string, time: Date) => void | Promise<void>;

/** Where the alarms of a test app live: in memory, rung only by `app.runAlarms`. */
export type TestAlarms = Map<string, Pending>;

const NAME = /^[A-Za-z0-9_-]{1,50}$/;

export function checkAlarmName(name: unknown): asserts name is string {
  if (typeof name !== "string" || !NAME.test(name)) {
    throw new TypeError(`alarms.handle: ${JSON.stringify(name)} is not a valid name. Use letters, digits, "-" and "_", at most 50, for example "reminder".`);
  }
}

/** The handle `deps.alarms.handle` returns. `tests` is set for a test app, whose alarms never reach the platform. */
export function alarmHandle(env: Env, name: string, tests: TestAlarms | undefined): Alarm {
  const id = (method: string, key: string): string => {
    if (typeof key !== "string" || key === "" || key.length > 200) {
      throw new TypeError(`alarms "${name}": ${method} needs a key that is a non-empty string of at most 200 characters (got ${JSON.stringify(key)}).`);
    }
    return JSON.stringify([name, key]);
  };
  const object = (id: string) => env.ALARMS.get(env.ALARMS.idFromName(id));
  return {
    async set(key: string, time: Date | number): Promise<void> {
      const at = time instanceof Date ? time.getTime() : time;
      if (typeof at !== "number" || !Number.isFinite(at)) {
        throw new TypeError(`alarms "${name}": set needs a Date or a time in milliseconds, for example Date.now() + 60_000 (got ${JSON.stringify(time)}).`);
      }
      const target = id("set", key);
      if (tests) tests.set(target, { name, key, time: Math.floor(at) });
      else await object(target).set(name, key, Math.floor(at));
    },
    async get(key: string): Promise<Date | null> {
      const target = id("get", key);
      const at = tests ? (tests.get(target)?.time ?? null) : await object(target).pending();
      return at === null ? null : new Date(at);
    },
    async cancel(key: string): Promise<void> {
      const target = id("cancel", key);
      if (tests) tests.delete(target);
      else await object(target).cancel();
    },
  };
}
