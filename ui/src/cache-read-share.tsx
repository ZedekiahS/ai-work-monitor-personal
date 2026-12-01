import { number } from "./api";

export type CacheCoverage = {
  input: number;
  cacheKnownInput: number;
  cacheKnownRead: number;
};

export function sumCacheCoverage(rows: CacheCoverage[]): CacheCoverage {
  return rows.reduce((sum, row) => {
    sum.input += row.input;
    sum.cacheKnownInput += row.cacheKnownInput ?? 0;
    sum.cacheKnownRead += row.cacheKnownRead ?? 0;
    return sum;
  }, { input: 0, cacheKnownInput: 0, cacheKnownRead: 0 });
}

export const cacheShareLabel = "输入 Token 缓存读取占比";
const percent = new Intl.NumberFormat("zh-CN", { style: "percent", maximumFractionDigits: 1 });

export function cacheShare({ input, cacheKnownInput, cacheKnownRead }: CacheCoverage) {
  if (!cacheKnownInput) {
    return { rate: "—", coverage: input > 0 ? "无可核对输入" : "无输入" };
  }
  const ratio = cacheKnownRead / cacheKnownInput;
  const rate = ratio > 0 && ratio < 0.001 ? "<0.1%" :
    ratio < 1 && ratio > 0.999 ? ">99.9%" : percent.format(ratio);
  return { rate, coverage: cacheKnownInput < input ? "部分输入可核对" : "全部输入可核对" };
}

export function CacheReadShare({ row, labeled }: { row: CacheCoverage; labeled?: boolean }) {
  const { rate, coverage } = cacheShare(row);
  const description = row.cacheKnownInput > 0
    ? `已核对缓存读取 ${number(row.cacheKnownRead)} Token，可核对输入 ${number(row.cacheKnownInput)} Token，总输入 ${number(row.input)} Token。`
    : coverage;
  return <span className="cache-share" title={description}>
    <span>{labeled && `${cacheShareLabel} `}{rate}</span>
    <small>{row.cacheKnownInput > 0
      ? <>{number(row.cacheKnownRead)} / {number(row.cacheKnownInput)}{row.cacheKnownInput < row.input && ` · ${coverage}`}</>
      : coverage}</small>
  </span>;
}
