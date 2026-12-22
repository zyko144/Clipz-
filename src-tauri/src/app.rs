// Cœur de Clipz : réglages, jeu au premier plan, replay, sauvegarde des clips, galerie.
use crate::capture::{self, Audio, Native};
use crate::core::{self, s, AudioIn, CaptureOpts, CAPTURE_MODES};
use crate::media;
use crate::pad::{self, Pads};
use crate::replay::{Profile, ReplayBuffer};
use crate::win::{self, Rect};
use serde_json::{json, Map, Value};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, Manager};

pub fn now_ms() -> f64 { SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as f64).unwrap_or(0.0) }
pub fn uuid() -> String { uuid::Uuid::new_v4().to_string() }
pub fn short() -> String { uuid()[..6].to_string() }

pub struct Session { pub buffer: Arc<ReplayBuffer>, pub game: String, pub at: f64 }
#[derive(Default)]
pub struct Rec {
    pub state: String, pub buffer: Option<Arc<ReplayBuffer>>, pub prev: Option<(Arc<ReplayBuffer>, Instant)>,
    pub native: Option<Native>, pub audio: Vec<Audio>, pub generation: u64, pub display: Option<Rect>,
    pub session: Option<Session>, pub stats: Option<Value>, pub failure: Option<String>, pub pads: Option<Pads>,
    pub backend: String, pub stable_at: Option<Instant>, pub recover_attempts: u32,
}

pub struct App {
    pub handle: AppHandle,
    pub data: PathBuf,
    pub st: Mutex<Map<String, Value>>,
    pub rec: Mutex<Rec>,
    pub fg: Mutex<win::Fg>,
    pub fg_game: Mutex<String>,
    pub tokens: Mutex<HashMap<String, PathBuf>>,
    pub pending: Mutex<BTreeMap<String, Value>>,
    pub locks: Mutex<HashSet<String>>,
    pub closing: AtomicBool,
    pub saving: AtomicBool,
    pub starting: AtomicBool,
    pub restart_serial: AtomicU64,
    pub no_game_serial: AtomicU64,
    pub encoder: OnceLock<String>,
    pub hevc: OnceLock<String>,
    pub notice_serial: AtomicU64,
    pub hidden_serial: AtomicU64,
}
static APP: OnceLock<Arc<App>> = OnceLock::new();
pub fn app() -> &'static Arc<App> { APP.get().expect("Clipz pas démarré") }

fn defaults() -> Map<String, Value> {
    let v = json!({ "replay": true, "seconds": 30, "height": 1080, "fps": 60, "quality": "ultra", "codec": "h264", "audio": true, "hotClip": "F8", "hotShot": "F9", "hotMark": "F7", "hotRec": "F10", "hotReplay": "CommandOrControl+F8",
        "micClean": true, "padClip": true, "padButton": "touchpad", "autoGoal": false, "autoMore": false, "autoPeaks": true, "actions": {}, "markers": [], "autostart": true, "favs": [], "names": {},
        "source": "screen", "mic": false, "micVol": 100, "gameVol": 100, "onlyGame": true, "gamePriority": true, "maxGB": 0, "sound": true, "theme": "bleu", "art2": {}, "exes": {} });
    v.as_object().unwrap().clone()
}

// ---------- Réglages ----------
impl App {
    pub fn init(handle: AppHandle) -> Arc<App> {
        let data = handle.path().app_data_dir().unwrap_or_else(|_| std::env::temp_dir().join("Clipz"));
        let _ = std::fs::create_dir_all(&data);
        let mut st = defaults();
        let file = data.join("reglages.json");
        // Reprise des réglages de l'ancienne version (Electron) au premier lancement.
        let old = std::env::var("APPDATA").map(|a| PathBuf::from(a).join("History Clips").join("reglages.json")).ok();
        let text = std::fs::read_to_string(&file).ok().or_else(|| old.and_then(|o| std::fs::read_to_string(o).ok()));
        if let Some(Value::Object(m)) = text.and_then(|t| serde_json::from_str(&t).ok()) { for (k, v) in m { if k != "token" { st.insert(k, v); } } }
        // Plus de jaune : même bleu que Pulse.
        if st.get("theme").and_then(|v| v.as_str()) == Some("jaune") { st.insert("theme".into(), json!("bleu")); }
        // Les clips automatiques aux buts restent coupés (demande), les buts sont seulement marqués.
        if st.get("noAutoClip").is_none() { st.insert("autoGoal".into(), json!(false)); st.insert("autoMore".into(), json!(false)); st.insert("noAutoClip".into(), json!(true)); }
        let a = Arc::new(App {
            handle, data, st: Mutex::new(st), rec: Mutex::new(Rec { state: "off".into(), backend: "native".into(), ..Default::default() }),
            fg: Mutex::new(win::Fg::default()), fg_game: Mutex::new("Bureau".into()), tokens: Mutex::new(HashMap::new()), pending: Mutex::new(BTreeMap::new()),
            locks: Mutex::new(HashSet::new()), closing: AtomicBool::new(false), saving: AtomicBool::new(false), starting: AtomicBool::new(false),
            restart_serial: AtomicU64::new(0), no_game_serial: AtomicU64::new(0), encoder: OnceLock::new(), hevc: OnceLock::new(), notice_serial: AtomicU64::new(0), hidden_serial: AtomicU64::new(0),
        });
        let _ = APP.set(a.clone());
        a.save();
        a
    }
    pub fn save(&self) {
        let text = serde_json::to_string(&*self.st.lock().unwrap()).unwrap_or_default();
        let f = self.data.join("reglages.json"); let tmp = self.data.join("reglages.json.tmp");
        if std::fs::write(&tmp, text).is_ok() { let _ = std::fs::rename(tmp, f); }
    }
    pub fn get(&self, k: &str) -> Value { self.st.lock().unwrap().get(k).cloned().unwrap_or(Value::Null) }
    pub fn b(&self, k: &str) -> bool { self.get(k).as_bool().unwrap_or(false) }
    pub fn i(&self, k: &str) -> i64 { self.get(k).as_i64().or_else(|| self.get(k).as_f64().map(|f| f as i64)).unwrap_or(0) }
    pub fn str(&self, k: &str) -> String { self.get(k).as_str().unwrap_or("").to_string() }
    pub fn set(&self, k: &str, v: Value) { self.st.lock().unwrap().insert(k.into(), v); }
    pub fn root(&self) -> PathBuf {
        let d = self.str("dir");
        if !d.is_empty() { return PathBuf::from(d); }
        self.handle.path().video_dir().unwrap_or_else(|_| std::env::temp_dir()).join("History Clips")
    }
    pub fn emit(&self, ch: &str, v: Value) { let _ = self.handle.emit(ch, v); }
    /// Réglage d'un jeu (dossier du jeu) s'il en a un à lui, sinon le réglage général.
    pub fn game_get(&self, game: &str, k: &str) -> Value {
        let st = self.st.lock().unwrap();
        st.get("perGame").and_then(|g| g.get(game)).and_then(|g| g.get(k)).or_else(|| st.get(k)).cloned().unwrap_or(Value::Null)
    }
    pub fn game_i(&self, game: &str, k: &str) -> i64 { self.game_get(game, k).as_i64().unwrap_or(0) }
    pub fn changed(&self) { self.emit("clips:changed", Value::Null); }
    pub fn notify(&self, title: &str, body: &str) {
        use tauri_plugin_notification::NotificationExt;
        let _ = self.handle.notification().builder().title(title).body(body).show();
    }
    pub fn ffmpeg(&self) -> String {
        if let Ok(r) = self.handle.path().resource_dir() { for p in [r.join("bin").join("ffmpeg.exe"), r.join("ffmpeg.exe")] { if p.is_file() { return p.to_string_lossy().into(); } } }
        "ffmpeg".into()
    }
    pub fn clean_model(&self) -> Option<String> {
        if self.get("micClean") == json!(false) { return None; }
        self.handle.path().resource_dir().ok().map(|r| r.join("resources").join("sh.rnnn")).filter(|p| p.is_file()).map(|p| p.to_string_lossy().into())
    }
    pub fn markers_push(&self) {
        let mut st = self.st.lock().unwrap();
        let mut m: Vec<Value> = st.get("markers").and_then(|v| v.as_array().cloned()).unwrap_or_default();
        m.push(json!(now_ms())); let n = m.len(); if n > 500 { m.drain(..n - 500); }
        st.insert("markers".into(), Value::Array(m));
    }
}

// ---------- Jeu au premier plan : lu par Windows toutes les 2 s (aucun processus en plus) ----------
static SELF_APPS: std::sync::LazyLock<regex::Regex> = std::sync::LazyLock::new(|| regex::Regex::new(r"(?i)^(History Clips|Clipz|History Launcher|Pulse)$").unwrap());
pub fn in_game() -> bool {
    let a = app(); let fg = a.fg.lock().unwrap(); let g = a.fg_game.lock().unwrap();
    fg.full && *g != "Bureau" && !SELF_APPS.is_match(&g)
}
pub fn game_name() -> String { if in_game() { app().fg_game.lock().unwrap().clone() } else { "Bureau".into() } }

pub fn start_fg_watch() {
    std::thread::spawn(|| {
        let mut last = String::new();
        loop {
            let a = app();
            if a.closing.load(Ordering::SeqCst) { std::thread::sleep(Duration::from_secs(2)); continue; }
            if let Some(f) = win::foreground() {
                let key = format!("{}|{}|{}|{:?}", f.hwnd, f.pid, f.full, f.monitor);
                if key != last { last = key; on_foreground(f); }
            }
            std::thread::sleep(Duration::from_secs(2));
        }
    });
}
fn on_foreground(f: win::Fg) {
    let a = app();
    let was = in_game();
    let label = core::game_label(&f.desc, &f.title, &f.proc_name);
    let exe = f.exe.clone();
    *a.fg.lock().unwrap() = f;
    *a.fg_game.lock().unwrap() = label.clone();
    let game = in_game();
    if game && !exe.is_empty() { let mut st = a.st.lock().unwrap(); if let Some(Value::Object(m)) = st.get_mut("exes") { m.insert(core::safe_name(&label), json!(exe)); } }
    crate::net::rl_watch();
    if !a.b("replay") || (!a.b("onlyGame") && a.str("source") != "game") { return; }
    if game {
        a.no_game_serial.fetch_add(1, Ordering::SeqCst);
        free_window_in_game();
        let (running, display) = { let r = a.rec.lock().unwrap(); (r.native.is_some() || a.starting.load(Ordering::SeqCst), r.display) };
        let moved = a.str("source") == "screen" && display.is_some() && display != Some(game_display());
        if !running || moved { restart_replay(); } else { apply_profile(); }
    } else if was && a.b("onlyGame") {
        // Revenu sur le bureau : arrêt après 1 min (le replay rend sa mémoire et ne coûte plus rien).
        let serial = a.no_game_serial.fetch_add(1, Ordering::SeqCst) + 1;
        std::thread::spawn(move || { std::thread::sleep(Duration::from_secs(60)); let a = app(); if a.no_game_serial.load(Ordering::SeqCst) == serial && !in_game() { set_replay(false, true); } });
    }
}
fn wanted_profile() -> Profile {
    let (a, g) = (app(), core::safe_name(&game_name()));
    (a.game_i(&g, "seconds").max(5), a.game_i(&g, "height"), a.game_get(&g, "quality").as_str().unwrap_or("ultra").to_string())
}
/// Le jeu au premier plan a d'autres réglages que la capture en cours : elle repart avec les siens (jamais pendant une session).
pub fn apply_profile() {
    let want = wanted_profile();
    let differs = { let r = app().rec.lock().unwrap(); r.native.is_some() && r.session.is_none() && r.buffer.as_ref().map(|b| b.profile != want).unwrap_or(false) };
    if differs && in_game() { restart_replay(); }
}
/// En partie, la fenêtre de Clipz laissée derrière le jeu est libérée au bout d'1 min (rouverte d'un clic sur l'icône).
static FREE_SERIAL: AtomicU64 = AtomicU64::new(0);
fn free_window_in_game() {
    let serial = FREE_SERIAL.fetch_add(1, Ordering::SeqCst) + 1;
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_secs(60));
        if FREE_SERIAL.load(Ordering::SeqCst) != serial || !in_game() { return; }
        if let Some(w) = app().handle.get_webview_window("main") { if !w.is_focused().unwrap_or(true) { let _ = w.destroy(); } }
    });
}
pub fn game_display() -> Rect {
    let a = app();
    if in_game() { if let Some(m) = a.fg.lock().unwrap().monitor { return m; } }
    win::primary_monitor()
}

// ---------- Encodeurs : testés une fois, ceux de la carte graphique d'abord ----------
pub fn best_encoder() -> String {
    let a = app();
    a.encoder.get_or_init(|| {
        for enc in ["h264_nvenc", "h264_qsv", "h264_amf"] {
            let mut args = s(["-y", "-f", "lavfi", "-i", "color=black:s=320x240:d=0.3"]); args.extend(core::enc_args(enc)); args.extend(s(["-f", "null", "-"]));
            if media::run(&args, false).is_ok() { return enc.into(); }
        }
        "libx264".into()
    }).clone()
}
pub fn hevc_encoder() -> String {
    let h264 = best_encoder();
    if h264 == "libx264" { return h264; }
    app().hevc.get_or_init(|| {
        let enc = h264.replace("h264", "hevc");
        if media::run(&s(["-y", "-f", "lavfi", "-i", "color=black:s=320x240:d=0.3", "-c:v", &enc, "-f", "null", "-"]), false).is_ok() { enc } else { h264.clone() }
    }).clone()
}

// ---------- Replay ----------
fn tray_tip(t: &str) { if let Some(tr) = app().handle.tray_by_id("main") { let _ = tr.set_tooltip(Some(t)); } }

pub fn set_replay(on: bool, keep: bool) {
    let a = app();
    if !on {
        let (old_native, old_audio, old_buf, lost) = {
            let mut r = a.rec.lock().unwrap();
            r.generation += 1; r.stats = None; r.display = None; r.pads = None;
            let lost = r.session.as_ref().map(|s| r.buffer.as_ref().map(|b| Arc::ptr_eq(b, &s.buffer)).unwrap_or(false)).unwrap_or(false);
            if lost { r.session = None; }
            r.state = if keep && a.b("replay") { "wait".into() } else { "off".into() };
            (r.native.take(), std::mem::take(&mut r.audio), r.buffer.take(), lost)
        };
        if let Some(n) = old_native { n.stop(); }
        for au in old_audio { au.stop(); }
        if let Some(b) = old_buf { keep_previous(b); }
        if lost { a.notify("Enregistrement interrompu", "Le replay a redémarré (réglage changé ou jeu fermé)."); }
        a.emit("clips:captureStats", Value::Null); a.changed();
        tray_tip(if a.rec.lock().unwrap().state == "wait" { "Clipz · en attente d'un jeu" } else { "Clipz · replay en pause" });
        return;
    }
    if a.closing.load(Ordering::SeqCst) { return; }
    if a.b("onlyGame") && cfg!(windows) && !in_game() {
        a.rec.lock().unwrap().state = "wait".into(); a.changed(); tray_tip("Clipz · en attente d'un jeu"); return;
    }
    if a.starting.swap(true, Ordering::SeqCst) { return; }
    if a.rec.lock().unwrap().native.is_some() { a.starting.store(false, Ordering::SeqCst); return; }
    let generation = { let mut r = a.rec.lock().unwrap(); r.generation += 1; r.state = "starting".into(); r.generation };
    a.changed();
    std::thread::spawn(move || { let res = start_capture(generation); app().starting.store(false, Ordering::SeqCst); if let Err(e) = res { let a = app(); let mut r = a.rec.lock().unwrap(); if r.generation == generation { r.state = format!("error:{e}"); drop(r); a.changed(); a.notify("Replay indisponible", &format!("L'enregistrement n'a pas démarré ({e}).")); } } });
}
fn keep_previous(old: Arc<ReplayBuffer>) {
    // Replay précédent gardé 20 s : le prochain clip peut reprendre ses dernières secondes.
    let a = app();
    if old.video_count() >= 2 {
        let mut r = a.rec.lock().unwrap();
        if let Some((p, _)) = r.prev.take() { p.close(); }
        r.prev = Some((old.clone(), Instant::now()));
        std::thread::spawn(move || { std::thread::sleep(Duration::from_secs(25)); let a = app(); let mut r = a.rec.lock().unwrap(); if r.prev.as_ref().map(|(p, _)| Arc::ptr_eq(p, &old)).unwrap_or(false) { r.prev = None; old.close(); } });
    } else { old.close(); }
}
fn current(generation: u64) -> bool { let a = app(); !a.closing.load(Ordering::SeqCst) && a.rec.lock().unwrap().generation == generation }

fn start_capture(generation: u64) -> Result<(), String> {
    let a = app();
    let display = game_display();
    let outputs = win::dxgi_outputs();
    let out = outputs.iter().find(|o| o.rect == display).or_else(|| outputs.first()).cloned().ok_or("aucun écran trouvé")?;
    let enc = if a.str("codec") == "hevc" { hevc_encoder() } else { best_encoder() };
    if !current(generation) { return Ok(()); }
    let fps = a.i("fps").max(30);
    let profile = wanted_profile();
    let (seconds, height, quality) = profile.clone();
    let buffer = Arc::new(ReplayBuffer::new(std::env::temp_dir().join("history-clips-replay").join(uuid()), profile, fps));
    let bin = a.ffmpeg();
    let saved_mode = a.str("captureMode");
    let modes: Vec<&str> = if enc == "libx264" { vec!["cpu"] } else {
        let from = CAPTURE_MODES.iter().position(|m| *m == saved_mode).unwrap_or(0);
        let mut m: Vec<&str> = CAPTURE_MODES[from..].to_vec(); m.push("cpu"); m
    };
    let mut last_err = String::new(); let mut native = None; let mut used = "";
    for mode in modes {
        let args = if mode == "cpu" { cpu_capture_args(&out, height, fps) } else {
            core::native_capture_args(&CaptureOpts { height, fps, enc: enc.clone(), width: out.rect.width as i64, source_height: out.rect.height as i64, adapter: out.adapter, output: out.output, quality: quality.clone(), mode: mode.into() })?
        };
        let target = fps;
        let mode_s = mode.to_string(); let enc_s = if mode == "cpu" { "libx264".to_string() } else { enc.clone() };
        let slow = Arc::new(AtomicU64::new(0));
        let on_stats = move |st: capture::Stats| {
            let a = app();
            if !current(generation) { return; }
            let v = json!({ "fps": st.fps, "duplicates": st.duplicates, "dropped": st.dropped, "pendingMB": st.pending_mb, "encoder": enc_s, "mode": mode_s, "target": target, "at": now_ms() });
            let stable = { let mut r = a.rec.lock().unwrap(); r.stats = Some(v.clone()); r.stable_at.map(|s| s.elapsed() > Duration::from_secs(8)).unwrap_or(false) };
            if stable { a.rec.lock().unwrap().recover_attempts = 0; }
            a.emit("clips:captureStats", v);
            // 120 i/s que le PC ne tient pas = micro-saccades : retour automatique à 60 i/s.
            let n = if st.fps < target as f64 * 0.92 && stable { slow.fetch_add(1, Ordering::SeqCst) + 1 } else { slow.store(0, Ordering::SeqCst); 0 };
            if n >= 4 && target == 120 { a.set("fps", json!(60)); a.save(); a.notify("Capture passée à 60 i/s", "Ton PC ne tenait pas 120 i/s en jeu : 60 i/s donne des clips fluides, sans micro-saccades."); restart_replay(); }
        };
        let mode_f = mode.to_string();
        let on_failure = move |err: String| {
            let a = app();
            if !current(generation) { return; }
            let _ = std::fs::write(a.data.join("capture-diagnostic.json"), json!({ "mode": mode_f, "reason": err, "at": now_ms() }).to_string());
            // Mode tout-GPU qui plante en route : on passe au mode suivant au lieu d'abandonner.
            if let Some(next) = CAPTURE_MODES.iter().position(|m| *m == mode_f).and_then(|i| CAPTURE_MODES.get(i + 1)) { a.set("captureMode", json!(next)); a.save(); restart_replay(); return; }
            let attempt = { let mut r = a.rec.lock().unwrap(); r.recover_attempts += 1; r.recover_attempts };
            if attempt <= 3 {
                let delay = [2, 5, 15][(attempt - 1) as usize];
                std::thread::spawn(move || { std::thread::sleep(Duration::from_secs(delay)); if app().b("replay") { restart_replay(); } });
            } else { let mut r = a.rec.lock().unwrap(); r.state = format!("error:{err}"); drop(r); a.changed(); a.notify("Replay indisponible", "La capture s'arrête toute seule : vérifie le pilote de ta carte graphique."); }
        };
        match capture::start_native(&bin, args, fps as f64, buffer.clone(), on_stats, on_failure) {
            Ok(n) => { native = Some(n); used = mode; break; }
            Err(e) => { last_err = e; if !current(generation) { return Ok(()); } }
        }
    }
    let native = native.ok_or(last_err)?;
    if !current(generation) { native.stop(); return Ok(()); }
    if used != "cpu" && a.str("captureMode") != used { a.set("captureMode", json!(used)); a.save(); }
    let video_start = native.started_at;
    // Son du PC et micro : pistes séparées (le micro reste à part pour le montage).
    let mut audio = vec![]; let (mut no_audio, mut no_mic) = (false, false);
    if a.b("audio") {
        match capture::start_audio(&bin, "game", None, buffer.clone(), video_start, move |e| audio_error(generation, e)) { Ok(au) => audio.push(au), Err(_) => no_audio = true }
    }
    if a.b("mic") {
        match capture::pick_mic(&a.str("micId")) {
            Some(p) => {
                a.set("micLabel", json!(p.name)); a.set("micUsedId", json!(p.name)); a.set("micMuted", json!(p.muted));
                if p.replaced && !p.muted { a.notify("Micro corrigé", &format!("Le micro choisi ne donnait aucun son. Clipz enregistre maintenant : {}", p.name)); }
                if p.muted { a.notify("Micro muet", "Aucun micro n'envoie de son (bloqué par un autre logiciel ?). Avec Voicemeeter, choisis « Voicemeeter Out B1 » dans Paramètres › Enregistrement."); }
                match capture::start_audio(&bin, "mic", Some(&p.name), buffer.clone(), video_start, move |e| audio_error(generation, e)) { Ok(au) => audio.push(au), Err(_) => no_mic = true }
            }
            None => no_mic = true,
        }
    }
    if !current(generation) { native.stop(); for au in audio { au.stop(); } return Ok(()); }
    {
        let mut r = a.rec.lock().unwrap();
        r.native = Some(native); r.audio = audio; r.buffer = Some(buffer); r.display = Some(display); r.state = "on".into();
        r.backend = if used == "cpu" { "cpu".into() } else { "native".into() }; r.failure = None; r.stable_at = Some(Instant::now());
    }
    a.set("noAudio", json!(no_audio)); a.set("noMic", json!(no_mic));
    if no_audio { a.notify("Son du PC indisponible", "Vérifie la sortie audio Windows puis relance le replay. Aucun clip silencieux ne sera enregistré à ta place."); }
    if no_mic { a.notify("Micro indisponible", "Vérifie le micro et son autorisation Windows puis relance le replay."); }
    set_pad_clip();
    a.changed();
    tray_tip(&format!("Clipz · replay actif ({} pour garder les {} dernières secondes)", a.str("hotClip"), seconds));
    apply_profile(); // jeu changé pendant le démarrage
    Ok(())
}
fn audio_error(generation: u64, e: String) {
    let a = app();
    if !current(generation) { return; }
    a.notify("Son interrompu", &e);
    restart_replay();
}
/// Secours sans encodeur matériel : capture sur la carte graphique, encodage processeur rapide.
fn cpu_capture_args(out: &win::Output, height: i64, fps: i64) -> Vec<String> {
    let h = match height { 720 => 720, 1440 => 1440, 0 => out.rect.height as i64, _ => 1080 }.min(out.rect.height as i64);
    let w = ((out.rect.width as i64 * h / out.rect.height.max(1) as i64) / 2) * 2;
    let mut v = s(["-hide_banner", "-loglevel", "warning", "-stats_period", "1", "-progress", "pipe:2", "-nostats", "-init_hw_device"]);
    v.push(format!("d3d11va=desktop:{}", out.adapter));
    v.extend(s(["-filter_hw_device", "desktop", "-f", "lavfi", "-i"]));
    v.push(format!("ddagrab=output_idx={}:framerate={fps}:draw_mouse=1,hwdownload,format=bgra,scale={w}:{}:flags=bilinear,format=yuv420p", out.output, (h / 2) * 2));
    v.extend(s(["-an", "-c:v", "libx264", "-preset", "ultrafast", "-tune", "zerolatency", "-crf", "21", "-g"])); v.push(fps.to_string());
    v.extend(s(["-bf", "0", "-fps_mode", "cfr", "-f", "matroska", "-cluster_time_limit", "1000", "-cluster_size_limit", "16777216", "-flush_packets", "1", "pipe:1"]));
    v
}
pub fn restart_replay() {
    let a = app();
    let serial = a.restart_serial.fetch_add(1, Ordering::SeqCst) + 1;
    if !a.b("replay") { return; }
    set_replay(false, true);
    std::thread::spawn(move || { std::thread::sleep(Duration::from_millis(800)); if app().restart_serial.load(Ordering::SeqCst) == serial { set_replay(true, false); } });
}
pub fn set_pad_clip() {
    let a = app();
    let want = a.get("padClip") != json!(false) && cfg!(windows) && a.rec.lock().unwrap().state == "on";
    let mut r = a.rec.lock().unwrap();
    if want == r.pads.is_some() { return; }
    r.pads = if want { let b = a.str("padButton"); Some(pad::watch(if b.is_empty() { "touchpad".into() } else { b }, || { if app().rec.lock().unwrap().state == "on" { std::thread::spawn(|| { save_clip(None, false, ""); }); } })) } else { None };
}

// ---------- Noms automatiques : « But », « 2 buts », « Session de 45 min »… ----------
static ACTIONS: Mutex<Vec<(f64, &'static str)>> = Mutex::new(Vec::new());
pub fn log_action(kind: &'static str) { let mut l = ACTIONS.lock().unwrap(); l.push((now_ms(), kind)); let n = l.len(); if n > 200 { l.drain(..n - 200); } }
fn auto_name(session_at: Option<f64>, seconds: f64) -> Option<String> {
    if let Some(at) = session_at { return Some(format!("Session de {} min", ((now_ms() - at) / 60_000.0).round().max(1.0))); }
    let since = now_ms() - (seconds + 3.0) * 1000.0;
    let l = ACTIONS.lock().unwrap();
    let count = |k: &str| l.iter().filter(|(t, x)| *t >= since && *x == k).count();
    match (count("but"), count("passe décisive"), count("arrêt décisif")) {
        (0, 0, 0) => None,
        (0, 0, _) => Some("Arrêt décisif".into()),
        (0, 1, _) => Some("Passe décisive".into()),
        (0, p, _) => Some(format!("{p} passes décisives")),
        (1, _, _) => Some("But".into()),
        (b, _, _) => Some(format!("{b} buts")),
    }
}

// ---------- Sauvegarde d'un clip ----------
pub fn pending_mark(token: &str, game: &str, stage: &str) {
    let a = app();
    a.pending.lock().unwrap().insert(token.into(), json!({ "token": token, "game": game, "name": "Nouveau clip", "at": now_ms(), "size": 0, "image": false, "fav": false, "url": "", "pending": true, "stage": stage }));
    a.changed();
}
/// Garde un clip (les dernières secondes) ou termine un enregistrement de session.
pub fn save_clip(game: Option<String>, session: bool, tag: &str) -> Value {
    let a = app();
    if a.closing.load(Ordering::SeqCst) { return json!({ "ok": false, "error": "Mise à jour en préparation." }); }
    if !session && a.saving.swap(true, Ordering::SeqCst) { return json!({ "ok": false, "error": "Un clip est déjà en cours d'enregistrement." }); }
    let res = save_clip_work(game, session, tag);
    if !session { a.saving.store(false, Ordering::SeqCst); }
    match res { Ok(()) => json!({ "ok": true }), Err(e) => json!({ "ok": false, "error": e }) }
}
fn save_clip_work(game: Option<String>, session: bool, tag: &str) -> Result<(), String> {
    let a = app();
    let (buffer, sess) = {
        let mut r = a.rec.lock().unwrap();
        if session { let s = r.session.take().ok_or("Aucun enregistrement en cours.")?; (Some(s.buffer.clone()), Some(s)) } else { (r.buffer.clone(), None) }
    };
    if !session && a.rec.lock().unwrap().state != "on" {
        if !a.b("replay") { a.set("replay", json!(true)); a.save(); }
        if a.b("onlyGame") && !in_game() && game.is_none() { a.notify("Aucun jeu en cours", "Le replay démarre tout seul quand un jeu est en plein écran (réglable dans les paramètres)."); return Err("Aucun jeu en cours.".into()); }
        set_replay(true, false);
        let m = format!("Replay en démarrage : attends quelques secondes puis rappuie sur {}.", a.str("hotClip"));
        a.notify("Replay activé", &m); return Err(m);
    }
    let buffer = buffer.ok_or("Le replay n'est pas encore prêt.")?;
    let label = { let g = core::safe_name(&game.or(sess.as_ref().map(|s| s.game.clone())).unwrap_or_else(game_name)); if g.is_empty() { "Clip".to_string() } else { g } };
    let dir = a.root().join(&label);
    let base = dir.join(format!(".{}", uuid()));
    let token = format!("pending-{}", uuid());
    let mut parts: Vec<PathBuf> = vec![];
    let result = (|| -> Result<(), String> {
        if buffer.video_count() < 2 { return Err("Clip pas encore prêt : quelques secondes d'enregistrement sont nécessaires.".into()); }
        show_notice(&label, "saving", "");
        pending_mark(&token, &label, "Copie du replay…");
        std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        let from = if session { buffer.session().or(sess.as_ref().map(|_| 0.0)) } else { None };
        if session { buffer.end_session(); }
        let main = render_buffer(&buffer, &base.with_extension("a"), from, &token, &label)?;
        parts.push(main.0.clone());
        let (mut file, dur) = main;
        // Replay redémarré il y a peu : on recolle la fin de l'ancien pour garder la durée demandée.
        let seconds = buffer.profile.0 as f64;
        let prev = a.rec.lock().unwrap().prev.clone();
        if !session && dur < seconds - 2.0 {
            if let Some((pb, at)) = prev.filter(|(p, at)| at.elapsed() < Duration::from_secs(20) && p.video_count() >= 2 && p.profile.1 == buffer.profile.1 && p.profile.2 == buffer.profile.2) {
                let _ = at;
                let need = seconds - dur;
                if let Some(last) = pb.last_video_time() {
                    if let Ok((old, _)) = render_buffer(&pb, &base.with_extension("b"), Some(last - need * 1000.0), &token, &label) {
                        parts.push(old.clone());
                        let list = base.with_extension("txt"); let joined = base.with_extension("joined.mp4");
                        let q = |p: &Path| p.to_string_lossy().replace('\'', "'\\''");
                        let _ = std::fs::write(&list, format!("file '{}'\nfile '{}'\n", q(&old), q(&file)));
                        parts.push(list.clone()); parts.push(joined.clone());
                        let l = list.to_string_lossy().to_string(); let j = joined.to_string_lossy().to_string();
                        if media::run(&s(["-y", "-f", "concat", "-safe", "0", "-i", &l, "-map", "0", "-c", "copy", "-movflags", "+faststart", &j]), true).is_ok() {
                            let p = media::probe(&joined); if p.dur > dur + 1.0 { file = joined; }
                        }
                    }
                }
            }
        }
        pending_mark(&token, &label, "Finalisation du clip…");
        let res = media::probe(&file);
        if res.dur <= 0.0 || ((a.b("audio") || a.b("mic")) && !res.audio) { return Err("Le clip produit est incomplet : il n'a pas été ajouté à la galerie.".into()); }
        let suffix = if session { " (session)".to_string() } else if !tag.is_empty() { format!(" ({tag})") } else { String::new() };
        let out = dir.join(core::clip_name(&label, "mp4").replace(".mp4", &format!("{suffix}-{}.mp4", short())));
        std::fs::rename(&file, &out).map_err(|e| e.to_string())?;
        if let Some(n) = auto_name(sess.as_ref().map(|s| s.at), seconds) {
            let mut st = a.st.lock().unwrap();
            if let Some(Value::Object(m)) = st.get_mut("names") { m.insert(out.to_string_lossy().to_string(), json!(n)); }
        }
        a.pending.lock().unwrap().remove(&token);
        show_notice(&label, "saved", "");
        a.changed(); a.save();
        std::thread::spawn(|| prune());
        if a.get("autoPeaks") != json!(false) { let (o, d, t) = (out.clone(), res.dur, res.tracks); std::thread::spawn(move || mark_peaks(&o, d, t)); }
        Ok(())
    })();
    if a.pending.lock().unwrap().remove(&token).is_some() { a.changed(); }
    for p in parts { let _ = std::fs::remove_file(p); }
    if let Err(e) = &result { show_notice(&label, "error", e); }
    result
}
/// Un replay (pistes vidéo, jeu, micro) → MP4 propre.
fn render_buffer(buffer: &ReplayBuffer, base: &Path, from: Option<f64>, token: &str, label: &str) -> Result<(PathBuf, f64), String> {
    let a = app();
    let (audio_w, mic_w) = (a.b("audio"), a.b("mic"));
    let tmp = base.with_extension("mkv"); let game_tmp = base.with_extension("game.mka"); let mic_tmp = base.with_extension("mic.mka"); let encoded = base.with_extension("mp4");
    let r = (|| -> Result<(PathBuf, f64), String> {
        let snap = buffer.snapshot(&tmp, mic_w.then_some(mic_tmp.as_path()), audio_w.then_some(game_tmp.as_path()), from)?;
        if snap.mic_coverage.map(|c| c < 0.7).unwrap_or(false) { a.notify("Micro qui coupe", "Ton micro n'envoie le son que par moments. Choisis-le dans Paramètres › Enregistrement › Micro et teste-le."); }
        pending_mark(token, label, "Préparation audio et vidéo…");
        let src = media::probe(&tmp);
        if audio_w && !snap.game { return Err("Le son du PC manque dans l'enregistrement. Relance le replay et vérifie la sortie audio Windows.".into()); }
        if mic_w && !snap.mic { return Err("Le micro n'a pas encore fourni de son. Vérifie son autorisation puis relance le replay.".into()); }
        if snap.duration <= 0.0 { return Err("Durée de la vidéo indisponible".into()); }
        let vol = |k: &str| (a.i(k) as f64 / 100.0).clamp(0.0, 2.0);
        let mut audio = vec![];
        for (on, file, kind, volume) in [(snap.game, &game_tmp, "game", vol("gameVol")), (snap.mic, &mic_tmp, "mic", vol("micVol"))] {
            if !on { continue; }
            let p = media::probe(file); if !p.audio { return Err("Piste audio illisible".into()); }
            let offset = buffer_offset(buffer, kind);
            // Réglage « Synchro de la voix » : décalage manuel du micro (latence de Voicemeeter, casque sans fil…).
            let manual = if kind == "mic" { a.i("micDelay") as f64 / 1000.0 } else { 0.0 };
            audio.push(AudioIn { file: file.to_string_lossy().into(), kind, delta: p.start - src.start + offset / 1000.0 + manual, volume, clean: if kind == "mic" { a.clean_model() } else { None } });
        }
        let (t, e) = (tmp.to_string_lossy().to_string(), encoded.to_string_lossy().to_string());
        // Si la réduction de bruit échoue, le clip est quand même gardé avec le micro brut.
        if media::run(&core::native_mix_args(&t, &audio, &e, snap.duration, src.hevc), true).is_err() {
            for x in audio.iter_mut() { x.clean = None; }
            media::run(&core::native_mix_args(&t, &audio, &e, snap.duration, src.hevc), true)?;
        }
        Ok((encoded.clone(), snap.duration))
    })();
    for f in [&tmp, &game_tmp, &mic_tmp] { let _ = std::fs::remove_file(f); }
    r
}
fn buffer_offset(b: &ReplayBuffer, kind: &str) -> f64 { b.offset(kind) }

// ---------- Confirmation discrète par-dessus le jeu (fenêtre créée à la demande puis libérée) ----------
pub fn show_notice(label: &str, phase: &str, detail: &str) {
    let a = app();
    let serial = a.notice_serial.fetch_add(1, Ordering::SeqCst) + 1;
    let payload = json!({ "id": serial, "game": label, "phase": phase, "detail": detail, "sound": phase == "saving" && a.get("sound") != json!(false) });
    let h = a.handle.clone();
    // Fenêtre créée hors du fil principal (sinon blocage possible avec WebView2).
    std::thread::spawn(move || {
        use tauri::{WebviewUrl, WebviewWindowBuilder};
        let wa = win::work_area_at_cursor();
        let pos = tauri::PhysicalPosition::new(wa.x + wa.width - 276, wa.y + 16);
        let w = match h.get_webview_window("notice") {
            Some(w) => w,
            None => match WebviewWindowBuilder::new(&h, "notice", WebviewUrl::App("clip-notice.html".into())).additional_browser_args(crate::WEB_ARGS)
                .title("Clipz").inner_size(260.0, 54.0).decorations(false).transparent(true).resizable(false).always_on_top(true).skip_taskbar(true).focused(false).shadow(false).visible(false)
                .build() { Ok(w) => w, Err(_) => return },
        };
        let _ = w.set_position(pos); let _ = w.set_ignore_cursor_events(true);
        // Laisser la page se charger la première fois avant d'envoyer le message.
        let _ = w.emit("clip-notice:show", payload.clone());
        std::thread::sleep(Duration::from_millis(300)); let _ = w.emit("clip-notice:show", payload);
        let _ = w.show();
    });
    let ms = match phase { "error" => 4500, "saved" => 1800, _ => 6000 };
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(ms));
        let a = app(); if a.notice_serial.load(Ordering::SeqCst) != serial { return; }
        if let Some(w) = a.handle.get_webview_window("notice") { let _ = w.hide(); }
        std::thread::sleep(Duration::from_secs(8));
        // Aucune fenêtre ne reste en mémoire entre deux clips.
        if a.notice_serial.load(Ordering::SeqCst) == serial { if let Some(w) = a.handle.get_webview_window("notice") { let _ = w.destroy(); } }
    });
}

// ---------- Moments forts : pics de son (but, explosion, cris…) ----------
fn mark_peaks(file: &Path, dur: f64, tracks: usize) {
    let a = app();
    let f = file.to_string_lossy().to_string();
    let map = format!("0:a:{}", tracks.saturating_sub(1));
    let out = media::output(&s(["-hide_banner", "-nostats", "-i", &f, "-map", &map, "-af", "aresample=48000,asetnsamples=4800,astats=metadata=1:reset=1,ametadata=print:key=lavfi.astats.Overall.RMS_level:file=-", "-f", "null", "-"]), true).unwrap_or_default();
    let re = regex::Regex::new(r"RMS_level=(-?[\d.]+|-inf)").unwrap();
    let levels: Vec<f64> = re.captures_iter(&out).map(|c| if &c[1] == "-inf" { -90.0 } else { c[1].parse().unwrap_or(-90.0) }).collect();
    let peaks = core::find_peaks(&levels, 0.1);
    if peaks.is_empty() || dur <= 0.0 { return; }
    {
        let mut st = a.st.lock().unwrap();
        let mut actions = st.get("actions").and_then(|v| v.as_object().cloned()).unwrap_or_default();
        while actions.len() > 400 { if let Some(k) = actions.keys().next().cloned() { actions.remove(&k); } }
        actions.insert(f, json!(peaks.iter().map(|t| ((dur - t) * 10.0).round() / 10.0).collect::<Vec<_>>()));
        st.insert("actions".into(), Value::Object(actions));
    }
    a.save(); a.changed();
}

// ---------- Session (comme « Record » de Medal) ----------
pub fn toggle_session() -> Value {
    let a = app();
    if a.rec.lock().unwrap().session.is_some() {
        crate::update_tray();
        let r = save_clip(None, true, ""); a.changed(); crate::update_tray(); return r;
    }
    let buffer = { let r = a.rec.lock().unwrap(); if r.state != "on" { None } else { r.buffer.clone() } };
    let Some(buffer) = buffer else {
        let e = "Le replay doit être actif pour enregistrer : lance un jeu ou active le replay.";
        a.notify("Enregistrement impossible", e); return json!({ "ok": false, "error": e });
    };
    if let Err(e) = buffer.start_session() { return json!({ "ok": false, "error": e }); }
    let g = core::safe_name(&game_name());
    a.rec.lock().unwrap().session = Some(Session { buffer, game: if g.is_empty() { "Session".into() } else { g }, at: now_ms() });
    a.notify("⏺ Enregistrement lancé", &format!("Appuie sur {} pour arrêter et garder la vidéo.", a.str("hotRec")));
    a.changed(); crate::update_tray();
    json!({ "ok": true })
}

// ---------- Capture d'écran (même méthode que le replay : marche aussi en plein écran exclusif) ----------
pub fn screenshot() {
    let a = app();
    let d = game_display();
    let outs = win::dxgi_outputs();
    let Some(o) = outs.iter().find(|o| o.rect == d).or_else(|| outs.first()).cloned() else { return };
    let g = core::safe_name(&game_name()); let g = if g.is_empty() { "Capture".into() } else { g };
    let dir = a.root().join(&g); let _ = std::fs::create_dir_all(&dir);
    let out = dir.join(core::clip_name(&g, "png")).to_string_lossy().to_string();
    let grab = format!("ddagrab=output_idx={}:framerate=10,hwdownload,format=bgra", o.output);
    let dev = format!("d3d11va=d:{}", o.adapter);
    if media::run(&s(["-y", "-hide_banner", "-loglevel", "error", "-init_hw_device", &dev, "-filter_hw_device", "d", "-f", "lavfi", "-i", &grab, "-frames:v", "1", &out]), false).is_ok() {
        a.notify("📸 Capture enregistrée", &g); a.changed();
    }
}

// ---------- Revoir en jeu : les 20 dernières secondes dans une petite fenêtre ----------
pub fn toggle_replay_view() {
    let a = app();
    if let Some(w) = a.handle.get_webview_window("revoir") { let _ = w.destroy(); return; }
    let buffer = { let r = a.rec.lock().unwrap(); if r.state == "on" { r.buffer.clone() } else { None } };
    let Some(buffer) = buffer.filter(|b| b.video_count() >= 3) else { a.notify("Revoir indisponible", "Le replay doit tourner depuis quelques secondes."); return; };
    let dir = std::env::temp_dir().join("history-clips-revoir"); let _ = std::fs::create_dir_all(&dir);
    let id = uuid(); let raw = dir.join(format!("{id}.mkv")); let mp4 = dir.join(format!("{id}.mp4"));
    let from = buffer.last_video_time().map(|t| t - 19_000.0);
    if buffer.snapshot(&raw, None, None, from).is_err() { return; }
    let (r, m) = (raw.to_string_lossy().to_string(), mp4.to_string_lossy().to_string());
    let hevc = a.str("codec") == "hevc";
    let mut args = s(["-y", "-fflags", "+genpts+discardcorrupt", "-i", &r, "-map", "0:v:0", "-an", "-c:v", "copy"]);
    if hevc { args.extend(s(["-tag:v", "hvc1"])); }
    args.extend(s(["-movflags", "+faststart", &m]));
    let file = if media::run(&args, false).is_ok() { mp4.clone() } else { raw.clone() };
    let _ = std::fs::remove_file(if file == mp4 { &raw } else { &mp4 });
    let src = crate::gallery::url_of(&file);
    let key = a.str("hotReplay").replace("CommandOrControl", "Ctrl");
    let wa = win::work_area_of(game_display());
    let w = ((wa.width as f64 * 0.34).min(640.0)).round(); let h = (w * 9.0 / 16.0).round() + 28.0;
    // Adresse et touche passées par un script de démarrage : une adresse « replay.html?src=… » n'était pas trouvée (la vidéo ne s'ouvrait pas).
    let init = format!("window.__REVOIR = {};", json!({ "src": src, "key": key }));
    let hd = a.handle.clone();
    let f2 = file.clone();
    std::thread::spawn(move || {
        use tauri::{WebviewUrl, WebviewWindowBuilder};
        if let Ok(win2) = WebviewWindowBuilder::new(&hd, "revoir", WebviewUrl::App("replay.html".into())).initialization_script(&init).additional_browser_args(crate::WEB_ARGS).title("Revoir").inner_size(w, h)
            .decorations(false).resizable(false).always_on_top(true).skip_taskbar(true).focused(false).visible(false).build() {
            let _ = win2.set_position(tauri::PhysicalPosition::new(wa.x + wa.width - w as i32 - 24, wa.y + wa.height - h as i32 - 24));
            let _ = win2.show();
        }
    });
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_secs(30));
        // En plein écran, on la laisse ouverte tant que tu regardes (elle se ferme en sortant du plein écran).
        while app().handle.get_webview_window("revoir").and_then(|w| w.is_fullscreen().ok()).unwrap_or(false) { std::thread::sleep(Duration::from_secs(2)); }
        if let Some(w) = app().handle.get_webview_window("revoir") { let _ = w.destroy(); }
        std::thread::sleep(Duration::from_secs(2)); let _ = std::fs::remove_file(f2);
    });
}

// ---------- Ménage ----------
pub fn cleanup_stale() {
    let a = app();
    let _ = std::fs::remove_dir_all(std::env::temp_dir().join("history-clips-replay"));
    let _ = std::fs::remove_dir_all(std::env::temp_dir().join("history-clips-revoir"));
    let old = SystemTime::now() - Duration::from_secs(6 * 3600);
    for d in std::fs::read_dir(a.root()).into_iter().flatten().flatten() {
        if !d.path().is_dir() || d.file_name().to_string_lossy().starts_with('.') { continue; }
        for f in std::fs::read_dir(d.path()).into_iter().flatten().flatten() {
            let n = f.file_name().to_string_lossy().to_lowercase();
            if n.starts_with('.') && (n.ends_with(".mp4") || n.ends_with(".mkv") || n.ends_with(".mka") || n.ends_with(".gif") || n.ends_with(".webm")) {
                if f.metadata().and_then(|m| m.modified()).map(|t| t < old).unwrap_or(false) { let _ = std::fs::remove_file(f.path()); }
            }
        }
    }
}
/// Espace maximum : les plus vieux clips (hors favoris) partent à la corbeille.
pub fn prune() {
    let a = app();
    let max = a.i("maxGB"); if max <= 0 { return; }
    let favs: HashSet<String> = a.get("favs").as_array().map(|v| v.iter().filter_map(|x| x.as_str().map(String::from)).collect()).unwrap_or_default();
    let mut all = crate::gallery::list_files(); all.sort_by(|x, y| x.mtime.partial_cmp(&y.mtime).unwrap());
    let mut total: u64 = all.iter().map(|x| x.size).sum();
    for x in all { if total <= max as u64 * 1_000_000_000 { break; } if favs.contains(&x.path.to_string_lossy().to_string()) { continue; } let _ = trash::delete(&x.path); total -= x.size; }
    a.changed();
}

/// L'ancienne version Electron (History Clips) prendrait les mêmes raccourcis : elle est retirée au premier lancement.
pub fn remove_old_version() {
    #[cfg(windows)]
    std::thread::spawn(|| {
        let Ok(local) = std::env::var("LOCALAPPDATA") else { return };
        let dir = PathBuf::from(local).join("Programs").join("history-clips");
        let un = dir.join("Uninstall History Clips.exe");
        if !un.is_file() { return; }
        std::thread::sleep(Duration::from_secs(5));
        let mut k = std::process::Command::new("taskkill.exe"); k.args(["/IM", "History Clips.exe", "/F"]);
        let _ = win::hidden(&mut k).status();
        std::thread::sleep(Duration::from_secs(1));
        let mut c = std::process::Command::new(&un); c.arg("/S");
        if win::hidden(&mut c).status().map(|s| s.success()).unwrap_or(false) {
            app().notify("Clipz est à jour", "L'ancienne version (History Clips) a été retirée : tes clips et tes réglages sont gardés.");
        }
    });
}
