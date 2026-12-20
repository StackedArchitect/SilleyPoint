mod ast;
mod coverage;
mod diff;
mod lint;
mod relevance;
mod schematic;
mod trace;
mod vaporview_session;
mod waveform;

use clap::Parser;
use serde::Serialize;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs;
use std::path::PathBuf;
use std::time::Instant;

use ast::{parse_verilator_json, AstModule, ParsedDesignAst};
use coverage::{parse_coverage_file, CoverageReport};
use diff::{compute_netlist_diff, compute_run_diff, NetlistDiffSummary, RunDiffSummary};
use lint::{apply_lint_and_rollup, LintSummary};
use relevance::{rank_relevant_nets, RelevantNet};
use schematic::{
    attach_waveform_timeline_to_scopes, build_schematic_bundle, collect_fsm_timeline_specs,
    HierarchyNode, SchematicScope, ScopeManifestEntry,
};
use trace::{build_cross_hier_traces, CrossHierTrace};
use vaporview_session::build_vaporview_session;
use waveform::{analyze_waveform_with_extras, MemoryArraySummary};

#[derive(Parser, Debug)]
#[command(name = "verif-analyzer", version, about = "Verilator AST + wellen waveform analyzer")]
struct Args {
    #[arg(long)]
    tree: Option<PathBuf>,
    #[arg(long)]
    meta: Option<PathBuf>,
    #[arg(long)]
    wave: Option<PathBuf>,
    /// Host OS path for waveform written into VaporView session JSON (matches viewer URI fsPath)
    #[arg(long, default_value = "")]
    wave_host: String,
    #[arg(long)]
    vaporview_session: Option<PathBuf>,
    #[arg(long)]
    cov: Option<PathBuf>,
    #[arg(long)]
    lint: Option<PathBuf>,
    #[arg(long)]
    prev: Option<PathBuf>,
    #[arg(long, default_value = "")]
    top: String,
    /// Optional workspace directory for parallel Rust RTL/TB pre-scan mode
    #[arg(long)]
    scan: Option<PathBuf>,
    /// Optional external RTL/TB files outside --scan root to include in scan
    #[arg(long = "extra-file")]
    extra_files: Vec<PathBuf>,
    /// Optional preprocessor defines (comma-separated) for scan/analysis
    #[arg(long, value_delimiter = ',')]
    defines: Vec<String>,
    /// Output JSON file path (optional in --scan mode; prints to stdout if omitted)
    #[arg(long)]
    out: Option<PathBuf>,
    #[arg(long, default_value_t = 40)]
    max_signals: usize,
}

#[derive(Serialize)]
struct QuickSearchEntry {
    kind: String,
    label: String,
    detail: String,
    scope_id: String,
    focus_query: String,
}

#[derive(Serialize)]
struct AnalysisOutput {
    top_module: String,
    mode: String, // "simulation" | "elaborate" | "waveform"
    timescale: String,
    end_time: u64,
    total_waveform_signals: usize,
    selected_count: usize,
    dead_count: usize,
    total_scopes: usize,
    analyze_ms: f64,
    primary_clock: String,
    clock_edges: Vec<u64>,
    hierarchy: Option<HierarchyNode>,
    scope_manifest: BTreeMap<String, ScopeManifestEntry>,
    schematics: BTreeMap<String, SchematicScope>,
    relevant_nets: Vec<RelevantNet>,
    quick_index: Vec<QuickSearchEntry>,
    cross_traces: BTreeMap<String, CrossHierTrace>,
    #[serde(skip_serializing_if = "Option::is_none")]
    cross_traces_rel_path: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    memory_arrays: Vec<MemoryArraySummary>,
    coverage: Option<CoverageReport>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    lint_summary: Option<LintSummary>,
    run_diff: Option<RunDiffSummary>,
    netlist_diff: Option<NetlistDiffSummary>,
}

fn collect_memory_arrays(
    ast: Option<&ParsedDesignAst>,
    wf_arrays: &[MemoryArraySummary],
) -> Vec<MemoryArraySummary> {
    let mut out: Vec<MemoryArraySummary> = Vec::new();
    let mut matched_wf: HashSet<usize> = HashSet::new();

    if let Some(design) = ast {
        if let Some(top_addr) = design.modules_by_name.get(&design.top_module) {
            if let Some(top_mod) = design.modules_by_addr.get(top_addr) {
                let mut active: HashSet<String> = HashSet::new();
                fn walk(
                    scope_id: &str,
                    m: &AstModule,
                    design: &ParsedDesignAst,
                    wf_arrays: &[MemoryArraySummary],
                    matched_wf: &mut HashSet<usize>,
                    active: &mut HashSet<String>,
                    out: &mut Vec<MemoryArraySummary>,
                    depth: usize,
                ) {
                    if out.len() >= 200 {
                        return;
                    }
                    let mut vars_sorted: Vec<_> = m.vars.values().collect();
                    vars_sorted.sort_by(|a, b| a.orig_name.cmp(&b.orig_name));
                    for v in vars_sorted {
                        if !(v.is_memory || (v.is_unpacked_array && v.array_len >= 8)) {
                            continue;
                        }
                        let scope_suffix = format!(".{scope_id}");
                        let wf_hit = wf_arrays.iter().enumerate().find(|(_, w)| {
                            (w.name == v.orig_name || w.name == v.name)
                                && (w.scope_id == scope_id || w.scope_id.ends_with(&scope_suffix))
                        });
                        if let Some((idx, w)) = wf_hit {
                            matched_wf.insert(idx);
                            out.push(MemoryArraySummary {
                                instance_path: w.instance_path.clone(),
                                scope_id: scope_id.to_string(),
                                name: v.orig_name.clone(),
                                depth: w.depth.max(v.array_len as usize),
                                width: if w.width > 0 { w.width } else { v.width },
                                active_elements: w.active_elements,
                                file_path: v.file_path.clone(),
                                line: v.line,
                                elem_template: w.elem_template.clone(),
                            });
                        } else {
                            out.push(MemoryArraySummary {
                                instance_path: format!("{scope_id}.{}", v.orig_name),
                                scope_id: scope_id.to_string(),
                                name: v.orig_name.clone(),
                                depth: v.array_len as usize,
                                width: v.width,
                                active_elements: 0,
                                file_path: v.file_path.clone(),
                                line: v.line,
                                elem_template: String::new(),
                            });
                        }
                    }
                    if depth < 64 && active.insert(m.addr.clone()) {
                        for cell in &m.cells {
                            let child = design.modules_by_addr.get(&cell.mod_addr).or_else(|| {
                                design
                                    .modules_by_name
                                    .get(&cell.mod_name)
                                    .and_then(|a| design.modules_by_addr.get(a))
                            });
                            if let Some(cm) = child {
                                let c_scope = format!("{scope_id}.{}", cell.inst_name);
                                walk(&c_scope, cm, design, wf_arrays, matched_wf, active, out, depth + 1);
                            }
                        }
                        active.remove(&m.addr);
                    }
                }
                walk(
                    &top_mod.orig_name,
                    top_mod,
                    design,
                    wf_arrays,
                    &mut matched_wf,
                    &mut active,
                    &mut out,
                    0,
                );
            }
        }
    }

    for (idx, w) in wf_arrays.iter().enumerate() {
        if out.len() >= 200 {
            break;
        }
        if !matched_wf.contains(&idx) {
            out.push(w.clone());
        }
    }
    out
}

fn package_cross_traces_for_output(
    out_path: &std::path::Path,
    cross_traces: BTreeMap<String, CrossHierTrace>,
) -> Result<(Option<String>, BTreeMap<String, CrossHierTrace>), String> {
    if cross_traces.len() <= 40 {
        return Ok((None, cross_traces));
    }
    let out_dir = out_path
        .parent()
        .unwrap_or_else(|| std::path::Path::new("."));
    fs::create_dir_all(out_dir).map_err(|e| format!("Failed creating output dir: {e}"))?;
    let json_text = serde_json::to_string(&cross_traces)
        .map_err(|e| format!("Cross-trace JSON serialize error: {e}"))?;
    fs::write(out_dir.join("cross_traces.json"), json_text)
        .map_err(|e| format!("Failed writing cross_traces.json: {e}"))?;
    Ok((Some("cross_traces.json".to_string()), BTreeMap::new()))
}

fn package_scopes_for_output(
    out_path: &std::path::Path,
    top_module: &str,
    mut all_scopes: BTreeMap<String, SchematicScope>,
) -> Result<(BTreeMap<String, ScopeManifestEntry>, BTreeMap<String, SchematicScope>), String> {
    let total = all_scopes.len();
    let total_nodes: usize = all_scopes.values().map(|s| s.nodes.len()).sum();
    let eager_only = total <= 64 && total_nodes <= 1200;

    let out_dir = out_path.parent().unwrap_or_else(|| std::path::Path::new("."));
    let scopes_dir = out_dir.join("scopes");
    if scopes_dir.exists() {
        let _ = fs::remove_dir_all(&scopes_dir);
    }

    let mut manifest = BTreeMap::new();
    if eager_only {
        for (sid, sc) in &all_scopes {
            manifest.insert(
                sid.clone(),
                ScopeManifestEntry {
                    scope_id: sid.clone(),
                    module_name: sc.module_name.clone(),
                    orig_name: sc.orig_name.clone(),
                    is_interface: sc.is_interface,
                    file_path: sc.file_path.clone(),
                    line: sc.line,
                    node_count: sc.nodes.len(),
                    edge_count: sc.edges.len(),
                    inlined: true,
                    rel_path: None,
                    clock_domains: sc.clock_domains.clone(),
                    lint_counts: sc.lint_counts.clone(),
                },
            );
        }
        return Ok((manifest, all_scopes));
    }

    fs::create_dir_all(&scopes_dir)
        .map_err(|e| format!("Failed creating scopes dir: {e}"))?;

    // Choose up to 48 eager scopes (top + first-level children)
    let mut inline_ids: Vec<String> = Vec::new();
    if !top_module.is_empty() && all_scopes.contains_key(top_module) {
        inline_ids.push(top_module.to_string());
    }
    for sid in all_scopes.keys() {
        if inline_ids.len() >= 48 {
            break;
        }
        if sid != top_module && sid.matches('.').count() <= 1 {
            inline_ids.push(sid.clone());
        }
    }
    for sid in all_scopes.keys() {
        if inline_ids.len() >= 48 {
            break;
        }
        if !inline_ids.contains(sid) {
            inline_ids.push(sid.clone());
        }
    }
    let inline_set: std::collections::HashSet<String> = inline_ids.into_iter().collect();

    let mut inlined = BTreeMap::new();
    for (idx, (sid, sc)) in all_scopes.iter().enumerate() {
        let fname = format!("s_{idx:04}.json");
        let rel_path = format!("scopes/{fname}");
        let scope_json = serde_json::to_string(sc)
            .map_err(|e| format!("Scope JSON serialize error for {sid}: {e}"))?;
        fs::write(scopes_dir.join(&fname), scope_json)
            .map_err(|e| format!("Failed writing scope file {fname}: {e}"))?;

        let is_inlined = inline_set.contains(sid);
        manifest.insert(
            sid.clone(),
            ScopeManifestEntry {
                scope_id: sid.clone(),
                module_name: sc.module_name.clone(),
                orig_name: sc.orig_name.clone(),
                is_interface: sc.is_interface,
                file_path: sc.file_path.clone(),
                line: sc.line,
                node_count: sc.nodes.len(),
                edge_count: sc.edges.len(),
                inlined: is_inlined,
                rel_path: Some(rel_path),
                clock_domains: sc.clock_domains.clone(),
                lint_counts: sc.lint_counts.clone(),
            },
        );
    }

    for sid in &inline_set {
        if let Some(sc) = all_scopes.remove(sid) {
            inlined.insert(sid.clone(), sc);
        }
    }

    Ok((manifest, inlined))
}

mod scanner;

fn main() -> Result<(), String> {
    let args = Args::parse();
    if let Some(ref scan_dir) = args.scan {
        return scanner::run_scan_cli(
            scan_dir,
            &args.extra_files,
            &args.defines,
            args.out.as_deref(),
        );
    }
    let out_path = args
        .out
        .clone()
        .ok_or_else(|| "Missing required --out <PATH> argument".to_string())?;
    let t0 = Instant::now();

    let parsed_ast = match (&args.tree, &args.meta) {
        (Some(tree), Some(meta)) if tree.exists() && meta.exists() => {
            Some(parse_verilator_json(tree, meta, &args.top)?)
        }
        _ => None,
    };

    let fsm_specs = parsed_ast
        .as_ref()
        .map(collect_fsm_timeline_specs)
        .unwrap_or_default();

    let (wf_summary, wf_extras) = match &args.wave {
        Some(wave) if wave.exists() => match analyze_waveform_with_extras(wave, &fsm_specs) {
            Ok((w, ex)) => (Some(w), Some(ex)),
            Err(err) => {
                if parsed_ast.is_some() {
                    eprintln!("[ANALYZER] Warning: {err}; falling back to AST-only analysis.");
                    (None, None)
                } else {
                    return Err(err);
                }
            }
        },
        _ => (None, None),
    };

    let wave_signals = wf_summary
        .as_ref()
        .map(|s| s.signals.as_slice())
        .unwrap_or(&[]);

    let empty_files: HashMap<String, String> = HashMap::new();
    let file_aliases = parsed_ast.as_ref().map(|a| &a.files).unwrap_or(&empty_files);
    let parsed_cov = match &args.cov {
        Some(cov_path) if cov_path.exists() => match parse_coverage_file(cov_path, file_aliases) {
            Ok(c) => Some(c),
            Err(err) => {
                eprintln!("[ANALYZER] Warning: {err}");
                None
            }
        },
        _ => None,
    };

    let (hierarchy, mut schematics) = if let Some(ref ast) = parsed_ast {
        build_schematic_bundle(ast, wave_signals, parsed_cov.as_ref())
    } else {
        (None, BTreeMap::new())
    };
    if let Some(ref extras) = wf_extras {
        attach_waveform_timeline_to_scopes(&mut schematics, extras);
    }
    let lint_summary = if parsed_ast.is_some() {
        Some(apply_lint_and_rollup(
            args.lint.as_deref(),
            &mut schematics,
            hierarchy.as_ref(),
        ))
    } else {
        None
    };

    let relevant_nets = rank_relevant_nets(parsed_ast.as_ref(), wave_signals, args.max_signals);
    let cross_traces = build_cross_hier_traces(&schematics, hierarchy.as_ref(), &relevant_nets);
    let selected_count = relevant_nets.iter().filter(|n| n.selected).count();
    let dead_count = if wf_summary.is_some() {
        relevant_nets.iter().filter(|n| n.is_dead).count()
    } else {
        0
    };

    let top_module = parsed_ast
        .as_ref()
        .map(|a| a.top_module.clone())
        .unwrap_or_else(|| args.top.clone());

    let timescale = wf_summary
        .as_ref()
        .map(|w| w.timescale.clone())
        .unwrap_or_else(|| "1ns".to_string());
    let total_wf_signals = wf_summary.as_ref().map(|w| w.total_signals).unwrap_or(0);

    let run_diff = if wf_summary.is_some() {
        args.prev
            .as_ref()
            .filter(|p| p.exists())
            .and_then(|p| compute_run_diff(p, &relevant_nets, total_wf_signals))
    } else {
        None
    };
    let netlist_diff = args
        .prev
        .as_ref()
        .filter(|p| p.exists())
        .and_then(|p| compute_netlist_diff(p, &schematics));

    if let Some(ref sess_path) = args.vaporview_session {
        if wf_summary.is_some() {
            let host_wave = if !args.wave_host.is_empty() {
                args.wave_host.clone()
            } else {
                args.wave
                    .as_ref()
                    .map(|p| p.to_string_lossy().into_owned())
                    .unwrap_or_default()
            };
            let sess = build_vaporview_session(&top_module, &host_wave, &timescale, &relevant_nets);
            if let Some(parent) = sess_path.parent() {
                fs::create_dir_all(parent)
                    .map_err(|e| format!("Failed creating session dir: {e}"))?;
            }
            let sess_json = serde_json::to_string_pretty(&sess)
                .map_err(|e| format!("Session JSON error: {e}"))?;
            fs::write(sess_path, sess_json)
                .map_err(|e| format!("Failed writing VaporView session: {e}"))?;
        }
    }

    let mode = match (parsed_ast.is_some(), wf_summary.is_some()) {
        (true, true) => "simulation",
        (true, false) => "elaborate",
        _ => "waveform",
    }
    .to_string();

    let wf_arrays = wf_extras
        .as_ref()
        .map(|e| e.memory_arrays.as_slice())
        .unwrap_or(&[]);
    let memory_arrays = collect_memory_arrays(parsed_ast.as_ref(), wf_arrays);

    let total_scopes = schematics.len();
    let mut quick_index = Vec::new();
    const MAX_QUICK_INDEX: usize = 10000;
    for (sid, sc) in &schematics {
        if quick_index.len() >= MAX_QUICK_INDEX {
            break;
        }
        quick_index.push(QuickSearchEntry {
            kind: if sc.is_interface { "IF" } else { "MOD" }.to_string(),
            label: sid.clone(),
            detail: format!("{} ({} blocks)", sc.orig_name, sc.nodes.len()),
            scope_id: sid.clone(),
            focus_query: String::new(),
        });
        for n in &sc.nodes {
            if quick_index.len() >= MAX_QUICK_INDEX {
                break;
            }
            if n.node_type == "port_in" || n.node_type == "port_out" {
                continue;
            }
            quick_index.push(QuickSearchEntry {
                kind: "BLK".to_string(),
                label: n.label.clone(),
                detail: format!("{} in {sid}", n.node_type),
                scope_id: sid.clone(),
                focus_query: n.id.clone(),
            });
        }
    }
    for m in &memory_arrays {
        if quick_index.len() >= MAX_QUICK_INDEX {
            break;
        }
        quick_index.push(QuickSearchEntry {
            kind: "MEM".to_string(),
            label: m.name.clone(),
            detail: format!("{}x{}b in {} ({} active)", m.depth, m.width, m.scope_id, m.active_elements),
            scope_id: m.scope_id.clone(),
            focus_query: m.name.clone(),
        });
    }
    let (scope_manifest, inlined_schematics) =
        package_scopes_for_output(&out_path, &top_module, schematics)?;
    let (cross_traces_rel_path, inlined_cross_traces) =
        package_cross_traces_for_output(&out_path, cross_traces)?;

    let analyze_ms = t0.elapsed().as_secs_f64() * 1000.0;

    let out_payload = AnalysisOutput {
        top_module,
        mode,
        timescale,
        end_time: wf_summary.as_ref().map(|w| w.end_time).unwrap_or(0),
        total_waveform_signals: total_wf_signals,
        selected_count,
        dead_count,
        total_scopes,
        analyze_ms,
        primary_clock: wf_extras.as_ref().map(|e| e.primary_clock.clone()).unwrap_or_default(),
        clock_edges: wf_extras.as_ref().map(|e| e.clock_edges.clone()).unwrap_or_default(),
        hierarchy,
        scope_manifest,
        schematics: inlined_schematics,
        relevant_nets,
        quick_index,
        cross_traces: inlined_cross_traces,
        cross_traces_rel_path,
        memory_arrays,
        coverage: parsed_cov.map(|c| c.report),
        lint_summary,
        run_diff,
        netlist_diff,
    };

    if let Some(parent) = out_path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("Failed creating output dir: {e}"))?;
    }
    let json_text = serde_json::to_string(&out_payload)
        .map_err(|e| format!("JSON serialize error: {e}"))?;
    fs::write(&out_path, json_text).map_err(|e| format!("Failed writing output: {e}"))?;

    println!(
        "[ANALYZER] Rust ({}) analyzed {} signals ({} selected) and {} scopes ({} inlined) in {:.1} ms",
        out_payload.mode,
        out_payload.total_waveform_signals,
        out_payload.selected_count,
        out_payload.total_scopes,
        out_payload.schematics.len(),
        out_payload.analyze_ms
    );

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::waveform::WaveSignalInfo;

    #[test]
    fn test_clock_always_selected_and_deduped() {
        let waves = vec![
            WaveSignalInfo {
                instance_path: "TOP.clk".to_string(),
                scope_path: vec!["TOP".to_string()],
                name: "clk".to_string(),
                width: 1,
                var_type: "Wire".to_string(),
                direction: "input".to_string(),
                is_enum: false,
                signal_ref_idx: 1,
                toggle_count: 100,
                first_change_time: Some(0),
                last_change_time: Some(500),
            },
            WaveSignalInfo {
                instance_path: "TOP.dut.clk".to_string(),
                scope_path: vec!["TOP".to_string(), "dut".to_string()],
                name: "clk".to_string(),
                width: 1,
                var_type: "Logic".to_string(),
                direction: "input".to_string(),
                is_enum: false,
                signal_ref_idx: 1,
                toggle_count: 100,
                first_change_time: Some(0),
                last_change_time: Some(500),
            },
            WaveSignalInfo {
                instance_path: "TOP.dut.dead_sig".to_string(),
                scope_path: vec!["TOP".to_string(), "dut".to_string()],
                name: "dead_sig".to_string(),
                width: 8,
                var_type: "Logic".to_string(),
                direction: "internal".to_string(),
                is_enum: false,
                signal_ref_idx: 2,
                toggle_count: 0,
                first_change_time: None,
                last_change_time: None,
            },
            WaveSignalInfo {
                instance_path: "TOP.dut.valid_o".to_string(),
                scope_path: vec!["TOP".to_string(), "dut".to_string()],
                name: "valid_o".to_string(),
                width: 1,
                var_type: "Logic".to_string(),
                direction: "output".to_string(),
                is_enum: false,
                signal_ref_idx: 3,
                toggle_count: 12,
                first_change_time: Some(10),
                last_change_time: Some(400),
            },
        ];

        let ranked = rank_relevant_nets(None, &waves, 2);
        assert_eq!(ranked.len(), 3);
        assert_eq!(ranked[0].instance_path, "TOP.dut.clk");
        assert!(ranked[0].pinned);
        assert!(ranked[0].selected);
        assert_eq!(ranked[1].instance_path, "TOP.dut.valid_o");
        assert!(ranked[1].selected);
        assert_eq!(ranked[2].instance_path, "TOP.dut.dead_sig");
        assert!(!ranked[2].selected);
    }

    #[test]
    fn test_vaporview_session_grouping() {
        let waves = vec![
            WaveSignalInfo {
                instance_path: "sync_fifo.clk".to_string(),
                scope_path: vec!["sync_fifo".to_string()],
                name: "clk".to_string(),
                width: 1,
                var_type: "Wire".to_string(),
                direction: "input".to_string(),
                is_enum: false,
                signal_ref_idx: 1,
                toggle_count: 50,
                first_change_time: Some(0),
                last_change_time: Some(200),
            },
            WaveSignalInfo {
                instance_path: "sync_fifo.wr_data".to_string(),
                scope_path: vec!["sync_fifo".to_string()],
                name: "wr_data".to_string(),
                width: 8,
                var_type: "Logic".to_string(),
                direction: "input".to_string(),
                is_enum: false,
                signal_ref_idx: 2,
                toggle_count: 20,
                first_change_time: Some(5),
                last_change_time: Some(180),
            },
        ];
        let ranked = rank_relevant_nets(None, &waves, 10);
        let sess = build_vaporview_session("sync_fifo", "C:\\tmp\\dump.fst", "1ns", &ranked);
        assert_eq!(sess.displayed_signals.len(), 2);
        assert_eq!(sess.displayed_signals[0].group_name, "Clocks & Resets");
        assert_eq!(sess.displayed_signals[1].group_name, "Top Module (sync_fifo)");
        assert_eq!(sess.displayed_signals[1].children[0].number_format, "hexadecimal");
    }

    #[test]
    fn test_ast_generate_struct_tieoff_and_slice_clustering() {
        use std::time::{SystemTime, UNIX_EPOCH};
        let stamp = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
        let tmp_dir = std::env::temp_dir().join(format!("sp_rust_test_{stamp}"));
        fs::create_dir_all(&tmp_dir).unwrap();

        let tree_path = tmp_dir.join("tree.json");
        let meta_path = tmp_dir.join("meta.json");
        let out_path = tmp_dir.join("analysis.json");

        let meta_json = r#"{"files":{"f1":{"realpath":"/tmp/test.sv"}}}"#;

        // Build >20 logic blocks in a synthetic module + generate block + packed struct + tieoff + slice lookup
        let mut stmts = Vec::new();
        stmts.push(serde_json::json!({
            "type": "VAR", "addr": "v_clk", "name": "clk", "dtypep": "d1", "direction": "INPUT", "isPrimaryIO": true, "loc": "f1,1:1"
        }));
        stmts.push(serde_json::json!({
            "type": "VAR", "addr": "v_pkt", "name": "in_pkt", "dtypep": "d_struct", "direction": "INPUT", "isPrimaryIO": true, "loc": "f1,2:1"
        }));
        stmts.push(serde_json::json!({
            "type": "VAR", "addr": "v_bus", "name": "wide_bus", "dtypep": "d8", "direction": "NONE", "loc": "f1,3:1"
        }));
        stmts.push(serde_json::json!({
            "type": "VAR", "addr": "v_out", "name": "out_bit", "dtypep": "d1", "direction": "OUTPUT", "isPrimaryIO": true, "loc": "f1,4:1"
        }));
        stmts.push(serde_json::json!({
            "type": "ALWAYS", "keyword": "always_ff", "loc": "f1,10:1",
            "sensesp": [{"type":"SENITEM","edgeType":"POSEDGE","sensp":[{"type":"VARREF","name":"clk","varp":"v_clk","access":"RD"}]}],
            "stmtsp": [{"type":"ASSIGN","lhsp":[{"type":"VARREF","name":"wide_bus","varp":"v_bus","access":"WR"}],"rhsp":[{"type":"SEL","widthConst":8,"fromp":[{"type":"VARREF","name":"in_pkt","varp":"v_pkt","access":"RD"}],"lsbp":[{"type":"CONST","name":"32'h0"}]}]}]
        }));
        // Consumer reading sliced bit wide_bus[3] while whole vector wide_bus is written above
        stmts.push(serde_json::json!({
            "type": "ALWAYS", "keyword": "always_comb", "loc": "f1,15:1",
            "stmtsp": [{"type":"CASE","exprp":[{"type":"VARREF","name":"wide_bus","varp":"v_bus","access":"RD"}],
                "casesp":[{"type":"CASEITEM","stmtsp":[{"type":"ASSIGN","lhsp":[{"type":"VARREF","name":"out_bit","varp":"v_out","access":"WR"}],"rhsp":[{"type":"SEL","widthConst":1,"fromp":[{"type":"VARREF","name":"wide_bus","varp":"v_bus","access":"RD"}],"lsbp":[{"type":"CONST","name":"32'h3"}]}]}]}]
            }]
        }));
        // Generate lanes with colliding local variable name "loc"
        for i in 0..2 {
            let v_loc = format!("v_loc_{i}");
            let v_lane_out = format!("v_lout_{i}");
            stmts.push(serde_json::json!({
                "type": "VAR", "addr": v_lane_out, "name": format!("lane_out_{i}"), "dtypep": "d1", "direction": "OUTPUT", "isPrimaryIO": true, "loc": "f1,20:1"
            }));
            stmts.push(serde_json::json!({
                "type": "GENBLOCK", "name": format!("g_lane__BRA__{i}__KET__"),
                "itemsp": [
                    {"type": "VAR", "addr": v_loc, "name": "loc", "dtypep": "d1", "direction": "NONE", "loc": "f1,22:1"},
                    {"type": "ALWAYS", "keyword": "always_comb", "loc": "f1,23:1",
                     "stmtsp": [{"type":"ASSIGN","lhsp":[{"type":"VARREF","name":"loc","varp":v_loc,"access":"WR"}],"rhsp":[{"type":"SEL","widthConst":1,"fromp":[{"type":"VARREF","name":"in_pkt","varp":"v_pkt","access":"RD"}],"lsbp":[{"type":"CONST","name":"32'h8"}]}]}]},
                    {"type": "CELL", "name": "u_leaf", "modName": "leaf_mod", "modp": "m_leaf", "loc": "f1,24:1",
                     "pinsp": [
                        {"name":"a","exprp":[{"type":"VARREF","name":"loc","varp":v_loc,"access":"RD"}]},
                        {"name":"tie","exprp":[{"type":"CONST","name":"1'b0"}]},
                        {"name":"y","exprp":[{"type":"VARREF","name":format!("lane_out_{i}"),"varp":v_lane_out,"access":"WR"}]}
                     ]}
                ]
            }));
        }
        // Add 22 extra always_comb blocks to verify semantic clustering replaces truncation
        for j in 0..22 {
            let vn = format!("extra_{j}");
            let va = format!("v_ex_{j}");
            stmts.push(serde_json::json!({"type":"VAR","addr":va,"name":vn,"dtypep":"d1","direction":"NONE","loc":"f1,40:1"}));
            stmts.push(serde_json::json!({
                "type":"ALWAYS","keyword":"always_comb","loc":format!("f1,{}:1", 50+j),
                "stmtsp":[{"type":"ASSIGN","lhsp":[{"type":"VARREF","name":vn,"varp":va,"access":"WR"}],"rhsp":[{"type":"VARREF","name":"clk","varp":"v_clk","access":"RD"}]}]
            }));
        }

        let tree_json = serde_json::json!({
            "miscsp": [{
                "type": "TYPETABLE",
                "typesp": [
                    {"type": "BASICDTYPE", "addr": "d1", "name": "logic"},
                    {"type": "BASICDTYPE", "addr": "d8", "name": "logic", "range": "[7:0]"},
                    {"type": "STRUCTDTYPE", "addr": "d_struct", "name": "pkt_t", "packed": true,
                     "membersp": [
                        {"type": "MEMBERDTYPE", "name": "valid", "lsb": "8", "refDTypep": "d1"},
                        {"type": "MEMBERDTYPE", "name": "data", "lsb": "0", "refDTypep": "d8"}
                     ]}
                ]
            }],
            "modulesp": [
                {
                    "type": "MODULE", "addr": "m_leaf", "name": "leaf_mod", "origName": "leaf_mod", "level": 2, "loc": "f1,80:1",
                    "stmtsp": [
                        {"type":"VAR","addr":"ml_a","name":"a","dtypep":"d1","direction":"INPUT","isPrimaryIO":true,"loc":"f1,80:1"},
                        {"type":"VAR","addr":"ml_t","name":"tie","dtypep":"d1","direction":"INPUT","isPrimaryIO":true,"loc":"f1,80:1"},
                        {"type":"VAR","addr":"ml_y","name":"y","dtypep":"d1","direction":"OUTPUT","isPrimaryIO":true,"loc":"f1,80:1"},
                        {"type":"ALWAYS","keyword":"always_latch","loc":"f1,81:1",
                         "stmtsp":[{"type":"ASSIGN","lhsp":[{"type":"VARREF","name":"y","varp":"ml_y","access":"WR"}],"rhsp":[{"type":"VARREF","name":"a","varp":"ml_a","access":"RD"}]}]}
                    ]
                },
                {
                    "type": "MODULE", "addr": "m_top", "name": "top", "origName": "top", "level": 1, "loc": "f1,1:1",
                    "stmtsp": stmts
                }
            ]
        });

        fs::write(&meta_path, meta_json).unwrap();
        fs::write(&tree_path, serde_json::to_string(&tree_json).unwrap()).unwrap();

        let ast = parse_verilator_json(&tree_path, &meta_path, "top").unwrap();
        let top_mod = ast.modules_by_addr.get("m_top").unwrap();
        // Both generate locals must remain distinct!
        assert!(top_mod.vars.contains_key("g_lane[0].loc"));
        assert!(top_mod.vars.contains_key("g_lane[1].loc"));
        // Struct member recovery checks
        let leaf_cell = top_mod.cells.iter().find(|c| c.inst_name == "g_lane[0].u_leaf").unwrap();
        let tie_pin = leaf_cell.pins.iter().find(|p| p.pin_name == "tie").unwrap();
        assert_eq!(tie_pin.tie_off.as_ref().unwrap().value, "1'b0");

        let (_hier, scopes) = build_schematic_bundle(&ast, &[], None);
        let top_sc = scopes.get("top").unwrap();
        assert!(top_sc.clustered_blocks > 0);
        // Whole vector -> sliced reader wire connects cleanly
        assert!(top_sc.edges.iter().any(|e| e.net_name.contains("wide_bus")));
        // Packed struct fields appear as `in_pkt.valid` / `in_pkt.data`
        assert!(top_sc.edges.iter().any(|e| e.net_name == "in_pkt.valid"));
        assert!(top_sc.edges.iter().any(|e| e.net_name == "in_pkt.data"));
        // Latch classification on leaf module
        let leaf_sc = scopes.get("top.g_lane[0].u_leaf").unwrap();
        assert!(leaf_sc.nodes.iter().any(|n| n.node_type == "always_latch"));
        // Elaborate multi-scope relevance picks up leaf_mod signals too
        let rel = rank_relevant_nets(Some(&ast), &[], 40);
        assert!(rel.iter().any(|r| r.instance_path.contains("u_leaf")));

        // Verify lazy manifest writer compiles and writes manifest + scopes dir when >64 scopes
        let mut many_scopes = BTreeMap::new();
        for k in 0..70 {
            let sid = if k == 0 { "top".to_string() } else { format!("top.sub_{k}") };
            many_scopes.insert(sid, top_sc.clone());
        }
        let (manifest, inlined) = package_scopes_for_output(&out_path, "top", many_scopes).unwrap();
        assert_eq!(manifest.len(), 70);
        assert_eq!(inlined.len(), 48);
        assert!(tmp_dir.join("scopes").join("s_0000.json").exists());

        let _ = fs::remove_dir_all(&tmp_dir);
    }

    #[test]
    fn test_sentreep_fsm_extraction_hazards_and_array_grouping() {
        use std::time::{SystemTime, UNIX_EPOCH};
        let stamp = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
        let tmp_dir = std::env::temp_dir().join(format!("sp_rust_fsm_{stamp}"));
        fs::create_dir_all(&tmp_dir).unwrap();

        let tree_path = tmp_dir.join("tree.json");
        let meta_path = tmp_dir.join("meta.json");
        let meta_json = r#"{"files":{"f1":{"realpath":"/proj/fsm.sv"}}}"#;

        let mut stmts = vec![
            serde_json::json!({"type":"VAR","addr":"v_clk","name":"clk","dtypep":"d1","direction":"INPUT","isPrimaryIO":true,"loc":"f1,1:1"}),
            serde_json::json!({"type":"VAR","addr":"v_rst","name":"rst_n","dtypep":"d1","direction":"INPUT","isPrimaryIO":true,"loc":"f1,1:10"}),
            serde_json::json!({"type":"VAR","addr":"v_go","name":"go","dtypep":"d1","direction":"INPUT","isPrimaryIO":true,"loc":"f1,1:20"}),
            serde_json::json!({"type":"VAR","addr":"v_st","name":"st_q","dtypep":"d_enum","direction":"NONE","loc":"f1,3:1"}),
            serde_json::json!({
                "type":"ALWAYS","keyword":"always_ff","loc":"f1,5:1",
                "sentreep":[{"type":"SENTREE","sensesp":[
                    {"type":"SENITEM","edgeType":"POS","sensp":[{"type":"VARREF","name":"clk","varp":"v_clk","access":"RD"}]},
                    {"type":"SENITEM","edgeType":"NEG","sensp":[{"type":"VARREF","name":"rst_n","varp":"v_rst","access":"RD"}]}
                ]}],
                "stmtsp":[{
                    "type":"IF","condp":[{"type":"NOT","lhsp":[{"type":"VARREF","name":"rst_n","varp":"v_rst","access":"RD"}]}],
                    "thensp":[{"type":"ASSIGNDLY","loc":"f1,6:1","lhsp":[{"type":"VARREF","name":"st_q","varp":"v_st","access":"WR"}],"rhsp":[{"type":"CONST","name":"2'h0"}]}],
                    "elsesp":[{
                        "type":"CASE",
                        "exprp":[{"type":"VARREF","name":"st_q","varp":"v_st","access":"RD"}],
                        "itemsp":[
                            {"type":"CASEITEM","condsp":[{"type":"CONST","name":"2'h0"}],
                             "stmtsp":[{"type":"IF","condp":[{"type":"VARREF","name":"go","varp":"v_go","access":"RD"}],
                                "thensp":[{"type":"ASSIGNDLY","loc":"f1,9:1","lhsp":[{"type":"VARREF","name":"st_q","varp":"v_st","access":"WR"}],"rhsp":[{"type":"CONST","name":"2'h1"}]}]}]},
                            {"type":"CASEITEM","condsp":[{"type":"CONST","name":"2'h1"}],
                             "stmtsp":[{"type":"ASSIGNDLY","loc":"f1,10:1","lhsp":[{"type":"VARREF","name":"st_q","varp":"v_st","access":"WR"}],"rhsp":[{"type":"CONST","name":"2'h0"}]}]}
                        ]
                    }]
                }]
            }),
        ];
        for i in 0..4 {
            stmts.push(serde_json::json!({
                "type":"GENBLOCK","name":format!("g_mon__BRA__{i}__KET__"),
                "itemsp":[{"type":"CELL","name":"u_mon","modName":"leaf","modp":"m_leaf","loc":format!("f1,{}:1", 20+i),
                    "pinsp":[{"name":"clk","exprp":[{"type":"VARREF","name":"clk","varp":"v_clk","access":"RD"}]}]}]
            }));
        }

        let tree_json = serde_json::json!({
            "miscsp":[{
                "type":"TYPETABLE",
                "typesp":[
                    {"type":"BASICDTYPE","addr":"d1","name":"logic"},
                    {"type":"BASICDTYPE","addr":"d2","name":"logic","range":"[1:0]"},
                    {"type":"ENUMDTYPE","addr":"d_enum","name":"st_t","refDTypep":"d2","itemsp":[
                        {"type":"ENUMITEM","name":"IDLE","valuep":[{"type":"CONST","name":"2'h0"}]},
                        {"type":"ENUMITEM","name":"RUN","valuep":[{"type":"CONST","name":"2'h1"}]}
                    ]}
                ]
            }],
            "modulesp":[
                {"type":"MODULE","addr":"m_leaf","name":"leaf","origName":"leaf","level":2,"loc":"f1,30:1","stmtsp":[{"type":"VAR","addr":"l_c","name":"clk","dtypep":"d1","direction":"INPUT","loc":"f1,30:1"}]},
                {"type":"MODULE","addr":"m_top","name":"fsm_top","origName":"fsm_top","level":1,"loc":"f1,1:1","stmtsp":stmts}
            ]
        });

        fs::write(&meta_path, meta_json).unwrap();
        fs::write(&tree_path, serde_json::to_string(&tree_json).unwrap()).unwrap();
        let ast = parse_verilator_json(&tree_path, &meta_path, "fsm_top").unwrap();
        let top_mod = ast.modules_by_addr.get("m_top").unwrap();
        let blk = &top_mod.always_blocks[0];
        assert!(blk.reset_active_low, "NEG rst_n inside sentreep must set reset_active_low");
        let fg = blk.fsm_graph.as_ref().expect("FSM graph must be extracted");
        assert_eq!(fg.states.len(), 2);
        assert!(fg.transitions.iter().any(|t| t.from_state == "IDLE" && t.to_state == "RUN" && t.condition == "go"));
        assert!(fg.transitions.iter().any(|t| t.from_state == "RESET" && t.to_state == "IDLE" && t.is_reset));

        let (_h, scopes) = build_schematic_bundle(&ast, &[], None);
        let sc = scopes.get("fsm_top").unwrap();
        let mon_nodes: Vec<_> = sc.nodes.iter().filter(|n| n.array_group.is_some()).collect();
        assert_eq!(mon_nodes.len(), 4);
        assert_eq!(mon_nodes[0].array_count, Some(4));
        assert_eq!(mon_nodes[0].array_members.as_ref().unwrap().len(), 4);

        let _ = fs::remove_dir_all(&tmp_dir);
    }

    #[test]
    fn test_cdc_cross_hier_trace_and_netlist_diff() {
        let mut prev_dir = std::env::temp_dir();
        let stamp = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        prev_dir.push(format!("sp_v04_rust_test_{stamp}"));
        let _ = fs::create_dir_all(&prev_dir);
        let meta_path = prev_dir.join("m.json");
        let tree_path = prev_dir.join("t.json");
        fs::write(&meta_path, r#"{"files":{"f1":{"filename":"cdc.sv","realpath":"cdc.sv"}}}"#).unwrap();

        let tree_json = serde_json::json!({
            "miscsp": [{"type":"TYPETABLE","typesp":[{"type":"BASICDTYPE","addr":"d1","name":"logic"}]}],
            "modulesp": [
                {
                    "type":"MODULE","addr":"m_child","name":"child_rx","origName":"child_rx","level":2,"loc":"f1,10:1",
                    "stmtsp": [
                        {"type":"VAR","addr":"c_clk","name":"clk_b","dtypep":"d1","direction":"INPUT","isPrimaryIO":true,"loc":"f1,10:1"},
                        {"type":"VAR","addr":"c_in","name":"din","dtypep":"d1","direction":"INPUT","isPrimaryIO":true,"loc":"f1,10:1"},
                        {"type":"VAR","addr":"c_out","name":"q","dtypep":"d1","direction":"OUTPUT","isPrimaryIO":true,"loc":"f1,10:1"},
                        {"type":"ALWAYS","keyword":"always_ff","loc":"f1,12:1",
                         "sentreep":[{"type":"SENTREE","sensesp":[{"type":"SENITEM","edgeType":"POS","sensp":[{"type":"VARREF","name":"clk_b","varp":"c_clk","access":"RD"}]}]}],
                         "stmtsp":[{"type":"ASSIGNDLY","loc":"f1,13:1","lhsp":[{"type":"VARREF","name":"q","varp":"c_out","access":"WR"}],"rhsp":[{"type":"VARREF","name":"din","varp":"c_in","access":"RD"}]}]}
                    ]
                },
                {
                    "type":"MODULE","addr":"m_top","name":"cdc_top","origName":"cdc_top","level":1,"loc":"f1,1:1",
                    "stmtsp": [
                        {"type":"VAR","addr":"t_clka","name":"clk_a","dtypep":"d1","direction":"INPUT","isPrimaryIO":true,"loc":"f1,1:1"},
                        {"type":"VAR","addr":"t_clkb","name":"clk_b","dtypep":"d1","direction":"INPUT","isPrimaryIO":true,"loc":"f1,1:1"},
                        {"type":"VAR","addr":"t_a","name":"sig_a","dtypep":"d1","direction":"NONE","loc":"f1,2:1"},
                        {"type":"VAR","addr":"t_b","name":"sig_b","dtypep":"d1","direction":"NONE","loc":"f1,2:1"},
                        {"type":"VAR","addr":"t_y","name":"sig_y","dtypep":"d1","direction":"OUTPUT","isPrimaryIO":true,"loc":"f1,1:1"},
                        {"type":"ALWAYS","keyword":"always_ff","loc":"f1,3:1",
                         "sentreep":[{"type":"SENTREE","sensesp":[{"type":"SENITEM","edgeType":"POS","sensp":[{"type":"VARREF","name":"clk_a","varp":"t_clka","access":"RD"}]}]}],
                         "stmtsp":[{"type":"ASSIGNDLY","loc":"f1,4:1","lhsp":[{"type":"VARREF","name":"sig_a","varp":"t_a","access":"WR"}],"rhsp":[{"type":"CONST","name":"1'b1"}]}]},
                        {"type":"ALWAYS","keyword":"always_ff","loc":"f1,5:1",
                         "sentreep":[{"type":"SENTREE","sensesp":[{"type":"SENITEM","edgeType":"POS","sensp":[{"type":"VARREF","name":"clk_b","varp":"t_clkb","access":"RD"}]}]}],
                         "stmtsp":[{"type":"ASSIGNDLY","loc":"f1,6:1","lhsp":[{"type":"VARREF","name":"sig_b","varp":"t_b","access":"WR"}],"rhsp":[{"type":"VARREF","name":"sig_a","varp":"t_a","access":"RD"}]}]},
                        {"type":"CELL","name":"u_rx","modName":"child_rx","modp":"m_child","loc":"f1,7:1",
                         "pinsp":[
                            {"name":"clk_b","exprp":[{"type":"VARREF","name":"clk_b","varp":"t_clkb","access":"RD"}]},
                            {"name":"din","exprp":[{"type":"VARREF","name":"sig_b","varp":"t_b","access":"RD"}]},
                            {"name":"q","exprp":[{"type":"VARREF","name":"sig_y","varp":"t_y","access":"WR"}]}
                         ]}
                    ]
                }
            ]
        });
        fs::write(&tree_path, serde_json::to_string(&tree_json).unwrap()).unwrap();
        let ast = parse_verilator_json(&tree_path, &meta_path, "cdc_top").unwrap();
        let (hier, scopes) = build_schematic_bundle(&ast, &[], None);
        let top_sc = scopes.get("cdc_top").unwrap();
        assert!(top_sc.edges.iter().any(|e| e.is_cdc && e.src_clock.as_deref() == Some("clk_a") && e.dst_clock.as_deref() == Some("clk_b")));
        assert!(top_sc.nodes.iter().any(|n| n.hazards.iter().any(|h| h.kind == "cdc")));

        let rel = rank_relevant_nets(Some(&ast), &[], 40);
        let traces = build_cross_hier_traces(&scopes, hier.as_ref(), &rel);
        let din_trace = traces.values().find(|tr| tr.net_name == "sig_b" && !tr.downstream.is_empty());
        assert!(din_trace.is_some(), "expected cross-hierarchy trace across sig_b -> child_rx");

        // Write a slightly different prior analysis snapshot and check NetlistDiffSummary
        let prev_out = prev_dir.join("prev.json");
        let prev_stub = serde_json::json!({
            "scope_manifest": {
                "cdc_top": {"rel_path": null}
            },
            "schematics": {
                "cdc_top": {
                    "nodes": [
                        {"id": "removed_dummy", "label": "old_blk", "node_type": "always_comb", "subtitle": "L99", "pins": []}
                    ],
                    "edges": [{"net_name": "stale_net"}]
                }
            }
        });
        fs::write(&prev_out, serde_json::to_string(&prev_stub).unwrap()).unwrap();
        let ndiff = compute_netlist_diff(&prev_out, &scopes).unwrap();
        assert!(ndiff.added_blocks_count > 0);
        assert_eq!(ndiff.removed_blocks_count, 1);

        let _ = fs::remove_dir_all(&prev_dir);
    }

    #[test]
    fn test_v05_structural_projection_and_offload() {
        use crate::trace::TraceHop;
        use crate::waveform::parse_indexed_array_element;

        assert_eq!(
            parse_indexed_array_element(&["TOP".into(), "u_rf".into(), "regs".into()], "[5]"),
            Some(("TOP.u_rf".into(), "regs".into(), 5, ".[{i}]"))
        );
        assert_eq!(
            parse_indexed_array_element(&["TOP".into(), "u_rf".into()], "regs[12]"),
            Some(("TOP.u_rf".into(), "regs".into(), 12, "[{i}]"))
        );

        let mut dir = std::env::temp_dir();
        let stamp = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        dir.push(format!("sp_v05_rust_test_{stamp}"));
        let _ = fs::create_dir_all(&dir);
        let meta_path = dir.join("m.json");
        let tree_path = dir.join("t.json");
        fs::write(&meta_path, r#"{"files":{"f1":{"filename":"pipe.sv","realpath":"pipe.sv"}}}"#).unwrap();

        let tree_json = serde_json::json!({
            "miscsp": [{"type":"TYPETABLE","typesp":[
                {"type":"BASICDTYPE","addr":"d1","name":"logic"},
                {"type":"UNPACKARRAYDTYPE","addr":"arr32","refDTypep":"d1","declRange":"[31:0]"}
            ]}],
            "modulesp": [
                {
                    "type":"MODULE","addr":"m_sub","name":"stage_a","origName":"stage_a","level":2,"loc":"f1,20:1",
                    "stmtsp":[
                        {"type":"VAR","addr":"sa_clk","name":"clk","dtypep":"d1","direction":"INPUT","isPrimaryIO":true,"loc":"f1,20:1"},
                        {"type":"VAR","addr":"sa_rst","name":"rst_n","dtypep":"d1","direction":"INPUT","isPrimaryIO":true,"loc":"f1,20:1"},
                        {"type":"VAR","addr":"sa_o","name":"dout","dtypep":"d1","direction":"OUTPUT","isPrimaryIO":true,"loc":"f1,20:1"}
                    ]
                },
                {
                    "type":"MODULE","addr":"m_top","name":"pipe_top","origName":"pipe_top","level":1,"loc":"f1,1:1",
                    "stmtsp":[
                        {"type":"VAR","addr":"p_clk","name":"clk","dtypep":"d1","direction":"INPUT","isPrimaryIO":true,"loc":"f1,1:1"},
                        {"type":"VAR","addr":"p_rst","name":"rst_n","dtypep":"d1","direction":"INPUT","isPrimaryIO":true,"loc":"f1,1:1"},
                        {"type":"VAR","addr":"p_in","name":"din","dtypep":"d1","direction":"INPUT","isPrimaryIO":true,"loc":"f1,1:1"},
                        {"type":"VAR","addr":"p_q1","name":"q1","dtypep":"d1","direction":"NONE","loc":"f1,2:1"},
                        {"type":"VAR","addr":"p_q2","name":"q2","dtypep":"d1","direction":"NONE","loc":"f1,2:1"},
                        {"type":"VAR","addr":"p_out","name":"dout","dtypep":"d1","direction":"OUTPUT","isPrimaryIO":true,"loc":"f1,1:1"},
                        {"type":"VAR","addr":"p_mem","name":"regs","dtypep":"arr32","direction":"NONE","loc":"f1,3:1"},
                        {"type":"ALWAYS","keyword":"always_ff","loc":"f1,4:1",
                         "sentreep":[{"type":"SENTREE","sensesp":[{"type":"SENITEM","edgeType":"POS","sensp":[{"type":"VARREF","name":"clk","varp":"p_clk","access":"RD"}]}]}],
                         "stmtsp":[
                            {"type":"ASSIGNDLY","loc":"f1,5:1","lhsp":[{"type":"VARREF","name":"q1","varp":"p_q1","access":"WR"}],"rhsp":[{"type":"VARREF","name":"din","varp":"p_in","access":"RD"}]},
                            {"type":"ASSIGNDLY","loc":"f1,6:1","lhsp":[{"type":"VARREF","name":"q2","varp":"p_q2","access":"WR"}],"rhsp":[{"type":"VARREF","name":"rst_n","varp":"p_rst","access":"RD"}]}
                         ]},
                        {"type":"ALWAYS","keyword":"always_ff","loc":"f1,8:1",
                         "sentreep":[{"type":"SENTREE","sensesp":[{"type":"SENITEM","edgeType":"POS","sensp":[{"type":"VARREF","name":"clk","varp":"p_clk","access":"RD"}]}]}],
                         "stmtsp":[
                            {"type":"ASSIGNDLY","loc":"f1,9:1","lhsp":[{"type":"VARREF","name":"dout","varp":"p_out","access":"WR"}],"rhsp":[{"type":"VARREF","name":"q2","varp":"p_q2","access":"RD"}]}
                         ]},
                        {"type":"CELL","name":"u_sub","modName":"stage_a","modp":"m_sub","loc":"f1,11:1",
                         "pinsp":[
                            {"name":"clk","exprp":[{"type":"VARREF","name":"clk","varp":"p_clk","access":"RD"}]},
                            {"name":"rst_n","exprp":[{"type":"VARREF","name":"rst_n","varp":"p_rst","access":"RD"}]}
                         ]}
                    ]
                }
            ]
        });
        fs::write(&tree_path, serde_json::to_string(&tree_json).unwrap()).unwrap();
        let ast = parse_verilator_json(&tree_path, &meta_path, "pipe_top").unwrap();
        let (_hier, scopes) = build_schematic_bundle(&ast, &[], None);
        let top_sc = scopes.get("pipe_top").unwrap();
        // Ensure structural projection never creates fake rst_n/clk -> dout edges across always_ff!
        assert!(
            !top_sc.structural_edges.iter().any(|e| {
                (e.net_name == "clk" || e.net_name == "rst_n") && e.target_node == "__outputs__"
            }),
            "structural projection leaked clock/reset across always_ff to outputs: {:?}",
            top_sc.structural_edges
        );

        let arrays = collect_memory_arrays(Some(&ast), &[]);
        assert!(arrays.iter().any(|m| m.name == "regs" && m.depth == 32 && m.scope_id == "pipe_top"));

        let mut big_traces = BTreeMap::new();
        for i in 0..45 {
            big_traces.insert(
                format!("pipe_top.sig_{i}"),
                CrossHierTrace {
                    instance_path: format!("pipe_top.sig_{i}"),
                    net_name: format!("sig_{i}"),
                    upstream: vec![TraceHop {
                        scope_id: "pipe_top".into(),
                        node_id: "n1".into(),
                        node_label: "blk".into(),
                        pin_name: "p".into(),
                        net_name: format!("sig_{i}"),
                        file_path: String::new(),
                        line: 1,
                        is_cdc: false,
                    }],
                    downstream: vec![],
                },
            );
        }
        let out_file = dir.join("analysis.json");
        let (rel, inlined) = package_cross_traces_for_output(&out_file, big_traces).unwrap();
        assert_eq!(rel.as_deref(), Some("cross_traces.json"));
        assert!(inlined.is_empty());
        assert!(dir.join("cross_traces.json").exists());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn v061_structural_preserves_regs_splits_comb_and_formats_ps() {
        let mut dir = std::env::temp_dir();
        let stamp = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        dir.push(format!("sp_v061_rust_test_{stamp}"));
        let _ = fs::create_dir_all(&dir);
        let meta_path = dir.join("m.json");
        let tree_path = dir.join("t.json");
        fs::write(
            &meta_path,
            r#"{"files":{"f1":{"filename":"comb_pipe.sv","realpath":"comb_pipe.sv"}}}"#,
        )
        .unwrap();

        let tree_str = r#"{
            "miscsp": [{"type":"TYPETABLE","typesp":[
                {"type":"BASICDTYPE","addr":"d1","name":"logic"},
                {"type":"BASICDTYPE","addr":"d2","name":"logic","range":"[1:0]"},
                {"type":"BASICDTYPE","addr":"d32","name":"logic","range":"[31:0]"}
            ]}],
            "modulesp": [
                {
                    "type":"MODULE","addr":"m_fwd","name":"fwd_u","origName":"fwd_u","level":2,"loc":"f1,40:1",
                    "stmtsp":[
                        {"type":"VAR","addr":"f_a","name":"sel_a","dtypep":"d2","direction":"OUTPUT","isPrimaryIO":true,"loc":"f1,41:1"},
                        {"type":"VAR","addr":"f_b","name":"sel_b","dtypep":"d2","direction":"OUTPUT","isPrimaryIO":true,"loc":"f1,42:1"}
                    ]
                },
                {
                    "type":"MODULE","addr":"m_alu","name":"alu_u","origName":"alu_u","level":2,"loc":"f1,50:1",
                    "stmtsp":[
                        {"type":"VAR","addr":"a_op1","name":"op_a","dtypep":"d32","direction":"INPUT","isPrimaryIO":true,"loc":"f1,51:1"},
                        {"type":"VAR","addr":"a_op2","name":"op_b","dtypep":"d32","direction":"INPUT","isPrimaryIO":true,"loc":"f1,52:1"},
                        {"type":"VAR","addr":"a_res","name":"res","dtypep":"d32","direction":"OUTPUT","isPrimaryIO":true,"loc":"f1,53:1"}
                    ]
                },
                {
                    "type":"MODULE","addr":"m_top","name":"core_pipe","origName":"core_pipe","level":1,"loc":"f1,1:1",
                    "stmtsp":[
                        {"type":"VAR","addr":"c_clk","name":"clk","dtypep":"d1","direction":"INPUT","isPrimaryIO":true,"loc":"f1,1:1"},
                        {"type":"VAR","addr":"c_din","name":"din","dtypep":"d32","direction":"INPUT","isPrimaryIO":true,"loc":"f1,2:1"},
                        {"type":"VAR","addr":"c_sa","name":"sel_a","dtypep":"d2","direction":"NONE","loc":"f1,3:1"},
                        {"type":"VAR","addr":"c_sb","name":"sel_b","dtypep":"d2","direction":"NONE","loc":"f1,4:1"},
                        {"type":"VAR","addr":"c_s1","name":"s1_q","dtypep":"d32","direction":"NONE","loc":"f1,5:1"},
                        {"type":"VAR","addr":"c_fa","name":"fwd_a","dtypep":"d32","direction":"NONE","loc":"f1,6:1"},
                        {"type":"VAR","addr":"c_fb","name":"fwd_b","dtypep":"d32","direction":"NONE","loc":"f1,7:1"},
                        {"type":"VAR","addr":"c_res","name":"alu_res","dtypep":"d32","direction":"NONE","loc":"f1,8:1"},
                        {"type":"VAR","addr":"c_s2","name":"s2_q","dtypep":"d32","direction":"NONE","loc":"f1,9:1"},
                        {"type":"VAR","addr":"c_out","name":"dout","dtypep":"d32","direction":"OUTPUT","isPrimaryIO":true,"loc":"f1,10:1"},
                        {"type":"CELL","name":"u_fwd","modName":"fwd_u","modp":"m_fwd","loc":"f1,12:1","pinsp":[
                            {"name":"sel_a","exprp":[{"type":"VARREF","name":"sel_a","varp":"c_sa","access":"WR"}]},
                            {"name":"sel_b","exprp":[{"type":"VARREF","name":"sel_b","varp":"c_sb","access":"WR"}]}
                        ]},
                        {"type":"ALWAYS","keyword":"always_ff","loc":"f1,14:1",
                         "sentreep":[{"type":"SENTREE","sensesp":[{"type":"SENITEM","edgeType":"POS","sensp":[{"type":"VARREF","name":"clk","varp":"c_clk","access":"RD"}]}]}],
                         "stmtsp":[
                            {"type":"ASSIGNDLY","loc":"f1,15:1","lhsp":[{"type":"VARREF","name":"s1_q","varp":"c_s1","access":"WR"}],"rhsp":[{"type":"VARREF","name":"din","varp":"c_din","access":"RD"}]}
                         ]},
                        {"type":"ALWAYS","keyword":"always_comb","loc":"f1,17:1",
                         "stmtsp":[
                            {"type":"CASE","loc":"f1,18:1","exprp":[{"type":"VARREF","name":"sel_a","varp":"c_sa","access":"RD"}],
                             "itemsp":[{"type":"CASEITEM","stmtsp":[{"type":"ASSIGN","loc":"f1,19:1","lhsp":[{"type":"VARREF","name":"fwd_a","varp":"c_fa","access":"WR"}],"rhsp":[{"type":"VARREF","name":"s1_q","varp":"c_s1","access":"RD"}]}]}]},
                            {"type":"CASE","loc":"f1,21:1","exprp":[{"type":"VARREF","name":"sel_b","varp":"c_sb","access":"RD"}],
                             "itemsp":[{"type":"CASEITEM","stmtsp":[{"type":"ASSIGN","loc":"f1,22:1","lhsp":[{"type":"VARREF","name":"fwd_b","varp":"c_fb","access":"WR"}],"rhsp":[{"type":"VARREF","name":"din","varp":"c_din","access":"RD"}]}]}]}
                         ]},
                        {"type":"CELL","name":"u_alu","modName":"alu_u","modp":"m_alu","loc":"f1,25:1","pinsp":[
                            {"name":"op_a","exprp":[{"type":"VARREF","name":"fwd_a","varp":"c_fa","access":"RD"}]},
                            {"name":"op_b","exprp":[{"type":"VARREF","name":"fwd_b","varp":"c_fb","access":"RD"}]},
                            {"name":"res","exprp":[{"type":"VARREF","name":"alu_res","varp":"c_res","access":"WR"}]}
                        ]},
                        {"type":"ALWAYS","keyword":"always_ff","loc":"f1,28:1",
                         "sentreep":[{"type":"SENTREE","sensesp":[{"type":"SENITEM","edgeType":"POS","sensp":[{"type":"VARREF","name":"clk","varp":"c_clk","access":"RD"}]}]}],
                         "stmtsp":[
                            {"type":"ASSIGNDLY","loc":"f1,29:1","lhsp":[{"type":"VARREF","name":"s2_q","varp":"c_s2","access":"WR"}],"rhsp":[{"type":"VARREF","name":"alu_res","varp":"c_res","access":"RD"}]}
                         ]},
                        {"type":"ALWAYS","keyword":"cont_assign","loc":"f1,31:1",
                         "stmtsp":[
                            {"type":"ASSIGNW","loc":"f1,31:1","lhsp":[{"type":"VARREF","name":"dout","varp":"c_out","access":"WR"}],"rhsp":[{"type":"VARREF","name":"s2_q","varp":"c_s2","access":"RD"}]}
                         ]}
                    ]
                }
            ]
        }"#;
        fs::write(&tree_path, tree_str).unwrap();
        let ast = parse_verilator_json(&tree_path, &meta_path, "core_pipe").unwrap();
        let (_hier, scopes) = build_schematic_bundle(&ast, &[], None);
        let top_sc = scopes.get("core_pipe").unwrap();

        // Pipeline always_ff stage registers must stay visible in structural_nodes
        assert!(
            top_sc.structural_nodes.iter().filter(|n| n.node_type == "always_ff").count() >= 2,
            "expected always_ff stage registers in structural_nodes: {:?}",
            top_sc.structural_nodes.iter().map(|n| (&n.id, &n.node_type)).collect::<Vec<_>>()
        );
        // sel_b must NEVER cross-contaminate into u_alu.in_op_a
        assert!(
            !top_sc.structural_edges.iter().any(|e| e.source_port == "out_sel_b" && e.target_port == "in_op_a"),
            "sel_b leaked across disjoint always_comb into op_a: {:?}",
            top_sc.structural_edges
        );
        // sel_a edge entering u_alu.in_op_a must never falsely wear width 32
        assert!(
            !top_sc.structural_edges.iter().any(|e| e.source_port == "out_sel_a" && e.width == 32),
            "control select wire wore fake 32-bit width: {:?}",
            top_sc.structural_edges
        );

        let sess = build_vaporview_session("core_pipe", "dump.fst", "1PicoSeconds", &[]);
        assert_eq!(sess.display_time_unit, "ps");

        let _ = fs::remove_dir_all(&dir);
    }
}
