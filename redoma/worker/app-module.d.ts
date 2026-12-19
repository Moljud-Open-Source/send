// The project's sandbox/main.ts, as the Worker entry imports it (see index.ts).
// Its shape is checked when the app starts, with a message that says what is wrong.
declare module "redoma:app" {
  const main: unknown;
  export default main;
}
