// Runs JavaScript written by a model in QuickJS compiled to WebAssembly: no files,
// network, timers or Node objects, and a memory cap. Each run gets its own worker,
// which is ended when time is up, so bad code cannot hold up or crash this server.
import { createRequire } from "node:module";
import { Worker } from "node:worker_threads";
import type { RunCode } from "../core/model-test.js";

const { resolve } = createRequire(import.meta.url);
const memoryLimit = 64 * 1024 * 1024, stackLimit = 512 * 1024;
// Plain text rather than a file, because the server runs both as TypeScript and compiled.
const worker = `
const { parentPort, workerData: { core, variant, code, cases } } = require("node:worker_threads");
require(core).newQuickJSWASMModuleFromVariant(require(variant).default).then((engine) => {
  const runtime = engine.newRuntime();
  runtime.setMemoryLimit(${memoryLimit});
  runtime.setMaxStackSize(${stackLimit});
  const context = runtime.newContext();
  const evaluate = (source) => {
    const result = context.evalCode(source);
    if (!result.error) return context.dump(result.value);
    const reason = context.dump(result.error);
    throw Error(reason && reason.message ? reason.name + ": " + reason.message : JSON.stringify(reason));
  };
  try {
    evaluate(code);
    parentPort.postMessage({ json: evaluate("JSON.stringify(" + cases + ".map((args) => { const r = solve(...args); return r === undefined ? null : r; }))") });
  } catch (error) { parentPort.postMessage({ error: error.message }); }
});`;

export const runCode = (timeout = 5_000): RunCode => (code, cases) => new Promise((done) => {
  const child = new Worker(worker, {
    eval: true, env: {}, resourceLimits: { maxOldGenerationSizeMb: 128 },
    workerData: { core: resolve("quickjs-emscripten-core"), variant: resolve("@jitl/quickjs-wasmfile-release-sync"), code, cases: JSON.stringify(cases) },
  });
  const finish = (result: Awaited<ReturnType<RunCode>>) => {
    clearTimeout(timer);
    void child.terminate();
    done(result);
  };
  const timer = setTimeout(() => finish({ error: `运行超过 ${timeout / 1_000} 秒` }), timeout);
  child.once("error", (error) => finish({ error: `运行出错：${error.message.slice(0, 200)}` }));
  child.once("message", ({ json, error }: { json?: unknown; error?: string }) => {
    if (error !== undefined) return finish({ error: `运行出错：${error.slice(0, 200)}` });
    try {
      const results: unknown = JSON.parse(json as string);
      if (Array.isArray(results) && results.length === cases.length) return finish({ results });
    } catch { /* The code replaced JSON or Array methods. */ }
    finish({ error: "返回的内容不对" });
  });
});
