import type { CSSProperties, ReactNode } from "react";
import type { PetId, PetMood } from "../../core/pet";

// The built-in pets: simple chibi drawings of our own after the community's GPT
// and Claude characters. They are placeholders for finished art, which can be
// swapped in as a Codex-format pet (see pet-sprite.tsx).
export type PetPose = PetMood | "petted" | "dragged" | "dizzy" | "greet" | "wake" | "stretch" | "play"
  | "walk" | "hover" | "high" | "fly" | "hover_start" | "scared" | "look_down" | "yawn" | "high_five" | "wait";

type Look = {
  hair: string; hairShade: string; hairLight: string; iris: string; irisDark: string;
  dress: string; dressShade: string; trim: string; line: string;
};
const looks: Record<PetId, Look> = {
  codex: {
    hair: "#eef0fa", hairShade: "#c3c9e2", hairLight: "#ffffff", iris: "#6fa8ee", irisDark: "#2f4f94",
    dress: "#fbfbff", dressShade: "#d5daee", trim: "#8fb3e8", line: "#4d5578",
  },
  claude: {
    hair: "#e8874f", hairShade: "#bd5a30", hairLight: "#f8b587", iris: "#e2a13c", irisDark: "#7c4215",
    dress: "#fff4e6", dressShade: "#ecd2b6", trim: "#d2683c", line: "#6d3a2b",
  },
};
const skin = "#ffe6da";

type Face = "open" | "closed" | "happy" | "sad" | "worried" | "focus" | "dizzy";
type Arms = "rest" | "tea" | "type" | "think" | "wave" | "cheer" | "book" | "stretch";
const poses: Record<PetPose, { face: Face; arms: Arms }> = {
  idle: { face: "open", arms: "rest" },
  walk: { face: "open", arms: "rest" },
  hover: { face: "open", arms: "rest" },
  high: { face: "open", arms: "rest" },
  fly: { face: "happy", arms: "rest" },
  hover_start: { face: "happy", arms: "wave" },
  scared: { face: "worried", arms: "tea" },
  look_down: { face: "focus", arms: "rest" },
  yawn: { face: "closed", arms: "think" },
  high_five: { face: "happy", arms: "wave" },
  wait: { face: "open", arms: "tea" },
  sleep: { face: "closed", arms: "rest" },
  thinking: { face: "focus", arms: "think" },
  reading: { face: "focus", arms: "book" },
  coding: { face: "focus", arms: "type" },
  command: { face: "worried", arms: "type" },
  waiting_approval: { face: "open", arms: "wave" },
  waiting_user: { face: "open", arms: "wave" },
  done: { face: "happy", arms: "cheer" },
  reset: { face: "happy", arms: "cheer" },
  failed: { face: "sad", arms: "rest" },
  tired: { face: "worried", arms: "rest" },
  break: { face: "happy", arms: "stretch" },
  stretch: { face: "closed", arms: "stretch" },
  play: { face: "happy", arms: "tea" },
  petted: { face: "happy", arms: "rest" },
  dragged: { face: "worried", arms: "cheer" },
  dizzy: { face: "dizzy", arms: "rest" },
  greet: { face: "happy", arms: "wave" },
  wake: { face: "open", arms: "stretch" },
};
/** Hand positions, left then right, on a 160 x 180 drawing. */
const hands: Record<Arms, [number, number, number, number]> = {
  rest: [55, 137, 105, 137],
  tea: [71, 126, 89, 126],
  type: [66, 137, 94, 137],
  book: [62, 133, 98, 133],
  think: [60, 134, 95, 107],
  wave: [55, 137, 130, 88],
  cheer: [32, 91, 128, 91],
  stretch: [38, 70, 122, 70],
};

function Eyes({ face, look }: { face: Face; look: Look }) {
  if (face === "closed" || face === "happy") {
    const bend = face === "happy" ? -8 : 6;
    return <g fill="none" stroke={look.line} strokeWidth="2.6" strokeLinecap="round">
      <path d={`M56 79 q8 ${bend} 15 0`} /><path d={`M89 79 q7 ${bend} 15 0`} />
    </g>;
  }
  if (face === "dizzy") return <g fill="none" stroke={look.line} strokeWidth="2.2" strokeLinecap="round">
    {[64, 96].map((x) => <path key={x} d={`M${x} 78 a2.5 2.5 0 0 1 5 0 a5 5 0 0 1 -10 0 a7 7 0 0 1 13 -4`} />)}
  </g>;
  const looking = face === "focus" ? 2.2 : 0;
  return <g className="pet-eyes">
    {[64, 96].map((x) => <g key={x}>
      <ellipse cx={x} cy="78" rx="8" ry="9.5" fill="#fff" />
      <ellipse cx={x} cy={78.5 + looking} rx="6.6" ry="8.2" fill={look.iris} />
      <path d={`M${x - 6.6} ${77.5 + looking} a6.6 8.2 0 0 1 13.2 0 q-6.6 -3 -13.2 0Z`} fill={look.irisDark} />
      <ellipse cx={x} cy={79 + looking} rx="2.6" ry="3.8" fill={look.irisDark} />
      <circle cx={x - 2.5} cy={74.5 + looking} r="2.3" fill="#fff" />
      <circle cx={x + 2.6} cy={82.5 + looking} r="1.2" fill="#fff" />
      <path d={`M${x - 8.6} 74 Q${x} 64 ${x + 8.6} 74`} fill="none" stroke={look.line} strokeWidth="2.8" strokeLinecap="round" />
    </g>)}
  </g>;
}
function Brows({ face, look }: { face: Face; look: Look }) {
  const d = face === "sad" || face === "worried" || face === "dizzy" ? ["M56 65 l12 -4", "M104 65 l-12 -4"]
    : face === "focus" ? ["M57 62 l11 2.5", "M103 62 l-11 2.5"] : ["M57 63 q6 -3 11 -1", "M103 63 q-6 -3 -11 -1"];
  return <g fill="none" stroke={look.hairShade} strokeWidth="2" strokeLinecap="round">{d.map((x) => <path key={x} d={x} />)}</g>;
}
function Mouth({ face }: { face: Face }) {
  const mouths: Record<Face, ReactNode> = {
    open: <path d="M76 91 q4 3.5 8 0" />,
    focus: <path d="M77 92 h6" />,
    closed: <ellipse cx="80" cy="92" rx="2" ry="2.4" fill="#a94f52" stroke="none" />,
    happy: <path d="M74 89.5 q6 1.5 12 0 q-1 7 -6 7 t-6 -7Z" fill="#c65b5e" />,
    sad: <path d="M75 94 q5 -5 10 0" />,
    worried: <path d="M75 92 q2.5 -3 5 0 t5 0" />,
    dizzy: <path d="M73 92 q2 -3 4 0 t4 0 t4 0" />,
  };
  return mouths[face];
}

function BackHair({ id, look }: { id: PetId; look: Look }) {
  return id === "codex"
    ? <path className="pet-hair" fill={look.hair} stroke={look.line} strokeWidth="1.8" strokeLinejoin="round"
        d="M43 58 C31 88 34 122 24 154 C34 156 40 152 44 146 C45 154 42 160 40 164 C54 163 62 154 66 144 L94 144 C98 154 106 163 120 164 C118 160 115 154 116 146 C120 152 126 156 136 154 C126 122 129 88 117 58Z" />
    : <path className="pet-hair" fill={look.hair} stroke={look.line} strokeWidth="1.8" strokeLinejoin="round"
        d="M43 58 C28 82 40 104 29 124 C22 138 32 152 46 154 C45 151 47 148 50 146 C53 152 59 156 68 154 L92 154 C101 156 107 152 110 146 C113 148 115 151 114 154 C128 152 138 138 131 124 C120 104 132 82 117 58Z" />;
}
function DragonTail({ look }: { look: Look }) {
  return <g className="pet-tail">
    <path d="M94 142 C116 158 140 152 141 132 C141 124 135 121 131 126 C129 140 114 141 100 130Z" fill={look.hair} stroke={look.line} strokeWidth="1.8" strokeLinejoin="round" />
    <path d="M131 127 l-1 -13 l9 7 l9 -5 l-5 12Z" fill={look.trim} stroke={look.line} strokeWidth="1.6" strokeLinejoin="round" />
  </g>;
}
function DragonWings({ look }: { look: Look }) {
  const wing = "M62 116 C46 102 32 100 18 105 C25 109 26 113 25 118 C32 116 36 119 37 125 C44 122 54 124 62 128Z";
  return <g className="pet-wings" fill={look.dressShade} stroke={look.line} strokeWidth="1.6" strokeLinejoin="round">
    <path d={wing} /><path d={wing} transform="translate(160) scale(-1 1)" />
  </g>;
}
function Horns({ look }: { look: Look }) {
  const horn = "M56 40 C49 32 46 23 49 12 C54 21 61 26 68 33Z";
  return <g fill="#dfe6fb" stroke={look.line} strokeWidth="1.8" strokeLinejoin="round">
    {[undefined, "translate(160) scale(-1 1)"].map((transform) => <g key={transform ?? ""} transform={transform}>
      <path d={horn} /><path d="M50.5 24 l5 -2 M53 31 l6 -3" fill="none" stroke={look.trim} strokeWidth="1.5" />
    </g>)}
  </g>;
}
function Flower({ look }: { look: Look }) {
  return <g transform="translate(113 47)" stroke={look.line} strokeWidth="1.2">
    <path d="M6 7 q10 0 12 9 q-10 1 -12 -9Z" fill="#8fae6b" />
    {[0, 72, 144, 216, 288].map((turn) => <ellipse key={turn} cx="0" cy="-7" rx="4.6" ry="6.2" fill="#ffd9a8" transform={`rotate(${turn})`} />)}
    <circle r="3.6" fill={look.trim} />
  </g>;
}
function Body({ id, look }: { id: PetId; look: Look }) {
  return <g stroke={look.line} strokeWidth="1.8" strokeLinejoin="round">
    {[[70, "M63 166 h13 v3 q-7 5 -14 1Z"], [90, "M97 166 h-13 v3 q7 5 14 1Z"]].map(([x, shoe]) => <g key={x} className="pet-leg">
      <path d={`M${x} 150 v17`} stroke={look.line} strokeWidth="12" strokeLinecap="round" />
      <path d={`M${x} 150 v16`} stroke={skin} strokeWidth="8.6" strokeLinecap="round" />
      <path d={String(shoe)} fill={look.trim} />
    </g>)}
    <path d="M67 104 C62 122 54 138 48 153 q8 6 16 1 q8 6 16 1 q8 5 16 -1 q8 5 16 -1 C106 138 98 122 93 104Z" fill={look.dress} />
    <path d="M52 146 q7 5 13 1 q8 5 15 1 q7 4 15 -1 q7 4 13 -1" fill="none" stroke={look.trim} strokeWidth="2" />
    <path d="M74 112 q-2 20 -8 34 M86 112 q2 20 8 34" fill="none" stroke={look.dressShade} strokeWidth="2" />
    <path d="M68 104 q12 9 24 0 l2 7 q-14 9 -28 0Z" fill={look.trim} strokeWidth="1.4" />
    {id === "codex"
      ? <path d="M80 110 l4 5 l-4 5 l-4 -5Z" fill={look.iris} strokeWidth="1.2" />
      : <path d="M80 113 l-9 -4 v9Z M80 113 l9 -4 v9Z" fill={look.hairShade} strokeWidth="1.2" />}
  </g>;
}
function Arm({ from, to, look, className }: { from: [number, number]; to: [number, number]; look: Look; className?: string }) {
  const bend = to[1] < 100 ? 0 : from[0] < 80 ? -5 : 5;
  const sleeve = [from[0] + (to[0] - from[0]) * 0.72, from[1] + (to[1] - from[1]) * 0.72];
  const d = `M${from.join(" ")} Q${(from[0] + sleeve[0]) / 2 + bend} ${(from[1] + sleeve[1]) / 2} ${sleeve.join(" ")}`;
  return <g className={className} fill="none" strokeLinecap="round">
    <path d={`M${sleeve.join(" ")} L${to.join(" ")}`} stroke={look.line} strokeWidth="9.6" />
    <path d={`M${sleeve.join(" ")} L${to.join(" ")}`} stroke={skin} strokeWidth="6.4" />
    <path d={d} stroke={look.line} strokeWidth="13.6" />
    <path d={d} stroke={look.dress} strokeWidth="10.2" />
  </g>;
}
const airborne = new Set<PetPose>(["hover", "high", "fly", "hover_start"]);
/** What Claude 娘 stays up in the air with. */
function Wand({ x, y }: { x: number; y: number }) {
  return <g transform={`translate(${x} ${y})`} stroke="#6d3a2b" strokeLinejoin="round">
    <path d="M-3 8 L10 -20" stroke="#6d3a2b" strokeWidth="4.6" strokeLinecap="round" />
    <path d="M-3 8 L10 -20" stroke="#c98a52" strokeWidth="2" strokeLinecap="round" />
    <path transform="translate(12 -25)" d="M0 -9 L2.6 -2.8 L9 -2.6 L4 1.6 L5.8 8 L0 4.4 L-5.8 8 L-4 1.6 L-9 -2.6 L-2.6 -2.8Z" fill="#ffd166" strokeWidth="1.3" />
  </g>;
}
function Prop({ pose, look }: { pose: PetPose; look: Look }) {
  if (pose === "coding" || pose === "command") return <g className="pet-keys">
    <path d="M50 139 h60 l5 11 h-70Z" fill="#2b3550" stroke="#141a2a" strokeWidth="1.6" strokeLinejoin="round" />
    <path d="M55 142.5 h50 M52 146.5 h56" stroke={pose === "coding" ? "#7fe6cb" : "#f3c67a"} strokeWidth="2" strokeDasharray="4 2.2" />
  </g>;
  if (pose === "play") return <g stroke={look.line} strokeWidth="1.6" strokeLinejoin="round">
    <path d="M70 117 h20 v9 q0 9 -10 9 t-10 -9Z" fill="#fffaf0" /><path d="M71 121 h18" stroke="#b9773f" strokeWidth="3" />
    <path className="pet-steam" d="M76 111 q-3 -4 0 -7 M84 111 q-3 -4 0 -7" fill="none" stroke="#c4cbdc" strokeWidth="2" strokeLinecap="round" />
  </g>;
  if (pose === "reading") return <g stroke={look.line} strokeWidth="1.6" strokeLinejoin="round">
    <path d="M80 126 q-13 -6 -26 -1 v20 q13 -5 26 1 q13 -6 26 -1 v-20 q-13 -5 -26 1Z" fill={look.trim} />
    <path d="M80 129 q-11 -5 -22 -2 v14 q11 -3 22 2 q11 -5 22 -2 v-14 q-11 -3 -22 2Z M80 129 v14" fill="#fffaf0" />
  </g>;
  return null;
}
/** Small signs beside the head that keep each state readable at desktop size. */
function Sign({ pose }: { pose: PetPose }) {
  const text = (value: string, fill: string) =>
    <text className="pet-sign" x="138" y="46" fontSize="30" fontWeight="800" textAnchor="middle" fill={fill} stroke="#fff" strokeWidth="5" paintOrder="stroke" strokeLinejoin="round">{value}</text>;
  // She holds this one up.
  if (pose === "waiting_approval" || pose === "waiting_user") return <g className="pet-sign">
    <path d="M131 92 V44" stroke="#8a5a34" strokeWidth="4" strokeLinecap="round" />
    <rect x="110" y="8" width="44" height="37" rx="6" fill="#fff7e2" stroke="#8a5a34" strokeWidth="2.4" />
    <text x="132" y="36" fontSize="27" fontWeight="800" textAnchor="middle" fill="#d98a1f">{pose === "waiting_user" ? "?" : "!"}</text>
  </g>;
  if (pose === "failed") return text("?", "#d8433f");
  if (pose === "thinking") return <g className="pet-dots" fill="#fff" stroke="#5a6580" strokeWidth="1.6">
    <circle cx="124" cy="46" r="3" /><circle cx="133" cy="37" r="4.5" /><circle cx="145" cy="25" r="6.5" /></g>;
  if (pose === "sleep") return <g className="pet-zzz" fill="none" stroke="#7d8fc4" strokeWidth="3" strokeLinejoin="round" strokeLinecap="round">
    <path d="M124 44 h9 l-9 10 h9" /><path d="M137 24 h12 l-12 13 h12" /></g>;
  if (["done", "reset", "dizzy", "high_five", "hover_start"].includes(pose)) return <g className="pet-sparks" fill="#ffd166" stroke="#c98d1d" strokeWidth="1">
    {["translate(20 40)", "translate(143 34) scale(1.25)", "translate(134 66) scale(.7)"].map((transform) =>
      <path key={transform} transform={transform} d="M0 -9 L2.4 -2.4 L9 0 L2.4 2.4 L0 9 L-2.4 2.4 L-9 0 L-2.4 -2.400Z" />)}</g>;
  if (pose === "petted") return <path className="pet-sign" d="M138 46 c-12 -9 -11 -18 -5 -19 q4 0 5 5 q1 -5 5 -5 c6 1 7 10 -5 19Z" fill="#f2798f" stroke="#fff" strokeWidth="2" />;
  if (pose === "tired" || pose === "command" || pose === "dragged" || pose === "scared") return <path d="M122 50 q8 10 1 14 q-8 -2 -1 -14Z" fill="#9ad4f5" stroke="#4a86b0" strokeWidth="1.4" />;
  return null;
}

export function PetFigure({ id, pose, facing }: { id: PetId; pose: PetPose; facing?: "left" | "right" }) {
  const look = looks[id], { face, arms } = poses[pose];
  const [lx, ly, rx, ry] = hands[arms];
  const drooping = pose === "failed" || pose === "tired" || pose === "sleep";
  // Drawn with the tail on the right, which should trail behind.
  const mirrored = (pose === "walk" || pose === "fly") && facing === "right";
  return <svg className={`pet-figure pose-${pose} ${mirrored ? "mirrored" : ""}`} viewBox="0 3 160 180" aria-hidden="true"
    style={{ "--tilt": drooping ? "5deg" : pose === "thinking" ? "-4deg" : "0deg" } as CSSProperties}>
    <ellipse className="pet-shade" cx="80" cy="172" rx="34" ry="5" fill="#0b1020" opacity=".22" />
    <g className="pet-body">
      <BackHair id={id} look={look} />
      {id === "codex" && <><DragonWings look={look} /><DragonTail look={look} /></>}
      <Body id={id} look={look} />
      {ly > 100 && <Arm from={[67, 113]} to={[lx, ly]} look={look} />}
      <Prop pose={pose} look={look} />
      {id === "claude" && airborne.has(pose) && <Wand x={rx} y={ry} />}
      {arms === "type" && [lx, rx].map((x) => <circle key={x} className="pet-hand" cx={x} cy={ly + 2} r="4" fill={skin} stroke={look.line} strokeWidth="1.5" />)}
      {ry > 100 && arms !== "think" && <Arm from={[93, 113]} to={[rx, ry]} look={look} />}
      <g className="pet-head">
        <ellipse cx="80" cy="70" rx="37.5" ry="34" fill={skin} stroke={look.line} strokeWidth="1.8" />
        <ellipse cx="55" cy="89" rx="5.5" ry="3" fill="#ff9d94" opacity=".6" />
        <ellipse cx="105" cy="89" rx="5.5" ry="3" fill="#ff9d94" opacity=".6" />
        <Eyes face={face} look={look} />
        <g fill="none" stroke={look.line} strokeWidth="1.9" strokeLinecap="round"><Mouth face={face} /></g>
        {id === "codex" && <Horns look={look} />}
        <path fill={look.hair} stroke={look.line} strokeWidth="1.8" strokeLinejoin="round"
          d={id === "codex"
            ? "M41 98 C34 74 34 26 80 25 C126 26 126 74 119 98 C113 90 112 76 110 62 C106 60 103 55 101 49 C100 58 96 64 90 68 C90 60 87 54 83 49 C80 59 72 66 61 67 C64 61 64 56 62 51 C58 60 53 62 50 63 C48 77 47 90 41 98Z"
            : "M41 96 C33 70 36 26 80 25 C124 26 127 70 119 96 C112 88 111 76 109 64 C98 62 88 55 82 44 C78 56 66 64 51 65 C49 77 48 88 41 96Z"} />
        <path d="M54 40 q12 -9 27 -8" fill="none" stroke={look.hairLight} strokeWidth="4" strokeLinecap="round" opacity=".85" />
        <Brows face={face} look={look} />
        {id === "claude" && <Flower look={look} />}
        {id === "codex" && <path d="M80 25 q-3 -9 5 -12 q-1 6 4 10" fill={look.hair} stroke={look.line} strokeWidth="1.6" strokeLinejoin="round" />}
        {face === "sad" && <path d="M58 90 q-4 7 0 8 q4 -1 0 -8Z" fill="#8fd0f5" stroke="#4a86b0" strokeWidth="1" />}
      </g>
      {ly <= 100 && <Arm className="pet-raise-left" from={[66, 114]} to={[lx, ly]} look={look} />}
      {(ry <= 100 || arms === "think") && <Arm className="pet-raise-right" from={[94, 114]} to={[rx, ry]} look={look} />}
    </g>
    <Sign pose={pose} />
  </svg>;
}
