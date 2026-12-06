use crate::ast::{AstModule, ParsedDesignAst, VarAccess, VarDir};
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
    pub children: Vec<HierarchyNode>,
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
}

#[derive(Debug, Clone, Serialize)]
pub struct SchematicNode {
    pub id: String,
    pub label: String,
    pub subtitle: String,
    pub node_type: String, // "port_in" | "port_out" | "submodule" | "interface" | "always_ff" | "always_comb" | "cont_assign" | "fsm"
    pub target_scope_id: Option<String>,
    pub file_path: String,
    pub line: u32,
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
    pub nodes: Vec<SchematicNode>,
    pub edges: Vec<SchematicEdge>,
    pub structural_nodes: Vec<SchematicNode>,
    pub structural_edges: Vec<SchematicEdge>,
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

fn var_meta_for<'a>(ast_mod: &'a AstModule, net_key: &str) -> Option<&'a crate::ast::AstVar> {
    let (base, _) = split_base_and_slice(net_key);
    ast_mod
        .vars
        .get(base)
        .or_else(|| base.split('.').next().and_then(|root| ast_mod.vars.get(root)))
}

fn resolve_wave_match(
    scope_prefix: &str,
    net_key: &str,
    wave_lookup: &HashMap<String, &WaveSignalInfo>,
    wave_by_short: &HashMap<String, &WaveSignalInfo>,
) -> (String, usize) {
    let (base, slice) = split_base_and_slice(net_key);
    let mut candidates = Vec::with_capacity(6);
    if let Some(sl) = slice {
        // Verilator/wellen emits unpacked array slices as `scope.arr.[idx]`
        candidates.push(format!("{scope_prefix}.{base}.{sl}"));
        candidates.push(format!("TOP.{scope_prefix}.{base}.{sl}"));
    }
    candidates.push(format!("{scope_prefix}.{base}"));
    candidates.push(format!("TOP.{scope_prefix}.{base}"));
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

    // Union-find to keep connected combinational chains / paired lane slices together without building one giant soup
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

    // 1. Merge assigns writing slices of the same base vector/array (e.g. lane_out_ready[0/1])
    for group in writers_by_base.values() {
        if group.len() > 1 && group.len() <= 8 {
            for &i in &group[1..] {
                union(&mut parent, group[0], i);
            }
        }
    }

    // 2. Merge writer -> internal reader chains if cluster stays readable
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

    // 3. Merge simple sibling flags reading the exact same single internal signal (e.g. full/empty/almost_* from fifo_count)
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

    // Split any oversized group (> 5 assigns) into sub-chunks so nodes stay clean
    let mut final_clusters = Vec::new();
    for (_, g) in groups {
        for chunk in g.chunks(5) {
            final_clusters.push(chunk.to_vec());
        }
    }
    final_clusters
}

fn build_structural_projection(
    nodes: &[SchematicNode],
    edges: &[SchematicEdge],
) -> (Vec<SchematicNode>, Vec<SchematicEdge>) {
    let keep_types: HashSet<&str> = ["port_in", "port_out", "submodule", "interface"]
        .into_iter()
        .collect();

    let kept_nodes: Vec<SchematicNode> = nodes
        .iter()
        .filter(|n| keep_types.contains(n.node_type.as_str()))
        .cloned()
        .collect();
    let kept_ids: HashSet<&str> = kept_nodes.iter().map(|n| n.id.as_str()).collect();

    // Adjacency through non-structural logic nodes for path compression
    let mut out_adj: HashMap<&str, Vec<&SchematicEdge>> = HashMap::new();
    for e in edges {
        out_adj.entry(e.source_node.as_str()).or_default().push(e);
    }

    let mut structural_edges = Vec::new();
    let mut dedup: HashSet<(String, String, String, String, String)> = HashSet::new();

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
                if dedup.insert(key) {
                    structural_edges.push(SchematicEdge {
                        id: format!("se_{}", structural_edges.len()),
                        ..(**fe).clone()
                    });
                }
                continue;
            }

            // BFS forward across intermediate logic blocks only (non-clock/reset datapath + control)
            let mut q: VecDeque<(&str, usize)> = VecDeque::new();
            let mut visited: HashSet<&str> = HashSet::new();
            q.push_back((fe.target_node.as_str(), 0));
            visited.insert(fe.target_node.as_str());

            while let Some((cur, depth)) = q.pop_front() {
                if depth >= 4 {
                    continue;
                }
                if let Some(next_edges) = out_adj.get(cur) {
                    for ne in next_edges {
                        if kept_ids.contains(ne.target_node.as_str()) {
                            if start_node.id == ne.target_node {
                                continue;
                            }
                            let key = (
                                start_node.id.clone(),
                                fe.source_port.clone(),
                                ne.target_node.clone(),
                                ne.target_port.clone(),
                                fe.net_name.clone(),
                            );
                            if dedup.insert(key) {
                                structural_edges.push(SchematicEdge {
                                    id: format!("se_{}", structural_edges.len()),
                                    net_name: fe.net_name.clone(),
                                    instance_path: fe.instance_path.clone(),
                                    source_node: start_node.id.clone(),
                                    source_port: fe.source_port.clone(),
                                    target_node: ne.target_node.clone(),
                                    target_port: ne.target_port.clone(),
                                    width: fe.width.max(ne.width),
                                    kind: if fe.kind == "clock" || fe.kind == "reset" {
                                        fe.kind.clone()
                                    } else {
                                        ne.kind.clone()
                                    },
                                    toggle_count: fe.toggle_count.max(ne.toggle_count),
                                });
                            }
                        } else if visited.insert(ne.target_node.as_str()) {
                            q.push_back((ne.target_node.as_str(), depth + 1));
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

    for var in ast_mod.vars.values() {
        if var.is_param {
            continue;
        }
        let (inst_path, toggles) =
            resolve_wave_match(scope_id, &var.name, wave_lookup, wave_by_short);
        max_toggle = max_toggle.max(toggles);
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
        structural_nodes: nodes.clone(),
        structural_edges: Vec::new(),
        nodes,
        edges: Vec::new(),
    }
}

fn build_scope_schematic(
    scope_id: &str,
    ast_mod: &AstModule,
    ast: &ParsedDesignAst,
    wave_lookup: &HashMap<String, &WaveSignalInfo>,
    wave_by_short: &HashMap<String, &WaveSignalInfo>,
) -> SchematicScope {
    if ast_mod.is_interface {
        return build_interface_scope_schematic(scope_id, ast_mod, wave_lookup, wave_by_short);
    }

    let mut nodes: Vec<SchematicNode> = Vec::new();
    let mut edges: Vec<SchematicEdge> = Vec::new();
    let mut edge_dedup: HashSet<(String, String, String, String)> = HashSet::new();

    // Multi-driver slice-aware maps: net_key -> Vec<Endpoint>
    let mut drivers: HashMap<String, Vec<Endpoint>> = HashMap::new();
    let mut sinks: HashMap<String, Vec<Endpoint>> = HashMap::new();
    // Alias folding: dst_key -> Vec<src_key>
    let mut alias_sources: HashMap<String, Vec<String>> = HashMap::new();

    // Collect parent interface accesses (`iface_inst.member` -> (reads?, writes?))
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

    // 1. Module boundary I/O ports
    let mut input_pins = Vec::new();
    let mut output_pins = Vec::new();

    for var in ast_mod.vars.values() {
        if !var.is_port || var.is_param || var.is_iface_ref {
            continue;
        }
        let (inst_path, toggles) =
            resolve_wave_match(scope_id, &var.name, wave_lookup, wave_by_short);
        let kind = classify_net_kind(&var.name, var.is_clock, var.is_reset, var.width);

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
                });
            }
            VarDir::None => {}
        }
    }

    if !input_pins.is_empty() {
        nodes.push(SchematicNode {
            id: "__inputs__".to_string(),
            label: "Module Inputs".to_string(),
            subtitle: format!("{} ports", input_pins.len()),
            node_type: "port_in".to_string(),
            target_scope_id: None,
            file_path: ast_mod.file_path.clone(),
            line: ast_mod.line,
            pins: input_pins,
        });
    }

    // 2. Submodule & Interface instances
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

        for pin in &cell.pins {
            let child_var = child_mod.and_then(|cm| cm.vars.get(&pin.pin_name));
            let is_output = child_var
                .map(|v| v.dir == VarDir::Output)
                .unwrap_or_else(|| pin.connections.iter().any(|c| c.is_write));
            let width = child_var.map(|v| v.width).unwrap_or(1);
            let is_clk = child_var.map(|v| v.is_clock).unwrap_or(false);
            let is_rst = child_var.map(|v| v.is_reset).unwrap_or(false);

            let primary_conn = pin.connections.first();
            let net_key = primary_conn
                .map(|c| c.scoped_net_name())
                .unwrap_or_else(|| pin.pin_name.clone());

            let (inst_path, toggles) =
                resolve_wave_match(scope_id, &net_key, wave_lookup, wave_by_short);
            let kind = classify_net_kind(&net_key, is_clk, is_rst, width);
            let port_id = sanitize_port_id(if is_output { "out" } else { "in" }, &pin.pin_name);
            if !seen_port_ids.insert(port_id.clone()) {
                continue;
            }

            cell_pins.push(SchematicPin {
                port_id: port_id.clone(),
                name: pin.pin_name.clone(),
                direction: if is_output { "out" } else { "in" }.to_string(),
                width,
                kind,
                instance_path: inst_path,
                toggle_count: toggles,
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

        // Synthesize interface member conduit pins on IFACE instances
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

        nodes.push(SchematicNode {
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
            pins: cell_pins,
        });
    }

    // 3. Separate simple passthrough aliases from real procedural & combinational logic
    let mut ff_comb_blocks = Vec::new();
    let mut nontrivial_assigns = Vec::new();

    for blk in &ast_mod.always_blocks {
        if blk.kind == "cont_assign" {
            if blk.is_simple_alias {
                if let (Some(src), Some(dst)) = (blk.reads.first(), blk.writes.first()) {
                    let skey = src.scoped_net_name();
                    let dkey = dst.scoped_net_name();
                    // Don't erase module output if an alias also drives an interface or vice-versa; record direct passthrough
                    if skey != dkey {
                        alias_sources
                            .entry(dkey)
                            .or_default()
                            .push(skey);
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

    const MAX_LOGIC_BLOCKS: usize = 20;
    for (idx, blk) in ff_comb_blocks.iter().take(MAX_LOGIC_BLOCKS).enumerate() {
        let writes_enum = blk
            .writes
            .iter()
            .any(|w| ast_mod.vars.get(&w.base_name).map(|v| v.is_enum).unwrap_or(false));
        let node_type = if writes_enum {
            "fsm"
        } else {
            blk.kind.as_str()
        };
        let label = if writes_enum {
            format!("FSM / {}", blk.kind)
        } else if !blk.writes.is_empty() {
            let preview: Vec<String> = blk.writes.iter().take(2).map(|w| w.scoped_net_name()).collect();
            let suffix = if blk.writes.len() > 2 { ", ..." } else { "" };
            format!("{}: {}{}", blk.kind, preview.join(", "), suffix)
        } else {
            format!("{} #{}", blk.kind, idx + 1)
        };

        let nid = format!("logic_{idx}");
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
            let w = var_meta.map(|v| v.width).unwrap_or(1);
            let is_clk = var_meta.map(|v| v.is_clock).unwrap_or(false)
                || blk.clock_vars.contains(&rd.base_name);
            let is_rst = var_meta.map(|v| v.is_reset).unwrap_or(false)
                || blk.reset_vars.contains(&rd.base_name);
            let (ip, tog) = resolve_wave_match(scope_id, &rkey, wave_lookup, wave_by_short);
            pins.push(SchematicPin {
                port_id: pid.clone(),
                name: rkey.clone(),
                direction: "in".to_string(),
                width: w,
                kind: classify_net_kind(&rkey, is_clk, is_rst, w),
                instance_path: ip,
                toggle_count: tog,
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
            pins.push(SchematicPin {
                port_id: pid.clone(),
                name: clk_name.clone(),
                direction: "in".to_string(),
                width: 1,
                kind: if is_rst { "reset" } else { "clock" }.to_string(),
                instance_path: ip,
                toggle_count: tog,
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
            let var_meta = var_meta_for(ast_mod, &wkey);
            let w = var_meta.map(|v| v.width).unwrap_or(1);
            let (ip, tog) = resolve_wave_match(scope_id, &wkey, wave_lookup, wave_by_short);
            pins.push(SchematicPin {
                port_id: pid.clone(),
                name: wkey.clone(),
                direction: "out".to_string(),
                width: w,
                kind: classify_net_kind(&wkey, false, false, w),
                instance_path: ip,
                toggle_count: tog,
            });
            drivers.entry(wkey.clone()).or_default().push(Endpoint {
                node_id: nid.clone(),
                port_id: pid,
                net_key: wkey,
            });
        }

        nodes.push(SchematicNode {
            id: nid,
            label,
            subtitle: format!("line {}", blk.line),
            node_type: node_type.to_string(),
            target_scope_id: None,
            file_path: if blk.file_path.is_empty() {
                ast_mod.file_path.clone()
            } else {
                blk.file_path.clone()
            },
            line: blk.line,
            pins,
        });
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
            let w = var_meta.map(|v| v.width).unwrap_or(1);
            let is_clk = var_meta.map(|v| v.is_clock).unwrap_or(false);
            let is_rst = var_meta.map(|v| v.is_reset).unwrap_or(false);
            let (ip, tog) = resolve_wave_match(scope_id, rkey, wave_lookup, wave_by_short);
            pins.push(SchematicPin {
                port_id: pid.clone(),
                name: rkey.clone(),
                direction: "in".to_string(),
                width: w,
                kind: classify_net_kind(rkey, is_clk, is_rst, w),
                instance_path: ip,
                toggle_count: tog,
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
            let var_meta = var_meta_for(ast_mod, wkey);
            let w = var_meta.map(|v| v.width).unwrap_or(1);
            let (ip, tog) = resolve_wave_match(scope_id, wkey, wave_lookup, wave_by_short);
            pins.push(SchematicPin {
                port_id: pid.clone(),
                name: wkey.clone(),
                direction: "out".to_string(),
                width: w,
                kind: classify_net_kind(wkey, false, false, w),
                instance_path: ip,
                toggle_count: tog,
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

        nodes.push(SchematicNode {
            id: nid,
            label: format!("Comb: {}{}", preview.join(", "), suffix),
            subtitle: format!("{} assigns · L{}", cluster.len(), first_loc.1),
            node_type: "cont_assign".to_string(),
            target_scope_id: None,
            file_path: first_loc.0,
            line: first_loc.1,
            pins,
        });
    }

    if !output_pins.is_empty() {
        nodes.push(SchematicNode {
            id: "__outputs__".to_string(),
            label: "Module Outputs".to_string(),
            subtitle: format!("{} ports", output_pins.len()),
            node_type: "port_out".to_string(),
            target_scope_id: None,
            file_path: ast_mod.file_path.clone(),
            line: ast_mod.line,
            pins: output_pins,
        });
    }

    let iface_node_ids: HashSet<String> = nodes
        .iter()
        .filter(|n| n.node_type == "interface")
        .map(|n| n.id.clone())
        .collect();

    // Helper: find driver Endpoints for a net_key, resolving aliases backward & matching slice children when base vector read
    let find_drivers_for = |target_net: &str, dst_node_id: &str| -> Vec<Endpoint> {
        let mut results = Vec::new();
        let mut queue: VecDeque<String> = VecDeque::new();
        let mut visited: HashSet<String> = HashSet::new();
        queue.push_back(target_net.to_string());
        visited.insert(target_net.to_string());

        let mut steps = 0usize;
        while let Some(cur) = queue.pop_front() {
            if steps > 32 {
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
                // If an interface bridge drives this net and consumer isn't that interface, prefer bridging through the interface node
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
                results.extend(filtered);
                found_here = true;
            } else if split_base_and_slice(&cur).1.is_none() {
                // Whole vector read while sliced bits drive (e.g. req(lane_out_valid))
                for (drv_key, drv_list) in &drivers {
                    let (drv_base, drv_sl) = split_base_and_slice(drv_key);
                    if drv_sl.is_some() && drv_base == cur {
                        results.extend(drv_list.iter().filter(|ep| ep.node_id != dst_node_id).cloned());
                        found_here = true;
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
                // Vector read where slices were aliased (`lane_in_valid[0] = s0_valid`)
                for (dst_key, srcs) in &alias_sources {
                    let (dst_base, dst_sl) = split_base_and_slice(dst_key);
                    if dst_sl.is_some() && dst_base == cur {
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
                // Avoid phantom cross-lane edge when interface internal passthrough loops on different slices
                let key = (
                    src.node_id.clone(),
                    src.port_id.clone(),
                    dst.node_id.clone(),
                    dst.port_id.clone(),
                );
                if !edge_dedup.insert(key) {
                    continue;
                }

                // Prefer non-port slice or sink net display name so labels show `s0_valid` / `lane_out_valid[0]` clearly
                let display_net = if src.node_id == "__inputs__" {
                    src.net_key.clone()
                } else if dst.node_id == "__outputs__" {
                    dst.net_key.clone()
                } else if split_base_and_slice(&src.net_key).1.is_some() {
                    src.net_key.clone()
                } else {
                    sink_net.clone()
                };

                let var_meta = var_meta_for(ast_mod, &display_net)
                    .or_else(|| var_meta_for(ast_mod, &src.net_key));
                let width = var_meta.map(|v| v.width).unwrap_or(1);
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
                });
            }
        }
    }

    for node in &nodes {
        for p in &node.pins {
            max_toggle = max_toggle.max(p.toggle_count);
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
        nodes,
        edges,
        structural_nodes,
        structural_edges,
    }
}

pub fn build_schematic_bundle(
    ast: &ParsedDesignAst,
    wave_signals: &[WaveSignalInfo],
) -> (Option<HierarchyNode>, BTreeMap<String, SchematicScope>) {
    let mut wave_lookup: HashMap<String, &WaveSignalInfo> = HashMap::new();
    let mut wave_by_short: HashMap<String, &WaveSignalInfo> = HashMap::new();
    let mut sig_counts_by_scope: HashMap<String, (usize, usize)> = HashMap::new();

    for ws in wave_signals {
        wave_lookup.insert(ws.instance_path.clone(), ws);
        wave_by_short.entry(ws.name.clone()).or_insert(ws);
        let scope_key = ws.scope_path.join(".");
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
    let mut visited_guard: HashSet<String> = HashSet::new();

    fn walk_hierarchy(
        inst_name: &str,
        scope_id: &str,
        ast_mod: &AstModule,
        ast: &ParsedDesignAst,
        wave_lookup: &HashMap<String, &WaveSignalInfo>,
        wave_by_short: &HashMap<String, &WaveSignalInfo>,
        sig_counts_by_scope: &HashMap<String, (usize, usize)>,
        scopes: &mut BTreeMap<String, SchematicScope>,
        visited_guard: &mut HashSet<String>,
        depth: u32,
    ) -> HierarchyNode {
        if scopes.len() < 150 {
            let sc = build_scope_schematic(scope_id, ast_mod, ast, wave_lookup, wave_by_short);
            scopes.insert(scope_id.to_string(), sc);
        }

        let mut children = Vec::new();
        if depth < 12 && visited_guard.insert(format!("{scope_id}:{}", ast_mod.addr)) {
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
                        scopes,
                        visited_guard,
                        depth + 1,
                    ));
                }
            }
        }

        let ast_sig_count = ast_mod.vars.values().filter(|v| !v.is_param && !v.is_iface_ref).count();
        let (wf_sig_count, active_signals) = sig_counts_by_scope.get(scope_id).copied().unwrap_or((0, 0));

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
        &mut scopes,
        &mut visited_guard,
        0,
    );

    (Some(root), scopes)
}
