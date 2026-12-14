use crate::ast::{
    is_clock_name, is_reset_name, normalize_verilator_ident, AstModule, AstVar, ParsedDesignAst,
    VarDir,
};
use crate::waveform::WaveSignalInfo;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet, VecDeque};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RelevantNet {
    pub instance_path: String,
    pub scope_path: Vec<String>,
    pub name: String,
    pub width: u32,
    pub category: String,   // "clock" | "reset" | "fsm" | "primary_io" | "control" | "submodule_io" | "internal"
    pub role_group: String, // "clocks" | "top_ports" | "fsm_ctrl" | "submodules" | "internal"
    pub direction: String,
    pub color: String, // WCP color name: "blue" | "orange" | "purple" | "green" | "custom1" | "custom2" | "custom3" | "custom4"
    pub score: i32,
    pub toggle_count: usize,
    pub is_dead: bool,
    pub reason: String,
    pub selected: bool,
    pub pinned: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub radix: Option<String>,
}

fn is_control_name(name: &str) -> bool {
    let l = name.to_ascii_lowercase();
    l.contains("valid")
        || l.contains("ready")
        || l.contains("en")
        || l.contains("ack")
        || l.contains("err")
        || l.contains("full")
        || l.contains("empty")
        || l.contains("req")
        || l.contains("grant")
        || l.contains("done")
        || l.contains("busy")
        || l.contains("irq")
        || l.contains("stall")
        || l.contains("flush")
}

fn map_scope_and_var<'a>(
    scope_path: &[String],
    sig_name: &str,
    ast: &'a ParsedDesignAst,
) -> (Option<&'a AstModule>, Option<&'a AstVar>) {
    let Some(top_addr) = ast.modules_by_name.get(&ast.top_module) else {
        return (None, None);
    };
    let Some(mut cur) = ast.modules_by_addr.get(top_addr) else {
        return (None, None);
    };

    let norm_segs: Vec<String> = scope_path
        .iter()
        .map(|s| normalize_verilator_ident(s))
        .collect();

    let mut idx = 0usize;
    if norm_segs.get(idx).map(|s| s.as_str()) == Some("TOP") {
        idx += 1;
    }
    if norm_segs.get(idx).map(|s| s.as_str()) == Some(cur.orig_name.as_str())
        || norm_segs.get(idx).map(|s| s.as_str()) == Some(cur.name.as_str())
    {
        idx += 1;
    }

    while idx < norm_segs.len() {
        let mut matched = false;
        let max_k = (norm_segs.len() - idx).min(6);
        for span in 1..=max_k {
            let candidate = norm_segs[idx..idx + span].join(".");
            if let Some(cell) = cur.cells.iter().find(|c| c.inst_name == candidate) {
                let next_mod = ast.modules_by_addr.get(&cell.mod_addr).or_else(|| {
                    ast.modules_by_name
                        .get(&cell.mod_name)
                        .and_then(|a| ast.modules_by_addr.get(a))
                });
                if let Some(nm) = next_mod {
                    cur = nm;
                    idx += span;
                    matched = true;
                    break;
                }
            }
        }
        if !matched {
            let gen_prefix = norm_segs[idx..].join(".");
            let norm_sig = normalize_verilator_ident(sig_name);
            let scoped_key = format!("{gen_prefix}.{norm_sig}");
            if let Some(v) = cur.vars.get(&scoped_key) {
                return (Some(cur), Some(v));
            }
            return (None, None);
        }
    }

    let norm_sig = normalize_verilator_ident(sig_name);
    let var = cur.vars.get(&norm_sig).or_else(|| cur.vars.get(sig_name));
    (Some(cur), var)
}

fn map_scope_to_module<'a>(
    scope_path: &[String],
    ast: &'a ParsedDesignAst,
) -> Option<&'a AstModule> {
    let top_addr = ast.modules_by_name.get(&ast.top_module)?;
    let mut cur = ast.modules_by_addr.get(top_addr)?;

    let norm_segs: Vec<String> = scope_path
        .iter()
        .map(|s| normalize_verilator_ident(s))
        .collect();

    let mut idx = 0usize;
    if norm_segs.get(idx).map(|s| s.as_str()) == Some("TOP") {
        idx += 1;
    }
    if norm_segs.get(idx).map(|s| s.as_str()) == Some(cur.orig_name.as_str())
        || norm_segs.get(idx).map(|s| s.as_str()) == Some(cur.name.as_str())
    {
        idx += 1;
    }

    while idx < norm_segs.len() {
        let mut matched = false;
        let max_k = (norm_segs.len() - idx).min(6);
        for span in 1..=max_k {
            let candidate = norm_segs[idx..idx + span].join(".");
            if let Some(cell) = cur.cells.iter().find(|c| c.inst_name == candidate) {
                cur = ast.modules_by_addr.get(&cell.mod_addr).or_else(|| {
                    ast.modules_by_name
                        .get(&cell.mod_name)
                        .and_then(|a| ast.modules_by_addr.get(a))
                })?;
                idx += span;
                matched = true;
                break;
            }
        }
        if !matched {
            return None;
        }
    }
    Some(cur)
}

fn synthesize_ast_only_nets(ast: &ParsedDesignAst, max_signals: usize) -> Vec<RelevantNet> {
    let Some(top_addr) = ast.modules_by_name.get(&ast.top_module) else {
        return Vec::new();
    };
    let Some(top_mod) = ast.modules_by_addr.get(top_addr) else {
        return Vec::new();
    };

    let mut nets = Vec::new();
    let mut queue: VecDeque<(Vec<String>, &AstModule, usize)> = VecDeque::new();
    let mut visited_mods_per_depth: HashSet<(String, usize)> = HashSet::new();
    let mut seen_paths: HashSet<String> = HashSet::new();
    queue.push_back((vec![top_mod.orig_name.clone()], top_mod, 0));

    let mut scope_budget = 0usize;
    while let Some((scope_path, cur_mod, depth)) = queue.pop_front() {
        if scope_budget >= 64 {
            break;
        }
        scope_budget += 1;
        let is_top = depth == 0;
        let scope_prefix = scope_path.join(".");

        for v in cur_mod.vars.values() {
            if v.is_param || v.is_memory || v.is_iface_ref {
                continue;
            }
            // In submodules, only surface clocks/resets, enums, ports, interfaces, or handshake control signals pre-sim
            if !is_top
                && !v.is_clock
                && !v.is_reset
                && !v.is_enum
                && !v.is_port
                && !cur_mod.is_interface
                && !is_control_name(&v.orig_name)
            {
                continue;
            }

            let inst_path = format!("{scope_prefix}.{}", v.name);
            if !seen_paths.insert(inst_path.clone()) {
                continue;
            }

            let dir = match v.dir {
                VarDir::Input => "input",
                VarDir::Output => "output",
                VarDir::Inout => "inout",
                VarDir::None => "internal",
            };
            let depth_pen = (depth as i32) * 35;
            let (category, role_group, color, score, pinned) = if is_top && v.is_clock {
                ("clock", "clocks", "blue", 1100, true)
            } else if is_top && v.is_reset {
                ("reset", "clocks", "orange", 1000, false)
            } else if v.is_enum {
                ("fsm", "fsm_ctrl", "purple", 850 - depth_pen, false)
            } else if is_top && v.is_port {
                let c = if dir == "output" { "green" } else { "custom1" };
                ("primary_io", "top_ports", c, 790, false)
            } else if cur_mod.is_interface {
                ("submodule_io", "submodules", "custom4", 710 - depth_pen, false)
            } else if is_control_name(&v.orig_name) {
                ("control", "fsm_ctrl", "custom3", 640 - depth_pen, false)
            } else if !is_top && v.is_port && !v.is_clock && !v.is_reset {
                ("submodule_io", "submodules", "custom4", 560 - depth_pen, false)
            } else if v.is_clock || v.is_reset {
                // Skip redundant child clock/reset duplicates in elaborated view
                continue;
            } else {
                ("internal", "internal", "custom2", 340 - depth_pen, false)
            };

            let mut full_scope_path = scope_path.clone();
            if !v.scope_prefix.is_empty() {
                for seg in v.scope_prefix.split('.') {
                    full_scope_path.push(seg.to_string());
                }
            }

            let selected =
                pinned || (is_top && (category == "reset" || category == "primary_io")) || category == "fsm";
            nets.push(RelevantNet {
                instance_path: inst_path,
                scope_path: full_scope_path,
                name: v.orig_name.clone(),
                width: v.width,
                category: category.to_string(),
                role_group: role_group.to_string(),
                direction: dir.to_string(),
                color: color.to_string(),
                score,
                toggle_count: 0,
                is_dead: false,
                reason: if is_top {
                    "Elaborated top RTL net (pre-simulation)".to_string()
                } else {
                    format!("Elaborated submodule '{}' net", cur_mod.orig_name)
                },
                selected,
                pinned,
                radix: None,
            });
        }

        if depth < 4 {
            for cell in &cur_mod.cells {
                let child_mod = ast.modules_by_addr.get(&cell.mod_addr).or_else(|| {
                    ast.modules_by_name
                        .get(&cell.mod_name)
                        .and_then(|a| ast.modules_by_addr.get(a))
                });
                if let Some(cm) = child_mod {
                    if visited_mods_per_depth.len() < 120
                        && visited_mods_per_depth.insert((format!("{scope_prefix}.{}", cell.inst_name), depth + 1))
                    {
                        let mut child_scope = scope_path.clone();
                        for seg in cell.inst_name.split('.') {
                            child_scope.push(seg.to_string());
                        }
                        queue.push_back((child_scope, cm, depth + 1));
                    }
                }
            }
        }
    }

    nets.sort_by(|a, b| {
        b.score
            .cmp(&a.score)
            .then_with(|| a.scope_path.len().cmp(&b.scope_path.len()))
            .then_with(|| a.instance_path.cmp(&b.instance_path))
    });
    let main_budget = max_signals.max(32);
    let mut sel_cnt = nets.iter().filter(|n| n.selected).count();
    for n in &mut nets {
        if sel_cnt >= main_budget {
            break;
        }
        if !n.selected && n.score >= 300 {
            n.selected = true;
            sel_cnt += 1;
        }
    }
    if nets.len() > 1500 {
        nets.truncate(1500);
    }
    nets
}

pub fn rank_relevant_nets(
    ast: Option<&ParsedDesignAst>,
    wave_signals: &[WaveSignalInfo],
    max_signals: usize,
) -> Vec<RelevantNet> {
    if wave_signals.is_empty() {
        return ast
            .map(|a| synthesize_ast_only_nets(a, max_signals))
            .unwrap_or_default();
    }

    // Build set of submodule pin wire names per module
    let mut module_pin_nets: HashMap<String, HashSet<String>> = HashMap::new();
    if let Some(design) = ast {
        for m in design.modules_by_addr.values() {
            let mut pins = HashSet::new();
            for cell in &m.cells {
                for pin in &cell.pins {
                    for acc in &pin.connections {
                        pins.insert(acc.base_name.clone());
                    }
                }
            }
            module_pin_nets.insert(m.addr.clone(), pins);
        }
    }

    // Deduplicate identical SignalRefs, preferring DUT top scope over TOP/$rootio wrappers
    let top_name = ast.map(|a| a.top_module.as_str()).unwrap_or("");
    let mut best_by_sig_ref: HashMap<usize, &WaveSignalInfo> = HashMap::new();

    for ws in wave_signals {
        if ws.var_type == "Parameter" || ws.width > 1024 {
            continue;
        }
        let candidate_priority = {
            let in_dut = !top_name.is_empty() && ws.scope_path.iter().any(|s| s == top_name);
            (in_dut as usize, ws.scope_path.len())
        };

        match best_by_sig_ref.get(&ws.signal_ref_idx) {
            None => {
                best_by_sig_ref.insert(ws.signal_ref_idx, ws);
            }
            Some(existing) => {
                let existing_priority = (
                    (!top_name.is_empty() && existing.scope_path.iter().any(|s| s == top_name))
                        as usize,
                    existing.scope_path.len(),
                );
                if candidate_priority > existing_priority {
                    best_by_sig_ref.insert(ws.signal_ref_idx, ws);
                }
            }
        }
    }

    let mut ranked: Vec<RelevantNet> = best_by_sig_ref
        .into_values()
        .map(|ws| {
            let (ast_mod, ast_var) = match ast {
                Some(d) => map_scope_and_var(&ws.scope_path, &ws.name, d),
                None => (None, None),
            };
            // Check if this wave signal is an unpacked array element like `scope.arr.[0]`
            let parent_array_var = if ws.name.starts_with('[') && ws.scope_path.len() >= 2 {
                let arr_name = &ws.scope_path[ws.scope_path.len() - 1];
                let parent_mod = ast.and_then(|d| {
                    map_scope_to_module(&ws.scope_path[..ws.scope_path.len() - 1], d)
                });
                parent_mod.and_then(|m| m.vars.get(arr_name))
            } else {
                None
            };

            let is_top_scope = ast_mod
                .map(|m| ast.map(|d| m.name == d.top_module).unwrap_or(false))
                .unwrap_or(ws.scope_path.len() <= 2);
            let is_iface_scope = ast_mod.map(|m| m.is_interface).unwrap_or(false);

            let is_clock = ast_var.map(|v| v.is_clock).unwrap_or(false)
                || (ws.width == 1 && is_clock_name(&ws.name));
            let is_reset = ast_var.map(|v| v.is_reset).unwrap_or(false)
                || (ws.width == 1 && is_reset_name(&ws.name));
            let is_enum = ws.is_enum
                || ast_var.map(|v| v.is_enum).unwrap_or(false)
                || ws.name.to_ascii_lowercase().contains("state");
            let is_primary_io = ast_var
                .map(|v| v.is_primary_io || (is_top_scope && v.is_port))
                .unwrap_or(false)
                || (is_top_scope && ws.direction != "internal");
            let is_sub_pin = ast_mod
                .and_then(|m| module_pin_nets.get(&m.addr))
                .map(|set| set.contains(&ws.name))
                .unwrap_or(false)
                || ast_var.map(|v| v.is_port).unwrap_or(false)
                || is_iface_scope;

            let parsed_arr = crate::waveform::parse_indexed_array_element(&ws.scope_path, &ws.name);
            let is_deep_array_tail = parsed_arr
                .as_ref()
                .map(|(_, arr_name, idx, _)| {
                    *idx >= 32
                        || (arr_name.contains("mem") || arr_name.contains("ram") || arr_name.contains("rom"))
                })
                .unwrap_or(false);
            let is_large_memory_elem = parent_array_var
                .map(|v| v.is_memory && (v.array_len > 64 || is_deep_array_tail))
                .unwrap_or_else(|| {
                    is_deep_array_tail
                        || (ws.name.starts_with('[')
                            && ws.scope_path.last().map(|s| s == "mem" || s.contains("ram")).unwrap_or(false))
                });
            let is_small_array_elem = parsed_arr.is_some() && !is_large_memory_elem;

            let dir = ast_var
                .map(|v| match v.dir {
                    VarDir::Input => "input",
                    VarDir::Output => "output",
                    VarDir::Inout => "inout",
                    VarDir::None => "internal",
                })
                .unwrap_or(ws.direction.as_str())
                .to_string();

            let activity_bonus: i32 = if ws.toggle_count == 0 {
                0
            } else if ws.toggle_count < 4 {
                30
            } else if ws.toggle_count < 32 {
                65
            } else {
                95
            };

            let (category, role_group, color, score, reason, pinned) = if is_clock {
                (
                    "clock",
                    "clocks",
                    "blue",
                    1100 + activity_bonus,
                    format!("Clock ({} toggles)", ws.toggle_count),
                    true,
                )
            } else if is_reset {
                (
                    "reset",
                    "clocks",
                    "orange",
                    1000 + activity_bonus,
                    format!("Reset ({} toggles)", ws.toggle_count),
                    false,
                )
            } else if is_large_memory_elem {
                (
                    "internal",
                    "internal",
                    "custom2",
                    15,
                    "Memory/array element (filtered)".to_string(),
                    false,
                )
            } else if is_primary_io {
                let col = if dir == "output" { "green" } else { "custom1" };
                let ctrl = if is_control_name(&ws.name) { 40 } else { 0 };
                let base = if ws.toggle_count > 0 { 850 } else { 780 };
                (
                    "primary_io",
                    "top_ports",
                    col,
                    base + ctrl + activity_bonus,
                    if ws.toggle_count > 0 {
                        format!("Top-level {} ({} toggles)", dir, ws.toggle_count)
                    } else {
                        format!("Top-level {} (constant)", dir)
                    },
                    false,
                )
            } else if is_enum && ws.toggle_count > 0 {
                (
                    "fsm",
                    "fsm_ctrl",
                    "purple",
                    830 + activity_bonus,
                    format!("FSM / Enum state ({} toggles)", ws.toggle_count),
                    false,
                )
            } else if is_iface_scope && ws.toggle_count > 0 {
                (
                    "submodule_io",
                    "submodules",
                    "custom4",
                    740 + activity_bonus,
                    format!("Interface signal ({} toggles)", ws.toggle_count),
                    false,
                )
            } else if is_control_name(&ws.name) && ws.toggle_count > 0 {
                let shallow = if is_top_scope { 45 } else { 0 };
                (
                    "control",
                    "fsm_ctrl",
                    "custom3",
                    670 + shallow + activity_bonus,
                    format!("Control/handshake ({} toggles)", ws.toggle_count),
                    false,
                )
            } else if is_small_array_elem && ws.toggle_count > 0 {
                (
                    "submodule_io",
                    "submodules",
                    "custom4",
                    620 + activity_bonus,
                    format!("Lane/array net ({} toggles)", ws.toggle_count),
                    false,
                )
            } else if is_sub_pin && ws.toggle_count > 0 {
                (
                    "submodule_io",
                    "submodules",
                    "custom4",
                    580 + activity_bonus,
                    format!("Submodule pin wire ({} toggles)", ws.toggle_count),
                    false,
                )
            } else if ws.toggle_count > 0 {
                let depth_pen = (ws.scope_path.len() as i32) * 15;
                (
                    "internal",
                    "internal",
                    "custom2",
                    400 + activity_bonus - depth_pen,
                    format!("Active internal net ({} toggles)", ws.toggle_count),
                    false,
                )
            } else {
                (
                    "internal",
                    "internal",
                    "custom2",
                    40,
                    "Zero-toggle / constant net".to_string(),
                    false,
                )
            };

            RelevantNet {
                instance_path: ws.instance_path.clone(),
                scope_path: ws.scope_path.clone(),
                name: ws.name.clone(),
                width: ws.width,
                category: category.to_string(),
                role_group: role_group.to_string(),
                direction: dir,
                color: color.to_string(),
                score,
                toggle_count: ws.toggle_count,
                is_dead: ws.toggle_count == 0,
                reason,
                selected: false,
                pinned,
                radix: None,
            }
        })
        .collect();

    ranked.sort_by(|a, b| {
        b.score
            .cmp(&a.score)
            .then_with(|| a.scope_path.len().cmp(&b.scope_path.len()))
            .then_with(|| a.instance_path.cmp(&b.instance_path))
    });

    // Deduplicate identical passthrough clocks/resets across submodules (keep shallowest DUT copy)
    let mut seen_clk_rst: HashSet<(String, String, usize)> = HashSet::new();
    for item in &mut ranked {
        if item.category == "clock" || item.category == "reset" {
            let key = (item.category.clone(), item.name.clone(), item.toggle_count);
            if !seen_clk_rst.insert(key) {
                item.pinned = false;
                item.score = 180;
                item.role_group = "submodules".to_string();
                item.reason = format!(
                    "Passthrough {} duplicate ({} toggles)",
                    item.category, item.toggle_count
                );
            }
        }
    }

    ranked.sort_by(|a, b| {
        b.score
            .cmp(&a.score)
            .then_with(|| a.scope_path.len().cmp(&b.scope_path.len()))
            .then_with(|| a.instance_path.cmp(&b.instance_path))
    });

    // Always include ALL pinned clocks, resets, and primary top ports (up to max(max_signals, 64))
    let main_budget = max_signals.max(64);
    let mut selected_count = 0usize;
    for item in &mut ranked {
        if item.pinned || item.category == "reset" {
            item.selected = true;
            selected_count += 1;
        }
    }
    for item in &mut ranked {
        if selected_count >= main_budget {
            break;
        }
        if !item.selected && item.category == "primary_io" {
            item.selected = true;
            selected_count += 1;
        }
    }
    for item in &mut ranked {
        if selected_count >= max_signals {
            break;
        }
        if !item.selected && item.score >= 300 {
            item.selected = true;
            selected_count += 1;
        }
    }

    // Cap list serialized over IPC while keeping all selected and highest-ranked items
    const MAX_EXPORTED_NETS: usize = 5000;
    if ranked.len() > MAX_EXPORTED_NETS {
        ranked.truncate(MAX_EXPORTED_NETS);
    }

    ranked
}
