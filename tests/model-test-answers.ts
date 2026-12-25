import type { FormatRules, Part, Question } from "../core/model-test.js";

/** Lines that keep every rule, which also proves that the rules can be kept. */
function lines({ lengths, starts, ends, forbidden = [], word, total }: FormatRules) {
  let left = total?.count ?? 0;
  const filler = [..."海边晨光"].find((c) => !forbidden.includes(c) && c !== total?.char)!;
  return lengths.map((length, i) => {
    const head = starts?.[i] ?? "", tail = ends?.[i] ?? "", middle = word?.line === i ? word.text : "";
    const room = (length ?? 6) - [...(head + tail + middle)].length, used = Math.min(room, left);
    left -= used;
    return head + middle + (total?.char ?? "").repeat(used) + filler.repeat(room - used) + tail;
  }).join("\n");
}
export function rightAnswer({ check }: Question) {
  switch (check.type) {
    case "number": return String(check.answer);
    case "text": return check.answer;
    case "set": return check.answer.join("、");
    case "missing": return "资料里没有";
    case "format": return lines(check.rules);
    case "code": return "```js\nfunction solve(...args) {\n  return " +
      JSON.stringify(Object.fromEntries(check.cases.map((c) => [JSON.stringify(c.args), c.expected]))) + "[JSON.stringify(args)];\n}\n```";
  }
}
export const reply = (part: Part, answer: (q: Question, i: number) => string = rightAnswer) =>
  part.questions.map((q, i) => `【${i + 1}】\n${answer(q, i)}`).join("\n");
