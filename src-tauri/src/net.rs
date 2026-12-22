// Réseau : compte History, clips sur le téléphone (Wi-Fi + tunnel), images des jeux, Rocket League, mises à jour.
use crate::app::{app, in_game, now_ms, uuid};
use crate::core;
use crate::gallery::{self, file_of};
use base64::Engine;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::Manager;

const B64: base64::engine::GeneralPurpose = base64::engine::general_purpose::STANDARD;
pub static API: Mutex<String> = Mutex::new(String::new());
pub const SITE: &str = "https://zyko144.github.io/vercel-ia-/clips/";
pub const MOBILE_WEB: &str = "https://history-clips.vercel.app";
pub const REPO: &str = "zyko144/Clipz-";

fn agent() -> ureq::Agent { ureq::AgentBuilder::new().timeout_connect(Duration::from_secs(8)).build() }
pub fn init_api() {
    *API.lock().unwrap() = "https://vercel-ia.onrender.com".into();
    std::thread::spawn(|| {
        // Adresse du serveur modifiable sans nouvelle version (changement d'hébergeur), seulement en https chez un hébergeur connu.
        if let Ok(r) = agent().get("https://zyko144.github.io/vercel-ia-/api.json").timeout(Duration::from_secs(6)).call() {
            if let Ok(j) = r.into_json::<Value>() {
                let u = j["api"].as_str().unwrap_or("").trim_end_matches('/').to_string();
                if regex::Regex::new(r"^https://[\w.-]+\.(onrender\.com|vercel\.app|fly\.dev|railway\.app|koyeb\.app|up\.railway\.app)$").unwrap().is_match(&u) { *API.lock().unwrap() = u; }
            }
        }
    });
}

// ---------- Compte History : jeton chiffré par Windows ----------
pub fn token() -> Option<String> {
    let t = app().str("token2"); if t.is_empty() { return None; }
    B64.decode(t).ok().and_then(|b| crate::win::unprotect(&b)).and_then(|b| String::from_utf8(b).ok())
}
pub fn set_token(t: Option<&str>) {
    let v = t.and_then(|t| crate::win::protect(t.as_bytes())).map(|b| json!(B64.encode(b))).unwrap_or(Value::Null);
    app().set("token2", v); app().save();
}
pub enum Body<'a> { None, Json(Value), Raw(&'a [u8]) }
pub fn api(path: &str, method: &str, body: Body, auth: bool) -> Value {
    let url = format!("{}{}", API.lock().unwrap(), path);
    let mut req = agent().request(method, &url).set("X-History-Clips-Version", env!("CARGO_PKG_VERSION"));
    if auth { if let Some(t) = token() { req = req.set("Authorization", &format!("Bearer {t}")); } }
    let res = match body {
        Body::Raw(b) => req.timeout(Duration::from_secs(300)).set("Content-Type", "application/octet-stream").send_bytes(b),
        Body::Json(v) => req.timeout(Duration::from_secs(20)).send_json(v),
        Body::None => req.timeout(Duration::from_secs(20)).call(),
    };
    let (status, resp) = match res { Ok(r) => (r.status(), r), Err(ureq::Error::Status(c, r)) => (c, r), Err(_) => return json!({ "status": 0, "error": "Serveur injoignable, vérifie ta connexion." }) };
    let mut v: Value = resp.into_json().unwrap_or(json!({}));
    if !v.is_object() { v = json!({ "data": v }); }
    v["status"] = json!(status); v
}
fn device() -> String { let d = app().str("deviceId"); if !d.is_empty() { return d; } let d = uuid(); app().set("deviceId", json!(d)); app().save(); d }
pub fn logged_in(r: Value) -> Value {
    let Some(t) = r["token"].as_str() else { return json!({ "ok": false, "error": r["error"].as_str().unwrap_or("Connexion impossible.") }) };
    app().set("compte", r["compte"].clone()); app().set("skip", json!(false)); set_token(Some(t));
    app().emit("account:changed", Value::Null);
    if app().b("mobile") { std::thread::spawn(|| { std::thread::sleep(Duration::from_millis(500)); start_tunnel(); }); }
    json!({ "ok": true, "compte": app().get("compte") })
}
pub fn account_get() -> Value {
    if token().is_none() { return json!({ "compte": null, "skipped": app().b("skip") }); }
    let r = api("/api/compte/moi", "GET", Body::None, true);
    if r["status"] == 401 { set_token(None); return json!({ "compte": null }); }
    if r["compte"].is_object() { app().set("compte", r["compte"].clone()); app().save(); }
    json!({ "compte": if r["compte"].is_object() { r["compte"].clone() } else { app().get("compte") }, "offline": r["status"] == 0 })
}
pub fn auth(kind: &str, b: &Value) -> Value {
    let cut = |k: &str, n: usize| -> String { b[k].as_str().unwrap_or("").chars().take(n).collect() };
    let r = api(&format!("/api/compte/{kind}"), "POST", Body::Json(json!({ "pseudo": cut("pseudo", 40), "email": cut("email", 254), "motDePasse": cut("motDePasse", 128), "appareil": device() })), false);
    if r["need2fa"].as_bool() == Some(true) { return json!({ "ok": false, "need2fa": true, "ticket": r["ticket"] }); }
    logged_in(r)
}
pub static PAIR: Mutex<Option<String>> = Mutex::new(None);
pub fn pair_start() -> Value { let r = api("/api/compte/lien/demande", "POST", Body::Json(json!({ "appareil": device(), "nom": "Clipz" })), false); *PAIR.lock().unwrap() = r["ticket"].as_str().map(String::from); r }
pub fn pair_poll() -> Value {
    let Some(t) = PAIR.lock().unwrap().clone() else { return json!({ "error": "Aucune demande en cours." }) };
    let r = api(&format!("/api/compte/lien/attente?ticket={}", enc(&t)), "GET", Body::None, false);
    if r["token"].is_string() { *PAIR.lock().unwrap() = None; return logged_in(r); }
    r
}
pub fn enc(s: &str) -> String { percent_encoding::utf8_percent_encode(s, percent_encoding::NON_ALPHANUMERIC).to_string() }

/// Lien de partage web : le clip est mis en ligne 7 jours.
pub fn make_link(f: &Path) -> Value {
    if token().is_none() { return json!({ "ok": false, "error": "Connecte ton compte History pour créer un lien." }); }
    let ext = if core::is_png(&f.to_string_lossy()) { "png" } else { "mp4" };
    let name: String = f.file_name().map(|n| n.to_string_lossy().chars().take(80).collect()).unwrap_or_default();
    let game: String = f.parent().and_then(|p| p.file_name()).map(|n| n.to_string_lossy().chars().take(80).collect()).unwrap_or_default();
    let Ok(bytes) = std::fs::read(f) else { return json!({ "ok": false, "error": "Clip illisible." }) };
    let r = api(&format!("/api/compte/clip/lien?type={ext}&nom={}&jeu={}", enc(&name), enc(&game)), "POST", Body::Raw(&bytes), true);
    match r["url"].as_str() { Some(u) => json!({ "ok": true, "url": u }), None => json!({ "ok": false, "error": r["error"].as_str().unwrap_or("Lien impossible.") }) }
}
pub fn discord(t: &str, to: &str, guild: &str) -> Value {
    let Some(f) = file_of(t) else { return json!({ "ok": false }) };
    if token().is_none() { return json!({ "ok": false, "error": "Connecte ton compte History pour envoyer sur Discord." }); }
    let size = std::fs::metadata(&f).map(|m| m.len()).unwrap_or(u64::MAX);
    if size > 60 * 1024 * 1024 { return json!({ "ok": false, "error": "Clip trop gros (60 Mo maximum) : coupe-le d'abord." }); }
    let ext = f.extension().map(|e| e.to_string_lossy().to_lowercase()).unwrap_or_default();
    let game: String = f.parent().and_then(|p| p.file_name()).map(|n| n.to_string_lossy().chars().take(80).collect()).unwrap_or_default();
    let mut q = format!("type={ext}&jeu={}&duree={}&source=clips", enc(&game), app().game_i(&game, "seconds"));
    if !to.is_empty() { q += &format!("&a={}", enc(to)); }
    if regex::Regex::new(r"^\d{15,25}$").unwrap().is_match(guild) { q += &format!("&serveur={guild}"); }
    let Ok(bytes) = std::fs::read(&f) else { return json!({ "ok": false }) };
    let r = api(&format!("/api/compte/discord/clip?{q}"), "POST", Body::Raw(&bytes), true);
    if r["ok"].as_bool() == Some(true) { json!({ "ok": true }) } else { json!({ "ok": false, "error": r["error"].as_str().unwrap_or("Envoi impossible.") }) }
}

// ---------- Mobile : tes clips sur le téléphone (même Wi-Fi), lien secret + QR code ----------
pub struct Mobile { pub port: u16, stop: Arc<AtomicBool> }
pub static MOBILE: Mutex<Option<Mobile>> = Mutex::new(None);
pub fn lan_ip() -> Option<String> {
    // Adresse locale utilisée pour sortir sur le réseau (aucun paquet envoyé).
    let s = std::net::UdpSocket::bind("0.0.0.0:0").ok()?; s.connect("192.168.1.1:9").ok()?;
    let ip = s.local_addr().ok()?.ip().to_string();
    (!ip.starts_with("127.") && !ip.starts_with("169.254.") && ip != "0.0.0.0").then_some(ip)
}
pub fn mobile_url() -> Option<String> { let p = MOBILE.lock().unwrap().as_ref()?.port; Some(format!("http://{}:{p}/m/{}/", lan_ip()?, app().str("mobileKey"))) }
fn new_key() -> String { let mut b = [0u8; 18]; let _ = getrandom::getrandom(&mut b); base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(b) }
pub fn set_mobile(on: bool) {
    if !on { stop_tunnel(); if let Some(m) = MOBILE.lock().unwrap().take() { m.stop.store(true, Ordering::SeqCst); } return; }
    if MOBILE.lock().unwrap().is_some() { return; }
    if app().str("mobileKey").is_empty() { app().set("mobileKey", json!(new_key())); app().save(); }
    let want = app().i("mobilePort"); let want = if want > 0 { want as u16 } else { 47321 };
    let srv = tiny_http::Server::http(("0.0.0.0", want)).or_else(|_| tiny_http::Server::http(("0.0.0.0", 0)));
    let Ok(srv) = srv else { return };
    let port = srv.server_addr().to_ip().map(|a| a.port()).unwrap_or(want);
    app().set("mobilePort", json!(port)); app().save();
    let stop = Arc::new(AtomicBool::new(false));
    *MOBILE.lock().unwrap() = Some(Mobile { port, stop: stop.clone() });
    std::thread::spawn(move || {
        while !stop.load(Ordering::SeqCst) {
            if let Ok(Some(req)) = srv.recv_timeout(Duration::from_millis(500)) { std::thread::spawn(move || mobile_req(req)); }
        }
    });
    std::thread::spawn(start_tunnel);
}
fn header(k: &str, v: &str) -> tiny_http::Header { tiny_http::Header::from_bytes(k.as_bytes(), v.as_bytes()).unwrap() }
fn mobile_req(req: tiny_http::Request) {
    let a = app();
    let send = |req: tiny_http::Request, code: u16, ct: &str, body: Vec<u8>| {
        let r = tiny_http::Response::from_data(body).with_status_code(code).with_header(header("Content-Type", ct)).with_header(header("Cache-Control", "no-store"))
            .with_header(header("X-Content-Type-Options", "nosniff")).with_header(header("Referrer-Policy", "no-referrer")).with_header(header("Access-Control-Allow-Origin", "*"));
        let _ = req.respond(r);
    };
    if *req.method() == tiny_http::Method::Options {
        let r = tiny_http::Response::empty(204).with_header(header("Access-Control-Allow-Origin", "*")).with_header(header("Access-Control-Allow-Methods", "GET, POST, HEAD")).with_header(header("Access-Control-Allow-Headers", "Range"));
        let _ = req.respond(r); return;
    }
    let key = a.str("mobileKey"); let prefix = format!("/m/{key}/");
    let url = req.url().to_string();
    let (path, query) = url.split_once('?').unwrap_or((&url, ""));
    if key.is_empty() || !path.starts_with(&prefix) { return send(req, 404, "text/plain", vec![]); }
    let rest = percent_encoding::percent_decode_str(&path[prefix.len()..]).decode_utf8_lossy().to_string();
    let asset = |n: &str| a.handle.asset_resolver().get(n.to_string()).map(|x| x.bytes().to_vec());
    match rest.as_str() {
        "" => return send(req, 200, "text/html; charset=utf-8", asset("mobile.html").unwrap_or_default()),
        "mobile.js" => return send(req, 200, "text/javascript; charset=utf-8", asset("mobile.js").unwrap_or_default()),
        "mobile.css" => return send(req, 200, "text/css; charset=utf-8", asset("mobile.css").unwrap_or_default()),
        "icon.png" => return send(req, 200, "image/png", asset("icon.png").unwrap_or_default()),
        "api/list" => {
            let clips: Vec<Value> = gallery::clip_list().into_iter().filter(|c| c["pending"] != json!(true)).map(|c| {
                let ext = c["url"].as_str().and_then(|u| u.rsplit('.').next()).unwrap_or("").to_string();
                json!({ "token": c["token"], "game": c["game"], "name": c["name"], "at": c["at"], "size": c["size"], "image": c["image"], "fav": c["fav"], "marks": c["marks"], "ext": ext })
            }).collect();
            let art2 = a.get("art2");
            let mut art = serde_json::Map::new();
            for c in &clips { if let Some(g) = c["game"].as_str() { art.insert(g.into(), art2[g]["img"].clone()); } }
            return send(req, 200, "application/json", json!({ "clips": clips, "art": art, "theme": a.str("theme") }).to_string().into_bytes());
        }
        _ => {}
    }
    if let Some(t) = rest.strip_prefix("api/fav/") { if *req.method() == tiny_http::Method::Post { let on = gallery::fav(t); a.changed(); return send(req, 200, "application/json", json!({ "fav": on }).to_string().into_bytes()); } }
    if let Some(t) = rest.strip_prefix("t/").and_then(|x| x.strip_suffix(".jpg")) {
        let jpg = file_of(t).filter(|f| !core::is_png(&f.to_string_lossy())).and_then(|f| gallery::thumb_of(&f));
        return match jpg.and_then(|j| std::fs::read(j).ok()) { Some(b) => send(req, 200, "image/jpeg", b), None => send(req, 404, "text/plain", vec![]) };
    }
    if let Some(rest2) = rest.strip_prefix("f/") {
        let t = rest2.split('.').next().unwrap_or("");
        let Some(f) = file_of(t) else { return send(req, 404, "text/plain", vec![]) };
        let range = req.headers().iter().find(|h| h.field.equiv("Range")).map(|h| h.value.as_str().to_string());
        let head = *req.method() == tiny_http::Method::Head;
        if range.is_none() && !head {
            // Fichier complet en flux : même qualité que sur le PC, sans tout charger en mémoire.
            let Ok(fh) = std::fs::File::open(&f) else { return send(req, 404, "text/plain", vec![]) };
            let len = fh.metadata().map(|m| m.len() as usize).ok();
            let mut r = tiny_http::Response::new(tiny_http::StatusCode(200), vec![header("Accept-Ranges", "bytes"), header("Access-Control-Allow-Origin", "*")], fh, len, None);
            if query.contains("dl") { r.add_header(header("Content-Disposition", &format!("attachment; filename*=UTF-8''{}", enc(&f.file_name().unwrap_or_default().to_string_lossy())))); }
            let _ = req.respond(r); return;
        }
        let (code, hs, body) = gallery::serve(&f, range.as_deref(), head);
        let mut r = tiny_http::Response::from_data(body).with_status_code(code);
        for (k, v) in hs { if k != "Content-Length" { r.add_header(header(&k, &v)); } }
        let _ = req.respond(r); return;
    }
    send(req, 404, "text/plain", vec![])
}
fn qr(text: &str) -> String {
    let code = qrcode::QrCode::new(text.as_bytes()).map(|c| c.render::<qrcode::render::svg::Color>().min_dimensions(220, 220).quiet_zone(true).build()).unwrap_or_default();
    format!("data:image/svg+xml;base64,{}", B64.encode(code))
}
pub fn mobile_get() -> Value {
    if app().b("mobile") { std::thread::spawn(start_tunnel); }
    let url = mobile_url();
    let away = if TUNNEL_URL.lock().unwrap().is_some() { "on" } else if token().is_some() { "starting" } else { "login" };
    json!({ "on": app().b("mobile"), "url": url, "web": MOBILE_WEB, "away": away, "webQr": qr(MOBILE_WEB), "qr": url.as_deref().map(qr), "noLan": app().b("mobile") && lan_ip().is_none() })
}

// ---------- Accès partout (4G) : tunnel https Cloudflare, adresse retrouvée par l'appli mobile via le compte ----------
static TUNNEL: Mutex<Option<std::process::Child>> = Mutex::new(None);
static TUNNEL_URL: Mutex<Option<String>> = Mutex::new(None);
static TUNNEL_GEN: AtomicU64 = AtomicU64::new(0);
fn cloudflared() -> Option<PathBuf> {
    let f = app().data.join("cloudflared.exe");
    if std::fs::metadata(&f).map(|m| m.len() > 5_000_000).unwrap_or(false) { return Some(f); }
    let r = agent().get("https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-windows-amd64.exe").timeout(Duration::from_secs(180)).call().ok()?;
    let mut bytes = vec![]; std::io::Read::read_to_end(&mut r.into_reader().take(200_000_000), &mut bytes).ok()?;
    let part = f.with_extension("part"); std::fs::write(&part, bytes).ok()?; std::fs::rename(part, &f).ok()?;
    Some(f)
}
use std::io::Read as _;
fn register_pc() {
    let Some(u) = TUNNEL_URL.lock().unwrap().clone() else { return };
    if token().is_none() { return; }
    let host = std::env::var("COMPUTERNAME").unwrap_or_else(|_| "PC".into());
    api("/api/compte/clips/pc", "POST", Body::Json(json!({ "url": format!("{u}/m/{}/", app().str("mobileKey")), "nom": host })), true);
}
pub fn start_tunnel() {
    if !cfg!(windows) || TUNNEL.lock().unwrap().is_some() || token().is_none() { return; }
    let Some(port) = MOBILE.lock().unwrap().as_ref().map(|m| m.port) else { return };
    let Some(bin) = cloudflared() else { return };
    let mut c = std::process::Command::new(bin);
    crate::win::hidden(c.args(["tunnel", "--no-autoupdate", "--url", &format!("http://127.0.0.1:{port}")]).stdout(std::process::Stdio::null()).stderr(std::process::Stdio::piped()));
    let Ok(mut child) = c.spawn() else { return };
    let err = child.stderr.take().unwrap();
    let mut t = TUNNEL.lock().unwrap(); if t.is_some() { let _ = child.kill(); return; } *t = Some(child); drop(t);
    let gen = TUNNEL_GEN.fetch_add(1, Ordering::SeqCst) + 1;
    std::thread::spawn(move || {
        use std::io::BufRead;
        let re = regex::Regex::new(r"https://[a-z0-9-]+\.trycloudflare\.com").unwrap();
        for line in std::io::BufReader::new(err).lines().map_while(Result::ok) {
            if let Some(m) = re.find(&line) { if TUNNEL_URL.lock().unwrap().is_none() { *TUNNEL_URL.lock().unwrap() = Some(m.as_str().into()); register_pc(); app().changed(); } }
        }
        // Tunnel fermé : relancé tant que l'option est active.
        if TUNNEL_GEN.load(Ordering::SeqCst) != gen { return; }
        *TUNNEL.lock().unwrap() = None; *TUNNEL_URL.lock().unwrap() = None;
        if app().b("mobile") && !app().closing.load(Ordering::SeqCst) { std::thread::sleep(Duration::from_secs(15)); start_tunnel(); }
    });
    std::thread::spawn(move || { while TUNNEL_GEN.load(Ordering::SeqCst) == gen { std::thread::sleep(Duration::from_secs(600)); if TUNNEL_GEN.load(Ordering::SeqCst) == gen { register_pc(); } } });
}
pub fn stop_tunnel() {
    TUNNEL_GEN.fetch_add(1, Ordering::SeqCst);
    if let Some(mut c) = TUNNEL.lock().unwrap().take() { let _ = c.kill(); }
    *TUNNEL_URL.lock().unwrap() = None;
    if token().is_some() { std::thread::spawn(|| { api("/api/compte/clips/pc", "POST", Body::Json(json!({ "url": "" })), true); }); }
}
pub fn reset_mobile_key() { app().set("mobileKey", json!(new_key())); app().save(); std::thread::spawn(register_pc); }

// ---------- Images des jeux : Steam (local puis en ligne), Pulse, icône du .exe ----------
fn resize_jpg(src: &Path, dest: &Path, cover: bool) -> bool {
    // Jaquette : format Steam 600×900 (2:3), recadrée si l'image source n'est pas exactement à ce format.
    let vf = if cover { "scale=600:900:force_original_aspect_ratio=increase,crop=600:900" } else { "scale='min(960,iw)':'min(540,ih)':force_original_aspect_ratio=decrease" };
    crate::media::run(&core::s(["-y".to_string(), "-i".into(), src.to_string_lossy().into(), "-vf".into(), vf.into(), "-q:v".into(), "3".into(), dest.to_string_lossy().into()]), true).is_ok() && dest.is_file()
}
fn steam_roots() -> Vec<PathBuf> {
    let mut v: Vec<PathBuf> = crate::win::steam_path().map(PathBuf::from).into_iter().collect();
    v.push(PathBuf::from(std::env::var("ProgramFiles(x86)").unwrap_or_else(|_| "C:\\Program Files (x86)".into())).join("Steam"));
    v
}
fn local_steam_art(name: &str, exe: &str, cover: bool) -> Option<PathBuf> {
    let mut bases = steam_roots();
    if let Some(m) = regex::Regex::new(r"(?i)^(.*)[\\/]steamapps[\\/]").unwrap().captures(exe) { bases.push(PathBuf::from(&m[1])); }
    let mut libs = bases.clone();
    for b in &bases { let vdf = std::fs::read_to_string(b.join("steamapps").join("libraryfolders.vdf")).unwrap_or_default(); for m in regex::Regex::new(r#""path"\s*"([^"\r\n]+)""#).unwrap().captures_iter(&vdf) { libs.push(PathBuf::from(m[1].replace("\\\\", "\\"))); } }
    let term = core::art_term(name); let mut id = None;
    'outer: for l in &libs { for f in std::fs::read_dir(l.join("steamapps")).into_iter().flatten().flatten().take(1000) {
        let n = f.file_name().to_string_lossy().to_string();
        if !n.starts_with("appmanifest_") { continue; }
        let text = std::fs::read_to_string(f.path()).unwrap_or_default();
        if let Some(t) = regex::Regex::new(r#""name"\s*"([^"\r\n]+)""#).unwrap().captures(&text) { if core::art_match(&term, &t[1]) { id = n.trim_start_matches("appmanifest_").trim_end_matches(".acf").parse::<u64>().ok(); break 'outer; } }
    } }
    let id = id?;
    for b in &bases {
        let cache = b.join("appcache").join("librarycache");
        let mut files = vec![];
        for e in std::fs::read_dir(cache.join(id.to_string())).into_iter().flatten().flatten() {
            let n = e.file_name().to_string_lossy().to_lowercase();
            let wanted = |n: &str| if cover { n.starts_with("library_600x900") || n.starts_with("library_capsule") } else { n.starts_with("header") || n.starts_with("library_hero") };
            if wanted(&n) && (n.ends_with(".jpg") || n.ends_with(".png")) { files.push(e.path()); }
            if e.path().is_dir() { for e2 in std::fs::read_dir(e.path()).into_iter().flatten().flatten() { let n2 = e2.file_name().to_string_lossy().to_lowercase(); if wanted(&n2) { files.push(e2.path()); } } }
        }
        let names: &[&str] = if cover { &["library_600x900_2x.jpg", "library_600x900.jpg"] } else { &["header.jpg", "library_hero.jpg"] };
        for n in names { let f = cache.join(format!("{id}_{n}")); if f.is_file() { files.push(f); } }
        files.sort_by_key(|f| { let s = f.to_string_lossy().to_lowercase(); (s.contains("hero"), !(cover && s.contains("_2x")), s.contains("_2x") && !cover) });
        if let Some(f) = files.into_iter().next() { return Some(f); }
    }
    None
}
fn pulse_art(name: &str, cover: bool) -> (Option<PathBuf>, Option<String>) {
    let base = PathBuf::from(std::env::var("APPDATA").unwrap_or_default()).join("com.ath.pulse");
    let cache: Value = std::fs::read_to_string(base.join("library-cache.json")).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or(json!({}));
    let term = core::art_term(name);
    let g = cache["byStore"].as_object().into_iter().flat_map(|m| m.values()).filter_map(|v| v.as_array()).flatten().find(|x| x["title"].as_str().map(|t| core::art_match(&term, t)).unwrap_or(false)).cloned();
    let Some(g) = g else { return (None, None) };
    let key: String = g["key"].as_str().unwrap_or("").to_lowercase().chars().map(|c| if c.is_ascii_alphanumeric() || "_.-".contains(c) { c } else { '_' }).collect();
    let dir = base.join("art").join(key);
    let files: Vec<String> = std::fs::read_dir(&dir).into_iter().flatten().flatten().map(|e| e.file_name().to_string_lossy().to_string()).collect();
    let order: [&str; 2] = if cover { ["cover", "hero"] } else { ["hero", "cover"] };
    let f = if cover { files.iter().find(|x| x.starts_with("cover.") && !x.ends_with(".tmp")).map(|f| dir.join(f)) } else { order.iter().find_map(|k| files.iter().find(|x| x.starts_with(&format!("{k}.")) && !x.ends_with(".tmp"))).map(|f| dir.join(f)) };
    let remote = if cover { g["remoteArt"]["cover"].as_str() } else { g["remoteArt"][order[0]].as_str().or(g["remoteArt"][order[1]].as_str()) };
    (f, remote.map(String::from))
}
fn download_image(url: &str, dest: &Path) -> bool {
    let Ok(r) = agent().get(url).timeout(Duration::from_secs(8)).call() else { return false };
    if !r.content_type().starts_with("image/") { return false; }
    let mut b = vec![]; if r.into_reader().take(8 * 1024 * 1024).read_to_end(&mut b).is_err() { return false; }
    std::fs::write(dest, b).is_ok()
}
fn cached_art(name: &str, exe: &str, remote: Option<String>, cover: bool) -> Option<String> {
    let dir = app().data.join("game-art"); let _ = std::fs::create_dir_all(&dir);
    let key = hex::encode(<sha2::Sha256 as sha2::Digest>::digest(name.as_bytes()));
    let dest = dir.join(format!("{key}{}.jpg", if cover { "-cover" } else { "" }));
    if let Ok(b) = std::fs::read(&dest) { return Some(format!("data:image/jpeg;base64,{}", B64.encode(b))); }
    let (pf, purl) = pulse_art(name, cover);
    let tmp = dir.join(format!("{key}{}.src", if cover { "-cover" } else { "" }));
    let src = local_steam_art(name, exe, cover).or(pf).or_else(|| { let u = remote.or(purl)?; download_image(&u, &tmp).then(|| tmp.clone()) })?;
    let ok = resize_jpg(&src, &dest, cover); let _ = std::fs::remove_file(&tmp);
    if !ok { return None; }
    // 128 fonds gardés au maximum.
    let mut all: Vec<(std::time::SystemTime, PathBuf)> = std::fs::read_dir(&dir).into_iter().flatten().flatten().filter(|e| e.file_name().to_string_lossy().ends_with(".jpg")).filter_map(|e| Some((e.metadata().ok()?.modified().ok()?, e.path()))).collect();
    if all.len() > 128 { all.sort(); for (_, p) in &all[..all.len() - 128] { let _ = std::fs::remove_file(p); } }
    std::fs::read(&dest).ok().map(|b| format!("data:image/jpeg;base64,{}", B64.encode(b)))
}
fn exe_icon(exe: &str) -> Option<String> {
    if !Path::new(exe).is_file() { return None; }
    let dir = app().data.join("game-art"); let _ = std::fs::create_dir_all(&dir);
    let f = dir.join(format!("icon-{}.png", &hex::encode(<sha2::Sha256 as sha2::Digest>::digest(exe.as_bytes()))[..24]));
    if !f.is_file() {
        #[cfg(windows)] {
            let script = "Add-Type -AssemblyName System.Drawing; $i=[System.Drawing.Icon]::ExtractAssociatedIcon($env:CLIPZ_EXE); if($i){$i.ToBitmap().Save($env:CLIPZ_OUT,[System.Drawing.Imaging.ImageFormat]::Png)}";
            let mut c = std::process::Command::new("powershell.exe"); c.args(["-NoProfile", "-Command", script]).env("CLIPZ_EXE", exe).env("CLIPZ_OUT", &f);
            let _ = crate::win::hidden(&mut c).status();
        }
    }
    std::fs::read(&f).ok().filter(|b| b.len() > 300).map(|b| format!("data:image/png;base64,{}", B64.encode(b)))
}
fn steam_lookup(name: &str) -> Value {
    let mut a = json!({ "at": now_ms() });
    let term = core::art_term(name);
    a["coverTried"] = json!(true);
    let j: Value = agent().get(&format!("https://store.steampowered.com/api/storesearch/?term={}&l=french&cc=FR", enc(&term))).timeout(Duration::from_secs(8)).call().ok().and_then(|r| r.into_json().ok()).unwrap_or(json!({}));
    // Seulement si Steam trouve vraiment CE jeu (sinon « Bureau » ou « Chrome » donnaient un jeu au hasard).
    // Jeux retirés de la recherche Steam mais dont les images existent toujours.
    let known = [("rocketleague", 252950u64), ("grandtheftautov", 271590), ("garrysmod", 4000)];
    let flat: String = term.to_lowercase().chars().filter(|c| c.is_ascii_alphanumeric()).collect();
    let found = known.iter().find(|(k, _)| flat == *k).map(|(_, id)| *id);
    let Some(id) = found.or_else(|| j["items"].as_array().into_iter().flatten().find(|x| x["name"].as_str().map(|n| core::art_match(&term, n)).unwrap_or(false)).and_then(|x| x["id"].as_u64())) else { return a };
    let classic = |f: &str| format!("https://cdn.cloudflare.steamstatic.com/steam/apps/{id}/{f}");
    a["img"] = json!(classic("header.jpg")); a["logo"] = json!(classic("logo.png")); a["hero"] = json!(classic("library_hero.jpg")); a["cover"] = json!(classic("library_600x900_2x.jpg"));
    let input = json!({ "ids": [{ "appid": id }], "context": { "language": "french", "country_code": "FR" }, "data_request": { "include_assets": true } });
    if let Ok(r) = agent().get(&format!("https://api.steampowered.com/IStoreBrowseService/GetItems/v1/?input_json={}", enc(&input.to_string()))).timeout(Duration::from_secs(8)).call() {
        let j: Value = r.into_json().unwrap_or(json!({}));
        let asf = &j["response"]["store_items"][0]["assets"];
        if let Some(fmt) = asf["asset_url_format"].as_str() {
            let u = |f: &Value| f.as_str().map(|f| format!("https://shared.akamai.steamstatic.com/store_item_assets/{}", fmt.replace("${FILENAME}", f)));
            if let Some(x) = u(&asf["header"]).or_else(|| u(&asf["main_capsule"])) { a["img"] = json!(x); }
            if let Some(x) = u(&asf["library_hero"]).or_else(|| u(&asf["library_hero_2x"])) { a["hero"] = json!(x); }
            if let Some(x) = u(&asf["library_capsule_2x"]).or_else(|| u(&asf["library_capsule"])) { a["cover"] = json!(x); }
        }
    }
    a
}
pub fn games_art(names: &[String]) -> Value {
    let a = app(); let mut out = serde_json::Map::new();
    for name in names.iter().take(40) {
        if core::art_term(name).is_empty() || name.to_lowercase().contains("roblox") { out.insert(name.clone(), json!({})); continue; }
        let exe = a.get("exes")[name].as_str().unwrap_or("").to_string();
        let mut bg = cached_art(name, &exe, None, false);
        let mut cover = cached_art(name, &exe, None, true);
        let mut info = a.get("art2")[name].clone();
        let stale = !info.is_object() || info["coverTried"] != true || now_ms() - info["at"].as_f64().unwrap_or(0.0) > if info["img"].is_string() { 30.0 } else { 7.0 } * 86_400_000.0;
        if (bg.is_none() || cover.is_none()) && stale { info = steam_lookup(name); let mut st = a.st.lock().unwrap(); if let Some(Value::Object(m)) = st.get_mut("art2") { m.insert(name.clone(), info.clone()); } drop(st); a.save(); }
        if bg.is_none() { if let Some(u) = info["img"].as_str() { bg = cached_art(name, &exe, Some(u.into()), false); } }
        // Vraie jaquette verticale (comme la bibliothèque Steam).
        if cover.is_none() { if let Some(u) = info["cover"].as_str() { cover = cached_art(name, &exe, Some(u.into()), true); } }
        out.insert(name.clone(), json!({ "img": bg, "hero": bg, "cover": cover, "icon": exe_icon(&exe) }));
    }
    Value::Object(out)
}

// ---------- Rocket League : API officielle « Stats API » (buts marqués sur la barre du lecteur) ----------
static RL_GEN: AtomicU64 = AtomicU64::new(0);
static RL_ON: AtomicBool = AtomicBool::new(false);
pub static RL: Mutex<(String, String, String)> = Mutex::new((String::new(), String::new(), String::new())); // (état, pseudo, ini)
static RL_TRIED: AtomicBool = AtomicBool::new(false);
fn rl_root() -> Option<PathBuf> {
    let has = |d: PathBuf| d.join("TAGame").join("Config").is_dir().then_some(d);
    let exes = app().get("exes");
    if let Some(e) = exes.as_object().and_then(|m| m.iter().find(|(g, e)| g.to_lowercase().replace(' ', "").contains("rocketleague") && e.as_str().map(|x| x.to_lowercase().ends_with(".exe")).unwrap_or(false))).and_then(|(_, e)| e.as_str()) {
        if let Some(r) = Path::new(e).parent().and_then(|p| p.parent()).and_then(|p| p.parent()).and_then(|p| has(p.to_path_buf())) { return Some(r); }
    }
    let man = PathBuf::from(std::env::var("ProgramData").unwrap_or_else(|_| "C:\\ProgramData".into())).join("Epic").join("EpicGamesLauncher").join("Data").join("Manifests");
    for f in std::fs::read_dir(man).into_iter().flatten().flatten() {
        let j: Value = std::fs::read_to_string(f.path()).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or(json!({}));
        if j["DisplayName"].as_str().map(|n| n.to_lowercase().contains("rocket league")).unwrap_or(false) || j["AppName"] == "Sugar" { if let Some(r) = j["InstallLocation"].as_str().and_then(|l| has(PathBuf::from(l))) { return Some(r); } }
    }
    for r in steam_roots().into_iter().chain(["C:\\Steam", "D:\\Steam", "D:\\SteamLibrary", "E:\\SteamLibrary"].map(PathBuf::from)) { if let Some(x) = has(r.join("steamapps").join("common").join("rocketleague")) { return Some(x); } }
    ["C:\\Program Files\\Epic Games\\rocketleague", "D:\\Epic Games\\rocketleague", "D:\\Program Files\\Epic Games\\rocketleague"].into_iter().find_map(|d| has(PathBuf::from(d)))
}
fn rl_read_ini() -> Option<(PathBuf, core::StatsIni)> {
    let Some(root) = rl_root() else { RL.lock().unwrap().2 = "introuvable".into(); return None };
    let dir = root.join("TAGame").join("Config");
    let file = if dir.join("TAStatsAPI.ini").is_file() { dir.join("TAStatsAPI.ini") } else { dir.join("DefaultStatsAPI.ini") };
    let r = core::enable_stats_ini(&std::fs::read_to_string(&file).unwrap_or_default());
    app().set("rlPort", json!(r.web_port));
    RL.lock().unwrap().2 = if r.changed { "à activer".into() } else { "active".into() };
    Some((file, r))
}
pub fn rl_enable(elevate: bool) -> Value {
    let Some((file, ini)) = rl_read_ini() else { return json!({ "ok": false, "error": "Lance Rocket League une fois en plein écran pour que Clipz trouve le jeu." }) };
    if !ini.changed { return json!({ "ok": true, "already": true }); }
    if std::fs::write(&file, &ini.text).is_err() {
        if !elevate { return json!({ "ok": false, "error": "autorisation nécessaire" }); }
        // Dossier du jeu protégé (Program Files) : copie avec l'autorisation Windows.
        let tmp = std::env::temp_dir().join(format!("clipz-stats-{}.ini", uuid()));
        let _ = std::fs::write(&tmp, &ini.text);
        #[cfg(windows)] {
            let arg = format!("Start-Process -Verb RunAs -Wait -WindowStyle Hidden cmd.exe -ArgumentList '/c copy /y \"{}\" \"{}\"'", tmp.display(), file.display());
            let mut c = std::process::Command::new("powershell.exe"); c.args(["-NoProfile", "-Command", &arg]); let _ = crate::win::hidden(&mut c).status();
        }
        let _ = std::fs::remove_file(tmp);
    }
    rl_read_ini(); app().save(); app().changed();
    if RL.lock().unwrap().2 == "active" { json!({ "ok": true, "restart": true }) } else { json!({ "ok": false, "error": "Le fichier du jeu n'a pas pu être modifié." }) }
}
pub fn rl_watch() {
    let want = app().b("replay") && in_game() && app().fg_game.lock().unwrap().to_lowercase().replace(' ', "").contains("rocketleague");
    if !want { RL_GEN.fetch_add(1, Ordering::SeqCst); RL_ON.store(false, Ordering::SeqCst); RL.lock().unwrap().0 = "off".into(); return; }
    if RL_ON.swap(true, Ordering::SeqCst) { return; }
    let gen = RL_GEN.fetch_add(1, Ordering::SeqCst) + 1;
    std::thread::spawn(move || {
        let ini = RL.lock().unwrap().2.clone();
        if ini.is_empty() || ini == "introuvable" { rl_read_ini(); }
        // Activation automatique (sans fenêtre d'autorisation) ; sinon le bouton des paramètres le fait.
        if RL.lock().unwrap().2 == "à activer" && !RL_TRIED.swap(true, Ordering::SeqCst) {
            let r = rl_enable(false);
            if r["ok"] == true && r["already"] != true { app().notify("Détection des buts activée", "Redémarre Rocket League une fois : tes buts seront marqués tout seuls."); }
            else if r["ok"] != true { app().notify("Détection des buts à activer", "Ouvre Paramètres › Clips auto › « Activer dans Rocket League » (Windows demandera l'autorisation)."); }
        }
        while RL_GEN.load(Ordering::SeqCst) == gen {
            let port = { let p = app().i("rlPort"); if p > 0 { p } else { 49124 } };
            if let Ok((mut ws, _)) = tungstenite::connect(format!("ws://127.0.0.1:{port}")) {
                if let tungstenite::stream::MaybeTlsStream::Plain(s) = ws.get_mut() { let _ = s.set_read_timeout(Some(Duration::from_secs(1))); }
                RL.lock().unwrap().0 = "on".into(); app().changed();
                let mut replay = false;
                while RL_GEN.load(Ordering::SeqCst) == gen {
                    match ws.read() {
                        Ok(tungstenite::Message::Text(t)) => on_rl(&t, &mut replay),
                        Ok(_) => {}
                        Err(tungstenite::Error::Io(e)) if matches!(e.kind(), std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut) => {}
                        Err(_) => break,
                    }
                }
                RL.lock().unwrap().0 = "off".into();
            }
            for _ in 0..10 { if RL_GEN.load(Ordering::SeqCst) != gen { return; } std::thread::sleep(Duration::from_secs(1)); }
        }
    });
}
static RL_LAST_AUTO: Mutex<f64> = Mutex::new(0.0);
fn on_rl(raw: &str, replay: &mut bool) {
    let Ok(m) = serde_json::from_str::<Value>(raw) else { return };
    let data = match &m["Data"] { Value::String(s) => serde_json::from_str(s).unwrap_or(json!({})), v => v.clone() };
    let Some(event) = m["Event"].as_str() else { return };
    let me = RL.lock().unwrap().1.clone();
    match event {
        "UpdateState" => { if !*replay && data["Game"]["bHasTarget"] == true { if let Some(n) = data["Game"]["Target"]["Name"].as_str() { RL.lock().unwrap().1 = n.into(); } } }
        "RoundStarted" | "MatchCreated" | "MatchInitialized" | "CountdownBegin" => *replay = false,
        "GoalScored" => {
            let mine = !me.is_empty() && data["Scorer"]["Name"].as_str() == Some(&me);
            let assist = !me.is_empty() && data["Assister"]["Name"].as_str() == Some(&me);
            *replay = true;
            let a = app();
            rl_action(if mine { "but" } else if assist { "passe décisive" } else { "but" }, a.b("autoGoal") && (mine || (assist && a.b("autoMore"))));
        }
        // Seulement les actions importantes : pas de démolitions ni de simples arrêts.
        "StatfeedEvent" if !me.is_empty() && data["MainTarget"]["Name"].as_str() == Some(&me) && data["EventName"] == "EpicSave" => rl_action("arrêt décisif", app().b("autoMore")),
        _ => {}
    }
}
fn rl_action(kind: &'static str, clip: bool) {
    let a = app(); a.markers_push(); a.save(); crate::app::log_action(kind);
    let mut last = RL_LAST_AUTO.lock().unwrap();
    if !clip || now_ms() - *last < 8000.0 || a.rec.lock().unwrap().state != "on" { return; }
    *last = now_ms();
    // Attendre la célébration pour qu'elle soit dans le clip.
    std::thread::spawn(move || { std::thread::sleep(Duration::from_secs(3)); crate::app::save_clip(Some(crate::app::game_name()), false, kind); });
}

// ---------- Mises à jour : release GitHub « latest » (latest.json + installateur vérifié par SHA-256) ----------
pub static UPD: Mutex<Value> = Mutex::new(Value::Null);
static UPD_BUSY: AtomicBool = AtomicBool::new(false);
fn upd_emit(patch: Value) {
    let mut u = UPD.lock().unwrap();
    if !u.is_object() { *u = json!({ "state": "idle", "version": null, "percent": 0, "now": false }); }
    for (k, v) in patch.as_object().unwrap() { u[k] = v.clone(); }
    let v = u.clone(); drop(u); app().emit("update:state", v);
}
pub fn upd_get() -> Value { let u = UPD.lock().unwrap().clone(); let mut u = if u.is_object() { u } else { json!({ "state": "idle" }) }; u["current"] = json!(env!("CARGO_PKG_VERSION")); u["packaged"] = json!(!cfg!(debug_assertions)); u }
fn newer(a: &str, b: &str) -> bool { let p = |s: &str| s.split('.').map(|x| x.parse::<u64>().unwrap_or(0)).collect::<Vec<_>>(); p(a) > p(b) }
pub fn upd_check() {
    if UPD_BUSY.load(Ordering::SeqCst) || UPD.lock().unwrap()["state"] == "ready" { return; }
    upd_emit(json!({ "state": "checking", "error": null }));
    let url = format!("https://github.com/{REPO}/releases/download/latest/latest.json");
    match agent().get(&url).timeout(Duration::from_secs(15)).call().ok().and_then(|r| r.into_json::<Value>().ok()) {
        Some(j) if j["version"].as_str().map(|v| newer(v, env!("CARGO_PKG_VERSION"))).unwrap_or(false) => {
            let fresh = UPD.lock().unwrap()["version"] != j["version"];
            upd_emit(json!({ "state": "available", "version": j["version"], "notes": j["notes"], "url": j["url"], "sha256": j["sha256"], "error": null }));
            if fresh && app().handle.get_webview_window("main").map(|w| !w.is_visible().unwrap_or(false)).unwrap_or(true) {
                app().notify(&format!("Clipz {} est disponible", j["version"].as_str().unwrap_or("")), "Ouvre Clipz pour installer la mise à jour.");
            }
        }
        Some(_) => upd_emit(json!({ "state": "uptodate", "now": false, "version": null })),
        None => upd_emit(json!({ "state": "error", "error": "Vérification impossible (hors ligne ?)" })),
    }
}
pub fn upd_download(now: bool) {
    if now { upd_emit(json!({ "now": true })); }
    if UPD.lock().unwrap()["state"] == "ready" { if now { upd_install(); } return; }
    if UPD_BUSY.swap(true, Ordering::SeqCst) { return; }
    std::thread::spawn(move || {
        let r = (|| -> Result<(), String> {
            let u = UPD.lock().unwrap().clone();
            let (Some(url), Some(sha)) = (u["url"].as_str().map(String::from), u["sha256"].as_str().map(String::from)) else { return Err("Aucune mise à jour.".into()) };
            upd_emit(json!({ "state": "progress", "percent": 0 }));
            let resp = agent().get(&url).timeout(Duration::from_secs(600)).call().map_err(|e| e.to_string())?;
            let total: f64 = resp.header("Content-Length").and_then(|v| v.parse().ok()).unwrap_or(0.0);
            let mut rd = resp.into_reader(); let mut data = vec![]; let mut buf = vec![0u8; 256 * 1024]; let mut last = 0;
            loop { let n = rd.read(&mut buf).map_err(|e| e.to_string())?; if n == 0 { break; } data.extend_from_slice(&buf[..n]);
                if total > 0.0 { let p = ((data.len() as f64 / total) * 100.0) as i64; if p != last { last = p; upd_emit(json!({ "percent": p.min(100) })); } } }
            if hex::encode(<sha2::Sha256 as sha2::Digest>::digest(&data)) != sha.to_lowercase() { return Err("Fichier de mise à jour abîmé (empreinte différente).".into()); }
            let f = std::env::temp_dir().join("Clipz-Setup-update.exe"); std::fs::write(&f, data).map_err(|e| e.to_string())?;
            upd_emit(json!({ "state": "ready", "percent": 100, "file": f.to_string_lossy() }));
            Ok(())
        })();
        UPD_BUSY.store(false, Ordering::SeqCst);
        match r { Ok(()) => if UPD.lock().unwrap()["now"] == true { upd_install(); }, Err(e) => upd_emit(json!({ "state": "error", "error": e })) }
    });
}
pub fn upd_ready() -> bool { UPD.lock().unwrap()["state"] == "ready" }
/// Installe : arrêt propre du replay, installation silencieuse puis Clipz se relance tout seul.
pub fn upd_install() {
    let Some(file) = UPD.lock().unwrap()["file"].as_str().map(String::from) else { return };
    upd_emit(json!({ "state": "preparing", "now": true }));
    let a = app(); a.closing.store(true, Ordering::SeqCst);
    crate::app::set_replay(false, true);
    let mut waited = 0; while !a.locks.lock().unwrap().is_empty() && waited < 600 { std::thread::sleep(Duration::from_millis(500)); waited += 1; }
    a.save();
    upd_emit(json!({ "state": "installing" }));
    let exe = std::env::current_exe().map(|e| e.to_string_lossy().to_string()).unwrap_or_default();
    let script = std::env::temp_dir().join("clipz-update.cmd");
    let _ = std::fs::write(&script, format!("@echo off\r\ntimeout /t 2 /nobreak >nul\r\n\"{file}\" /S\r\nstart \"\" \"{exe}\"\r\n"));
    let mut c = std::process::Command::new("cmd.exe"); c.arg("/c").arg(&script);
    let _ = crate::win::hidden(&mut c).spawn();
    a.handle.exit(0);
}
pub fn start_updater() {
    if cfg!(debug_assertions) { return; }
    std::thread::spawn(|| { std::thread::sleep(Duration::from_secs(8)); loop { upd_check(); if UPD.lock().unwrap()["state"] == "available" { upd_download(false); } std::thread::sleep(Duration::from_secs(30 * 60)); } });
}
