// Fonctions pures de Clipz (noms de fichiers, arguments ffmpeg, détection des moments forts…).
use regex::Regex;
use std::sync::LazyLock;

static BAD_CHARS: LazyLock<Regex> = LazyLock::new(|| Regex::new(r#"[<>:"/\\|?*\x00-\x1f]"#).unwrap());
static TRAIL: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"[. ]+$").unwrap());
static RESERVED: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)^(con|prn|aux|nul|com\d|lpt\d)$").unwrap());

/// Nom de dossier Windows valide (caractères interdits retirés).
pub fn safe_name(name: &str) -> String {
    let s = BAD_CHARS.replace_all(name, "");
    let s = TRAIL.replace(&s, "");
    let s: String = s.trim().chars().take(80).collect();
    if RESERVED.is_match(&s) { format!("{s}_") } else { s }
}

/// « Rocket League 2026-09-28 21-14-03.mp4 »
pub fn clip_name(game: &str, ext: &str) -> String {
    let g = safe_name(game);
    let g = if g.is_empty() { "Clip".to_string() } else { g };
    format!("{g} {}.{ext}", chrono::Local::now().format("%Y-%m-%d %H-%M-%S"))
}

pub fn is_media(f: &str) -> bool {
    let l = f.to_lowercase();
    l.ends_with(".mp4") || l.ends_with(".webm") || l.ends_with(".png")
}
pub fn is_png(f: &str) -> bool { f.to_lowercase().ends_with(".png") }

/// Nom lisible du jeu au premier plan : description du programme, sinon titre de la fenêtre, sinon nom du processus.
pub fn game_label(desc: &str, title: &str, proc_name: &str) -> String {
    static BAD: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)^(explorer|history clips|clipz|electron|desktop|program manager|msedgewebview2)$").unwrap());
    for v in [desc, title, proc_name] {
        let s = v.trim();
        if !s.is_empty() && !BAD.is_match(s) && s.chars().count() <= 60 { return s.to_string(); }
    }
    "Bureau".into()
}

/// Réglages d'encodage H.264 : carte graphique (NVIDIA, Intel, AMD) si elle est là, sinon processeur.
pub fn enc_args(enc: &str) -> Vec<String> {
    let v: &[&str] = match enc {
        "h264_nvenc" => &["-c:v", "h264_nvenc", "-preset", "p4", "-rc", "vbr", "-cq", "19", "-b:v", "0", "-pix_fmt", "yuv420p"],
        "h264_qsv" => &["-c:v", "h264_qsv", "-global_quality", "20"],
        "h264_amf" => &["-c:v", "h264_amf", "-quality", "balanced", "-rc", "cqp", "-qp_i", "18", "-qp_p", "20", "-pix_fmt", "yuv420p"],
        _ => &["-c:v", "libx264", "-preset", "veryfast", "-crf", "18", "-pix_fmt", "yuv420p"],
    };
    v.iter().map(|s| s.to_string()).collect()
}

pub fn s<I: IntoIterator<Item = T>, T: Into<String>>(v: I) -> Vec<String> { v.into_iter().map(Into::into).collect() }

#[derive(Default, Clone)]
pub struct Mp4Opts { pub start: Option<f64>, pub end: Option<f64>, pub reencode: bool, pub fixup: bool, pub enc: String, pub game_volume: f64, pub all_audio: bool }

/// Remise en MP4 (durée et avance rapide corrects), avec ou sans découpe.
pub fn ffmpeg_args(src: &str, out: &str, o: &Mp4Opts) -> Vec<String> {
    let mut a = if o.fixup { s(["-y", "-fflags", "+genpts+discardcorrupt", "-err_detect", "ignore_err"]) } else { s(["-y"]) };
    if let Some(st) = o.start { a.extend(s(["-ss".to_string(), st.max(0.0).to_string()])); }
    a.extend(s(["-i", src]));
    if let Some(e) = o.end { a.extend(s(["-t".to_string(), (e - o.start.unwrap_or(0.0)).max(0.5).to_string()])); }
    a.extend(s(["-map", "0:v:0", "-map", if o.all_audio { "0:a?" } else { "0:a:0?" }]));
    if o.reencode { a.extend(enc_args(if o.enc.is_empty() { "libx264" } else { &o.enc })); a.extend(s(["-vf", "setpts=PTS-STARTPTS", "-fps_mode", "vfr"])); }
    else { a.extend(s(["-c:v", "copy"])); }
    let gv = o.game_volume.clamp(0.0, 2.0);
    let af = format!("asetpts=PTS-STARTPTS,aresample=48000:async=1:first_pts=0,volume={gv}{}", if gv > 1.0 { ",alimiter=limit=0.95:level=false:latency=true" } else { "" });
    a.extend(s(["-af".to_string(), af]));
    a.extend(s(["-c:a", "aac", "-b:a", "320k", "-ar", "48000", "-disposition:a:0", "default", "-movflags", "+faststart", out]));
    a
}

/// Micro plus propre : coupe le grondement (< 80 Hz) puis réduction de bruit RNNoise.
pub fn mic_clean(model: Option<&str>) -> String {
    match model {
        Some(m) => format!("highpass=f=80,arnndn=m='{}',", m.replace('\\', "/").replace('\'', "\\'").replace(':', "\\:")),
        None => String::new(),
    }
}

pub struct AudioIn { pub file: String, pub kind: &'static str, pub delta: f64, pub volume: f64, pub clean: Option<String> }

/// Vidéo native inchangée, audio PC/micro recalés sur leur démarrage respectif.
pub fn native_mix_args(video: &str, audio: &[AudioIn], out: &str, duration: f64, hevc: bool) -> Vec<String> {
    let mut args = s(["-y", "-i", video]);
    let mut graph = vec![];
    let shift = |d: f64| if d >= 0.0 { format!("adelay={}:all=1", (d * 1000.0).round() as i64) } else { format!("atrim=start={:.3},asetpts=PTS-STARTPTS", -d) };
    for (i, a) in audio.iter().enumerate() {
        args.extend(s(["-i", &a.file]));
        let tag = if a.kind == "mic" { "mic" } else { "game" };
        let clean = if a.kind == "mic" { mic_clean(a.clean.as_deref()) } else { String::new() };
        graph.push(format!("[{}:a:0]asetpts=PTS-STARTPTS,{},aresample=48000,apad,asplit[raw{i}][{tag}];[raw{i}]{clean}volume={}[a{i}]", i + 1, shift(a.delta), a.volume));
    }
    if !audio.is_empty() {
        let ins: String = (0..audio.len()).map(|i| format!("[a{i}]")).collect();
        graph.push(format!("{ins}amix=inputs={}:duration=longest:normalize=0,alimiter=limit=0.95:level=false:latency=true[mix]", audio.len()));
        args.extend(s(["-filter_complex".to_string(), graph.join(";")]));
        args.extend(s(["-map", "0:v:0", "-map", "[mix]", "-c:a", "aac", "-b:a", "320k", "-ar", "48000", "-disposition:a:0", "default", "-metadata:s:a:0", "title=Jeu + micro"]));
        let vol = |k: &str| audio.iter().find(|a| a.kind == k).map(|a| a.volume).unwrap_or(1.0);
        args.extend(s(["-metadata".to_string(), mix_tag(vol("game"), vol("mic"))]));
        let mut track = 1;
        for (kind, title) in [("mic", "Micro seul"), ("game", "Jeu + musique seuls")] {
            if audio.iter().any(|a| a.kind == kind) {
                args.extend(s(["-map".to_string(), format!("[{kind}]"), format!("-disposition:a:{track}"), "0".into(), format!("-metadata:s:a:{track}"), format!("title={title}")]));
                track += 1;
            }
        }
    } else {
        args.extend(s(["-map", "0:v:0", "-an"]));
    }
    args.extend(s(["-c:v", "copy"]));
    if hevc { args.extend(s(["-tag:v", "hvc1"])); }
    args.extend(s(["-t".to_string(), format!("{duration:.3}"), "-movflags".into(), "+faststart".into(), out.into()]));
    args
}

/// Volumes du mélange, notés dans le fichier : le lecteur repart des bons réglages.
fn mix_tag(game: f64, mic: f64) -> String { format!("comment=clipz-son {:.0} {:.0}", game * 100.0, mic * 100.0) }
/// Refait le son d'un clip (pistes : mélange, micro, jeu) sans toucher à l'image ni aux pistes d'origine.
pub fn remix_args(src: &str, out: &str, game: f64, mic: f64, clean: Option<&str>) -> Vec<String> {
    s(["-y".to_string(), "-i".into(), src.into(), "-filter_complex".into(),
       format!("[0:a:2]aresample=48000,volume={game}[g];[0:a:1]aresample=48000,{}volume={mic}[m];[g][m]amix=inputs=2:duration=longest:normalize=0,alimiter=limit=0.95:level=false:latency=true[mix]", mic_clean(clean)),
       "-map".into(), "0:v:0".into(), "-map".into(), "[mix]".into(), "-map".into(), "0:a:1".into(), "-map".into(), "0:a:2".into(),
       "-c".into(), "copy".into(), "-c:a:0".into(), "aac".into(), "-b:a:0".into(), "320k".into(), "-ar:a:0".into(), "48000".into(), "-disposition:a:0".into(), "default".into(),
       "-metadata:s:a:0".into(), "title=Jeu + micro".into(), "-metadata".into(), mix_tag(game, mic), "-movflags".into(), "+faststart".into(), out.into()])
}
/// Les deux pistes seules (micro nettoyé comme dans le clip), pour écouter le mélange en direct.
pub fn stems_args(src: &str, game: &str, mic: &str, clean: Option<&str>) -> Vec<String> {
    s(["-y".to_string(), "-i".into(), src.into(), "-map".into(), "0:a:2".into(), "-c".into(), "copy".into(), "-movflags".into(), "+faststart".into(), game.into(),
       "-map".into(), "0:a:1".into(), "-af".into(), format!("{}aresample=48000", mic_clean(clean)), "-c:a".into(), "aac".into(), "-b:a".into(), "192k".into(), "-movflags".into(), "+faststart".into(), mic.into()])
}

/// GIF net (palette calculée sur le passage) : 15 i/s, 480 px de large, 15 s max.
pub fn gif_args(src: &str, out: &str, start: f64, end: Option<f64>) -> Vec<String> {
    let from = start.max(0.0);
    let dur = (end.unwrap_or(from + 15.0) - from).clamp(0.5, 15.0);
    s(["-y".to_string(), "-ss".into(), format!("{from:.3}"), "-t".into(), format!("{dur:.3}"), "-i".into(), src.into(), "-filter_complex".into(),
       "[0:v]fps=15,scale=480:-2:flags=lanczos,split[a][b];[a]palettegen=stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=4".into(), "-loop".into(), "0".into(), out.into()])
}

/// MP4 sous la limite d'envoi Discord (10 Mo sans Nitro) : débit calculé sur la durée.
pub fn compress_args(src: &str, out: &str, dur: f64, factor: f64) -> Vec<String> {
    let audio = 128i64;
    let total = ((9.5 * 8192.0 * factor) / dur.max(1.0)).floor() as i64;
    let video = (total - audio).max(250);
    let height = if video < 1800 { 720 } else { 1080 };
    s(["-y".to_string(), "-i".into(), src.into(), "-map".into(), "0:v:0".into(), "-map".into(), "0:a:0?".into(), "-vf".into(), format!("scale=-2:'min({height},ih)'"),
       "-c:v".into(), "libx264".into(), "-preset".into(), "faster".into(), "-b:v".into(), format!("{video}k"), "-maxrate".into(), format!("{video}k"), "-bufsize".into(), format!("{}k", video * 2),
       "-pix_fmt".into(), "yuv420p".into(), "-c:a".into(), "aac".into(), "-b:a".into(), format!("{audio}k"), "-ac".into(), "2".into(), "-movflags".into(), "+faststart".into(), out.into()])
}

/// Raccourci valable : touche seule (F1-F24, Impr. écran…) ou n'importe quelle touche avec Ctrl/Alt/Maj.
pub fn valid_accel(accel: &str) -> bool {
    static KEY: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^([A-Z0-9]|F([1-9]|1\d|2[0-4])|Space|Tab|Up|Down|Left|Right|PrintScreen|Insert|Delete|Home|End|PageUp|PageDown|num[0-9]|numdec|numadd|numsub|nummult|numdiv|Plus|[;=,\-./`'\[\]\\])$").unwrap());
    static PLAIN: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^[A-Z0-9]$|^(Space|Tab)$").unwrap());
    let mut parts: Vec<&str> = accel.split('+').collect();
    let Some(k) = parts.pop() else { return false };
    let mut seen = std::collections::HashSet::new();
    KEY.is_match(k) && parts.iter().all(|m| ["CommandOrControl", "Alt", "Shift"].contains(m) && seen.insert(*m)) && (!parts.is_empty() || !PLAIN.is_match(k))
}

/// Raccourci au format attendu par le plugin (Ctrl à la place de CommandOrControl, touches du pavé).
pub fn to_shortcut(accel: &str) -> String {
    accel.split('+').map(|p| match p {
        "CommandOrControl" => "Control".to_string(),
        "Plus" => "Equal".to_string(),
        k if k.starts_with("num") && k.len() == 4 => format!("Numpad{}", &k[3..]),
        "numdec" => "NumpadDecimal".into(), "numadd" => "NumpadAdd".into(), "numsub" => "NumpadSubtract".into(),
        "nummult" => "NumpadMultiply".into(), "numdiv" => "NumpadDivide".into(),
        k => k.to_string(),
    }).collect::<Vec<_>>().join("+")
}

/// Nom à chercher sur Steam pour l'image du jeu. FiveM = GTA V.
pub fn art_term(name: &str) -> String {
    static P: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)\(.*?\)|[®™]|\bby\b.*$").unwrap());
    static WS: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\s+").unwrap());
    static SKIP: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)^(clip|clips|clipz|bureau|capture|captures|history clips|history launcher)$").unwrap());
    static GTA: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)fivem|gta ?v|grand theft auto v").unwrap());
    let s = P.replace_all(name, "");
    let s = WS.replace_all(&s, " ").trim().to_string();
    if SKIP.is_match(&s) { return String::new(); }
    if GTA.is_match(&s) { "Grand Theft Auto V".into() } else { s }
}

/// Le résultat Steam est-il bien ce jeu ? (noms comparés sans accents, espaces ni ponctuation)
pub fn art_match(term: &str, name: &str) -> bool {
    let n = |v: &str| -> String { v.chars().filter_map(|c| { let c = strip_accent(c); c.is_ascii_alphanumeric().then(|| c.to_ascii_lowercase()) }).collect() };
    let (a, b) = (n(term), n(name));
    a.len() >= 3 && b.len() >= 3 && (a == b || b.starts_with(&a) || a.starts_with(&b))
}
fn strip_accent(c: char) -> char {
    match c {
        'à' | 'á' | 'â' | 'ä' | 'ã' | 'å' => 'a', 'é' | 'è' | 'ê' | 'ë' => 'e', 'î' | 'ï' | 'í' | 'ì' => 'i',
        'ô' | 'ö' | 'ó' | 'ò' | 'õ' => 'o', 'û' | 'ü' | 'ú' | 'ù' => 'u', 'ç' => 'c', 'ñ' => 'n',
        'À' | 'Á' | 'Â' | 'Ä' => 'A', 'É' | 'È' | 'Ê' | 'Ë' => 'E', 'Î' | 'Ï' => 'I', 'Ô' | 'Ö' => 'O', 'Û' | 'Ü' => 'U', 'Ç' => 'C',
        c => c,
    }
}

/// Active l'API officielle Stats de Rocket League dans son fichier ini.
pub struct StatsIni { pub text: String, pub web_port: i64, pub changed: bool }
pub fn enable_stats_ini(text: &str) -> StatsIni {
    const SEC: &str = "[TAGame.MatchStatsExporter_TA]";
    let mut lines: Vec<String> = text.split('\n').map(|l| l.trim_end_matches('\r').to_string()).collect();
    let mut at = lines.iter().position(|l| l.trim().eq_ignore_ascii_case(SEC));
    if at.is_none() {
        if lines.last().map(|l| !l.trim().is_empty()).unwrap_or(false) { lines.push(String::new()); }
        lines.push(SEC.into()); at = Some(lines.len() - 1);
    }
    let at = at.unwrap();
    let end = lines.iter().enumerate().position(|(i, l)| i > at && l.trim_start().starts_with('[')).unwrap_or(lines.len());
    let key = |l: &str| l.split('=').next().unwrap_or("").trim().to_lowercase();
    let get = |k: &str| -> Option<i64> { lines[at + 1..end].iter().find(|x| key(x) == k.to_lowercase()).and_then(|l| l.split('=').nth(1)).and_then(|v| v.trim().parse().ok()) };
    let pos = |v: Option<i64>, d: i64| v.filter(|x| *x > 0).unwrap_or(d);
    let rate = pos(get("PacketSendRate"), 10);
    let port = pos(get("Port"), 49123);
    let mut web = pos(get("WebPort"), 49124);
    if web == port { web = port + 1; }
    let changed = !(get("PacketSendRate").unwrap_or(0) > 0 && get("WebPort").unwrap_or(0) > 0);
    let body: Vec<String> = lines[at + 1..end].iter().filter(|x| !["packetsendrate", "port", "webport"].contains(&key(x).as_str())).cloned().collect();
    let mut out: Vec<String> = lines[..=at].to_vec();
    out.extend([format!("PacketSendRate={rate}"), format!("Port={port}"), format!("WebPort={web}")]);
    out.extend(body);
    out.extend(lines[end..].iter().cloned());
    let mut t = out.join("\r\n");
    while t.ends_with("\r\n") { t.truncate(t.len() - 2); }
    t.push_str("\r\n");
    StatsIni { text: t, web_port: web, changed }
}

/// Moments forts d'un clip : pics de son nets au-dessus du niveau habituel. Renvoie les secondes depuis le début.
pub fn find_peaks(levels: &[f64], step: f64) -> Vec<f64> {
    let (max, gap, rise) = (4usize, 5.0, 10.0);
    let v: Vec<f64> = levels.iter().map(|x| if x.is_finite() { x.max(-90.0) } else { -90.0 }).collect();
    if v.len() < 30 { return vec![]; }
    let w = ((0.5 / step).round() as usize).max(1);
    let smooth: Vec<f64> = (0..v.len()).map(|i| { let s = &v[i.saturating_sub(w)..(i + w + 1).min(v.len())]; s.iter().sum::<f64>() / s.len() as f64 }).collect();
    let mut sorted = smooth.clone(); sorted.sort_by(|a, b| a.partial_cmp(b).unwrap());
    let limit = (sorted[sorted.len() / 2] + rise).max(-70.0);
    let mut cand: Vec<(f64, usize)> = smooth.iter().enumerate().filter(|(i, x)| **x >= limit && **x >= *smooth.get(i.wrapping_sub(1)).unwrap_or(&-99.0) && **x >= *smooth.get(i + 1).unwrap_or(&-99.0)).map(|(i, x)| (*x, i)).collect();
    cand.sort_by(|a, b| b.0.partial_cmp(&a.0).unwrap());
    let mut out: Vec<f64> = vec![];
    for (_, i) in cand { let t = i as f64 * step; if out.iter().all(|o| (o - t).abs() >= gap) { out.push(t); } if out.len() >= max { break; } }
    out.sort_by(|a, b| a.partial_cmp(b).unwrap());
    out.into_iter().map(|t| (t * 10.0).round() / 10.0).collect()
}

/// Paramètres de capture native : Desktop Duplication + encodeur matériel, image gardée sur la carte graphique.
pub struct CaptureOpts { pub height: i64, pub fps: i64, pub enc: String, pub width: i64, pub source_height: i64, pub adapter: u32, pub output: u32, pub quality: String, pub mode: String }
pub const CAPTURE_MODES: [&str; 3] = ["gpu", "gpu-basic", "legacy"];
pub fn native_capture_args(o: &CaptureOpts) -> Result<Vec<String>, String> {
    const HW: [&str; 6] = ["h264_nvenc", "h264_amf", "h264_qsv", "hevc_nvenc", "hevc_amf", "hevc_qsv"];
    if !HW.contains(&o.enc.as_str()) { return Err("Encodeur matériel indisponible".into()); }
    let fps = if [30, 60, 120].contains(&o.fps) { o.fps } else { 60 };
    let height = if [0, 720, 1080, 1440].contains(&o.height) { o.height } else { 1080 };
    let (sw, sh) = (o.width as f64, o.source_height as f64);
    let scale = if height > 0 { 1f64.min(height as f64 / sh).min((height as f64 * 16.0 / 9.0) / sw) } else { 1.0 };
    let w = (((sw * scale) / 2.0).floor() as i64 * 2).max(2);
    let h = (((sh * scale) / 2.0).floor() as i64 * 2).max(2);
    let ultra = o.quality == "ultra"; let high = o.quality != "standard";
    let hevc = o.enc.starts_with("hevc"); let vendor = o.enc.split('_').nth(1).unwrap_or("");
    let base: f64 = if h > 1080 { if high { 64.0 } else { 40.0 } } else if h > 720 { if high { 40.0 } else { 24.0 } } else if high { 20.0 } else { 12.0 };
    let rate = (base * if fps == 30 { 0.65 } else if fps == 120 { 1.5 } else { 1.0 }).round() as i64;
    let resize = w != o.width || h != o.source_height;
    let grab = format!("ddagrab=output_idx={}:framerate={fps}:draw_mouse=1", o.output);
    let gpu = o.mode != "legacy";
    let filters = if gpu {
        format!("{grab}{}{}", if resize || vendor != "nvenc" { format!(",scale_d3d11=width={w}:height={h}:format=nv12") } else { String::new() }, if vendor == "qsv" { ",hwmap=derive_device=qsv,format=qsv" } else { "" })
    } else {
        format!("{grab}{}", if vendor == "nvenc" && !resize { String::new() } else { format!(",hwdownload,format=bgra{},format=nv12", if resize { format!(",scale={w}:{h}:flags=bicubic") } else { String::new() }) })
    };
    let (encoder, bitrate): (Vec<String>, Vec<String>) = if ultra {
        let target = (rate as f64 * 1.25).round() as i64; let peak = (rate as f64 * 1.9).round() as i64;
        let bitrate = match vendor { "qsv" => vec![], "nvenc" => s(["-b:v".to_string(), "0".into(), "-maxrate".into(), format!("{peak}M"), "-bufsize".into(), format!("{}M", peak * 2)]),
            _ => s(["-b:v".to_string(), format!("{target}M"), "-maxrate".into(), format!("{peak}M"), "-bufsize".into(), format!("{}M", peak * 2)]) };
        let encoder = match vendor {
            "nvenc" => s(["-preset", "p4", "-tune", "hq", "-rc", "vbr", "-cq", "17", "-spatial-aq", "1", "-aq-strength", "8"]),
            "amf" => { let mut e = s(["-quality", if h > 1080 || fps > 60 { "balanced" } else { "quality" }, "-rc", "vbr_peak", "-vbaq", "1", "-preanalysis", "0"]); if o.mode == "gpu" { e.extend(s(["-high_motion_quality_boost_enable", "1"])); } e }
            _ => s(["-preset", "veryfast", "-global_quality", "20"]),
        };
        (encoder, bitrate)
    } else {
        let bitrate = s(["-b:v".to_string(), format!("{rate}M"), "-maxrate".into(), format!("{}M", rate * 2), "-bufsize".into(), format!("{}M", rate * 2)]);
        let encoder = match vendor {
            "nvenc" => s(["-preset", "p3", "-tune", "hq", "-rc", "vbr", "-cq", if high { "16" } else { "18" }]),
            "amf" => s(["-quality", "balanced", "-rc", "vbr_peak", "-vbaq", if high { "1" } else { "0" }, "-preanalysis", "0"]),
            _ => s(["-preset", "veryfast"]),
        };
        (encoder, bitrate)
    };
    let mut a = s(["-hide_banner", "-loglevel", "warning", "-stats_period", "1", "-progress", "pipe:2", "-nostats", "-init_hw_device"]);
    a.push(format!("d3d11va=desktop:{}", o.adapter));
    a.extend(s(["-filter_hw_device", "desktop", "-f", "lavfi", "-i"])); a.push(filters);
    a.extend(s(["-an", "-c:v"])); a.push(o.enc.clone()); a.extend(encoder);
    a.extend(s(["-profile:v", if hevc { "main" } else { "high" }])); a.extend(bitrate);
    a.extend(s(["-g".to_string(), fps.to_string(), "-bf".into(), "0".into(), "-fps_mode".into(), "cfr".into(), "-f".into(), "matroska".into(), "-cluster_time_limit".into(), "1000".into(), "-cluster_size_limit".into(), "16777216".into(), "-flush_packets".into(), "1".into(), "pipe:1".into()]));
    Ok(a)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test] fn pretty() {
        assert_eq!(crate::gallery::pretty_name("Rocket League 2026-12-21 21-14-03-ab12cd.mp4"), "Clip de 21h14");
        assert_eq!(crate::gallery::pretty_name("Rocket League 2026-12-21 21-14-03 (session)-ab12cd.mp4"), "Clip de 21h14 · session");
        assert_eq!(crate::gallery::pretty_name("Fortnite 2026-12-21 09-05-00.png"), "Capture de 09h05");
    }
    #[test] fn names() {
        assert_eq!(safe_name("Rocket: League?"), "Rocket League");
        assert_eq!(safe_name("con"), "con_");
        assert_eq!(game_label("", "Rocket League (64-bit, DX11)", "RocketLeague"), "Rocket League (64-bit, DX11)");
        assert_eq!(game_label("explorer", "", ""), "Bureau");
    }
    #[test] fn accel() {
        assert!(valid_accel("F8")); assert!(valid_accel("CommandOrControl+F8")); assert!(!valid_accel("A")); assert!(valid_accel("Alt+A"));
        assert_eq!(to_shortcut("CommandOrControl+F8"), "Control+F8");
    }
    #[test] fn art() {
        assert_eq!(art_term("FiveM"), "Grand Theft Auto V"); assert_eq!(art_term("Bureau"), "");
        assert!(art_match("Rocket League", "Rocket League®")); assert!(!art_match("Chrome", "Rocket League"));
    }
    #[test] fn ini() {
        let r = enable_stats_ini("[Foo]\r\nA=1\r\n");
        assert!(r.changed); assert!(r.text.contains("WebPort=49124")); assert!(r.text.contains("[Foo]"));
        let r2 = enable_stats_ini(&r.text); assert!(!r2.changed);
    }
    #[test] fn peaks() {
        let mut l = vec![-40.0; 200]; for x in &mut l[100..106] { *x = -5.0; }
        let p = find_peaks(&l, 0.1); assert_eq!(p.len(), 1); assert!((p[0] - 10.2).abs() < 0.6);
    }
    /// Vrai aller-retour ffmpeg (sauté si ffmpeg n'est pas là) : mélange → nouveau mélange → découpe, 3 pistes gardées.
    #[test] fn sound() {
        let d = std::env::temp_dir().join(format!("clipz-test-{}", std::process::id())); std::fs::create_dir_all(&d).unwrap();
        let f = |n: &str| d.join(n).to_string_lossy().to_string();
        let run = |a: &[String]| std::process::Command::new("ffmpeg").args(a).output();
        if run(&s(["-y", "-f", "lavfi", "-i", "testsrc=d=4:s=320x240:r=30", "-pix_fmt", "yuv420p", &f("v.mkv")])).map(|o| !o.status.success()).unwrap_or(true) { return; }
        for (n, hz) in [("g.mka", 300), ("m.mka", 2000)] { run(&s(["-y".to_string(), "-f".into(), "lavfi".into(), "-i".into(), format!("sine=frequency={hz}:duration=4"), f(n)])).unwrap(); }
        let ok = |a: Vec<String>| { let o = run(&a).unwrap(); assert!(o.status.success(), "{}", String::from_utf8_lossy(&o.stderr)); };
        let info = |n: &str| String::from_utf8_lossy(&run(&s(["-i", &f(n)])).unwrap().stderr).to_string();
        let au = |file: &str, kind| AudioIn { file: f(file), kind, delta: 0.0, volume: 1.0, clean: None };
        ok(native_mix_args(&f("v.mkv"), &[au("g.mka", "game"), au("m.mka", "mic")], &f("clip.mp4"), 4.0, false));
        assert!(info("clip.mp4").contains("clipz-son 100 100"));
        ok(remix_args(&f("clip.mp4"), &f("re.mp4"), 0.5, 0.0, None));
        let i = info("re.mp4"); assert!(i.contains("clipz-son 50 0"), "{i}"); assert_eq!(i.matches("Audio:").count(), 3);
        // Micro à 0 : le 2000 Hz disparaît du mélange mais reste dans sa piste.
        let peak = |track: &str| { let o = String::from_utf8_lossy(&run(&s(["-i", &f("re.mp4"), "-map", track, "-af", "highpass=f=1500,highpass=f=1500,volumedetect", "-f", "null", "-"])).unwrap().stderr).to_string(); Regex::new(r"max_volume: ([-\d.]+)").unwrap().captures(&o).unwrap()[1].parse::<f64>().unwrap() };
        assert!(peak("0:a:0") < peak("0:a:1") - 15.0, "{} {}", peak("0:a:0"), peak("0:a:1"));
        ok(stems_args(&f("re.mp4"), &f("g.m4a"), &f("m.m4a"), None));
        ok(ffmpeg_args(&f("re.mp4"), &f("cut.mp4"), &Mp4Opts { start: Some(1.0), end: Some(3.0), reencode: true, game_volume: 1.0, all_audio: true, ..Default::default() }));
        let i = info("cut.mp4"); assert_eq!(i.matches("Audio:").count(), 3); assert!(i.contains("clipz-son 50 0")); assert!(i.contains("Duration: 00:00:02"), "{i}");
        let _ = std::fs::remove_dir_all(&d);
    }
    #[test] fn capture() {
        let a = native_capture_args(&CaptureOpts { height: 1080, fps: 60, enc: "h264_nvenc".into(), width: 2560, source_height: 1440, adapter: 0, output: 1, quality: "ultra".into(), mode: "gpu".into() }).unwrap();
        assert!(a.iter().any(|x| x.contains("ddagrab=output_idx=1") && x.contains("width=1920:height=1080")));
        assert!(native_capture_args(&CaptureOpts { height: 1080, fps: 60, enc: "libx264".into(), width: 1920, source_height: 1080, adapter: 0, output: 0, quality: "ultra".into(), mode: "gpu".into() }).is_err());
    }
}
