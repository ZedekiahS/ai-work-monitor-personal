// The Arena ratings behind the 六维图: a copy ships with the app, and a newer one is
// downloaded only when asked for.
import fs from "node:fs";
import path from "node:path";
import { parquetReadObjects } from "hyparquet";
import snapshot from "../core/leaderboard-snapshot.json" with { type: "json" };
import { buildLeaderboard, leaderboardFiles, type Leaderboard, type LeaderboardRow } from "../core/leaderboard.js";

const shipped = snapshot as unknown as Leaderboard, sizeLimit = 20 * 1024 * 1024;
type Fetch = (url: string, init: RequestInit) => Promise<Response>;

async function rowsOf(url: string, get: Fetch): Promise<LeaderboardRow[]> {
  const response = await get(url, { signal: AbortSignal.timeout(60_000) });
  if (!response.ok) throw Error(`返回了 ${response.status}`);
  const file = await response.arrayBuffer();
  if (file.byteLength > sizeLimit) throw Error("文件大得不正常");
  return parquetReadObjects({ file });
}
export async function downloadLeaderboard(get: Fetch = fetch) {
  const [text, web] = await Promise.all([rowsOf(leaderboardFiles.text, get), rowsOf(leaderboardFiles.web, get)]);
  return buildLeaderboard(text, web);
}
const newer = (a: Leaderboard, b: Leaderboard) => a.dates.text + a.dates.web >= b.dates.text + b.dates.web;

export class LeaderboardFile {
  private file: string;
  constructor(dataDir: string, private get?: Fetch) {
    this.file = path.join(path.resolve(dataDir), "leaderboard.json");
  }
  read(): Leaderboard {
    try {
      const saved: Leaderboard = JSON.parse(fs.readFileSync(this.file, "utf8"));
      // An update of the app can bring a later copy than the last download.
      if (Array.isArray(saved.models) && newer(saved, shipped)) return saved;
    } catch { /* Nothing downloaded yet. */ }
    return shipped;
  }
  async refresh() {
    let board: Leaderboard;
    try { board = await downloadLeaderboard(this.get); } catch (error) {
      throw Error(`没有更新成功，图上还是原来的成绩。从 Hugging Face 下载榜单时出错：${(error as Error).message}`);
    }
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(this.file + ".tmp", JSON.stringify(board));
    fs.renameSync(this.file + ".tmp", this.file);
    return this.read();
  }
}
