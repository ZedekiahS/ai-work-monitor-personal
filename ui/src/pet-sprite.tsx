import { useEffect, useMemo, useState } from "react";
import type { PetSkin } from "../../server/pet-skins";
import type { PetPose } from "./pet-art";

// Playback of the Codex pet format: 8 columns of 192x208 cells, 9 rows (11 in
// version 2, whose extra rows are look directions we do not use).
// Our own extra actions come from an optional second sheet (docs/PET_SKINS.md),
// which is all an unfinished pet has.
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
  greet: rows.waving,
  wake: rows.waving,
  dizzy: rows.failed,
};

type Clip = { extra: boolean; columns: number; cells: number[]; ms: number[]; motion: string | null };
const standardClip = ({ row, frames, ms, last }: Row): Clip => ({
  extra: false, columns: 8, motion: null,
  cells: Array.from({ length: frames }, (_, i) => row * 8 + i),
  ms: Array.from({ length: frames }, (_, i) => (i === frames - 1 ? last : ms)),
});
/** What to play: the pet's own action, else the standard row, else its idle action. */
export function petClip(skin: PetSkin, pose: PetPose, facing: "left" | "right" = "right", extraWorks = true): Clip | null {
  const own = (name: string) => (extraWorks ? skin.actions.find((action) => action.name === name) : undefined);
  const action = own(pose) ?? (skin.standard ? undefined : own("idle"));
  if (action) return { extra: true, columns: skin.columns, cells: action.cells, ms: action.ms, motion: action.motion };
  return skin.standard ? standardClip(pose === "dragged" ? rows[facing] : poseRows[pose]) : null;
}

/** How long an action takes from its first cell to its last. */
export const petClipTime = (skin: PetSkin, pose: PetPose) => petClip(skin, pose)?.ms.reduce((sum, ms) => sum + ms, 0) ?? 0;

/** Rows of 192x208 cells in a sheet of this size, or null when they do not fit it evenly. */
export function sheetRows(width: number, height: number, columns = 8) {
  const count = (height * columns * 192) / (width * 208), whole = Math.round(count);
  return whole > 0 && Math.abs(count - whole) < 0.02 ? whole : null;
}
/** Only the two sizes of the Codex format. */
export const standardRows = (width: number, height: number) => {
  const count = sheetRows(width, height);
  return count === 9 || count === 11 ? count : null;
};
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

const effects: Partial<Record<PetPose, string>> = { petted: "♥♥♥", greet: "✦✦✦", dizzy: "★★★", sleep: "zz" };

/** `onBroken` says which sheet has the wrong size or cannot be read. */
export function PetSprite({ skin, pose, facing = "right", onBroken }: {
  skin: PetSkin; pose: PetPose; facing?: "left" | "right"; onBroken?: (sheet: "standard" | "extra") => void;
}) {
  const standard = useSheet(skin.standard ? skinUrl(skin.id, false) : null, standardRows, () => onBroken?.("standard"));
  const last = Math.max(0, ...skin.actions.flatMap((action) => action.cells));
  const extra = useSheet(skin.actions.length ? skinUrl(skin.id, true) : null, (width, height) => {
    const count = sheetRows(width, height, skin.columns);
    return count && last < count * skin.columns ? count : null;
  }, () => onBroken?.("extra"));
  const [frame, setFrame] = useState(0);
  const clip = useMemo(() => petClip(skin, pose, facing, !!extra), [skin, pose, facing, extra]);
  useEffect(() => setFrame(0), [clip]);
  const current = clip ? Math.min(frame, clip.cells.length - 1) : 0;
  useEffect(() => {
    // The format's own rule: with reduced motion, hold the first frame.
    if (!clip || clip.cells.length < 2 || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const timer = setTimeout(() => setFrame((current + 1) % clip.cells.length), clip.ms[current]);
    return () => clearTimeout(timer);
  }, [current, clip]);
  const sheet = clip?.extra ? extra : standard, cell = clip?.cells[current] ?? 0;
  const place = (index: number, count: number) => `${(index / Math.max(1, count - 1)) * 100}%`;
  return <div className="pet-sprite" aria-hidden="true">
    {/* The key restarts the movement together with the action. */}
    <div key={pose} className={`pet-cell ${clip?.motion ? `motion-${clip.motion}` : ""}`} style={sheet && clip ? {
      backgroundImage: `url("${sheet.url}")`,
      backgroundSize: `${clip.columns * 100}% ${sheet.rows * 100}%`,
      backgroundPosition: `${place(cell % clip.columns, clip.columns)} ${place(Math.floor(cell / clip.columns), sheet.rows)}`,
    } : undefined} />
    {sheet && effects[pose] && <span className={`pet-effect effect-${pose}`}>
      {[...effects[pose]].map((sign, i) => <i key={i}>{sign}</i>)}</span>}
  </div>;
}
