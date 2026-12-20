use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::Path;

use crate::schematic::{HierarchyNode, SchematicHazard, SchematicScope};

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct RawLintDiagnostic {
    pub severity: String,
    #[serde(default)]
    pub code: String,
    #[serde(default)]
    pub file_path: String,
    #[serde(default)]
    pub line: u32,
    #[serde(default)]
    pub column: u32,
    #[serde(default)]
    pub message: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct LintIssue {
    pub severity: String,
    pub code: String,
    pub file_path: String,
    pub line: u32,
    pub column: u32,
    pub message: String,
    pub scope_id: String,
}

#[derive(Debug, Clone, Default, Serialize)]
pub struct ModuleLintCounts {
    pub errors: usize,
    pub warnings: usize,
    pub latches: usize,
    pub undriven: usize,
    pub multi_driver: usize,
    pub cdc: usize,
    pub dead_logic: usize,
    pub total: usize,
    pub self_errors: usize,
    pub self_warnings: usize,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub codes: Vec<String>,
}

impl ModuleLintCounts {
    fn recompute_total(&mut self) {
        self.total = self.errors
            + self.warnings
            + self.latches
            + self.undriven
            + self.multi_driver
            + self.cdc
            + self.dead_logic;
    }

    fn merge_child(&mut self, child: &ModuleLintCounts) {
        self.errors += child.errors;
        self.warnings += child.warnings;
        self.latches += child.latches;
        self.undriven += child.undriven;
        self.multi_driver += child.multi_driver;
        self.cdc += child.cdc;
        self.dead_logic += child.dead_logic;
        let mut seen: BTreeSet<String> = self.codes.iter().cloned().collect();
        for c in &child.codes {
            if seen.len() >= 8 {
                break;
            }
            if seen.insert(c.clone()) {
                self.codes.push(c.clone());
            }
        }
        self.recompute_total();
    }
}

#[derive(Debug, Clone, Default, Serialize)]
pub struct LintSummary {
    pub total_errors: usize,
    pub total_warnings: usize,
    pub total_ast_hazards: usize,
    #[serde(default)]
    pub issues: Vec<LintIssue>,
    #[serde(default)]
    pub per_scope: BTreeMap<String, ModuleLintCounts>,
}

fn norm_path(p: &str) -> String {
    p.replace('\\', "/").to_ascii_lowercase()
}

fn file_basename(p: &str) -> String {
    p.rsplit(['/', '\\']).next().unwrap_or(p).to_ascii_lowercase()
}

fn read_raw_lint(lint_path: Option<&Path>) -> Vec<RawLintDiagnostic> {
    let Some(path) = lint_path else {
        return Vec::new();
    };
    if !path.exists() {
        return Vec::new();
    }
    let Ok(raw) = fs::read_to_string(path) else {
        return Vec::new();
    };
    serde_json::from_str::<Vec<RawLintDiagnostic>>(&raw).unwrap_or_default()
}

fn rollup_node(
    hnode: &HierarchyNode,
    per_scope: &mut BTreeMap<String, ModuleLintCounts>,
    visited: &mut BTreeSet<String>,
) -> ModuleLintCounts {
    if !visited.insert(hnode.scope_id.clone()) {
        return per_scope.get(&hnode.scope_id).cloned().unwrap_or_default();
    }
    let mut agg = per_scope.get(&hnode.scope_id).cloned().unwrap_or_default();
    for ch in &hnode.children {
        let child_agg = rollup_node(ch, per_scope, visited);
        agg.merge_child(&child_agg);
    }
    per_scope.insert(hnode.scope_id.clone(), agg.clone());
    agg
}

pub fn apply_lint_and_rollup(
    lint_path: Option<&Path>,
    schematics: &mut BTreeMap<String, SchematicScope>,
    hierarchy: Option<&HierarchyNode>,
) -> LintSummary {
    let raw_issues = read_raw_lint(lint_path);

    // Map normalized file path (and basename fallback) to owning scopes
    let mut scopes_by_path: BTreeMap<String, Vec<String>> = BTreeMap::new();
    let mut scopes_by_base: BTreeMap<String, Vec<String>> = BTreeMap::new();
    for (sid, sc) in schematics.iter() {
        if !sc.file_path.is_empty() {
            scopes_by_path
                .entry(norm_path(&sc.file_path))
                .or_default()
                .push(sid.clone());
            scopes_by_base
                .entry(file_basename(&sc.file_path))
                .or_default()
                .push(sid.clone());
        }
    }

    let mut per_scope: BTreeMap<String, ModuleLintCounts> = BTreeMap::new();
    let mut code_sets: BTreeMap<String, BTreeSet<String>> = BTreeMap::new();
    for sid in schematics.keys() {
        per_scope.entry(sid.clone()).or_default();
    }

    let mut mapped_issues: Vec<LintIssue> = Vec::new();
    let mut total_errors = 0usize;
    let mut total_warnings = 0usize;

    for raw in raw_issues {
        let is_err = raw.severity.eq_ignore_ascii_case("error");
        if is_err {
            total_errors += 1;
        } else {
            total_warnings += 1;
        }
        let code = if raw.code.is_empty() {
            if is_err {
                "ERROR".to_string()
            } else {
                "WARN".to_string()
            }
        } else {
            raw.code.clone()
        };

        let target_sids = scopes_by_path
            .get(&norm_path(&raw.file_path))
            .or_else(|| scopes_by_base.get(&file_basename(&raw.file_path)))
            .cloned()
            .unwrap_or_default();

        let primary_scope = target_sids.first().cloned().unwrap_or_default();
        if mapped_issues.len() < 400 {
            mapped_issues.push(LintIssue {
                severity: if is_err {
                    "error".to_string()
                } else {
                    "warning".to_string()
                },
                code: code.clone(),
                file_path: raw.file_path.clone(),
                line: raw.line,
                column: raw.column,
                message: raw.message.clone(),
                scope_id: primary_scope,
            });
        }

        for sid in target_sids {
            let entry = per_scope.entry(sid.clone()).or_default();
            if is_err {
                entry.errors += 1;
                entry.self_errors += 1;
            } else {
                entry.warnings += 1;
                entry.self_warnings += 1;
            }
            code_sets.entry(sid.clone()).or_default().insert(code.clone());

            if let Some(sc) = schematics.get_mut(&sid) {
                let mut best_idx: Option<usize> = None;
                let mut best_dist = u32::MAX;
                for (i, n) in sc.nodes.iter().enumerate() {
                    if matches!(n.node_type.as_str(), "port_in" | "port_out") {
                        continue;
                    }
                    if n.line > 0 && raw.line >= n.line && raw.line - n.line < best_dist {
                        best_dist = raw.line - n.line;
                        best_idx = Some(i);
                    }
                }
                if best_idx.is_none() {
                    best_idx = sc
                        .nodes
                        .iter()
                        .position(|n| !matches!(n.node_type.as_str(), "port_in" | "port_out"))
                        .or_else(|| if sc.nodes.is_empty() { None } else { Some(0) });
                }
                if let Some(idx) = best_idx {
                    let msg = format!("[{code}] {}", raw.message);
                    let node = &mut sc.nodes[idx];
                    let dup = node
                        .hazards
                        .iter()
                        .any(|h| h.kind == "lint" && h.line == raw.line && h.message == msg);
                    if !dup && node.hazards.len() < 24 {
                        node.hazards.push(SchematicHazard {
                            kind: "lint".to_string(),
                            message: msg,
                            file_path: raw.file_path.clone(),
                            line: raw.line,
                        });
                    }
                }
            }
        }
    }

    // Fold AST hazards (latch, undriven, multi_driver, cdc, dead_logic) from every scope
    let mut total_ast_hazards = 0usize;
    for (sid, sc) in schematics.iter() {
        let entry = per_scope.entry(sid.clone()).or_default();
        for n in &sc.nodes {
            for h in &n.hazards {
                match h.kind.as_str() {
                    "latch" => {
                        entry.latches += 1;
                        total_ast_hazards += 1;
                    }
                    "undriven" => {
                        entry.undriven += 1;
                        total_ast_hazards += 1;
                    }
                    "multi_driver" => {
                        entry.multi_driver += 1;
                        total_ast_hazards += 1;
                    }
                    "cdc" => {
                        entry.cdc += 1;
                        total_ast_hazards += 1;
                    }
                    "dead_logic" => {
                        entry.dead_logic += 1;
                        total_ast_hazards += 1;
                    }
                    _ => {}
                }
            }
        }
        if let Some(cset) = code_sets.get(sid) {
            entry.codes = cset.iter().take(8).cloned().collect();
        }
        entry.recompute_total();
    }

    if let Some(root) = hierarchy {
        let mut visited = BTreeSet::new();
        rollup_node(root, &mut per_scope, &mut visited);
    }

    // Attach rolled-up lint_counts onto each scope AND its submodule instance blocks
    let snapshot = per_scope.clone();
    for (sid, sc) in schematics.iter_mut() {
        sc.lint_counts = snapshot.get(sid).cloned();
        for n in &mut sc.nodes {
            if n.node_type == "submodule" {
                if let Some(ref target) = n.target_scope_id {
                    n.lint_counts = snapshot.get(target).cloned();
                }
            }
        }
        for n in &mut sc.structural_nodes {
            if n.node_type == "submodule" {
                if let Some(ref target) = n.target_scope_id {
                    n.lint_counts = snapshot.get(target).cloned();
                }
            }
        }
    }

    LintSummary {
        total_errors,
        total_warnings,
        total_ast_hazards,
        issues: mapped_issues,
        per_scope,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rolls_up_submodule_counts_and_codes() {
        let mut child = ModuleLintCounts {
            warnings: 2,
            latches: 1,
            codes: vec!["WIDTH".to_string()],
            ..Default::default()
        };
        child.recompute_total();
        let mut parent = ModuleLintCounts {
            errors: 1,
            codes: vec!["LATCH".to_string()],
            ..Default::default()
        };
        parent.merge_child(&child);
        assert_eq!(parent.errors, 1);
        assert_eq!(parent.warnings, 2);
        assert_eq!(parent.latches, 1);
        assert_eq!(parent.total, 4);
        assert!(parent.codes.contains(&"WIDTH".to_string()));
    }
}
