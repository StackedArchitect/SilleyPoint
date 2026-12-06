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
pub struct AstTypeInfo {
    pub width: u32,
    pub is_enum: bool,
    pub is_struct: bool,
    pub is_unpacked_array: bool,
    pub array_len: u32,
    pub is_memory: bool,
    pub dtype_name: String,
}

#[derive(Debug, Clone)]
pub struct AstVar {
    #[allow(dead_code)]
    pub addr: String,
    pub name: String,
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
    /// Optional constant slice suffix like `"[0]"` or `"[7:0]"`.
    pub slice: Option<String>,
    /// If this came from a VARXREF (`iface.member`), stores `(iface_inst, member)`.
    pub iface_ref: Option<(String, String)>,
    pub is_read: bool,
    pub is_write: bool,
}

impl VarAccess {
    pub fn scoped_net_name(&self) -> String {
        match &self.slice {
            Some(s) => format!("{}{}", self.base_name, s),
            None => self.base_name.clone(),
        }
    }
}

#[derive(Debug, Clone)]
pub struct AstPin {
    pub pin_name: String,
    pub connections: Vec<VarAccess>,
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
pub struct AstAlways {
    pub id: usize,
    pub kind: String, // "always_ff" | "always_comb" | "cont_assign" | "always"
    pub file_path: String,
    pub line: u32,
    pub reads: Vec<VarAccess>,
    pub writes: Vec<VarAccess>,
    pub clock_vars: Vec<String>,
    pub reset_vars: Vec<String>,
    pub is_simple_alias: bool,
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

fn parse_sv_const(name: &str) -> Option<u64> {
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
        is_struct: false,
        is_unpacked_array: false,
        array_len: 1,
        is_memory: false,
        dtype_name: name,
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
            AstTypeInfo {
                width: sub.as_ref().map(|s| s.width).unwrap_or(1),
                is_enum: true,
                ..default_type_info(name)
            }
        }
        "STRUCTDTYPE" | "UNIONDTYPE" => {
            let width = node
                .get("width")
                .and_then(|v| v.as_u64())
                .map(|w| w as u32)
                .unwrap_or(1);
            AstTypeInfo {
                width,
                is_struct: true,
                ..default_type_info(name)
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
            AstTypeInfo {
                width: sub.as_ref().map(|s| s.width).unwrap_or(1) * mult,
                is_struct: sub.as_ref().map(|s| s.is_struct).unwrap_or(false),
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
                is_struct: sub.as_ref().map(|s| s.is_struct).unwrap_or(false),
                is_unpacked_array: true,
                array_len,
                is_memory: array_len > 4,
                dtype_name: name,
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

fn collect_var_accesses(
    val: &Value,
    active_slice: Option<&str>,
    hits: &mut Vec<VarAccess>,
) {
    match val {
        Value::Object(map) => {
            let t = map.get("type").and_then(|v| v.as_str()).unwrap_or("");
            match t {
                "VARREF" => {
                    if let Some(name) = map.get("name").and_then(|v| v.as_str()) {
                        let access = map.get("access").and_then(|v| v.as_str()).unwrap_or("RD");
                        hits.push(VarAccess {
                            base_name: name.to_string(),
                            slice: active_slice.map(|s| s.to_string()),
                            iface_ref: None,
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
                        let base_name = if dotted.is_empty() {
                            member.to_string()
                        } else {
                            format!("{dotted}.{member}")
                        };
                        let iface_ref = if dotted.is_empty() {
                            None
                        } else {
                            Some((dotted.to_string(), member.to_string()))
                        };
                        hits.push(VarAccess {
                            base_name,
                            slice: active_slice.map(|s| s.to_string()),
                            iface_ref,
                            is_read: access.contains("RD"),
                            is_write: access.contains("WR"),
                        });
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
                            hits,
                        );
                    }
                    if slice_str.is_none() {
                        if let Some(lsbp) = map.get("lsbp") {
                            collect_var_accesses(lsbp, None, hits);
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
                            hits,
                        );
                    }
                    if idx_opt.is_none() {
                        if let Some(bitp) = map.get("bitp") {
                            collect_var_accesses(bitp, None, hits);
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
                collect_var_accesses(v, None, hits);
            }
        }
        Value::Array(arr) => {
            for item in arr {
                collect_var_accesses(item, active_slice, hits);
            }
        }
        _ => {}
    }
}

fn dedup_accesses(raw: Vec<VarAccess>) -> Vec<VarAccess> {
    let mut map: BTreeMap<(String, Option<String>), VarAccess> = BTreeMap::new();
    for hit in raw {
        let key = (hit.base_name.clone(), hit.slice.clone());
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
        "VARREF" | "VARXREF" | "SEL" | "ARRAYSEL" => true,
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

fn collect_sensitivity(
    val: &Value,
    clocks: &mut HashSet<String>,
    resets: &mut HashSet<String>,
) {
    match val {
        Value::Object(map) => {
            let t = map.get("type").and_then(|v| v.as_str()).unwrap_or("");
            if t == "SENITEM" {
                let edge = map.get("edgeType").and_then(|v| v.as_str()).unwrap_or("");
                let mut hits = Vec::new();
                if let Some(sensp) = map.get("sensp") {
                    collect_var_accesses(sensp, None, &mut hits);
                }
                for h in hits {
                    if edge == "POSEDGE" || edge == "NEGEDGE" {
                        if is_reset_name(&h.base_name) {
                            resets.insert(h.base_name);
                        } else {
                            clocks.insert(h.base_name);
                        }
                    }
                }
            }
            for v in map.values() {
                collect_sensitivity(v, clocks, resets);
            }
        }
        Value::Array(arr) => {
            for item in arr {
                collect_sensitivity(item, clocks, resets);
            }
        }
        _ => {}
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
            let mut cells: Vec<AstCell> = Vec::new();
            let mut always_blocks: Vec<AstAlways> = Vec::new();
            let mut detected_clocks: HashSet<String> = HashSet::new();
            let mut detected_resets: HashSet<String> = HashSet::new();

            #[allow(clippy::too_many_arguments)]
            fn visit_stmt_list(
                stmts: &[Value],
                scope_prefix: &str,
                files: &HashMap<String, String>,
                raw_types: &HashMap<String, &Value>,
                vars: &mut BTreeMap<String, AstVar>,
                cells: &mut Vec<AstCell>,
                always_blocks: &mut Vec<AstAlways>,
                detected_clocks: &mut HashSet<String>,
                detected_resets: &mut HashSet<String>,
            ) {
                for stmt in stmts {
                    let st = stmt.get("type").and_then(|v| v.as_str()).unwrap_or("");
                    match st {
                        "GENBLOCK" | "BEGIN" => {
                            let blk_name = stmt
                                .get("name")
                                .and_then(|v| v.as_str())
                                .unwrap_or("");
                            let next_prefix = if blk_name.is_empty() {
                                scope_prefix.to_string()
                            } else if scope_prefix.is_empty() {
                                blk_name.to_string()
                            } else {
                                format!("{scope_prefix}.{blk_name}")
                            };
                            if let Some(items) = stmt.get("itemsp").and_then(|v| v.as_array()) {
                                visit_stmt_list(
                                    items,
                                    &next_prefix,
                                    files,
                                    raw_types,
                                    vars,
                                    cells,
                                    always_blocks,
                                    detected_clocks,
                                    detected_resets,
                                );
                            }
                            if let Some(sub_stmts) = stmt.get("stmtsp").and_then(|v| v.as_array()) {
                                visit_stmt_list(
                                    sub_stmts,
                                    &next_prefix,
                                    files,
                                    raw_types,
                                    vars,
                                    cells,
                                    always_blocks,
                                    detected_clocks,
                                    detected_resets,
                                );
                            }
                        }
                        "VAR" => {
                            let vname = stmt
                                .get("name")
                                .and_then(|v| v.as_str())
                                .unwrap_or("")
                                .to_string();
                            if vname.is_empty() || vname.starts_with("__") {
                                continue;
                            }
                            let vaddr = stmt
                                .get("addr")
                                .and_then(|v| v.as_str())
                                .unwrap_or("")
                                .to_string();
                            let var_type = stmt
                                .get("varType")
                                .and_then(|v| v.as_str())
                                .unwrap_or("");
                            let is_param = stmt
                                .get("isParam")
                                .and_then(|v| v.as_bool())
                                .unwrap_or(false)
                                || var_type == "GPARAM"
                                || var_type == "LPARAM";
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
                            let dtypep = stmt
                                .get("dtypep")
                                .and_then(|v| v.as_str())
                                .unwrap_or("");
                            let type_info = resolve_type(dtypep, raw_types, 0);
                            let vloc = stmt.get("loc").and_then(|v| v.as_str()).unwrap_or("");
                            let (vf, vl) = parse_loc(vloc, files);

                            let clk_flag = is_clock_name(&vname) && type_info.width == 1;
                            let rst_flag = is_reset_name(&vname) && type_info.width == 1;

                            vars.insert(
                                vname.clone(),
                                AstVar {
                                    addr: vaddr,
                                    name: vname,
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
                        "CELL" => {
                            let raw_inst = stmt
                                .get("name")
                                .and_then(|v| v.as_str())
                                .unwrap_or("")
                                .to_string();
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
                                    let pin_name = pin
                                        .get("name")
                                        .and_then(|v| v.as_str())
                                        .unwrap_or("")
                                        .to_string();
                                    let mut raw_hits = Vec::new();
                                    if let Some(exprp) = pin.get("exprp") {
                                        collect_var_accesses(exprp, None, &mut raw_hits);
                                    }
                                    pins.push(AstPin {
                                        pin_name,
                                        connections: dedup_accesses(raw_hits),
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
                        "ALWAYS" => {
                            let kw = stmt
                                .get("keyword")
                                .and_then(|v| v.as_str())
                                .unwrap_or("always");
                            let kind = match kw {
                                "always_ff" => "always_ff",
                                "always_comb" => "always_comb",
                                "cont_assign" => "cont_assign",
                                _ => "always",
                            }
                            .to_string();
                            let aloc = stmt.get("loc").and_then(|v| v.as_str()).unwrap_or("");
                            let (af, al) = parse_loc(aloc, files);

                            let mut raw_hits = Vec::new();
                            let mut clks = HashSet::new();
                            let mut rsts = HashSet::new();

                            if let Some(senses) = stmt.get("sensesp") {
                                collect_sensitivity(senses, &mut clks, &mut rsts);
                            }
                            if let Some(body) = stmt.get("stmtsp") {
                                collect_var_accesses(body, None, &mut raw_hits);
                            }

                            for c in &clks {
                                detected_clocks.insert(c.clone());
                            }
                            for r in &rsts {
                                detected_resets.insert(r.clone());
                            }

                            let deduped = dedup_accesses(raw_hits);
                            let writes: Vec<VarAccess> =
                                deduped.iter().filter(|h| h.is_write).cloned().collect();
                            let reads: Vec<VarAccess> = deduped
                                .into_iter()
                                .filter(|h| h.is_read && !h.is_write)
                                .collect();
                            let is_simple_alias = kind == "cont_assign"
                                && check_simple_alias(stmt.get("stmtsp"), &reads, &writes);

                            always_blocks.push(AstAlways {
                                id: always_blocks.len(),
                                kind,
                                file_path: af,
                                line: al,
                                reads,
                                writes,
                                clock_vars: clks.into_iter().collect(),
                                reset_vars: rsts.into_iter().collect(),
                                is_simple_alias,
                            });
                        }
                        _ => {}
                    }
                }
            }

            if let Some(stmts) = mod_val.get("stmtsp").and_then(|v| v.as_array()) {
                visit_stmt_list(
                    stmts,
                    "",
                    &files,
                    &raw_types,
                    &mut vars,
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
    })
}
