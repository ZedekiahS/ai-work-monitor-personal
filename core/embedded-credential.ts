// Shared with session HTML redaction. Each expression recognizes an entire provider token.
export const providerTokenPatterns = [
  /\bsk-[A-Za-z0-9_-]{16,}/g,
  /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/g,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bAIza[0-9A-Za-z_-]{30,}/g,
];

// Match the end of a field name, so camelCase and vendor-prefixed names work
// without backtracking through long strings in minified files.
const field = /(?:api[_-]?key|token|secret|password|passwd|credentials?|private[_-]?key|\bpwd)["']?\s*[:=](?!=|>)\s*/gi;
const bearer = /\bBearer[ \t]+([A-Za-z0-9._~+/-]{12,}=*)/gi;
const privateKey = /-----BEGIN [A-Z ]*PRIVATE KEY-----[ \t]*(?:\r?\n|(?:\\r)?\\n)[ \t]*[A-Za-z0-9+/=]{16}/;
const jwt = /(?<![A-Za-z0-9_-])eyJ[A-Za-z0-9_-]{8,256}\.[A-Za-z0-9_-]{8,4096}\.[A-Za-z0-9_-]{8}/;

function placeholder(value: string) {
  return /^(?:\$\{(?:env:)?[a-z_][\w.]*\}|\$[\w:]+|%\w+%|\$?\{\{\s*[\w.-]+\s*\}\}|<[^>]+>|\*+|\.{2,}|x{3,}|\[redacted\])$/i.test(value) ||
    /^(?:null|none|true|false|undefined|redacted|change[-_ ]?me|replace[-_ ]?me|your[-_ ](?:[a-z0-9]+[-_ ])*(?:key|token|secret|password)(?:[-_ ]here)?)$/i.test(value);
}

// Read only a bounded prefix of the scalar, including skipped escapes inside quotes.
function scalar(source: string) {
  const yamlBlock = /^[|>][+-]?[1-9]?[ \t]*(?:#[^\r\n]*)?\r?\n[ \t]+([^\r\n]+)/.exec(source);
  if (yamlBlock) return { value: yamlBlock[1].trim(), quoted: true };
  const quote = source[0];
  if (quote === '"' || quote === "'" || quote === "\x60") {
    if (quote !== "\x60" && source.startsWith(quote.repeat(3))) {
      const end = source.indexOf(quote.repeat(3), 3);
      return { value: source.slice(3, end < 0 ? undefined : end).trim(), quoted: true };
    }
    let end = 1;
    for (; end < source.length; end++) {
      if (source[end] === quote || source[end] === "\n" || source[end] === "\r") break;
      if (source[end] === "\\") end++;
    }
    return { value: source.slice(1, end).trim(), quoted: true };
  }
  const raw = /^(?:\$?\{\{[^}\r\n]*\}\}|\$\{[^}\r\n]*\}|[^\s"'\x60,;)}\]]+)/.exec(source);
  return { value: raw?.[0] ?? "", quoted: false };
}

/** Checks for recognizable literal credentials; returns no excerpt or secret value. */
export function hasEmbeddedCredential(text: string, filename = "") {
  const script = /\.(?:[cm]?[jt]sx?|pyw?)$/i.test(filename);
  for (const pattern of providerTokenPatterns) {
    for (const match of text.matchAll(pattern)) {
      // Documentation often illustrates the shape of a token with all x's.
      if (!/^(?:sk-(?:ant-)?|gh[pousr]_|github_pat_|xox[abprs]-|AKIA|AIza)x+$/i.test(match[0])) return true;
    }
  }
  if (privateKey.test(text) || jwt.test(text)) return true;
  for (const match of text.matchAll(bearer)) {
    if (!placeholder(match[1])) return true;
  }
  for (const match of text.matchAll(field)) {
    // A prefix is enough to distinguish a literal from a variable reference.
    const source = text.slice(match.index + match[0].length, match.index + match[0].length + 512);
    const { value, quoted } = scalar(source);
    if (!value || placeholder(value)) continue;
    const query = /[?&][\w.-]*$/.test(text.slice(Math.max(0, match.index - 128), match.index));
    if (query) {
      if (script && /^["']\s*\+\s*[a-z_$(]/i.test(source)) continue;
      return true;
    }
    if (script && !quoted && /^[a-z_$][\w$.]*$/i.test(value)) continue;
    // Source generators may concatenate a quote delimiter or a punctuation prefix
    // with a variable, e.g. ' token="' + value or token = '/' + segment.
    if (script && /^(?:"'|'"|(["'])[^\w"'\r\n]{1,8}\1)\s*\+\s*[a-z_$(]/i.test(source)) continue;
    if (!quoted && (/^(?:[#<\[|>]|\{(?!\{)|\$\()/.test(value) ||
        /^[a-z_$][\w$.]*(?:\(|\[)/i.test(value) ||
        /^(?:process|os|env|config|settings|options|args|input|params|auth|self|this)\.[a-z_$][\w$.]*$/i.test(value) ||
        /^(?:string|str|bytes|number|boolean|object|self|this|await|new|key|api_?key|(?:access_?)?token|password|(?:client_?)?secret)$/i.test(value))) continue;
    return true;
  }
  return false;
}
