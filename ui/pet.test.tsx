import assert from "node:assert/strict";
import { test } from "node:test";
import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import type { PetStatus } from "../core/pet";
import type { PetSkin } from "../server/pet-skins";
import { Pet, petTasks, pressAt, trackShake } from "./src/pet";
import { petClip, sheetRows, standardRows } from "./src/pet-sprite";

Object.assign(globalThis, { React, IS_REACT_ACT_ENVIRONMENT: true });

const status = (extra: Partial<PetStatus>): PetStatus =>
  ({ id: "codex", mood: "idle", sessionId: null, title: null, tasks: [], quota: null, ...extra });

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
