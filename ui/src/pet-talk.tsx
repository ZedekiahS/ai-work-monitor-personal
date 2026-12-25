import { useEffect, useRef, useState, type CSSProperties } from "react";
import type { PetId } from "../../core/pet";
import { useResource } from "./api";
import { desktopBridge, type PetTalkPlace } from "./desktop";
import { Chatter, type Company, type PetReport, type Speech } from "./pet-chatter";

const channelName = "aiwm-pets";
/** For a pet's window: tells the bubble how the pet is and what is being done to it. */
export function usePetReport(report: PetReport | null) {
  const channel = useRef<BroadcastChannel | null>(null);
  useEffect(() => {
    channel.current = new BroadcastChannel(channelName);
    return () => channel.current?.close();
  }, []);
  // Every drawing counts as a sign of life, hence no dependencies.
  useEffect(() => { if (report) channel.current?.postMessage(report); });
}

/** The width of the bubble's window, as in desktop/pet.cjs. */
const talkWidth = 250;
/** The bubble itself, without knowing who decides on the words. */
export function PetBubble({ id, text, place }: { id: PetId; text: string; place: PetTalkPlace }) {
  return <div className={`talk-bubble talk-${id} ${place.below ? "below" : ""}`} style={{ "--tail": `${place.tail}px`, "--lean": place.tail / talkWidth } as CSSProperties}>
    <p>{text}</p>
  </div>;
}

/** One window for both pets: they take turns, so there is only ever one bubble. */
export function PetTalkWindow() {
  const [speech, setSpeech] = useState<Speech | null>(null);
  const [place, setPlace] = useState<PetTalkPlace>({ below: false, tail: 0 });
  const today = useResource<Record<PetId, number>>("/api/pet/today", useEvery(10 * 60_000));
  const chatter = useRef<Chatter>(null);
  chatter.current ??= new Chatter();
  chatter.current.today = today.data;
  useEffect(() => {
    document.documentElement.classList.add("pet-mode");
    document.body.classList.add("pet-mode");
    document.title = "AI 桌宠 · 对话";
    let company: Company = { talk: "off", codex: false, claude: false };
    const bridge = desktopBridge(), brain = chatter.current!;
    bridge?.pet?.("state").then((state) => { company = state; }).catch(() => {});
    const unsubscribe = [
      bridge?.onPetState?.((state) => { company = state; }),
      bridge?.onPetTalk?.(setPlace),
    ];
    const channel = new BroadcastChannel(channelName);
    channel.onmessage = ({ data }: MessageEvent<PetReport>) => brain.hear(data, Date.now(), company);
    const timer = setInterval(() => setSpeech(brain.tick(Date.now(), company)), 300);
    return () => {
      clearInterval(timer);
      channel.close();
      for (const stop of unsubscribe) stop?.();
    };
  }, []);
  useEffect(() => {
    // Close to the head, but clear of the words that show a pet's state.
    const gap = speech ? (speech.plain ? 45 : 18) - speech.lift : 0;
    void (speech ? desktopBridge()?.pet?.("say", { id: speech.id, gap }) : desktopBridge()?.pet?.("hush"))?.catch(() => {});
  }, [speech]);
  return speech && <PetBubble key={speech.until} id={speech.id} text={speech.text} place={place} />;
}
function useEvery(ms: number) {
  const [count, setCount] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => setCount((n) => n + 1), ms);
    return () => clearInterval(timer);
  }, [ms]);
  return count;
}
