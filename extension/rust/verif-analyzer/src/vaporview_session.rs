use crate::relevance::RelevantNet;
use serde::Serialize;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedNetlistVariable {
    pub data_type: String,
    pub name: String,
    pub scope_path: Vec<String>,
    pub number_format: String,
    pub color_index: u32,
    pub row_height: u32,
    pub vertical_scale: u32,
    pub name_type: String,
    pub custom_name: String,
    pub render_type: String,
    pub value_link_enable: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedSignalGroup {
    pub data_type: String,
    pub group_name: String,
    pub collapse_state: u32,
    pub children: Vec<SavedNetlistVariable>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VaporViewSession {
    pub extension_version: String,
    pub file_name: String,
    pub marker_time: Option<u64>,
    pub alt_marker_time: Option<u64>,
    pub display_time_unit: String,
    pub displayed_signals: Vec<SavedSignalGroup>,
}

fn color_index(color: &str) -> u32 {
    match color {
        "green" => 0,
        "orange" => 1,
        "blue" => 2,
        "purple" => 3,
        "custom1" => 4,
        "custom2" => 5,
        "custom3" => 6,
        "custom4" => 7,
        _ => 4,
    }
}

fn extract_time_unit(timescale: &str) -> String {
    let lower = timescale.to_ascii_lowercase();
    for (pat, unit) in [
        ("femto", "fs"),
        ("pico", "ps"),
        ("nano", "ns"),
        ("micro", "us"),
        ("milli", "ms"),
        ("fs", "fs"),
        ("ps", "ps"),
        ("ns", "ns"),
        ("us", "us"),
        ("ms", "ms"),
    ] {
        if lower.contains(pat) {
            return unit.to_string();
        }
    }
    if lower == "s" || lower.ends_with("1s") {
        return "s".to_string();
    }
    "ns".to_string()
}

fn resolve_number_format(net: &RelevantNet) -> String {
    if let Some(ref radix) = net.radix {
        match radix.as_str() {
            "hex" | "hexadecimal" => return "hexadecimal".to_string(),
            "bin" | "binary" => return "binary".to_string(),
            "dec" | "decimal" | "unsigned" => return "decimal".to_string(),
            "signed" => return "signed".to_string(),
            _ => {}
        }
    }
    if net.width > 1 {
        "hexadecimal".to_string()
    } else {
        "binary".to_string()
    }
}

fn to_saved_var(net: &RelevantNet, name_type: &str) -> SavedNetlistVariable {
    let custom_name = if net.name.starts_with('[') && !net.scope_path.is_empty() {
        format!(
            "{}{}",
            net.scope_path.last().map(|s| s.as_str()).unwrap_or(""),
            net.name
        )
    } else {
        String::new()
    };
    let effective_name_type = if !custom_name.is_empty() {
        "custom"
    } else {
        name_type
    };
    SavedNetlistVariable {
        data_type: "netlist-variable".to_string(),
        name: net.name.clone(),
        scope_path: net.scope_path.clone(),
        number_format: resolve_number_format(net),
        color_index: color_index(&net.color),
        row_height: 1,
        vertical_scale: 1,
        name_type: effective_name_type.to_string(),
        custom_name,
        render_type: "multiBit".to_string(),
        value_link_enable: false,
    }
}

pub fn build_vaporview_session(
    top_module: &str,
    wave_file_name: &str,
    timescale: &str,
    nets: &[RelevantNet],
) -> VaporViewSession {
    let selected: Vec<&RelevantNet> = nets.iter().filter(|n| n.selected).collect();

    let mut clocks_resets = Vec::new();
    let mut top_ports = Vec::new();
    let mut fsm_ctrl = Vec::new();
    let mut submodules = Vec::new();
    let mut internal = Vec::new();

    for n in selected {
        match n.role_group.as_str() {
            "clocks" => clocks_resets.push(to_saved_var(n, "signalName")),
            "top_ports" => top_ports.push(to_saved_var(n, "signalName")),
            "fsm_ctrl" => fsm_ctrl.push(to_saved_var(n, "fullPath")),
            "submodules" => submodules.push(to_saved_var(n, "fullPath")),
            _ => internal.push(to_saved_var(n, "fullPath")),
        }
    }

    let mut groups = Vec::new();
    if !clocks_resets.is_empty() {
        groups.push(SavedSignalGroup {
            data_type: "signal-group".to_string(),
            group_name: "Clocks & Resets".to_string(),
            collapse_state: 2,
            children: clocks_resets,
        });
    }
    if !top_ports.is_empty() {
        let title = if top_module.is_empty() {
            "Top Module Ports".to_string()
        } else {
            format!("Top Module ({top_module})")
        };
        groups.push(SavedSignalGroup {
            data_type: "signal-group".to_string(),
            group_name: title,
            collapse_state: 2,
            children: top_ports,
        });
    }
    if !fsm_ctrl.is_empty() {
        groups.push(SavedSignalGroup {
            data_type: "signal-group".to_string(),
            group_name: "FSM & Control".to_string(),
            collapse_state: 2,
            children: fsm_ctrl,
        });
    }
    if !submodules.is_empty() {
        groups.push(SavedSignalGroup {
            data_type: "signal-group".to_string(),
            group_name: "Submodules & Interfaces".to_string(),
            collapse_state: 2,
            children: submodules,
        });
    }
    if !internal.is_empty() {
        groups.push(SavedSignalGroup {
            data_type: "signal-group".to_string(),
            group_name: "Relevant Internals".to_string(),
            collapse_state: 2,
            children: internal,
        });
    }

    VaporViewSession {
        extension_version: "1.6.1".to_string(),
        file_name: wave_file_name.to_string(),
        marker_time: None,
        alt_marker_time: None,
        display_time_unit: extract_time_unit(timescale),
        displayed_signals: groups,
    }
}
