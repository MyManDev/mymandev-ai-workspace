import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { type IncomingMessage, request } from "node:http";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

/**
 * Runs in the server's process before `server.ts`: sends it each signal that
 * the test names, and answers once the process outlived it. On Windows
 * `process.kill` ends a process without a look at its handlers, so there the
 * handlers are called as a Ctrl+C calls them, and only a signal without a
 * handler ends the process.
 */
const SIGNAL_SENDER = `
process.on("message", (signal) => {
  if (process.platform !== "win32" || !process.emit(signal, signal)) {
    process.kill(process.pid, signal);
  }
  setImmediate(() => process.send("outlived"));
});
process.channel.unref();
`;

/** The environment without the settings of the API that a developer may have. */
function environment(): NodeJS.ProcessEnv {
  const own = Object.entries(process.env).filter(
    ([name]) => !/^(?:API_|DATABASE_URL$)/iu.test(name),
  );
  return { ...Object.fromEntries(own), NODE_ENV: "test", API_PORT: "0" };
}

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  test(`a second ${signal} during the shutdown changes nothing: the running request is answered and the exit code is 0`, async (t) => {
    const child = spawn(
      process.execPath,
      [
        "--import",
        `data:text/javascript,${encodeURIComponent(SIGNAL_SENDER)}`,
        fileURLToPath(new URL("server.ts", import.meta.url)),
      ],
      { env: environment(), stdio: ["ignore", "pipe", "inherit", "ipc"] },
    );
    const exited = once(child, "exit");
    t.after(async () => {
      child.kill("SIGKILL");
      await exited;
    });
    assert.ok(child.stdout);
    const lines = createInterface({ input: child.stdout })[
      Symbol.asyncIterator
    ]();
    const logged = async (text: string): Promise<string> => {
      for (;;) {
        const { done, value } = await lines.next();
        assert.ok(done !== true, `the server ended without "${text}"`);
        if (value.includes(text)) {
          return value;
        }
      }
    };
    const send = async () => {
      const outlived = once(child, "message");
      child.send(signal);
      await Promise.race([outlived, exited]);
    };

    const port = /127\.0\.0\.1:(\d+)/u.exec(await logged("listening"))?.[1];
    // It runs until its body is complete.
    const running = request({
      host: "127.0.0.1",
      port,
      method: "POST",
      path: "/health",
      headers: { "content-type": "application/json", "content-length": 2 },
    });
    const answered = once(running, "response") as Promise<[IncomingMessage]>;
    answered.catch(() => undefined);
    running.write("{");
    await logged("incoming request");

    await send();
    await logged("shutting down");
    await send();
    assert.deepEqual([child.exitCode, child.signalCode], [null, null]);

    running.end("}");
    const [response] = await answered;
    response.resume();
    assert.equal(response.headers.connection, "close");
    assert.deepEqual(await exited, [0, null]);
  });
}
