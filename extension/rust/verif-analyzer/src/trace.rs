use crate::relevance::RelevantNet;
use crate::schematic::{HierarchyNode, SchematicNode, SchematicScope};
use serde::Serialize;
use std::collections::{BTreeMap, HashMap, HashSet, VecDeque};

#[derive(Debug, Clone, Serialize)]
pub struct TraceHop {
    pub scope_id: String,
    pub node_id: String,
    pub node_label: String,
    pub pin_name: String,
    pub net_name: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub file_path: String,
    #[serde(default)]
    pub line: u32,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub is_cdc: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct CrossHierTrace {
    pub instance_path: String,
    pub net_name: String,
    pub upstream: Vec<TraceHop>,
    pub downstream: Vec<TraceHop>,
}

fn find_port_line(node: Option<&SchematicNode>, pin_name: &str) -> (String, u32) {
    if let Some(n) = node {
        if let Some(p) = n.pins.iter().find(|p| p.name == pin_name || p.port_id == pin_name) {
            return (
                if !p.file_path.is_empty() { p.file_path.clone() } else { n.file_path.clone() },
                if p.line > 0 { p.line } else { n.line },
            );
        }
        return (n.file_path.clone(), n.line);
    }
    (String::new(), 0)
}

fn clean_pin_suffix(port_id: &str) -> &str {
    port_id
        .strip_prefix("pin_in_")
        .or_else(|| port_id.strip_prefix("pin_out_"))
        .or_else(|| port_id.strip_prefix("in_"))
        .or_else(|| port_id.strip_prefix("out_"))
        .unwrap_or(port_id)
}

/// Builds bounded upstream-driver and downstream-load cross-hierarchy trace chains across all scopes.
pub fn build_cross_hier_traces(
    scopes: &BTreeMap<String, SchematicScope>,
    hierarchy: Option<&HierarchyNode>,
    relevant_nets: &[RelevantNet],
) -> BTreeMap<String, CrossHierTrace> {
    let mut parent_of_scope: HashMap<&str, (&str, String)> = HashMap::new();
    if let Some(root) = hierarchy {
        fn walk<'a>(
            node: &'a HierarchyNode,
            scopes: &BTreeMap<String, SchematicScope>,
            out: &mut HashMap<&'a str, (&'a str, String)>,
        ) {
            for ch in &node.children {
                if let Some(psc) = scopes.get(node.scope_id.as_str()) {
                    if let Some(cell_n) = psc
                        .nodes
                        .iter()
                        .find(|n| n.target_scope_id.as_deref() == Some(ch.scope_id.as_str()))
                    {
                        out.insert(ch.scope_id.as_str(), (node.scope_id.as_str(), cell_n.id.clone()));
                    }
                }
                walk(ch, scopes, out);
            }
        }
        walk(root, scopes, &mut parent_of_scope);
    }

    struct ScopeIndex<'a> {
        nodes_by_id: HashMap<&'a str, &'a SchematicNode>,
        in_edges_by_target: HashMap<(&'a str, &'a str), Vec<&'a crate::schematic::SchematicEdge>>,
        in_edges_by_node: HashMap<&'a str, Vec<&'a crate::schematic::SchematicEdge>>,
        out_edges_by_source: HashMap<(&'a str, &'a str), Vec<&'a crate::schematic::SchematicEdge>>,
        out_edges_by_node: HashMap<&'a str, Vec<&'a crate::schematic::SchematicEdge>>,
    }

    let mut idx_map: HashMap<&str, ScopeIndex> = HashMap::new();
    for (sid, sc) in scopes {
        let mut nodes_by_id = HashMap::new();
        for n in &sc.nodes {
            nodes_by_id.insert(n.id.as_str(), n);
        }
        let mut in_edges_by_target: HashMap<(&str, &str), Vec<_>> = HashMap::new();
        let mut in_edges_by_node: HashMap<&str, Vec<_>> = HashMap::new();
        let mut out_edges_by_source: HashMap<(&str, &str), Vec<_>> = HashMap::new();
        let mut out_edges_by_node: HashMap<&str, Vec<_>> = HashMap::new();
        for e in &sc.edges {
            in_edges_by_target
                .entry((e.target_node.as_str(), e.target_port.as_str()))
                .or_default()
                .push(e);
            in_edges_by_node.entry(e.target_node.as_str()).or_default().push(e);
            out_edges_by_source
                .entry((e.source_node.as_str(), e.source_port.as_str()))
                .or_default()
                .push(e);
            out_edges_by_node.entry(e.source_node.as_str()).or_default().push(e);
        }
        idx_map.insert(
            sid.as_str(),
            ScopeIndex {
                nodes_by_id,
                in_edges_by_target,
                in_edges_by_node,
                out_edges_by_source,
                out_edges_by_node,
            },
        );
    }

    let mut seed_edges: BTreeMap<String, (&str, &crate::schematic::SchematicEdge)> = BTreeMap::new();
    let priority_paths: HashSet<&str> = relevant_nets.iter().map(|n| n.instance_path.as_str()).collect();

    for (sid, sc) in scopes {
        for e in &sc.edges {
            if e.instance_path.is_empty() || e.kind == "clock" || e.kind == "reset" {
                continue;
            }
            let is_boundary = e.source_node == "__inputs__"
                || e.target_node == "__outputs__"
                || idx_map
                    .get(sid.as_str())
                    .and_then(|sidx| sidx.nodes_by_id.get(e.source_node.as_str()))
                    .map(|n| n.node_type == "submodule")
                    .unwrap_or(false)
                || idx_map
                    .get(sid.as_str())
                    .and_then(|sidx| sidx.nodes_by_id.get(e.target_node.as_str()))
                    .map(|n| n.node_type == "submodule")
                    .unwrap_or(false);
            if e.is_cdc || priority_paths.contains(e.instance_path.as_str()) || is_boundary {
                seed_edges.entry(e.instance_path.clone()).or_insert((sid.as_str(), e));
            }
        }
    }

    let mut out = BTreeMap::new();
    const MAX_TRACES: usize = 600;
    const MAX_HOPS: usize = 6;

    for (ip, (start_sid, seed_e)) in seed_edges.into_iter() {
        if out.len() >= MAX_TRACES {
            break;
        }
        // 1. Walk upstream toward true logic/port driver
        let mut upstream_rev: Vec<TraceHop> = Vec::new();
        let mut up_visited: HashSet<(String, String, String)> = HashSet::new();
        let mut cur_sid = start_sid;
        let mut cur_node = seed_e.source_node.as_str();
        let mut cur_port = seed_e.source_port.as_str();
        let mut cur_net = seed_e.net_name.as_str();
        let mut cur_cdc = seed_e.is_cdc;

        for _ in 0..MAX_HOPS {
            if !up_visited.insert((cur_sid.to_string(), cur_node.to_string(), cur_port.to_string())) {
                break;
            }
            let Some(sidx) = idx_map.get(cur_sid) else { break };
            let nref = sidx.nodes_by_id.get(cur_node).copied();
            let pin_clean = clean_pin_suffix(cur_port);
            let (fp, ln) = find_port_line(nref, pin_clean);
            upstream_rev.push(TraceHop {
                scope_id: cur_sid.to_string(),
                node_id: cur_node.to_string(),
                node_label: nref.map(|n| n.label.clone()).unwrap_or_else(|| cur_node.to_string()),
                pin_name: pin_clean.to_string(),
                net_name: cur_net.to_string(),
                file_path: fp,
                line: ln,
                is_cdc: cur_cdc,
            });

            if cur_node == "__inputs__" {
                if let Some(&(psid, ref p_cell_id)) = parent_of_scope.get(cur_sid) {
                    if let Some(pidx) = idx_map.get(psid) {
                        let parent_port = format!("in_{pin_clean}");
                        if let Some(pe) = pidx
                            .in_edges_by_target
                            .get(&(p_cell_id.as_str(), parent_port.as_str()))
                            .and_then(|v| v.first())
                        {
                            cur_sid = psid;
                            cur_node = pe.source_node.as_str();
                            cur_port = pe.source_port.as_str();
                            cur_net = pe.net_name.as_str();
                            cur_cdc = pe.is_cdc;
                            continue;
                        }
                    }
                }
                break;
            }

            if let Some(target_child_sid) = nref.and_then(|n| n.target_scope_id.as_deref()) {
                if let Some(cidx) = idx_map.get(target_child_sid) {
                    let child_port = format!("pin_out_{pin_clean}");
                    if let Some(ce) = cidx
                        .in_edges_by_target
                        .get(&("__outputs__", child_port.as_str()))
                        .and_then(|v| v.first())
                    {
                        cur_sid = target_child_sid;
                        cur_node = ce.source_node.as_str();
                        cur_port = ce.source_port.as_str();
                        cur_net = ce.net_name.as_str();
                        cur_cdc = ce.is_cdc;
                        continue;
                    }
                }
            }

            if let Some(prev_e) = sidx
                .in_edges_by_node
                .get(cur_node)
                .and_then(|v| v.iter().find(|e| e.kind != "clock" && e.kind != "reset"))
            {
                cur_node = prev_e.source_node.as_str();
                cur_port = prev_e.source_port.as_str();
                cur_net = prev_e.net_name.as_str();
                cur_cdc = prev_e.is_cdc;
                continue;
            }
            break;
        }
        upstream_rev.reverse();

        // 2. Walk downstream BFS across module & port boundaries
        let mut downstream: Vec<TraceHop> = Vec::new();
        let mut down_visited: HashSet<(String, String, String)> = HashSet::new();
        let mut dq: VecDeque<(&str, &str, &str, &str, bool, usize)> = VecDeque::new();
        dq.push_back((
            start_sid,
            seed_e.target_node.as_str(),
            seed_e.target_port.as_str(),
            seed_e.net_name.as_str(),
            seed_e.is_cdc,
            0,
        ));

        while let Some((sid, nid, pid, nname, is_cdc, depth)) = dq.pop_front() {
            if depth >= MAX_HOPS || downstream.len() >= 12 {
                break;
            }
            if !down_visited.insert((sid.to_string(), nid.to_string(), pid.to_string())) {
                continue;
            }
            let Some(sidx) = idx_map.get(sid) else { continue };
            let nref = sidx.nodes_by_id.get(nid).copied();
            let pin_clean = clean_pin_suffix(pid);
            let (fp, ln) = find_port_line(nref, pin_clean);
            downstream.push(TraceHop {
                scope_id: sid.to_string(),
                node_id: nid.to_string(),
                node_label: nref.map(|n| n.label.clone()).unwrap_or_else(|| nid.to_string()),
                pin_name: pin_clean.to_string(),
                net_name: nname.to_string(),
                file_path: fp,
                line: ln,
                is_cdc,
            });

            if nid == "__outputs__" {
                if let Some(&(psid, ref p_cell_id)) = parent_of_scope.get(sid) {
                    if let Some(pidx) = idx_map.get(psid) {
                        let parent_out_port = format!("out_{pin_clean}");
                        if let Some(list) = pidx.out_edges_by_source.get(&(p_cell_id.as_str(), parent_out_port.as_str())) {
                            for pe in list.iter().take(4) {
                                dq.push_back((psid, pe.target_node.as_str(), pe.target_port.as_str(), pe.net_name.as_str(), pe.is_cdc, depth + 1));
                            }
                        }
                    }
                }
                continue;
            }

            if let Some(target_child_sid) = nref.and_then(|n| n.target_scope_id.as_deref()) {
                if let Some(cidx) = idx_map.get(target_child_sid) {
                    let child_in_port = format!("pin_in_{pin_clean}");
                    if let Some(list) = cidx.out_edges_by_source.get(&("__inputs__", child_in_port.as_str())) {
                        for ce in list.iter().take(4) {
                            dq.push_back((target_child_sid, ce.target_node.as_str(), ce.target_port.as_str(), ce.net_name.as_str(), ce.is_cdc, depth + 1));
                        }
                    }
                }
                continue;
            }

            if let Some(nexts) = sidx.out_edges_by_node.get(nid) {
                for ne in nexts.iter().take(3) {
                    if ne.kind != "clock" && ne.kind != "reset" {
                        dq.push_back((sid, ne.target_node.as_str(), ne.target_port.as_str(), ne.net_name.as_str(), ne.is_cdc, depth + 1));
                    }
                }
            }
        }

        let crosses_scope = upstream_rev.iter().any(|h| h.scope_id != start_sid)
            || downstream.iter().any(|h| h.scope_id != start_sid);
        let has_cdc = seed_e.is_cdc
            || upstream_rev.iter().any(|h| h.is_cdc)
            || downstream.iter().any(|h| h.is_cdc);
        if !crosses_scope && !has_cdc && upstream_rev.len() + downstream.len() < 3 {
            continue;
        }

        out.insert(
            ip.clone(),
            CrossHierTrace {
                instance_path: ip,
                net_name: seed_e.net_name.clone(),
                upstream: upstream_rev,
                downstream,
            },
        );
    }

    out
}
