import { afterEach } from "vitest";

// Bot, rater and generator tests are long synchronous blocks. Vitest chains tests and hooks with awaits on resolved
// promises, which never reach the event loop's I/O phase, so a file of back-to-back sync tests can run for over a minute
// without the worker reading the main process's reply to "onTaskUpdate". Past its 60 s RPC timeout vitest reports an
// unhandled "Timeout calling onTaskUpdate" and exits 1 although every test passed. Yielding once after each test lets the
// worker read pending replies, so only one single test or hook longer than 60 s could still trip it.
afterEach(() => new Promise<void>((resolve) => setImmediate(resolve)));
