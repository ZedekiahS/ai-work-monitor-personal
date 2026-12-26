import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { petStatus, toolMood, type PetQuota, type PetSession } from "../core/pet.js";
import { Store } from "../core/store.js";
import type { Event } from "../core/model.js";
import { ClaudeWaits } from "../server/claude-waits.js";
import { clientLink } from "../server/client-link.js";
import { PetSkins } from "../server/pet-skins.js";
const { createPet, petBounds, talkPlace, validatePetPreferences } = createRequire(import.meta.url)("../desktop/pet.cjs");

const now = Date.parse("2026-12-24T10:00:00Z");
const ago = (seconds: number) => new Date(now - seconds * 1000).toISOString();
const session = (id: string, state: string, seconds: number, extra: Partial<PetSession> = {}): PetSession => ({
  id, title: id, provider: "codex", state, stateAt: ago(seconds), child: false,
  lastEventAt: ago(seconds), lastModelAt: null, tool: null, ...extra,
});
const status = (sessions: PetSession[], extra: Partial<Parameters<typeof petStatus>[1]> = {}, id: "codex" | "claude" = "codex") =>
  petStatus(id, { sessions, quotas: [], lowThreshold: 15, ...extra }, now);
const temp = (t: { after(fn: () => void): void }) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aiwm-pet-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};

test("each pet follows its own AI, and waiting outranks failure, completion and work", () => {
  const sessions = [
    session("work", "running", 5),
    session("done", "completed", 10),
    session("wait", "waiting_approval", 300),
    session("other", "running", 5, { provider: "claude-code" }),
  ];
  const codex = status(sessions);
  assert.equal(codex.mood, "waiting_approval");
  assert.equal(codex.sessionId, "wait");
  assert.deepEqual(codex.tasks.map((x) => [x.id, x.mood]), [["wait", "waiting_approval"], ["work", "thinking"]]);
  assert.deepEqual(status(sessions, {}, "claude").tasks.map((x) => x.id), ["other"]);
  // Other work goes on behind a finished task.
  const done = status(sessions.slice(0, 2));
  assert.deepEqual([done.mood, done.at, done.next?.mood, done.next?.sessionId], ["done", ago(10), "thinking", "work"]);
  assert.equal(status([sessions[1]]).next, null);
  assert.equal(status([sessions[0], session("done", "completed", 60)]).mood, "thinking");
  // A failure gives way to other work after a moment, but stays when nothing else happens.
  assert.equal(status([sessions[0], session("bad", "failed", 120)]).mood, "thinking");
  assert.equal(status([session("bad", "failed", 120)]).mood, "failed");
  assert.equal(status([session("sub", "completed", 5, { child: true })]).mood, "idle");
});

test("an answered request stops waving once the model goes on", () => {
  const waiting = { lastEventAt: ago(1), lastModelAt: ago(60) };
  assert.equal(status([session("a", "waiting_approval", 60, waiting)]).mood, "waiting_approval");
  assert.equal(status([session("a", "waiting_approval", 60, { ...waiting, lastModelAt: ago(20) })]).mood, "thinking");
});

test("tools choose the work, long commands are not mistaken for silence, and questions count as waiting", () => {
  assert.deepEqual(["apply_patch", "Edit", "Bash", "write_stdin", "exec_command", "Read", "mcp__x__search", "Agent"].map(toolMood),
    ["coding", "coding", "command", "command", "command", "reading", "reading", "thinking"]);
  const tool = (name: string, seconds: number, open: boolean) =>
    status([session("a", "running", seconds, { tool: { name, at: ago(seconds), open } })]).mood;
  assert.equal(tool("Bash", 20 * 60, true), "command");
  assert.equal(tool("Bash", 20 * 60, false), "sleep");
  assert.equal(tool("Bash", 60, false), "thinking");
  assert.equal(tool("AskUserQuestion", 3600, true), "waiting_user");
});

test("Claude's own report of waiting ends with the tool's result", () => {
  const claude = (extra: Partial<PetSession>) =>
    status([session("a", "running", 100, { provider: "claude-code", reportedWaitAt: ago(60), ...extra })], {}, "claude").mood;
  assert.equal(claude({ tool: { name: "Bash", at: ago(66), open: true } }), "waiting_approval");
  assert.equal(claude({ tool: { name: "Bash", at: ago(66), open: false }, lastEventAt: ago(3) }), "thinking");
  assert.equal(claude({ tool: { name: "Read", at: ago(5), open: true }, lastEventAt: ago(5) }), "reading");
});

test("quota, reset and rest reminders show only when nothing more urgent does", () => {
  const quota = (remainingPercent: number, extra: Partial<PetQuota> = {}): PetQuota => ({
    provider: "codex", group: "a", window: "300", remainingPercent, resetsAt: null, observedAt: ago(5), fresh: true, ...extra,
  });
  const quotas = [quota(60), quota(8, { window: "10080" }), quota(1, { group: "old", observedAt: ago(90) }), quota(0, { fresh: false })];
  const idle = [session("a", "completed", 100)];
  const low = status(idle, { quotas });
  assert.equal(low.mood, "tired");
  assert.deepEqual([low.quota?.remaining, low.quota?.low], [8, true]);
  assert.equal(status([session("b", "running", 5)], { quotas }).mood, "thinking");
  assert.equal(status(idle, { quotas, resetAt: ago(30) }).mood, "reset");
  assert.equal(status([session("b", "running", 5)], { breakAt: ago(30) }).mood, "break");
  assert.equal(status(idle, { breakAt: ago(600) }).mood, "idle");
  assert.equal(status([]).mood, "sleep");
});

test("the store hands the pets recent sessions with their open tool", (t) => {
  const dir = temp(t), store = new Store(dir);
  const at = Date.now();
  const event = (n: number, kind: string, data: Event["data"]): Event => {
    const time = new Date(at - 5000 + n).toISOString();
    return {
      id: "e" + n, upstreamId: null, provider: "codex", deviceId: "d", environmentId: "e", sourceId: "s", sessionId: "task",
      turnId: "turn", agentId: "task", accountId: null, projectId: "p", kind, occurredAt: time, observedAt: time, receivedAt: time,
      sequence: n, schemaVersion: 2, evidence: "confirmed", data,
    };
  };
  store.insert(event(1, "session_meta", { title: "修复登录" }));
  store.insert(event(2, "turn_started", {}));
  store.insert(event(3, "tool_started", { name: "apply_patch", callId: "c" }));
  store.projectDirty();
  assert.equal(store.pets(at)[0].mood, "coding");
  assert.equal(store.pets(at)[0].title, "修复登录");
  store.insert(event(4, "tool_finished", { callId: "c" }));
  store.projectDirty();
  assert.equal(store.pets(at + 60_000)[0].mood, "thinking");
  assert.equal(store.pets(at)[1].mood, "sleep");
  assert.equal(store.petsToday(at + 86_400_000 * 2).codex, 0);
  assert.deepEqual(store.petsToday(at - 5000), { codex: 1, claude: 0 });
  store.db.close();
});

test("a question left behind by an interrupted turn does not hold up the next one", (t) => {
  const dir = temp(t), store = new Store(dir);
  const at = Date.now();
  const insert = (n: number, turnId: string, kind: string, data: Event["data"] = {}) => {
    const time = new Date(at - 60_000 + n * 1000).toISOString();
    store.insert({
      id: "e" + n, upstreamId: null, provider: "claude-code", deviceId: "d", environmentId: "e", sourceId: "s", sessionId: "task",
      turnId, agentId: "task", accountId: null, projectId: "p", kind, occurredAt: time, observedAt: time, receivedAt: time,
      sequence: n, schemaVersion: 2, evidence: "confirmed", data,
    });
    store.projectDirty();
  };
  insert(1, "first", "turn_started");
  insert(2, "first", "tool_started", { name: "AskUserQuestion", callId: "c" });
  assert.equal(store.pets(at)[1].mood, "waiting_user");
  insert(3, "first", "turn_cancelled");
  insert(4, "second", "turn_started");
  assert.equal(store.pets(at)[1].mood, "thinking");
  insert(5, "second", "tool_started", { name: "Edit", callId: "d" });
  assert.equal(store.pets(at)[1].mood, "coding");
  store.db.close();
});

test("the Claude switch adds one hook, keeps everything else, and removes only its own", (t) => {
  const dir = temp(t), home = path.join(dir, "home"), data = path.join(dir, "data");
  const file = path.join(home, ".claude", "settings.json");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const before = { model: "opus", hooks: { Notification: [{ hooks: [{ type: "command", command: "beep" }] }], Stop: [{ hooks: [] }] } };
  fs.writeFileSync(file, JSON.stringify(before));
  const waits = new ClaudeWaits(data, home, {});
  assert.equal(waits.status().enabled, false);
  assert.equal(waits.configure(true).enabled, true);
  waits.configure(true);
  const saved = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.equal(saved.hooks.Notification.length, 2);
  assert.deepEqual(saved.hooks.Notification[0], before.hooks.Notification[0]);
  const [hook] = saved.hooks.Notification[1].hooks;
  const report = (input: unknown) => execFileSync(hook.command, hook.args, { input: JSON.stringify(input), encoding: "utf8" });
  assert.equal(report({ session_id: "abc-1", message: "PRIVATE" }), "");
  report({ session_id: "../escape" });
  assert.deepEqual([...waits.read().keys()], ["claude-code:abc-1"]);
  assert.doesNotMatch(fs.readFileSync(path.join(data, "claude-waits", "abc-1"), "utf8"), /PRIVATE/);
  assert.equal(waits.read(Date.now() + 25 * 3_600_000).size, 0);
  waits.configure(false);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), before);
  assert.ok(fs.readdirSync(path.join(data, "hook-backups")).length >= 2);
  fs.writeFileSync(file, "{ // comment\n}");
  assert.throws(() => waits.configure(true), /未做修改/);
  assert.equal(fs.readFileSync(file, "utf8"), "{ // comment\n}");
});

test("skins are read in the Codex format and cannot point outside their folder", (t) => {
  const home = temp(t);
  const pet = (root: string, id: string, manifest: unknown, files = ["spritesheet.webp"]) => {
    const dir = path.join(home, root, "pets", id);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "pet.json"), JSON.stringify(manifest));
    for (const name of files) fs.writeFileSync(path.join(dir, name), name);
  };
  const actions = { spritesheetPath: "a.png", actions: [{ name: "tired", frames: 6 }] };
  pet(".codex", "gpt", { displayName: "GPT 娘", aiWorkMonitor: actions }, ["spritesheet.webp", "a.png"]);
  pet(".codex", "typo", { aiWorkMonitor: { ...actions, actions: [{ name: "tierd", frames: 6 }, { name: "walk", frames: 2 }] } }, ["spritesheet.webp", "a.png"]);
  pet(".codex", "escape", { spritesheetPath: "../gpt/spritesheet.webp" });
  pet(".codex", "script", { spritesheetPath: "x.svg" }, ["x.svg"]);
  pet(".petdex", "gpt", {});
  pet(".petdex", "boba", {});
  const picked = { spritesheetPath: "a.png", columns: 3 };
  const idle = { name: "idle", cells: [0, 2, 0], ms: [1500, 120, 400] };
  pet("own", "partial", { aiWorkMonitor: { ...picked, actions: [
    idle, { name: "sleep", cells: [11], motion: "sway", air: { cells: [12, 13], ms: 200 } },
  ] } }, ["a.png"]);
  pet("own", "airless", { aiWorkMonitor: { ...picked, actions: [{ ...idle, air: { cells: [] } }] } }, ["a.png"]);
  pet("own", "no-idle", { aiWorkMonitor: { ...picked, actions: [{ name: "sleep", cells: [11] }] } }, ["a.png"]);
  pet("own", "uneven", { aiWorkMonitor: { ...picked, actions: [{ ...idle, ms: [1500, 120] }] } }, ["a.png"]);
  pet("own", "spin", { aiWorkMonitor: { ...picked, actions: [{ ...idle, motion: "spin" }] } }, ["a.png"]);
  const skins = new PetSkins(path.join(home, "own", "pets"), home, {});
  const found = skins.list().skins;
  assert.deepEqual(found.map((s) => s.id),
    ["platform:airless", "platform:no-idle", "platform:partial", "platform:spin", "platform:uneven", "codex:gpt", "codex:typo", "petdex:boba"]);
  const by = (id: string) => found.find((s) => s.id === id)!;
  assert.deepEqual(by("codex:gpt").actions, [{ name: "tired", cells: [0, 1, 2, 3, 4, 5], ms: Array(6).fill(150), motion: null }]);
  // An unknown name costs only that action; the others keep their rows.
  assert.match(by("codex:typo").problem!, /tierd/);
  assert.deepEqual(by("codex:typo").actions.map(({ name, cells }) => [name, cells]), [["walk", [8, 9]]]);
  // A pet without the standard sheet is fine as long as it can stand idle.
  assert.deepEqual([by("platform:partial").standard, by("platform:partial").columns, by("platform:partial").problem], [false, 3, null]);
  assert.deepEqual(by("platform:partial").actions[0], { ...idle, motion: null });
  assert.equal(by("platform:partial").actions[1].motion, "sway");
  assert.deepEqual(by("platform:partial").actions[1].air, { cells: [12, 13], ms: [200, 200] });
  assert.match(by("platform:airless").problem!, /air/);
  assert.match(by("platform:no-idle").problem!, /idle/);
  assert.match(by("platform:uneven").problem!, /ms/);
  assert.match(by("platform:spin").problem!, /motion/);
  assert.equal(skins.sheet("platform:partial"), null);
  assert.equal(path.basename(skins.sheet("platform:partial", true)!.file), "a.png");
  assert.equal(path.basename(skins.sheet("codex:gpt")!.file), "spritesheet.webp");
  assert.equal(path.basename(skins.sheet("codex:gpt", true)!.file), "a.png");
  for (const id of ["codex:..", "codex:../pets/gpt", "other:gpt", "codex:escape", ""]) assert.equal(skins.sheet(id), null);
});

type Area = { x: number; y: number; width: number; height: number };
const area = { x: 0, y: 0, width: 1280, height: 760 };
/** Screens with a taskbar of 40 at the bottom. */
function screens(...areas: Area[]) {
  const displays = areas.map((workArea, id) => ({ id, workArea, bounds: { ...workArea, height: workArea.height + 40 } }));
  const away = ({ bounds: b }: (typeof displays)[0], { x, y }: { x: number; y: number }) =>
    Math.hypot(Math.max(b.x - x, 0, x - b.x - b.width), Math.max(b.y - y, 0, y - b.y - b.height));
  return Object.assign(new EventEmitter(), {
    cursor: { x: 0, y: 0 },
    getCursorScreenPoint() { return this.cursor; },
    getAllDisplays: () => displays,
    getPrimaryDisplay: () => displays[0],
    getDisplayNearestPoint: (point: { x: number; y: number }) => displays.reduce((best, one) => (away(one, point) < away(best, point) ? one : best)),
  });
}
const screen = screens(area);
test("a conversation is found in Codex by its id and in Claude desktop by its record", (t) => {
  const dir = temp(t), sessions = path.join(dir, "claude-code-sessions", "account", "org");
  const id = "11111111-2222-4333-8444-555555555555", other = id.replace(/^1/, "2"), replaced = id.replace(/^1/, "3");
  fs.mkdirSync(sessions, { recursive: true });
  const record = (name: string, value: unknown) => fs.writeFileSync(path.join(sessions, `local_${name}.json`), JSON.stringify(value));
  record("a", { sessionId: "local_a", cliSessionId: id, title: "x" });
  record("b", { sessionId: "local_b", cliSessionId: "elsewhere", title: `mentions ${other}`, priorCliSessionIds: [replaced, id] });
  fs.writeFileSync(path.join(sessions, "local_c.json"), `{"cliSessionId":"${other}`);
  assert.equal(clientLink("codex", id, []), "codex://threads/" + id);
  assert.equal(clientLink("codex", "../settings", []), null);
  for (const session of ["claude-code:" + id, `claude-code:${id}:agent:x1`])
    assert.equal(clientLink("claude", session, [path.join(dir, "missing"), dir]), "claude://claude.ai/claude-code-desktop/local_a");
  assert.equal(clientLink("claude", "claude-code:" + replaced, [dir]), "claude://claude.ai/claude-code-desktop/local_b");
  assert.equal(clientLink("claude", "claude-code:" + other, [dir]), null);
});

test("pets start on the taskbar, keep their feet in place when resized, and stay on screen", () => {
  const base = validatePetPreferences({});
  const codex = petBounds("codex", base, screen), claude = petBounds("claude", base, screen);
  assert.equal(codex.y + codex.height, 760);
  assert.equal(codex.x + codex.width, claude.x);
  const placed = { ...base, codexX: 600, codexFeet: 500 };
  for (const scale of [0.6, 1, 2]) {
    const b = petBounds("codex", { ...placed, codexScale: scale }, screen);
    assert.ok(Math.abs(b.x + b.width / 2 - 600) <= 1);
    assert.equal(b.y + b.height, 500);
  }
  // In the lowest third they stand on the taskbar, unless they are to stay where they were put.
  const low = { ...base, codexX: 600, codexFeet: 640 }, feet = (value: unknown) => { const b = petBounds("codex", value, screen); return b.y + b.height; };
  assert.deepEqual([feet(low), feet({ ...low, fixed: true })], [760, 640]);
  const far = petBounds("codex", { ...base, codexX: 9000, codexFeet: -900 }, screen);
  assert.ok(far.x + far.width <= 1280 && far.y >= 0);
  assert.deepEqual([validatePetPreferences({ codex: false, claude: false }).codex, validatePetPreferences({ codexScale: 9 }).codexScale], [true, 1]);
  // The bubble goes under a pet at the top, and its tail keeps pointing at one in a corner.
  assert.deepEqual(talkPlace({ x: 500, y: 300, width: 136, height: 188 }, 0, area), { bounds: { x: 443, y: 190, width: 250, height: 110 }, below: false, tail: 125 });
  assert.deepEqual(talkPlace({ x: 1144, y: 20, width: 136, height: 188 }, 0, area), { bounds: { x: 1030, y: 208, width: 250, height: 110 }, below: true, tail: 182 });
  // Of different sizes, they still stand side by side at first.
  const mixed = { ...base, claudeScale: 2 }, big = petBounds("claude", mixed, screen), small = petBounds("codex", mixed, screen);
  assert.deepEqual([big.width, small.width, small.x + small.width], [272, 136, big.x]);
});

/** The pets' windows on made-up screens. */
function desktop(t: { after(fn: () => void): void }, on = screens(area)) {
  const dir = temp(t), windows: any[] = [], opened: string[] = [];
  const menu: { items: any[] } = { items: [] };
  let handler: any;
  class Window extends EventEmitter {
    sent: [string, any][] = [];
    webContents: any = { setWindowOpenHandler() {}, on() {}, send: (channel: string, value: unknown) => { this.sent.push([channel, value]); } };
    visible = false;
    bounds: any;
    constructor(options: any) { super(); this.bounds = options; windows.push(this); }
    destroyed = false;
    isDestroyed() { return this.destroyed; }
    setIgnoreMouseEvents() {}
    isVisible() { return this.visible; }
    minimized = false;
    isMinimized() { return this.minimized; }
    getBounds() { return this.bounds; }
    setBounds(b: any) { this.bounds = b; }
    setOpacity() {}
    setAlwaysOnTop() {}
    async loadURL(url: string) { this.webContents.mainFrame = { url: url.replace(/&launch.*/, "") }; }
    showInactive() { this.visible = true; this.minimized = false; }
    hide() { this.visible = false; }
    destroy() { this.destroyed = true; this.visible = false; }
    /** What it was told on a channel since the last time. */
    heard(channel: string) {
      const said = this.sent.filter(([name]) => name === channel).map(([, value]) => value);
      this.sent = this.sent.filter(([name]) => name !== channel);
      return said;
    }
    get feet() { return this.bounds.y + this.bounds.height; }
    get x() { return this.bounds.x + this.bounds.width / 2; }
  }
  const pet = createPet({
    electron: {
      BrowserWindow: Window, screen: on,
      Menu: { buildFromTemplate: (items: any[]) => ({ popup: () => (menu.items = items) }) },
      ipcMain: { handle: (_: string, value: any) => (handler = value) },
      shell: {
        openPath: async (folder: string) => { opened.push(path.basename(folder)); return ""; },
        openExternal: async (url: string) => { opened.push(url); },
      },
      app: { getApplicationNameForProtocol: (url: string) => (url.startsWith("codex:") ? "Codex" : "") },
    },
    skinFolder: path.join(dir, "pets"),
    base: "http://127.0.0.1:4318", launchToken: "test-only", userData: dir, monitor: () => null,
    showMonitor: async (page: string) => opened.push(page), isQuitting: () => false,
    reportError: (code: string) => assert.fail(code),
  });
  const from = (w: any) => ({ sender: w.webContents, senderFrame: w.webContents.mainFrame });
  const command = (event: any, ...rest: unknown[]) => handler(event, ...rest);
  const saved = () => JSON.parse(fs.readFileSync(path.join(dir, "desktop-pet.json"), "utf8"));
  /** Picks a pet up and lets it go with its feet at this place. */
  const drop = async (w: any, x: number, feet: number) => {
    const start = { x: w.x, feet: w.feet };
    on.cursor = { x: 0, y: 0 };
    await command(from(w), "dragStart");
    on.cursor = { x: x - start.x, y: feet - start.feet };
    return command(from(w), "dragEnd");
  };
  return { dir, pet, windows, opened, menu, screen: on, from, command, saved, drop };
}

test("each pet has its own window; dragging moves one, and only our pages may command them", async (t) => {
  const { dir, pet, windows, opened, menu, screen, from, command, saved } = desktop(t);
  await Promise.all([pet.show(), pet.show()]);
  assert.equal(windows.length, 3);
  const [codex, claude, talk] = windows;
  const start = { ...codex.bounds }, still = { ...claude.bounds };
  await command(from(codex), "dragStart");
  screen.cursor = { x: -200, y: -300 };
  await command(from(claude), "dragMove");
  await command(from(codex), "dragMove");
  await command(from(codex), "dragEnd");
  assert.deepEqual([codex.bounds.x, codex.bounds.y], [start.x - 200, start.y - 300]);
  assert.equal(claude.bounds.x, still.x);
  assert.equal(saved().codexFeet, 460);
  assert.equal(saved().claudeX, undefined);
  // Put next to each other, they greet; far apart, they do not.
  const greeted = () => windows.slice(0, 2).map((w) => w.heard("aiwm-pet-greet"));
  assert.deepEqual(greeted(), [[], []]);
  await command(from(codex), "dragStart");
  screen.cursor = { x: 0, y: 0 };
  await command(from(codex), "dragEnd");
  assert.deepEqual(greeted(), [[{ side: "right", visit: false }], [{ side: "left", visit: false }]]);
  await command(from(codex), "folder");
  assert.ok(fs.statSync(path.join(dir, "pets")).isDirectory());
  assert.equal(opened.pop(), "pets");
  await command(from(codex), "tasks", [{ id: "a b", label: "R&D" }, { id: "c", label: "x".repeat(99) }]);
  assert.equal(menu.items[0].label, "R&&D");
  assert.equal(menu.items[1].label.length, 60);
  // A task opens in its own app; without a link or without the app, on the platform's page.
  const thread = "11111111-2222-4333-8444-555555555555";
  let link: string | null = null;
  const asked = t.mock.method(globalThis, "fetch", async () => new Response(JSON.stringify({ url: link })));
  menu.items[0].click();
  await new Promise((done) => setTimeout(done, 20));
  assert.deepEqual(opened.splice(0), ["live?session=a%20b"]);
  assert.equal(String(asked.mock.calls[0].arguments[0]), "http://127.0.0.1:4318/api/pet/link?pet=codex&session=a+b");
  link = "codex://threads/" + thread;
  await command(from(codex), "open", thread);
  link = "claude://claude.ai/claude-code-desktop/local_1";
  await command(from(claude), "open", "s1");
  link = "file:///C:/Windows/notepad.exe";
  await command(from(codex), "open", "s2");
  assert.deepEqual(opened, ["codex://threads/" + thread, "live?session=s1", "live?session=s2"]);
  // The bubble stands over whoever speaks, follows a drag, and is not for others to command.
  await command(from(talk), "say", { id: "codex", gap: 30 });
  assert.equal(talk.visible, true);
  assert.equal(talk.bounds.y + talk.bounds.height, codex.bounds.y + 30);
  const over = talk.bounds.x - codex.bounds.x;
  await command(from(codex), "dragStart");
  screen.cursor = { x: -300, y: -50 };
  await command(from(codex), "dragMove");
  assert.equal(talk.bounds.x - codex.bounds.x, over);
  assert.equal(talk.bounds.y + talk.bounds.height, codex.bounds.y + 30);
  screen.cursor = { x: 0, y: 0 };
  await command(from(codex), "dragEnd");
  await assert.rejects(command(from(codex), "say", { id: "codex", gap: 0 }));
  await assert.rejects(command(from(talk), "say", { id: "other", gap: 0 }));
  await command(from(talk), "hush");
  assert.equal(talk.visible, false);
  await assert.rejects(command(from(codex), "talk", "always"));
  await command(from(codex), "talk", "off");
  assert.equal(talk.destroyed, true);
  // The size menu changes only the pet it was opened on.
  const size = { ...codex.bounds };
  await command(from(claude), "menu", []);
  menu.items.find((item) => item.label === "大小").submenu.at(-1).click();
  await new Promise(setImmediate);
  assert.deepEqual([claude.bounds.width, claude.bounds.height, codex.bounds], [238, 305, size]);
  // Minimized by another program, a pet comes back by itself; without a taskbar button nobody could fetch it.
  t.mock.timers.enable({ apis: ["setTimeout"] });
  for (const w of [codex, claude]) { w.minimized = true; w.emit("minimize"); }
  t.mock.timers.tick(1000);
  await new Promise(setImmediate);
  assert.deepEqual([codex.minimized, claude.minimized], [true, true]);
  t.mock.timers.tick(5000);
  await new Promise(setImmediate);
  assert.deepEqual([codex.minimized, claude.minimized], [false, false]);
  // Put away in the meantime, it stays away.
  claude.minimized = true;
  claude.emit("minimize");
  await command(from(codex), "claude", false);
  t.mock.timers.tick(5000);
  await new Promise(setImmediate);
  t.mock.timers.reset();
  assert.deepEqual([codex.visible, claude.visible], [true, false]);
  await assert.rejects(command(from(codex), "codex", false), /至少保留一只/);
  await assert.rejects(command(from(codex), "codexScale", 5));
  await assert.rejects(command({ sender: {}, senderFrame: {} }, "hide"));
  await assert.rejects(command({ ...from(codex), senderFrame: { url: "http://127.0.0.1:4318/" } }, "hide"));
  codex.webContents.mainFrame.url = "https://other.example/";
  await assert.rejects(command(from(codex), "hide"));
  await pet.hide();
  assert.equal(codex.visible, false);
});

/** Pets on screens where time and chance are up to the test. */
async function outside(t: TestContext, ...areas: Area[]) {
  t.mock.timers.enable({ apis: ["setInterval", "setTimeout", "Date"] });
  const chances: number[] = [];
  t.mock.method(Math, "random", () => chances.shift() ?? 0.9);
  const place = desktop(t, screens(...areas));
  await place.pet.show();
  const [codex, claude] = place.windows;
  /** Lets time pass in the steps of the real thing, and tells every place a pet was at. */
  const pass = (ms: number, w = codex) => {
    const way: { x: number; feet: number }[] = [];
    for (let gone = 0; gone < ms; gone += 16) {
      t.mock.timers.tick(16);
      way.push({ x: w.x, feet: w.feet });
    }
    return way;
  };
  const stroll = async (w: any, ...luck: number[]) => {
    chances.splice(0, chances.length, ...luck);
    await place.command(place.from(w), "stroll");
  };
  return { ...place, codex, claude, pass, stroll };
}

test("let go low down, a pet falls onto the taskbar; higher up it stays in the air", async (t) => {
  const { codex, claude, drop, pass, saved, command, from, stroll } = await outside(t, area);
  codex.heard("aiwm-pet-motion");
  assert.equal((await drop(codex, 300, 600)).levels.codex, "ground");
  const fall = pass(1000);
  assert.ok(fall.some(({ feet }) => feet > 610 && feet < 750) && fall.every(({ x, feet }) => x === 300 && feet <= 760));
  assert.deepEqual([codex.feet, saved().codexFeet, codex.heard("aiwm-pet-motion")], [760, 760, ["fall", null]]);
  for (const [feet, level] of [[460, "middle"], [200, "high"]] as const) {
    assert.equal((await drop(codex, 300, feet)).levels.codex, level);
    pass(500);
    assert.equal(codex.feet, feet);
  }
  // With a single screen there is nowhere to fly to.
  await stroll(codex, 0, 0, 0.5);
  pass(500);
  assert.deepEqual([codex.x, codex.feet], [300, 200]);
  // Fixed in place, it stays wherever it is put and does not walk off.
  await command(from(claude), "fixed", true);
  await drop(codex, 300, 640);
  await stroll(codex);
  pass(500);
  assert.deepEqual([codex.x, codex.feet], [300, 640]);
  // Released, it stands on the ground again.
  await command(from(claude), "fixed", false);
  assert.equal(codex.feet, 760);
});

test("an idle pet strolls along the taskbar, stops when needed, and visits the other one", async (t) => {
  const { codex, claude, windows, drop, pass, saved, command, from, stroll, screen } = await outside(t, area);
  await drop(codex, 300, 760);
  codex.heard("aiwm-pet-motion");
  await stroll(codex, 0.9, 0.9, 0.9);
  const way = pass(6000);
  assert.ok(way.every(({ x, feet }, i) => feet === 760 && (!i || (x >= way[i - 1].x && x - way[i - 1].x < 5))));
  assert.deepEqual([codex.x, saved().codexX, codex.heard("aiwm-pet-motion")], [715, 715, ["right", null]]);
  // Nobody walks off from under a hand.
  screen.cursor = { x: 715, y: 700 };
  await stroll(codex, 0.9, 0.1, 0.9);
  assert.equal(pass(500).at(-1)!.x, 715);
  screen.cursor = { x: 0, y: 0 };
  // Work, or something to say, stops it on its way.
  await stroll(codex, 0.9, 0.1, 0.9);
  pass(1000);
  await command(from(codex), "stand");
  const stopped = codex.x;
  assert.ok(stopped < 715 && stopped > 300);
  await stroll(codex, 0.9, 0.9, 0.9);
  pass(500);
  await command(from(windows[2]), "say", { id: "codex", gap: 30 });
  const speaking = codex.x;
  assert.ok(speaking > stopped);
  await stroll(codex);
  assert.equal(pass(500).at(-1)!.x, speaking);
  await command(from(windows[2]), "hush");
  // Over to the other pet: both hear of it.
  claude.heard("aiwm-pet-greet");
  codex.heard("aiwm-pet-greet");
  await stroll(codex, 0.1);
  pass(9000);
  assert.ok(claude.x - codex.x > 90 && claude.x - codex.x < 136);
  assert.deepEqual([codex.heard("aiwm-pet-greet"), claude.heard("aiwm-pet-greet")], [[{ side: "right", visit: true }], [{ side: "left", visit: true }]]);
  await command(from(codex), "walk", false);
  const there = codex.x;
  await stroll(codex);
  assert.equal(pass(500).at(-1)!.x, there);
});

test("pets go on to the next screen, on foot or through the air, and back when it is unplugged", async (t) => {
  // The second screen reaches lower, the third one only half as far down.
  const second = { x: 1280, y: -200, width: 1920, height: 1040 }, third = { x: 3200, y: -700, width: 1280, height: 1100 };
  const { codex, claude, drop, pass, command, from, stroll, screen } = await outside(t, area, second, third);
  await drop(codex, 1100, 760);
  await stroll(codex, 0.9, 0.1, 0, 0.5);
  const walked = pass(16_000);
  assert.deepEqual([codex.x, codex.feet], [2240, 840]);
  assert.ok(walked.every(({ x, feet }) => (x < 1280 ? feet === 760 : feet <= 840)));
  assert.ok(walked.every(({ feet }, i) => !i || Math.abs(feet - walked[i - 1].feet) < 20), "no leaps");
  // As high as before, where that is still in the air.
  await drop(claude, 1000, 400);
  await stroll(claude, 0.1, 0, 0.5);
  pass(9000, claude);
  assert.deepEqual([claude.x, claude.feet, (await command(from(claude), "state")).levels.claude], [2240, 400, "middle"]);
  // Low on the third screen, so it comes down there. Both screens show it while it passes from one to the other.
  await stroll(claude, 0.1, 0.9, 0.5);
  const flown = pass(12_000, claude);
  assert.deepEqual([claude.x, claude.feet, (await command(from(claude), "state")).levels.claude], [3840, 400, "ground"]);
  assert.ok(flown.every(({ feet }) => feet <= 400));
  // Unless they are to stay on their screen.
  await command(from(claude), "cross", false);
  await drop(claude, 3840, 0);
  await stroll(claude, 0, 0, 0.5);
  pass(500, claude);
  assert.equal(claude.x, 3840);
  screen.getAllDisplays().splice(1);
  screen.emit("display-removed");
  pass(1000);
  assert.deepEqual([codex.feet, codex.x, claude.x], [760, 1212, 1212]);
});

test("unplugging the screen both pets stand on leaves room for both, even after a refresh", async (t) => {
  const { codex, claude, drop, pass, screen, command, from } = await outside(t, area, { ...area, x: area.width });
  await drop(codex, 1600, 760);
  await drop(claude, 2300, 760);
  const extra = screen.getAllDisplays().pop()!;
  screen.emit("display-removed");
  pass(1000);
  assert.deepEqual([codex.feet, claude.feet], [760, 760]);
  assert.equal(codex.bounds.x + codex.bounds.width, claude.bounds.x);
  assert.equal(claude.bounds.x + claude.bounds.width, area.width);
  await command(from(codex), "pinned", false);
  assert.equal(codex.bounds.x + codex.bounds.width, claude.bounds.x);
  screen.getAllDisplays().push(extra);
  screen.emit("display-added");
  pass(1000);
  assert.deepEqual([codex.x, claude.x], [1600, 2300]);
});

test("a returning pet fits beside a fixed one without displacing it or undoing a manual drop", async (t) => {
  const { codex, claude, drop, pass, screen, command, from } = await outside(t, area, { ...area, x: -area.width });
  await command(from(codex), "fixed", true);
  await command(from(codex), "claudeScale", 1.75);
  await drop(codex, 68, 640);
  await drop(claude, -400, 640);
  screen.getAllDisplays().pop();
  screen.emit("display-removed");
  pass(1000);
  assert.deepEqual([codex.x, codex.feet, claude.bounds.x, claude.feet], [68, 640, 136, 640]);
  await drop(codex, 400, 640);
  await drop(claude, 400, 640);
  screen.emit("display-metrics-changed");
  pass(1000);
  assert.deepEqual([codex.x, claude.x], [400, 400]);
});

test("growing a pet in the corner does not send it to the other side of its friend", async (t) => {
  const { codex, claude, drop, pass, command, from } = await outside(t, area);
  await drop(codex, 1070, 760);
  await drop(claude, 1212, 760);
  pass(1000);
  await command(from(claude), "claudeScale", 1.35);
  assert.equal(claude.bounds.x + claude.bounds.width, area.width);
  assert.equal(codex.x, 1070);
});

test("a pet that made room stays where it stands when the other one leaves", async (t) => {
  const { codex, claude, drop, pass, screen, stroll, command, from } = await outside(t, area, { ...area, x: area.width });
  await drop(codex, 1600, 760);
  await drop(claude, 2300, 760);
  screen.getAllDisplays().pop();
  screen.emit("display-removed");
  pass(1000);
  const stood = codex.x;
  await stroll(claude, 0.9, 0.1, 0.9);
  pass(9000);
  assert.ok(claude.x < stood - 136);
  await command(from(codex), "fixed", true);
  assert.equal(codex.x, stood);
  await command(from(codex), "fixed", false);
  await stroll(codex, 0.9, 0.9, 0.9);
  assert.ok(Math.abs(pass(16)[0].x - stood) < 5);
});
