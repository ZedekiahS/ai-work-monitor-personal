import { useState } from "react";
import { Checkup } from "./model-checkup";
import { ScorePanel } from "./model-test-chart";
import { SiteGuide } from "./model-test-guide";

const tabs = [{ id: "checkup", title: "模型体检" }, { id: "scores", title: "六维图" }, { id: "guide", title: "去哪测" }] as const;
export function ModelTestPage() {
  const [tab, setTab] = useState<(typeof tabs)[number]["id"]>("checkup");
  return <div className="model-test-page">
    <header className="page-heading"><div><h1>模型测试</h1><p>看 Codex 给你的是不是你选的模型，或者比较各家模型的强项</p></div>
      <div className="segmented">{tabs.map((t) => <button key={t.id} aria-pressed={tab === t.id} onClick={() => setTab(t.id)}>{t.title}</button>)}</div>
    </header>
    {/* Kept in place, so that a filled form and an open record survive a look at the other tabs. */}
    <div className="model-test-tab" hidden={tab !== "checkup"}><Checkup/></div>
    {tab === "scores" && <div className="model-test-tab"><ScorePanel/></div>}
    {tab === "guide" && <div className="model-test-tab"><SiteGuide/></div>}
  </div>;
}
