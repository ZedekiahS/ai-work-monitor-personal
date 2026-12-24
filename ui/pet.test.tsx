import assert from "node:assert/strict";
import { test } from "node:test";
import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import type { PetStatus } from "../core/pet";
import { Pet, petTasks } from "./src/pet";
import { sheetRows } from "./src/pet-sprite";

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
  assert.equal(sheetRows(1536, 1872), 9);
  assert.equal(sheetRows(1536, 2288), 11);
  assert.equal(sheetRows(3072, 3744), 9);
  assert.equal(sheetRows(1536, 1536), null);
});
