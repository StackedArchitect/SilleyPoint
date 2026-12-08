mod ast;
mod diff;
mod relevance;
mod schematic;
mod vaporview_session;
mod waveform;

use clap::Parser;
use serde::Serialize;
use std::collections::BTreeMap;
use std::fs;
use std::path::PathBuf;
use std::time::Instant;

use ast::parse_verilator_json;
use diff::{compute_run_diff, RunDiffSummary};
use relevance::{rank_relevant_nets, RelevantNet};
use schematic::{build_schematic_bundle, HierarchyNode, SchematicScope, ScopeManifestEntry};
use vaporview_session::build_vaporview_session;
use waveform::analyze_waveform;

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
    prev: Option<PathBuf>,
    #[arg(long, default_value = "")]
    top: String,
    #[arg(long)]
    out: PathBuf,
    #[arg(long, default_value_t = 40)]
    max_signals: usize,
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
    hierarchy: Option<HierarchyNode>,
    scope_manifest: BTreeMap<String, ScopeManifestEntry>,
    schematics: BTreeMap<String, SchematicScope>,
    relevant_nets: Vec<RelevantNet>,
    run_diff: Option<RunDiffSummary>,
}

fn package_scopes_for_output(
    out_path: &std::path::Path,
    top_module: &str,
    mut all_scopes: BTreeMap<String, SchematicScope>,
) -> Result<(BTreeMap<String, ScopeManifestEntry>, BTreeMap<String, SchematicScope>), String> {
    let total = all_scopes.len();
    let total_nodes: usize = all_scopes.values().map(|s| s.nodes.len()).sum();
    let eager_only = total <= 16 && total_nodes <= 360;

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
                },
            );
        }
        return Ok((manifest, all_scopes));
    }

    fs::create_dir_all(&scopes_dir)
        .map_err(|e| format!("Failed creating scopes dir: {e}"))?;

    // Choose up to 16 eager scopes (top + first-level children)
    let mut inline_ids: Vec<String> = Vec::new();
    if !top_module.is_empty() && all_scopes.contains_key(top_module) {
        inline_ids.push(top_module.to_string());
    }
    for sid in all_scopes.keys() {
        if inline_ids.len() >= 16 {
            break;
        }
        if sid != top_module && sid.matches('.').count() <= 1 {
            inline_ids.push(sid.clone());
        }
    }
    for sid in all_scopes.keys() {
        if inline_ids.len() >= 16 {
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

fn main() -> Result<(), String> {
    let args = Args::parse();
    let t0 = Instant::now();

    let parsed_ast = match (&args.tree, &args.meta) {
        (Some(tree), Some(meta)) if tree.exists() && meta.exists() => {
            Some(parse_verilator_json(tree, meta, &args.top)?)
        }
        _ => None,
    };

    let wf_summary = match &args.wave {
        Some(wave) if wave.exists() => match analyze_waveform(wave) {
            Ok(w) => Some(w),
            Err(err) => {
                if parsed_ast.is_some() {
                    eprintln!("[ANALYZER] Warning: {err}; falling back to AST-only analysis.");
                    None
                } else {
                    return Err(err);
                }
            }
        },
        _ => None,
    };

    let wave_signals = wf_summary
        .as_ref()
        .map(|s| s.signals.as_slice())
        .unwrap_or(&[]);

    let (hierarchy, schematics) = if let Some(ref ast) = parsed_ast {
        build_schematic_bundle(ast, wave_signals)
    } else {
        (None, BTreeMap::new())
    };

    let relevant_nets = rank_relevant_nets(parsed_ast.as_ref(), wave_signals, args.max_signals);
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

    let total_scopes = schematics.len();
    let (scope_manifest, inlined_schematics) =
        package_scopes_for_output(&args.out, &top_module, schematics)?;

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
        hierarchy,
        scope_manifest,
        schematics: inlined_schematics,
        relevant_nets,
        run_diff,
    };

    if let Some(parent) = args.out.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("Failed creating output dir: {e}"))?;
    }
    let json_text = serde_json::to_string_pretty(&out_payload)
        .map_err(|e| format!("JSON serialize error: {e}"))?;
    fs::write(&args.out, json_text).map_err(|e| format!("Failed writing output: {e}"))?;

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

        let (_hier, scopes) = build_schematic_bundle(&ast, &[]);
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

        // Verify lazy manifest writer compiles and writes manifest + scopes dir when >16 scopes
        let mut many_scopes = BTreeMap::new();
        for k in 0..20 {
            let sid = if k == 0 { "top".to_string() } else { format!("top.sub_{k}") };
            many_scopes.insert(sid, top_sc.clone());
        }
        let (manifest, inlined) = package_scopes_for_output(&out_path, "top", many_scopes).unwrap();
        assert_eq!(manifest.len(), 20);
        assert_eq!(inlined.len(), 16);
        assert!(tmp_dir.join("scopes").join("s_0000.json").exists());

        let _ = fs::remove_dir_all(&tmp_dir);
    }
}
