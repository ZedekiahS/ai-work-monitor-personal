import type { ReactNode } from "react";
import type { PetId } from "../../core/pet";
import type { PetSkin } from "../../server/pet-skins";
import type { PetLevel } from "./desktop";
import type { PetPose } from "./pet-art";
import { ownAction, petClip, PetSprite } from "./pet-sprite";

/** What keeps Claude 娘 up: a magic disc, or a small cloud near the top. */
function Ride({ high }: { high: boolean }) {
  if (high) return <svg viewBox="0 0 100 26" aria-hidden="true">
    <path d="M14 24 a9 9 0 0 1 3 -17 a14 14 0 0 1 24 -3 a13 13 0 0 1 21 1 a11 11 0 0 1 19 4 a8 8 0 0 1 4 15Z"
      fill="#fff" stroke="#b9c6e4" strokeWidth="1.8" strokeLinejoin="round" />
    <path d="M22 19 q7 3 14 0 M52 20 q8 3 17 -1" fill="none" stroke="#d5def2" strokeWidth="2.4" strokeLinecap="round" />
  </svg>;
  return <svg viewBox="0 0 100 22" aria-hidden="true">
    <ellipse cx="50" cy="13" rx="47" ry="8.5" fill="#ffb867" opacity=".35" />
    <ellipse cx="50" cy="11.5" rx="42" ry="7.5" fill="#b4572c" stroke="#6d3a2b" strokeWidth="1.6" />
    <ellipse cx="50" cy="9" rx="42" ry="7.5" fill="#f0a35c" stroke="#6d3a2b" strokeWidth="1.6" />
    <ellipse className="pet-rune" cx="50" cy="9" rx="31" ry="4.8" fill="none" stroke="#fff1c9" strokeWidth="1.8" strokeDasharray="7 4" />
    <path d="M50 5.5 l2.2 2.3 l5.6 1.2 l-5.6 1.2 l-2.2 2.3 l-2.2 -2.3 l-5.6 -1.2 l5.6 -1.2Z" fill="#fff1c9" />
  </svg>;
}

/** Acted out hanging in the air by herself, before there is anything under her feet. */
const bare = new Set<PetPose>(["dragged", "dizzy", "scared"]);
/** These drawings show how she stays up; a pet doing anything else needs something to stand on. */
const complete = new Set(["hover", "high", "fly"]);
const propOf = (level: PetLevel) => (level === "high" ? "prop_high" : "prop_hover");
/** GPT 娘 has wings, so she stands on something only if her own drawings bring it. */
export const needsRide = (id: PetId, level: PetLevel, pose: PetPose, skin?: PetSkin) =>
  level !== "ground" && !bare.has(pose) && !(skin && complete.has(petClip(skin, pose)?.action ?? ""))
  && (id !== "codex" || !!(skin && ownAction(skin, propOf(level))));

/** A pet with whatever it stands on in the air. */
export function PetScene({ id, level, pose, facing, skin, children }: {
  id: PetId; level: PetLevel; pose: PetPose; facing?: "left" | "right"; skin?: PetSkin; children: ReactNode;
}) {
  const ride = needsRide(id, level, pose, skin), prop = propOf(level);
  const leaning = pose === "fly" && !(skin && ownAction(skin, "fly")) && `leaning-${facing ?? "right"}`;
  return <span className={["pet-scene", level !== "ground" && !bare.has(pose) && "aloft", ride && "riding", leaning].filter(Boolean).join(" ")}>
    {ride && <span key={prop} className="pet-ride">
      {skin && ownAction(skin, prop) ? <PetSprite skin={skin} pose={prop} /> : <Ride high={level === "high"} />}
    </span>}
    {children}
  </span>;
}
