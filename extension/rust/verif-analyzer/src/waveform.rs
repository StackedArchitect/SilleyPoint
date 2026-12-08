use rayon::prelude::*;
use std::collections::HashMap;
use std::path::Path;
use wellen::simple;
use wellen::{SignalRef, VarDirection, VarType};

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

pub fn analyze_waveform(wave_path: &Path) -> Result<WaveformSummary, String> {
    let mut wf = simple::read(wave_path)
        .map_err(|e| format!("Failed to read waveform {}: {e:?}", wave_path.display()))?;

    let (timescale, raw_entries, unique_refs, end_time) = {
        let hierarchy = wf.hierarchy();
        let ts = hierarchy
            .timescale()
            .map(|t| format!("{}{:?}", t.factor, t.unit))
            .unwrap_or_else(|| "1ns".to_string());
        let end_time = wf.time_table().last().copied().unwrap_or(0);

        let mut entries = Vec::new();
        let mut ref_set: HashMap<usize, SignalRef> = HashMap::new();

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

            let sig_ref = var.signal_ref();
            let sig_idx = sig_ref.index();
            // Load value changes for signals <= 1024 bits (skip huge flattened arrays/strings)
            if width <= 1024 && !var.is_string(hierarchy) {
                ref_set.entry(sig_idx).or_insert(sig_ref);
            }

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
            ));
        }

        let unique_refs: Vec<SignalRef> = ref_set.into_values().collect();
        (ts, entries, unique_refs, end_time)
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

    let signals: Vec<WaveSignalInfo> = raw_entries
        .into_iter()
        .map(
            |(full_name, scope_path, name, width, var_type, direction, is_enum, sig_ref, sig_idx)| {
                let (toggle_count, first_change_time, last_change_time) =
                    activity_map.get(&sig_idx).copied().unwrap_or((0, None, None));
                let _ = sig_ref;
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

    let total_signals = signals.len();
    Ok(WaveformSummary {
        timescale,
        end_time,
        total_signals,
        signals,
    })
}
