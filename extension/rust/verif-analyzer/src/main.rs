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
use schematic::{build_schematic_bundle, HierarchyNode, SchematicScope};
use vaporview_session::build_vaporview_session;
use waveform::analyze_waveform;

#[derive(Parser, Debug)]
#[command(name = "verif-analyzer", about = "Verilator AST + wellen waveform analyzer")]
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
    analyze_ms: f64,
    hierarchy: Option<HierarchyNode>,
    schematics: BTreeMap<String, SchematicScope>,
    relevant_nets: Vec<RelevantNet>,
    run_diff: Option<RunDiffSummary>,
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

    let analyze_ms = t0.elapsed().as_secs_f64() * 1000.0;

    let out_payload = AnalysisOutput {
        top_module,
        mode,
        timescale,
        end_time: wf_summary.as_ref().map(|w| w.end_time).unwrap_or(0),
        total_waveform_signals: total_wf_signals,
        selected_count,
        dead_count,
        analyze_ms,
        hierarchy,
        schematics,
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
        "[ANALYZER] Rust ({}) analyzed {} signals ({} selected) and {} schematic scopes in {:.1} ms",
        out_payload.mode,
        out_payload.total_waveform_signals,
        out_payload.selected_count,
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
}
