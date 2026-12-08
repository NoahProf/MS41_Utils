// Calculated fields: a small, safe expression language (no eval).
//
//   [AFR (wideband)] / 14.7          channels in [brackets], by full or friendly name
//   ([RPM] * [Load]) / 1000
//   if([TPS] > 70, [AFR (wideband)], NaN)
//
// Operators: + - * / ^, comparisons < > <= >= == != (give 1 or 0), and / or / not (also && || !), parentheses.
// time = seconds since log start.
// Functions: abs min max sqrt round floor ceil log exp if(cond, a, b) prev([ch]) delta([ch]).

export type Getter = (name: string) => number[] | null;
export type Compiled = (i: number) => number;

type Tok = { t: "num"; v: number } | { t: "ch"; v: string } | { t: "id"; v: string } | { t: "op"; v: string };

function lex(src: string): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (/\s/.test(c)) { i++; continue; }
    if (c === "[") {
      const j = src.indexOf("]", i);
      if (j < 0) throw new Error("Missing ] after " + src.slice(i, i + 20));
      out.push({ t: "ch", v: src.slice(i + 1, j).trim() });
      i = j + 1;
      continue;
    }
    const num = /^(\d+\.?\d*|\.\d+)(e[+-]?\d+)?/i.exec(src.slice(i));
    if (num) { out.push({ t: "num", v: parseFloat(num[0]) }); i += num[0].length; continue; }
    const id = /^[a-z_][a-z0-9_]*/i.exec(src.slice(i));
    if (id) { out.push({ t: "id", v: id[0] }); i += id[0].length; continue; }
    const op = /^(<=|>=|==|!=|&&|\|\||[-+*/^(),<>!])/.exec(src.slice(i));
    if (op) { out.push({ t: "op", v: op[0] }); i += op[0].length; continue; }
    throw new Error(`Unexpected "${c}"`);
  }
  return out;
}

const FN1: Record<string, (a: number) => number> = { abs: Math.abs, sqrt: Math.sqrt, round: Math.round, floor: Math.floor, ceil: Math.ceil, log: Math.log, exp: Math.exp };
const BIN: Record<string, (a: number, b: number) => number> = {
  "+": (a, b) => a + b, "-": (a, b) => a - b, "*": (a, b) => a * b, "/": (a, b) => a / b, "^": (a, b) => Math.pow(a, b),
  "<": (a, b) => +(a < b), ">": (a, b) => +(a > b), "<=": (a, b) => +(a <= b), ">=": (a, b) => +(a >= b), "==": (a, b) => +(a === b), "!=": (a, b) => +(a !== b),
};

/** Compile `src`; channel names are resolved with `get`. Throws a readable Error on problems. */
export function compile(src: string, get: Getter): Compiled {
  const toks = lex(src);
  let p = 0;
  const peek = () => toks[p];
  const isOp = (v: string) => peek()?.t === "op" && peek().v === v;
  const expect = (v: string) => { if (!isOp(v)) throw new Error(`Expected "${v}"`); p++; };
  const channel = (): number[] => {
    const tk = toks[p++];
    if (tk?.t !== "ch") throw new Error("Expected a [channel]");
    const d = get(tk.v);
    if (!d) throw new Error(`Unknown channel [${tk.v}]`);
    return d;
  };

  const primary = (): Compiled => {
    const tk = peek();
    if (!tk) throw new Error("Unexpected end");
    if (tk.t === "num") { p++; const v = tk.v; return () => v; }
    if (tk.t === "ch") { const d = channel(); return (i) => d[i]; }
    if (tk.t === "op" && tk.v === "(") { p++; const e = expr(); expect(")"); return e; }
    if (tk.t === "op" && tk.v === "-") { p++; const e = power(); return (i) => -e(i); }
    if (tk.t === "id") {
      p++;
      const name = tk.v.toLowerCase();
      if (name === "nan") return () => NaN;
      if (name === "pi") return () => Math.PI;
      if (name === "time") { const d = get("Time"); if (!d) throw new Error("time is not available here"); return (i) => d[i]; }
      expect("(");
      if (name === "prev" || name === "delta") {
        const d = channel(); expect(")");
        return name === "prev" ? (i) => (i > 0 ? d[i - 1] : NaN) : (i) => (i > 0 ? d[i] - d[i - 1] : NaN);
      }
      const args: Compiled[] = [expr()];
      while (isOp(",")) { p++; args.push(expr()); }
      expect(")");
      if (FN1[name]) { if (args.length !== 1) throw new Error(`${name}() takes 1 value`); const f = FN1[name], a = args[0]; return (i) => f(a(i)); }
      if (name === "min" || name === "max") { const f = Math[name]; return (i) => f(...args.map((a) => a(i))); }
      if (name === "if") {
        if (args.length !== 3) throw new Error("if(condition, then, else) takes 3 values");
        const [c, a, b] = args;
        return (i) => (c(i) ? a(i) : b(i));
      }
      throw new Error(`Unknown function ${tk.v}()`);
    }
    throw new Error(`Unexpected "${tk.v}"`);
  };
  const power = (): Compiled => {
    const a = primary();
    if (isOp("^")) { p++; const b = power(); return (i) => Math.pow(a(i), b(i)); }
    return a;
  };
  const level = (next: () => Compiled, ops: string[]) => (): Compiled => {
    let a = next();
    while (peek()?.t === "op" && ops.includes(String(peek().v))) {
      const f = BIN[(toks[p++] as { v: string }).v], l = a, r = next();
      a = (i) => f(l(i), r(i));
    }
    return a;
  };
  const term = level(power, ["*", "/"]);
  const sum = level(term, ["+", "-"]);
  const cmp = level(sum, ["<", ">", "<=", ">=", "==", "!="]);
  const isWord = (w: string, sym: string) => (peek()?.t === "id" && String(peek().v).toLowerCase() === w) || isOp(sym);
  const not = (): Compiled => {
    if (isWord("not", "!")) { p++; const a = not(); return (i) => +!a(i); }
    return cmp();
  };
  const and = (): Compiled => {
    let a = not();
    while (isWord("and", "&&")) { p++; const l = a, r = not(); a = (i) => +(!!l(i) && !!r(i)); }
    return a;
  };
  const expr = (): Compiled => {
    let a = and();
    while (isWord("or", "||")) { p++; const l = a, r = and(); a = (i) => +(!!l(i) || !!r(i)); }
    return a;
  };

  if (!toks.length) throw new Error("Empty formula");
  const e = expr();
  if (p < toks.length) throw new Error(`Unexpected "${(toks[p] as { v: unknown }).v}"`);
  return e;
}

/** Channel names used in `src` (for dependency checks). */
export function refs(src: string): string[] {
  return [...src.matchAll(/\[([^\]]+)\]/g)].map((m) => m[1].trim());
}
