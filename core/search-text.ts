// Text handling shared by the full-text index and its result excerpts.
// SQLite's unicode61 tokenizer keeps a run of Chinese characters as one token,
// and the trigram tokenizer cannot find two-character words. Indexing every CJK
// character as its own token and querying them as a phrase finds words of any length.
import { injected } from "./session-export.js";

const cjk = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu;
const wordCharacter = "(?![\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}\\p{Script=Hangul}])[\\p{L}\\p{N}]";
const maxTerms = 8;

/** One keyword: tokens which must follow each other in the text. */
export type Term = string[];
export type Part = { text: string; hit?: true };

export const indexText = (text: string) => text.normalize("NFKC").replace(cjk, " $& ");

/** What the user or the assistant said, without the context blocks tools inject. */
export function spokenText(text: unknown) {
  if (typeof text !== "string") return "";
  const visible = text.replace(/<system-reminder\b[^>]*>[\s\S]*?(?:<\/system-reminder>|$)/gi, "").trim();
  return injected(visible) ? "" : visible;
}

/** Keywords are separated by spaces; double quotes keep a phrase together. */
export function searchTerms(query: string): Term[] {
  const words = [...query.normalize("NFKC").matchAll(/"([^"]+)"|[^\s"]+/g)].map((m) => m[1] ?? m[0]);
  return words
    .map((word) => indexText(word).split(/[^\p{L}\p{N}\p{M}]+/u).filter(Boolean))
    .filter((tokens) => tokens.length)
    .slice(0, maxTerms);
}

const single = (token: string) => token.replace(cjk, "") === "";
/** FTS5 expression for one term. The last word may be unfinished, so it matches as a prefix. */
export const ftsTerm = (term: Term) => `"${term.join(" ")}"${single(term.at(-1)!) ? "" : "*"}`;

function pattern(terms: Term[]) {
  const body = terms.map((term) =>
    // A word matches from its start only, as in the index. A CJK character before it is a boundary.
    (single(term[0]) ? "" : `(?<!${wordCharacter})`) + term.map((token, i) => {
      // Two words need something between them; a CJK character may touch its neighbour.
      const gap = i === 0 ? "" : single(token) || single(term[i - 1]) ? "[^\\p{L}\\p{N}]*" : "[^\\p{L}\\p{N}]+";
      return gap + token;
    }).join(""),
  );
  return new RegExp(body.join("|"), "giu");
}

export function highlight(text: string, terms: Term[]): Part[] {
  const parts: Part[] = [];
  let end = 0;
  for (const m of text.matchAll(pattern(terms))) {
    if (m.index > end) parts.push({ text: text.slice(end, m.index) });
    parts.push({ text: m[0], hit: true });
    end = m.index + m[0].length;
  }
  if (end < text.length) parts.push({ text: text.slice(end) });
  return parts;
}

/** A short one-line passage around the first match. */
export function excerpt(text: string, terms: Term[], before = 40, length = 200): Part[] {
  const first = text.search(pattern(terms));
  const start = Math.max(0, first - before);
  const passage = text.slice(start, start + length).replace(/\s+/g, " ").trim();
  return highlight((start ? "…" : "") + passage + (start + length < text.length ? "…" : ""), terms);
}
