use crate::relevance::RelevantNet;
use crate::schematic::{SchematicNode, SchematicScope};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs;
use std::path::Path;

#[derive(Deserialize)]
struct PrevManifestStub {
    #[serde(default)]
    rel_path: Option<String>,
}

#[derive(Deserialize)]
struct PrevPinStub {
    name: String,
    direction: String,
}

#[derive(Deserialize)]
struct PrevNodeStub {
    id: String,
    label: String,
    node_type: String,
    #[serde(default)]
    subtitle: String,
    #[serde(default)]
    pins: Vec<PrevPinStub>,
}

#[derive(Deserialize)]
struct PrevEdgeStub {
    net_name: String,
}

#[derive(Deserialize)]
struct PrevScopeStub {
    #[serde(default)]
    nodes: Vec<PrevNodeStub>,
    #[serde(default)]
    edges: Vec<PrevEdgeStub>,
}

#[derive(Deserialize)]
struct PrevAnalysisStub {
    #[serde(default)]
    relevant_nets: Vec<RelevantNet>,
    #[serde(default)]
    total_waveform_signals: usize,
    #[serde(default)]
    scope_manifest: BTreeMap<String, PrevManifestStub>,
    #[serde(default)]
    schematics: BTreeMap<String, PrevScopeStub>,
}

#[derive(Debug, Clone, Serialize, Default)]
pub struct ScopeNetlistDiff {
    pub added_nodes: Vec<String>,
    pub removed_nodes: Vec<String>,
    pub modified_nodes: Vec<String>,
    pub added_nets: Vec<String>,
    pub removed_nets: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct NetlistDiffSummary {
    pub prev_scope_count: usize,
    pub curr_scope_count: usize,
    pub added_scopes: Vec<String>,
    pub removed_scopes: Vec<String>,
    pub added_blocks_count: usize,
    pub removed_blocks_count: usize,
    pub modified_blocks_count: usize,
    pub per_scope: BTreeMap<String, ScopeNetlistDiff>,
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

fn node_sig(label: &str, node_type: &str, subtitle: &str, pin_count: usize) -> String {
    format!("{node_type}|{label}|{subtitle}|{pin_count}")
}

fn curr_node_sig(n: &SchematicNode) -> String {
    node_sig(&n.label, &n.node_type, &n.subtitle, n.pins.len())
}

pub fn compute_netlist_diff(
    prev_path: &Path,
    curr_scopes: &BTreeMap<String, SchematicScope>,
) -> Option<NetlistDiffSummary> {
    let raw = fs::read_to_string(prev_path).ok()?;
    let prev: PrevAnalysisStub = serde_json::from_str(&raw).ok()?;
    let prev_dir = prev_path.parent().unwrap_or_else(|| Path::new("."));

    let mut prev_scopes_map: BTreeMap<String, PrevScopeStub> = BTreeMap::new();
    for (sid, entry) in prev.scope_manifest {
        if let Some(sc) = prev.schematics.get(&sid) {
            prev_scopes_map.insert(
                sid,
                PrevScopeStub {
                    nodes: sc
                        .nodes
                        .iter()
                        .map(|n| PrevNodeStub {
                            id: n.id.clone(),
                            label: n.label.clone(),
                            node_type: n.node_type.clone(),
                            subtitle: n.subtitle.clone(),
                            pins: n
                                .pins
                                .iter()
                                .map(|p| PrevPinStub {
                                    name: p.name.clone(),
                                    direction: p.direction.clone(),
                                })
                                .collect(),
                        })
                        .collect(),
                    edges: sc
                        .edges
                        .iter()
                        .map(|e| PrevEdgeStub {
                            net_name: e.net_name.clone(),
                        })
                        .collect(),
                },
            );
        } else if let Some(ref rel) = entry.rel_path {
            if let Ok(sc_raw) = fs::read_to_string(prev_dir.join(rel)) {
                if let Ok(sc_parsed) = serde_json::from_str::<PrevScopeStub>(&sc_raw) {
                    prev_scopes_map.insert(sid, sc_parsed);
                }
            }
        }
    }
    for (sid, sc) in prev.schematics {
        prev_scopes_map.entry(sid).or_insert(sc);
    }

    let prev_scope_count = prev_scopes_map.len();
    let curr_scope_count = curr_scopes.len();
    if prev_scope_count == 0 && curr_scope_count == 0 {
        return None;
    }

    let mut added_scopes = Vec::new();
    let mut removed_scopes = Vec::new();
    let mut added_blocks_count = 0usize;
    let mut removed_blocks_count = 0usize;
    let mut modified_blocks_count = 0usize;
    let mut per_scope = BTreeMap::new();

    for sid in curr_scopes.keys() {
        if !prev_scopes_map.contains_key(sid) {
            added_scopes.push(sid.clone());
        }
    }
    for sid in prev_scopes_map.keys() {
        if !curr_scopes.contains_key(sid) {
            removed_scopes.push(sid.clone());
        }
    }

    for (sid, csc) in curr_scopes {
        let Some(psc) = prev_scopes_map.get(sid) else {
            let added_ids: Vec<String> = csc.nodes.iter().map(|n| n.id.clone()).collect();
            added_blocks_count += added_ids.len();
            per_scope.insert(
                sid.clone(),
                ScopeNetlistDiff {
                    added_nodes: added_ids,
                    ..ScopeNetlistDiff::default()
                },
            );
            continue;
        };

        let mut prev_by_key: HashMap<String, &PrevNodeStub> = HashMap::new();
        for pn in &psc.nodes {
            let k = if pn.node_type == "port_in" || pn.node_type == "port_out" {
                pn.id.clone()
            } else {
                format!("{}::{}", pn.node_type, pn.label)
            };
            prev_by_key.insert(k, pn);
        }

        let mut curr_keys: HashSet<String> = HashSet::new();
        let mut sdiff = ScopeNetlistDiff::default();

        for cn in &csc.nodes {
            let k = if cn.node_type == "port_in" || cn.node_type == "port_out" {
                cn.id.clone()
            } else {
                format!("{}::{}", cn.node_type, cn.label)
            };
            curr_keys.insert(k.clone());
            match prev_by_key.get(&k) {
                None => {
                    added_blocks_count += 1;
                    sdiff.added_nodes.push(cn.id.clone());
                }
                Some(pn) => {
                    let cs = curr_node_sig(cn);
                    let ps = node_sig(&pn.label, &pn.node_type, &pn.subtitle, pn.pins.len());
                    let mut pin_delta = cs != ps;
                    if !pin_delta {
                        let cp: Vec<(&str, &str)> = cn
                            .pins
                            .iter()
                            .map(|p| (p.name.as_str(), p.direction.as_str()))
                            .collect();
                        let pp: Vec<(&str, &str)> = pn
                            .pins
                            .iter()
                            .map(|p| (p.name.as_str(), p.direction.as_str()))
                            .collect();
                        pin_delta = cp != pp;
                    }
                    if pin_delta {
                        modified_blocks_count += 1;
                        sdiff.modified_nodes.push(cn.id.clone());
                    }
                }
            }
        }

        for (k, pn) in prev_by_key {
            if !curr_keys.contains(&k) {
                removed_blocks_count += 1;
                sdiff.removed_nodes.push(format!("{} ({})", pn.label, pn.node_type));
            }
        }

        let prev_nets: HashSet<&str> = psc.edges.iter().map(|e| e.net_name.as_str()).collect();
        let curr_nets: HashSet<&str> = csc.edges.iter().map(|e| e.net_name.as_str()).collect();
        for &cn in &curr_nets {
            if !prev_nets.contains(cn) {
                sdiff.added_nets.push(cn.to_string());
            }
        }
        for &pn in &prev_nets {
            if !curr_nets.contains(pn) {
                sdiff.removed_nets.push(pn.to_string());
            }
        }

        if !sdiff.added_nodes.is_empty()
            || !sdiff.removed_nodes.is_empty()
            || !sdiff.modified_nodes.is_empty()
            || !sdiff.added_nets.is_empty()
            || !sdiff.removed_nets.is_empty()
        {
            per_scope.insert(sid.clone(), sdiff);
        }
    }

    Some(NetlistDiffSummary {
        prev_scope_count,
        curr_scope_count,
        added_scopes,
        removed_scopes,
        added_blocks_count,
        removed_blocks_count,
        modified_blocks_count,
        per_scope,
    })
}
