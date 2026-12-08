//! Tolerant XML parser for RomRaider definition files (port of `src/lib/xml.ts`).
//! They contain stray text and DTD entities like `&deg;`, which a strict parser rejects.

#[derive(Debug, Default, Clone)]
pub struct XNode {
    pub tag: String,
    pub attrs: Vec<(String, String)>,
    pub children: Vec<XNode>,
    pub text: String,
}

impl XNode {
    pub fn attr(&self, k: &str) -> Option<&str> {
        self.attrs.iter().find(|(n, _)| n == k).map(|(_, v)| v.as_str())
    }
    pub fn child(&self, tag: &str) -> Option<&XNode> {
        self.children.iter().find(|c| c.tag == tag)
    }
    /// All descendants with this tag (not descending into matches), like `walk()` in xml.ts.
    pub fn walk<'a>(&'a self, tag: &str) -> Vec<&'a XNode> {
        let mut out = vec![];
        fn go<'a>(n: &'a XNode, tag: &str, out: &mut Vec<&'a XNode>) {
            for c in &n.children {
                if c.tag == tag {
                    out.push(c);
                } else {
                    go(c, tag, out);
                }
            }
        }
        go(self, tag, &mut out);
        out
    }
}

pub fn decode_entities(s: &str) -> String {
    if !s.contains('&') {
        return s.to_string();
    }
    let mut out = String::with_capacity(s.len());
    let mut rest = s;
    while let Some(i) = rest.find('&') {
        out.push_str(&rest[..i]);
        let after = &rest[i + 1..];
        let end = after.find(';').filter(|&j| j > 0 && j <= 12 && after[..j].chars().all(|c| c.is_ascii_alphanumeric() || c == '#'));
        let Some(j) = end else {
            out.push('&');
            rest = after;
            continue;
        };
        let e = &after[..j];
        let rep: Option<String> = if let Some(num) = e.strip_prefix('#') {
            let cp = if let Some(h) = num.strip_prefix(['x', 'X']) { u32::from_str_radix(h, 16).ok() } else { num.parse().ok() };
            cp.and_then(char::from_u32).map(String::from)
        } else {
            match e {
                "deg" => Some("°".into()),
                "micro" => Some("µ".into()),
                "quot" => Some("\"".into()),
                "amp" => Some("&".into()),
                "lt" => Some("<".into()),
                "gt" => Some(">".into()),
                "apos" => Some("'".into()),
                "NL" => Some("\n".into()),
                _ => None,
            }
        };
        match rep {
            Some(r) => out.push_str(&r),
            None => {
                out.push('&');
                out.push_str(e);
                out.push(';');
            }
        }
        rest = &after[j + 1..];
    }
    out.push_str(rest);
    out
}

fn is_name_start(c: u8) -> bool {
    c.is_ascii_alphabetic() || c == b'_'
}
fn is_name(c: u8) -> bool {
    c.is_ascii_alphanumeric() || matches!(c, b'_' | b'.' | b'-' | b':')
}

/// Parse attributes `k="v" k2='v2'`; None if the text is not a valid attribute list.
fn parse_attrs(s: &str) -> Option<Vec<(String, String)>> {
    let b = s.as_bytes();
    let mut i = 0;
    let mut out = vec![];
    loop {
        while i < b.len() && b[i].is_ascii_whitespace() {
            i += 1;
        }
        if i >= b.len() {
            return Some(out);
        }
        let k0 = i;
        while i < b.len() && is_name(b[i]) {
            i += 1;
        }
        if i == k0 {
            return None;
        }
        let k = &s[k0..i];
        while i < b.len() && b[i].is_ascii_whitespace() {
            i += 1;
        }
        if i >= b.len() || b[i] != b'=' {
            return None;
        }
        i += 1;
        while i < b.len() && b[i].is_ascii_whitespace() {
            i += 1;
        }
        if i >= b.len() || !(b[i] == b'"' || b[i] == b'\'') {
            return None;
        }
        let q = b[i];
        i += 1;
        let v0 = i;
        while i < b.len() && b[i] != q {
            i += 1;
        }
        if i >= b.len() {
            return None;
        }
        out.push((k.to_string(), decode_entities(&s[v0..i])));
        i += 1;
    }
}

pub fn parse_xml(src: &str) -> XNode {
    let src = src.trim_start_matches('\u{feff}');
    // stack of open nodes; index 0 is the root
    let mut stack: Vec<XNode> = vec![XNode { tag: "#root".into(), ..Default::default() }];
    let b = src.as_bytes();
    let mut i = 0;
    let mut text_start = 0;
    let close_into_parent = |stack: &mut Vec<XNode>| {
        let n = stack.pop().unwrap();
        stack.last_mut().unwrap().children.push(n);
    };
    while i < b.len() {
        if b[i] != b'<' {
            i += 1;
            continue;
        }
        let flush_text = |stack: &mut Vec<XNode>, upto: usize, from: usize| {
            if upto > from {
                stack.last_mut().unwrap().text.push_str(&src[from..upto]);
            }
        };
        let rest = &src[i..];
        // comments, processing instructions, DOCTYPE, CDATA, other declarations
        let skip = if rest.starts_with("<!--") {
            rest.find("-->").map(|j| j + 3)
        } else if rest.starts_with("<?") {
            rest.find("?>").map(|j| j + 2)
        } else if rest.starts_with("<!DOCTYPE") && rest[..rest.find('>').unwrap_or(rest.len())].contains('[') {
            rest.find("]>").map(|j| j + 2)
        } else if rest.starts_with("<![CDATA[") {
            rest.find("]]>").map(|j| j + 3)
        } else if rest.starts_with("<!") {
            rest.find('>').map(|j| j + 1)
        } else {
            None
        };
        if let Some(n) = skip {
            flush_text(&mut stack, i, text_start);
            i += n;
            text_start = i;
            continue;
        }
        // element tag
        let close = b.get(i + 1) == Some(&b'/');
        let n0 = i + 1 + close as usize;
        if n0 >= b.len() || !is_name_start(b[n0]) {
            i += 1;
            continue;
        }
        let mut n1 = n0;
        while n1 < b.len() && is_name(b[n1]) && b[n1] != b':' {
            n1 += 1;
        }
        // find the end of the tag, honouring quotes
        let mut j = n1;
        let mut q = 0u8;
        while j < b.len() {
            let c = b[j];
            if q != 0 {
                if c == q {
                    q = 0;
                }
            } else if c == b'"' || c == b'\'' {
                q = c;
            } else if c == b'>' || c == b'<' {
                break;
            }
            j += 1;
        }
        if j >= b.len() || b[j] != b'>' {
            i += 1;
            continue;
        }
        let tag = &src[n0..n1];
        let mut inner = &src[n1..j];
        let self_close = inner.trim_end().ends_with('/');
        if self_close {
            inner = inner.trim_end().trim_end_matches('/');
        }
        if close {
            if !inner.trim().is_empty() {
                i += 1;
                continue;
            }
            flush_text(&mut stack, i, text_start);
            if let Some(pos) = stack.iter().rposition(|n| n.tag == tag).filter(|&p| p > 0) {
                while stack.len() > pos {
                    close_into_parent(&mut stack);
                }
            }
        } else {
            let Some(attrs) = parse_attrs(inner) else {
                i += 1;
                continue;
            };
            flush_text(&mut stack, i, text_start);
            let node = XNode { tag: tag.to_string(), attrs, ..Default::default() };
            if self_close {
                stack.last_mut().unwrap().children.push(node);
            } else {
                stack.push(node);
            }
        }
        i = j + 1;
        text_start = i;
    }
    if text_start < b.len() {
        stack.last_mut().unwrap().text.push_str(&src[text_start..]);
    }
    while stack.len() > 1 {
        close_into_parent(&mut stack);
    }
    stack.pop().unwrap()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tolerant_parse() {
        let x = parse_xml(
            "\u{feff}<?xml version=\"1.0\"?><!DOCTYPE x [<!ENTITY deg \"&#176;\">]>\n<!-- c --><a id='1'>stray<b k=\"v &deg;C\"/><c>hi &amp; <d/></c></a>",
        );
        let a = &x.children[0];
        assert_eq!(a.tag, "a");
        assert_eq!(a.attr("id"), Some("1"));
        assert_eq!(a.children[0].attr("k"), Some("v °C"));
        assert_eq!(a.children[1].text, "hi &amp; ");
        assert_eq!(x.walk("d").len(), 1);
        assert!(a.text.contains("stray"));
    }

    #[test]
    fn unclosed_and_mismatched() {
        let x = parse_xml("<r><p><q>1</p><s/></r>");
        let r = &x.children[0];
        assert_eq!(r.children[0].tag, "p");
        assert_eq!(r.children[0].children[0].tag, "q");
        assert_eq!(r.children[1].tag, "s");
    }

    #[test]
    fn entities() {
        assert_eq!(decode_entities("a &lt; b &#x41;&#66; &unknown; & x"), "a < b AB &unknown; & x");
    }
}
