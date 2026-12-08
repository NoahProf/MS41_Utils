//! Conversion formulas from RomRaider definitions (`expr="(x-128)*0.375"`).
//!
//! The desktop app evaluates them as JavaScript; this is a small, safe evaluator with the
//! same operators so the headless logger produces identical numbers:
//! `+ - * / %`, `**` and `^` (power, as in RomRaider's JEP parser), unary `- + !`,
//! comparisons, `&& ||`, bit operations `& | << >>`, `c ? a : b`, parentheses,
//! and functions `abs sqrt exp log pow min max round floor ceil sin cos tan` (optionally as `Math.abs`).

#[derive(Debug, Clone)]
enum Node {
    Num(f64),
    X,
    Un(char, Box<Node>),
    Bin(&'static str, Box<Node>, Box<Node>),
    Cond(Box<Node>, Box<Node>, Box<Node>),
    Call(String, Vec<Node>),
}

#[derive(Debug, Clone)]
pub struct Expr(Node);

#[derive(Debug, Clone, PartialEq)]
enum Tok {
    Num(f64),
    Id(String),
    Op(&'static str),
}

// longest first, so "**" wins over "*", "<=" over "<" etc.
const OPS: [&str; 25] = [
    "**", "<=", ">=", "==", "!=", "&&", "||", "<<", ">>", "+", "-", "*", "/", "%", "^", "(", ")", ",", "<", ">", "!", "?", ":", "&", "|",
];

fn lex(s: &str) -> Result<Vec<Tok>, String> {
    let b = s.as_bytes();
    let mut i = 0;
    let mut out = vec![];
    while i < b.len() {
        let c = b[i];
        if c.is_ascii_whitespace() {
            i += 1;
            continue;
        }
        if c.is_ascii_digit() || (c == b'.' && b.get(i + 1).is_some_and(|d| d.is_ascii_digit())) {
            let j0 = i;
            if c == b'0' && matches!(b.get(i + 1), Some(b'x' | b'X')) {
                i += 2;
                while i < b.len() && b[i].is_ascii_hexdigit() {
                    i += 1;
                }
                let v = i64::from_str_radix(&s[j0 + 2..i], 16).map_err(|_| format!("Bad hex number in {s}"))?;
                out.push(Tok::Num(v as f64));
                continue;
            }
            while i < b.len() && (b[i].is_ascii_digit() || b[i] == b'.') {
                i += 1;
            }
            if i < b.len() && (b[i] == b'e' || b[i] == b'E') {
                let mut k = i + 1;
                if k < b.len() && (b[k] == b'+' || b[k] == b'-') {
                    k += 1;
                }
                if k < b.len() && b[k].is_ascii_digit() {
                    i = k;
                    while i < b.len() && b[i].is_ascii_digit() {
                        i += 1;
                    }
                }
            }
            let v: f64 = s[j0..i].parse().map_err(|_| format!("Bad number \"{}\" in {s}", &s[j0..i]))?;
            out.push(Tok::Num(v));
            continue;
        }
        if c.is_ascii_alphabetic() || c == b'_' {
            let j0 = i;
            while i < b.len() && (b[i].is_ascii_alphanumeric() || b[i] == b'_' || b[i] == b'.') {
                i += 1;
            }
            out.push(Tok::Id(s[j0..i].to_string()));
            continue;
        }
        match OPS.iter().find(|op| s[i..].starts_with(**op)) {
            Some(op) => {
                out.push(Tok::Op(op));
                i += op.len();
            }
            None => return Err(format!("Unexpected \"{}\" in {s}", c as char)),
        }
    }
    Ok(out)
}

struct P {
    t: Vec<Tok>,
    i: usize,
}

impl P {
    fn peek_op(&self) -> Option<&'static str> {
        match self.t.get(self.i) {
            Some(Tok::Op(o)) => Some(o),
            _ => None,
        }
    }
    fn eat(&mut self, op: &str) -> bool {
        if self.peek_op() == Some(op) {
            self.i += 1;
            true
        } else {
            false
        }
    }
    fn expect(&mut self, op: &str) -> Result<(), String> {
        if self.eat(op) {
            Ok(())
        } else {
            Err(format!("Expected \"{op}\""))
        }
    }

    fn cond(&mut self) -> Result<Node, String> {
        let c = self.bin(0)?;
        if self.eat("?") {
            let a = self.cond()?;
            self.expect(":")?;
            let b = self.cond()?;
            return Ok(Node::Cond(Box::new(c), Box::new(a), Box::new(b)));
        }
        Ok(c)
    }

    fn bin(&mut self, level: usize) -> Result<Node, String> {
        const LEVELS: [&[&str]; 8] = [&["||"], &["&&"], &["|"], &["&"], &["==", "!="], &["<", ">", "<=", ">="], &["<<", ">>"], &["+", "-"]];
        if level == LEVELS.len() {
            return self.mul();
        }
        let mut l = self.bin(level + 1)?;
        while let Some(op) = self.peek_op().filter(|o| LEVELS[level].contains(o)) {
            self.i += 1;
            let r = self.bin(level + 1)?;
            l = Node::Bin(op, Box::new(l), Box::new(r));
        }
        Ok(l)
    }

    fn mul(&mut self) -> Result<Node, String> {
        let mut l = self.unary()?;
        while let Some(op) = self.peek_op().filter(|o| ["*", "/", "%"].contains(o)) {
            self.i += 1;
            let r = self.unary()?;
            l = Node::Bin(op, Box::new(l), Box::new(r));
        }
        Ok(l)
    }

    fn unary(&mut self) -> Result<Node, String> {
        for op in ["-", "+", "!"] {
            if self.eat(op) {
                let a = self.unary()?;
                return Ok(Node::Un(op.chars().next().unwrap(), Box::new(a)));
            }
        }
        self.pow()
    }

    fn pow(&mut self) -> Result<Node, String> {
        let base = self.primary()?;
        if self.eat("**") || self.eat("^") {
            let e = self.unary()?; // right-associative
            return Ok(Node::Bin("**", Box::new(base), Box::new(e)));
        }
        Ok(base)
    }

    fn primary(&mut self) -> Result<Node, String> {
        match self.t.get(self.i).cloned() {
            Some(Tok::Num(v)) => {
                self.i += 1;
                Ok(Node::Num(v))
            }
            Some(Tok::Op("(")) => {
                self.i += 1;
                let e = self.cond()?;
                self.expect(")")?;
                Ok(e)
            }
            Some(Tok::Id(id)) => {
                self.i += 1;
                let name = id.strip_prefix("Math.").unwrap_or(&id).to_string();
                if self.eat("(") {
                    let mut args = vec![];
                    if !self.eat(")") {
                        loop {
                            args.push(self.cond()?);
                            if self.eat(")") {
                                break;
                            }
                            self.expect(",")?;
                        }
                    }
                    let n = args.len();
                    let ok = match name.as_str() {
                        "abs" | "sqrt" | "exp" | "log" | "round" | "floor" | "ceil" | "sin" | "cos" | "tan" => n == 1,
                        "pow" => n == 2,
                        "min" | "max" => n >= 1,
                        // RomRaider/JEP: BitWise(mask, x, op) (op 1 AND, 2 OR, 3 XOR), if(cond, a, b)
                        "BitWise" | "if" => n == 3,
                        _ => return Err(format!("Unknown function {name}()")),
                    };
                    if !ok {
                        return Err(format!("Wrong number of arguments for {name}()"));
                    }
                    return Ok(Node::Call(name, args));
                }
                match name.as_str() {
                    "x" | "X" => Ok(Node::X),
                    "PI" => Ok(Node::Num(std::f64::consts::PI)),
                    "E" => Ok(Node::Num(std::f64::consts::E)),
                    "NaN" => Ok(Node::Num(f64::NAN)),
                    "Infinity" => Ok(Node::Num(f64::INFINITY)),
                    _ => Err(format!("Unknown name \"{id}\"")),
                }
            }
            Some(t) => Err(format!("Unexpected {t:?}")),
            None => Err("Unexpected end of formula".into()),
        }
    }
}

/// JS ToInt32 for bit operations.
fn i32of(v: f64) -> i32 {
    if !v.is_finite() {
        return 0;
    }
    (v.trunc() as i64 & 0xFFFF_FFFF) as u32 as i32
}

/// JS Math.round: halves round up (towards +∞).
fn js_round(v: f64) -> f64 {
    (v + 0.5).floor()
}

fn ev(n: &Node, x: f64) -> f64 {
    let b = |v: bool| if v { 1.0 } else { 0.0 };
    match n {
        Node::Num(v) => *v,
        Node::X => x,
        Node::Un(op, a) => {
            let a = ev(a, x);
            match op {
                '-' => -a,
                '!' => b(a == 0.0 || a.is_nan()),
                _ => a,
            }
        }
        Node::Bin(op, l, r) => {
            let (l, r) = (ev(l, x), ev(r, x));
            match *op {
                "+" => l + r,
                "-" => l - r,
                "*" => l * r,
                "/" => l / r,
                "%" => l % r,
                "**" => l.powf(r),
                "<" => b(l < r),
                ">" => b(l > r),
                "<=" => b(l <= r),
                ">=" => b(l >= r),
                "==" => b(l == r),
                "!=" => b(l != r),
                "&&" => b(l != 0.0 && !l.is_nan() && r != 0.0 && !r.is_nan()),
                "||" => b((l != 0.0 && !l.is_nan()) || (r != 0.0 && !r.is_nan())),
                "&" => (i32of(l) & i32of(r)) as f64,
                "|" => (i32of(l) | i32of(r)) as f64,
                "<<" => i32of(l).wrapping_shl(i32of(r) as u32 & 31) as f64,
                ">>" => (i32of(l) >> (i32of(r) as u32 & 31)) as f64,
                _ => f64::NAN,
            }
        }
        Node::Cond(c, a, bb) => {
            let c = ev(c, x);
            if c != 0.0 && !c.is_nan() {
                ev(a, x)
            } else {
                ev(bb, x)
            }
        }
        Node::Call(f, args) => {
            let v: Vec<f64> = args.iter().map(|a| ev(a, x)).collect();
            match f.as_str() {
                "abs" => v[0].abs(),
                "sqrt" => v[0].sqrt(),
                "exp" => v[0].exp(),
                "log" => v[0].ln(),
                "round" => js_round(v[0]),
                "floor" => v[0].floor(),
                "ceil" => v[0].ceil(),
                "sin" => v[0].sin(),
                "cos" => v[0].cos(),
                "tan" => v[0].tan(),
                "pow" => v[0].powf(v[1]),
                "min" => v.iter().copied().fold(f64::INFINITY, |a, b| if a.is_nan() || b.is_nan() { f64::NAN } else { a.min(b) }),
                "max" => v.iter().copied().fold(f64::NEG_INFINITY, |a, b| if a.is_nan() || b.is_nan() { f64::NAN } else { a.max(b) }),
                "BitWise" => {
                    let (a, b) = (i32of(v[0]), i32of(v[1]));
                    (match i32of(v[2]) { 2 => a | b, 3 => a ^ b, _ => a & b }) as f64
                }
                "if" => if v[0] != 0.0 && !v[0].is_nan() { v[1] } else { v[2] },
                _ => f64::NAN,
            }
        }
    }
}

impl Expr {
    /// Empty / whitespace-only formulas mean `x`, as in the app.
    pub fn parse(src: &str) -> Result<Expr, String> {
        let s = src.trim();
        if s.is_empty() {
            return Ok(Expr(Node::X));
        }
        let mut p = P { t: lex(s)?, i: 0 };
        let n = p.cond().map_err(|e| format!("{e} in formula \"{s}\""))?;
        if p.i != p.t.len() {
            return Err(format!("Unexpected {:?} in formula \"{s}\"", p.t[p.i]));
        }
        Ok(Expr(n))
    }

    pub fn eval(&self, x: f64) -> f64 {
        ev(&self.0, x)
    }
}

/// Number of decimals of a RomRaider format string ("0.00" → 2, "0" → 0), like `decimalsOf()`.
pub fn decimals_of(format: &str) -> usize {
    match format.find('.') {
        Some(i) => format.len() - i - 1,
        None => 0,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn e(s: &str, x: f64) -> f64 {
        Expr::parse(s).unwrap().eval(x)
    }

    #[test]
    fn romraider_formulas() {
        assert_eq!(e("x", 6415.0), 6415.0);
        assert_eq!(e("(x-128)*0.375", 126.0), -0.75);
        assert!((e("x*100/255", 193.0) - 75.686).abs() < 1e-3);
        assert!((e("x*0.01952", 255.0) - 4.9776).abs() < 1e-9);
        assert!((e("x*0.747-48", 180.0) - 86.46).abs() < 1e-9);
        assert_eq!(e("", 3.0), 3.0);
        assert_eq!(e("  ", 3.0), 3.0);
        assert_eq!(e("1.5e2+x", 1.0), 151.0);
        assert_eq!(e("0x10 + x", 1.0), 17.0);
    }

    #[test]
    fn precedence_and_ops() {
        assert_eq!(e("2+3*4", 0.0), 14.0);
        assert_eq!(e("-x^2", 3.0), -9.0);
        assert_eq!(e("2**3**2", 0.0), 512.0);
        assert_eq!(e("x > 5 ? 1 : 2", 6.0), 1.0);
        assert_eq!(e("x & 4 ? 10 : 20", 5.0), 10.0);
        assert_eq!(e("(x >> 2) & 1", 4.0), 1.0);
        assert_eq!(e("Math.max(x, 3, 1)", 2.0), 3.0);
        assert_eq!(e("round(2.5) + round(-2.5)", 0.0), 1.0);
        assert_eq!(e("10 % 4", 0.0), 2.0);
        assert_eq!(e("!x", 0.0), 1.0);
        assert!(e("x/0", 0.0).is_nan());
    }

    #[test]
    fn romraider_functions() {
        assert_eq!(e("BitWise(8,x,1)/8", 8.0), 1.0);
        assert_eq!(e("BitWise(8,x,1)/8", 7.0), 0.0);
        assert_eq!(e("!BitWise(1,x,1)", 2.0), 1.0);
        assert_eq!(e("if(BitWise(896,x,1)>0,1,0)", 128.0), 1.0);
        assert_eq!(e("if(BitWise(896,x,1)>0,1,0)", 127.0), 0.0);
        assert_eq!(e("BitWise(1,x,2)", 2.0), 3.0);
    }

    #[test]
    fn errors() {
        assert!(Expr::parse("x +").is_err());
        assert!(Expr::parse("foo(x)").is_err());
        assert!(Expr::parse("y*2").is_err());
        assert!(Expr::parse("(x").is_err());
        assert!(Expr::parse("x x").is_err());
    }

    #[test]
    fn decimals() {
        assert_eq!(decimals_of("0.00"), 2);
        assert_eq!(decimals_of("0"), 0);
        assert_eq!(decimals_of("#0.000"), 3);
    }
}
