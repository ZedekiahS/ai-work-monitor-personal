import assert from "node:assert/strict";
import { test } from "node:test";
import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { BreakSettingsPanel } from "./src/break-settings";
import type { Settings } from "./src/api";

Object.assign(globalThis, { React, IS_REACT_ACT_ENVIRONMENT: true });

test("turning rest reminders on saves only their own setting with its expected value", async () => {
  const off = { enabled: false, workMinutes: 50, restMinutes: 5 };
  const settings = { breakReminder: off, breakStatus: { available: true, activeMinutes: null } } as unknown as Settings;
  const bodies: unknown[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (_url: string, init: RequestInit) => {
    bodies.push(JSON.parse(String(init.body)));
    return new Response("{}", { status: 200, headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;
  let view!: ReactTestRenderer;
  const panel = (value: Settings) => (
    <BreakSettingsPanel settings={value} busy={false} setBusy={() => {}} notify={() => {}} onSaved={() => {}} />
  );
  try {
    await act(async () => void (view = create(panel(settings))));
    assert.equal(view.root.findAllByProps({ type: "number" }).length, 0);
    await act(async () => view.root.findByProps({ type: "checkbox" }).props.onChange({ target: { checked: true } }));
    const work = view.root.findAll((n) => n.type === "input" && n.props.type === "number")[0];
    await act(async () => work.props.onChange({ target: { value: "45" } }));
    await act(async () => view.root.findByType("form").props.onSubmit({ preventDefault() {} }));
    const saved = { enabled: true, workMinutes: 45, restMinutes: 5 };
    assert.deepEqual(bodies, [{ breakReminder: saved, expected: { breakReminder: off } }]);
    await act(async () =>
      view.update(panel({ ...settings, breakReminder: saved, breakStatus: { available: true, activeMinutes: 32 } })),
    );
    assert.match(JSON.stringify(view.toJSON()), /32/);
  } finally {
    await act(async () => view?.unmount());
    globalThis.fetch = original;
  }
});
