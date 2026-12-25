// Refreshes the Arena ratings that ship with the app: npx tsx scripts/update-leaderboard.ts
import fs from "node:fs";
import { downloadLeaderboard } from "../server/leaderboard.js";

const { models, ...rest } = await downloadLeaderboard();
const lines = [...Object.entries(rest).map(([key, value]) => `${JSON.stringify(key)}:${JSON.stringify(value)}`), `"models":[\n${models.map((m) => JSON.stringify(m)).join(",\n")}\n]`];
fs.writeFileSync(new URL("../core/leaderboard-snapshot.json", import.meta.url), `{\n${lines.join(",\n")}\n}\n`);
console.log(`${models.length} models, text ${rest.dates.text}, web ${rest.dates.web}`);
