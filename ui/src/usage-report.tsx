import { useEffect, useState, type MouseEvent } from "react";
import { compact, download, mutate, number, relativeTime, useResource } from "./api";
import { Button, Empty, ErrorBox, Icon, Loading, Panel } from "./components";
import { exportCsv } from "./exports";
import { platformName } from "./observation";
import { CacheReadShare, cacheShare, cacheShareLabel, sumCacheCoverage, type CacheCoverage } from "./cache-read-share";

import { isLegacyHaikuRate, type ModelPrice as Price } from "../../core/usage-report";
type Row = CacheCoverage & {
  period: string;
  platform: string;
  projectKey?: string;
  project: string;
  model: string;
  cached: number;
  output: number;
  reasoning: number;
  total: number;
  cost: number | null;
};
type CatalogStatus = {
  enabled: boolean; source: string | null; fetchedAt: string | null; count: number;
  lastAttemptAt: string | null; lastError: string | null;
};
type Report = {
  period: string; rows: Row[]; prices: Price[]; haikuPriceNeedsReview?: boolean; usageUncertain: boolean;
  autoPrices?: Price[]; catalog?: CatalogStatus;
};
type Group = Omit<Row, "model" | "platform" | "project" | "cost"> & {
  key: string;
  label: string;
  cost: number;
  unpriced: number;
};
const periods = [
  ["day", "按日"],
  ["week", "按周"],
  ["month", "按月"],
] as const;
const usd = (n: number) => (n < 0.01 && n > 0 ? "<$0.01" : `$${n.toFixed(2)}`);
const periodLabel = (p: string, period: string) =>
  period === "week" ? `${p} 起一周` : p;
const projectKey = (row: Row) => row.projectKey ?? (row.project || "项目未识别");
const modelLabel = (row: Row) => row.model || "模型未提供";

function group(rows: Row[], by: "project" | "platform") {
  const out = new Map<string, Group>();
  for (const r of rows) {
    const label = by === "platform" ? platformName(r.platform) : r.project || "项目未识别";
    // Projects group by folder (projectKey); two folders with one name stay apart.
    const key = JSON.stringify([r.period, by === "platform" ? label : projectKey(r)]);
    const g = out.get(key) ?? {
      key,
      period: r.period,
      label,
      input: 0,
      cached: 0,
      cacheKnownInput: 0,
      cacheKnownRead: 0,
      output: 0,
      reasoning: 0,
      total: 0,
      cost: 0,
      unpriced: 0,
    };
    g.input += r.input;
    g.cached += r.cached;
    g.cacheKnownInput += r.cacheKnownInput ?? 0;
    g.cacheKnownRead += r.cacheKnownRead ?? 0;
    g.output += r.output;
    g.reasoning += r.reasoning;
    g.total += r.total;
    if (r.cost === null) g.unpriced += r.total;
    else g.cost += r.cost;
    out.set(key, g);
  }
  return [...out.values()];
}
function costText(g: Pick<Group, "cost" | "unpriced" | "total">) {
  if (g.unpriced === g.total) return "未定价";
  return g.unpriced ? `至少 ${usd(g.cost)}` : usd(g.cost);
}

/** Usage by period and project or tool, with a cost estimate from a local price table. */
export function UsageReportView({
  query,
  revision,
  notify,
}: {
  query: URLSearchParams;
  revision: number;
  notify?: (text: string, error?: boolean) => void;
}) {
  const [period, setPeriod] = useState<"day" | "week" | "month">("day"),
    [by, setBy] = useState<"project" | "platform">("project"),
    [project, setProject] = useState(""), [model, setModel] = useState(""),
    [saved, setSaved] = useState(0);
  const q = new URLSearchParams(query);
  q.set("period", period);
  const r = useResource<Report>(`/api/usage/report?${q}`, revision + saved),
    d = r.data;
  const rows = d?.rows ?? [];
  const projects = new Map(rows.map(row => [projectKey(row), row.project || "项目未识别"]));
  const selectedProject = projects.has(project) ? project : "";
  const projectRows = selectedProject ? rows.filter(row => projectKey(row) === selectedProject) : rows;
  const models = [...new Set(projectRows.map(modelLabel))].sort();
  const selectedModel = models.includes(model) ? model : "";
  const filtered = selectedModel ? projectRows.filter(row => modelLabel(row) === selectedModel) : projectRows;
  useEffect(() => {
    if (!d) return;
    if (project !== selectedProject) setProject(selectedProject);
    if (model !== selectedModel) setModel(selectedModel);
  }, [d, project, model, selectedProject, selectedModel]);
  const groups = group(filtered, by);
  const total = groups.reduce(
    (n, g) => ({ total: n.total + g.total, cost: n.cost + g.cost, unpriced: n.unpriced + g.unpriced }),
    { total: 0, cost: 0, unpriced: 0 },
  );
  const unpricedModels = [
    ...new Set(filtered.filter((x) => x.cost === null).map(modelLabel)),
  ];
  // The page warns that totals are a lower bound; exports must carry it too.
  const lowerBound = d?.usageUncertain ? "部分用量无法完整统计，Token 为已确认的最低用量" : null;
  const lowerBoundColumn = lowerBound ? { 用量说明: lowerBound } : {};
  const exportReport = () =>
    download(
      `ai-usage-report-${period}-${by}.csv`,
      exportCsv(
        groups.map((g) => {
          const share = cacheShare(g);
          return {
            [period === "week" ? "周开始日期" : period === "month" ? "月份" : "日期"]: g.period,
            [by === "platform" ? "工具" : "项目"]: g.label,
            输入Token: g.input,
            其中缓存读取: g.cached,
            输出Token: g.output,
            其中推理: g.reasoning,
            合计Token: g.total,
            "估算费用USD(非账单)": g.unpriced === g.total ? "" : Number(g.cost.toFixed(4)),
            未定价Token: g.unpriced,
            可核对输入Token: g.cacheKnownInput,
            可核对缓存读取Token: g.cacheKnownRead,
            [cacheShareLabel]: share.rate,
            缓存记录覆盖: share.coverage,
            ...(by === "platform" && selectedProject ? { 筛选项目: projects.get(selectedProject) } : {}),
            ...(selectedModel ? { 筛选模型: selectedModel } : {}),
            ...lowerBoundColumn,
          };
        }),
      ),
      "text/csv;charset=utf-8",
    );
  const periodColumn = period === "week" ? "周开始日期" : period === "month" ? "月份" : "日期";
  const detail = filtered.map((row) => ({
    period: row.period,
    platform: row.platform,
    tool: platformName(row.platform),
    project: row.project || "项目未识别",
    projectFolder: row.projectKey?.startsWith("folder:") ? row.projectKey.slice(7) : null,
    model: modelLabel(row),
    input: row.input,
    cachedInput: row.cached,
    output: row.output,
    reasoning: row.reasoning,
    total: row.total,
    estimatedCostUsd: row.cost === null ? null : Number(row.cost.toFixed(6)),
  }));
  const exportDetailCsv = () =>
    download(
      `ai-usage-detail-${period}.csv`,
      exportCsv(detail.map((x) => ({
        [periodColumn]: x.period,
        工具: x.tool,
        项目: x.project,
        项目文件夹: x.projectFolder ?? "",
        模型: x.model,
        输入Token: x.input,
        其中缓存读取: x.cachedInput,
        输出Token: x.output,
        其中推理: x.reasoning,
        合计Token: x.total,
        "估算费用USD(非账单)": x.estimatedCostUsd ?? "",
        ...lowerBoundColumn,
      }))),
      "text/csv;charset=utf-8",
    );
  const exportDetailJson = () =>
    download(
      `ai-usage-detail-${period}.json`,
      JSON.stringify({
        exportedAt: new Date().toISOString(),
        period,
        from: query.get("from"),
        to: query.get("to"),
        platform: query.get("platform"),
        project: selectedProject ? projects.get(selectedProject) : null,
        model: selectedModel || null,
        usageUncertain: !!lowerBound,
        note: "Token 按本机时区（" + (query.get("tz") || "UTC") + "）的日期归入周期；input 含缓存读取，output 含推理。estimatedCostUsd 按本机价格表估算，不是账单，null 表示未定价。" +
          (lowerBound ? lowerBound + "。" : ""),
        rows: detail,
      }, null, 2),
      "application/json;charset=utf-8",
    );
  const exportWith = (run: () => void) => (e?: MouseEvent<HTMLButtonElement>) => {
    e?.currentTarget.closest("details")?.removeAttribute("open");
    run();
  };
  return (
    <>
      <div className="filter-line section-gap">
        <div className="segmented">
          {periods.map(([id, title]) => (
            <button key={id} className={period === id ? "active" : ""} onClick={() => setPeriod(id)}>
              {title}
            </button>
          ))}
        </div>
        <select aria-label="报表项目筛选" value={selectedProject} onChange={e => setProject(e.target.value)}>
          <option value="">全部项目</option>
          {[...projects].map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </select>
        <select aria-label="报表模型筛选" value={selectedModel} onChange={e => setModel(e.target.value)}>
          <option value="">全部模型</option>
          {models.map(label => <option key={label} value={label}>{label}</option>)}
        </select>
        <div className="segmented">
          <button className={by === "project" ? "active" : ""} onClick={() => setBy("project")}>
            按项目
          </button>
          <button className={by === "platform" ? "active" : ""} onClick={() => setBy("platform")}>
            按工具
          </button>
        </div>
        {groups.length ? (
          <details className="export-menu">
            <summary className="button"><Icon name="download" size={16} /> 导出</summary>
            <div className="export-menu-items">
              <button onClick={exportWith(exportReport)}>当前表格（CSV）<small>和上表一致，按{by === "platform" ? "工具" : "项目"}汇总</small></button>
              <button onClick={exportWith(exportDetailCsv)}>明细（CSV）<small>每行一个周期 × 工具 × 项目 × 模型</small></button>
              <button onClick={exportWith(exportDetailJson)}>明细（JSON）<small>同上，附筛选条件，便于程序读取</small></button>
            </div>
          </details>
        ) : (
          <Button icon="download" disabled>导出</Button>
        )}
      </div>
      {r.error && <ErrorBox message={r.error} onRetry={r.refresh} />}
      {!d ? (
        !r.error && <Loading />
      ) : (
        <>
          {d.usageUncertain && (
            <div className="notice warning">
              <Icon name="warning" />
              <span>所选日期和平台有部分用量无法完整统计。Token 数为已确认的最低用量，缓存读取占比仅统计可核对的输入。</span>
            </div>
          )}
          <Panel
            title="用量报表"
            subtitle={`费用按本机价格表估算，实际扣费以账单为准。${period === "day" ? "" : "首尾周期仅统计所选日期。"}`}
            action={
              <div className="chart-total">
                <strong>{compact(total.total)}</strong>
                <span>
                  Token · 估算费用 {costText(total)}
                </span>
                {groups.length > 0 && <CacheReadShare labeled row={sumCacheCoverage(groups)}/>}
              </div>
            }
          >
            {groups.length ? (
              <div className="table-wrap">
                <table className="report-table">
                  <thead>
                    <tr>
                      <th>{period === "month" ? "月份" : period === "week" ? "周" : "日期"}</th>
                      <th>{by === "platform" ? "工具" : "项目"}</th>
                      <th>输入</th>
                      <th>其中缓存读取</th>
                      <th>{cacheShareLabel}</th>
                      <th>输出</th>
                      <th>合计 Token</th>
                      <th>估算费用（美元）</th>
                    </tr>
                  </thead>
                  <tbody>
                    {groups.map((g) => (
                      <tr key={g.key}>
                        <td className="nowrap">{periodLabel(g.period, period)}</td>
                        <td title={g.label}>{g.label}</td>
                        <td>{number(g.input)}</td>
                        <td>{number(g.cached)}</td>
                        <td><CacheReadShare row={g}/></td>
                        <td>{number(g.output)}</td>
                        <td>{number(g.total)}</td>
                        <td title={g.unpriced ? `其中 ${number(g.unpriced)} Token 来自未定价的模型，没有计入费用` : undefined}>
                          {costText(g)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <Empty title="所选时间内没有用量记录" description="试试其他日期范围或平台。" icon="usage" />
            )}
            {unpricedModels.length > 0 && (
              <p className="panel-note muted">
                未定价的模型不计入费用：{unpricedModels.join("、")}。可在下方价格表补上单价。
              </p>
            )}
          </Panel>
          {d.haikuPriceNeedsReview && (
            <p className="notice warning">旧版 Haiku 5.5 单价待复核，报表暂按未定价显示。请在价格表中修改费率，或确认继续使用旧单价。</p>
          )}
          <PriceTable
            prices={d.prices}
            autoPrices={d.autoPrices ?? []}
            catalog={d.catalog}
            onCatalog={(text, error) => {
              setSaved((v) => v + 1);
              notify?.(text, error);
            }}
            models={[...new Set(d.rows.map((x) => x.model).filter(Boolean))]}
            onSaved={() => {
              setSaved((v) => v + 1);
              notify?.("价格表已保存");
            }}
            onError={(text) => notify?.(text, true)}
          />
        </>
      )}
    </>
  );
}

type Draft = { model: string; input: string; cachedInput: string; output: string; confirmedLegacyRate?: boolean };
const toDraft = (p: Price): Draft => ({
  confirmedLegacyRate: p.confirmedLegacyRate,
  model: p.model,
  input: p.useDefault ? "" : String(p.input),
  cachedInput: p.useDefault || p.cachedInput === null ? "" : String(p.cachedInput),
  output: p.useDefault ? "" : String(p.output),
});
function draftPrice(r: Draft): Price {
  return {
    model: r.model.trim(),
    input: Number(r.input),
    cachedInput: r.cachedInput.trim() === "" ? null : Number(r.cachedInput),
    output: Number(r.output),
    ...(r.confirmedLegacyRate ? { confirmedLegacyRate: true } : {}),
  };
}
const rate = (v: number | null) => (v === null ? "" : String(v));
function PriceTable({
  prices,
  autoPrices,
  catalog,
  onCatalog,
  models,
  onSaved,
  onError,
}: {
  prices: Price[];
  autoPrices: Price[];
  catalog?: CatalogStatus;
  onCatalog: (text: string, error?: boolean) => void;
  models: string[];
  onSaved: () => void;
  onError: (text: string) => void;
}) {
  const initial = () => [
    ...prices.map(toDraft),
    ...models
      .filter((m) => !prices.some((p) => p.model === m))
      .map((model) => ({ model, input: "", cachedInput: "", output: "" })),
  ];
  const [rows, setRows] = useState<Draft[]>(initial);
  const [busy, setBusy] = useState(false), [updating, setUpdating] = useState(false);
  const auto = new Map(autoPrices.map((p) => [p.model, p]));
  const builtins = new Map(prices.filter((p) => p.useDefault).map((p) => [p.model, p]));
  const hint = (row: Draft, field: "input" | "cachedInput" | "output") => {
    if (!row.input.trim() && !row.output.trim()) {
      const suggested = auto.get(row.model) ?? builtins.get(row.model);
      if (suggested) return `${suggested.useDefault ? "内置" : "自动"} ${rate(suggested[field]) || "同输入"}`;
    }
    return field === "cachedInput" ? "同输入" : "未定价";
  };
  const refresh = async () => {
    setUpdating(true);
    try {
      const s = await mutate<CatalogStatus>("/api/prices/refresh");
      onCatalog(`价格列表已更新，共 ${s.count} 个模型`);
    } catch (e) {
      onCatalog((e as Error).message, true);
    } finally {
      setUpdating(false);
    }
  };
  const toggle = async (enabled: boolean) => {
    try {
      await mutate("/api/prices/auto", { enabled });
      onCatalog(enabled ? "已开启自动价格" : "已关闭自动价格");
    } catch (e) {
      onCatalog((e as Error).message, true);
    }
  };
  const key = JSON.stringify([prices, models]);
  useEffect(() => setRows(initial()), [key]);
  const set = (i: number, field: keyof Draft, value: string) =>
    setRows((all) => all.map((r, j) => (j === i ? { ...r, [field]: value, confirmedLegacyRate: false } : r)));
  const save = async () => {
    const filled = rows.filter((r) => r.model.trim() && (r.input.trim() || r.output.trim()));
    // A missing price must not be saved as 0, which would read as free.
    const half = filled.find((r) => !r.input.trim() || !r.output.trim());
    if (half) {
      onError(`${half.model.trim()} 需要同时填写输入和输出单价；不想定价就把两项都留空。`);
      return;
    }
    setBusy(true);
    try {
      const untouched = rows.filter((r) => !r.input.trim() && !r.output.trim() && builtins.has(r.model));
      await mutate("/api/prices", {
        prices: [...filled.map(draftPrice), ...untouched.map((r) => builtins.get(r.model)!)],
      });
      onSaved();
    } catch (e) {
      onError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <details className="section-disclosure">
      <summary>价格表（美元 / 百万 Token，只存在本机）</summary>
      <Panel
        title="价格表"
        subtitle="手填单价优先，其次使用自动价格或内置价格。"
        action={
          <Button disabled={busy} onClick={save}>
            {busy ? "保存中…" : "保存价格表"}
          </Button>
        }
      >
        {catalog && (
          <div className="filter-line price-catalog">
            <label className="check">
              <input type="checkbox" checked={catalog.enabled} onChange={(e) => toggle(e.target.checked)} />
              自动价格（需联网）
            </label>
            <span className="muted small">
              {catalog.fetchedAt
                ? `已有 ${catalog.count} 个模型的价格，${relativeTime(catalog.fetchedAt)}更新`
                : catalog.enabled ? "还没有下载价格列表" : "已关闭"}
              {catalog.lastError && catalog.lastAttemptAt && catalog.lastAttemptAt > (catalog.fetchedAt ?? "")
                ? `；最近一次更新失败：${catalog.lastError}` : ""}
            </span>
            {catalog.enabled && (
              <button className="text-button" disabled={updating} onClick={refresh}>
                {updating ? "更新中…" : "立即更新"}
              </button>
            )}
          </div>
        )}
        <details className="help-details">
          <summary>计价规则</summary>
          <p>启用自动价格后，每天从 LiteLLM 更新一次。单次回复用量明确时按阶梯计价。</p>
          <p>Claude 缓存写入按输入单价估算。缓存读取单价留空时，按输入单价计。</p>
        </details>
        <div className="table-wrap">
          <table className="price-table">
            <thead>
              <tr>
                <th>模型</th>
                <th>输入</th>
                <th>缓存读取</th>
                <th>输出</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r, i) => (
                <tr key={i}>
                  <td>
                    <input aria-label="模型" value={r.model} onChange={(e) => set(i, "model", e.target.value)} />
                    {isLegacyHaikuRate(draftPrice(r)) && (
                      <label className="check">
                        <input type="checkbox" checked={!!r.confirmedLegacyRate}
                          onChange={(e) => {
                            const checked = e.target.checked;
                            setRows((all) => all.map((row, j) => j === i ? { ...row, confirmedLegacyRate: checked } : row));
                          }} />
                        确认沿用这组 Haiku 5.5 固定单价
                      </label>
                    )}
                  </td>
                  {(["input", "cachedInput", "output"] as const).map((f) => (
                    <td key={f}>
                      <input
                        aria-label={`${r.model} ${f === "input" ? "输入" : f === "output" ? "输出" : "缓存读取"}单价`}
                        inputMode="decimal"
                        placeholder={hint(r, f)}
                        value={r[f]}
                        onChange={(e) => set(i, f, e.target.value)}
                      />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <button
          className="text-button"
          onClick={() => setRows((all) => [...all, { model: "", input: "", cachedInput: "", output: "" }])}
        >
          添加一行
        </button>
      </Panel>
    </details>
  );
}
