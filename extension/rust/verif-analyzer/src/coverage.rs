use serde::Serialize;
use std::collections::{BTreeMap, HashMap};
use std::fs;
use std::path::Path;

#[derive(Debug, Clone, Serialize)]
pub struct UserCoverPoint {
    pub name: String,
    pub file_path: String,
    pub line: u32,
    pub hits: u64,
    pub kind: String, // "cover_property" | "covergroup"
}

#[derive(Debug, Clone, Serialize)]
pub struct FileCoverageInfo {
    pub file_path: String,
    pub line_hits: Vec<u32>,
    pub line_misses: Vec<u32>,
    pub user_hits: Vec<u32>,
    pub user_misses: Vec<u32>,
    pub line_pct: f64,
    pub toggle_covered: usize,
    pub toggle_total: usize,
    pub toggle_pct: f64,
    pub branch_covered: usize,
    pub branch_total: usize,
}

#[derive(Debug, Clone, Serialize)]
pub struct ModuleCoverageInfo {
    pub module_name: String,
    pub line_covered: usize,
    pub line_total: usize,
    pub line_pct: f64,
    pub toggle_covered: usize,
    pub toggle_total: usize,
    pub toggle_pct: f64,
}

#[derive(Debug, Clone, Serialize)]
pub struct CoverageReport {
    pub line_pct: f64,
    pub line_covered: usize,
    pub line_total: usize,
    pub toggle_pct: f64,
    pub toggle_covered: usize,
    pub toggle_total: usize,
    pub branch_pct: f64,
    pub branch_covered: usize,
    pub branch_total: usize,
    pub user_pct: f64,
    pub user_covered: usize,
    pub user_total: usize,
    pub user_points: Vec<UserCoverPoint>,
    pub files: Vec<FileCoverageInfo>,
    pub modules: Vec<ModuleCoverageInfo>,
}

#[derive(Default, Clone)]
struct CovCounters {
    line_cov: usize,
    line_tot: usize,
    tog_cov: usize,
    tog_tot: usize,
    br_cov: usize,
    br_tot: usize,
    user_cov: usize,
    user_tot: usize,
}

#[derive(Default)]
struct FileCovAcc {
    lines: BTreeMap<u32, u64>,
    user_lines: BTreeMap<u32, u64>,
    tog_cov: usize,
    tog_tot: usize,
    br_cov: usize,
    br_tot: usize,
}

pub struct ParsedCoverage {
    pub report: CoverageReport,
    by_scope: HashMap<String, CovCounters>,
    by_module: HashMap<String, CovCounters>,
    by_file_line: HashMap<String, BTreeMap<u32, u64>>,
    basename_to_full: HashMap<String, String>,
}

fn calc_pct(covered: usize, total: usize) -> f64 {
    if total == 0 {
        0.0
    } else {
        ((covered as f64 / total as f64) * 1000.0).round() / 10.0
    }
}

fn expand_line_spans(span_str: &str, primary_line: u32) -> Vec<u32> {
    let mut out = Vec::new();
    if primary_line > 0 {
        out.push(primary_line);
    }
    if span_str.trim().is_empty() {
        return out;
    }
    for part in span_str.split(',') {
        let p = part.trim();
        if let Some((a_s, b_s)) = p.split_once('-') {
            if let (Ok(a), Ok(b)) = (a_s.trim().parse::<u32>(), b_s.trim().parse::<u32>()) {
                if a > 0 && b >= a && (b - a) <= 24 {
                    for ln in a..=b {
                        if !out.contains(&ln) {
                            out.push(ln);
                        }
                    }
                }
            }
        } else if let Ok(ln) = p.parse::<u32>() {
            if ln > 0 && !out.contains(&ln) {
                out.push(ln);
            }
        }
    }
    out
}

fn parse_cov_fields(payload: &str) -> HashMap<String, String> {
    let mut map = HashMap::new();
    if payload.contains('\x01') || payload.contains('\x02') {
        for seg in payload.split('\x01') {
            let trimmed = seg.trim();
            if trimmed.is_empty() {
                continue;
            }
            if let Some((k, v)) = trimmed.split_once('\x02') {
                map.insert(k.trim().to_string(), v.trim().to_string());
            } else if let Some((k, v)) = trimmed.split_once(char::is_whitespace) {
                map.insert(k.trim().to_string(), v.trim().to_string());
            }
        }
        return map;
    }

    let known_keys = ["f", "l", "n", "t", "page", "o", "h", "S", "u", "v", "c"];
    let tokens: Vec<&str> = payload.split_whitespace().collect();
    let mut i = 0usize;
    while i < tokens.len() {
        let tok = tokens[i];
        if known_keys.contains(&tok) && i + 1 < tokens.len() {
            if tok == "o" || tok == "h" || tok == "f" {
                let mut parts = vec![tokens[i + 1]];
                let mut j = i + 2;
                while j < tokens.len() && !known_keys.contains(&tokens[j]) {
                    parts.push(tokens[j]);
                    j += 1;
                }
                map.insert(tok.to_string(), parts.join(" "));
                i = j;
                continue;
            }
            map.insert(tok.to_string(), tokens[i + 1].to_string());
            i += 2;
        } else {
            i += 1;
        }
    }
    map
}

fn normalize_cov_file(
    raw_file: &str,
    known_files: &HashMap<String, String>,
    basename_map: &HashMap<String, String>,
) -> String {
    if raw_file.is_empty() {
        return String::new();
    }
    if known_files.contains_key(raw_file) {
        return raw_file.to_string();
    }
    let clean = raw_file.trim();
    if let Some(full) = basename_map.get(clean) {
        return full.clone();
    }
    if let Some(base) = Path::new(clean).file_name().and_then(|s| s.to_str()) {
        if let Some(full) = basename_map.get(base) {
            return full.clone();
        }
    }
    clean.to_string()
}

pub fn parse_coverage_file(
    cov_path: &Path,
    meta_files: &HashMap<String, String>,
) -> Result<ParsedCoverage, String> {
    let content = fs::read_to_string(cov_path)
        .map_err(|e| format!("Failed reading coverage file {}: {e}", cov_path.display()))?;

    let mut exact_known = HashMap::new();
    let mut basename_to_full = HashMap::new();
    for full in meta_files.values() {
        if full.starts_with('<') || full.is_empty() {
            continue;
        }
        exact_known.insert(full.clone(), full.clone());
        if let Some(base) = Path::new(full).file_name().and_then(|s| s.to_str()) {
            basename_to_full
                .entry(base.to_string())
                .or_insert_with(|| full.clone());
        }
    }

    let mut files_acc: BTreeMap<String, FileCovAcc> = BTreeMap::new();
    let mut mods_acc: HashMap<String, CovCounters> = HashMap::new();
    let mut scope_acc: HashMap<String, CovCounters> = HashMap::new();
    let mut by_file_line: HashMap<String, BTreeMap<u32, u64>> = HashMap::new();

    let mut tot = CovCounters::default();
    let mut user_points: Vec<UserCoverPoint> = Vec::new();

    for raw_line in content.lines() {
        let trimmed = raw_line.trim();
        if !trimmed.starts_with("C ") && !trimmed.starts_with("C\t") {
            continue;
        }
        let Some(first_q) = trimmed.find('\'') else {
            continue;
        };
        let Some(last_q) = trimmed.rfind('\'') else {
            continue;
        };
        if last_q <= first_q {
            continue;
        }
        let payload = &trimmed[first_q + 1..last_q];
        let count_str = trimmed[last_q + 1..].trim();
        let hits: u64 = count_str.parse().unwrap_or(0);
        let covered = hits > 0;

        let fields = parse_cov_fields(payload);
        let page_full = fields.get("page").map(|s| s.trim()).unwrap_or("");
        let explicit_t = fields.get("t").map(|s| s.trim()).unwrap_or("");
        let cov_type = if !explicit_t.is_empty() {
            explicit_t
        } else if page_full.starts_with("v_line/") {
            "line"
        } else if page_full.starts_with("v_toggle/") {
            "toggle"
        } else if page_full.starts_with("v_branch/") {
            "branch"
        } else if page_full.starts_with("v_user/") {
            "user"
        } else {
            ""
        };
        if cov_type.is_empty() {
            continue;
        }
        let raw_file = fields.get("f").map(|s| s.as_str()).unwrap_or("");
        let resolved_file = normalize_cov_file(raw_file, &exact_known, &basename_to_full);
        let line_num: u32 = fields
            .get("l")
            .and_then(|s| s.parse().ok())
            .unwrap_or(0);

        let page_mod = page_full
            .split('/')
            .nth(1)
            .unwrap_or("")
            .trim()
            .to_string();
        let hier_raw = fields.get("h").map(|s| s.trim()).unwrap_or("");
        let clean_h = hier_raw.trim_start_matches('.');
        let norm_hier = clean_h.strip_prefix("TOP.").unwrap_or(clean_h).to_string();

        let update_cnt = |c: &mut CovCounters| match cov_type {
            "line" | "block" | "case" => {
                c.line_tot += 1;
                if covered {
                    c.line_cov += 1;
                }
            }
            "toggle" => {
                c.tog_tot += 1;
                if covered {
                    c.tog_cov += 1;
                }
            }
            "branch" => {
                c.br_tot += 1;
                if covered {
                    c.br_cov += 1;
                }
            }
            "user" => {
                c.user_tot += 1;
                if covered {
                    c.user_cov += 1;
                }
            }
            _ => {}
        };

        update_cnt(&mut tot);
        if !page_mod.is_empty() {
            update_cnt(mods_acc.entry(page_mod).or_default());
        }
        if !norm_hier.is_empty() {
            update_cnt(scope_acc.entry(norm_hier.clone()).or_default());
        }

        if cov_type == "user" {
            let obj_comment = fields.get("o").map(|s| s.trim()).unwrap_or("");
            let is_cg = page_full.to_ascii_lowercase().contains("covergroup")
                || obj_comment.contains("::")
                || obj_comment.to_ascii_lowercase().contains("covergroup");
            let label = if !obj_comment.is_empty() {
                obj_comment.to_string()
            } else if !norm_hier.is_empty() {
                format!("{norm_hier}:L{line_num}")
            } else {
                format!("cover@L{line_num}")
            };
            user_points.push(UserCoverPoint {
                name: label,
                file_path: resolved_file.clone(),
                line: line_num,
                hits,
                kind: if is_cg { "covergroup" } else { "cover_property" }.to_string(),
            });
        }

        if !resolved_file.is_empty() {
            let fa = files_acc.entry(resolved_file.clone()).or_default();
            match cov_type {
                "line" | "block" | "case" => {
                    let s_field = fields.get("S").map(|s| s.as_str()).unwrap_or("");
                    for ln in expand_line_spans(s_field, line_num) {
                        let entry = fa.lines.entry(ln).or_insert(0);
                        *entry = (*entry).max(hits);
                        let fl = by_file_line.entry(resolved_file.clone()).or_default();
                        let le = fl.entry(ln).or_insert(0);
                        *le = (*le).max(hits);
                    }
                }
                "user" => {
                    if line_num > 0 {
                        let entry = fa.user_lines.entry(line_num).or_insert(0);
                        *entry = (*entry).max(hits);
                    }
                }
                "toggle" => {
                    fa.tog_tot += 1;
                    if covered {
                        fa.tog_cov += 1;
                    }
                }
                "branch" => {
                    fa.br_tot += 1;
                    if covered {
                        fa.br_cov += 1;
                    }
                }
                _ => {}
            }
        }
    }

    // Recalculate global/file line totals based on distinct (file, line) points too when page totals differ,
    // keeping Verilator point counts consistent.
    let files: Vec<FileCoverageInfo> = files_acc
        .into_iter()
        .map(|(fp, acc)| {
            let mut hits = Vec::new();
            let mut misses = Vec::new();
            for (ln, cnt) in &acc.lines {
                if *cnt > 0 {
                    hits.push(*ln);
                } else {
                    misses.push(*ln);
                }
            }
            let mut user_hits = Vec::new();
            let mut user_misses = Vec::new();
            for (ln, cnt) in &acc.user_lines {
                if *cnt > 0 {
                    user_hits.push(*ln);
                } else {
                    user_misses.push(*ln);
                }
            }
            let lt = hits.len() + misses.len();
            FileCoverageInfo {
                file_path: fp,
                line_pct: calc_pct(hits.len(), lt),
                line_hits: hits,
                line_misses: misses,
                user_hits,
                user_misses,
                toggle_covered: acc.tog_cov,
                toggle_total: acc.tog_tot,
                toggle_pct: calc_pct(acc.tog_cov, acc.tog_tot),
                branch_covered: acc.br_cov,
                branch_total: acc.br_tot,
            }
        })
        .collect();

    let mut merged_user: HashMap<(String, String, u32, String), UserCoverPoint> = HashMap::new();
    for pt in user_points {
        let key = (pt.name.clone(), pt.file_path.clone(), pt.line, pt.kind.clone());
        let entry = merged_user.entry(key).or_insert_with(|| UserCoverPoint {
            name: pt.name,
            file_path: pt.file_path,
            line: pt.line,
            hits: 0,
            kind: pt.kind,
        });
        entry.hits = entry.hits.saturating_add(pt.hits);
    }
    let mut user_points: Vec<UserCoverPoint> = merged_user.into_values().collect();
    let dedup_user_tot = user_points.len();
    let dedup_user_cov = user_points.iter().filter(|p| p.hits > 0).count();

    user_points.sort_by(|a, b| {
        (a.hits > 0)
            .cmp(&(b.hits > 0))
            .then_with(|| a.file_path.cmp(&b.file_path))
            .then_with(|| a.line.cmp(&b.line))
            .then_with(|| a.name.cmp(&b.name))
    });
    user_points.truncate(400);

    let mut modules: Vec<ModuleCoverageInfo> = mods_acc
        .iter()
        .map(|(m, c)| ModuleCoverageInfo {
            module_name: m.clone(),
            line_covered: c.line_cov,
            line_total: c.line_tot,
            line_pct: calc_pct(c.line_cov, c.line_tot),
            toggle_covered: c.tog_cov,
            toggle_total: c.tog_tot,
            toggle_pct: calc_pct(c.tog_cov, c.tog_tot),
        })
        .collect();
    modules.sort_by(|a, b| a.line_pct.partial_cmp(&b.line_pct).unwrap_or(std::cmp::Ordering::Equal));

    let final_user_tot = if dedup_user_tot > 0 { dedup_user_tot } else { tot.user_tot };
    let final_user_cov = if dedup_user_tot > 0 { dedup_user_cov } else { tot.user_cov };

    let report = CoverageReport {
        line_pct: calc_pct(tot.line_cov, tot.line_tot),
        line_covered: tot.line_cov,
        line_total: tot.line_tot,
        toggle_pct: calc_pct(tot.tog_cov, tot.tog_tot),
        toggle_covered: tot.tog_cov,
        toggle_total: tot.tog_tot,
        branch_pct: calc_pct(tot.br_cov, tot.br_tot),
        branch_covered: tot.br_cov,
        branch_total: tot.br_tot,
        user_pct: calc_pct(final_user_cov, final_user_tot),
        user_covered: final_user_cov,
        user_total: final_user_tot,
        user_points,
        files,
        modules,
    };

    Ok(ParsedCoverage {
        report,
        by_scope: scope_acc,
        by_module: mods_acc,
        by_file_line,
        basename_to_full,
    })
}

impl ParsedCoverage {
    pub fn scope_metrics(&self, scope_id: &str, module_name: &str) -> (Option<f64>, Option<f64>) {
        let trim_sid = scope_id.trim_start_matches('.');
        let norm_sid = trim_sid.strip_prefix("TOP.").unwrap_or(trim_sid);
        let stats = self
            .by_scope
            .get(norm_sid)
            .or_else(|| {
                // Match Verilator 5.020 wildcard hierarchy entries like gen_lane[*].u_cnt
                let wildcard: String = norm_sid
                    .split('[')
                    .enumerate()
                    .map(|(i, part)| {
                        if i == 0 {
                            part.to_string()
                        } else if let Some(rest) = part.split_once(']') {
                            format!("[*]{}", rest.1)
                        } else {
                            part.to_string()
                        }
                    })
                    .collect();
                self.by_scope.get(&wildcard)
            })
            .or_else(|| self.by_module.get(module_name));
        match stats {
            Some(c) => (
                if c.line_tot > 0 { Some(calc_pct(c.line_cov, c.line_tot)) } else { None },
                if c.tog_tot > 0 { Some(calc_pct(c.tog_cov, c.tog_tot)) } else { None },
            ),
            None => (None, None),
        }
    }

    pub fn block_line_coverage(&self, file_path: &str, line: u32, max_span: u32) -> Option<(usize, usize, f64)> {
        if file_path.is_empty() || line == 0 {
            return None;
        }
        let map = self.by_file_line.get(file_path).or_else(|| {
            Path::new(file_path)
                .file_name()
                .and_then(|s| s.to_str())
                .and_then(|b| self.basename_to_full.get(b))
                .and_then(|full| self.by_file_line.get(full))
        })?;
        let mut hits = 0usize;
        let mut tot = 0usize;
        for (&ln, &cnt) in map.range(line..=line.saturating_add(max_span)) {
            let _ = ln;
            tot += 1;
            if cnt > 0 {
                hits += 1;
            }
        }
        if tot == 0 {
            if let Some(&cnt) = map.get(&line) {
                return Some((if cnt > 0 { 1 } else { 0 }, 1, if cnt > 0 { 100.0 } else { 0.0 }));
            }
            return None;
        }
        Some((hits, tot, calc_pct(hits, tot)))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    #[test]
    fn test_parse_verilator_coverage_dat() {
        let stamp = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
        let tmp = std::env::temp_dir().join(format!("sp_cov_test_{stamp}.dat"));
        let sample = "\
# SystemC::Coverage-3
C '\x01f\x02dut.sv\x01l\x021\x01t\x02toggle\x01page\x02v_toggle/fsm_dut\x01o\x02clk:0->1\x01h\x02tb.u_dut' 4
C '\x01f\x02dut.sv\x01l\x021\x01t\x02toggle\x01page\x02v_toggle/fsm_dut\x01o\x02clk:1->0\x01h\x02tb.u_dut' 0
C '\x01f\x02dut.sv\x01l\x0210\x01t\x02line\x01page\x02v_line/fsm_dut\x01o\x02case\x01h\x02tb.u_dut' 1
C '\x01f\x02dut.sv\x01l\x0214\x01t\x02line\x01page\x02v_line/fsm_dut\x01o\x02case\x01h\x02tb.u_dut' 0
";
        fs::write(&tmp, sample).unwrap();
        let mut meta = HashMap::new();
        meta.insert("f1".to_string(), "/proj/rtl/dut.sv".to_string());
        let parsed = parse_coverage_file(&tmp, &meta).unwrap();
        let _ = fs::remove_file(&tmp);

        assert_eq!(parsed.report.line_covered, 1);
        assert_eq!(parsed.report.line_total, 2);
        assert_eq!(parsed.report.line_pct, 50.0);
        assert_eq!(parsed.report.toggle_covered, 1);
        assert_eq!(parsed.report.toggle_total, 2);
        assert_eq!(parsed.report.files.len(), 1);
        assert_eq!(parsed.report.files[0].file_path, "/proj/rtl/dut.sv");
        assert_eq!(parsed.report.files[0].line_hits, vec![10]);
        assert_eq!(parsed.report.files[0].line_misses, vec![14]);
        let (lc, tc) = parsed.scope_metrics("tb.u_dut", "fsm_dut");
        assert_eq!(lc, Some(50.0));
        assert_eq!(tc, Some(50.0));

        // Verify Verilator 5.020 record format (no 't' key; uses 'page=v_*' and leading dot '.h')
        let tmp_5020 = std::env::temp_dir().join(format!("sp_cov_5020_{stamp}.dat"));
        let sample_5020 = "\
# SystemC::Coverage-3
C '\x01f\x02dut.sv\x01l\x021\x01n\x0228\x01page\x02v_toggle/fsm_dut\x01o\x02clk\x01h\x02.tb.u_dut' 8
C '\x01f\x02dut.sv\x01l\x0212\x01n\x023\x01page\x02v_line/fsm_dut\x01o\x02block\x01h\x02.tb.u_dut' 4
C '\x01f\x02dut.sv\x01l\x0216\x01n\x025\x01page\x02v_line/fsm_dut\x01o\x02case\x01h\x02.tb.u_dut' 0
C '\x01f\x02dut.sv\x01l\x0220\x01n\x027\x01page\x02v_branch/fsm_dut\x01o\x02if\x01h\x02.tb.u_dut' 2
C '\x01f\x02dut.sv\x01l\x0230\x01t\x02user\x01page\x02v_user/fsm_dut\x01o\x02cov_req_handshake\x01h\x02.tb.u_dut' 5
C '\x01f\x02dut.sv\x01l\x0234\x01page\x02v_user/fsm_dut\x01o\x02cg_burst::bins_idle\x01h\x02.tb.u_dut' 0
";
        fs::write(&tmp_5020, sample_5020).unwrap();
        let p5020 = parse_coverage_file(&tmp_5020, &meta).unwrap();
        let _ = fs::remove_file(&tmp_5020);
        assert_eq!(p5020.report.line_covered, 1);
        assert_eq!(p5020.report.line_total, 2);
        assert_eq!(p5020.report.toggle_covered, 1);
        assert_eq!(p5020.report.branch_covered, 1);
        assert_eq!(p5020.report.user_covered, 1);
        assert_eq!(p5020.report.user_total, 2);
        assert_eq!(p5020.report.user_pct, 50.0);
        assert_eq!(p5020.report.files[0].user_hits, vec![30]);
        assert_eq!(p5020.report.files[0].user_misses, vec![34]);
        assert_eq!(p5020.report.user_points[0].kind, "covergroup");
        assert_eq!(p5020.report.user_points[1].kind, "cover_property");
        let (lc2, tc2) = p5020.scope_metrics("tb.u_dut", "fsm_dut");
        assert_eq!(lc2, Some(50.0));
        assert_eq!(tc2, Some(100.0));
    }
}
