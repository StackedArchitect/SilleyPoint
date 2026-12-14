use rayon::prelude::*;
use serde::Serialize;
use std::collections::{BTreeMap, HashMap};
use std::path::Path;
use wellen::simple;
use wellen::{SignalRef, SignalValueRef, VarDirection, VarType};

#[derive(Debug, Clone)]
pub struct FsmTimelineSpec {
    pub scope_id: String,
    pub state_var: String,
    pub enum_by_val: HashMap<u64, String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct FsmStateVisitInfo {
    pub count: usize,
    pub sample_times: Vec<u64>,
}

#[derive(Debug, Clone, Serialize)]
pub struct MemoryArraySummary {
    pub instance_path: String,
    pub scope_id: String,
    pub name: String,
    pub depth: usize,
    pub width: u32,
    pub active_elements: usize,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub file_path: String,
    #[serde(default)]
    pub line: u32,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub elem_template: String,
}

#[derive(Debug, Clone)]
pub struct WaveformTimelineExtras {
    pub primary_clock: String,
    pub clock_edges: Vec<u64>,
    /// Keyed by "<scope_id>::<state_var>" -> map<state_name, FsmStateVisitInfo>
    pub fsm_visits: HashMap<String, BTreeMap<String, FsmStateVisitInfo>>,
    pub memory_arrays: Vec<MemoryArraySummary>,
}

pub fn parse_indexed_array_element(scope_path: &[String], name: &str) -> Option<(String, String, usize, &'static str)> {
    if name.starts_with('[') && name.ends_with(']') && name.len() >= 3 && !scope_path.is_empty() {
        if let Ok(idx) = name[1..name.len() - 1].parse::<usize>() {
            let arr_name = scope_path.last().unwrap().clone();
            let base_scope = scope_path[..scope_path.len() - 1].join(".");
            return Some((base_scope, arr_name, idx, ".[{i}]"));
        }
    }
    for (open, close, fmt) in [('[', ']', "[{i}]"), ('(', ')', "({i})")] {
        if name.ends_with(close) {
            if let Some(pos) = name.rfind(open) {
                if pos > 0 {
                    if let Ok(idx) = name[pos + 1..name.len() - 1].parse::<usize>() {
                        let arr_name = name[..pos].to_string();
                        let base_scope = scope_path.join(".");
                        return Some((base_scope, arr_name, idx, fmt));
                    }
                }
            }
        }
    }
    None
}

#[derive(Debug, Clone)]
pub struct WaveSignalInfo {
    pub instance_path: String,
    pub scope_path: Vec<String>,
    pub name: String,
    pub width: u32,
    pub var_type: String,
    pub direction: String,
    pub is_enum: bool,
    pub signal_ref_idx: usize,
    pub toggle_count: usize,
    #[allow(dead_code)]
    pub first_change_time: Option<u64>,
    #[allow(dead_code)]
    pub last_change_time: Option<u64>,
}

#[derive(Debug, Clone)]
pub struct WaveformSummary {
    pub timescale: String,
    pub end_time: u64,
    pub total_signals: usize,
    pub signals: Vec<WaveSignalInfo>,
}

fn signal_val_to_u64(v: &SignalValueRef<'_>) -> Option<u64> {
    let s = v.to_bit_string()?;
    let clean = s.trim();
    if clean.is_empty() || clean.chars().any(|c| c != '0' && c != '1') {
        return None;
    }
    u64::from_str_radix(clean, 2).ok()
}

#[allow(dead_code)]
pub fn analyze_waveform(wave_path: &Path) -> Result<WaveformSummary, String> {
    let (sum, _) = analyze_waveform_with_extras(wave_path, &[])?;
    Ok(sum)
}

pub fn analyze_waveform_with_extras(
    wave_path: &Path,
    fsm_specs: &[FsmTimelineSpec],
) -> Result<(WaveformSummary, WaveformTimelineExtras), String> {
    let mut wf = simple::read(wave_path)
        .map_err(|e| format!("Failed to read waveform {}: {e:?}", wave_path.display()))?;

    let (timescale, raw_entries, unique_refs, end_time, array_dims) = {
        let hierarchy = wf.hierarchy();
        let ts = hierarchy
            .timescale()
            .map(|t| format!("{}{:?}", t.factor, t.unit))
            .unwrap_or_else(|| "1ns".to_string());
        let end_time = wf.time_table().last().copied().unwrap_or(0);

        let mut entries = Vec::new();
        let mut array_counts: HashMap<(String, String), (usize, u32, &'static str)> = HashMap::new();

        for var_ref in hierarchy.all_vars() {
            let var = &hierarchy[var_ref];
            let full_name = var.full_name(hierarchy);
            let name = var.name(hierarchy).to_string();

            // Skip Verilator internal variables and synthetic $rootio / $unit wrapper scopes
            if name.starts_with("__V") || full_name.contains(".__V") || full_name.starts_with('$') {
                continue;
            }
            let width = var.length(hierarchy).unwrap_or(1);
            let var_type_str = format!("{:?}", var.var_type());
            let dir_str = match var.direction() {
                VarDirection::Input => "input",
                VarDirection::Output => "output",
                VarDirection::InOut => "inout",
                _ => "internal",
            }
            .to_string();
            let is_enum = var.enum_type(hierarchy).is_some()
                || matches!(var.var_type(), VarType::Enum);

            let parts: Vec<String> = full_name.split('.').map(|s| s.to_string()).collect();
            let scope_path = if parts.len() > 1 {
                parts[..parts.len() - 1].to_vec()
            } else {
                Vec::new()
            };

            let array_info = parse_indexed_array_element(&scope_path, &name);
            if let Some((ref base_scope, ref arr_name, _, fmt)) = array_info {
                let entry = array_counts
                    .entry((base_scope.clone(), arr_name.clone()))
                    .or_insert((0, width, fmt));
                entry.0 += 1;
                entry.1 = entry.1.max(width);
            }

            let sig_ref = var.signal_ref();
            let sig_idx = sig_ref.index();
            let load_eligible = width <= 1024 && !var.is_string(hierarchy);

            entries.push((
                full_name,
                scope_path,
                name,
                width,
                var_type_str,
                dir_str,
                is_enum,
                sig_ref,
                sig_idx,
                load_eligible,
                array_info,
            ));
        }

        let mut ref_set: HashMap<usize, SignalRef> = HashMap::new();
        for e in &entries {
            if !e.9 {
                continue;
            }
            // For deep RAMs (> 64 words), decode boundary words only so large SoC dumps remain fast.
            if let Some((ref base_scope, ref arr_name, elem_idx, _)) = e.10 {
                if let Some(&(total_len, _, _)) = array_counts.get(&(base_scope.clone(), arr_name.clone())) {
                    if total_len > 64 && elem_idx >= 16 && elem_idx + 4 < total_len {
                        continue;
                    }
                }
            }
            ref_set.entry(e.8).or_insert(e.7);
        }

        let unique_refs: Vec<SignalRef> = ref_set.into_values().collect();
        (ts, entries, unique_refs, end_time, array_counts)
    };

    // Process signal value changes in bounded chunks so large 100k+ signal FSTs don't spike RAM.
    const SIGNAL_BATCH_SIZE: usize = 8192;
    let time_table = wf.time_table().to_vec();
    let mut activity_map: HashMap<usize, (usize, Option<u64>, Option<u64>)> =
        HashMap::with_capacity(unique_refs.len());

    for chunk in unique_refs.chunks(SIGNAL_BATCH_SIZE) {
        wf.load_signals_multi_threaded(chunk);
        let batch_activity: HashMap<usize, (usize, Option<u64>, Option<u64>)> = chunk
            .par_iter()
            .filter_map(|sr| {
                let sig = wf.get_signal(*sr)?;
                let indices = sig.time_indices();
                let count = indices.len();
                let first = indices
                    .first()
                    .and_then(|idx| time_table.get(*idx as usize).copied());
                let last = indices
                    .last()
                    .and_then(|idx| time_table.get(*idx as usize).copied());
                Some((sr.index(), (count, first, last)))
            })
            .collect();
        activity_map.extend(batch_activity);
        wf.unload_signals(chunk);
    }

    let mut active_by_array: HashMap<(String, String), usize> = HashMap::new();
    let signals: Vec<WaveSignalInfo> = raw_entries
        .into_iter()
        .map(
            |(full_name, scope_path, name, width, var_type, direction, is_enum, sig_ref, sig_idx, _eligible, array_info)| {
                let (toggle_count, first_change_time, last_change_time) =
                    activity_map.get(&sig_idx).copied().unwrap_or((0, None, None));
                let _ = sig_ref;
                if toggle_count > 0 {
                    if let Some((base_scope, arr_name, _, _)) = array_info {
                        *active_by_array.entry((base_scope, arr_name)).or_insert(0) += 1;
                    }
                }
                WaveSignalInfo {
                    instance_path: full_name,
                    scope_path,
                    name,
                    width,
                    var_type,
                    direction,
                    is_enum,
                    signal_ref_idx: sig_idx,
                    toggle_count,
                    first_change_time,
                    last_change_time,
                }
            },
        )
        .collect();

    let mut memory_arrays: Vec<MemoryArraySummary> = array_dims
        .into_iter()
        .filter(|(_, (depth, _, _))| *depth >= 8)
        .map(|((base_scope, arr_name), (depth, width, fmt))| {
            let active_elements = active_by_array
                .get(&(base_scope.clone(), arr_name.clone()))
                .copied()
                .unwrap_or(0);
            let clean_base = base_scope.trim_start_matches('.');
            let instance_path = if clean_base.is_empty() {
                arr_name.clone()
            } else {
                format!("{clean_base}.{arr_name}")
            };
            let scope_id = clean_base
                .strip_prefix("TOP.")
                .unwrap_or(if clean_base == "TOP" { "" } else { clean_base })
                .trim_start_matches('.')
                .to_string();
            let elem_template = format!("{instance_path}{fmt}");
            MemoryArraySummary {
                instance_path,
                scope_id,
                name: arr_name,
                depth,
                width,
                active_elements,
                file_path: String::new(),
                line: 0,
                elem_template,
            }
        })
        .collect();
    memory_arrays.sort_by(|a, b| a.instance_path.cmp(&b.instance_path));

    let total_signals = signals.len();

    // Pick dominant 1-bit clock signal & extract sampled rising edges + FSM transition timestamps
    let dominant_clk = signals
        .iter()
        .filter(|s| {
            let nl = s.name.to_ascii_lowercase();
            s.width == 1
                && s.toggle_count > 1
                && (nl == "clk"
                    || nl == "clock"
                    || nl.starts_with("clk_")
                    || nl.ends_with("_clk")
                    || nl.contains("aclk")
                    || nl.contains("pclk"))
        })
        .max_by_key(|s| (usize::MAX - s.scope_path.len(), s.toggle_count));

    let clk_idx = dominant_clk.map(|s| s.signal_ref_idx);
    let primary_clock = dominant_clk.map(|s| s.instance_path.clone()).unwrap_or_default();

    let mut ref_by_idx: HashMap<usize, SignalRef> = HashMap::new();
    if let Some(cidx) = clk_idx {
        if let Some(sr) = unique_refs.iter().find(|r| r.index() == cidx) {
            ref_by_idx.insert(cidx, *sr);
        }
    }

    let mut fsm_matches: Vec<(String, SignalRef, usize, &FsmTimelineSpec)> = Vec::new();
    for spec in fsm_specs {
        let norm_scope = spec.scope_id.trim_start_matches('.');
        if let Some(sig_info) = signals.iter().find(|s| {
            s.name == spec.state_var && {
                let sp = s.scope_path.join(".");
                let sp_clean = sp.strip_prefix("TOP.").unwrap_or(&sp).trim_start_matches('.');
                sp_clean == norm_scope || sp_clean.ends_with(&format!(".{norm_scope}"))
            }
        }) {
            if let Some(sr) = unique_refs.iter().find(|r| r.index() == sig_info.signal_ref_idx) {
                ref_by_idx.insert(sig_info.signal_ref_idx, *sr);
                fsm_matches.push((
                    format!("{}::{}", spec.scope_id, spec.state_var),
                    *sr,
                    sig_info.signal_ref_idx,
                    spec,
                ));
            }
        }
    }

    let extra_refs: Vec<SignalRef> = ref_by_idx.into_values().collect();
    let mut clock_edges = Vec::new();
    let mut fsm_visits: HashMap<String, BTreeMap<String, FsmStateVisitInfo>> = HashMap::new();

    if !extra_refs.is_empty() {
        wf.load_signals(&extra_refs);

        if let Some(cidx) = clk_idx {
            if let Some(sr) = extra_refs.iter().find(|r| r.index() == cidx) {
                if let Some(sig) = wf.get_signal(*sr) {
                    let mut raw_pos = Vec::new();
                    for (t_idx, val) in sig.iter_changes() {
                        if signal_val_to_u64(&val) == Some(1) {
                            if let Some(&ts) = time_table.get(t_idx as usize) {
                                raw_pos.push(ts);
                            }
                        }
                    }
                    const MAX_EDGES: usize = 360;
                    if raw_pos.len() <= MAX_EDGES {
                        clock_edges = raw_pos;
                    } else {
                        let step = raw_pos.len() as f64 / MAX_EDGES as f64;
                        clock_edges = (0..MAX_EDGES)
                            .filter_map(|i| raw_pos.get((i as f64 * step) as usize).copied())
                            .collect();
                    }
                }
            }
        }

        for (key, sr, _idx, spec) in fsm_matches {
            if let Some(sig) = wf.get_signal(sr) {
                let mut visits: BTreeMap<String, FsmStateVisitInfo> = BTreeMap::new();
                let mut prev_state: Option<String> = None;
                for (t_idx, val) in sig.iter_changes() {
                    let Some(num) = signal_val_to_u64(&val) else {
                        continue;
                    };
                    let st_name = spec
                        .enum_by_val
                        .get(&num)
                        .cloned()
                        .unwrap_or_else(|| format!("{num}"));
                    if prev_state.as_deref() != Some(st_name.as_str()) {
                        let entry = visits.entry(st_name.clone()).or_insert_with(|| FsmStateVisitInfo {
                            count: 0,
                            sample_times: Vec::new(),
                        });
                        entry.count += 1;
                        if entry.sample_times.len() < 12 {
                            if let Some(&ts) = time_table.get(t_idx as usize) {
                                entry.sample_times.push(ts);
                            }
                        }
                        prev_state = Some(st_name);
                    }
                }
                if !visits.is_empty() {
                    fsm_visits.insert(key, visits);
                }
            }
        }

        wf.unload_signals(&extra_refs);
    }

    let summary = WaveformSummary {
        timescale,
        end_time,
        total_signals,
        signals,
    };
    let extras = WaveformTimelineExtras {
        primary_clock,
        clock_edges,
        fsm_visits,
        memory_arrays,
    };
    Ok((summary, extras))
}
