// Clipz (Tauri) : une seule fenêtre WebView2 (libérée quand elle est cachée), le reste en Rust natif.
mod app;
mod capture;
mod core;
mod gallery;
mod media;
mod net;
mod pad;
mod replay;
mod win;

use app::{app, in_game, game_name};
use serde_json::{json, Value};
use std::sync::atomic::Ordering;
use std::time::Duration;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{Emitter, Manager, WebviewUrl, WebviewWindowBuilder, WindowEvent};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};

type A = Option<Value>;
/// Options de WebView2 identiques pour toutes les fenêtres : pas de services Edge inutiles (traduction, synchro, mises à jour de composants…).
pub const WEB_ARGS: &str = "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection,Translate,msEdgeTranslate,AutofillServerCommunication,MediaSessionService,HardwareMediaKeyHandling,SpareRendererForSitePerProcess --disable-background-networking --disable-component-update --disable-sync --no-pings --disable-breakpad --js-flags=--max-old-space-size=192";
fn st(v: &A) -> String { v.as_ref().and_then(|x| x.as_str()).unwrap_or("").to_string() }
fn num(v: &A) -> Option<f64> { v.as_ref().and_then(|x| x.as_f64()) }
fn strs(v: &A) -> Vec<String> { v.as_ref().and_then(|x| x.as_array()).map(|a| a.iter().filter_map(|x| x.as_str().map(String::from)).collect()).unwrap_or_default() }

// ---------- Fenêtre principale ----------
pub fn show_window() {
    let a = app(); a.hidden_serial.fetch_add(1, Ordering::SeqCst);
    let h = a.handle.clone();
    // Hors du fil principal : créer une fenêtre WebView2 depuis un gestionnaire d'évènement peut bloquer.
    std::thread::spawn(move || {
        if let Some(w) = h.get_webview_window("main") { let _ = w.unminimize(); let _ = w.show(); let _ = w.set_focus(); return; }
        create_window(&h);
    });
}
fn create_window(h: &tauri::AppHandle) {
    let Ok(w) = WebviewWindowBuilder::new(h, "main", WebviewUrl::App("index.html".into()))
        .additional_browser_args(WEB_ARGS).title("Clipz").inner_size(1280.0, 800.0).min_inner_size(960.0, 600.0).decorations(false).visible(false).center()
        .on_page_load(|w, p| { if matches!(p.event(), tauri::webview::PageLoadEvent::Finished) { let _ = w.show(); let _ = w.set_focus(); } })
        .build() else { return };
    let w2 = w.clone();
    w.on_window_event(move |e| match e {
        // Fermer = cacher ; la fenêtre est libérée 30 s plus tard (plus aucune mémoire prise par l'interface).
        WindowEvent::CloseRequested { api, .. } => {
            api.prevent_close(); let _ = w2.hide(); memory_low(&w2, true);
            let serial = app().hidden_serial.fetch_add(1, Ordering::SeqCst) + 1;
            std::thread::spawn(move || { std::thread::sleep(Duration::from_secs(30)); let a = app(); if a.hidden_serial.load(Ordering::SeqCst) == serial { if let Some(w) = a.handle.get_webview_window("main") { if !w.is_visible().unwrap_or(true) { let _ = w.destroy(); } } } });
        }
        WindowEvent::Focused(f) => { let _ = w2.emit("win:focus", *f); memory_low(&w2, !*f); }
        WindowEvent::Resized(_) => { let _ = w2.emit("win:max", w2.is_maximized().unwrap_or(false)); }
        _ => {}
    });
}
/// Fenêtre pas au premier plan : WebView2 rend sa mémoire (caches, images décodées) à Windows.
pub fn memory_low(w: &tauri::WebviewWindow, low: bool) {
    #[cfg(windows)]
    let _ = w.with_webview(move |pw| unsafe {
        use webview2_com::Microsoft::Web::WebView2::Win32::{ICoreWebView2_19, COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW, COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL};
        use windows_core::Interface;
        if let Ok(core) = pw.controller().CoreWebView2() {
            if let Ok(c) = core.cast::<ICoreWebView2_19>() { let _ = c.SetMemoryUsageTargetLevel(if low { COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW } else { COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL }); }
        }
    });
    #[cfg(not(windows))] { let _ = (w, low); }
}
#[tauri::command]
fn win_ctl(a: A) {
    let Some(w) = app().handle.get_webview_window("main") else { return };
    match st(&a).as_str() { "min" => { let _ = w.minimize(); } "max" => { if w.is_maximized().unwrap_or(false) { let _ = w.unmaximize(); } else { let _ = w.maximize(); } } "close" => { let _ = w.close(); } _ => {} }
}

// ---------- Plateau et raccourcis ----------
pub fn update_tray() {
    let a = app(); let h = a.handle.clone();
    let rec = a.rec.lock().unwrap().session.is_some();
    let _ = a.handle.run_on_main_thread(move || {
        let items = (|| -> tauri::Result<Menu<tauri::Wry>> {
            Menu::with_items(&h, &[
                &MenuItem::with_id(&h, "open", "Ouvrir Clipz", true, None::<&str>)?,
                &MenuItem::with_id(&h, "clip", "Garder un clip maintenant", true, None::<&str>)?,
                &MenuItem::with_id(&h, "session", if rec { "⏹ Arrêter l'enregistrement" } else { "⏺ Enregistrer la session" }, true, None::<&str>)?,
                &MenuItem::with_id(&h, "pause", "Mettre le replay en pause / reprendre", true, None::<&str>)?,
                &PredefinedMenuItem::separator(&h)?,
                &MenuItem::with_id(&h, "quit", "Quitter", true, None::<&str>)?,
            ])
        })();
        if let (Ok(m), Some(t)) = (items, h.tray_by_id("main")) { let _ = t.set_menu(Some(m)); }
    });
}
fn quit() {
    let a = app();
    if net::upd_ready() { std::thread::spawn(net::upd_install); return; }
    a.closing.store(true, Ordering::SeqCst);
    app::set_replay(false, true); net::stop_tunnel(); a.save();
    a.handle.exit(0);
}
fn register_hotkeys() -> Vec<String> {
    let a = app(); let gs = a.handle.global_shortcut();
    let _ = gs.unregister_all();
    let mut bad = vec![];
    for key in ["hotClip", "hotShot", "hotMark", "hotRec", "hotReplay"] {
        let accel = core::to_shortcut(&a.str(key));
        let k = key.to_string();
        let r = gs.on_shortcut(accel.as_str(), move |_app, _s, e| {
            if e.state() != ShortcutState::Pressed { return; }
            let k = k.clone();
            std::thread::spawn(move || match k.as_str() {
                "hotClip" => { app::save_clip(None, false, ""); }
                "hotShot" => app::screenshot(),
                "hotMark" => { app().markers_push(); app().save(); }
                "hotRec" => { app::toggle_session(); }
                _ => app::toggle_replay_view(),
            });
        });
        if r.is_err() { bad.push(key.to_string()); }
    }
    bad
}

// ---------- Commandes appelées par l'interface ----------
#[tauri::command(async)] fn list() -> Value { json!(gallery::clip_list()) }
#[tauri::command(async)] fn open(a: A, b: A) -> bool { let Some(f) = gallery::file_of(&st(&a)) else { return false }; if st(&b) == "folder" { gallery::reveal_file(&f); } else { gallery::open_path(&f); } true }
#[tauri::command(async)] fn root() -> bool { let r = app().root(); let _ = std::fs::create_dir_all(&r); gallery::open_path(&r); true }
#[tauri::command(async)] fn copy(a: A) -> bool { gallery::copy_image(&st(&a)) }
#[tauri::command(async)] fn fav(a: A) -> bool { gallery::fav(&st(&a)) }
#[tauri::command(async)] fn rename(a: A, b: A) -> bool { gallery::rename(&st(&a), &st(&b)) }
#[tauri::command(async)] fn remove(a: A) -> Value { let t = st(&a); gallery::with_locks(&[t.clone()], || gallery::delete(&t)) }
#[tauri::command(async)] fn trim(a: A, b: A, c: A, d: A) -> Value { let t = st(&a); gallery::with_locks(&[t.clone()], || gallery::trim(&t, num(&b).unwrap_or(-1.0), num(&c).unwrap_or(-1.0), &st(&d))) }
#[tauri::command(async)] fn sound_info(a: A) -> Value { gallery::sound_info(&st(&a)) }
#[tauri::command(async)] fn sound_stems(a: A) -> Value { let t = st(&a); gallery::with_locks(&[t.clone()], || gallery::sound_stems(&t)) }
#[tauri::command(async)] fn sound_save(a: A, b: A, c: A) -> Value { let t = st(&a); gallery::with_locks(&[t.clone()], || gallery::sound_save(&t, num(&b).unwrap_or(100.0), num(&c).unwrap_or(100.0))) }
#[tauri::command(async)] fn repair(a: A) -> Value { let t = st(&a); gallery::with_locks(&[t.clone()], || gallery::repair(&t)) }
#[tauri::command(async)] fn gif(a: A, b: A, c: A) -> Value { let t = st(&a); gallery::with_locks(&[t.clone()], || gallery::gif(&t, num(&b).unwrap_or(0.0), num(&c))) }
#[tauri::command(async)] fn compress(a: A) -> Value { let t = st(&a); gallery::with_locks(&[t.clone()], || gallery::compress(&t)) }
#[tauri::command(async)] fn vertical(a: A, b: A) -> Value { let t = st(&a); gallery::with_locks(&[t.clone()], || gallery::vertical(&t, &st(&b))) }
#[tauri::command(async)] fn montage(a: A) -> Value { let l = strs(&a); gallery::with_locks(&l.clone(), || gallery::montage(&l)) }
#[tauri::command(async)] fn goals(a: A) -> Value { let l = strs(&a); gallery::with_locks(&l.clone(), || gallery::goals(&l)) }
#[tauri::command(async)] fn duo(a: A, b: A) -> Value { let (x, y) = (st(&a), st(&b)); gallery::with_locks(&[x.clone(), y.clone()], || gallery::duo(&x, &y)) }
#[tauri::command(async)] fn export_mp4(a: A) -> Value {
    use tauri_plugin_dialog::DialogExt;
    let t = st(&a); let Some(f) = gallery::file_of(&t) else { return json!({ "ok": false }) };
    let name = f.file_name().map(|n| n.to_string_lossy().replace(".webm", ".mp4")).unwrap_or_default();
    let mut d = app().handle.dialog().file().add_filter("Vidéo MP4", &["mp4"]).set_file_name(&name);
    if let Ok(desk) = app().handle.path().desktop_dir() { d = d.set_directory(desk); }
    let Some(dest) = d.blocking_save_file().and_then(|p| p.into_path().ok()) else { return json!({ "ok": false, "cancelled": true }) };
    gallery::with_locks(&[t.clone()], || gallery::export(&t, &dest))
}
#[tauri::command(async)] fn save_now() -> Value { app::save_clip(Some(game_name()), false, "") }
#[tauri::command(async)] fn session() -> Value { app::toggle_session() }
#[tauri::command(async)] fn discord(a: A, b: A, c: A) -> Value { let t = st(&a); gallery::with_locks(&[t.clone()], || net::discord(&t, &st(&b), &st(&c))) }
#[tauri::command(async)] fn link(a: A) -> Value { let t = st(&a); gallery::with_locks(&[t.clone()], || { let Some(f) = gallery::file_of(&t) else { return json!({ "ok": false }) }; let r = net::make_link(&f); if let Some(u) = r["url"].as_str() { gallery::copy_text(u); } r }) }
#[tauri::command(async)] fn to_friend(a: A, b: A) -> Value {
    let t = st(&a); gallery::with_locks(&[t.clone()], || {
        let Some(f) = gallery::file_of(&t) else { return json!({ "ok": false }) };
        let l = net::make_link(&f); if l["ok"] != true { return l; }
        let game = f.parent().and_then(|p| p.file_name()).map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
        let to: String = st(&b).chars().take(64).collect();
        let r = net::api("/api/compte/messages", "POST", net::Body::Json(json!({ "to": to, "text": format!("🎬 {game} : {}", l["url"].as_str().unwrap_or("")) })), true);
        if r["error"].is_string() { json!({ "ok": false, "error": r["error"] }) } else { json!({ "ok": true }) }
    })
}
#[tauri::command(async)] fn stats() -> Value { if net::token().is_some() { net::api("/api/compte/clip/vues", "GET", net::Body::None, true) } else { json!({ "error": "Connecte ton compte History." }) } }
#[tauri::command(async)] fn rl_enable() -> Value { net::rl_enable(true) }
#[tauri::command(async)] fn mobile() -> Value { net::mobile_get() }
#[tauri::command(async)] fn art(a: A) -> Value { net::games_art(&strs(&a)) }
#[tauri::command(async)] fn mics() -> Value { json!(capture::input_names()) }
#[tauri::command(async)] fn mic_test(a: A) -> Value { match capture::mic_test(&st(&a)) { Ok((peak, ratio)) => json!({ "ok": true, "peak": peak, "ratio": ratio }), Err(e) => json!({ "ok": false, "error": e }) } }
#[tauri::command(async)] fn account() -> Value { net::account_get() }
#[tauri::command(async)] fn connexion(a: A) -> Value { net::auth("connexion", &a.unwrap_or(json!({}))) }
#[tauri::command(async)] fn inscription(a: A) -> Value { net::auth("inscription", &a.unwrap_or(json!({}))) }
#[tauri::command(async)] fn twofa(a: A, b: A) -> Value {
    let code: String = st(&b).chars().filter(|c| c.is_alphanumeric() || *c == '-' || *c == '_').take(20).collect();
    net::logged_in(net::api("/api/compte/connexion/2fa", "POST", net::Body::Json(json!({ "ticket": st(&a).chars().take(64).collect::<String>(), "code": code })), false))
}
#[tauri::command(async)] fn forgot(a: A) -> Value { net::api("/api/compte/mdp/oubli", "POST", net::Body::Json(json!({ "email": st(&a).chars().take(254).collect::<String>() })), false) }
#[tauri::command(async)] fn logout() -> bool { net::set_token(None); app().set("compte", Value::Null); app().save(); app().emit("account:changed", Value::Null); true }
#[tauri::command(async)] fn skip() -> bool { app().set("skip", json!(true)); app().save(); true }
#[tauri::command(async)] fn friends() -> Value { json!(net::api("/api/compte/amis", "GET", net::Body::None, true)["amis"].as_array().map(|v| v.iter().map(|a| json!({ "id": a["id"], "pseudo": a["pseudo"] })).collect::<Vec<_>>()).unwrap_or_default()) }
#[tauri::command(async)] fn servers() -> Value { net::api("/api/compte/discord/serveurs", "GET", net::Body::None, true)["serveurs"].clone() }
#[tauri::command(async)] fn pair_start() -> Value { net::pair_start() }
#[tauri::command(async)] fn pair_poll() -> Value { net::pair_poll() }
#[tauri::command(async)] fn review(a: A, b: A, c: A) -> Value {
    if net::token().is_none() { return json!({ "error": "Connecte-toi à ton compte History (Paramètres › Compte) pour donner ton avis." }); }
    let img = st(&c); let pic = if regex::Regex::new(r"^data:image/(png|jpeg|webp);base64,").unwrap().is_match(&img) && img.len() < 1_900_000 { json!(img) } else { Value::Null };
    net::api("/api/avis?app=clips", "POST", net::Body::Json(json!({ "stars": num(&a).unwrap_or(0.0), "comment": st(&b).chars().take(500).collect::<String>(), "img": pic })), true)
}
#[tauri::command(async)] fn site() { open_url(net::SITE) }
fn open_url(u: &str) { #[cfg(windows)] { let mut c = std::process::Command::new("explorer.exe"); c.arg(u); let _ = win::hidden(&mut c).spawn(); } #[cfg(not(windows))] { let _ = u; } }
#[tauri::command(async)] fn upd_get() -> Value { net::upd_get() }
#[tauri::command(async)] fn upd_check() -> Value { if cfg!(debug_assertions) { return json!({ "dev": true }); } std::thread::spawn(net::upd_check); json!(true) }
#[tauri::command(async)] fn upd_later() -> Value { if cfg!(debug_assertions) { return json!({ "dev": true }); } net::upd_download(false); json!(true) }
#[tauri::command(async)] fn upd_now() -> Value { if cfg!(debug_assertions) { return json!({ "dev": true }); } net::upd_download(true); json!(true) }
#[tauri::command(async)] fn pick_folder() -> Value {
    use tauri_plugin_dialog::DialogExt;
    match app().handle.dialog().file().blocking_pick_folder().and_then(|p| p.into_path().ok()) { Some(p) => { app().set("dir", json!(p.to_string_lossy())); app().save(); json!(p.to_string_lossy()) } None => Value::Null }
}
#[tauri::command(async)] fn settings() -> Value {
    let a = app();
    let mut v = Value::Object(a.st.lock().unwrap().clone());
    for k in ["token", "token2", "art", "art2", "exes", "names", "favs", "actions", "markers", "mobileKey"] { v.as_object_mut().unwrap().remove(k); }
    let r = a.rec.lock().unwrap();
    let rl = net::RL.lock().unwrap().clone();
    v["rec"] = json!(r.state); v["session"] = json!(r.session.as_ref().map(|s| s.at)); v["captureBackend"] = json!(r.backend); v["captureStats"] = r.stats.clone().unwrap_or(Value::Null); v["nativeFailure"] = json!(r.failure);
    drop(r);
    v["rl"] = json!({ "state": if rl.0.is_empty() { "off".to_string() } else { rl.0 }, "me": if rl.1.is_empty() { Value::Null } else { json!(rl.1) }, "ini": if rl.2.is_empty() { Value::Null } else { json!(rl.2) } });
    v["inGame"] = if in_game() { json!(game_name()) } else { Value::Null };
    v["dir"] = json!(a.root().to_string_lossy()); v["version"] = json!(env!("CARGO_PKG_VERSION"));
    v["noAudio"] = json!(a.b("noAudio")); v["noMic"] = json!(a.b("noMic"));
    v
}
#[tauri::command(async)] fn set_settings(a: A) -> Value {
    let p = a.unwrap_or(json!({})); let ap = app();
    let has = |k: &str| p.get(k).is_some();
    let n = |k: &str| p.get(k).and_then(|v| v.as_f64()).map(|x| x as i64);
    let (mut replay_changed, mut restart) = (false, false);
    if has("replay") { ap.set("replay", json!(p["replay"].as_bool().unwrap_or(false))); replay_changed = true; }
    if let Some(x) = n("seconds").filter(|x| [15, 30, 60, 120].contains(x)) { ap.set("seconds", json!(x)); restart = true; }
    if let Some(x) = n("height").filter(|x| [0, 720, 1080, 1440].contains(x)) { ap.set("height", json!(x)); restart = true; }
    if let Some(x) = n("fps").filter(|x| [30, 60, 120].contains(x)) { ap.set("fps", json!(x)); restart = true; }
    for (k, ok) in [("quality", &["standard", "high", "ultra"][..]), ("codec", &["h264", "hevc"][..]), ("source", &["screen", "game"][..])] {
        if let Some(v) = p[k].as_str().filter(|v| ok.contains(v)) { ap.set(k, json!(v)); restart = true; }
    }
    // Réglages d'un jeu : { game, seconds, height, quality } ; une valeur absente suit le réglage général.
    if let Some(g) = p["perGame"]["game"].as_str().map(core::safe_name).filter(|g| !g.is_empty()) {
        let (w, mut own) = (&p["perGame"], serde_json::Map::new());
        for (k, ok) in [("seconds", &[15, 30, 60, 120][..]), ("height", &[0, 720, 1080, 1440][..])] { if let Some(x) = w[k].as_i64().filter(|x| ok.contains(x)) { own.insert(k.into(), json!(x)); } }
        if let Some(q) = w["quality"].as_str().filter(|q| ["standard", "high", "ultra"].contains(q)) { own.insert("quality".into(), json!(q)); }
        { let mut s = ap.st.lock().unwrap(); if let Some(m) = s.entry("perGame").or_insert(json!({})).as_object_mut() { if own.is_empty() { m.remove(&g); } else { m.insert(g, Value::Object(own)); } } }
        std::thread::spawn(app::apply_profile);
    }
    if let Some(x) = n("maxGB").filter(|x| [0, 10, 20, 50, 100].contains(x)) { ap.set("maxGB", json!(x)); std::thread::spawn(app::prune); }
    if let Some(t) = p["theme"].as_str().filter(|t| ["jaune", "bleu", "rouge", "violet", "vert", "rose"].contains(t)) { ap.set("theme", json!(t)); }
    for k in ["audio", "mic", "onlyGame", "gamePriority", "sound"] { if has(k) { ap.set(k, json!(p[k].as_bool().unwrap_or(false))); if k != "sound" { restart = true; } } }
    if let Some(m) = p["micId"].as_str().filter(|m| m.len() < 300) { ap.set("micId", json!(m)); restart = true; }
    for k in ["autoGoal", "autoMore", "autoPeaks", "micClean"] { if has(k) { ap.set(k, json!(p[k].as_bool().unwrap_or(false))); } }
    if has("padClip") || has("padButton") {
        if has("padClip") { ap.set("padClip", json!(p["padClip"].as_bool().unwrap_or(false))); }
        if let Some(b) = p["padButton"].as_str().filter(|b| ["r3", "l3", "share", "options", "ps", "touchpad"].contains(b)) { ap.set("padButton", json!(b)); }
        ap.rec.lock().unwrap().pads = None; app::set_pad_clip();
    }
    if has("mobile") { let on = p["mobile"].as_bool().unwrap_or(false); ap.set("mobile", json!(on)); std::thread::spawn(move || net::set_mobile(on)); }
    if p["mobileReset"].as_bool() == Some(true) { net::reset_mobile_key(); }
    for k in ["micVol", "gameVol"] { if let Some(x) = n(k) { ap.set(k, json!(x.clamp(0, 200))); } }
    if let Some(x) = n("micDelay") { ap.set("micDelay", json!(x.clamp(-500, 500))); }
    if has("autostart") { let on = p["autostart"].as_bool().unwrap_or(false); ap.set("autostart", json!(on)); if !cfg!(debug_assertions) { win::set_autostart(on); } }
    for k in ["hotClip", "hotShot", "hotMark", "hotRec", "hotReplay"] {
        let Some(v) = p[k].as_str() else { continue };
        if !core::valid_accel(v) { return json!({ "ok": false, "error": "Combinaison non valable (une lettre seule bloquerait ton clavier : ajoute Ctrl, Alt ou Maj)." }); }
        let old = ap.get(k); ap.set(k, json!(v));
        if register_hotkeys().iter().any(|b| b == k) { ap.set(k, old); register_hotkeys(); return json!({ "ok": false, "error": "Cette touche est déjà prise par une autre appli." }); }
    }
    ap.save();
    if replay_changed || restart { ap.rec.lock().unwrap().recover_attempts = 0; }
    if replay_changed { let on = ap.b("replay"); std::thread::spawn(move || app::set_replay(on, false)); } else if restart { std::thread::spawn(app::restart_replay); }
    std::thread::spawn(net::rl_watch);
    json!({ "ok": true })
}
// Liens retirés de l'appli (demande) : gardés côté appli pour les anciennes interfaces.
#[tauri::command(async)] fn noop() -> Value { Value::Null }

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|_app, _argv, _cwd| show_window()))
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_dialog::init())
        .register_asynchronous_uri_scheme_protocol("clip", |_ctx, req, responder| {
            std::thread::spawn(move || {
                let range = req.headers().get("range").and_then(|v| v.to_str().ok()).map(String::from);
                let head = req.method() == tauri::http::Method::HEAD;
                let (code, hs, body) = gallery::protocol(req.uri().path(), range.as_deref(), head);
                let mut b = tauri::http::Response::builder().status(code);
                for (k, v) in hs { b = b.header(k, v); }
                responder.respond(b.body(body).unwrap_or_default());
            });
        })
        .invoke_handler(tauri::generate_handler![win_ctl, list, open, root, copy, fav, rename, remove, trim, sound_info, sound_stems, sound_save, repair, gif, compress, vertical, montage, goals, duo, export_mp4, save_now, session,
            discord, link, to_friend, stats, rl_enable, mobile, art, mics, mic_test, account, connexion, inscription, twofa, forgot, logout, skip, friends, servers, pair_start, pair_poll,
            review, site, upd_get, upd_check, upd_later, upd_now, pick_folder, settings, set_settings, noop])
        .setup(|tapp| {
            let h = tapp.handle().clone();
            let a = app::App::init(h.clone());
            net::init_api();
            app::cleanup_stale();
            let menu = Menu::with_items(&h, &[&MenuItem::with_id(&h, "open", "Ouvrir Clipz", true, None::<&str>)?, &MenuItem::with_id(&h, "quit", "Quitter", true, None::<&str>)?])?;
            let mut tb = TrayIconBuilder::with_id("main").tooltip("Clipz").menu(&menu)
                .on_menu_event(|_app, e| match e.id().as_ref() {
                    "open" => show_window(),
                    "clip" => { std::thread::spawn(|| { app::save_clip(None, false, ""); }); }
                    "session" => { std::thread::spawn(|| { app::toggle_session(); }); }
                    "pause" => { let a = app(); let on = !a.b("replay"); a.set("replay", json!(on)); a.save(); std::thread::spawn(move || app::set_replay(on, false)); }
                    "quit" => quit(),
                    _ => {}
                })
                .on_tray_icon_event(|_t, e| { if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = e { show_window(); } });
            if let Some(i) = h.default_window_icon() { tb = tb.icon(i.clone()); }
            tb.build(&h)?;
            update_tray();
            register_hotkeys();
            if !cfg!(debug_assertions) { win::set_autostart(a.b("autostart")); }
            app::start_fg_watch();
            if !cfg!(debug_assertions) { app::remove_old_version(); }
            if a.b("replay") { std::thread::spawn(|| app::set_replay(true, false)); }
            if a.b("mobile") { std::thread::spawn(|| net::set_mobile(true)); }
            if !std::env::args().any(|x| x == "--demarrage") { create_window(&h); }
            net::start_updater();
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("Clipz n'a pas pu démarrer")
        .run(|_h, e| {
            // Fenêtre fermée : Clipz reste dans la zone de notification (le replay continue).
            if let tauri::RunEvent::ExitRequested { code: None, api, .. } = e { api.prevent_exit(); }
        });
}
