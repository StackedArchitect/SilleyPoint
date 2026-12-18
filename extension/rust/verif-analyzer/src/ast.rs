use serde_json::Value;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs;
use std::path::Path;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum VarDir {
    Input,
    Output,
    Inout,
    None,
}

#[derive(Debug, Clone)]
pub struct StructMember {
    pub name: String,
    pub lsb: u32,
    pub width: u32,
}

#[derive(Debug, Clone)]
pub struct AstTypeInfo {
    pub width: u32,
    pub is_enum: bool,
    pub enum_items: Vec<(String, String)>,
    pub is_struct: bool,
    pub is_unpacked_array: bool,
    #[allow(dead_code)]
    pub array_len: u32,
    pub is_memory: bool,
    pub dtype_name: String,
    pub struct_members: Vec<StructMember>,
}

#[derive(Debug, Clone)]
pub struct AstVar {
    #[allow(dead_code)]
    pub addr: String,
    pub name: String,
    pub orig_name: String,
    pub scope_prefix: String,
    pub dtype_name: String,
    pub struct_members: Vec<StructMember>,
    pub enum_items: Vec<(String, String)>,
    pub dir: VarDir,
    pub is_primary_io: bool,
    pub is_port: bool,
    pub is_param: bool,
    pub width: u32,
    pub is_enum: bool,
    #[allow(dead_code)]
    pub is_struct: bool,
    #[allow(dead_code)]
    pub is_unpacked_array: bool,
    #[allow(dead_code)]
    pub array_len: u32,
    pub is_memory: bool,
    pub is_iface_ref: bool,
    pub is_clock: bool,
    pub is_reset: bool,
    pub file_path: String,
    pub line: u32,
}

#[derive(Debug, Clone)]
pub struct VarAccess {
    /// Variable identifier within current module (or `"iface.member"` for VARXREF).
    pub base_name: String,
    /// Optional packed struct member suffix like `"valid"` or `"data"`.
    pub member: Option<String>,
    /// Optional constant slice suffix like `"[0]"` or `"[7:0]"`.
    pub slice: Option<String>,
    /// If this came from a VARXREF (`iface.member`), stores `(iface_inst, member)`.
    pub iface_ref: Option<(String, String)>,
    /// Resolved bit range `(lsb, width)` before struct member refinement (used during AST pass).
    #[allow(dead_code)]
    pub raw_lsb: Option<u32>,
    #[allow(dead_code)]
    pub raw_width: Option<u32>,
    pub is_read: bool,
    pub is_write: bool,
}

impl VarAccess {
    pub fn scoped_net_name(&self) -> String {
        match (&self.member, &self.slice) {
            (Some(m), Some(s)) => format!("{}.{m}{s}", self.base_name),
            (Some(m), None) => format!("{}.{m}", self.base_name),
            (None, Some(s)) => format!("{}{s}", self.base_name),
            (None, None) => self.base_name.clone(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ConstTieOff {
    pub value: String,
    pub width: u32,
}

#[derive(Debug, Clone)]
pub struct AstPin {
    pub pin_name: String,
    pub connections: Vec<VarAccess>,
    pub tie_off: Option<ConstTieOff>,
}

#[derive(Debug, Clone)]
pub struct AstCell {
    pub inst_name: String,
    pub mod_name: String,
    pub mod_addr: String,
    pub file_path: String,
    pub line: u32,
    pub pins: Vec<AstPin>,
}

#[derive(Debug, Clone)]
pub struct AstFsmTransition {
    pub from_state: String,
    pub to_state: String,
    pub condition: String,
    pub line: u32,
    pub is_reset: bool,
}

#[derive(Debug, Clone)]
pub struct AstFsmGraph {
    pub state_var: String,
    pub states: Vec<(String, String)>,
    pub transitions: Vec<AstFsmTransition>,
}

#[derive(Debug, Clone)]
pub struct AstAlways {
    #[allow(dead_code)]
    pub id: usize,
    /// "always_ff" | "always_comb" | "always_mux" | "always_latch" | "cont_assign" | "initial" | "always"
    pub kind: String,
    pub scope_prefix: String,
    pub file_path: String,
    pub line: u32,
    pub reads: Vec<VarAccess>,
    pub writes: Vec<VarAccess>,
    pub clock_vars: Vec<String>,
    pub reset_vars: Vec<String>,
    pub reset_active_low: bool,
    pub is_simple_alias: bool,
    pub fsm_graph: Option<AstFsmGraph>,
    pub expr_summary: Option<String>,
}

#[derive(Debug, Clone)]
pub struct AstModule {
    pub addr: String,
    pub name: String,
    pub orig_name: String,
    pub is_interface: bool,
    pub level: u32,
    pub file_path: String,
    pub line: u32,
    pub vars: BTreeMap<String, AstVar>,
    pub cells: Vec<AstCell>,
    pub always_blocks: Vec<AstAlways>,
}

#[derive(Debug, Clone)]
pub struct ParsedDesignAst {
    pub top_module: String,
    pub modules_by_addr: HashMap<String, AstModule>,
    pub modules_by_name: HashMap<String, String>, // name -> addr
    pub files: HashMap<String, String>,
}

pub fn normalize_verilator_ident(raw: &str) -> String {
    if !raw.contains("__") {
        return raw.to_string();
    }
    raw.replace("__BRA__", "[")
        .replace("__KET__", "]")
        .replace("__DOT__", ".")
}

fn parse_range_width(range: &str) -> Option<u32> {
    let trimmed = range.trim().trim_start_matches('[').trim_end_matches(']');
    let parts: Vec<&str> = trimmed.split(':').collect();
    if parts.len() != 2 {
        return None;
    }
    let a: i64 = parts[0].trim().parse().ok()?;
    let b: i64 = parts[1].trim().parse().ok()?;
    Some((a - b).unsigned_abs() as u32 + 1)
}

pub fn parse_sv_const(name: &str) -> Option<u64> {
    let trimmed = name.trim();
    if let Ok(v) = trimmed.parse::<u64>() {
        return Some(v);
    }
    let (_, rest) = trimmed.split_once('\'')?;
    let clean = rest
        .trim_start_matches('s')
        .trim_start_matches('S');
    if let Some(hex) = clean.strip_prefix('h').or_else(|| clean.strip_prefix('H')) {
        u64::from_str_radix(&hex.replace('_', ""), 16).ok()
    } else if let Some(bin) = clean.strip_prefix('b').or_else(|| clean.strip_prefix('B')) {
        u64::from_str_radix(&bin.replace('_', ""), 2).ok()
    } else if let Some(dec) = clean.strip_prefix('d').or_else(|| clean.strip_prefix('D')) {
        dec.replace('_', "").parse::<u64>().ok()
    } else {
        clean.replace('_', "").parse::<u64>().ok()
    }
}

fn format_sv_const_display(name: &str, dtype_width: u32) -> ConstTieOff {
    let trimmed = name.trim();
    if let Some((w_str, rest)) = trimmed.split_once('\'') {
        let w = w_str.parse::<u32>().unwrap_or(dtype_width.max(1)).max(1);
        let val = parse_sv_const(trimmed);
        let display = match (w, val) {
            (1, Some(0)) => "1'b0".to_string(),
            (1, Some(1)) => "1'b1".to_string(),
            (_, Some(0)) => format!("{w}'d0"),
            (_, _) => format!("{w}'{rest}"),
        };
        return ConstTieOff {
            value: display,
            width: w,
        };
    }
    ConstTieOff {
        value: trimmed.to_string(),
        width: dtype_width.max(1),
    }
}

fn parse_loc(loc: &str, files: &HashMap<String, String>) -> (String, u32) {
    if loc.is_empty() {
        return (String::new(), 0);
    }
    let mut parts = loc.split(',');
    let file_id = parts.next().unwrap_or("");
    let pos = parts.next().unwrap_or("0:0");
    let line: u32 = pos
        .split(':')
        .next()
        .and_then(|s| s.parse().ok())
        .unwrap_or(0);
    let file_path = files.get(file_id).cloned().unwrap_or_default();
    if file_path.starts_with('<') {
        return (String::new(), 0);
    }
    (file_path, line)
}

fn default_type_info(name: String) -> AstTypeInfo {
    AstTypeInfo {
        width: 1,
        is_enum: false,
        enum_items: Vec::new(),
        is_struct: false,
        is_unpacked_array: false,
        array_len: 1,
        is_memory: false,
        dtype_name: name,
        struct_members: Vec::new(),
    }
}

fn resolve_type(addr: &str, raw_types: &HashMap<String, &Value>, depth: u8) -> AstTypeInfo {
    if depth > 16 {
        return default_type_info(String::new());
    }
    let Some(node) = raw_types.get(addr) else {
        return default_type_info(String::new());
    };

    let t = node.get("type").and_then(|v| v.as_str()).unwrap_or("");
    let name = node
        .get("name")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();

    match t {
        "BASICDTYPE" => {
            let width = node
                .get("range")
                .and_then(|v| v.as_str())
                .and_then(parse_range_width)
                .unwrap_or(if name == "int" || name == "integer" {
                    32
                } else {
                    1
                });
            AstTypeInfo {
                width,
                ..default_type_info(name)
            }
        }
        "ENUMDTYPE" => {
            let sub = node
                .get("subDTypep")
                .or_else(|| node.get("refDTypep"))
                .and_then(|v| v.as_str())
                .map(|a| resolve_type(a, raw_types, depth + 1));
            let mut enum_items = Vec::new();
            if let Some(items) = node.get("itemsp").and_then(|v| v.as_array()) {
                for it in items {
                    let iname = it
                        .get("name")
                        .and_then(|v| v.as_str())
                        .unwrap_or("")
                        .to_string();
                    if iname.is_empty() {
                        continue;
                    }
                    let cval = it
                        .get("valuep")
                        .and_then(|v| v.as_array())
                        .and_then(|a| a.first())
                        .and_then(|c| c.get("name"))
                        .and_then(|v| v.as_str())
                        .unwrap_or("")
                        .to_string();
                    enum_items.push((iname, cval));
                }
            }
            AstTypeInfo {
                width: sub.as_ref().map(|s| s.width).unwrap_or(1),
                is_enum: true,
                enum_items,
                ..default_type_info(name)
            }
        }
        "STRUCTDTYPE" | "UNIONDTYPE" => {
            let mut members = Vec::new();
            let mut max_msb: u32 = 0;
            if let Some(marr) = node.get("membersp").and_then(|v| v.as_array()) {
                for m in marr {
                    let m_name = m
                        .get("name")
                        .and_then(|v| v.as_str())
                        .unwrap_or("")
                        .to_string();
                    if m_name.is_empty() {
                        continue;
                    }
                    let lsb: u32 = m
                        .get("lsb")
                        .and_then(|v| {
                            v.as_u64()
                                .or_else(|| v.as_str().and_then(|s| s.parse::<u64>().ok()))
                        })
                        .unwrap_or(0) as u32;
                    let m_dtype = m
                        .get("subDTypep")
                        .or_else(|| m.get("refDTypep"))
                        .or_else(|| m.get("dtypep"))
                        .and_then(|v| v.as_str())
                        .unwrap_or("");
                    let mw = if !m_dtype.is_empty() {
                        resolve_type(m_dtype, raw_types, depth + 1).width.max(1)
                    } else {
                        1
                    };
                    max_msb = max_msb.max(lsb + mw);
                    members.push(StructMember {
                        name: m_name,
                        lsb,
                        width: mw,
                    });
                }
            }
            let explicit_w = node.get("width").and_then(|v| v.as_u64()).map(|w| w as u32);
            let width = explicit_w.unwrap_or_else(|| max_msb.max(1));
            AstTypeInfo {
                width,
                is_struct: true,
                dtype_name: node
                    .get("typedefName")
                    .and_then(|v| v.as_str())
                    .map(|s| s.to_string())
                    .unwrap_or(name),
                struct_members: members,
                ..default_type_info(String::new())
            }
        }
        "PACKARRAYDTYPE" => {
            let sub = node
                .get("subDTypep")
                .or_else(|| node.get("refDTypep"))
                .and_then(|v| v.as_str())
                .map(|a| resolve_type(a, raw_types, depth + 1));
            let mult = node
                .get("range")
                .or_else(|| node.get("declRange"))
                .and_then(|v| v.as_str())
                .and_then(parse_range_width)
                .unwrap_or(1);
            let s = sub.unwrap_or_else(|| default_type_info(String::new()));
            AstTypeInfo {
                width: s.width * mult,
                is_enum: s.is_enum,
                enum_items: s.enum_items,
                is_struct: s.is_struct,
                struct_members: s.struct_members,
                ..default_type_info(name)
            }
        }
        "UNPACKARRAYDTYPE" => {
            let sub = node
                .get("refDTypep")
                .or_else(|| node.get("subDTypep"))
                .and_then(|v| v.as_str())
                .map(|a| resolve_type(a, raw_types, depth + 1));
            let array_len = node
                .get("declRange")
                .or_else(|| node.get("range"))
                .and_then(|v| v.as_str())
                .and_then(parse_range_width)
                .unwrap_or(2);
            AstTypeInfo {
                width: sub.as_ref().map(|s| s.width).unwrap_or(1),
                is_enum: sub.as_ref().map(|s| s.is_enum).unwrap_or(false),
                enum_items: sub.as_ref().map(|s| s.enum_items.clone()).unwrap_or_default(),
                is_struct: sub.as_ref().map(|s| s.is_struct).unwrap_or(false),
                is_unpacked_array: true,
                array_len,
                is_memory: array_len > 4,
                dtype_name: name,
                struct_members: sub.map(|s| s.struct_members).unwrap_or_default(),
            }
        }
        "REFDTYPE" | "PARAMTYPEDTYPE" | "TYPEDEF" => {
            let target = node
                .get("refDTypep")
                .or_else(|| node.get("subDTypep"))
                .or_else(|| node.get("dtypep"))
                .and_then(|v| v.as_str())
                .unwrap_or("");
            if !target.is_empty() && target != addr {
                let mut info = resolve_type(target, raw_types, depth + 1);
                if !name.is_empty() {
                    info.dtype_name = name;
                }
                info
            } else {
                default_type_info(name)
            }
        }
        _ => {
            let target = node
                .get("refDTypep")
                .or_else(|| node.get("subDTypep"))
                .or_else(|| node.get("dtypep"))
                .and_then(|v| v.as_str())
                .unwrap_or("");
            if !target.is_empty() && target != addr {
                resolve_type(target, raw_types, depth + 1)
            } else {
                default_type_info(name)
            }
        }
    }
}

pub fn is_clock_name(name: &str) -> bool {
    let leaf = name.rsplit('.').next().unwrap_or(name);
    let lower = leaf.to_ascii_lowercase();
    lower == "clk"
        || lower == "clock"
        || lower == "aclk"
        || lower == "pclk"
        || lower == "hclk"
        || lower == "sclk"
        || lower.starts_with("clk_")
        || lower.ends_with("_clk")
        || lower.ends_with("_clock")
        || lower.starts_with("i_clk")
        || lower.ends_with("_clk_i")
}

pub fn is_reset_name(name: &str) -> bool {
    let leaf = name.rsplit('.').next().unwrap_or(name);
    let lower = leaf.to_ascii_lowercase();
    lower == "rst"
        || lower == "rst_n"
        || lower == "rstn"
        || lower == "reset"
        || lower == "reset_n"
        || lower == "resetn"
        || lower == "aresetn"
        || lower == "presetn"
        || lower.starts_with("rst_")
        || lower.starts_with("reset_")
        || lower.ends_with("_rst")
        || lower.ends_with("_rst_n")
        || lower.ends_with("_rstn")
        || lower.ends_with("_reset")
        || lower.ends_with("_resetn")
        || lower.ends_with("_reset_n")
}

fn extract_const_idx(val: Option<&Value>) -> Option<u64> {
    let arr = val?.as_array()?;
    let first = arr.first()?;
    if first.get("type").and_then(|v| v.as_str()) == Some("CONST") {
        let cname = first.get("name").and_then(|v| v.as_str())?;
        parse_sv_const(cname)
    } else {
        None
    }
}

fn extract_pin_const_tie_off(exprp: &Value, raw_types: &HashMap<String, &Value>) -> Option<ConstTieOff> {
    let arr = exprp.as_array()?;
    if arr.len() != 1 {
        return None;
    }
    let mut node = &arr[0];
    while node.get("type").and_then(|v| v.as_str()) == Some("CCAST") {
        let inner = node.get("lhsp").and_then(|v| v.as_array())?;
        if inner.len() != 1 {
            return None;
        }
        node = &inner[0];
    }
    if node.get("type").and_then(|v| v.as_str()) == Some("CONST") {
        let cname = node.get("name").and_then(|v| v.as_str())?;
        let dtype_w = node
            .get("dtypep")
            .and_then(|v| v.as_str())
            .map(|a| resolve_type(a, raw_types, 0).width)
            .unwrap_or(1);
        return Some(format_sv_const_display(cname, dtype_w));
    }
    None
}

#[allow(clippy::too_many_arguments)]
fn collect_var_accesses(
    val: &Value,
    active_slice: Option<&str>,
    active_member: Option<&str>,
    raw_lsb: Option<u32>,
    raw_width: Option<u32>,
    var_addr_map: &HashMap<String, String>,
    vars: &BTreeMap<String, AstVar>,
    scope_prefix: &str,
    hits: &mut Vec<VarAccess>,
) {
    match val {
        Value::Object(map) => {
            let t = map.get("type").and_then(|v| v.as_str()).unwrap_or("");
            match t {
                "VARREF" => {
                    if let Some(raw_name) = map.get("name").and_then(|v| v.as_str()) {
                        let access = map.get("access").and_then(|v| v.as_str()).unwrap_or("RD");
                        let varp = map.get("varp").and_then(|v| v.as_str()).unwrap_or("");
                        let resolved_name = if !varp.is_empty() {
                            var_addr_map.get(varp).cloned()
                        } else {
                            None
                        }
                        .unwrap_or_else(|| {
                            let norm = normalize_verilator_ident(raw_name);
                            if !scope_prefix.is_empty() && !vars.contains_key(&norm) {
                                let candidate = format!("{scope_prefix}.{norm}");
                                if vars.contains_key(&candidate) {
                                    return candidate;
                                }
                            }
                            norm
                        });

                        let mut final_member = active_member.map(|s| s.to_string());
                        let mut final_slice = active_slice.map(|s| s.to_string());

                        // Recover packed struct member name when Verilator lowers `pkt.valid` to bit SEL
                        if final_member.is_none() {
                            if let (Some(lsb), Some(w), Some(meta)) =
                                (raw_lsb, raw_width, vars.get(&resolved_name))
                            {
                                if meta.is_struct && !meta.struct_members.is_empty() {
                                    if let Some(mem) = meta.struct_members.iter().find(|m| {
                                        lsb >= m.lsb && lsb + w <= m.lsb + m.width
                                    }) {
                                        final_member = Some(mem.name.clone());
                                        if lsb == mem.lsb && w == mem.width {
                                            final_slice = None;
                                        } else {
                                            let rel_lsb = lsb - mem.lsb;
                                            final_slice = if w == 1 {
                                                Some(format!("[{rel_lsb}]"))
                                            } else {
                                                Some(format!("[{}:{rel_lsb}]", rel_lsb + w - 1))
                                            };
                                        }
                                    }
                                }
                            }
                        }

                        hits.push(VarAccess {
                            base_name: resolved_name,
                            member: final_member,
                            slice: final_slice,
                            iface_ref: None,
                            raw_lsb,
                            raw_width,
                            is_read: access.contains("RD"),
                            is_write: access.contains("WR"),
                        });
                    }
                    return;
                }
                "VARXREF" => {
                    if let Some(member) = map.get("name").and_then(|v| v.as_str()) {
                        let dotted = map.get("dotted").and_then(|v| v.as_str()).unwrap_or("");
                        let access = map.get("access").and_then(|v| v.as_str()).unwrap_or("RD");
                        let norm_dotted = normalize_verilator_ident(dotted);
                        let norm_member = normalize_verilator_ident(member);
                        let base_name = if norm_dotted.is_empty() {
                            norm_member.clone()
                        } else {
                            format!("{norm_dotted}.{norm_member}")
                        };
                        let iface_ref = if norm_dotted.is_empty() {
                            None
                        } else {
                            Some((norm_dotted, norm_member))
                        };
                        hits.push(VarAccess {
                            base_name,
                            member: active_member.map(|s| s.to_string()),
                            slice: active_slice.map(|s| s.to_string()),
                            iface_ref,
                            raw_lsb,
                            raw_width,
                            is_read: access.contains("RD"),
                            is_write: access.contains("WR"),
                        });
                    }
                    return;
                }
                "STRUCTSEL" | "MEMBERSEL" => {
                    let mname = map.get("name").and_then(|v| v.as_str());
                    let combined_member = match (mname, active_member) {
                        (Some(outer), Some(inner)) if !outer.is_empty() => Some(format!("{outer}.{inner}")),
                        (Some(outer), None) if !outer.is_empty() => Some(outer.to_string()),
                        _ => active_member.map(|s| s.to_string()),
                    };
                    if let Some(fromp) = map.get("fromp") {
                        collect_var_accesses(
                            fromp,
                            active_slice,
                            combined_member.as_deref(),
                            raw_lsb,
                            raw_width,
                            var_addr_map,
                            vars,
                            scope_prefix,
                            hits,
                        );
                    }
                    return;
                }
                "SEL" => {
                    let lsb = extract_const_idx(map.get("lsbp"));
                    let w = map.get("widthConst").and_then(|v| v.as_u64()).unwrap_or(1);
                    let slice_str = match (lsb, w) {
                        (Some(idx), 1) => Some(format!("[{idx}]")),
                        (Some(idx), width) if width > 1 => {
                            Some(format!("[{}:{idx}]", idx + width - 1))
                        }
                        _ => None,
                    };
                    if let Some(fromp) = map.get("fromp") {
                        collect_var_accesses(
                            fromp,
                            slice_str.as_deref().or(active_slice),
                            active_member,
                            lsb.map(|v| v as u32).or(raw_lsb),
                            Some(w as u32).or(raw_width),
                            var_addr_map,
                            vars,
                            scope_prefix,
                            hits,
                        );
                    }
                    if slice_str.is_none() {
                        if let Some(lsbp) = map.get("lsbp") {
                            collect_var_accesses(
                                lsbp,
                                None,
                                None,
                                None,
                                None,
                                var_addr_map,
                                vars,
                                scope_prefix,
                                hits,
                            );
                        }
                    }
                    return;
                }
                "ARRAYSEL" => {
                    let idx_opt = extract_const_idx(map.get("bitp"));
                    let slice_str = idx_opt.map(|i| format!("[{i}]"));
                    if let Some(fromp) = map.get("fromp") {
                        collect_var_accesses(
                            fromp,
                            slice_str.as_deref().or(active_slice),
                            active_member,
                            None,
                            None,
                            var_addr_map,
                            vars,
                            scope_prefix,
                            hits,
                        );
                    }
                    if idx_opt.is_none() {
                        if let Some(bitp) = map.get("bitp") {
                            collect_var_accesses(
                                bitp,
                                None,
                                None,
                                None,
                                None,
                                var_addr_map,
                                vars,
                                scope_prefix,
                                hits,
                            );
                        }
                    }
                    return;
                }
                "CONST" => return,
                _ => {}
            }

            for (k, v) in map {
                if k == "sensesp" {
                    continue;
                }
                collect_var_accesses(
                    v,
                    None,
                    None,
                    None,
                    None,
                    var_addr_map,
                    vars,
                    scope_prefix,
                    hits,
                );
            }
        }
        Value::Array(arr) => {
            for item in arr {
                collect_var_accesses(
                    item,
                    active_slice,
                    active_member,
                    raw_lsb,
                    raw_width,
                    var_addr_map,
                    vars,
                    scope_prefix,
                    hits,
                );
            }
        }
        _ => {}
    }
}

fn dedup_accesses(raw: Vec<VarAccess>) -> Vec<VarAccess> {
    let mut map: BTreeMap<(String, Option<String>, Option<String>), VarAccess> = BTreeMap::new();
    for hit in raw {
        let key = (hit.base_name.clone(), hit.member.clone(), hit.slice.clone());
        match map.get_mut(&key) {
            Some(existing) => {
                existing.is_read |= hit.is_read;
                existing.is_write |= hit.is_write;
            }
            None => {
                map.insert(key, hit);
            }
        }
    }
    map.into_values().collect()
}

fn is_transparent_ref_node(node: &Value) -> bool {
    let t = node.get("type").and_then(|v| v.as_str()).unwrap_or("");
    match t {
        "VARREF" | "VARXREF" | "SEL" | "ARRAYSEL" | "STRUCTSEL" | "MEMBERSEL" => true,
        "CCAST" => node
            .get("lhsp")
            .and_then(|v| v.as_array())
            .map(|arr| arr.len() == 1 && is_transparent_ref_node(&arr[0]))
            .unwrap_or(false),
        _ => false,
    }
}

fn check_simple_alias(stmtsp: Option<&Value>, reads: &[VarAccess], writes: &[VarAccess]) -> bool {
    if reads.len() != 1 || writes.len() != 1 {
        return false;
    }
    let Some(Value::Array(stmts)) = stmtsp else {
        return false;
    };
    if stmts.len() != 1 {
        return false;
    }
    let assign = &stmts[0];
    if assign.get("type").and_then(|v| v.as_str()) != Some("ASSIGNW") {
        return false;
    }
    let rhs_ok = assign
        .get("rhsp")
        .and_then(|v| v.as_array())
        .map(|arr| arr.len() == 1 && is_transparent_ref_node(&arr[0]))
        .unwrap_or(false);
    let lhs_ok = assign
        .get("lhsp")
        .and_then(|v| v.as_array())
        .map(|arr| arr.len() == 1 && is_transparent_ref_node(&arr[0]))
        .unwrap_or(false);
    rhs_ok && lhs_ok
}

fn subtree_has_mux(val: &Value) -> bool {
    match val {
        Value::Object(map) => {
            let t = map.get("type").and_then(|v| v.as_str()).unwrap_or("");
            if t == "CASE" || t == "CASECASEx" || t == "COND" {
                return true;
            }
            map.values().any(subtree_has_mux)
        }
        Value::Array(arr) => arr.iter().any(subtree_has_mux),
        _ => false,
    }
}

fn subtree_has_incomplete_if(val: &Value) -> bool {
    match val {
        Value::Object(map) => {
            let t = map.get("type").and_then(|v| v.as_str()).unwrap_or("");
            if t == "IF" {
                let has_else = map
                    .get("elsesp")
                    .and_then(|v| v.as_array())
                    .map(|a| !a.is_empty())
                    .unwrap_or(false);
                if !has_else {
                    return true;
                }
            }
            map.values().any(subtree_has_incomplete_if)
        }
        Value::Array(arr) => arr.iter().any(subtree_has_incomplete_if),
        _ => false,
    }
}

#[allow(clippy::too_many_arguments)]
fn collect_sensitivity(
    val: &Value,
    var_addr_map: &HashMap<String, String>,
    vars: &BTreeMap<String, AstVar>,
    scope_prefix: &str,
    clocks: &mut HashSet<String>,
    resets: &mut HashSet<String>,
    reset_active_low: &mut bool,
) {
    match val {
        Value::Object(map) => {
            let t = map.get("type").and_then(|v| v.as_str()).unwrap_or("");
            if t == "SENITEM" {
                let edge = map.get("edgeType").and_then(|v| v.as_str()).unwrap_or("");
                let mut hits = Vec::new();
                if let Some(sensp) = map.get("sensp") {
                    collect_var_accesses(
                        sensp,
                        None,
                        None,
                        None,
                        None,
                        var_addr_map,
                        vars,
                        scope_prefix,
                        &mut hits,
                    );
                }
                for h in hits {
                    if edge == "POSEDGE" || edge == "NEGEDGE" || edge == "POS" || edge == "NEG" {
                        if is_reset_name(&h.base_name) {
                            if edge == "NEGEDGE" || edge == "NEG" {
                                *reset_active_low = true;
                            }
                            resets.insert(h.base_name);
                        } else {
                            clocks.insert(h.base_name);
                        }
                    }
                }
            }
            for v in map.values() {
                collect_sensitivity(
                    v,
                    var_addr_map,
                    vars,
                    scope_prefix,
                    clocks,
                    resets,
                    reset_active_low,
                );
            }
        }
        Value::Array(arr) => {
            for item in arr {
                collect_sensitivity(
                    item,
                    var_addr_map,
                    vars,
                    scope_prefix,
                    clocks,
                    resets,
                    reset_active_low,
                );
            }
        }
        _ => {}
    }
}

fn child_stmt_lists<'a>(stmt: &'a Value) -> Vec<&'a Vec<Value>> {
    const LIST_KEYS: &[&str] = &["itemsp", "stmtsp", "thensp", "elsesp", "bodysp", "casesp"];
    let mut lists = Vec::new();
    for k in LIST_KEYS {
        if let Some(Value::Array(arr)) = stmt.get(*k) {
            if !arr.is_empty() {
                lists.push(arr);
            }
        }
    }
    lists
}

fn unwrap_ast_first(val: Option<&Value>) -> Option<&Value> {
    match val? {
        Value::Array(arr) => arr.first(),
        obj @ Value::Object(_) => Some(obj),
        _ => None,
    }
}

fn format_ast_expr(
    val: &Value,
    enum_by_const: &HashMap<u64, String>,
    depth: u8,
) -> String {
    if depth > 6 {
        return "...".to_string();
    }
    if let Some(arr) = val.as_array() {
        return arr
            .first()
            .map(|n| format_ast_expr(n, enum_by_const, depth))
            .unwrap_or_default();
    }
    let Some(map) = val.as_object() else {
        return String::new();
    };
    let t = map.get("type").and_then(|v| v.as_str()).unwrap_or("");
    match t {
        "VARREF" | "VARXREF" => map
            .get("name")
            .and_then(|v| v.as_str())
            .map(normalize_verilator_ident)
            .unwrap_or_default(),
        "CONST" => {
            let cname = map.get("name").and_then(|v| v.as_str()).unwrap_or("");
            if let Some(v) = parse_sv_const(cname) {
                if let Some(en) = enum_by_const.get(&v) {
                    return en.clone();
                }
            }
            cname.to_string()
        }
        "NOT" | "LOGNOT" => {
            let inner = unwrap_ast_first(map.get("lhsp"))
                .map(|n| format_ast_expr(n, enum_by_const, depth + 1))
                .unwrap_or_default();
            if inner.is_empty() { String::new() } else { format!("!{inner}") }
        }
        "CCAST" => unwrap_ast_first(map.get("lhsp"))
            .map(|n| format_ast_expr(n, enum_by_const, depth + 1))
            .unwrap_or_default(),
        "SEL" => {
            let from = unwrap_ast_first(map.get("fromp"))
                .map(|n| format_ast_expr(n, enum_by_const, depth + 1))
                .unwrap_or_default();
            let lsb = extract_const_idx(map.get("lsbp"));
            let w = map.get("widthConst").and_then(|v| v.as_u64()).unwrap_or(1);
            match (from.is_empty(), lsb, w) {
                (false, Some(l), 1) => format!("{from}[{l}]"),
                (false, Some(l), width) if width > 1 => format!("{from}[{}:{l}]", l + width - 1),
                _ => from,
            }
        }
        "EQ" | "NEQ" | "AND" | "OR" | "LOGAND" | "LOGOR" | "ADD" | "SUB" | "LT" | "GT" | "LTE" | "GTE" => {
            let op = match t {
                "EQ" => "==",
                "NEQ" => "!=",
                "AND" => "&",
                "OR" => "|",
                "LOGAND" => "&&",
                "LOGOR" => "||",
                "ADD" => "+",
                "SUB" => "-",
                "LT" => "<",
                "GT" => ">",
                "LTE" => "<=",
                "GTE" => ">=",
                _ => "?",
            };
            let l = unwrap_ast_first(map.get("lhsp"))
                .map(|n| format_ast_expr(n, enum_by_const, depth + 1))
                .unwrap_or_default();
            let r = unwrap_ast_first(map.get("rhsp"))
                .map(|n| format_ast_expr(n, enum_by_const, depth + 1))
                .unwrap_or_default();
            if l.is_empty() || r.is_empty() {
                String::new()
            } else {
                format!("{l} {op} {r}")
            }
        }
        _ => t.to_ascii_lowercase(),
    }
}

fn summarize_always_expr(stmtsp: Option<&Value>) -> Option<String> {
    let arr = stmtsp?.as_array()?;
    if arr.is_empty() {
        return None;
    }
    let empty_enum = HashMap::new();
    for st in arr.iter().take(2) {
        let t = st.get("type").and_then(|v| v.as_str()).unwrap_or("");
        if t == "ASSIGNW" || t == "ASSIGNDLY" || t == "ASSIGN" {
            let lhs = unwrap_ast_first(st.get("lhsp"))
                .map(|n| format_ast_expr(n, &empty_enum, 0))
                .unwrap_or_default();
            let rhs = unwrap_ast_first(st.get("rhsp"))
                .map(|n| format_ast_expr(n, &empty_enum, 0))
                .unwrap_or_default();
            if !lhs.is_empty() && !rhs.is_empty() {
                let s = format!("{lhs} = {rhs}");
                return Some(if s.len() > 48 {
                    format!("{}...", &s[..45])
                } else {
                    s
                });
            }
        }
    }
    None
}

#[allow(clippy::too_many_arguments)]
fn walk_fsm_stmts(
    stmts: &[Value],
    state_var: &str,
    enum_by_const: &HashMap<u64, String>,
    reset_vars: &HashSet<String>,
    var_addr_map: &HashMap<String, String>,
    files: &HashMap<String, String>,
    cur_state: Option<&str>,
    cond_stack: &[String],
    in_reset_branch: bool,
    out: &mut Vec<AstFsmTransition>,
) {
    let resolve_var_name = |node: &Value| -> String {
        let varp = node.get("varp").and_then(|v| v.as_str()).unwrap_or("");
        if !varp.is_empty() {
            if let Some(mapped) = var_addr_map.get(varp) {
                return mapped.clone();
            }
        }
        node.get("name")
            .and_then(|v| v.as_str())
            .map(normalize_verilator_ident)
            .unwrap_or_default()
    };

    let resolve_enum_val = |node: &Value| -> Option<String> {
        let t = node.get("type").and_then(|v| v.as_str()).unwrap_or("");
        if t == "CONST" {
            let cname = node.get("name").and_then(|v| v.as_str())?;
            if let Some(v) = parse_sv_const(cname) {
                return Some(enum_by_const.get(&v).cloned().unwrap_or_else(|| cname.to_string()));
            }
            return Some(cname.to_string());
        }
        if t == "CCAST" {
            if let Some(inner) = unwrap_ast_first(node.get("lhsp")) {
                if inner.get("type").and_then(|v| v.as_str()) == Some("CONST") {
                    let cname = inner.get("name").and_then(|v| v.as_str())?;
                    if let Some(v) = parse_sv_const(cname) {
                        return Some(enum_by_const.get(&v).cloned().unwrap_or_else(|| cname.to_string()));
                    }
                    return Some(cname.to_string());
                }
            }
        }
        None
    };

    for stmt in stmts {
        let st = stmt.get("type").and_then(|v| v.as_str()).unwrap_or("");
        match st {
            "BEGIN" | "GENBLOCK" => {
                for sub in child_stmt_lists(stmt) {
                    walk_fsm_stmts(
                        sub,
                        state_var,
                        enum_by_const,
                        reset_vars,
                        var_addr_map,
                        files,
                        cur_state,
                        cond_stack,
                        in_reset_branch,
                        out,
                    );
                }
            }
            "IF" => {
                let cond_str = unwrap_ast_first(stmt.get("condp"))
                    .map(|n| format_ast_expr(n, enum_by_const, 0))
                    .unwrap_or_default();
                let mut cond_vars = Vec::new();
                if let Some(cp) = stmt.get("condp") {
                    fn collect_names(v: &Value, map: &HashMap<String, String>, out: &mut Vec<String>) {
                        match v {
                            Value::Object(m) => {
                                if m.get("type").and_then(|x| x.as_str()) == Some("VARREF") {
                                    let vp = m.get("varp").and_then(|x| x.as_str()).unwrap_or("");
                                    let nm = map.get(vp).cloned().unwrap_or_else(|| {
                                        m.get("name").and_then(|x| x.as_str()).map(normalize_verilator_ident).unwrap_or_default()
                                    });
                                    out.push(nm);
                                }
                                for val in m.values() {
                                    collect_names(val, map, out);
                                }
                            }
                            Value::Array(a) => {
                                for it in a { collect_names(it, map, out); }
                            }
                            _ => {}
                        }
                    }
                    collect_names(cp, var_addr_map, &mut cond_vars);
                }
                let is_rst_cond = cond_vars.iter().any(|n| reset_vars.contains(n) || is_reset_name(n));
                let var_is_active_low = cond_vars.iter().any(|n| {
                    let l = n.to_ascii_lowercase();
                    l.ends_with("_n") || l.ends_with("rstn") || l.ends_with("_b") || l.contains("reset_n")
                });
                let trimmed_cond = cond_str.trim();
                let has_negation = trimmed_cond.starts_with('!')
                    || trimmed_cond.starts_with('~')
                    || trimmed_cond.contains("== 0")
                    || trimmed_cond.contains("=='0")
                    || trimmed_cond.contains("1'b0");
                let cond_asserts_reset = if var_is_active_low {
                    has_negation
                } else {
                    !has_negation
                };
                if let Some(Value::Array(then_list)) = stmt.get("thensp") {
                    let mut next_cond = cond_stack.to_vec();
                    let then_rst = in_reset_branch || (is_rst_cond && cond_asserts_reset);
                    if !cond_str.is_empty() && !is_rst_cond {
                        next_cond.push(cond_str.clone());
                    }
                    walk_fsm_stmts(
                        then_list,
                        state_var,
                        enum_by_const,
                        reset_vars,
                        var_addr_map,
                        files,
                        cur_state,
                        &next_cond,
                        then_rst,
                        out,
                    );
                }
                if let Some(Value::Array(else_list)) = stmt.get("elsesp") {
                    let mut next_cond = cond_stack.to_vec();
                    let else_rst = in_reset_branch || (is_rst_cond && !cond_asserts_reset);
                    if !cond_str.is_empty() && !is_rst_cond {
                        let neg = if let Some(s) = cond_str.strip_prefix('!') {
                            s.to_string()
                        } else {
                            format!("!({cond_str})")
                        };
                        next_cond.push(neg);
                    }
                    walk_fsm_stmts(
                        else_list,
                        state_var,
                        enum_by_const,
                        reset_vars,
                        var_addr_map,
                        files,
                        cur_state,
                        &next_cond,
                        else_rst,
                        out,
                    );
                }
            }
            "CASE" => {
                let expr_is_state = unwrap_ast_first(stmt.get("exprp"))
                    .map(|n| resolve_var_name(n) == state_var)
                    .unwrap_or(false);
                let items = stmt
                    .get("itemsp")
                    .or_else(|| stmt.get("casesp"))
                    .and_then(|v| v.as_array());
                if let Some(item_arr) = items {
                    for ci in item_arr {
                        let item_state = if expr_is_state {
                            unwrap_ast_first(ci.get("condsp"))
                                .and_then(resolve_enum_val)
                                .or_else(|| Some("default".to_string()))
                        } else {
                            cur_state.map(|s| s.to_string())
                        };
                        for sub in child_stmt_lists(ci) {
                            walk_fsm_stmts(
                                sub,
                                state_var,
                                enum_by_const,
                                reset_vars,
                                var_addr_map,
                                files,
                                item_state.as_deref(),
                                cond_stack,
                                in_reset_branch,
                                out,
                            );
                        }
                    }
                }
            }
            "ASSIGN" | "ASSIGNDLY" | "ASSIGNW" => {
                let writes_state = unwrap_ast_first(stmt.get("lhsp"))
                    .map(|n| resolve_var_name(n) == state_var)
                    .unwrap_or(false);
                if writes_state {
                    if let Some(rhs) = unwrap_ast_first(stmt.get("rhsp")) {
                        if let Some(to_state) = resolve_enum_val(rhs) {
                            let from = if in_reset_branch {
                                "RESET".to_string()
                            } else {
                                cur_state.unwrap_or("*").to_string()
                            };
                            let loc = stmt.get("loc").and_then(|v| v.as_str()).unwrap_or("");
                            let (_, line) = parse_loc(loc, files);
                            out.push(AstFsmTransition {
                                from_state: from,
                                to_state,
                                condition: cond_stack.join(" && "),
                                line,
                                is_reset: in_reset_branch,
                            });
                        }
                    }
                }
            }
            _ => {}
        }
    }
}

fn extract_fsm_graph(
    stmtsp: Option<&Value>,
    writes: &[VarAccess],
    vars: &BTreeMap<String, AstVar>,
    reset_vars: &HashSet<String>,
    var_addr_map: &HashMap<String, String>,
    files: &HashMap<String, String>,
) -> Option<AstFsmGraph> {
    let stmts = stmtsp?.as_array()?;
    let enum_var = writes
        .iter()
        .find_map(|w| vars.get(&w.base_name).filter(|v| v.is_enum && !v.enum_items.is_empty()))?;

    let mut enum_by_const: HashMap<u64, String> = HashMap::new();
    for (iname, cval) in &enum_var.enum_items {
        if let Some(num) = parse_sv_const(cval) {
            enum_by_const.insert(num, iname.clone());
        }
    }

    let mut raw_transitions = Vec::new();
    walk_fsm_stmts(
        stmts,
        &enum_var.name,
        &enum_by_const,
        reset_vars,
        var_addr_map,
        files,
        None,
        &[],
        false,
        &mut raw_transitions,
    );

    if raw_transitions.is_empty() {
        return None;
    }

    let mut dedup_trans: Vec<AstFsmTransition> = Vec::new();
    let mut seen: HashSet<(String, String, String)> = HashSet::new();
    for tr in raw_transitions {
        if seen.insert((tr.from_state.clone(), tr.to_state.clone(), tr.condition.clone())) {
            dedup_trans.push(tr);
        }
    }

    Some(AstFsmGraph {
        state_var: enum_var.name.clone(),
        states: enum_var.enum_items.clone(),
        transitions: dedup_trans,
    })
}

fn extend_scope_prefix(scope_prefix: &str, blk_name: &str) -> String {
    let norm = normalize_verilator_ident(blk_name);
    if norm.is_empty() || norm.starts_with("__") {
        scope_prefix.to_string()
    } else if scope_prefix.is_empty() {
        norm
    } else {
        format!("{scope_prefix}.{norm}")
    }
}

pub fn parse_verilator_json(
    tree_path: &Path,
    meta_path: &Path,
    preferred_top: &str,
) -> Result<ParsedDesignAst, String> {
    let tree_str = fs::read_to_string(tree_path)
        .map_err(|e| format!("Failed to read {}: {e}", tree_path.display()))?;
    let meta_str = fs::read_to_string(meta_path)
        .map_err(|e| format!("Failed to read {}: {e}", meta_path.display()))?;

    let tree: Value =
        serde_json::from_str(&tree_str).map_err(|e| format!("Invalid tree JSON: {e}"))?;
    let meta: Value =
        serde_json::from_str(&meta_str).map_err(|e| format!("Invalid meta JSON: {e}"))?;

    let mut files: HashMap<String, String> = HashMap::new();
    if let Some(file_obj) = meta.get("files").and_then(|v| v.as_object()) {
        for (id, entry) in file_obj {
            if let Some(fname) = entry
                .get("realpath")
                .or_else(|| entry.get("filename"))
                .and_then(|v| v.as_str())
            {
                files.insert(id.clone(), fname.to_string());
            }
        }
    }

    let mut raw_types: HashMap<String, &Value> = HashMap::new();
    if let Some(misc) = tree.get("miscsp").and_then(|v| v.as_array()) {
        for m in misc {
            if m.get("type").and_then(|v| v.as_str()) == Some("TYPETABLE") {
                if let Some(types) = m.get("typesp").and_then(|v| v.as_array()) {
                    for ty in types {
                        if let Some(addr) = ty.get("addr").and_then(|v| v.as_str()) {
                            raw_types.insert(addr.to_string(), ty);
                        }
                    }
                }
            }
        }
    }

    let mut modules_by_addr: HashMap<String, AstModule> = HashMap::new();
    let mut modules_by_name: HashMap<String, String> = HashMap::new();

    if let Some(modules) = tree.get("modulesp").and_then(|v| v.as_array()) {
        for mod_val in modules {
            let m_type = mod_val.get("type").and_then(|v| v.as_str()).unwrap_or("");
            if m_type != "MODULE" && m_type != "IFACE" {
                continue;
            }
            let is_interface = m_type == "IFACE";
            let addr = mod_val
                .get("addr")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            let name = mod_val
                .get("name")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            if name.is_empty() || name.starts_with("__") || name == "$unit" {
                continue;
            }
            let orig_name = mod_val
                .get("origName")
                .and_then(|v| v.as_str())
                .unwrap_or(&name)
                .to_string();
            let level = mod_val.get("level").and_then(|v| v.as_u64()).unwrap_or(99) as u32;
            let loc = mod_val.get("loc").and_then(|v| v.as_str()).unwrap_or("");
            let (file_path, line) = parse_loc(loc, &files);

            let mut vars: BTreeMap<String, AstVar> = BTreeMap::new();
            let mut var_addr_map: HashMap<String, String> = HashMap::new();
            let mut cells: Vec<AstCell> = Vec::new();
            let mut always_blocks: Vec<AstAlways> = Vec::new();
            let mut detected_clocks: HashSet<String> = HashSet::new();
            let mut detected_resets: HashSet<String> = HashSet::new();

            // Pass 1: collect all VAR declarations across hierarchy / generate blocks
            #[allow(clippy::too_many_arguments)]
            fn collect_vars_pass(
                stmts: &[Value],
                scope_prefix: &str,
                files: &HashMap<String, String>,
                raw_types: &HashMap<String, &Value>,
                vars: &mut BTreeMap<String, AstVar>,
                var_addr_map: &mut HashMap<String, String>,
            ) {
                for stmt in stmts {
                    let st = stmt.get("type").and_then(|v| v.as_str()).unwrap_or("");
                    match st {
                        "GENBLOCK" | "BEGIN" | "GENIF" | "GENFOR" | "GENCASE" => {
                            let blk_name = stmt.get("name").and_then(|v| v.as_str()).unwrap_or("");
                            let next_prefix = extend_scope_prefix(scope_prefix, blk_name);
                            for sub_list in child_stmt_lists(stmt) {
                                collect_vars_pass(
                                    sub_list,
                                    &next_prefix,
                                    files,
                                    raw_types,
                                    vars,
                                    var_addr_map,
                                );
                            }
                        }
                        "IF" | "CASE" | "CASEITEM" | "ALWAYS" | "INITIAL" => {
                            for sub_list in child_stmt_lists(stmt) {
                                collect_vars_pass(
                                    sub_list,
                                    scope_prefix,
                                    files,
                                    raw_types,
                                    vars,
                                    var_addr_map,
                                );
                            }
                        }
                        "VAR" => {
                            let raw_vname = stmt.get("name").and_then(|v| v.as_str()).unwrap_or("");
                            if raw_vname.is_empty() || raw_vname.starts_with("__") {
                                continue;
                            }
                            if stmt
                                .get("isUsedLoopIdx")
                                .and_then(|v| v.as_bool())
                                .unwrap_or(false)
                            {
                                continue;
                            }
                            let leaf_name = normalize_verilator_ident(raw_vname);
                            let vaddr = stmt
                                .get("addr")
                                .and_then(|v| v.as_str())
                                .unwrap_or("")
                                .to_string();
                            let var_type =
                                stmt.get("varType").and_then(|v| v.as_str()).unwrap_or("");
                            let is_param = stmt
                                .get("isParam")
                                .and_then(|v| v.as_bool())
                                .unwrap_or(false)
                                || var_type == "GPARAM"
                                || var_type == "LPARAM"
                                || var_type == "GENVAR";
                            let is_iface_ref = var_type == "IFACEREF";
                            let dir_str = stmt
                                .get("direction")
                                .and_then(|v| v.as_str())
                                .unwrap_or("NONE");
                            let dir = match dir_str {
                                "INPUT" => VarDir::Input,
                                "OUTPUT" => VarDir::Output,
                                "INOUT" => VarDir::Inout,
                                _ => VarDir::None,
                            };
                            let is_primary_io = stmt
                                .get("isPrimaryIO")
                                .and_then(|v| v.as_bool())
                                .unwrap_or(false);
                            let is_port = dir != VarDir::None || var_type == "PORT";
                            let dtypep =
                                stmt.get("dtypep").and_then(|v| v.as_str()).unwrap_or("");
                            let type_info = resolve_type(dtypep, raw_types, 0);
                            let vloc = stmt.get("loc").and_then(|v| v.as_str()).unwrap_or("");
                            let (vf, vl) = parse_loc(vloc, files);

                            let scoped_name = if scope_prefix.is_empty()
                                || is_port
                                || leaf_name.contains('.')
                            {
                                leaf_name.clone()
                            } else {
                                format!("{scope_prefix}.{leaf_name}")
                            };

                            if !vaddr.is_empty() {
                                var_addr_map.insert(vaddr.clone(), scoped_name.clone());
                            }

                            let clk_flag = is_clock_name(&leaf_name) && type_info.width == 1;
                            let rst_flag = is_reset_name(&leaf_name) && type_info.width == 1;

                            vars.insert(
                                scoped_name.clone(),
                                AstVar {
                                    addr: vaddr,
                                    name: scoped_name,
                                    orig_name: leaf_name,
                                    scope_prefix: scope_prefix.to_string(),
                                    dtype_name: type_info.dtype_name,
                                    struct_members: type_info.struct_members,
                                    enum_items: type_info.enum_items,
                                    dir,
                                    is_primary_io,
                                    is_port,
                                    is_param,
                                    width: type_info.width.max(1),
                                    is_enum: type_info.is_enum,
                                    is_struct: type_info.is_struct,
                                    is_unpacked_array: type_info.is_unpacked_array,
                                    array_len: type_info.array_len,
                                    is_memory: type_info.is_memory,
                                    is_iface_ref,
                                    is_clock: clk_flag,
                                    is_reset: rst_flag,
                                    file_path: vf,
                                    line: vl,
                                },
                            );
                        }
                        _ => {}
                    }
                }
            }

            fn unwrap_combinational_stmts<'a>(body: &'a Value) -> Option<&'a [Value]> {
                let arr = body.as_array()?;
                if arr.len() == 1 && arr[0].get("type").and_then(|v| v.as_str()) == Some("BEGIN") {
                    if let Some(inner) = arr[0].get("stmtsp").and_then(|v| v.as_array()) {
                        let has_local_var = inner.iter().any(|s| {
                            matches!(
                                s.get("type").and_then(|v| v.as_str()),
                                Some("VAR" | "FOR" | "WHILE")
                            )
                        });
                        if !has_local_var && inner.len() >= 2 {
                            return Some(inner.as_slice());
                        }
                    }
                }
                if arr.len() >= 2 {
                    Some(arr.as_slice())
                } else {
                    None
                }
            }

            fn split_independent_comb_components<'a>(
                stmts: &'a [Value],
                var_addr_map: &HashMap<String, String>,
                vars: &BTreeMap<String, AstVar>,
                scope_prefix: &str,
            ) -> Option<Vec<Vec<&'a Value>>> {
                if stmts.len() < 2 {
                    return None;
                }
                let mut per_stmt_writes: Vec<HashSet<String>> = Vec::with_capacity(stmts.len());
                let mut per_stmt_reads: Vec<HashSet<String>> = Vec::with_capacity(stmts.len());
                for s in stmts {
                    let mut hits = Vec::new();
                    collect_var_accesses(
                        s,
                        None,
                        None,
                        None,
                        None,
                        var_addr_map,
                        vars,
                        scope_prefix,
                        &mut hits,
                    );
                    let deduped = dedup_accesses(hits);
                    let w: HashSet<String> = deduped
                        .iter()
                        .filter(|h| h.is_write)
                        .map(|h| h.base_name.clone())
                        .collect();
                    let r: HashSet<String> = deduped
                        .iter()
                        .filter(|h| h.is_read && !h.is_write)
                        .map(|h| h.base_name.clone())
                        .collect();
                    if w.is_empty() {
                        return None;
                    }
                    per_stmt_writes.push(w);
                    per_stmt_reads.push(r);
                }

                let n = stmts.len();
                let mut parent: Vec<usize> = (0..n).collect();
                fn find(p: &mut [usize], mut x: usize) -> usize {
                    while p[x] != x {
                        p[x] = p[p[x]];
                        x = p[x];
                    }
                    x
                }
                fn union(p: &mut [usize], a: usize, b: usize) {
                    let ra = find(p, a);
                    let rb = find(p, b);
                    if ra != rb {
                        p[rb] = ra;
                    }
                }

                for i in 0..n {
                    for j in (i + 1)..n {
                        let shared_w = !per_stmt_writes[i].is_disjoint(&per_stmt_writes[j]);
                        let dep_ij = !per_stmt_writes[i].is_disjoint(&per_stmt_reads[j]);
                        let dep_ji = !per_stmt_writes[j].is_disjoint(&per_stmt_reads[i]);
                        if shared_w || dep_ij || dep_ji {
                            union(&mut parent, i, j);
                        }
                    }
                }

                let mut groups: BTreeMap<usize, Vec<&'a Value>> = BTreeMap::new();
                for (idx, s) in stmts.iter().enumerate() {
                    let root = find(&mut parent, idx);
                    groups.entry(root).or_default().push(s);
                }
                if groups.len() <= 1 {
                    return None;
                }
                Some(groups.into_values().collect())
            }

            // Pass 2: collect all CELL, ALWAYS, INITIAL blocks resolving varp + generate scopes
            #[allow(clippy::too_many_arguments)]
            fn collect_nodes_pass(
                stmts: &[Value],
                scope_prefix: &str,
                files: &HashMap<String, String>,
                raw_types: &HashMap<String, &Value>,
                vars: &BTreeMap<String, AstVar>,
                var_addr_map: &HashMap<String, String>,
                cells: &mut Vec<AstCell>,
                always_blocks: &mut Vec<AstAlways>,
                detected_clocks: &mut HashSet<String>,
                detected_resets: &mut HashSet<String>,
            ) {
                for stmt in stmts {
                    let st = stmt.get("type").and_then(|v| v.as_str()).unwrap_or("");
                    match st {
                        "GENBLOCK" | "BEGIN" | "GENIF" | "GENFOR" | "GENCASE" => {
                            let blk_name = stmt.get("name").and_then(|v| v.as_str()).unwrap_or("");
                            let next_prefix = extend_scope_prefix(scope_prefix, blk_name);
                            for sub_list in child_stmt_lists(stmt) {
                                collect_nodes_pass(
                                    sub_list,
                                    &next_prefix,
                                    files,
                                    raw_types,
                                    vars,
                                    var_addr_map,
                                    cells,
                                    always_blocks,
                                    detected_clocks,
                                    detected_resets,
                                );
                            }
                        }
                        "IF" | "CASE" | "CASEITEM" => {
                            for sub_list in child_stmt_lists(stmt) {
                                collect_nodes_pass(
                                    sub_list,
                                    scope_prefix,
                                    files,
                                    raw_types,
                                    vars,
                                    var_addr_map,
                                    cells,
                                    always_blocks,
                                    detected_clocks,
                                    detected_resets,
                                );
                            }
                        }
                        "CELL" => {
                            let raw_inst = normalize_verilator_ident(
                                stmt.get("name").and_then(|v| v.as_str()).unwrap_or(""),
                            );
                            let inst_name = if scope_prefix.is_empty() {
                                raw_inst
                            } else {
                                format!("{scope_prefix}.{raw_inst}")
                            };
                            let mod_name = stmt
                                .get("modName")
                                .and_then(|v| v.as_str())
                                .unwrap_or("")
                                .to_string();
                            let mod_addr = stmt
                                .get("modp")
                                .and_then(|v| v.as_str())
                                .unwrap_or("")
                                .to_string();
                            let cloc = stmt.get("loc").and_then(|v| v.as_str()).unwrap_or("");
                            let (cf, cl) = parse_loc(cloc, files);

                            let mut pins = Vec::new();
                            if let Some(pin_arr) = stmt.get("pinsp").and_then(|v| v.as_array()) {
                                for pin in pin_arr {
                                    let pin_name = normalize_verilator_ident(
                                        pin.get("name").and_then(|v| v.as_str()).unwrap_or(""),
                                    );
                                    let mut raw_hits = Vec::new();
                                    let mut tie_off = None;
                                    if let Some(exprp) = pin.get("exprp") {
                                        collect_var_accesses(
                                            exprp,
                                            None,
                                            None,
                                            None,
                                            None,
                                            var_addr_map,
                                            vars,
                                            scope_prefix,
                                            &mut raw_hits,
                                        );
                                        if raw_hits.is_empty() {
                                            tie_off = extract_pin_const_tie_off(exprp, raw_types);
                                        }
                                    }
                                    pins.push(AstPin {
                                        pin_name,
                                        connections: dedup_accesses(raw_hits),
                                        tie_off,
                                    });
                                }
                            }
                            cells.push(AstCell {
                                inst_name,
                                mod_name,
                                mod_addr,
                                file_path: cf,
                                line: cl,
                                pins,
                            });
                        }
                        "ALWAYS" | "INITIAL" => {
                            let kw = if st == "INITIAL" {
                                "initial"
                            } else {
                                stmt.get("keyword")
                                    .and_then(|v| v.as_str())
                                    .unwrap_or("always")
                            };
                            let aloc = stmt.get("loc").and_then(|v| v.as_str()).unwrap_or("");
                            let (af, al) = parse_loc(aloc, files);

                            let mut raw_hits = Vec::new();
                            let mut clks = HashSet::new();
                            let mut rsts = HashSet::new();
                            let mut reset_active_low = false;

                            if let Some(senses) = stmt.get("sensesp") {
                                collect_sensitivity(
                                    senses,
                                    var_addr_map,
                                    vars,
                                    scope_prefix,
                                    &mut clks,
                                    &mut rsts,
                                    &mut reset_active_low,
                                );
                            }
                            if let Some(sentree) = stmt.get("sentreep") {
                                collect_sensitivity(
                                    sentree,
                                    var_addr_map,
                                    vars,
                                    scope_prefix,
                                    &mut clks,
                                    &mut rsts,
                                    &mut reset_active_low,
                                );
                            }
                            if let Some(body) = stmt.get("stmtsp") {
                                collect_var_accesses(
                                    body,
                                    None,
                                    None,
                                    None,
                                    None,
                                    var_addr_map,
                                    vars,
                                    scope_prefix,
                                    &mut raw_hits,
                                );
                            }

                            let kind = match kw {
                                "initial" => "initial".to_string(),
                                "always_ff" => "always_ff".to_string(),
                                "always_latch" => "always_latch".to_string(),
                                "cont_assign" => "cont_assign".to_string(),
                                "always_comb" => {
                                    let is_mux = stmt
                                        .get("stmtsp")
                                        .map(subtree_has_mux)
                                        .unwrap_or(false);
                                    if is_mux {
                                        "always_mux".to_string()
                                    } else {
                                        "always_comb".to_string()
                                    }
                                }
                                _ => {
                                    if !clks.is_empty() {
                                        "always_ff".to_string()
                                    } else if stmt
                                        .get("stmtsp")
                                        .map(subtree_has_incomplete_if)
                                        .unwrap_or(false)
                                    {
                                        "always_latch".to_string()
                                    } else if stmt.get("stmtsp").map(subtree_has_mux).unwrap_or(false) {
                                        "always_mux".to_string()
                                    } else {
                                        "always".to_string()
                                    }
                                }
                            };

                            for c in &clks {
                                detected_clocks.insert(c.clone());
                            }
                            for r in &rsts {
                                detected_resets.insert(r.clone());
                            }

                            // Split disjoint top-level combinational statements (e.g., independent case muxes in one always_comb)
                            let is_pure_comb = kind == "always_comb"
                                || kind == "always_mux"
                                || (kind == "always" && clks.is_empty());
                            let split_groups = if is_pure_comb {
                                stmt.get("stmtsp")
                                    .and_then(unwrap_combinational_stmts)
                                    .and_then(|arr| {
                                        split_independent_comb_components(
                                            arr,
                                            var_addr_map,
                                            vars,
                                            scope_prefix,
                                        )
                                    })
                            } else {
                                None
                            };

                            if let Some(groups) = split_groups {
                                for grp in groups {
                                    let grp_val = Value::Array(grp.iter().map(|v| (*v).clone()).collect());
                                    let mut sub_hits = Vec::new();
                                    collect_var_accesses(
                                        &grp_val,
                                        None,
                                        None,
                                        None,
                                        None,
                                        var_addr_map,
                                        vars,
                                        scope_prefix,
                                        &mut sub_hits,
                                    );
                                    let sub_dedup = dedup_accesses(sub_hits);
                                    let sub_writes: Vec<VarAccess> =
                                        sub_dedup.iter().filter(|h| h.is_write).cloned().collect();
                                    let sub_reads: Vec<VarAccess> = sub_dedup
                                        .into_iter()
                                        .filter(|h| h.is_read && !h.is_write)
                                        .collect();
                                    let (sf, sl) = grp
                                        .first()
                                        .and_then(|v| v.get("loc").and_then(|l| l.as_str()))
                                        .map(|l| parse_loc(l, files))
                                        .filter(|(f, l)| !f.is_empty() && *l > 0)
                                        .unwrap_or_else(|| (af.clone(), al));
                                    let sub_kind = if kind == "always_mux"
                                        && !subtree_has_mux(&grp_val)
                                    {
                                        "always_comb".to_string()
                                    } else {
                                        kind.clone()
                                    };
                                    let sub_fsm = if st != "INITIAL" && sub_kind != "cont_assign" {
                                        extract_fsm_graph(
                                            Some(&grp_val),
                                            &sub_writes,
                                            vars,
                                            &rsts,
                                            var_addr_map,
                                            files,
                                        )
                                    } else {
                                        None
                                    };
                                    let sub_expr = summarize_always_expr(Some(&grp_val));
                                    always_blocks.push(AstAlways {
                                        id: always_blocks.len(),
                                        kind: sub_kind,
                                        scope_prefix: scope_prefix.to_string(),
                                        file_path: sf,
                                        line: sl,
                                        reads: sub_reads,
                                        writes: sub_writes,
                                        clock_vars: Vec::new(),
                                        reset_vars: Vec::new(),
                                        reset_active_low,
                                        is_simple_alias: false,
                                        fsm_graph: sub_fsm,
                                        expr_summary: sub_expr,
                                    });
                                }
                            } else {
                                let deduped = dedup_accesses(raw_hits);
                                let writes: Vec<VarAccess> =
                                    deduped.iter().filter(|h| h.is_write).cloned().collect();
                                let reads: Vec<VarAccess> = deduped
                                    .into_iter()
                                    .filter(|h| h.is_read && !h.is_write)
                                    .collect();
                                let is_simple_alias = kind == "cont_assign"
                                    && check_simple_alias(stmt.get("stmtsp"), &reads, &writes);
                                let fsm_graph = if st != "INITIAL" && kind != "cont_assign" {
                                    extract_fsm_graph(
                                        stmt.get("stmtsp"),
                                        &writes,
                                        vars,
                                        &rsts,
                                        var_addr_map,
                                        files,
                                    )
                                } else {
                                    None
                                };
                                let expr_summary = summarize_always_expr(stmt.get("stmtsp"));

                                always_blocks.push(AstAlways {
                                    id: always_blocks.len(),
                                    kind,
                                    scope_prefix: scope_prefix.to_string(),
                                    file_path: af,
                                    line: al,
                                    reads,
                                    writes,
                                    clock_vars: clks.into_iter().collect(),
                                    reset_vars: rsts.into_iter().collect(),
                                    reset_active_low,
                                    is_simple_alias,
                                    fsm_graph,
                                    expr_summary,
                                });
                            }
                        }
                        _ => {}
                    }
                }
            }

            if let Some(stmts) = mod_val.get("stmtsp").and_then(|v| v.as_array()) {
                collect_vars_pass(stmts, "", &files, &raw_types, &mut vars, &mut var_addr_map);
                collect_nodes_pass(
                    stmts,
                    "",
                    &files,
                    &raw_types,
                    &vars,
                    &var_addr_map,
                    &mut cells,
                    &mut always_blocks,
                    &mut detected_clocks,
                    &mut detected_resets,
                );
            }

            for cname in detected_clocks {
                if let Some(v) = vars.get_mut(&cname) {
                    v.is_clock = true;
                }
            }
            for rname in detected_resets {
                if let Some(v) = vars.get_mut(&rname) {
                    v.is_reset = true;
                }
            }

            modules_by_name.insert(name.clone(), addr.clone());
            modules_by_addr.insert(
                addr.clone(),
                AstModule {
                    addr,
                    name,
                    orig_name,
                    is_interface,
                    level,
                    file_path,
                    line,
                    vars,
                    cells,
                    always_blocks,
                },
            );
        }
    }

    let top_module = if !preferred_top.is_empty() && modules_by_name.contains_key(preferred_top) {
        preferred_top.to_string()
    } else {
        modules_by_addr
            .values()
            .filter(|m| !m.is_interface)
            .min_by_key(|m| m.level)
            .map(|m| m.name.clone())
            .unwrap_or_else(|| preferred_top.to_string())
    };

    Ok(ParsedDesignAst {
        top_module,
        modules_by_addr,
        modules_by_name,
        files,
    })
}
