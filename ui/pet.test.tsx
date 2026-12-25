import assert from "node:assert/strict";
import { test } from "node:test";
import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import type { PetStatus } from "../core/pet";
import type { PetSkin } from "../server/pet-skins";
import { Chatter, type Company, type PetReport } from "./src/pet-chatter";
import { chats, lines } from "./src/pet-lines";
import { Pet, petTasks, pressAt, trackShake, useNews } from "./src/pet";
import { needsRide } from "./src/pet-ride";
import { petClip, sheetRows, standardRows } from "./src/pet-sprite";

Object.assign(globalThis, { React, IS_REACT_ACT_ENVIRONMENT: true });

const status = (extra: Partial<PetStatus>): PetStatus =>
  ({ id: "codex", mood: "idle", sessionId: null, title: null, at: null, next: null, tasks: [], quota: null, ...extra });

test("a click pets an idle pet, opens a single task, and offers a list for several", async () => {
  const calls: unknown[] = [];
  let app!: ReactTestRenderer;
  const render = (value: PetStatus) => act(async () => {
    const pet = <Pet status={value} pose={value.mood} onOpen={(id) => calls.push(id)}
      onTasks={(tasks) => calls.push(tasks.map((x) => x.id))} onPet={() => calls.push("petted")} />;
    app ? app.update(pet) : (app = create(pet));
  });
  const click = () => act(async () => app.root.findByType("button").props.onClick());
  await render(status({}));
  await click();
  const a = { id: "a", title: "A", mood: "coding" as const }, b = { id: "b", title: "B", mood: "thinking" as const };
  await render(status({ mood: "coding", sessionId: "a", title: "A", tasks: [a] }));
  assert.equal(app.root.findAllByProps({ className: "pet-count" }).length, 0);
  await click();
  // The finished task is no longer running but is what the pet is celebrating.
  await render(status({ mood: "done", sessionId: "c", title: "C", tasks: [a, b] }));
  await click();
  assert.deepEqual(calls, ["petted", "a", ["c", "a", "b"]]);
  assert.match(app.root.findByType("button").props["aria-label"], /GPT 娘，做完啦，C/);
  await act(async () => app.unmount());
  assert.deepEqual(petTasks(status({ sessionId: "b", tasks: [a, b] })).map((x) => x.id), ["b", "a"]);
});

test("only sheets with the Codex cell size are accepted", () => {
  assert.equal(standardRows(1536, 1872), 9);
  assert.equal(standardRows(1536, 2288), 11);
  assert.equal(standardRows(3072, 3744), 9);
  assert.equal(standardRows(1536, 1664), null);
  assert.equal(sheetRows(1536, 1536), null);
  assert.equal(sheetRows(1152, 1664, 3), 4);
});

test("an undrawn action falls back to the standard row, or to idle in an unfinished pet", () => {
  const action = (name: string, cells: number[]) => ({ name, cells, ms: cells.map(() => 100), motion: null });
  const skin = (standard: boolean): PetSkin => ({
    id: "platform:x", name: "x", source: "platform", standard, columns: 3, problem: null,
    actions: [action("idle", [0, 1]), action("sleep", [11])],
  });
  assert.deepEqual(petClip(skin(false), "sleep")!.cells, [11]);
  assert.deepEqual(petClip(skin(false), "coding")!.cells, [0, 1]);
  assert.equal(petClip(skin(false), "coding", "right", false), null);
  assert.deepEqual([petClip(skin(true), "coding")!.extra, petClip(skin(true), "coding")!.cells[0]], [false, 56]);
  assert.equal(petClip(skin(true), "dragged", "left")!.cells[0], 16);
  // Newer actions borrow a similar one, with a movement of their own.
  const seen = (value: PetSkin, ...rest: [Parameters<typeof petClip>[1], ("left" | "right")?]) => {
    const { cells, motion, mirrored } = petClip(value, ...rest)!;
    return [cells[0], motion, mirrored];
  };
  assert.deepEqual(seen(skin(true), "walk", "left"), [16, null, false]);
  assert.deepEqual(seen(skin(false), "walk", "left"), [0, "waddle", false]);
  const rich = { ...skin(true), actions: [action("dragged", [9]), action("hover", [30]), action("walk", [40]), action("wait", [66])] };
  assert.deepEqual(seen(rich, "scared"), [9, "tremble", false]);
  assert.deepEqual(seen(rich, "fly", "left"), [30, null, false]);
  assert.deepEqual([seen(rich, "walk", "left"), seen(rich, "walk")], [[40, null, true], [40, null, false]]);
  assert.equal(petClip(rich, "prop_hover"), null);
  // Up in the air Claude 娘 needs something to stand on, unless the drawing shows it. GPT 娘 has wings.
  const rides = (...rest: [Parameters<typeof needsRide>[1], Parameters<typeof needsRide>[2], PetSkin?]) => needsRide("claude", ...rest);
  assert.deepEqual([rides("ground", "idle"), rides("middle", "coding"), rides("high", "scared")], [false, true, false]);
  assert.deepEqual([rides("middle", "hover", skin(true)), rides("high", "high", rich), rides("high", "coding", rich)], [true, false, true]);
  const withProp = { ...rich, actions: [...rich.actions, action("prop_hover", [52])] };
  assert.deepEqual([needsRide("codex", "middle", "coding", rich), needsRide("codex", "middle", "coding", withProp)], [false, true]);
  // The same action can have cells of its own for the air, which stand-ins use as well.
  const winged = { ...skin(false), actions: [{ ...action("idle", [0, 1]), air: { cells: [30, 60], ms: [90, 90] } }] };
  const inAir = (pose: Parameters<typeof petClip>[1], aloft: boolean) => petClip(winged, pose, "right", true, aloft)!.cells;
  assert.deepEqual([inAir("idle", false), inAir("idle", true), inAir("hover", true)], [[0, 1], [30, 60], [30, 60]]);
});

test("only quick turns from side to side make a pet dizzy", () => {
  const drag = (points: [number, number][]) => {
    const press = pressAt(0, 0);
    return points.map(([x, time]) => trackShake(press, x, time)).at(-1);
  };
  assert.equal(drag([[60, 100], [-10, 250], [60, 400], [-10, 550]]), true);
  assert.equal(drag([[60, 100], [-10, 1100], [60, 2100], [-10, 3100], [60, 4100]]), false);
  assert.equal(drag([[200, 100], [400, 200], [600, 300]]), false);
  assert.equal(drag([[8, 100], [-8, 200], [8, 300], [-8, 400], [8, 500]]), false);
});

const noon = new Date(2026, 11, 25, 12).getTime();
const both = (talk: Company["talk"] = "often"): Company => ({ talk, codex: true, claude: true });
test("news is acted out three times, and a task that keeps finishing is cheered for once", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: noon });
  let shown!: ReturnType<typeof useNews>, app!: ReactTestRenderer;
  const Probe = (props: { value: PetStatus }) => { shown = useNews(props.value, 2000); return null; };
  const show = (value: PetStatus) => act(async () => {
    if (app) app.update(<Probe value={value} />); else app = create(<Probe value={value} />);
  });
  const pass = (ms: number) => act(async () => t.mock.timers.tick(ms));
  const done = (at: string, extra: Partial<PetStatus> = {}) => status({ mood: "done", sessionId: "a", title: "A", at, ...extra });
  await show(done("1"));
  await pass(5900);
  assert.deepEqual([shown.status.mood, shown.told], ["done", false]);
  // The words stay, the jumping stops.
  await pass(200);
  assert.deepEqual([shown.status.mood, shown.told], ["done", true]);
  // The same task a minute later: only the words.
  await pass(60_000);
  const next = { mood: "coding" as const, sessionId: "w", title: "W" };
  await show(done("2", { next }));
  assert.deepEqual([shown.status.mood, shown.told], ["done", true]);
  await pass(6100);
  assert.equal(shown.status.mood, "coding");
  // Another task is cheered for, and then the pet returns to its work.
  await show(done("3", { sessionId: "b", title: "B", next, tasks: [{ id: "w", title: "W", mood: "coding" }] }));
  assert.deepEqual([shown.status.mood, shown.told], ["done", false]);
  await pass(6100);
  assert.deepEqual([shown.status.mood, shown.status.title, shown.told], ["coding", "W", false]);
  assert.deepEqual(petTasks(shown.status).map((x) => [x.id, x.mood]), [["w", "coding"], ["b", "done"]]);
  // After a while the first one is worth a cheer again.
  await pass(5 * 60_000);
  await show(done("4"));
  await pass(100);
  assert.equal(shown.told, false);
  await act(async () => app.unmount());
});

/** Plays a stretch of time and returns every line that was said. */
function listen(chatter: Chatter, reports: PetReport[], from: number, seconds: number, company = both()) {
  const said: [string, string][] = [];
  let last: unknown = null;
  for (let now = from; now < from + seconds * 1000; now += 300) {
    if ((now - from) % 3000 === 0) for (const report of reports) chatter.hear(report, now, company);
    const speech = chatter.tick(now, company);
    if (speech && speech !== last) said.push([speech.id, speech.text]);
    last = speech;
  }
  return said;
}
const report = (id: "codex" | "claude", mood: PetStatus["mood"], extra: Partial<PetStatus> = {}, act: PetReport["act"] = null): PetReport =>
  ({ id, act, lift: 0, aloft: false, status: status({ id, mood, ...extra }) });
const quota = (remaining: number) => ({ remaining, window: "7d", resetsAt: null, low: false });

test("a pet says one line for what happens, and not again right away", () => {
  const chatter = new Chatter(() => 0);
  assert.deepEqual(listen(chatter, [report("codex", "idle")], noon, 9), [["codex", lines.codex.hello[0]]]);
  assert.deepEqual(listen(chatter, [report("codex", "waiting_approval")], noon + 9000, 20), [["codex", lines.codex.waiting_approval[0]]]);
  assert.deepEqual(listen(chatter, [report("codex", "coding")], noon + 30_000, 10), []);
  assert.deepEqual(listen(chatter, [report("codex", "waiting_approval")], noon + 42_000, 10), []);
  assert.deepEqual(listen(chatter, [report("codex", "coding", {}, "petted")], noon + 54_000, 10), [["codex", lines.codex.petted[0]]]);
  assert.equal(chatter.tick(noon + 65_000, both("off")), null);
});

test("idle pets talk to each other with real numbers, and real news cuts them short", () => {
  const more = chats.find((chat) => chat.when === "codexMore")!;
  const chatter = new Chatter(() => 0);
  chatter.today = { codex: 12, claude: 5 };
  const idle = [report("codex", "idle"), report("claude", "idle")];
  const said = listen(chatter, idle, noon, 260).slice(2);
  assert.deepEqual(said.slice(0, more.says.length), [
    ["codex", "今天我 12 个任务，你呢？"], ["claude", "我只有 5 个……但是每个都想了很久哦！"], ["codex", "看得出来。"],
  ]);
  const cut = new Chatter(() => 0);
  cut.today = { codex: 12, claude: 5 };
  let now = noon;
  for (; ; now += 300) {
    for (const x of idle) cut.hear(x, now, both());
    if (cut.tick(now, both())?.text.startsWith("今天我 12")) break;
  }
  const failed = listen(cut, [report("codex", "idle"), report("claude", "failed")], now + 300, 12);
  assert.deepEqual(failed, [["claude", lines.claude.failed[0]]]);
});

test("they keep quiet while the user is needed, asleep, or when a number is unknown", () => {
  const all = (moods: [PetStatus["mood"], PetStatus["mood"]], extra: Partial<PetStatus> = {}, today: Chatter["today"] = null) => {
    let seed = 7;
    const chatter = new Chatter(() => (seed = (seed * 16807) % 2147483647) / 2147483647);
    chatter.today = today;
    return listen(chatter, [report("codex", moods[0], extra), report("claude", moods[1], extra)], noon, 3 * 3600).slice(2).map(([, text]) => text);
  };
  assert.deepEqual(all(["waiting_user", "idle"]), []);
  assert.deepEqual(all(["sleep", "sleep"]), []);
  const idle = all(["idle", "idle"]);
  assert.ok(idle.length > 20);
  assert.ok(idle.every((text) => !/[{}]|\d|null|undefined/.test(text)), idle.join("\n"));
  assert.ok(all(["idle", "idle"], {}, { codex: 3, claude: 8 }).some((text) => text.includes("8 个任务")));
  // One that was put away still reports, but nobody talks to it. The other one talks to herself.
  const alone = (aloft: boolean) => {
    let seed = 7;
    const chatter = new Chatter(() => (seed = (seed * 16807) % 2147483647) / 2147483647);
    const pets = [{ ...report("codex", "idle"), aloft }, report("claude", "idle")];
    listen(chatter, pets, noon, 20);
    return listen(chatter, pets, noon + 20_000, 3 * 3600, { ...both(), claude: false });
  };
  const muttered = alone(false);
  assert.ok(muttered.length > 10 && muttered.every(([id, text]) => id === "codex" && !lines.codex.aloft.includes(text)));
  assert.ok(new Set(muttered.map(([, text]) => text)).size > 6);
  assert.ok(alone(true).some(([, text]) => lines.codex.aloft.includes(text)));
  assert.ok(all(["sleep", "coding"]).includes("嘘……她睡着了，我们小声一点。"));
});

test("every line fits its bubble and every number in it is known", () => {
  const chatter = new Chatter(() => 0);
  chatter.today = { codex: 12, claude: 34 };
  for (const x of ["codex", "claude"] as const) chatter.hear(report(x, "coding", { tasks: [{ id: "a", title: "A", mood: "coding" }], quota: quota(8) }), noon, both());
  const fill = (line: string, id: "codex" | "claude") => (chatter as unknown as { fill(l: string, id: string, now: number): string | null }).fill(line, id, noon);
  const every = [...(["codex", "claude"] as const).flatMap((id) => Object.values(lines[id]).flat().map((line) => [id, line] as const)), ...chats.flatMap((chat) => chat.says)];
  for (const [id, line] of every) {
    const text = fill(line, id);
    assert.ok(text && text.length <= 44, line);
  }
});
