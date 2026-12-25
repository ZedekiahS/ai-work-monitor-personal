// Optional, switched on by the user: notes that a Claude Code session has been
// waiting for its user. It only observes a Notification hook, so it cannot
// allow, deny or delay anything, and it keeps nothing but the session id and time.
import fs from "node:fs";
import path from "node:path";
const dir = process.argv[2];
let input = "";
const timer = setTimeout(() => process.exit(0), 3000);
process.stdin.on("data", (chunk) => {
  input += chunk;
  if (input.length > 1024 * 1024) process.exit(0);
});
process.stdin.on("end", () => {
  try {
    const { session_id: session } = JSON.parse(input);
    if (path.isAbsolute(dir ?? "") && /^[\w-]{1,100}$/.test(session)) {
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, session), new Date().toISOString());
    }
  } catch {}
  clearTimeout(timer);
  process.exit(0);
});
