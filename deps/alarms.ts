/**
 * Wake-ups at an exact time, one per key: "run this for order 42 at 15:00".
 * Unlike `cron`, which matches the clock every minute for the whole app, an
 * alarm belongs to one thing, rings once at the second you choose, and there
 * can be millions of them. No configuration.
 */
export interface Alarms {
  /**
   * Declare at startup what runs when an alarm of the group `name` rings, and
   * get the handle that sets them. The handler receives the key and the time
   * the alarm was set for: use that time instead of `Date.now()`, so tests can
   * ring alarms at any date. To repeat, the handler sets the next one itself.
   *
   * Limits:
   * - One pending alarm per key in a group: setting it again replaces it.
   * - It rings at its time or a little after, never before. A time in the past
   *   rings right away.
   * - A handler that throws is run again a few times, seconds apart, and then
   *   the alarm is dropped. So a handler can run more than once for the same
   *   ring: make it safe to repeat.
   * - `name`: letters, digits, "-" and "_", at most 50. Declaring the same name
   *   twice throws at startup. An alarm whose group is no longer declared is
   *   logged and dropped when it rings.
   * - `key`: any non-empty string of at most 200 characters.
   * @example
   * const reminders = alarms.handle("reminder", async (orderId, time) => {
   *   await db.query("UPDATE orders SET reminded_at = ? WHERE id = ?", time.getTime(), orderId);
   * });
   * server.route("POST", "/api/orders/:id/remind", async (_request, { id }) => {
   *   await reminders.set(id, Date.now() + 60 * 60 * 1000); // in one hour
   *   return new Response(null, { status: 204 });
   * });
   */
  handle(name: string, handler: (key: string, time: Date) => void | Promise<void>): Alarm;
}

/** The alarms of one group. */
export interface Alarm {
  /** Set the alarm of `key` to ring at `time` (a `Date` or milliseconds since 1970), replacing the pending one. */
  set(key: string, time: Date | number): Promise<void>;
  /** When the alarm of `key` will ring, or `null` if none is pending. */
  get(key: string): Promise<Date | null>;
  /** Remove the pending alarm of `key`. No error if there is none. */
  cancel(key: string): Promise<void>;
}
