use rayon::prelude::*;
use serde::Serialize;
use std::collections::{BTreeMap, BTreeSet, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::Instant;

#[derive(Debug, Clone, Serialize)]
pub struct ScannedPort {
    pub name: String,
    pub direction: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub width: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct ScannedParam {
    pub name: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub default_value: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct ScannedInstantiation {
    pub module_name: String,
    pub instance_name: String,
    pub line: usize,
}

#[derive(Debug, Clone, Serialize)]
pub struct ScannedModule {
    pub name: String,
    pub kind: String,
    pub is_interface: bool,
    pub is_package: bool,
    pub is_testbench: bool,
    pub file_path: String,
    pub line: usize,
    pub ports: Vec<ScannedPort>,
    pub parameters: Vec<ScannedParam>,
    pub instantiations: Vec<ScannedInstantiation>,
    pub packages_used: Vec<String>,
    pub clocks: Vec<String>,
    pub resets: Vec<String>,
    pub has_initial: bool,
    pub has_finish: bool,
    pub has_dumpfile: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct ScannedPythonTb {
    pub path: String,
    pub test_count: usize,
    pub has_cocotb: bool,
    pub has_pyuvm: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct ScannedFilelist {
    pub path: String,
    pub include_dirs: Vec<String>,
    pub defines: Vec<String>,
    pub rtl_files: Vec<String>,
    pub sub_filelists: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct ScannedRtlMeta {
    pub path: String,
    pub includes: Vec<String>,
    pub has_dumpfile: bool,
    pub is_testbench_file: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct WorkspaceScanOutput {
    pub scan_ms: f64,
    pub root: String,
    pub rtl_files: Vec<String>,
    pub header_files: Vec<String>,
    pub data_files: Vec<String>,
    pub python_files: Vec<String>,
    pub filelist_files: Vec<String>,
    pub rtl_meta: Vec<ScannedRtlMeta>,
    pub python_tbs: Vec<ScannedPythonTb>,
    pub filelists: Vec<ScannedFilelist>,
    pub modules: Vec<ScannedModule>,
}

pub fn run_scan_cli(
    root: &Path,
    extra_files: &[PathBuf],
    _defines: &[String],
    out_path: Option<&Path>,
) -> Result<(), String> {
    let payload = scan_workspace(root, extra_files)?;
    let json_text =
        serde_json::to_string(&payload).map_err(|e| format!("Scan JSON serialize error: {e}"))?;
    if let Some(p) = out_path {
        if let Some(parent) = p.parent() {
            fs::create_dir_all(parent).map_err(|e| format!("Failed creating scan output dir: {e}"))?;
        }
        fs::write(p, &json_text).map_err(|e| format!("Failed writing scan output: {e}"))?;
    } else {
        println!("{json_text}");
    }
    Ok(())
}

fn should_skip_dir(name: &str) -> bool {
    if name.starts_with('.') {
        return true;
    }
    matches!(
        name,
        "node_modules"
            | "target"
            | "dist"
            | "__pycache__"
            | "sim_out"
            | "sim_build"
            | "venv"
            | "env"
            | "coverage"
    )
}

fn normalize_path_str(p: &Path) -> String {
    p.to_string_lossy().replace('\\', "/")
}

fn collect_workspace_files(root: &Path, extra_files: &[PathBuf]) -> Vec<PathBuf> {
    let mut stack = vec![root.to_path_buf()];
    let mut collected: Vec<PathBuf> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();

    while let Some(dir) = stack.pop() {
        let entries = match fs::read_dir(&dir) {
            Ok(rd) => rd,
            Err(_) => continue,
        };
        for entry in entries.flatten() {
            let p = entry.path();
            let fname = entry.file_name().to_string_lossy().into_owned();
            let ft = match entry.file_type() {
                Ok(t) => t,
                Err(_) => continue,
            };
            if ft.is_dir() {
                if !should_skip_dir(&fname) {
                    stack.push(p);
                }
            } else if ft.is_file() {
                let norm = normalize_path_str(&p);
                if seen.insert(norm) {
                    collected.push(p);
                }
            }
        }
    }

    for extra in extra_files {
        if extra.is_file() {
            let norm = normalize_path_str(extra);
            if seen.insert(norm) {
                collected.push(extra.clone());
            }
        }
    }
    collected.sort();
    collected
}

#[derive(Debug, Clone)]
enum FileKind {
    Rtl,
    Header,
    Data,
    Python,
    Filelist,
    Other,
}

fn classify_file(path: &Path) -> FileKind {
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    match ext.as_str() {
        "sv" | "v" => FileKind::Rtl,
        "svh" | "vh" => FileKind::Header,
        "hex" | "mem" | "mif" | "coe" | "bin" => FileKind::Data,
        "py" => FileKind::Python,
        "f" | "vc" => FileKind::Filelist,
        _ => FileKind::Other,
    }
}

/// Replace line comments (`//...`), block comments (`/*...*/`), and string literals (`"..."`)
/// with ASCII spaces while keeping every `\n` so line numbers remain 1-based and exact.
fn strip_comments_and_strings(src: &str) -> String {
    let bytes = src.as_bytes();
    let n = bytes.len();
    let mut out = Vec::with_capacity(n);
    let mut i = 0;
    while i < n {
        let b = bytes[i];
        if b == b'/' && i + 1 < n && bytes[i + 1] == b'/' {
            out.push(b' ');
            out.push(b' ');
            i += 2;
            while i < n && bytes[i] != b'\n' {
                out.push(b' ');
                i += 1;
            }
        } else if b == b'/' && i + 1 < n && bytes[i + 1] == b'*' {
            out.push(b' ');
            out.push(b' ');
            i += 2;
            while i < n {
                if bytes[i] == b'*' && i + 1 < n && bytes[i + 1] == b'/' {
                    out.push(b' ');
                    out.push(b' ');
                    i += 2;
                    break;
                }
                out.push(if bytes[i] == b'\n' { b'\n' } else { b' ' });
                i += 1;
            }
        } else if b == b'"' {
            out.push(b' ');
            i += 1;
            while i < n {
                if bytes[i] == b'\\' && i + 1 < n {
                    out.push(b' ');
                    out.push(if bytes[i + 1] == b'\n' { b'\n' } else { b' ' });
                    i += 2;
                    continue;
                }
                if bytes[i] == b'"' {
                    out.push(b' ');
                    i += 1;
                    break;
                }
                out.push(if bytes[i] == b'\n' { b'\n' } else { b' ' });
                i += 1;
            }
        } else {
            out.push(b);
            i += 1;
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn is_ident_start(b: u8) -> bool {
    b.is_ascii_alphabetic() || b == b'_'
}

fn is_ident_char(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b == b'_' || b == b'$'
}

fn is_sv_keyword(tok: &str) -> bool {
    matches!(
        tok,
        "module"
            | "macromodule"
            | "endmodule"
            | "interface"
            | "endinterface"
            | "package"
            | "endpackage"
            | "program"
            | "endprogram"
            | "class"
            | "endclass"
            | "function"
            | "endfunction"
            | "task"
            | "endtask"
            | "property"
            | "endproperty"
            | "sequence"
            | "endsequence"
            | "covergroup"
            | "endgroup"
            | "generate"
            | "endgenerate"
            | "checker"
            | "endchecker"
            | "primitive"
            | "endprimitive"
            | "clocking"
            | "endclocking"
            | "specify"
            | "endspecify"
            | "table"
            | "endtable"
            | "begin"
            | "end"
            | "fork"
            | "join"
            | "join_any"
            | "join_none"
            | "if"
            | "else"
            | "case"
            | "casex"
            | "casez"
            | "endcase"
            | "default"
            | "for"
            | "foreach"
            | "while"
            | "repeat"
            | "forever"
            | "do"
            | "return"
            | "break"
            | "continue"
            | "disable"
            | "always"
            | "always_ff"
            | "always_comb"
            | "always_latch"
            | "initial"
            | "final"
            | "assign"
            | "deassign"
            | "force"
            | "release"
            | "localparam"
            | "parameter"
            | "defparam"
            | "specparam"
            | "typedef"
            | "struct"
            | "union"
            | "enum"
            | "packed"
            | "signed"
            | "unsigned"
            | "logic"
            | "wire"
            | "reg"
            | "bit"
            | "byte"
            | "shortint"
            | "int"
            | "integer"
            | "longint"
            | "time"
            | "realtime"
            | "real"
            | "shortreal"
            | "string"
            | "void"
            | "event"
            | "genvar"
            | "input"
            | "output"
            | "inout"
            | "ref"
            | "const"
            | "var"
            | "automatic"
            | "static"
            | "import"
            | "export"
            | "extern"
            | "modport"
            | "assert"
            | "assume"
            | "cover"
            | "expect"
            | "restrict"
            | "wait"
            | "posedge"
            | "negedge"
            | "edge"
            | "or"
            | "and"
            | "nand"
            | "nor"
            | "xor"
            | "xnor"
            | "not"
            | "buf"
            | "bufif0"
            | "bufif1"
            | "notif0"
            | "notif1"
            | "pullup"
            | "pulldown"
            | "nmos"
            | "pmos"
            | "cmos"
            | "rnmos"
            | "rpmos"
            | "rcmos"
            | "tran"
            | "tranif0"
            | "tranif1"
            | "rtran"
            | "supply0"
            | "supply1"
            | "tri"
            | "tri0"
            | "tri1"
            | "triand"
            | "trior"
            | "trireg"
            | "wand"
            | "wor"
            | "unique"
            | "unique0"
            | "priority"
            | "inside"
            | "with"
            | "solve"
            | "before"
            | "constraint"
            | "rand"
            | "randc"
            | "new"
            | "super"
            | "this"
            | "null"
            | "bind"
            | "alias"
            | "virtual"
            | "extends"
            | "implements"
            | "type"
            | "iff"
            | "binsof"
            | "bins"
            | "ignore_bins"
            | "illegal_bins"
            | "cross"
            | "coverpoint"
            | "option"
            | "type_option"
            | "dist"
            | "matches"
            | "tagged"
    )
}

#[derive(Debug, Clone)]
enum TokKind {
    Ident(String),
    Number,
    Directive,
    Punct(char),
}

#[derive(Debug, Clone)]
struct Tok {
    kind: TokKind,
    line: usize,
    offset: usize,
}

fn tokenize_sv(stripped: &str) -> Vec<Tok> {
    let b = stripped.as_bytes();
    let n = b.len();
    let mut toks = Vec::with_capacity(n / 6 + 16);
    let mut i = 0;
    let mut line = 1usize;

    while i < n {
        let ch = b[i];
        if ch == b'\n' {
            line += 1;
            i += 1;
            continue;
        }
        if ch.is_ascii_whitespace() {
            i += 1;
            continue;
        }
        if ch == b'`' {
            let start = i;
            i += 1;
            while i < n && is_ident_char(b[i]) {
                i += 1;
            }
            toks.push(Tok {
                kind: TokKind::Directive,
                line,
                offset: start,
            });
            continue;
        }
        if is_ident_start(ch) || ch == b'$' {
            let start = i;
            i += 1;
            while i < n && is_ident_char(b[i]) {
                i += 1;
            }
            toks.push(Tok {
                kind: TokKind::Ident(stripped[start..i].to_string()),
                line,
                offset: start,
            });
            continue;
        }
        if ch == b'\\' {
            // Escaped identifier until whitespace
            let start = i;
            i += 1;
            while i < n && !b[i].is_ascii_whitespace() {
                i += 1;
            }
            toks.push(Tok {
                kind: TokKind::Ident(stripped[start..i].to_string()),
                line,
                offset: start,
            });
            continue;
        }
        if ch.is_ascii_digit() || ch == b'\'' {
            let start = i;
            i += 1;
            while i < n
                && (b[i].is_ascii_alphanumeric()
                    || b[i] == b'_'
                    || b[i] == b'\''
                    || b[i] == b'?'
                    || b[i] == b'.')
            {
                i += 1;
            }
            toks.push(Tok {
                kind: TokKind::Number,
                line,
                offset: start,
            });
            continue;
        }
        toks.push(Tok {
            kind: TokKind::Punct(ch as char),
            line,
            offset: i,
        });
        i += 1;
    }
    toks
}

fn find_matching_paren(toks: &[Tok], open_idx: usize) -> Option<usize> {
    let mut depth = 0usize;
    for (idx, t) in toks.iter().enumerate().skip(open_idx) {
        match t.kind {
            TokKind::Punct('(') => depth += 1,
            TokKind::Punct(')') => {
                depth = depth.saturating_sub(1);
                if depth == 0 {
                    return Some(idx);
                }
            }
            _ => {}
        }
    }
    None
}

fn split_top_level_commas<'a>(toks: &'a [Tok]) -> Vec<&'a [Tok]> {
    let mut groups = Vec::new();
    let mut depth_p = 0usize;
    let mut depth_b = 0usize;
    let mut depth_c = 0usize;
    let mut start = 0usize;
    for (i, t) in toks.iter().enumerate() {
        match t.kind {
            TokKind::Punct('(') => depth_p += 1,
            TokKind::Punct(')') => depth_p = depth_p.saturating_sub(1),
            TokKind::Punct('[') => depth_b += 1,
            TokKind::Punct(']') => depth_b = depth_b.saturating_sub(1),
            TokKind::Punct('{') => depth_c += 1,
            TokKind::Punct('}') => depth_c = depth_c.saturating_sub(1),
            TokKind::Punct(',') if depth_p == 0 && depth_b == 0 && depth_c == 0 => {
                groups.push(&toks[start..i]);
                start = i + 1;
            }
            _ => {}
        }
    }
    if start < toks.len() {
        groups.push(&toks[start..]);
    }
    groups
}

fn extract_bracket_width(raw: &str, start_off: usize, end_off: usize) -> String {
    let slice = &raw[start_off.min(raw.len())..end_off.min(raw.len())];
    if let Some(l) = slice.find('[') {
        if let Some(r_rel) = slice[l..].rfind(']') {
            let compact: String = slice[l..=l + r_rel]
                .split_whitespace()
                .collect::<Vec<_>>()
                .join(" ");
            return compact;
        }
    }
    String::new()
}

fn parse_port_group(
    group: &[Tok],
    raw: &str,
    last_dir: &mut String,
    ports: &mut Vec<ScannedPort>,
) {
    let mut idx = 0usize;
    let mut seen_dir = false;
    while idx < group.len() {
        if let TokKind::Ident(ref s) = group[idx].kind {
            match s.as_str() {
                "input" | "output" | "inout" | "ref" => {
                    *last_dir = s.clone();
                    seen_dir = true;
                    break;
                }
                _ => {}
            }
        }
        idx += 1;
    }
    if last_dir.is_empty() && !seen_dir {
        // Non-ANSI port list identifier like `(clk, rst_n, data)`
        if group.len() == 1 {
            if let TokKind::Ident(ref name) = group[0].kind {
                if !is_sv_keyword(name) {
                    ports.push(ScannedPort {
                        name: name.clone(),
                        direction: String::new(),
                        width: String::new(),
                    });
                }
            }
        }
        return;
    }

    // Cut default assignment `= ...` and trailing dimensions after port name
    let eq_pos = group
        .iter()
        .position(|t| matches!(t.kind, TokKind::Punct('=')))
        .unwrap_or(group.len());
    let decl_slice = &group[..eq_pos];

    // Find last identifier before optional unpacked array dimensions `[...]` at end
    let mut name_idx = None;
    let mut bracket_depth = 0usize;
    for i in (0..decl_slice.len()).rev() {
        match decl_slice[i].kind {
            TokKind::Punct(']') => bracket_depth += 1,
            TokKind::Punct('[') => bracket_depth = bracket_depth.saturating_sub(1),
            TokKind::Ident(ref id) if bracket_depth == 0 => {
                if !is_sv_keyword(id) {
                    name_idx = Some(i);
                }
                break;
            }
            _ => {}
        }
    }
    if let Some(ni) = name_idx {
        if let TokKind::Ident(ref pname) = decl_slice[ni].kind {
            let start_off = decl_slice[0].offset;
            let end_off = decl_slice[ni].offset;
            let width = extract_bracket_width(raw, start_off, end_off);
            ports.push(ScannedPort {
                name: pname.clone(),
                direction: last_dir.clone(),
                width,
            });
        }
    }
}

fn parse_param_group(group: &[Tok], raw: &str, params: &mut Vec<ScannedParam>) {
    let eq_pos = group
        .iter()
        .position(|t| matches!(t.kind, TokKind::Punct('=')));
    let lhs = &group[..eq_pos.unwrap_or(group.len())];
    let mut pname = String::new();
    for t in lhs.iter().rev() {
        if let TokKind::Ident(ref id) = t.kind {
            if !is_sv_keyword(id) {
                pname = id.clone();
                break;
            }
        }
    }
    if pname.is_empty() {
        return;
    }
    let default_value = if let Some(eq) = eq_pos {
        if eq + 1 < group.len() {
            let s = group[eq + 1].offset;
            let e = group.last().map(|t| t.offset + 16).unwrap_or(s);
            let slice = &raw[s.min(raw.len())..e.min(raw.len())];
            let trimmed = slice.trim().split(&[',', ')'][..]).next().unwrap_or("").trim();
            trimmed.to_string()
        } else {
            String::new()
        }
    } else {
        String::new()
    };
    params.push(ScannedParam {
        name: pname,
        default_value,
    });
}

fn parse_rtl_file(path: &Path, is_header: bool) -> Option<(ScannedRtlMeta, Vec<ScannedModule>)> {
    let raw = fs::read_to_string(path).ok()?;
    let path_str = normalize_path_str(path);

    let mut includes = Vec::new();
    for line in raw.lines() {
        let trim = line.trim();
        if trim.starts_with("`include") {
            if let Some(q1) = trim.find('"') {
                if let Some(q2_rel) = trim[q1 + 1..].find('"') {
                    includes.push(trim[q1 + 1..q1 + 1 + q2_rel].to_string());
                }
            }
        }
    }

    let stripped = strip_comments_and_strings(&raw);
    let toks = tokenize_sv(&stripped);
    let file_has_dumpfile = stripped.contains("$dumpfile");
    let lower_path = path_str.to_ascii_lowercase();
    let path_suggests_tb = lower_path.contains("/tb/")
        || lower_path.contains("/test/")
        || lower_path.contains("/tests/")
        || lower_path.contains("/dv/")
        || lower_path.contains("/verif/")
        || lower_path.contains("/bench/")
        || Path::new(&lower_path)
            .file_stem()
            .and_then(|s| s.to_str())
            .map(|stem| {
                stem.starts_with("tb_")
                    || stem.ends_with("_tb")
                    || stem.contains("testbench")
                    || stem == "tb"
            })
            .unwrap_or(false);

    if is_header {
        return Some((
            ScannedRtlMeta {
                path: path_str,
                includes,
                has_dumpfile: file_has_dumpfile,
                is_testbench_file: false,
            },
            Vec::new(),
        ));
    }

    let mut modules = Vec::new();
    let mut file_imports = BTreeSet::new();
    let mut i = 0usize;
    let n = toks.len();

    while i < n {
        if let TokKind::Ident(ref imp) = toks[i].kind {
            if imp == "import" {
                if let Some(Tok {
                    kind: TokKind::Ident(pkg_name),
                    ..
                }) = toks.get(i + 1)
                {
                    if !is_sv_keyword(pkg_name) {
                        file_imports.insert(pkg_name.clone());
                    }
                }
            }
        }
        let (decl_kind, end_kw) = match &toks[i].kind {
            TokKind::Ident(s) => match s.as_str() {
                "module" | "macromodule" => ("module", "endmodule"),
                "interface" => ("interface", "endinterface"),
                "package" => ("package", "endpackage"),
                "program" => ("program", "endprogram"),
                _ => {
                    i += 1;
                    continue;
                }
            },
            _ => {
                i += 1;
                continue;
            }
        };

        // Skip `extern module ...` / `virtual interface ...` / `export` references
        if i > 0 {
            if let TokKind::Ident(ref prev) = toks[i - 1].kind {
                if matches!(prev.as_str(), "extern" | "virtual" | "typedef") {
                    i += 1;
                    continue;
                }
            }
        }

        let decl_line = toks[i].line;
        let mut cursor = i + 1;
        if cursor < n {
            if let TokKind::Ident(ref maybe_auto) = toks[cursor].kind {
                if maybe_auto == "automatic" || maybe_auto == "static" {
                    cursor += 1;
                }
            }
        }
        let mod_name = match toks.get(cursor) {
            Some(Tok {
                kind: TokKind::Ident(name),
                ..
            }) if !is_sv_keyword(name) => {
                cursor += 1;
                name.clone()
            }
            _ => {
                i += 1;
                continue;
            }
        };

        // Consume optional package imports in header (`import pkg::*;`)
        let mut packages_used: BTreeSet<String> = if decl_kind != "package" {
            file_imports.clone()
        } else {
            BTreeSet::new()
        };
        while cursor < n {
            if let TokKind::Ident(ref imp) = toks[cursor].kind {
                if imp == "import" {
                    if let Some(Tok {
                        kind: TokKind::Ident(pkg_name),
                        ..
                    }) = toks.get(cursor + 1)
                    {
                        packages_used.insert(pkg_name.clone());
                    }
                    while cursor < n && !matches!(toks[cursor].kind, TokKind::Punct(';')) {
                        cursor += 1;
                    }
                    cursor += 1;
                    continue;
                }
            }
            break;
        }

        let mut parameters = Vec::new();
        if cursor + 1 < n
            && matches!(toks[cursor].kind, TokKind::Punct('#'))
            && matches!(toks[cursor + 1].kind, TokKind::Punct('('))
        {
            if let Some(close_idx) = find_matching_paren(&toks, cursor + 1) {
                for grp in split_top_level_commas(&toks[cursor + 2..close_idx]) {
                    parse_param_group(grp, &stripped, &mut parameters);
                }
                cursor = close_idx + 1;
            }
        }

        let mut ports = Vec::new();
        if cursor < n && matches!(toks[cursor].kind, TokKind::Punct('(')) {
            if let Some(close_idx) = find_matching_paren(&toks, cursor) {
                let mut last_dir = String::new();
                for grp in split_top_level_commas(&toks[cursor + 1..close_idx]) {
                    parse_port_group(grp, &stripped, &mut last_dir, &mut ports);
                }
                cursor = close_idx + 1;
            }
        }

        // Advance past terminating ';' of header
        while cursor < n && !matches!(toks[cursor].kind, TokKind::Punct(';')) {
            cursor += 1;
        }
        if cursor < n {
            cursor += 1;
        }

        // Scan body until matching `end_kw`
        let body_start = cursor;
        let mut body_end = n;
        let mut nested_depth = 0usize;
        while cursor < n {
            if let TokKind::Ident(ref s) = toks[cursor].kind {
                if s == decl_kind
                    && cursor > body_start
                    && !matches!(
                        &toks[cursor - 1].kind,
                        TokKind::Ident(p) if p == "extern" || p == "virtual"
                    )
                {
                    nested_depth += 1;
                } else if s == end_kw {
                    if nested_depth == 0 {
                        body_end = cursor;
                        cursor += 1;
                        break;
                    }
                    nested_depth = nested_depth.saturating_sub(1);
                }
            }
            cursor += 1;
        }

        let body = &toks[body_start..body_end];
        let mut instantiations = Vec::new();
        let mut non_ansi_dirs: BTreeMap<String, (String, String)> = BTreeMap::new();
        let mut clocks = BTreeSet::new();
        let mut resets = BTreeSet::new();
        let mut has_initial = false;
        let mut has_finish = false;
        let mut has_dumpfile = false;

        // Track function/task/class/property/sequence scopes inside body so we don't mistake local calls for instantiations
        let mut subscope_depth = 0usize;
        let mut j = 0usize;
        while j < body.len() {
            if let TokKind::Ident(ref tok_s) = body[j].kind {
                match tok_s.as_str() {
                    "function" | "task" | "class" | "property" | "sequence" | "covergroup" => {
                        if j == 0
                            || !matches!(
                                &body[j - 1].kind,
                                TokKind::Ident(p) if p == "import" || p == "export" || p == "pure" || p == "extern"
                            )
                        {
                            subscope_depth += 1;
                        }
                        j += 1;
                        continue;
                    }
                    "endfunction" | "endtask" | "endclass" | "endproperty" | "endsequence"
                    | "endgroup" => {
                        subscope_depth = subscope_depth.saturating_sub(1);
                        j += 1;
                        continue;
                    }
                    "initial" => has_initial = true,
                    "$finish" | "$stop" => has_finish = true,
                    "$dumpfile" => has_dumpfile = true,
                    "import" => {
                        if let Some(Tok {
                            kind: TokKind::Ident(pkg_name),
                            ..
                        }) = body.get(j + 1)
                        {
                            packages_used.insert(pkg_name.clone());
                        }
                    }
                    "posedge" | "negedge" => {
                        if let Some(Tok {
                            kind: TokKind::Ident(sig),
                            ..
                        }) = body.get(j + 1)
                        {
                            let sl = sig.to_ascii_lowercase();
                            if tok_s == "negedge" && (sl.contains("rst") || sl.contains("reset")) {
                                resets.insert(sig.clone());
                            } else if sl.contains("rst") || sl.contains("reset") {
                                resets.insert(sig.clone());
                            } else {
                                clocks.insert(sig.clone());
                            }
                        }
                    }
                    "input" | "output" | "inout" | "ref" if subscope_depth == 0 => {
                        // Collect non-ANSI port direction inside body (`input [7:0] a, b;`)
                        let dir = tok_s.clone();
                        let mut k = j + 1;
                        while k < body.len() && !matches!(body[k].kind, TokKind::Punct(';')) {
                            k += 1;
                        }
                        if k > j + 1 {
                            let stmt_slice = &body[j..k];
                            let width = extract_bracket_width(
                                &stripped,
                                stmt_slice[0].offset,
                                stmt_slice.last().map(|t| t.offset).unwrap_or(stmt_slice[0].offset),
                            );
                            for grp in split_top_level_commas(stmt_slice) {
                                for gt in grp.iter().rev() {
                                    if let TokKind::Ident(ref id) = gt.kind {
                                        if !is_sv_keyword(id) {
                                            non_ansi_dirs
                                                .entry(id.clone())
                                                .or_insert((dir.clone(), width.clone()));
                                            break;
                                        }
                                    }
                                }
                            }
                        }
                        j = (k + 1).min(body.len());
                        continue;
                    }
                    _ => {}
                }

                // Package scope operator `pkg::sym`
                if j + 3 < body.len()
                    && matches!(body[j + 1].kind, TokKind::Punct(':'))
                    && matches!(body[j + 2].kind, TokKind::Punct(':'))
                {
                    if !is_sv_keyword(tok_s) {
                        packages_used.insert(tok_s.clone());
                    }
                }

                // Statement-start instantiation detection:
                // Either first token of body, or preceded by `;`, `:`, `begin`, `else`, `generate`, `end`
                let at_stmt_start = j == 0
                    || matches!(
                        body[j - 1].kind,
                        TokKind::Punct(';') | TokKind::Punct(':')
                    )
                    || matches!(
                        &body[j - 1].kind,
                        TokKind::Ident(prev) if matches!(prev.as_str(), "begin" | "else" | "generate" | "end")
                    );

                if subscope_depth == 0
                    && at_stmt_start
                    && decl_kind != "package"
                    && !is_sv_keyword(tok_s)
                    && !tok_s.starts_with('$')
                {
                    let mut p_idx = j + 1;
                    // Optional `#(...)` parameter override
                    if p_idx + 1 < body.len()
                        && matches!(body[p_idx].kind, TokKind::Punct('#'))
                        && matches!(body[p_idx + 1].kind, TokKind::Punct('('))
                    {
                        if let Some(close_idx) = find_matching_paren(body, p_idx + 1) {
                            p_idx = close_idx + 1;
                        }
                    }
                    // Optional SV interface modport skip? No, modports appear inside module ports; body instantiation starts with `<type> [#(...)] <inst> [[range]] (...) ;`
                    if let Some(Tok {
                        kind: TokKind::Ident(inst_name),
                        line: inst_line,
                        ..
                    }) = body.get(p_idx)
                    {
                        if !is_sv_keyword(inst_name) {
                            let mut after_inst = p_idx + 1;
                            // Skip optional unpacked array range `[...]` on instance
                            if after_inst < body.len()
                                && matches!(body[after_inst].kind, TokKind::Punct('['))
                            {
                                while after_inst < body.len()
                                    && !matches!(body[after_inst].kind, TokKind::Punct(']'))
                                {
                                    after_inst += 1;
                                }
                                after_inst += 1;
                            }
                            if after_inst < body.len()
                                && matches!(body[after_inst].kind, TokKind::Punct('('))
                            {
                                instantiations.push(ScannedInstantiation {
                                    module_name: tok_s.clone(),
                                    instance_name: inst_name.clone(),
                                    line: *inst_line,
                                });
                            }
                        }
                    }
                }
            }
            j += 1;
        }

        // Fill in non-ANSI port directions if header had bare names
        for port in &mut ports {
            if port.direction.is_empty() {
                if let Some((dir, width)) = non_ansi_dirs.get(&port.name) {
                    port.direction = dir.clone();
                    if port.width.is_empty() {
                        port.width = width.clone();
                    }
                }
            }
        }
        // If no ANSI ports at all, synthesize from body port declarations
        if ports.is_empty() && !non_ansi_dirs.is_empty() {
            for (name, (dir, width)) in non_ansi_dirs {
                ports.push(ScannedPort {
                    name,
                    direction: dir,
                    width,
                });
            }
        }

        for port in &ports {
            let pl = port.name.to_ascii_lowercase();
            if port.direction == "input" {
                if pl == "clk" || pl.ends_with("_clk") || pl.starts_with("clk_") || pl.contains("clock") {
                    clocks.insert(port.name.clone());
                } else if pl == "rst" || pl == "rst_n" || pl.starts_with("rst") || pl.contains("reset") {
                    resets.insert(port.name.clone());
                }
            }
        }

        let lower_mod = mod_name.to_ascii_lowercase();
        let mod_name_tb = lower_mod.starts_with("tb_")
            || lower_mod.ends_with("_tb")
            || lower_mod.contains("testbench")
            || lower_mod == "tb";
        let is_tb = decl_kind == "program"
            || (decl_kind == "module"
                && ((ports.is_empty() && (has_initial || has_finish || has_dumpfile || path_suggests_tb || mod_name_tb))
                    || (mod_name_tb && (has_initial || has_finish || has_dumpfile))));

        modules.push(ScannedModule {
            name: mod_name,
            kind: decl_kind.to_string(),
            is_interface: decl_kind == "interface",
            is_package: decl_kind == "package",
            is_testbench: is_tb,
            file_path: path_str.clone(),
            line: decl_line,
            ports,
            parameters,
            instantiations,
            packages_used: packages_used.into_iter().collect(),
            clocks: clocks.into_iter().collect(),
            resets: resets.into_iter().collect(),
            has_initial,
            has_finish,
            has_dumpfile,
        });

        i = cursor;
    }

    let is_tb_file = (!modules.is_empty() && modules.iter().all(|m| m.is_testbench))
        || (modules.iter().any(|m| m.is_testbench) && path_suggests_tb);

    Some((
        ScannedRtlMeta {
            path: path_str,
            includes,
            has_dumpfile: file_has_dumpfile,
            is_testbench_file: is_tb_file,
        },
        modules,
    ))
}

fn parse_python_tb(path: &Path) -> Option<ScannedPythonTb> {
    let raw = fs::read_to_string(path).ok()?;
    let has_cocotb = raw.contains("cocotb");
    let has_pyuvm = raw.contains("pyuvm");
    let cocotb_tests = raw.matches("@cocotb.test").count();
    let pyuvm_tests = raw.matches("@pyuvm.test").count();
    Some(ScannedPythonTb {
        path: normalize_path_str(path),
        test_count: cocotb_tests + pyuvm_tests,
        has_cocotb,
        has_pyuvm,
    })
}

fn parse_filelist(path: &Path) -> Option<ScannedFilelist> {
    let raw = fs::read_to_string(path).ok()?;
    let base_dir = path.parent().unwrap_or_else(|| Path::new("."));
    let mut include_dirs = Vec::new();
    let mut defines = Vec::new();
    let mut rtl_files = Vec::new();
    let mut sub_filelists = Vec::new();

    // Strip # and // comments cleanly and split whitespace tokens
    let mut tokens = Vec::new();
    for line in raw.lines() {
        let mut clean = line.trim();
        if let Some(idx) = clean.find("//") {
            clean = &clean[..idx];
        }
        if let Some(idx) = clean.find('#') {
            clean = &clean[..idx];
        }
        for part in clean.split_whitespace() {
            tokens.push(part.to_string());
        }
    }

    let mut i = 0usize;
    while i < tokens.len() {
        let tok = &tokens[i];
        if let Some(inc) = tok.strip_prefix("+incdir+") {
            for d in inc.split('+').filter(|s| !s.is_empty()) {
                include_dirs.push(normalize_path_str(&base_dir.join(d)));
            }
        } else if let Some(def) = tok.strip_prefix("+define+") {
            for d in def.split('+').filter(|s| !s.is_empty()) {
                defines.push(d.to_string());
            }
        } else if let Some(def) = tok.strip_prefix("-D") {
            if !def.is_empty() {
                defines.push(def.to_string());
            } else if i + 1 < tokens.len() {
                defines.push(tokens[i + 1].clone());
                i += 1;
            }
        } else if tok == "-I" || tok == "+incdir" {
            if i + 1 < tokens.len() {
                include_dirs.push(normalize_path_str(&base_dir.join(&tokens[i + 1])));
                i += 1;
            }
        } else if let Some(inc) = tok.strip_prefix("-I") {
            if !inc.is_empty() {
                include_dirs.push(normalize_path_str(&base_dir.join(inc)));
            }
        } else if tok == "-f" || tok == "-F" {
            if i + 1 < tokens.len() {
                sub_filelists.push(normalize_path_str(&base_dir.join(&tokens[i + 1])));
                i += 1;
            }
        } else if !tok.starts_with('-') && !tok.starts_with('+') {
            let lower = tok.to_ascii_lowercase();
            let resolved = normalize_path_str(&base_dir.join(tok));
            if lower.ends_with(".f") || lower.ends_with(".vc") {
                sub_filelists.push(resolved);
            } else if lower.ends_with(".sv") || lower.ends_with(".v") {
                rtl_files.push(resolved);
            } else if lower.ends_with(".svh") || lower.ends_with(".vh") {
                if let Some(p) = base_dir.join(tok).parent() {
                    include_dirs.push(normalize_path_str(p));
                }
            }
        }
        i += 1;
    }

    Some(ScannedFilelist {
        path: normalize_path_str(path),
        include_dirs,
        defines,
        rtl_files,
        sub_filelists,
    })
}

pub fn scan_workspace(root: &Path, extra_files: &[PathBuf]) -> Result<WorkspaceScanOutput, String> {
    if !root.exists() {
        return Err(format!("Scan root does not exist: {}", root.display()));
    }
    let t0 = Instant::now();
    let files = collect_workspace_files(root, extra_files);

    enum ParsedEntry {
        Rtl(String, ScannedRtlMeta, Vec<ScannedModule>),
        Header(String, ScannedRtlMeta),
        Data(String),
        Python(String, Option<ScannedPythonTb>),
        Filelist(String, Option<ScannedFilelist>),
    }

    let entries: Vec<ParsedEntry> = files
        .par_iter()
        .filter_map(|p| {
            let p_str = normalize_path_str(p);
            match classify_file(p) {
                FileKind::Rtl => {
                    let (meta, mods) = parse_rtl_file(p, false)?;
                    Some(ParsedEntry::Rtl(p_str, meta, mods))
                }
                FileKind::Header => {
                    let (meta, _) = parse_rtl_file(p, true)?;
                    Some(ParsedEntry::Header(p_str, meta))
                }
                FileKind::Data => Some(ParsedEntry::Data(p_str)),
                FileKind::Python => Some(ParsedEntry::Python(p_str, parse_python_tb(p))),
                FileKind::Filelist => Some(ParsedEntry::Filelist(p_str, parse_filelist(p))),
                FileKind::Other => None,
            }
        })
        .collect();

    let mut rtl_files = Vec::new();
    let mut header_files = Vec::new();
    let mut data_files = Vec::new();
    let mut python_files = Vec::new();
    let mut filelist_files = Vec::new();
    let mut rtl_meta = Vec::new();
    let mut python_tbs = Vec::new();
    let mut filelists = Vec::new();
    let mut modules = Vec::new();

    for entry in entries {
        match entry {
            ParsedEntry::Rtl(p, meta, mods) => {
                rtl_files.push(p);
                rtl_meta.push(meta);
                modules.extend(mods);
            }
            ParsedEntry::Header(p, meta) => {
                header_files.push(p);
                rtl_meta.push(meta);
            }
            ParsedEntry::Data(p) => data_files.push(p),
            ParsedEntry::Python(p, tb) => {
                python_files.push(p);
                if let Some(t) = tb {
                    if t.test_count > 0 || t.has_cocotb || t.has_pyuvm {
                        python_tbs.push(t);
                    }
                }
            }
            ParsedEntry::Filelist(p, fl) => {
                filelist_files.push(p);
                if let Some(f) = fl {
                    filelists.push(f);
                }
            }
        }
    }

    let scan_ms = t0.elapsed().as_secs_f64() * 1000.0;
    Ok(WorkspaceScanOutput {
        scan_ms,
        root: normalize_path_str(root),
        rtl_files,
        header_files,
        data_files,
        python_files,
        filelist_files,
        rtl_meta,
        python_tbs,
        filelists,
        modules,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    #[test]
    fn test_scan_workspace_hier_tb_comments_and_extra() {
        let stamp = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
        let dir = std::env::temp_dir().join(format!("sp_scan_test_{stamp}"));
        let rtl_dir = dir.join("rtl");
        let tb_dir = dir.join("dv");
        let ext_dir = std::env::temp_dir().join(format!("sp_scan_ext_{stamp}"));
        fs::create_dir_all(&rtl_dir).unwrap();
        fs::create_dir_all(&tb_dir).unwrap();
        fs::create_dir_all(&ext_dir).unwrap();

        fs::write(
            rtl_dir.join("defs.svh"),
            "`define DATA_W 32\n",
        )
        .unwrap();
        fs::write(
            rtl_dir.join("bus_pkg.sv"),
            "package bus_pkg;\n  typedef logic [31:0] word_t;\nendpackage\n",
        )
        .unwrap();
        fs::write(
            rtl_dir.join("leaf.v"),
            "module leaf(clk, rst_n, d, q);\n  input clk, rst_n;\n  input [7:0] d;\n  output reg [7:0] q;\n  always @(posedge clk) q <= d;\nendmodule\n",
        )
        .unwrap();
        fs::write(
            rtl_dir.join("top.sv"),
            "`include \"defs.svh\"\n/* module bogus_in_comment(); endmodule */\nimport bus_pkg::*;\nmodule top #(parameter W = 8) (input logic clk, input logic rst_n, input logic [W-1:0] din, output logic [W-1:0] dout);\n  string msg = \"module bogus_in_string(); endmodule\";\n  leaf #() u_leaf (.clk(clk), .rst_n(rst_n), .d(din), .q(dout));\nendmodule\n",
        )
        .unwrap();
        fs::write(
            tb_dir.join("smoke_verify.sv"),
            "module smoke_verify;\n  logic clk = 0;\n  top u_dut (.clk(clk), .rst_n(1'b1), .din(8'h1), .dout());\n  initial begin\n    $dumpfile(\"wave.fst\");\n    #20 $finish;\n  end\nendmodule\n",
        )
        .unwrap();
        fs::write(
            tb_dir.join("test_top.py"),
            "import cocotb\nimport pyuvm\n@cocotb.test()\nasync def smoke(dut): pass\n@pyuvm.test()\nclass SmokeUvm: pass\n",
        )
        .unwrap();
        fs::write(rtl_dir.join("prog.hex"), "DEADBEEF\n").unwrap();
        fs::write(dir.join("files.f"), "+incdir+rtl\nrtl/bus_pkg.sv\nrtl/leaf.v\nrtl/top.sv\n").unwrap();

        let ext_tb = ext_dir.join("custom_ext_tb.sv");
        fs::write(
            &ext_tb,
            "module custom_ext_tb;\n  initial $finish;\nendmodule\n",
        )
        .unwrap();

        let out = scan_workspace(&dir, &[ext_tb.clone()]).unwrap();
        assert_eq!(out.rtl_files.len(), 5);
        assert_eq!(out.header_files.len(), 1);
        assert_eq!(out.data_files.len(), 1);
        assert_eq!(out.filelist_files.len(), 1);
        assert_eq!(out.python_tbs.len(), 1);
        assert_eq!(out.python_tbs[0].test_count, 2);
        assert!(out.python_tbs[0].has_cocotb && out.python_tbs[0].has_pyuvm);

        // Bogus modules in comment / string must be ignored
        assert!(!out.modules.iter().any(|m| m.name.contains("bogus")));

        let pkg = out.modules.iter().find(|m| m.name == "bus_pkg").unwrap();
        assert!(pkg.is_package);

        let top = out.modules.iter().find(|m| m.name == "top").unwrap();
        assert!(!top.is_testbench);
        assert_eq!(top.ports.len(), 4);
        assert_eq!(top.instantiations.len(), 1);
        assert_eq!(top.instantiations[0].module_name, "leaf");
        assert_eq!(top.instantiations[0].instance_name, "u_leaf");
        assert!(top.packages_used.contains(&"bus_pkg".to_string()));

        let leaf = out.modules.iter().find(|m| m.name == "leaf").unwrap();
        assert_eq!(leaf.ports.iter().find(|p| p.name == "q").unwrap().direction, "output");
        assert_eq!(leaf.ports.iter().find(|p| p.name == "q").unwrap().width, "[7:0]");

        let sv_tb = out.modules.iter().find(|m| m.name == "smoke_verify").unwrap();
        assert!(sv_tb.is_testbench);
        assert!(sv_tb.has_dumpfile && sv_tb.has_finish && sv_tb.has_initial);

        let ext_mod = out.modules.iter().find(|m| m.name == "custom_ext_tb").unwrap();
        assert!(ext_mod.is_testbench);

        let _ = fs::remove_dir_all(&dir);
        let _ = fs::remove_dir_all(&ext_dir);
    }
}
