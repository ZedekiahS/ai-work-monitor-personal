import { useEffect, useMemo, useState } from "react";
import type { PetSkin } from "../../server/pet-skins";
import type { PetPose } from "./pet-art";

// Playback of the Codex pet format: 8 columns of 192x208 cells, 9 rows (11 in
// version 2, whose extra rows are look directions we do not use).
// Our own extra actions come from an optional second sheet (docs/PET_SKINS.md).
// https://github.com/openai/skills/blob/main/skills/.curated/hatch-pet/references/animation-rows.md
type Row = { row: number; frames: number; ms: number; last: number };
const rows = {
  idle: { row: 0, frames: 6, ms: 160, last: 320 },
  right: { row: 1, frames: 8, ms: 120, last: 220 },
  left: { row: 2, frames: 8, ms: 120, last: 220 },
  waving: { row: 3, frames: 4, ms: 140, last: 280 },
  jumping: { row: 4, frames: 5, ms: 140, last: 280 },
  failed: { row: 5, frames: 8, ms: 140, last: 240 },
  waiting: { row: 6, frames: 6, ms: 150, last: 260 },
  running: { row: 7, frames: 6, ms: 120, last: 220 },
  review: { row: 8, frames: 6, ms: 150, last: 280 },
} satisfies Record<string, Row>;
const poseRows: Record<PetPose, Row> = {
  idle: rows.idle,
  // Asleep is the calm row slowed right down; the format has no sleeping row.
  sleep: { ...rows.idle, ms: 700, last: 1600 },
  thinking: rows.review,
  reading: rows.review,
  coding: rows.running,
  command: rows.running,
  waiting_approval: rows.waiting,
  waiting_user: rows.waiting,
  done: rows.jumping,
  reset: rows.jumping,
  failed: rows.failed,
  tired: rows.failed,
  break: rows.waving,
  petted: rows.waving,
  dragged: rows.right,
  stretch: rows.waving,
  play: rows.waving,
};

/** Rows in a sheet of this size, or null when it is not a pet spritesheet. */
export function sheetRows(width: number, height: number) {
  const count = (height * 8 * 192) / (width * 208);
  return [9, 11].find((n) => Math.abs(count - n) < 0.02) ?? null;
}
const skinUrl = (skin: string, extra: boolean) =>
  "/api/pet/skins/sheet?" + new URLSearchParams({ id: skin, ...(extra && { extra: "1" }) });
type Sheet = { url: string; rows: number };

function useSheet(url: string | null, rowsOf: (width: number, height: number) => number | null, onBroken: () => void) {
  const [sheet, setSheet] = useState<Sheet | null>(null);
  useEffect(() => {
    if (!url) return;
    let stale = false;
    const image = new Image();
    image.onload = () => {
      if (stale) return;
      const count = rowsOf(image.naturalWidth, image.naturalHeight);
      if (count) setSheet({ url, rows: count });
      else onBroken();
    };
    image.onerror = () => { if (!stale) onBroken(); };
    image.src = url;
    return () => { stale = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url]);
  return sheet?.url === url ? sheet : null;
}

/** `onBroken` says which sheet has the wrong size or cannot be read. */
export function PetSprite({ skin, pose, facing = "right", onBroken }: {
  skin: PetSkin; pose: PetPose; facing?: "left" | "right"; onBroken?: (sheet: "standard" | "extra") => void;
}) {
  const actions = skin.actions;
  const standard = useSheet(skinUrl(skin.id, false), sheetRows, () => onBroken?.("standard"));
  const extra = useSheet(actions.length ? skinUrl(skin.id, true) : null,
    (width, height) => (Math.abs((height * 8 * 192) / (width * 208) - actions.length) < 0.02 ? actions.length : null),
    () => onBroken?.("extra"));
  const [frame, setFrame] = useState(0);
  const own = extra ? actions.findIndex((action) => action.name === pose) : -1;
  const sheet = own >= 0 ? extra : standard;
  const base = pose === "dragged" ? rows[facing] : poseRows[pose];
  const row = useMemo<Row>(
    () => (own >= 0 ? { row: own, frames: actions[own].frames, ms: actions[own].ms, last: actions[own].ms } : base),
    [own, actions, base],
  );
  useEffect(() => setFrame(0), [row]);
  const current = Math.min(frame, row.frames - 1);
  useEffect(() => {
    // The format's own rule: with reduced motion, hold the first frame.
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const last = current === row.frames - 1;
    const timer = setTimeout(() => setFrame(last ? 0 : current + 1), last ? row.last : row.ms);
    return () => clearTimeout(timer);
  }, [current, row]);
  return <div className="pet-sprite" aria-hidden="true" style={sheet ? {
    backgroundImage: `url("${sheet.url}")`,
    backgroundSize: `800% ${sheet.rows * 100}%`,
    backgroundPosition: `${(current / 7) * 100}% ${(row.row / Math.max(1, sheet.rows - 1)) * 100}%`,
  } : undefined} />;
}
