// Tolerant XML parser for RomRaider definition files (they contain stray text, DTD entities like &deg;).

export interface XNode {
  tag: string;
  attrs: Record<string, string>;
  children: XNode[];
  text: string;
}

const ENT: Record<string, string> = { deg: "°", micro: "µ", quot: '"', amp: "&", lt: "<", gt: ">", apos: "'", NL: "\n" };

export const decodeEntities = (s: string): string =>
  s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e: string) =>
    e[0] === "#"
      ? String.fromCodePoint(e[1].toLowerCase() === "x" ? parseInt(e.slice(2), 16) : +e.slice(1))
      : ENT[e] ?? m,
  );

export function parseXml(src: string): XNode {
  src = src.replace(/^﻿/, "").replace(/<!--[\s\S]*?-->/g, "");
  const root: XNode = { tag: "#root", attrs: {}, children: [], text: "" };
  const stack: XNode[] = [root];
  const re =
    /<(\/?)([A-Za-z_][\w.-]*)((?:\s+[\w:.-]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>|<\?[\s\S]*?\?>|<!DOCTYPE[\s\S]*?\]>|<!\[CDATA\[[\s\S]*?\]\]>|<![^>]*>/g;
  let m: RegExpExecArray | null;
  let last = 0;
  while ((m = re.exec(src))) {
    stack[stack.length - 1].text += src.slice(last, m.index);
    last = re.lastIndex;
    if (!m[2]) continue;
    const [, close, tag, attrStr, selfClose] = m;
    if (close) {
      for (let i = stack.length - 1; i > 0; i--)
        if (stack[i].tag === tag) {
          stack.length = i;
          break;
        }
      continue;
    }
    const attrs: Record<string, string> = {};
    attrStr.replace(/([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g, (_s, k: string, a?: string, b?: string) => {
      attrs[k] = decodeEntities(a ?? b ?? "");
      return "";
    });
    const node: XNode = { tag, attrs, children: [], text: "" };
    stack[stack.length - 1].children.push(node);
    if (!selfClose) stack.push(node);
  }
  return root;
}

export function walk(n: XNode, tag: string, out: XNode[] = []): XNode[] {
  for (const c of n.children) {
    if (c.tag === tag) out.push(c);
    else walk(c, tag, out);
  }
  return out;
}
