//! RomRaider logger definition (DS2 protocol): parameters per ECU id, address entries and
//! raw → value conversion. Port of `src/lib/loggerdef.ts`; both must decode identically.

use crate::ds2::AddrEntry;
use crate::expr::{decimals_of, Expr};
use crate::xml::{parse_xml, XNode};
use std::collections::BTreeMap;

#[derive(Debug, Clone)]
pub struct Conversion {
    pub units: String,
    pub expr: String,
    pub format: String,
    pub storagetype: String,
    pub little_endian: bool,
}

#[derive(Debug, Clone)]
pub struct LParam {
    pub id: String,
    pub name: String,
    pub desc: String,
    pub group: String,
    pub subgroup: String,
    pub address: u32,
    pub bit: Option<u8>,
    pub conv: Conversion,
    pub convs: Vec<Conversion>,
    /// bytes returned by the ECU
    pub len: u8,
    /// DS2 set-address type byte: 0 byte, 1 word, 2 ADC procedure
    pub kind: u8,
    /// supported by the 0x0B/0x01 set-address poll
    pub pollable: bool,
    expr: Expr,
}

#[derive(Debug, Clone)]
pub struct LoggerDef {
    pub ecu_ids: Vec<String>,
    pub by_ecu: BTreeMap<String, Vec<LParam>>,
    pub baud: u32,
}

fn size_of(st: &str) -> u8 {
    if st.contains("int16") {
        2
    } else if st.contains("int32") || st.contains("float") {
        4
    } else {
        1
    }
}

fn parse_hex(s: &str) -> Option<u32> {
    let s = s.trim();
    let s = s.strip_prefix("0x").or_else(|| s.strip_prefix("0X")).unwrap_or(s);
    // like JS parseInt(s, 16): leading hex digits
    let end = s.find(|c: char| !c.is_ascii_hexdigit()).unwrap_or(s.len());
    u32::from_str_radix(&s[..end], 16).ok()
}

pub fn parse_logger_def(xml_text: &str) -> Result<LoggerDef, String> {
    let doc = parse_xml(xml_text);
    let proto = doc
        .walk("protocol")
        .into_iter()
        .find(|p| p.attr("id") == Some("DS2"))
        .ok_or("No DS2 <protocol> in this logger definition")?;
    let mut by_ecu: BTreeMap<String, Vec<LParam>> = BTreeMap::new();
    for ep in proto.walk("ecuparam") {
        let mut convs: Vec<Conversion> = ep
            .walk("conversion")
            .into_iter()
            .map(|c: &XNode| Conversion {
                units: c.attr("units").unwrap_or("").to_string(),
                expr: c.attr("expr").filter(|s| !s.is_empty()).unwrap_or("x").to_string(),
                format: c.attr("format").filter(|s| !s.is_empty()).unwrap_or("0.00").to_string(),
                storagetype: c.attr("storagetype").filter(|s| !s.is_empty()).unwrap_or("uint8").to_lowercase(),
                little_endian: c.attr("endian").unwrap_or("big").eq_ignore_ascii_case("little"),
            })
            .collect();
        if convs.is_empty() {
            convs.push(Conversion { units: String::new(), expr: "x".into(), format: "0".into(), storagetype: "uint8".into(), little_endian: false });
        }
        let id = ep.attr("id").unwrap_or("").to_string();
        let name = ep.attr("name").unwrap_or("").to_string();
        // An unparsable formula would only show NaN in the app; here it must not abort the
        // whole definition either, so the parameter decodes to NaN.
        let expr = Expr::parse(&convs[0].expr).unwrap_or_else(|_| Expr::parse("NaN").unwrap());
        for ecu in ep.children.iter().filter(|c| c.tag == "ecu") {
            let Some(addr_node) = ecu.child("address") else { continue };
            let Some(address) = addr_node.text.split_whitespace().next().and_then(parse_hex) else { continue };
            let bit = addr_node.attr("bit").and_then(|b| b.trim().parse::<u8>().ok());
            let len = if bit.is_some() {
                1
            } else {
                let l: u8 = addr_node.attr("length").and_then(|l| l.trim().parse().ok()).unwrap_or(1);
                l.max(size_of(&convs[0].storagetype))
            };
            let group = ep.attr("group").unwrap_or("").to_lowercase();
            let subgroup = ep.attr("subgroup").unwrap_or("").to_lowercase();
            let p = LParam {
                id: id.clone(),
                name: name.clone(),
                desc: ep.attr("desc").unwrap_or("").to_string(),
                pollable: group == "0x0b" && subgroup == "0x01" && len <= 2,
                group,
                subgroup,
                address,
                bit,
                conv: convs[0].clone(),
                convs: convs.clone(),
                len,
                kind: if address < 0x1c { 2 } else { len.saturating_sub(1) },
                expr: expr.clone(),
            };
            for eid in ecu.attr("id").unwrap_or("").split(',').map(str::trim).filter(|s| !s.is_empty()) {
                by_ecu.entry(eid.to_string()).or_default().push(p.clone());
            }
        }
    }
    let baud = proto.attr("baud").and_then(|b| b.parse().ok()).unwrap_or(9600);
    Ok(LoggerDef { ecu_ids: by_ecu.keys().cloned().collect(), by_ecu, baud })
}

impl LoggerDef {
    /// ECU id for an init ident: the longest definition id the ident contains ("SHINDE1 …" → "SHINDE1").
    pub fn ecu_for_ident(&self, ident: &str) -> Option<&str> {
        self.ecu_ids.iter().filter(|id| ident.contains(id.as_str())).max_by_key(|id| id.len()).map(|s| s.as_str())
    }

    /// Resolve parameter references (id, exact name or name without leading dots, case-insensitive)
    /// for one ECU. Unknown or non-pollable names are returned as errors so the config can be fixed.
    pub fn select(&self, ecu: &str, refs: &[String]) -> (Vec<LParam>, Vec<String>) {
        let list = self.by_ecu.get(ecu).map(|v| v.as_slice()).unwrap_or(&[]);
        let mut out = vec![];
        let mut errs = vec![];
        let bare = |s: &str| s.trim_start_matches(['.', '/']).trim().to_lowercase();
        for r in refs {
            let f = list
                .iter()
                .find(|p| p.id == *r || p.name == *r)
                .or_else(|| list.iter().find(|p| bare(&p.name) == bare(r)));
            match f {
                Some(p) if !p.pollable => errs.push(format!("{r}: not pollable with DS2 set-address")),
                Some(p) if out.iter().any(|q: &LParam| q.id == p.id) => {}
                Some(p) => out.push(p.clone()),
                None => errs.push(format!("{r}: not in the logger definition for {ecu}")),
            }
        }
        (out, errs)
    }

    /// The app's default parameter set for an ECU.
    pub fn preset(&self, ecu: &str) -> Vec<LParam> {
        self.by_ecu
            .get(ecu)
            .map(|l| l.iter().filter(|p| p.pollable && PRESET_NAMES.contains(&p.name.as_str())).cloned().collect())
            .unwrap_or_default()
    }
}

impl LParam {
    /// CSV column name, as written by the app: `..RPM (RPM)`.
    pub fn column_name(&self) -> String {
        format!("{} ({})", self.name, self.conv.units)
    }
    pub fn decimals(&self) -> usize {
        decimals_of(&self.conv.format)
    }

    /// Same decoding as RomRaider's EcuParameterConvertorImpl (and `decodeParam()` in the app).
    pub fn decode(&self, data: &[u8], offset: usize) -> f64 {
        let len = self.len as usize;
        if offset + len > data.len() {
            return f64::NAN;
        }
        let mut u: u64 = 0;
        for i in 0..len {
            u = u * 256 + data[offset + i] as u64;
        }
        if let Some(bit) = self.bit {
            return if (u >> bit) & 1 == 1 { 1.0 } else { 0.0 };
        }
        if self.conv.little_endian && len == 2 {
            u = data[offset] as u64 + data[offset + 1] as u64 * 256;
        }
        let mut x = u as f64;
        if !self.conv.storagetype.starts_with("uint") {
            if len == 1 && x > 127.0 {
                x -= 256.0;
            } else if len == 2 && x > 32767.0 {
                x -= 65536.0;
            }
        }
        self.expr.eval(x)
    }
}

/// Unique DS2 address entries for a parameter set + where each parameter's bytes are in the response.
#[derive(Debug, Clone)]
pub struct PollPlan {
    pub entries: Vec<AddrEntry>,
    /// per parameter, byte offset in the response data
    pub offsets: Vec<usize>,
    pub data_len: usize,
}

pub fn build_poll_plan(params: &[LParam]) -> PollPlan {
    let mut entries = vec![];
    let mut key: Vec<((u32, u8, u8), usize)> = vec![];
    let mut offsets = vec![];
    let mut off = 0usize;
    for p in params {
        let k = (p.address, p.kind, p.len);
        let o = match key.iter().find(|(kk, _)| *kk == k) {
            Some((_, o)) => *o,
            None => {
                key.push((k, off));
                entries.push(AddrEntry { addr: p.address, kind: p.kind, len: p.len });
                off += p.len as usize;
                off - p.len as usize
            }
        };
        offsets.push(o);
    }
    PollPlan { entries, offsets, data_len: off }
}

/// Preset matching the user's RomRaider logs, plus the recommended MS41.3 / knock channels (same as the app).
pub const PRESET_NAMES: [&str; 28] = [
    "..ECT", "..IGN", "..IPW", "..Load", "..Load.x", "..MAF", "..MAF.x", "..RPM", ".IACV", ".STFT1", "..IAT", "..IPW_Base",
    "..Knock", "Knock Retard - Global", "..TPS", ".AFR_Target", ".LTFT1", ".LTFT2", ".STFT2", ".V_Batt", ".V_MAF", "/VS",
    "Knock Sensor Cylinder 1", "Knock Sensor Cylinder 2", "Knock Sensor Cylinder 3", "Knock Sensor Cylinder 4",
    "Knock Sensor Cylinder 5", "Knock Sensor Cylinder 6",
];

/// Built-in definition for the simulator (DEMO-ECU), so the logger can be tried without the
/// RomRaider XML. Addresses and conversions match what `mock.rs` produces.
pub const DEMO_DEF: &str = r#"<logger><protocols><protocol id="DS2" baud="9600" parity="2"><parameters>
<ecuparam id="D1" name="..RPM" group="0x0b" subgroup="0x01"><ecu id="SHINDE1"><address length="2">0x00DA2A</address></ecu><conversions><conversion units="RPM" expr="x" format="0" storagetype="uint16"/></conversions></ecuparam>
<ecuparam id="D2" name="..Load" group="0x0b" subgroup="0x01"><ecu id="SHINDE1"><address length="2">0x00FC52</address></ecu><conversions><conversion units="mg/stroke" expr="x*0.021195" format="0.0" storagetype="uint16"/></conversions></ecuparam>
<ecuparam id="D3" name="..Load.x" group="0x0b" subgroup="0x01"><ecu id="SHINDE1"><address length="2">0x00E80A</address></ecu><conversions><conversion units="mg/stroke" expr="x*0.08478" format="0.0" storagetype="uint16"/></conversions></ecuparam>
<ecuparam id="D4" name="..TPS" group="0x0b" subgroup="0x01"><ecu id="SHINDE1"><address>0x00E8D0</address></ecu><conversions><conversion units="%" expr="x*100/255" format="0.0"/></conversions></ecuparam>
<ecuparam id="D5" name="..IGN" group="0x0b" subgroup="0x01"><ecu id="SHINDE1"><address>0x00E989</address></ecu><conversions><conversion units="&deg;" expr="x*0.373-23.6" format="0.00"/></conversions></ecuparam>
<ecuparam id="D6" name="..Knock" group="0x0b" subgroup="0x01"><ecu id="SHINDE1"><address>0x00E98D</address></ecu><conversions><conversion units="&deg;" expr="(x-128)*0.375" format="0.00"/></conversions></ecuparam>
<ecuparam id="D7" name=".V_MAF" group="0x0b" subgroup="0x01"><ecu id="SHINDE1"><address length="2">0x000006</address></ecu><conversions><conversion units="V" expr="x*0.01952" format="0.00" storagetype="uint16"/></conversions></ecuparam>
<ecuparam id="D8" name="..MAF" group="0x0b" subgroup="0x01"><ecu id="SHINDE1"><address length="2">0x00DA34</address></ecu><conversions><conversion units="kg/h" expr="x*0.25" format="0.0" storagetype="uint16"/></conversions></ecuparam>
<ecuparam id="D9" name="..ECT" group="0x0b" subgroup="0x01"><ecu id="SHINDE1"><address>0x00DA5A</address></ecu><conversions><conversion units="&deg;C" expr="x*0.747-48" format="0.0"/></conversions></ecuparam>
<ecuparam id="D10" name="..IAT" group="0x0b" subgroup="0x01"><ecu id="SHINDE1"><address>0x00DA50</address></ecu><conversions><conversion units="&deg;C" expr="x*0.747-48" format="0.0"/></conversions></ecuparam>
</parameters></protocol></protocols></logger>"#;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn demo_def_parses() {
        let d = parse_logger_def(DEMO_DEF).unwrap();
        assert_eq!(d.ecu_ids, vec!["SHINDE1"]);
        let ps = &d.by_ecu["SHINDE1"];
        assert_eq!(ps.len(), 10);
        assert!(ps.iter().all(|p| p.pollable));
        let vmaf = ps.iter().find(|p| p.name == ".V_MAF").unwrap();
        assert_eq!(vmaf.kind, 2, "ADC procedure for address < 0x1C");
        assert_eq!(ps[0].kind, 1);
        assert_eq!(ps[3].kind, 0);
        assert_eq!(ps[4].column_name(), "..IGN (°)");
        assert_eq!(d.ecu_for_ident("SHINDE1 DEMO SIMULATOR"), Some("SHINDE1"));
        assert_eq!(d.preset("SHINDE1").len(), 10, "all demo parameters are in the app preset");
    }

    /// Same bytes and expectations as the "Logger def" test in tests/core.test.ts.
    #[test]
    fn plan_and_decode_like_the_app() {
        let d = parse_logger_def(DEMO_DEF).unwrap();
        let (ps, errs) = d.select("SHINDE1", &["..RPM".into(), "TPS".into(), ".V_MAF".into(), "..Knock".into(), "D1".into(), "nope".into()]);
        assert_eq!(errs.len(), 1);
        assert_eq!(ps.len(), 4, "duplicate D1 dropped");
        let mut with_dup = ps.clone();
        with_dup.push(ps[0].clone());
        let plan = build_poll_plan(&with_dup);
        assert_eq!(plan.entries.len(), 4, "duplicates removed");
        assert_eq!(plan.data_len, 2 + 1 + 2 + 1);
        assert_eq!(plan.offsets[4], 0);
        let data = [0x19, 0x0f, 193, 0x00, 0xff, 126];
        assert_eq!(ps[0].decode(&data, plan.offsets[0]), 6415.0);
        assert_eq!(format!("{:.1}", ps[1].decode(&data, plan.offsets[1])), "75.7");
        assert_eq!(format!("{:.2}", ps[2].decode(&data, plan.offsets[2])), "4.98");
        assert_eq!(ps[3].decode(&data, plan.offsets[3]), -0.75);
        assert!(ps[0].decode(&data[..1], 0).is_nan());
    }

    #[test]
    fn bits_signed_little_endian() {
        let x = r#"<protocol id="DS2"><ecuparam id="b" name="SW" group="0x0B" subgroup="0x01"><ecu id="A,B"><address bit="3">0xFD18</address></ecu></ecuparam>
            <ecuparam id="s" name="S" group="0x0B" subgroup="0x01"><ecu id="A"><address>0xE000</address></ecu><conversions><conversion expr="x" storagetype="int8"/></conversions></ecuparam>
            <ecuparam id="l" name="L" group="0x0B" subgroup="0x01"><ecu id="A"><address>0xE002</address></ecu><conversions><conversion expr="x" storagetype="uint16" endian="little"/></conversions></ecuparam>
            <ecuparam id="w" name="W" group="0x0B" subgroup="0x02"><ecu id="A"><address>0xE004</address></ecu><conversions><conversion storagetype="uint32"/></conversions></ecuparam></protocol>"#;
        let d = parse_logger_def(x).unwrap();
        assert_eq!(d.ecu_ids, vec!["A", "B"]);
        let a = &d.by_ecu["A"];
        assert_eq!(a[0].decode(&[1 << 3], 0), 1.0);
        assert_eq!(a[0].decode(&[0xF7], 0), 0.0);
        assert_eq!(a[1].decode(&[0xFE], 0), -2.0);
        assert_eq!(a[2].decode(&[0x01, 0x02], 0), 513.0);
        assert!(!a[3].pollable);
        assert_eq!(a[3].len, 4);
        assert!(parse_logger_def("<x/>").is_err());
    }
}
