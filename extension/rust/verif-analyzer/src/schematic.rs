use crate::ast::{normalize_verilator_ident, AstModule, ParsedDesignAst, VarAccess, VarDir};
use crate::coverage::ParsedCoverage;
use crate::waveform::WaveSignalInfo;
use serde::Serialize;
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet, VecDeque};

#[derive(Debug, Clone, Serialize)]
pub struct HierarchyNode {
    pub instance_name: String,
    pub scope_id: String,
    pub module_name: String,
    pub orig_name: String,
    pub is_interface: bool,
    pub file_path: String,
    pub line: u32,
    pub signal_count: usize,
    pub active_signals: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub line_cov_pct: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub toggle_cov_pct: Option<f64>,
    pub children: Vec<HierarchyNode>,
}

#[derive(Debug, Clone, Serialize)]
pub struct FsmStateInfo {
    pub name: String,
    pub encoding: String,
    pub line: u32,
}

#[derive(Debug, Clone, Serialize)]
pub struct FsmTransition {
    pub from_state: String,
    pub to_state: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub condition: String,
    pub line: u32,
    pub is_reset: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct FsmGraph {
    pub state_var: String,
    pub instance_path: String,
    pub states: Vec<FsmStateInfo>,
    pub transitions: Vec<FsmTransition>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub state_visits: BTreeMap<String, crate::waveform::FsmStateVisitInfo>,
}

#[derive(Debug, Clone, Serialize)]
pub struct SchematicHazard {
    pub kind: String,
    pub message: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub file_path: String,
    #[serde(default, skip_serializing_if = "is_zero_u32")]
    pub line: u32,
}

#[derive(Debug, Clone, Serialize)]
pub struct ClusterMemberInfo {
    pub label: String,
    pub kind: String,
    pub line: u32,
    pub writes: Vec<String>,
    pub reads: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct ArrayMemberInfo {
    pub instance_name: String,
    pub scope_id: String,
    pub line: u32,
}

fn is_zero_u32(v: &u32) -> bool {
    *v == 0
}

#[derive(Debug, Clone, Serialize)]
pub struct SchematicPin {
    pub port_id: String,
    pub name: String,
    pub direction: String, // "in" | "out" | "inout"
    pub width: u32,
    pub kind: String, // "clock" | "reset" | "control" | "bus" | "wire"
    pub instance_path: String,
    pub toggle_count: usize,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub file_path: String,
    #[serde(default, skip_serializing_if = "is_zero_u32")]
    pub line: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tie_off: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bundle_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bundle_label: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct SchematicNode {
    pub id: String,
    pub label: String,
    pub subtitle: String,
    /// "port_in" | "port_out" | "submodule" | "interface" | "always_ff" | "always_comb" | "always_mux" | "always_latch" | "cont_assign" | "logic_cluster" | "initial" | "fsm"
    pub node_type: String,
    pub target_scope_id: Option<String>,
    pub file_path: String,
    pub line: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub clock_domain: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reset_domain: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub collapsed_count: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub array_group: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub array_count: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub array_members: Option<Vec<ArrayMemberInfo>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cluster_members: Option<Vec<ClusterMemberInfo>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fsm_graph: Option<FsmGraph>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub hazards: Vec<SchematicHazard>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub lint_counts: Option<crate::lint::ModuleLintCounts>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cov_pct: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cov_hits: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cov_total: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub expr_summary: Option<String>,
    pub pins: Vec<SchematicPin>,
}

#[derive(Debug, Clone, Serialize)]
pub struct SchematicEdge {
    pub id: String,
    pub net_name: String,
    pub instance_path: String,
    pub source_node: String,
    pub source_port: String,
    pub target_node: String,
    pub target_port: String,
    pub width: u32,
    pub kind: String, // "clock" | "reset" | "control" | "bus" | "wire"
    pub toggle_count: usize,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub is_cdc: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub src_clock: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub dst_clock: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct SchematicScope {
    pub scope_id: String,
    pub module_name: String,
    pub orig_name: String,
    pub is_interface: bool,
    pub file_path: String,
    pub line: u32,
    pub max_toggle_count: usize,
    #[serde(default)]
    pub clock_domains: Vec<String>,
    #[serde(default)]
    pub clustered_blocks: usize,
    pub nodes: Vec<SchematicNode>,
    pub edges: Vec<SchematicEdge>,
    pub structural_nodes: Vec<SchematicNode>,
    pub structural_edges: Vec<SchematicEdge>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub lint_counts: Option<crate::lint::ModuleLintCounts>,
}

#[derive(Debug, Clone, Serialize)]
pub struct ScopeManifestEntry {
    pub scope_id: String,
    pub module_name: String,
    pub orig_name: String,
    pub is_interface: bool,
    pub file_path: String,
    pub line: u32,
    pub node_count: usize,
    pub edge_count: usize,
    pub inlined: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rel_path: Option<String>,
    #[serde(default)]
    pub clock_domains: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub lint_counts: Option<crate::lint::ModuleLintCounts>,
}

pub fn classify_net_kind(name: &str, is_clock: bool, is_reset: bool, width: u32) -> String {
    if is_clock {
        return "clock".to_string();
    }
    if is_reset {
        return "reset".to_string();
    }
    let leaf = name
        .rsplit('.')
        .next()
        .unwrap_or(name)
        .split('[')
        .next()
        .unwrap_or(name);
    let lower = leaf.to_ascii_lowercase();
    if lower.contains("valid")
        || lower.contains("ready")
        || lower.contains("en")
        || lower.contains("ack")
        || lower.contains("full")
        || lower.contains("empty")
        || lower.contains("req")
        || lower.contains("grant")
        || lower.contains("err")
        || lower.contains("done")
        || lower.contains("state")
        || lower.contains("stall")
        || lower.contains("flush")
    {
        return "control".to_string();
    }
    if width > 1 {
        "bus".to_string()
    } else {
        "wire".to_string()
    }
}

fn split_base_and_slice(net_key: &str) -> (&str, Option<&str>) {
    if let Some(idx) = net_key.rfind('[') {
        if net_key.ends_with(']') {
            return (&net_key[..idx], Some(&net_key[idx..]));
        }
    }
    (net_key, None)
}

fn parse_slice_bounds(slice_str: &str) -> Option<(u32, u32)> {
    let trimmed = slice_str.trim().trim_start_matches('[').trim_end_matches(']');
    if let Some((a, b)) = trimmed.split_once(':') {
        let hi: u32 = a.trim().parse().ok()?;
        let lo: u32 = b.trim().parse().ok()?;
        Some((lo.min(hi), lo.max(hi)))
    } else {
        let idx: u32 = trimmed.parse().ok()?;
        Some((idx, idx))
    }
}

fn parent_keys_for(net_key: &str) -> Vec<String> {
    let mut parents = Vec::new();
    let (base, sl) = split_base_and_slice(net_key);
    if sl.is_some() {
        parents.push(base.to_string());
    }
    if let Some((prefix, _)) = base.rsplit_once('.') {
        parents.push(prefix.to_string());
    }
    parents
}

fn var_meta_for<'a>(ast_mod: &'a AstModule, net_key: &str) -> Option<&'a crate::ast::AstVar> {
    let (base, _) = split_base_and_slice(net_key);
    if let Some(v) = ast_mod.vars.get(base) {
        return Some(v);
    }
    if let Some((prefix, _)) = base.rsplit_once('.') {
        if let Some(v) = ast_mod.vars.get(prefix) {
            return Some(v);
        }
    }
    base.split('.').next().and_then(|root| ast_mod.vars.get(root))
}

fn effective_var_width(ast_mod: &AstModule, net_key: &str) -> u32 {
    let (base, slice) = split_base_and_slice(net_key);
    if let Some(sl) = slice {
        if let Some((lo, hi)) = parse_slice_bounds(sl) {
            return hi - lo + 1;
        }
    }
    if let Some((root, member)) = base.rsplit_once('.') {
        if let Some(v) = ast_mod.vars.get(root) {
            if let Some(mem) = v.struct_members.iter().find(|m| m.name == member) {
                return mem.width;
            }
        }
    }
    var_meta_for(ast_mod, net_key).map(|v| v.width).unwrap_or(1)
}

fn resolve_wave_match(
    scope_prefix: &str,
    net_key: &str,
    wave_lookup: &HashMap<String, &WaveSignalInfo>,
    wave_by_short: &HashMap<String, &WaveSignalInfo>,
) -> (String, usize) {
    let (base, slice) = split_base_and_slice(net_key);
    let mut candidates = Vec::with_capacity(8);
    if let Some(sl) = slice {
        candidates.push(format!("{scope_prefix}.{base}.{sl}"));
        candidates.push(format!("TOP.{scope_prefix}.{base}.{sl}"));
    }
    candidates.push(format!("{scope_prefix}.{base}"));
    candidates.push(format!("TOP.{scope_prefix}.{base}"));
    if let Some((root, member)) = base.rsplit_once('.') {
        candidates.push(format!("{scope_prefix}.{root}.{member}"));
        candidates.push(format!("TOP.{scope_prefix}.{root}.{member}"));
    }
    candidates.push(base.to_string());

    for c in &candidates {
        if let Some(info) = wave_lookup.get(c) {
            return (info.instance_path.clone(), info.toggle_count);
        }
    }
    if let Some(leaf) = base.rsplit('.').next() {
        let with_scope = format!("{scope_prefix}.{base}");
        if let Some(info) = wave_lookup.get(&with_scope) {
            return (info.instance_path.clone(), info.toggle_count);
        }
        if let Some(info) = wave_by_short.get(leaf) {
            return (info.instance_path.clone(), info.toggle_count);
        }
    }
    (format!("{scope_prefix}.{base}"), 0)
}

#[derive(Debug, Clone)]
struct Endpoint {
    node_id: String,
    port_id: String,
    net_key: String,
}

fn sanitize_port_id(prefix: &str, key: &str) -> String {
    let clean: String = key
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '_' {
                c
            } else {
                '_'
            }
        })
        .collect();
    format!("{prefix}_{clean}")
}

fn cluster_cont_assigns<'a>(
    assigns: &[&'a crate::ast::AstAlways],
    ast_mod: &AstModule,
) -> Vec<Vec<&'a crate::ast::AstAlways>> {
    let n = assigns.len();
    if n == 0 {
        return Vec::new();
    }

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

    let mut writers_by_net: HashMap<String, Vec<usize>> = HashMap::new();
    let mut writers_by_base: HashMap<String, Vec<usize>> = HashMap::new();
    let mut readers_by_internal: HashMap<String, Vec<usize>> = HashMap::new();
    let mut by_single_driver: HashMap<Vec<String>, Vec<usize>> = HashMap::new();

    for (idx, blk) in assigns.iter().enumerate() {
        for wr in &blk.writes {
            let key = wr.scoped_net_name();
            writers_by_net.entry(key).or_default().push(idx);
            writers_by_base
                .entry(wr.base_name.clone())
                .or_default()
                .push(idx);
        }
        let mut rd_keys: Vec<String> = Vec::new();
        for rd in &blk.reads {
            let var_meta = ast_mod.vars.get(&rd.base_name);
            let is_clk_rst = var_meta
                .map(|v| v.is_clock || v.is_reset)
                .unwrap_or(false);
            if !is_clk_rst {
                let key = rd.scoped_net_name();
                rd_keys.push(key.clone());
                let is_port = var_meta.map(|v| v.is_port).unwrap_or(false);
                if !is_port {
                    readers_by_internal.entry(key).or_default().push(idx);
                }
            }
        }
        rd_keys.sort();
        rd_keys.dedup();
        if !rd_keys.is_empty() && rd_keys.len() <= 2 {
            by_single_driver.entry(rd_keys).or_default().push(idx);
        }
    }

    for group in writers_by_base.values() {
        if group.len() > 1 && group.len() <= 8 {
            for &i in &group[1..] {
                union(&mut parent, group[0], i);
            }
        }
    }

    for (idx, blk) in assigns.iter().enumerate() {
        for wr in &blk.writes {
            let key = wr.scoped_net_name();
            let var_meta = ast_mod.vars.get(&wr.base_name);
            if var_meta.map(|v| v.is_port).unwrap_or(false) {
                continue;
            }
            if let Some(consumers) = readers_by_internal.get(&key) {
                if consumers.len() <= 3 {
                    for &c in consumers {
                        union(&mut parent, idx, c);
                    }
                }
            }
        }
    }

    for (keys, group) in &by_single_driver {
        let single_internal = keys.len() == 1
            && !ast_mod
                .vars
                .get(split_base_and_slice(&keys[0]).0)
                .map(|v| v.is_port)
                .unwrap_or(false);
        if single_internal && group.len() > 1 && group.len() <= 5 {
            for &i in &group[1..] {
                union(&mut parent, group[0], i);
            }
        }
    }

    let mut groups: BTreeMap<usize, Vec<&crate::ast::AstAlways>> = BTreeMap::new();
    for (idx, blk) in assigns.iter().enumerate() {
        let root = find(&mut parent, idx);
        groups.entry(root).or_default().push(blk);
    }

    let mut final_clusters = Vec::new();
    for (_, g) in groups {
        for chunk in g.chunks(5) {
            final_clusters.push(chunk.to_vec());
        }
    }
    final_clusters
}

const PROTOCOL_SUFFIXES: &[&str] = &[
    "_valid", "_ready", "_data", "_last", "_keep", "_strb", "_user", "_id", "_dest",
    "_tvalid", "_tready", "_tdata", "_tlast", "_tkeep", "_tstrb", "_tuser",
    "_awvalid", "_awready", "_awaddr", "_wvalid", "_wready", "_wdata", "_bvalid", "_bready",
    "_arvalid", "_arready", "_araddr", "_rvalid", "_rready", "_rdata",
    "_req", "_ack", "_gnt", "_addr", "_we", "_re", "_wr_en", "_rd_en",
];

fn detect_protocol_prefix(pin_name: &str) -> Option<(String, bool)> {
    let base = split_base_and_slice(pin_name).0;
    let clean = base
        .strip_suffix(" (in)")
        .or_else(|| base.strip_suffix(" (out)"))
        .unwrap_or(base);
    let lower = clean.to_ascii_lowercase();
    for suf in PROTOCOL_SUFFIXES {
        if lower.ends_with(suf) && clean.len() > suf.len() + 1 {
            let pref = clean[..clean.len() - suf.len()].trim_end_matches('_');
            if !pref.is_empty() {
                let is_hs = matches!(
                    *suf,
                    "_valid" | "_ready" | "_tvalid" | "_tready" | "_req" | "_ack" | "_gnt"
                        | "_awvalid" | "_wvalid" | "_arvalid" | "_rvalid" | "_bvalid"
                );
                return Some((pref.to_string(), is_hs));
            }
        }
    }
    None
}

fn annotate_pin_bundles(node: &mut SchematicNode, ast_mod: &AstModule) {
    if node.node_type == "interface" {
        let bid = format!("if_{}", node.label);
        let blabel = format!("IF {}", node.label);
        for p in &mut node.pins {
            if p.kind != "clock" && p.kind != "reset" {
                p.bundle_id = Some(bid.clone());
                p.bundle_label = Some(blabel.clone());
            }
        }
        return;
    }

    // 1. Struct / hierarchical member pins (`pkt.valid`, `pkt.data`, `if_inst.member`)
    let mut struct_counts: HashMap<String, usize> = HashMap::new();
    for p in &node.pins {
        if p.kind == "clock" || p.kind == "reset" {
            continue;
        }
        let clean = split_base_and_slice(&p.name).0;
        if let Some((root, _)) = clean.rsplit_once('.') {
            *struct_counts.entry(root.to_string()).or_insert(0) += 1;
        }
    }
    for p in &mut node.pins {
        if p.kind == "clock" || p.kind == "reset" {
            continue;
        }
        let clean = split_base_and_slice(&p.name).0;
        if let Some((root, _)) = clean.rsplit_once('.') {
            if struct_counts.get(root).copied().unwrap_or(0) >= 2 {
                let is_struct = ast_mod.vars.get(root).map(|v| v.is_struct).unwrap_or(false);
                p.bundle_id = Some(format!("grp_{root}"));
                p.bundle_label = Some(if is_struct {
                    format!("struct {root}")
                } else {
                    format!("if {root}")
                });
            }
        }
    }

    // 2. Co-prefixed protocol bus pins (valid/ready/data, AXI, Wishbone, handshake channels)
    let mut proto_groups: HashMap<String, (usize, bool)> = HashMap::new();
    for p in &node.pins {
        if p.bundle_id.is_some() || p.kind == "clock" || p.kind == "reset" {
            continue;
        }
        if let Some((pref, is_hs)) = detect_protocol_prefix(&p.name) {
            let entry = proto_groups.entry(pref).or_insert((0, false));
            entry.0 += 1;
            entry.1 |= is_hs;
        }
    }
    for p in &mut node.pins {
        if p.bundle_id.is_some() || p.kind == "clock" || p.kind == "reset" {
            continue;
        }
        if let Some((pref, _)) = detect_protocol_prefix(&p.name) {
            if let Some(&(cnt, has_hs)) = proto_groups.get(&pref) {
                if cnt >= 3 || (cnt >= 2 && has_hs) {
                    p.bundle_id = Some(format!("bus_{pref}"));
                    p.bundle_label = Some(format!("{pref} bus"));
                }
            }
        }
    }
}

fn build_structural_projection(
    nodes: &[SchematicNode],
    edges: &[SchematicEdge],
) -> (Vec<SchematicNode>, Vec<SchematicEdge>) {
    // Keep architectural blocks: ports, hierarchy instances, sequential registers, latches, and FSMs.
    // Pure combinational glue (always_comb / always_mux / cont_assign / logic_cluster) is collapsed cleanly.
    let keep_types: HashSet<&str> = [
        "port_in",
        "port_out",
        "submodule",
        "interface",
        "always_ff",
        "always_latch",
        "fsm",
    ]
    .into_iter()
    .collect();

    let kept_nodes: Vec<SchematicNode> = nodes
        .iter()
        .filter(|n| keep_types.contains(n.node_type.as_str()))
        .cloned()
        .collect();
    let kept_ids: HashSet<&str> = kept_nodes.iter().map(|n| n.id.as_str()).collect();

    let mut out_adj: HashMap<&str, Vec<&SchematicEdge>> = HashMap::new();
    for e in edges {
        out_adj.entry(e.source_node.as_str()).or_default().push(e);
    }
    let node_type_by_id: HashMap<&str, &str> = nodes
        .iter()
        .map(|n| (n.id.as_str(), n.node_type.as_str()))
        .collect();

    let mut structural_edges = Vec::new();
    let mut direct_dedup: HashSet<(String, String, String, String, String)> = HashSet::new();
    let mut bridged_dedup: HashSet<(String, String, String, String)> = HashSet::new();

    for start_node in &kept_nodes {
        let Some(first_edges) = out_adj.get(start_node.id.as_str()) else {
            continue;
        };
        for fe in first_edges {
            if kept_ids.contains(fe.target_node.as_str()) {
                if fe.source_node == fe.target_node {
                    continue;
                }
                let key = (
                    fe.source_node.clone(),
                    fe.source_port.clone(),
                    fe.target_node.clone(),
                    fe.target_port.clone(),
                    fe.net_name.clone(),
                );
                if direct_dedup.insert(key) {
                    structural_edges.push(SchematicEdge {
                        id: format!("se_{}", structural_edges.len()),
                        ..(**fe).clone()
                    });
                }
                continue;
            }

            // Never bridge global clock/reset nets or traverse sequential flip-flop barriers
            // (always_ff / always_latch) when projecting combinational glue.
            if fe.kind == "clock" || fe.kind == "reset" {
                continue;
            }
            let first_target_type = node_type_by_id
                .get(fe.target_node.as_str())
                .copied()
                .unwrap_or("");
            if first_target_type == "always_ff" || first_target_type == "always_latch" {
                continue;
            }

            let mut q: VecDeque<(&str, usize)> = VecDeque::new();
            let mut visited: HashSet<&str> = HashSet::new();
            q.push_back((fe.target_node.as_str(), 0));
            visited.insert(fe.target_node.as_str());

            while let Some((cur, depth)) = q.pop_front() {
                if depth >= 4 || visited.len() >= 48 {
                    continue;
                }
                if let Some(next_edges) = out_adj.get(cur) {
                    for ne in next_edges {
                        if ne.kind == "clock" || ne.kind == "reset" {
                            continue;
                        }
                        if kept_ids.contains(ne.target_node.as_str()) {
                            if start_node.id == ne.target_node {
                                continue;
                            }
                            let key = (
                                start_node.id.clone(),
                                fe.source_port.clone(),
                                ne.target_node.clone(),
                                ne.target_port.clone(),
                            );
                            if bridged_dedup.insert(key) {
                                let same_signal = fe.net_name == ne.net_name
                                    || split_base_and_slice(&fe.net_name).0
                                        == split_base_and_slice(&ne.net_name).0;
                                let (net_name, instance_path, width, kind) = if same_signal {
                                    (
                                        ne.net_name.clone(),
                                        ne.instance_path.clone(),
                                        ne.width,
                                        ne.kind.clone(),
                                    )
                                } else if fe.width != ne.width || (fe.kind == "control" && ne.kind != "control") {
                                    (
                                        format!("{} ~> {}", fe.net_name, ne.net_name),
                                        if !fe.instance_path.is_empty() {
                                            fe.instance_path.clone()
                                        } else {
                                            ne.instance_path.clone()
                                        },
                                        fe.width,
                                        fe.kind.clone(),
                                    )
                                } else {
                                    (
                                        ne.net_name.clone(),
                                        ne.instance_path.clone(),
                                        ne.width,
                                        ne.kind.clone(),
                                    )
                                };
                                structural_edges.push(SchematicEdge {
                                    id: format!("se_{}", structural_edges.len()),
                                    net_name,
                                    instance_path,
                                    source_node: start_node.id.clone(),
                                    source_port: fe.source_port.clone(),
                                    target_node: ne.target_node.clone(),
                                    target_port: ne.target_port.clone(),
                                    width,
                                    kind,
                                    toggle_count: fe.toggle_count.max(ne.toggle_count),
                                    is_cdc: fe.is_cdc || ne.is_cdc,
                                    src_clock: fe.src_clock.clone().or_else(|| ne.src_clock.clone()),
                                    dst_clock: ne.dst_clock.clone().or_else(|| fe.dst_clock.clone()),
                                });
                            }
                        } else {
                            let next_type = node_type_by_id
                                .get(ne.target_node.as_str())
                                .copied()
                                .unwrap_or("");
                            if next_type != "always_ff"
                                && next_type != "always_latch"
                                && visited.len() < 48
                                && visited.insert(ne.target_node.as_str())
                            {
                                q.push_back((ne.target_node.as_str(), depth + 1));
                            }
                        }
                    }
                }
            }
        }
    }

    (kept_nodes, structural_edges)
}

fn build_interface_scope_schematic(
    scope_id: &str,
    ast_mod: &AstModule,
    wave_lookup: &HashMap<String, &WaveSignalInfo>,
    wave_by_short: &HashMap<String, &WaveSignalInfo>,
) -> SchematicScope {
    let mut sig_pins = Vec::new();
    let mut mod_in_pins = Vec::new();
    let mut max_toggle = 0usize;
    let mut clk_domains = BTreeSet::new();

    for var in ast_mod.vars.values() {
        if var.is_param {
            continue;
        }
        let (inst_path, toggles) =
            resolve_wave_match(scope_id, &var.name, wave_lookup, wave_by_short);
        max_toggle = max_toggle.max(toggles);
        if var.is_clock {
            clk_domains.insert(var.orig_name.clone());
        }
        let kind = classify_net_kind(&var.name, var.is_clock, var.is_reset, var.width);
        let pin = SchematicPin {
            port_id: sanitize_port_id("if", &var.name),
            name: var.name.clone(),
            direction: if var.dir == VarDir::Input {
                "out".to_string()
            } else {
                "inout".to_string()
            },
            width: var.width,
            kind,
            instance_path: inst_path,
            toggle_count: toggles,
            file_path: var.file_path.clone(),
            line: var.line,
            tie_off: None,
            bundle_id: None,
            bundle_label: None,
        };
        if var.dir == VarDir::Input {
            mod_in_pins.push(pin);
        } else {
            sig_pins.push(pin);
        }
    }

    let mut nodes = Vec::new();
    if !mod_in_pins.is_empty() {
        nodes.push(SchematicNode {
            id: "__inputs__".to_string(),
            label: "Interface Clock/Reset".to_string(),
            subtitle: format!("{} inputs", mod_in_pins.len()),
            node_type: "port_in".to_string(),
            target_scope_id: None,
            file_path: ast_mod.file_path.clone(),
            line: ast_mod.line,
            clock_domain: clk_domains.iter().next().cloned(),
            reset_domain: None,
            collapsed_count: None,
            array_group: None,
            array_count: None,
            array_members: None,
            cluster_members: None,
            fsm_graph: None,
            hazards: Vec::new(),
            lint_counts: None,
            cov_pct: None,
            cov_hits: None,
            cov_total: None,
            expr_summary: None,
            pins: mod_in_pins,
        });
    }
    if !sig_pins.is_empty() {
        nodes.push(SchematicNode {
            id: "iface_signals".to_string(),
            label: format!("{} Modport Signals", ast_mod.orig_name),
            subtitle: format!("{} interface nets", sig_pins.len()),
            node_type: "interface".to_string(),
            target_scope_id: None,
            file_path: ast_mod.file_path.clone(),
            line: ast_mod.line,
            clock_domain: clk_domains.iter().next().cloned(),
            reset_domain: None,
            collapsed_count: None,
            array_group: None,
            array_count: None,
            array_members: None,
            cluster_members: None,
            fsm_graph: None,
            hazards: Vec::new(),
            lint_counts: None,
            cov_pct: None,
            cov_hits: None,
            cov_total: None,
            expr_summary: None,
            pins: sig_pins,
        });
    }

    SchematicScope {
        scope_id: scope_id.to_string(),
        module_name: ast_mod.name.clone(),
        orig_name: ast_mod.orig_name.clone(),
        is_interface: true,
        file_path: ast_mod.file_path.clone(),
        line: ast_mod.line,
        max_toggle_count: max_toggle,
        clock_domains: clk_domains.into_iter().collect(),
        clustered_blocks: 0,
        structural_nodes: nodes.clone(),
        structural_edges: Vec::new(),
        lint_counts: None,
        nodes,
        edges: Vec::new(),
    }
}

fn build_logic_block_node(
    nid: String,
    blk: &crate::ast::AstAlways,
    idx: usize,
    scope_id: &str,
    ast_mod: &AstModule,
    wave_lookup: &HashMap<String, &WaveSignalInfo>,
    wave_by_short: &HashMap<String, &WaveSignalInfo>,
    sinks: &mut HashMap<String, Vec<Endpoint>>,
    drivers: &mut HashMap<String, Vec<Endpoint>>,
) -> SchematicNode {
    let is_skip_var = |base: &str| -> bool {
        ast_mod
            .vars
            .get(base)
            .map(|v| v.is_memory || v.is_iface_ref)
            .unwrap_or(false)
    };

    let writes_enum = blk
        .writes
        .iter()
        .any(|w| ast_mod.vars.get(&w.base_name).map(|v| v.is_enum).unwrap_or(false));
    let node_type = if writes_enum && blk.kind != "initial" {
        "fsm"
    } else {
        blk.kind.as_str()
    };
    let scope_tag = if !blk.scope_prefix.is_empty() {
        format!(" [{}]", blk.scope_prefix)
    } else {
        String::new()
    };
    let label = if writes_enum && blk.kind != "initial" {
        format!("FSM / {}{}", blk.kind, scope_tag)
    } else if !blk.writes.is_empty() {
        let preview: Vec<String> = blk.writes.iter().take(2).map(|w| w.scoped_net_name()).collect();
        let suffix = if blk.writes.len() > 2 { ", ..." } else { "" };
        format!("{}: {}{}{}", blk.kind, preview.join(", "), suffix, scope_tag)
    } else {
        format!("{} #{}{}", blk.kind, idx + 1, scope_tag)
    };

    let mut pins = Vec::new();
    let mut seen = HashSet::new();

    for rd in &blk.reads {
        if is_skip_var(&rd.base_name) {
            continue;
        }
        let rkey = rd.scoped_net_name();
        let pid = sanitize_port_id("in", &rkey);
        if !seen.insert(pid.clone()) {
            continue;
        }
        let var_meta = var_meta_for(ast_mod, &rkey);
        let w = effective_var_width(ast_mod, &rkey);
        let is_clk = var_meta.map(|v| v.is_clock).unwrap_or(false)
            || blk.clock_vars.contains(&rd.base_name);
        let is_rst = var_meta.map(|v| v.is_reset).unwrap_or(false)
            || blk.reset_vars.contains(&rd.base_name);
        let (ip, tog) = resolve_wave_match(scope_id, &rkey, wave_lookup, wave_by_short);
        let (pf, pl) = var_meta
            .map(|v| (v.file_path.clone(), v.line))
            .filter(|(f, _)| !f.is_empty())
            .unwrap_or_else(|| (blk.file_path.clone(), blk.line));
        pins.push(SchematicPin {
            port_id: pid.clone(),
            name: rkey.clone(),
            direction: "in".to_string(),
            width: w,
            kind: classify_net_kind(&rkey, is_clk, is_rst, w),
            instance_path: ip,
            toggle_count: tog,
            file_path: pf,
            line: pl,
            tie_off: None,
            bundle_id: None,
            bundle_label: None,
        });
        sinks.entry(rkey.clone()).or_default().push(Endpoint {
            node_id: nid.clone(),
            port_id: pid,
            net_key: rkey,
        });
    }

    for clk_name in blk.clock_vars.iter().chain(blk.reset_vars.iter()) {
        let pid = sanitize_port_id("in", clk_name);
        if !seen.insert(pid.clone()) {
            continue;
        }
        let var_meta = var_meta_for(ast_mod, clk_name);
        let is_rst = blk.reset_vars.contains(clk_name)
            || var_meta.map(|v| v.is_reset).unwrap_or(false);
        let (ip, tog) = resolve_wave_match(scope_id, clk_name, wave_lookup, wave_by_short);
        let (pf, pl) = var_meta
            .map(|v| (v.file_path.clone(), v.line))
            .filter(|(f, _)| !f.is_empty())
            .unwrap_or_else(|| (blk.file_path.clone(), blk.line));
        pins.push(SchematicPin {
            port_id: pid.clone(),
            name: clk_name.clone(),
            direction: "in".to_string(),
            width: 1,
            kind: if is_rst { "reset" } else { "clock" }.to_string(),
            instance_path: ip,
            toggle_count: tog,
            file_path: pf,
            line: pl,
            tie_off: None,
            bundle_id: None,
            bundle_label: None,
        });
        sinks.entry(clk_name.clone()).or_default().push(Endpoint {
            node_id: nid.clone(),
            port_id: pid,
            net_key: clk_name.clone(),
        });
    }

    for wr in &blk.writes {
        if is_skip_var(&wr.base_name) {
            continue;
        }
        let wkey = wr.scoped_net_name();
        let pid = sanitize_port_id("out", &wkey);
        if !seen.insert(pid.clone()) {
            continue;
        }
        let w = effective_var_width(ast_mod, &wkey);
        let var_meta = var_meta_for(ast_mod, &wkey);
        let (ip, tog) = resolve_wave_match(scope_id, &wkey, wave_lookup, wave_by_short);
        let (pf, pl) = var_meta
            .map(|v| (v.file_path.clone(), v.line))
            .filter(|(f, _)| !f.is_empty())
            .unwrap_or_else(|| (blk.file_path.clone(), blk.line));
        pins.push(SchematicPin {
            port_id: pid.clone(),
            name: wkey.clone(),
            direction: "out".to_string(),
            width: w,
            kind: classify_net_kind(&wkey, false, false, w),
            instance_path: ip,
            toggle_count: tog,
            file_path: pf,
            line: pl,
            tie_off: None,
            bundle_id: None,
            bundle_label: None,
        });
        drivers.entry(wkey.clone()).or_default().push(Endpoint {
            node_id: nid.clone(),
            port_id: pid,
            net_key: wkey,
        });
    }

    let clock_domain = blk.clock_vars.first().cloned();
    let reset_domain = blk.reset_vars.first().map(|r| {
        if blk.reset_active_low {
            format!("~{r}")
        } else {
            r.clone()
        }
    });

    let fsm_graph = blk.fsm_graph.as_ref().map(|fg| {
        let (state_ip, _) =
            resolve_wave_match(scope_id, &fg.state_var, wave_lookup, wave_by_short);
        FsmGraph {
            state_var: fg.state_var.clone(),
            instance_path: state_ip,
            states: fg
                .states
                .iter()
                .map(|(nm, enc)| FsmStateInfo {
                    name: nm.clone(),
                    encoding: enc.clone(),
                    line: blk.line,
                })
                .collect(),
            transitions: fg
                .transitions
                .iter()
                .map(|t| FsmTransition {
                    from_state: t.from_state.clone(),
                    to_state: t.to_state.clone(),
                    condition: t.condition.clone(),
                    line: if t.line > 0 { t.line } else { blk.line },
                    is_reset: t.is_reset,
                })
                .collect(),
            state_visits: BTreeMap::new(),
        }
    });

    let mut hazards = Vec::new();
    if node_type == "always_latch" {
        hazards.push(SchematicHazard {
            kind: "latch".to_string(),
            message: "Inferred latch (incomplete conditional assignment)".to_string(),
            file_path: blk.file_path.clone(),
            line: blk.line,
        });
    }

    let mut node = SchematicNode {
        id: nid,
        label,
        subtitle: if let Some(ref ex) = blk.expr_summary {
            format!("L{} · {}", blk.line, ex)
        } else {
            format!("line {}", blk.line)
        },
        node_type: node_type.to_string(),
        target_scope_id: None,
        file_path: if blk.file_path.is_empty() {
            ast_mod.file_path.clone()
        } else {
            blk.file_path.clone()
        },
        line: blk.line,
        clock_domain,
        reset_domain,
        collapsed_count: None,
        array_group: None,
        array_count: None,
        array_members: None,
        cluster_members: None,
        fsm_graph,
        hazards,
        lint_counts: None,
        cov_pct: None,
        cov_hits: None,
        cov_total: None,
        expr_summary: blk.expr_summary.clone(),
        pins,
    };
    annotate_pin_bundles(&mut node, ast_mod);
    node
}

fn build_clustered_logic_nodes(
    blocks: &[&crate::ast::AstAlways],
    scope_id: &str,
    ast_mod: &AstModule,
    wave_lookup: &HashMap<String, &WaveSignalInfo>,
    wave_by_short: &HashMap<String, &WaveSignalInfo>,
    sinks: &mut HashMap<String, Vec<Endpoint>>,
    drivers: &mut HashMap<String, Vec<Endpoint>>,
) -> Vec<SchematicNode> {
    let is_skip_var = |base: &str| -> bool {
        ast_mod
            .vars
            .get(base)
            .map(|v| v.is_memory || v.is_iface_ref)
            .unwrap_or(false)
    };

    // Group overflow blocks deterministically by `(scope_prefix, kind, write_prefix)`
    let mut buckets: BTreeMap<(String, String), Vec<&crate::ast::AstAlways>> = BTreeMap::new();
    for blk in blocks {
        let prefix = if !blk.scope_prefix.is_empty() {
            blk.scope_prefix.clone()
        } else if let Some(w) = blk.writes.first() {
            w.base_name
                .split('_')
                .next()
                .unwrap_or("misc")
                .to_string()
        } else {
            "misc".to_string()
        };
        buckets
            .entry((blk.kind.clone(), prefix))
            .or_default()
            .push(blk);
    }

    let mut result = Vec::new();
    let mut cl_idx = 0usize;
    for ((kind, prefix), group) in buckets {
        for chunk in group.chunks(6) {
            let nid = format!("cluster_{cl_idx}");
            cl_idx += 1;
            let mut pins = Vec::new();
            let mut seen = HashSet::new();
            let mut cl_reads: BTreeSet<String> = BTreeSet::new();
            let mut cl_writes: BTreeSet<String> = BTreeSet::new();
            let mut cl_clks: BTreeSet<String> = BTreeSet::new();
            let mut cl_rsts: BTreeSet<String> = BTreeSet::new();
            let mut first_loc = (ast_mod.file_path.clone(), ast_mod.line);

            for (i, blk) in chunk.iter().enumerate() {
                if i == 0 && !blk.file_path.is_empty() {
                    first_loc = (blk.file_path.clone(), blk.line);
                }
                for c in &blk.clock_vars {
                    cl_clks.insert(c.clone());
                }
                for r in &blk.reset_vars {
                    cl_rsts.insert(r.clone());
                }
                for w in &blk.writes {
                    if !is_skip_var(&w.base_name) {
                        cl_writes.insert(w.scoped_net_name());
                    }
                }
            }
            for blk in chunk {
                for r in &blk.reads {
                    if !is_skip_var(&r.base_name) {
                        let k = r.scoped_net_name();
                        if !cl_writes.contains(&k) {
                            cl_reads.insert(k);
                        }
                    }
                }
            }

            for rkey in cl_reads.iter().chain(cl_clks.iter()).chain(cl_rsts.iter()) {
                let pid = sanitize_port_id("in", rkey);
                if !seen.insert(pid.clone()) {
                    continue;
                }
                let var_meta = var_meta_for(ast_mod, rkey);
                let w = effective_var_width(ast_mod, rkey);
                let is_clk = cl_clks.contains(rkey) || var_meta.map(|v| v.is_clock).unwrap_or(false);
                let is_rst = cl_rsts.contains(rkey) || var_meta.map(|v| v.is_reset).unwrap_or(false);
                let (ip, tog) = resolve_wave_match(scope_id, rkey, wave_lookup, wave_by_short);
                let (pf, pl) = var_meta
                    .map(|v| (v.file_path.clone(), v.line))
                    .filter(|(f, _)| !f.is_empty())
                    .unwrap_or_else(|| first_loc.clone());
                pins.push(SchematicPin {
                    port_id: pid.clone(),
                    name: rkey.clone(),
                    direction: "in".to_string(),
                    width: w,
                    kind: classify_net_kind(rkey, is_clk, is_rst, w),
                    instance_path: ip,
                    toggle_count: tog,
                    file_path: pf,
                    line: pl,
                    tie_off: None,
                    bundle_id: None,
                    bundle_label: None,
                });
                sinks.entry(rkey.clone()).or_default().push(Endpoint {
                    node_id: nid.clone(),
                    port_id: pid,
                    net_key: rkey.clone(),
                });
            }

            for wkey in &cl_writes {
                let pid = sanitize_port_id("out", wkey);
                if !seen.insert(pid.clone()) {
                    continue;
                }
                let w = effective_var_width(ast_mod, wkey);
                let (ip, tog) = resolve_wave_match(scope_id, wkey, wave_lookup, wave_by_short);
                let (pf, pl) = var_meta_for(ast_mod, wkey)
                    .map(|v| (v.file_path.clone(), v.line))
                    .filter(|(f, _)| !f.is_empty())
                    .unwrap_or_else(|| first_loc.clone());
                pins.push(SchematicPin {
                    port_id: pid.clone(),
                    name: wkey.clone(),
                    direction: "out".to_string(),
                    width: w,
                    kind: classify_net_kind(wkey, false, false, w),
                    instance_path: ip,
                    toggle_count: tog,
                    file_path: pf,
                    line: pl,
                    tie_off: None,
                    bundle_id: None,
                    bundle_label: None,
                });
                drivers.entry(wkey.clone()).or_default().push(Endpoint {
                    node_id: nid.clone(),
                    port_id: pid,
                    net_key: wkey.clone(),
                });
            }

            let preview: Vec<&str> = cl_writes.iter().take(2).map(|s| s.as_str()).collect();
            let suffix = if cl_writes.len() > 2 {
                format!(" (+{})", cl_writes.len() - 2)
            } else {
                String::new()
            };

            let mut members_info = Vec::with_capacity(chunk.len());
            for (bi, blk) in chunk.iter().enumerate() {
                let w_names: Vec<String> = blk.writes.iter().map(|w| w.scoped_net_name()).collect();
                let r_names: Vec<String> = blk.reads.iter().map(|r| r.scoped_net_name()).collect();
                let m_lbl = if let Some(ref ex) = blk.expr_summary {
                    ex.clone()
                } else if !w_names.is_empty() {
                    format!("{}: {}", blk.kind, w_names.iter().take(2).cloned().collect::<Vec<_>>().join(", "))
                } else {
                    format!("{} #{}", blk.kind, bi + 1)
                };
                members_info.push(ClusterMemberInfo {
                    label: m_lbl,
                    kind: blk.kind.clone(),
                    line: blk.line,
                    writes: w_names,
                    reads: r_names,
                });
            }

            let mut node = SchematicNode {
                id: nid,
                label: if preview.is_empty() {
                    format!("Cluster {prefix} ({})", chunk.len())
                } else {
                    format!("{prefix}: {}{}", preview.join(", "), suffix)
                },
                subtitle: format!("{} {kind} blocks · L{}", chunk.len(), first_loc.1),
                node_type: "logic_cluster".to_string(),
                target_scope_id: None,
                file_path: first_loc.0,
                line: first_loc.1,
                clock_domain: cl_clks.iter().next().cloned(),
                reset_domain: cl_rsts.iter().next().cloned(),
                collapsed_count: Some(chunk.len()),
                array_group: None,
                array_count: None,
                array_members: None,
                cluster_members: Some(members_info),
                fsm_graph: None,
                hazards: Vec::new(),
            lint_counts: None,
                cov_pct: None,
                cov_hits: None,
                cov_total: None,
                expr_summary: None,
                pins,
            };
            annotate_pin_bundles(&mut node, ast_mod);
            result.push(node);
        }
    }
    result
}

fn normalize_array_pattern(inst_name: &str, mod_label: &str) -> Option<String> {
    if !inst_name.contains('[') {
        return None;
    }
    let mut norm = String::with_capacity(inst_name.len());
    let mut chars = inst_name.chars().peekable();
    let mut had_index = false;
    while let Some(c) = chars.next() {
        if c == '[' {
            let mut inner = String::new();
            while let Some(&nc) = chars.peek() {
                chars.next();
                if nc == ']' {
                    break;
                }
                inner.push(nc);
            }
            if !inner.is_empty() && inner.chars().all(|d| d.is_ascii_digit()) {
                norm.push_str("[*]");
                had_index = true;
            } else {
                norm.push('[');
                norm.push_str(&inner);
                norm.push(']');
            }
        } else {
            norm.push(c);
        }
    }
    if had_index {
        Some(format!("{norm}|{mod_label}"))
    } else {
        None
    }
}

pub fn build_scope_schematic(
    scope_id: &str,
    ast_mod: &AstModule,
    ast: &ParsedDesignAst,
    wave_lookup: &HashMap<String, &WaveSignalInfo>,
    wave_by_short: &HashMap<String, &WaveSignalInfo>,
    coverage: Option<&ParsedCoverage>,
) -> SchematicScope {
    if ast_mod.is_interface {
        return build_interface_scope_schematic(scope_id, ast_mod, wave_lookup, wave_by_short);
    }

    let mut nodes: Vec<SchematicNode> = Vec::new();
    let mut edges: Vec<SchematicEdge> = Vec::new();
    let mut edge_dedup: HashSet<(String, String, String, String)> = HashSet::new();

    let mut drivers: HashMap<String, Vec<Endpoint>> = HashMap::new();
    let mut sinks: HashMap<String, Vec<Endpoint>> = HashMap::new();
    let mut alias_sources: HashMap<String, Vec<String>> = HashMap::new();

    let mut iface_usage: HashMap<String, BTreeMap<String, (bool, bool)>> = HashMap::new();
    let mut record_access = |acc: &VarAccess| {
        if let Some((ref iface_inst, ref member)) = acc.iface_ref {
            let entry = iface_usage
                .entry(iface_inst.clone())
                .or_default()
                .entry(member.clone())
                .or_insert((false, false));
            entry.0 |= acc.is_read && !acc.is_write;
            entry.1 |= acc.is_write;
        }
    };
    for cell in &ast_mod.cells {
        for pin in &cell.pins {
            for acc in &pin.connections {
                record_access(acc);
            }
        }
    }
    for blk in &ast_mod.always_blocks {
        for r in &blk.reads {
            record_access(r);
        }
        for w in &blk.writes {
            record_access(w);
        }
    }

    let mut scope_clock_domains: BTreeSet<String> = BTreeSet::new();

    // 1. Module boundary I/O ports
    let mut input_pins = Vec::new();
    let mut output_pins = Vec::new();

    for var in ast_mod.vars.values() {
        if !var.is_port || var.is_param || var.is_iface_ref {
            continue;
        }
        if var.is_clock {
            scope_clock_domains.insert(var.orig_name.clone());
        }
        let (inst_path, toggles) =
            resolve_wave_match(scope_id, &var.name, wave_lookup, wave_by_short);
        let kind = classify_net_kind(&var.name, var.is_clock, var.is_reset, var.width);
        let bundle_meta = if var.is_struct {
            Some((format!("struct_{}", var.name), format!("struct {}", var.dtype_name)))
        } else {
            None
        };

        match var.dir {
            VarDir::Input | VarDir::Inout => {
                let pin_id = sanitize_port_id("pin_in", &var.name);
                drivers.entry(var.name.clone()).or_default().push(Endpoint {
                    node_id: "__inputs__".to_string(),
                    port_id: pin_id.clone(),
                    net_key: var.name.clone(),
                });
                input_pins.push(SchematicPin {
                    port_id: pin_id,
                    name: var.name.clone(),
                    direction: "out".to_string(),
                    width: var.width,
                    kind,
                    instance_path: inst_path,
                    toggle_count: toggles,
                    file_path: var.file_path.clone(),
                    line: var.line,
                    tie_off: None,
                    bundle_id: bundle_meta.as_ref().map(|b| b.0.clone()),
                    bundle_label: bundle_meta.as_ref().map(|b| b.1.clone()),
                });
            }
            VarDir::Output => {
                let pin_id = sanitize_port_id("pin_out", &var.name);
                sinks.entry(var.name.clone()).or_default().push(Endpoint {
                    node_id: "__outputs__".to_string(),
                    port_id: pin_id.clone(),
                    net_key: var.name.clone(),
                });
                output_pins.push(SchematicPin {
                    port_id: pin_id,
                    name: var.name.clone(),
                    direction: "in".to_string(),
                    width: var.width,
                    kind,
                    instance_path: inst_path,
                    toggle_count: toggles,
                    file_path: var.file_path.clone(),
                    line: var.line,
                    tie_off: None,
                    bundle_id: bundle_meta.as_ref().map(|b| b.0.clone()),
                    bundle_label: bundle_meta.as_ref().map(|b| b.1.clone()),
                });
            }
            VarDir::None => {}
        }
    }

    if !input_pins.is_empty() {
        let mut n = SchematicNode {
            id: "__inputs__".to_string(),
            label: "Module Inputs".to_string(),
            subtitle: format!("{} ports", input_pins.len()),
            node_type: "port_in".to_string(),
            target_scope_id: None,
            file_path: ast_mod.file_path.clone(),
            line: ast_mod.line,
            clock_domain: scope_clock_domains.iter().next().cloned(),
            reset_domain: None,
            collapsed_count: None,
            array_group: None,
            array_count: None,
            array_members: None,
            cluster_members: None,
            fsm_graph: None,
            hazards: Vec::new(),
            lint_counts: None,
            cov_pct: None,
            cov_hits: None,
            cov_total: None,
            expr_summary: None,
            pins: input_pins,
        };
        annotate_pin_bundles(&mut n, ast_mod);
        nodes.push(n);
    }

    // 2. Submodule & Interface instances (with normalized generate-array grouping metadata)
    let mut array_buckets: HashMap<String, Vec<ArrayMemberInfo>> = HashMap::new();
    for cell in &ast_mod.cells {
        let child_mod = ast.modules_by_addr.get(&cell.mod_addr).or_else(|| {
            ast.modules_by_name
                .get(&cell.mod_name)
                .and_then(|a| ast.modules_by_addr.get(a))
        });
        let target_label = child_mod
            .map(|m| m.orig_name.clone())
            .unwrap_or_else(|| cell.mod_name.clone());
        if let Some(pat) = normalize_array_pattern(&cell.inst_name, &target_label) {
            array_buckets.entry(pat).or_default().push(ArrayMemberInfo {
                instance_name: cell.inst_name.clone(),
                scope_id: format!("{scope_id}.{}", cell.inst_name),
                line: cell.line,
            });
        }
    }
    let mut attached_array_members: HashSet<String> = HashSet::new();
    for cell in &ast_mod.cells {
        let cell_node_id = format!("cell_{}", cell.inst_name);
        let child_scope_id = format!("{scope_id}.{}", cell.inst_name);
        let child_mod = ast.modules_by_addr.get(&cell.mod_addr).or_else(|| {
            ast.modules_by_name
                .get(&cell.mod_name)
                .and_then(|a| ast.modules_by_addr.get(a))
        });
        let is_iface = child_mod.map(|m| m.is_interface).unwrap_or(false);

        let mut cell_pins = Vec::new();
        let mut seen_port_ids = HashSet::new();
        let mut cell_clk = None;
        let mut cell_rst = None;

        for pin in &cell.pins {
            let child_var = child_mod.and_then(|cm| cm.vars.get(&pin.pin_name));
            let is_output = child_var
                .map(|v| v.dir == VarDir::Output)
                .unwrap_or_else(|| pin.connections.iter().any(|c| c.is_write));
            let width = child_var
                .map(|v| v.width)
                .or_else(|| pin.tie_off.as_ref().map(|t| t.width))
                .unwrap_or(1);
            let is_clk = child_var.map(|v| v.is_clock).unwrap_or(false);
            let is_rst = child_var.map(|v| v.is_reset).unwrap_or(false);

            let primary_conn = pin.connections.first();
            let net_key = primary_conn
                .map(|c| c.scoped_net_name())
                .unwrap_or_else(|| pin.pin_name.clone());

            if is_clk && cell_clk.is_none() {
                cell_clk = Some(net_key.clone());
                scope_clock_domains.insert(net_key.clone());
            }
            if is_rst && cell_rst.is_none() {
                cell_rst = Some(net_key.clone());
            }

            let (inst_path, toggles) = if pin.tie_off.is_some() && pin.connections.is_empty() {
                (String::new(), 0)
            } else {
                resolve_wave_match(scope_id, &net_key, wave_lookup, wave_by_short)
            };
            let kind = classify_net_kind(&net_key, is_clk, is_rst, width);
            let port_id = sanitize_port_id(if is_output { "out" } else { "in" }, &pin.pin_name);
            if !seen_port_ids.insert(port_id.clone()) {
                continue;
            }

            let (pf, pl) = child_var
                .map(|v| (v.file_path.clone(), v.line))
                .filter(|(f, _)| !f.is_empty())
                .unwrap_or_else(|| (cell.file_path.clone(), cell.line));
            cell_pins.push(SchematicPin {
                port_id: port_id.clone(),
                name: pin.pin_name.clone(),
                direction: if is_output { "out" } else { "in" }.to_string(),
                width,
                kind,
                instance_path: inst_path,
                toggle_count: toggles,
                file_path: pf,
                line: pl,
                tie_off: pin.tie_off.as_ref().map(|t| t.value.clone()),
                bundle_id: None,
                bundle_label: None,
            });

            for acc in &pin.connections {
                let conn_key = acc.scoped_net_name();
                if acc.is_write || is_output {
                    drivers.entry(conn_key.clone()).or_default().push(Endpoint {
                        node_id: cell_node_id.clone(),
                        port_id: port_id.clone(),
                        net_key: conn_key,
                    });
                } else {
                    sinks.entry(conn_key.clone()).or_default().push(Endpoint {
                        node_id: cell_node_id.clone(),
                        port_id: port_id.clone(),
                        net_key: conn_key,
                    });
                }
            }
        }

        if is_iface {
            let member_map = iface_usage.get(&cell.inst_name);
            let if_vars: Vec<(&String, &crate::ast::AstVar)> = child_mod
                .map(|cm| {
                    cm.vars
                        .iter()
                        .filter(|(_, v)| !v.is_port && !v.is_param)
                        .collect()
                })
                .unwrap_or_default();

            for (member_name, mvar) in if_vars {
                let full_member = format!("{}.{}", cell.inst_name, member_name);
                let (inst_path, toggles) =
                    resolve_wave_match(scope_id, &full_member, wave_lookup, wave_by_short);
                let kind =
                    classify_net_kind(member_name, mvar.is_clock, mvar.is_reset, mvar.width);
                let (was_read, was_written) = member_map
                    .and_then(|mm| mm.get(member_name))
                    .copied()
                    .unwrap_or((true, true));

                if was_written {
                    let in_pid = sanitize_port_id("if_in", member_name);
                    if seen_port_ids.insert(in_pid.clone()) {
                        cell_pins.push(SchematicPin {
                            port_id: in_pid.clone(),
                            name: format!("{member_name} (in)"),
                            direction: "in".to_string(),
                            width: mvar.width,
                            kind: kind.clone(),
                            instance_path: inst_path.clone(),
                            toggle_count: toggles,
                            file_path: mvar.file_path.clone(),
                            line: mvar.line,
                            tie_off: None,
                            bundle_id: Some(format!("if_{}", cell.inst_name)),
                            bundle_label: Some(format!("IF {}", cell.inst_name)),
                        });
                        sinks.entry(full_member.clone()).or_default().push(Endpoint {
                            node_id: cell_node_id.clone(),
                            port_id: in_pid,
                            net_key: full_member.clone(),
                        });
                    }
                }
                if was_read {
                    let out_pid = sanitize_port_id("if_out", member_name);
                    if seen_port_ids.insert(out_pid.clone()) {
                        cell_pins.push(SchematicPin {
                            port_id: out_pid.clone(),
                            name: format!("{member_name} (out)"),
                            direction: "out".to_string(),
                            width: mvar.width,
                            kind,
                            instance_path: inst_path,
                            toggle_count: toggles,
                            file_path: mvar.file_path.clone(),
                            line: mvar.line,
                            tie_off: None,
                            bundle_id: Some(format!("if_{}", cell.inst_name)),
                            bundle_label: Some(format!("IF {}", cell.inst_name)),
                        });
                        drivers.entry(full_member.clone()).or_default().push(Endpoint {
                            node_id: cell_node_id.clone(),
                            port_id: out_pid,
                            net_key: full_member.clone(),
                        });
                    }
                }
            }
        }

        let target_label = child_mod
            .map(|m| m.orig_name.clone())
            .unwrap_or_else(|| cell.mod_name.clone());
        let arr_pat = normalize_array_pattern(&cell.inst_name, &target_label);
        let (array_group, array_count, array_members) = match arr_pat {
            Some(ref pat) => {
                if let Some(members) = array_buckets.get(pat) {
                    if members.len() >= 3 {
                        let first_time = attached_array_members.insert(pat.clone());
                        (
                            Some(pat.clone()),
                            Some(members.len()),
                            if first_time { Some(members.clone()) } else { None },
                        )
                    } else {
                        (None, None, None)
                    }
                } else {
                    (None, None, None)
                }
            }
            None => (None, None, None),
        };
        let child_cov = coverage.and_then(|cov| cov.scope_metrics(&child_scope_id, &target_label).0);

        let mut cell_node = SchematicNode {
            id: cell_node_id,
            label: cell.inst_name.clone(),
            subtitle: if is_iface {
                format!("interface {target_label}")
            } else {
                target_label
            },
            node_type: if is_iface {
                "interface".to_string()
            } else {
                "submodule".to_string()
            },
            target_scope_id: if child_mod.is_some() {
                Some(child_scope_id)
            } else {
                None
            },
            file_path: cell.file_path.clone(),
            line: cell.line,
            clock_domain: cell_clk,
            reset_domain: cell_rst,
            collapsed_count: None,
            array_group,
            array_count,
            array_members,
            cluster_members: None,
            fsm_graph: None,
            hazards: Vec::new(),
            lint_counts: None,
            cov_pct: child_cov,
            cov_hits: None,
            cov_total: None,
            expr_summary: None,
            pins: cell_pins,
        };
        annotate_pin_bundles(&mut cell_node, ast_mod);
        nodes.push(cell_node);
    }

    // 3. Separate simple passthrough aliases from procedural & combinational logic (zero truncation!)
    let mut ff_comb_blocks = Vec::new();
    let mut nontrivial_assigns = Vec::new();

    for blk in &ast_mod.always_blocks {
        for c in &blk.clock_vars {
            scope_clock_domains.insert(c.clone());
        }
        if blk.kind == "cont_assign" {
            if blk.is_simple_alias {
                if let (Some(src), Some(dst)) = (blk.reads.first(), blk.writes.first()) {
                    let skey = src.scoped_net_name();
                    let dkey = dst.scoped_net_name();
                    if skey != dkey {
                        alias_sources.entry(dkey).or_default().push(skey);
                    }
                }
            } else {
                nontrivial_assigns.push(blk);
            }
        } else {
            ff_comb_blocks.push(blk);
        }
    }

    let is_skip_var = |base: &str| -> bool {
        ast_mod
            .vars
            .get(base)
            .map(|v| v.is_memory || v.is_iface_ref)
            .unwrap_or(false)
    };

    const DETAILED_BLOCK_THRESHOLD: usize = 18;
    let mut clustered_blocks = 0usize;

    if ff_comb_blocks.len() <= DETAILED_BLOCK_THRESHOLD {
        for (idx, blk) in ff_comb_blocks.iter().enumerate() {
            nodes.push(build_logic_block_node(
                format!("logic_{idx}"),
                blk,
                idx,
                scope_id,
                ast_mod,
                wave_lookup,
                wave_by_short,
                &mut sinks,
                &mut drivers,
            ));
        }
    } else {
        // Prioritize FSMs and latches individually so critical control/hazards stay expanded;
        // semantically cluster remaining overflow blocks so zero logic is ever truncated!
        let mut priority_blocks = Vec::new();
        let mut overflow_blocks = Vec::new();

        for (idx, blk) in ff_comb_blocks.iter().enumerate() {
            let writes_enum = blk
                .writes
                .iter()
                .any(|w| ast_mod.vars.get(&w.base_name).map(|v| v.is_enum).unwrap_or(false));
            let is_priority = writes_enum
                || blk.kind == "always_latch"
                || priority_blocks.len() < 12;
            if is_priority && priority_blocks.len() < 24 {
                priority_blocks.push((idx, *blk));
            } else {
                overflow_blocks.push(*blk);
            }
        }

        for (idx, blk) in priority_blocks {
            nodes.push(build_logic_block_node(
                format!("logic_{idx}"),
                blk,
                idx,
                scope_id,
                ast_mod,
                wave_lookup,
                wave_by_short,
                &mut sinks,
                &mut drivers,
            ));
        }

        if !overflow_blocks.is_empty() {
            clustered_blocks = overflow_blocks.len();
            let cl_nodes = build_clustered_logic_nodes(
                &overflow_blocks,
                scope_id,
                ast_mod,
                wave_lookup,
                wave_by_short,
                &mut sinks,
                &mut drivers,
            );
            nodes.extend(cl_nodes);
        }
    }

    // 4. Cohesive clustered non-trivial cont_assign nodes
    let comb_clusters = cluster_cont_assigns(&nontrivial_assigns, ast_mod);
    for (cidx, cluster) in comb_clusters.into_iter().enumerate() {
        let nid = format!("comb_{cidx}");
        let mut pins = Vec::new();
        let mut seen = HashSet::new();

        let mut cl_reads: BTreeSet<String> = BTreeSet::new();
        let mut cl_writes: BTreeSet<String> = BTreeSet::new();
        let mut first_loc = (ast_mod.file_path.clone(), ast_mod.line);

        for (i, blk) in cluster.iter().enumerate() {
            if i == 0 && !blk.file_path.is_empty() {
                first_loc = (blk.file_path.clone(), blk.line);
            }
            for w in &blk.writes {
                if !is_skip_var(&w.base_name) {
                    cl_writes.insert(w.scoped_net_name());
                }
            }
        }
        for blk in &cluster {
            for r in &blk.reads {
                if !is_skip_var(&r.base_name) {
                    let k = r.scoped_net_name();
                    if !cl_writes.contains(&k) {
                        cl_reads.insert(k);
                    }
                }
            }
        }

        if cl_writes.is_empty() {
            continue;
        }

        for rkey in &cl_reads {
            let pid = sanitize_port_id("in", rkey);
            if !seen.insert(pid.clone()) {
                continue;
            }
            let var_meta = var_meta_for(ast_mod, rkey);
            let w = effective_var_width(ast_mod, rkey);
            let is_clk = var_meta.map(|v| v.is_clock).unwrap_or(false);
            let is_rst = var_meta.map(|v| v.is_reset).unwrap_or(false);
            let (ip, tog) = resolve_wave_match(scope_id, rkey, wave_lookup, wave_by_short);
            let (pf, pl) = var_meta
                .map(|v| (v.file_path.clone(), v.line))
                .filter(|(f, _)| !f.is_empty())
                .unwrap_or_else(|| first_loc.clone());
            pins.push(SchematicPin {
                port_id: pid.clone(),
                name: rkey.clone(),
                direction: "in".to_string(),
                width: w,
                kind: classify_net_kind(rkey, is_clk, is_rst, w),
                instance_path: ip,
                toggle_count: tog,
                file_path: pf,
                line: pl,
                tie_off: None,
                bundle_id: None,
                bundle_label: None,
            });
            sinks.entry(rkey.clone()).or_default().push(Endpoint {
                node_id: nid.clone(),
                port_id: pid,
                net_key: rkey.clone(),
            });
        }

        for wkey in &cl_writes {
            let pid = sanitize_port_id("out", wkey);
            if !seen.insert(pid.clone()) {
                continue;
            }
            let w = effective_var_width(ast_mod, wkey);
            let (ip, tog) = resolve_wave_match(scope_id, wkey, wave_lookup, wave_by_short);
            let (pf, pl) = var_meta_for(ast_mod, wkey)
                .map(|v| (v.file_path.clone(), v.line))
                .filter(|(f, _)| !f.is_empty())
                .unwrap_or_else(|| first_loc.clone());
            pins.push(SchematicPin {
                port_id: pid.clone(),
                name: wkey.clone(),
                direction: "out".to_string(),
                width: w,
                kind: classify_net_kind(wkey, false, false, w),
                instance_path: ip,
                toggle_count: tog,
                file_path: pf,
                line: pl,
                tie_off: None,
                bundle_id: None,
                bundle_label: None,
            });
            drivers.entry(wkey.clone()).or_default().push(Endpoint {
                node_id: nid.clone(),
                port_id: pid,
                net_key: wkey.clone(),
            });
        }

        let preview: Vec<&str> = cl_writes.iter().take(2).map(|s| s.as_str()).collect();
        let suffix = if cl_writes.len() > 2 {
            format!(" (+{})", cl_writes.len() - 2)
        } else {
            String::new()
        };

        let mut comb_members = Vec::with_capacity(cluster.len());
        for (bi, blk) in cluster.iter().enumerate() {
            let w_names: Vec<String> = blk.writes.iter().map(|w| w.scoped_net_name()).collect();
            let r_names: Vec<String> = blk.reads.iter().map(|r| r.scoped_net_name()).collect();
            let m_lbl = blk.expr_summary.clone().unwrap_or_else(|| {
                if !w_names.is_empty() {
                    format!("assign {}", w_names.iter().take(2).cloned().collect::<Vec<_>>().join(", "))
                } else {
                    format!("assign #{}", bi + 1)
                }
            });
            comb_members.push(ClusterMemberInfo {
                label: m_lbl,
                kind: blk.kind.clone(),
                line: blk.line,
                writes: w_names,
                reads: r_names,
            });
        }

        let mut node = SchematicNode {
            id: nid,
            label: format!("Comb: {}{}", preview.join(", "), suffix),
            subtitle: format!("{} assigns · L{}", cluster.len(), first_loc.1),
            node_type: "cont_assign".to_string(),
            target_scope_id: None,
            file_path: first_loc.0,
            line: first_loc.1,
            clock_domain: None,
            reset_domain: None,
            collapsed_count: None,
            array_group: None,
            array_count: None,
            array_members: None,
            cluster_members: if comb_members.len() > 1 { Some(comb_members) } else { None },
            fsm_graph: None,
            hazards: Vec::new(),
            lint_counts: None,
            cov_pct: None,
            cov_hits: None,
            cov_total: None,
            expr_summary: cluster.first().and_then(|b| b.expr_summary.clone()),
            pins,
        };
        annotate_pin_bundles(&mut node, ast_mod);
        nodes.push(node);
    }

    if !output_pins.is_empty() {
        let mut n = SchematicNode {
            id: "__outputs__".to_string(),
            label: "Module Outputs".to_string(),
            subtitle: format!("{} ports", output_pins.len()),
            node_type: "port_out".to_string(),
            target_scope_id: None,
            file_path: ast_mod.file_path.clone(),
            line: ast_mod.line,
            clock_domain: scope_clock_domains.iter().next().cloned(),
            reset_domain: None,
            collapsed_count: None,
            array_group: None,
            array_count: None,
            array_members: None,
            cluster_members: None,
            fsm_graph: None,
            hazards: Vec::new(),
            lint_counts: None,
            cov_pct: None,
            cov_hits: None,
            cov_total: None,
            expr_summary: None,
            pins: output_pins,
        };
        annotate_pin_bundles(&mut n, ast_mod);
        nodes.push(n);
    }

    let iface_node_ids: HashSet<String> = nodes
        .iter()
        .filter(|n| n.node_type == "interface")
        .map(|n| n.id.clone())
        .collect();

    // Bidirectional slice & struct-aware driver lookup
    let find_drivers_for = |target_net: &str, dst_node_id: &str| -> Vec<Endpoint> {
        let mut results = Vec::new();
        let mut queue: VecDeque<String> = VecDeque::new();
        let mut visited: HashSet<String> = HashSet::new();
        queue.push_back(target_net.to_string());
        visited.insert(target_net.to_string());

        let mut steps = 0usize;
        while let Some(cur) = queue.pop_front() {
            if steps > 48 {
                break;
            }
            steps += 1;
            let mut found_here = false;

            if let Some(exact_list) = drivers.get(&cur) {
                let mut filtered: Vec<Endpoint> = exact_list
                    .iter()
                    .filter(|ep| ep.node_id != dst_node_id)
                    .cloned()
                    .collect();
                if !iface_node_ids.contains(dst_node_id) {
                    let iface_eps: Vec<Endpoint> = filtered
                        .iter()
                        .filter(|ep| iface_node_ids.contains(&ep.node_id))
                        .cloned()
                        .collect();
                    if !iface_eps.is_empty() {
                        filtered = iface_eps;
                    }
                }
                if !filtered.is_empty() {
                    results.extend(filtered);
                    found_here = true;
                }
            }

            // Whole-vector / whole-struct parent driver when consumer reads a slice or struct member
            if !found_here {
                for parent_key in parent_keys_for(&cur) {
                    if let Some(parent_list) = drivers.get(&parent_key) {
                        let filtered: Vec<Endpoint> = parent_list
                            .iter()
                            .filter(|ep| ep.node_id != dst_node_id)
                            .cloned()
                            .collect();
                        if !filtered.is_empty() {
                            results.extend(filtered);
                            found_here = true;
                        }
                    }
                    if let Some(srcs) = alias_sources.get(&parent_key) {
                        for s in srcs {
                            if visited.insert(s.clone()) {
                                queue.push_back(s.clone());
                            }
                        }
                    }
                }
            }

            // Child slices/members when consumer reads whole vector/struct
            if !found_here && split_base_and_slice(&cur).1.is_none() {
                for (drv_key, drv_list) in &drivers {
                    let is_child = drv_key.starts_with(&format!("{cur}["))
                        || drv_key.starts_with(&format!("{cur}."));
                    if is_child {
                        let filtered: Vec<Endpoint> = drv_list
                            .iter()
                            .filter(|ep| ep.node_id != dst_node_id)
                            .cloned()
                            .collect();
                        if !filtered.is_empty() {
                            results.extend(filtered);
                            found_here = true;
                        }
                    }
                }
            }

            // Enclosing constant-range slices (e.g. consumer reads `bus[3:0]`, driver writes `bus[7:0]`)
            if !found_here {
                if let (cur_base, Some(cur_sl)) = split_base_and_slice(&cur) {
                    if let Some((c_lo, c_hi)) = parse_slice_bounds(cur_sl) {
                        for (drv_key, drv_list) in &drivers {
                            let (d_base, d_sl) = split_base_and_slice(drv_key);
                            if d_base == cur_base {
                                if let Some(dsl) = d_sl {
                                    if let Some((d_lo, d_hi)) = parse_slice_bounds(dsl) {
                                        if d_lo <= c_lo && d_hi >= c_hi {
                                            results.extend(
                                                drv_list
                                                    .iter()
                                                    .filter(|ep| ep.node_id != dst_node_id)
                                                    .cloned(),
                                            );
                                            found_here = true;
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }

            if let Some(srcs) = alias_sources.get(&cur) {
                for s in srcs {
                    if visited.insert(s.clone()) {
                        queue.push_back(s.clone());
                    }
                }
            } else if !found_here && split_base_and_slice(&cur).1.is_none() {
                for (dst_key, srcs) in &alias_sources {
                    let is_child = dst_key.starts_with(&format!("{cur}["))
                        || dst_key.starts_with(&format!("{cur}."));
                    if is_child {
                        for s in srcs {
                            if visited.insert(s.clone()) {
                                queue.push_back(s.clone());
                            }
                        }
                    }
                }
            }
        }
        results
    };

    // 5. Connect all sinks back to resolved driver endpoints
    let mut max_toggle = 0usize;
    for (sink_net, sink_list) in &sinks {
        for dst in sink_list {
            let drv_list = find_drivers_for(sink_net, &dst.node_id);
            for src in &drv_list {
                if src.node_id == dst.node_id {
                    continue;
                }
                let key = (
                    src.node_id.clone(),
                    src.port_id.clone(),
                    dst.node_id.clone(),
                    dst.port_id.clone(),
                );
                if !edge_dedup.insert(key) {
                    continue;
                }

                let display_net = if src.node_id == "__inputs__" {
                    if split_base_and_slice(sink_net).1.is_some()
                        || sink_net.starts_with(&format!("{}.", src.net_key))
                    {
                        sink_net.clone()
                    } else {
                        src.net_key.clone()
                    }
                } else if dst.node_id == "__outputs__" {
                    dst.net_key.clone()
                } else if split_base_and_slice(&src.net_key).1.is_some() {
                    src.net_key.clone()
                } else {
                    sink_net.clone()
                };

                let var_meta = var_meta_for(ast_mod, &display_net)
                    .or_else(|| var_meta_for(ast_mod, &src.net_key));
                let width = effective_var_width(ast_mod, &display_net);
                let is_clk = var_meta.map(|v| v.is_clock).unwrap_or(false);
                let is_rst = var_meta.map(|v| v.is_reset).unwrap_or(false);
                let (inst_path, toggles) =
                    resolve_wave_match(scope_id, &display_net, wave_lookup, wave_by_short);
                max_toggle = max_toggle.max(toggles);
                let kind = classify_net_kind(&display_net, is_clk, is_rst, width);

                let eid = format!("e_{}", edges.len());
                edges.push(SchematicEdge {
                    id: eid,
                    net_name: display_net,
                    instance_path: inst_path,
                    source_node: src.node_id.clone(),
                    source_port: src.port_id.clone(),
                    target_node: dst.node_id.clone(),
                    target_port: dst.port_id.clone(),
                    width,
                    kind,
                    toggle_count: toggles,
                    is_cdc: false,
                    src_clock: None,
                    dst_clock: None,
                });
            }
        }
    }

    for node in &mut nodes {
        for p in &node.pins {
            max_toggle = max_toggle.max(p.toggle_count);
        }
        // Propagate block-level line coverage onto non-container RTL blocks
        if let Some(cov) = coverage {
            if node.cov_pct.is_none()
                && !matches!(node.node_type.as_str(), "port_in" | "port_out" | "submodule" | "interface")
            {
                let span = if node.node_type == "fsm" { 20 } else { 8 };
                if let Some((hits, tot, pct)) = cov.block_line_coverage(&node.file_path, node.line, span) {
                    node.cov_hits = Some(hits);
                    node.cov_total = Some(tot);
                    node.cov_pct = Some(pct);
                }
            }
        }
    }

    // Annotate multi-driver & undriven AST hazards directly onto schematic blocks
    let mut inbound_ports_by_node: HashMap<String, HashSet<String>> = HashMap::new();
    for e in &edges {
        inbound_ports_by_node
            .entry(e.target_node.clone())
            .or_default()
            .insert(e.target_port.clone());
    }
    let mut multi_driver_nodes: HashMap<String, Vec<String>> = HashMap::new();
    for (net_key, eps) in &drivers {
        if split_base_and_slice(net_key).1.is_some() {
            continue;
        }
        let distinct_nodes: BTreeSet<&str> = eps.iter().map(|ep| ep.node_id.as_str()).collect();
        if distinct_nodes.len() > 1 {
            for nid in distinct_nodes {
                multi_driver_nodes
                    .entry(nid.to_string())
                    .or_default()
                    .push(net_key.clone());
            }
        }
    }

    let has_wave = !wave_lookup.is_empty();
    for node in &mut nodes {
        if node.node_type == "port_in" || node.node_type == "interface" {
            continue;
        }
        if let Some(md_nets) = multi_driver_nodes.get(&node.id) {
            for net in md_nets.iter().take(16) {
                node.hazards.push(SchematicHazard {
                    kind: "multi_driver".to_string(),
                    message: format!("Multiple drivers on net '{net}'"),
                    file_path: node.file_path.clone(),
                    line: node.line,
                });
            }
        }
        if !ast_mod.always_blocks.is_empty() {
            let driven_ports = inbound_ports_by_node.get(&node.id);
            let mut undriven_cnt = 0usize;
            for p in &node.pins {
                if p.direction == "in"
                    && p.tie_off.is_none()
                    && p.kind != "clock"
                    && p.kind != "reset"
                    && !driven_ports.map(|s| s.contains(&p.port_id)).unwrap_or(false)
                {
                    undriven_cnt += 1;
                    if undriven_cnt <= 16 {
                        node.hazards.push(SchematicHazard {
                            kind: "undriven".to_string(),
                            message: format!("Undriven input '{}'", p.name),
                            file_path: p.file_path.clone(),
                            line: p.line,
                        });
                    }
                }
            }
        }
        if has_wave
            && !matches!(node.node_type.as_str(), "port_in" | "port_out" | "initial")
        {
            let non_clk_outs: Vec<&SchematicPin> = node
                .pins
                .iter()
                .filter(|p| p.direction == "out" && p.kind != "clock" && p.kind != "reset")
                .collect();
            if !non_clk_outs.is_empty() && non_clk_outs.iter().all(|p| p.toggle_count == 0) {
                node.hazards.push(SchematicHazard {
                    kind: "dead_logic".to_string(),
                    message: "Zero-toggle output block (unexercised logic)".to_string(),
                    file_path: node.file_path.clone(),
                    line: node.line,
                });
            }
        }
    }

    // Detect Clock-Domain Crossings (CDC) across mismatched clock domains on sequential/submodule nodes
    let node_meta_for_cdc: HashMap<String, (Option<String>, String, String, u32)> = nodes
        .iter()
        .map(|n| {
            (
                n.id.clone(),
                (
                    n.clock_domain.clone(),
                    n.node_type.clone(),
                    n.label.clone(),
                    n.line,
                ),
            )
        })
        .collect();
    let mut cdc_hazards_by_target: HashMap<String, Vec<SchematicHazard>> = HashMap::new();
    for e in &mut edges {
        if e.kind == "clock" || e.kind == "reset" {
            continue;
        }
        let Some((s_clk_opt, s_type, _, _)) = node_meta_for_cdc.get(&e.source_node) else {
            continue;
        };
        let Some((d_clk_opt, d_type, d_label, _)) = node_meta_for_cdc.get(&e.target_node) else {
            continue;
        };
        let seq_like = |t: &str| matches!(t, "always_ff" | "fsm" | "always_latch" | "submodule");
        if !seq_like(s_type) || !seq_like(d_type) {
            continue;
        }
        if let (Some(sc), Some(dc)) = (s_clk_opt, d_clk_opt) {
            if sc != dc && !sc.is_empty() && !dc.is_empty() {
                e.is_cdc = true;
                e.src_clock = Some(sc.clone());
                e.dst_clock = Some(dc.clone());
                let net_lc = e.net_name.to_ascii_lowercase();
                let dst_lc = d_label.to_ascii_lowercase();
                let looks_sync = net_lc.contains("sync")
                    || dst_lc.contains("sync")
                    || net_lc.contains("cdc")
                    || net_lc.contains("gray")
                    || dst_lc.contains("fifo");
                if !looks_sync {
                    let list = cdc_hazards_by_target.entry(e.target_node.clone()).or_default();
                    if list.len() < 16 {
                        list.push(SchematicHazard {
                            kind: "cdc".to_string(),
                            message: format!("Clock-domain crossing '{}' ({sc} -> {dc})", e.net_name),
                            file_path: ast_mod.file_path.clone(),
                            line: ast_mod.line,
                        });
                    }
                }
            }
        }
    }
    for node in &mut nodes {
        if let Some(hzs) = cdc_hazards_by_target.remove(&node.id) {
            node.hazards.extend(hzs);
        }
    }

    let (structural_nodes, structural_edges) = build_structural_projection(&nodes, &edges);

    SchematicScope {
        scope_id: scope_id.to_string(),
        module_name: ast_mod.name.clone(),
        orig_name: ast_mod.orig_name.clone(),
        is_interface: ast_mod.is_interface,
        file_path: ast_mod.file_path.clone(),
        line: ast_mod.line,
        max_toggle_count: max_toggle,
        clock_domains: scope_clock_domains.into_iter().collect(),
        clustered_blocks,
        nodes,
        edges,
        structural_nodes,
        structural_edges,
        lint_counts: None,
    }
}

pub fn build_schematic_bundle(
    ast: &ParsedDesignAst,
    wave_signals: &[WaveSignalInfo],
    coverage: Option<&ParsedCoverage>,
) -> (Option<HierarchyNode>, BTreeMap<String, SchematicScope>) {
    let mut wave_lookup: HashMap<String, &WaveSignalInfo> = HashMap::new();
    let mut wave_by_short: HashMap<String, &WaveSignalInfo> = HashMap::new();
    let mut sig_counts_by_scope: HashMap<String, (usize, usize)> = HashMap::new();

    for ws in wave_signals {
        let norm_inst = normalize_verilator_ident(&ws.instance_path);
        wave_lookup.insert(ws.instance_path.clone(), ws);
        if norm_inst != ws.instance_path {
            wave_lookup.insert(norm_inst, ws);
        }
        wave_by_short.entry(ws.name.clone()).or_insert(ws);
        let scope_key = normalize_verilator_ident(&ws.scope_path.join("."));
        let norm_scope = scope_key.strip_prefix("TOP.").unwrap_or(&scope_key).to_string();
        let entry = sig_counts_by_scope.entry(norm_scope).or_insert((0, 0));
        entry.0 += 1;
        if ws.toggle_count > 0 {
            entry.1 += 1;
        }
    }

    let Some(top_addr) = ast.modules_by_name.get(&ast.top_module) else {
        return (None, BTreeMap::new());
    };
    let Some(top_mod) = ast.modules_by_addr.get(top_addr) else {
        return (None, BTreeMap::new());
    };

    let mut scopes: BTreeMap<String, SchematicScope> = BTreeMap::new();
    let mut active_mod_stack: HashSet<String> = HashSet::new();

    #[allow(clippy::too_many_arguments)]
    fn walk_hierarchy(
        inst_name: &str,
        scope_id: &str,
        ast_mod: &AstModule,
        ast: &ParsedDesignAst,
        wave_lookup: &HashMap<String, &WaveSignalInfo>,
        wave_by_short: &HashMap<String, &WaveSignalInfo>,
        sig_counts_by_scope: &HashMap<String, (usize, usize)>,
        coverage: Option<&ParsedCoverage>,
        scopes: &mut BTreeMap<String, SchematicScope>,
        active_mod_stack: &mut HashSet<String>,
        depth: u32,
    ) -> HierarchyNode {
        let sc = build_scope_schematic(scope_id, ast_mod, ast, wave_lookup, wave_by_short, coverage);
        scopes.insert(scope_id.to_string(), sc);

        let mut children = Vec::new();
        if depth < 64 && active_mod_stack.insert(ast_mod.addr.clone()) {
            for cell in &ast_mod.cells {
                let child_mod = ast.modules_by_addr.get(&cell.mod_addr).or_else(|| {
                    ast.modules_by_name
                        .get(&cell.mod_name)
                        .and_then(|a| ast.modules_by_addr.get(a))
                });
                if let Some(cm) = child_mod {
                    let child_scope = format!("{scope_id}.{}", cell.inst_name);
                    children.push(walk_hierarchy(
                        &cell.inst_name,
                        &child_scope,
                        cm,
                        ast,
                        wave_lookup,
                        wave_by_short,
                        sig_counts_by_scope,
                        coverage,
                        scopes,
                        active_mod_stack,
                        depth + 1,
                    ));
                }
            }
            active_mod_stack.remove(&ast_mod.addr);
        }

        let ast_sig_count = ast_mod
            .vars
            .values()
            .filter(|v| !v.is_param && !v.is_iface_ref)
            .count();
        let (wf_sig_count, active_signals) =
            sig_counts_by_scope.get(scope_id).copied().unwrap_or((0, 0));
        let (line_cov_pct, toggle_cov_pct) = coverage
            .map(|c| c.scope_metrics(scope_id, &ast_mod.orig_name))
            .unwrap_or((None, None));

        HierarchyNode {
            instance_name: inst_name.to_string(),
            scope_id: scope_id.to_string(),
            module_name: ast_mod.name.clone(),
            orig_name: ast_mod.orig_name.clone(),
            is_interface: ast_mod.is_interface,
            file_path: ast_mod.file_path.clone(),
            line: ast_mod.line,
            signal_count: wf_sig_count.max(ast_sig_count),
            active_signals,
            line_cov_pct,
            toggle_cov_pct,
            children,
        }
    }

    let root = walk_hierarchy(
        &top_mod.orig_name,
        &top_mod.orig_name,
        top_mod,
        ast,
        &wave_lookup,
        &wave_by_short,
        &sig_counts_by_scope,
        coverage,
        &mut scopes,
        &mut active_mod_stack,
        0,
    );

    (Some(root), scopes)
}

pub fn collect_fsm_timeline_specs(ast: &ParsedDesignAst) -> Vec<crate::waveform::FsmTimelineSpec> {
    let mut specs = Vec::new();
    let Some(top_addr) = ast.modules_by_name.get(&ast.top_module) else {
        return specs;
    };
    let Some(top_mod) = ast.modules_by_addr.get(top_addr) else {
        return specs;
    };
    let mut active = HashSet::new();
    fn walk(
        scope_id: &str,
        ast_mod: &AstModule,
        ast: &ParsedDesignAst,
        active: &mut HashSet<String>,
        out: &mut Vec<crate::waveform::FsmTimelineSpec>,
        depth: usize,
    ) {
        for blk in &ast_mod.always_blocks {
            if let Some(ref fg) = blk.fsm_graph {
                let mut enum_by_val = HashMap::new();
                for (name, cval) in &fg.states {
                    if let Some(v) = crate::ast::parse_sv_const(cval) {
                        enum_by_val.insert(v, name.clone());
                    }
                }
                if !enum_by_val.is_empty() {
                    out.push(crate::waveform::FsmTimelineSpec {
                        scope_id: scope_id.to_string(),
                        state_var: fg.state_var.clone(),
                        enum_by_val,
                    });
                }
            }
        }
        if depth < 64 && active.insert(ast_mod.addr.clone()) {
            for cell in &ast_mod.cells {
                let child = ast.modules_by_addr.get(&cell.mod_addr).or_else(|| {
                    ast.modules_by_name
                        .get(&cell.mod_name)
                        .and_then(|a| ast.modules_by_addr.get(a))
                });
                if let Some(cm) = child {
                    let c_scope = format!("{scope_id}.{}", cell.inst_name);
                    walk(&c_scope, cm, ast, active, out, depth + 1);
                }
            }
            active.remove(&ast_mod.addr);
        }
    }
    walk(&top_mod.orig_name, top_mod, ast, &mut active, &mut specs, 0);
    specs
}

pub fn attach_waveform_timeline_to_scopes(
    scopes: &mut BTreeMap<String, SchematicScope>,
    extras: &crate::waveform::WaveformTimelineExtras,
) {
    for (sid, sc) in scopes.iter_mut() {
        for node in &mut sc.nodes {
            if let Some(ref mut fg) = node.fsm_graph {
                let key = format!("{sid}::{}", fg.state_var);
                if let Some(visits) = extras.fsm_visits.get(&key) {
                    fg.state_visits = visits.clone();
                }
            }
        }
        for node in &mut sc.structural_nodes {
            if let Some(ref mut fg) = node.fsm_graph {
                let key = format!("{sid}::{}", fg.state_var);
                if let Some(visits) = extras.fsm_visits.get(&key) {
                    fg.state_visits = visits.clone();
                }
            }
        }
    }
}
