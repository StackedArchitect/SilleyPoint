use crate::relevance::RelevantNet;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::Path;

#[derive(Deserialize)]
struct PrevAnalysisStub {
    #[serde(default)]
    relevant_nets: Vec<RelevantNet>,
    #[serde(default)]
    total_waveform_signals: usize,
}

#[derive(Debug, Clone, Serialize)]
pub struct ToggleDelta {
    pub instance_path: String,
    pub prev_toggles: usize,
    pub curr_toggles: usize,
    pub delta: i64,
}

#[derive(Debug, Clone, Serialize)]
pub struct RunDiffSummary {
    pub prev_total_signals: usize,
    pub curr_total_signals: usize,
    pub newly_active: Vec<String>,
    pub newly_dead: Vec<String>,
    pub added_nets: Vec<String>,
    pub removed_nets: Vec<String>,
    pub top_deltas: Vec<ToggleDelta>,
}

pub fn compute_run_diff(prev_path: &Path, curr_nets: &[RelevantNet], curr_total: usize) -> Option<RunDiffSummary> {
    let raw = fs::read_to_string(prev_path).ok()?;
    let prev: PrevAnalysisStub = serde_json::from_str(&raw).ok()?;

    let prev_map: HashMap<&str, &RelevantNet> = prev
        .relevant_nets
        .iter()
        .map(|n| (n.instance_path.as_str(), n))
        .collect();
    let curr_set: HashSet<&str> = curr_nets.iter().map(|n| n.instance_path.as_str()).collect();

    let mut newly_active = Vec::new();
    let mut newly_dead = Vec::new();
    let mut added_nets = Vec::new();
    let mut removed_nets = Vec::new();
    let mut deltas = Vec::new();

    for cn in curr_nets {
        match prev_map.get(cn.instance_path.as_str()) {
            None => added_nets.push(cn.instance_path.clone()),
            Some(pn) => {
                if pn.toggle_count == 0 && cn.toggle_count > 0 {
                    newly_active.push(cn.instance_path.clone());
                } else if pn.toggle_count > 0 && cn.toggle_count == 0 {
                    newly_dead.push(cn.instance_path.clone());
                }
                let diff = cn.toggle_count as i64 - pn.toggle_count as i64;
                if diff != 0 {
                    deltas.push(ToggleDelta {
                        instance_path: cn.instance_path.clone(),
                        prev_toggles: pn.toggle_count,
                        curr_toggles: cn.toggle_count,
                        delta: diff,
                    });
                }
            }
        }
    }

    for pn in &prev.relevant_nets {
        if !curr_set.contains(pn.instance_path.as_str()) {
            removed_nets.push(pn.instance_path.clone());
        }
    }

    deltas.sort_by(|a, b| b.delta.abs().cmp(&a.delta.abs()).then_with(|| a.instance_path.cmp(&b.instance_path)));
    deltas.truncate(20);
    newly_active.truncate(30);
    newly_dead.truncate(30);
    added_nets.truncate(30);
    removed_nets.truncate(30);

    Some(RunDiffSummary {
        prev_total_signals: prev.total_waveform_signals,
        curr_total_signals: curr_total,
        newly_active,
        newly_dead,
        added_nets,
        removed_nets,
        top_deltas: deltas,
    })
}
