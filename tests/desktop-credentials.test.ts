import assert from "node:assert/strict";
import test from "node:test";
import { receiveDesktopKey } from "../core/credentials.js";

test("a macOS Keychain prompt may outlast ten seconds, while denial, quit and host loss still stop startup", async t => {
  const originalPlatform = Object.getOwnPropertyDescriptor(process, "platform")!;
  const originalSend = Object.getOwnPropertyDescriptor(process, "send");
  t.after(() => {
    Object.defineProperty(process, "platform", originalPlatform);
    if (originalSend) Object.defineProperty(process, "send", originalSend);
    else Reflect.deleteProperty(process, "send");
  });
  const requests: unknown[] = [];
  Object.defineProperty(process, "send", { configurable: true, value: (message: unknown) => requests.push(message) });
  Object.defineProperty(process, "platform", { configurable: true, value: "darwin" });
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const key = Buffer.alloc(32, 100).toString("base64");
  const opened = receiveDesktopKey();
  t.mock.timers.tick(12000);
  process.emit("message", { type: "credential-key", key }, null);
  await opened;
  assert.deepEqual(requests, [{ type: "credential-key-request" }]);

  for (const [reply, reason] of [
    [{ type: "credential-key", key: null }, /不可用/],
    [{ type: "shutdown" }, /取消/],
  ] as const) {
    const rejected = assert.rejects(receiveDesktopKey(), reason);
    process.emit("message", reply, null);
    await rejected;
  }
  const lost = assert.rejects(receiveDesktopKey(), /关闭/);
  process.emit("disconnect");
  await lost;
  Object.defineProperty(process, "platform", { configurable: true, value: "win32" });
  const expired = assert.rejects(receiveDesktopKey(), /未就绪/);
  t.mock.timers.tick(10000);
  await expired;
});
