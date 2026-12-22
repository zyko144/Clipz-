// Galerie : liste des clips, miniatures, lecture dans l'interface (requêtes Range), découpe, montages, exports.
use crate::app::{app, short, uuid};
use crate::core::{self, s, Mp4Opts};
use crate::media;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::UNIX_EPOCH;

pub struct FileInfo { pub path: PathBuf, pub dir: String, pub name: String, pub mtime: f64, pub size: u64 }

fn hash(s: &str, n: usize) -> String { hex::encode(Sha256::digest(s.as_bytes()))[..n].to_string() }
pub fn token_of(f: &Path) -> String { let t = hash(&f.to_string_lossy(), 24); app().tokens.lock().unwrap().insert(t.clone(), f.to_path_buf()); t }
pub fn file_of(t: &str) -> Option<PathBuf> { app().tokens.lock().unwrap().get(t).cloned() }
/// Adresse lue par l'interface (WebView2 sert les schémas perso en http://<schéma>.localhost).
pub fn base_url() -> &'static str { if cfg!(windows) { "http://clip.localhost/" } else { "clip://localhost/" } }
pub fn url_of(f: &Path) -> String { format!("{}f/{}.{}", base_url(), token_of(f), f.extension().map(|e| e.to_string_lossy().to_lowercase()).unwrap_or_default()) }

pub fn list_files() -> Vec<FileInfo> {
    let root = app().root(); let mut out = vec![];
    for d in std::fs::read_dir(&root).into_iter().flatten().flatten() {
        let dn = d.file_name().to_string_lossy().to_string();
        if !d.path().is_dir() || dn.starts_with('.') { continue; }
        for f in std::fs::read_dir(d.path()).into_iter().flatten().flatten() {
            let n = f.file_name().to_string_lossy().to_string();
            if n.starts_with('.') || !core::is_media(&n) { continue; }
            if let Ok(m) = f.metadata() {
                let mtime = m.modified().ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map(|d| d.as_millis() as f64).unwrap_or(0.0);
                out.push(FileInfo { path: f.path(), dir: dn.clone(), name: n, mtime, size: m.len() });
            }
        }
    }
    out
}
fn str_list(k: &str) -> Vec<String> { app().get(k).as_array().map(|v| v.iter().filter_map(|x| x.as_str().map(String::from)).collect()).unwrap_or_default() }

/// « Rocket League 2026-12-21 21-14-03 (coupé ab12cd)-ef34gh.mp4 » → « Clip de 21h14 · coupé »
pub fn pretty_name(file: &str) -> String {
    static RE: std::sync::LazyLock<regex::Regex> = std::sync::LazyLock::new(|| regex::Regex::new(r"\d{4}-\d{2}-\d{2} (\d{2})-(\d{2})-\d{2}(?: \(([^)]*)\))?").unwrap());
    let stem = file.rsplit_once('.').map(|(b, _)| b).unwrap_or(file);
    let Some(c) = RE.captures(stem) else { return stem.to_string() };
    let kind = if core::is_png(file) { "Capture" } else { "Clip" };
    let tag = c.get(3).map(|t| t.as_str().split(' ').filter(|w| !(w.len() == 6 && w.chars().all(|x| x.is_ascii_hexdigit()))).collect::<Vec<_>>().join(" ")).filter(|t| !t.is_empty());
    match tag { Some(t) => format!("{kind} de {}h{} · {t}", &c[1], &c[2]), None => format!("{kind} de {}h{}", &c[1], &c[2]) }
}

pub fn clip_list() -> Vec<Value> {
    let a = app();
    let mut out: Vec<Value> = a.pending.lock().unwrap().values().cloned().collect();
    let favs = str_list("favs"); let names = a.get("names"); let actions = a.get("actions");
    let markers: Vec<f64> = a.get("markers").as_array().map(|v| v.iter().filter_map(|x| x.as_f64()).collect()).unwrap_or_default();
    for f in list_files() {
        let secs = a.game_i(&f.dir, "seconds").max(5) as f64;
        let key = f.path.to_string_lossy().to_string();
        let t = token_of(&f.path); let image = core::is_png(&f.name);
        // Marqueurs (touche en jeu, buts Rocket League) tombés dans ce clip : secondes avant la fin.
        let mut marks: Vec<f64> = markers.iter().filter(|m| **m <= f.mtime && **m >= f.mtime - (secs + 3.0) * 1000.0).map(|m| ((f.mtime - m) / 100.0).round() / 10.0).collect();
        for x in actions.get(&key).and_then(|v| v.as_array()).into_iter().flatten().filter_map(|x| x.as_f64()) { if marks.iter().all(|y| (y - x).abs() > 2.0) { marks.push(x); } }
        let ext = Path::new(&f.name).extension().map(|e| e.to_string_lossy().to_lowercase()).unwrap_or_default();
        let display = names.get(&key).and_then(|v| v.as_str()).map(String::from).unwrap_or_else(|| pretty_name(&f.name));
        out.push(json!({ "marks": marks, "token": t, "game": f.dir, "name": display, "file": f.name, "at": f.mtime, "size": f.size, "image": image, "fav": favs.contains(&key),
            "url": format!("{}f/{t}.{ext}", base_url()), "thumb": format!("{}t/{t}.jpg?v={}", base_url(), f.mtime.round()) }));
    }
    out.sort_by(|x, y| y["at"].as_f64().partial_cmp(&x["at"].as_f64()).unwrap());
    out
}

// Miniature : faite une seule fois (petit JPG dans .miniatures), une à la fois.
static THUMB: Mutex<()> = Mutex::new(());
pub fn thumb_of(f: &Path) -> Option<PathBuf> {
    let jpg = app().root().join(".miniatures").join(format!("{}.jpg", hash(&f.to_string_lossy(), 20)));
    let _g = THUMB.lock().unwrap();
    let fresh = |j: &Path| -> bool { match (std::fs::metadata(j).and_then(|m| m.modified()), std::fs::metadata(f).and_then(|m| m.modified())) { (Ok(a), Ok(b)) => a >= b, _ => false } };
    if fresh(&jpg) { return Some(jpg); }
    let _ = std::fs::create_dir_all(jpg.parent()?);
    let (src, out) = (f.to_string_lossy().to_string(), jpg.to_string_lossy().to_string());
    // Une capture n'a qu'une image : pas d'avance d'une seconde.
    if core::is_png(&src) || media::run(&s(["-y", "-ss", "1", "-i", &src, "-frames:v", "1", "-vf", "scale=480:-2", "-q:v", "5", &out]), true).is_err() {
        media::run(&s(["-y", "-i", &src, "-frames:v", "1", "-vf", "scale=480:-2", "-q:v", "5", &out]), true).ok()?;
    }
    jpg.is_file().then_some(jpg)
}

/// Réponse HTTP d'un fichier (avec Range, pour avancer dans la vidéo).
pub fn serve(file: &Path, range: Option<&str>, head: bool) -> (u16, Vec<(String, String)>, Vec<u8>) {
    use std::io::{Read, Seek, SeekFrom};
    let Ok(meta) = std::fs::metadata(file) else { return (404, vec![], b"introuvable".to_vec()) };
    let size = meta.len();
    let name = file.to_string_lossy().to_lowercase();
    let ct = if name.ends_with(".png") { "image/png" } else if name.ends_with(".jpg") { "image/jpeg" } else if name.ends_with(".webm") { "video/webm" } else if name.ends_with(".mkv") { "video/x-matroska" } else if name.ends_with(".gif") { "image/gif" } else { "video/mp4" };
    let mut h = vec![("Content-Type".to_string(), ct.to_string()), ("Accept-Ranges".into(), "bytes".into()), ("Cache-Control".into(), "no-store".into()), ("Access-Control-Allow-Origin".into(), "*".into())];
    let (mut start, mut end, mut status) = (0u64, size.saturating_sub(1), 200u16);
    if let Some(r) = range {
        let re = regex::Regex::new(r"^bytes=(\d*)-(\d*)$").unwrap();
        let Some(c) = re.captures(r.trim()) else { h.push(("Content-Range".into(), format!("bytes */{size}"))); return (416, h, vec![]) };
        let (a, b) = (c[1].parse::<u64>().ok(), c[2].parse::<u64>().ok());
        match (a, b) { (Some(x), Some(y)) => { start = x; end = y.min(size.saturating_sub(1)); } (Some(x), None) => start = x, (None, Some(y)) if y > 0 => start = size.saturating_sub(y), _ => { h.push(("Content-Range".into(), format!("bytes */{size}"))); return (416, h, vec![]); } }
        if start > end || start >= size { h.push(("Content-Range".into(), format!("bytes */{size}"))); return (416, h, vec![]); }
        // Morceaux de 4 Mo max : la mémoire reste basse même sur un long clip.
        end = end.min(start + 4 * 1024 * 1024 - 1);
        status = 206; h.push(("Content-Range".into(), format!("bytes {start}-{end}/{size}")));
    } else if !head && size > 8 * 1024 * 1024 && ct.starts_with("video") {
        end = 4 * 1024 * 1024 - 1; status = 206; h.push(("Content-Range".into(), format!("bytes 0-{end}/{size}")));
    }
    let len = if size == 0 { 0 } else { end - start + 1 };
    h.push(("Content-Length".into(), len.to_string()));
    if head || size == 0 { return (status, h, vec![]); }
    let mut body = vec![0u8; len as usize];
    if let Ok(mut fh) = std::fs::File::open(file) { let _ = fh.seek(SeekFrom::Start(start)); let _ = fh.read_exact(&mut body); }
    (status, h, body)
}
pub fn protocol(path: &str, range: Option<&str>, head: bool) -> (u16, Vec<(String, String)>, Vec<u8>) {
    let p = path.trim_start_matches('/');
    let (kind, rest) = p.split_once('/').unwrap_or(("", ""));
    let tok = rest.split(['.', '?']).next().unwrap_or("");
    if kind == "a" { return match tok { "game" | "mic" => serve(&stem_file(tok), range, head), _ => (404, vec![], vec![]) }; }
    let Some(f) = file_of(tok) else { return (404, vec![], vec![]) };
    if kind == "t" { return match thumb_of(&f) { Some(j) => serve(&j, None, head), None => (404, vec![], vec![]) }; }
    serve(&f, range, head)
}

// ---------- Opérations (une seule à la fois par clip) ----------
pub fn with_locks(ids: &[String], f: impl FnOnce() -> Value) -> Value {
    let a = app();
    if a.closing.load(std::sync::atomic::Ordering::SeqCst) { return json!({ "ok": false, "error": "Mise à jour en préparation. Réessaie après le redémarrage." }); }
    { let mut l = a.locks.lock().unwrap(); if ids.iter().any(|i| l.contains(i)) { return json!({ "ok": false, "error": "Une opération utilise déjà ce clip. Attends sa fin puis réessaie." }); } for i in ids { l.insert(i.clone()); } }
    let r = f();
    { let mut l = a.locks.lock().unwrap(); for i in ids { l.remove(i); } }
    r
}
fn err(m: impl Into<String>) -> Value { json!({ "ok": false, "error": m.into() }) }
fn stem(f: &Path) -> String { f.file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_default() }
fn tmp_in(dir: &Path, ext: &str) -> PathBuf { dir.join(format!(".{}.{ext}", uuid())) }
fn p(f: &Path) -> String { f.to_string_lossy().to_string() }

/// MP4 réencodé proprement : carte graphique d'abord, processeur en secours.
pub fn clean(src: &Path, out: &Path, mut o: Mp4Opts) -> Result<(), String> {
    let enc = crate::app::best_encoder();
    o.reencode = true; o.enc = enc.clone(); if o.game_volume == 0.0 { o.game_volume = 1.0; }
    if media::run(&core::ffmpeg_args(&p(src), &p(out), &o), true).is_ok() { return Ok(()); }
    if enc == "libx264" { return Err("encodage impossible".into()); }
    o.enc = "libx264".into(); media::run(&core::ffmpeg_args(&p(src), &p(out), &o), true)
}
fn to_mp4(src: &Path, out: &Path) -> Result<(), String> {
    let o = Mp4Opts { game_volume: 1.0, ..Default::default() };
    if media::run(&core::ffmpeg_args(&p(src), &p(out), &o), true).is_ok() { Ok(()) } else { clean(src, out, o) }
}
fn reveal(f: &Path) {
    #[cfg(windows)] { let mut c = std::process::Command::new("explorer.exe"); c.arg(format!("/select,{}", f.display())); let _ = crate::win::hidden(&mut c).spawn(); }
    #[cfg(not(windows))] { let _ = f; }
}
pub fn open_path(f: &Path) {
    #[cfg(windows)] { let mut c = std::process::Command::new("explorer.exe"); c.arg(f); let _ = crate::win::hidden(&mut c).spawn(); }
    #[cfg(not(windows))] { let _ = f; }
}

pub fn repair(t: &str) -> Value {
    let Some(f) = file_of(t).filter(|f| !core::is_png(&p(f))) else { return err("Clip introuvable.") };
    let tmp = tmp_in(f.parent().unwrap(), "mp4");
    let r = (|| { clean(&f, &tmp, Mp4Opts { fixup: true, ..Default::default() })?; if media::probe(&tmp).dur <= 0.0 { return Err("La vidéo réparée est vide.".to_string()); }
        let dest = f.with_file_name(format!("{} (réparé {}).mp4", stem(&f), short())); std::fs::rename(&tmp, &dest).map_err(|e| e.to_string())?; app().changed(); Ok(json!({ "ok": true, "token": token_of(&dest) })) })();
    let _ = std::fs::remove_file(&tmp);
    r.unwrap_or_else(|e| err(format!("Réparation impossible ({e}). L'original est conservé.")))
}
pub fn trim(t: &str, start: f64, end: f64, mode: &str) -> Value {
    let Some(f) = file_of(t) else { return err("Clip introuvable.") };
    if !(start >= 0.0 && end > start) { return err("Choisis un début avant la fin."); }
    let out = tmp_in(f.parent().unwrap(), "mp4");
    let dest = f.with_file_name(format!("{} (coupé {}).mp4", stem(&f), short()));
    let r = (|| -> Result<Value, String> {
        clean(&f, &out, Mp4Opts { start: Some(start), end: Some(end), all_audio: true, ..Default::default() })?;
        if media::probe(&out).dur <= 0.0 { return Err("La vidéo produite est vide.".into()); }
        std::fs::rename(&out, &dest).map_err(|e| e.to_string())?;
        if mode == "replace" {
            if let Err(e) = trash::delete(&f) { app().changed(); return Ok(err(format!("La copie découpée est conservée, mais l'original n'a pas pu être supprimé ({e})."))); }
            move_meta(&f, Some(&dest)); app().tokens.lock().unwrap().remove(t); app().save();
        }
        app().changed(); Ok(json!({ "ok": true, "token": token_of(&dest) }))
    })();
    let _ = std::fs::remove_file(&out);
    r.unwrap_or_else(|e| err(format!("Découpe impossible ({e}).")))
}
// ---------- Voix et jeu après coup ----------
fn stem_file(kind: &str) -> PathBuf { std::env::temp_dir().join(format!("clipz-son-{kind}.m4a")) }
/// Le clip a-t-il la voix et le jeu à part ? Avec les volumes de son mélange actuel.
pub fn sound_info(t: &str) -> Value {
    let a = app();
    let Some(p) = file_of(t).map(|f| media::probe(&f)).filter(|p| p.tracks >= 3) else { return json!({ "ok": false }) };
    let (g, m) = p.mix.unwrap_or((a.i("gameVol"), a.i("micVol")));
    json!({ "ok": true, "game": g, "mic": m })
}
pub fn sound_stems(t: &str) -> Value {
    let Some(f) = file_of(t) else { return err("Clip introuvable.") };
    let (g, m) = (p(&stem_file("game")), p(&stem_file("mic")));
    let run = |c: Option<String>| media::run(&core::stems_args(&p(&f), &g, &m, c.as_deref()), false);
    match run(app().clean_model()).or_else(|_| run(None)) { Ok(()) => json!({ "ok": true, "game": format!("{}a/game.m4a", base_url()), "mic": format!("{}a/mic.m4a", base_url()) }), Err(e) => err(format!("Aperçu du son impossible ({e}).")) }
}
/// Nouveau mélange écrit dans le même clip : image et pistes d'origine intactes, donc modifiable autant de fois qu'on veut.
pub fn sound_save(t: &str, game: f64, mic: f64) -> Value {
    let Some(f) = file_of(t) else { return err("Clip introuvable.") };
    let (game, mic) = ((game / 100.0).clamp(0.0, 2.0), (mic / 100.0).clamp(0.0, 2.0));
    let out = tmp_in(f.parent().unwrap(), "mp4");
    let r = (|| -> Result<(), String> {
        let (before, at) = (media::probe(&f), std::fs::metadata(&f).and_then(|m| m.modified()).map_err(|e| e.to_string())?);
        let run = |c: Option<String>| media::run(&core::remix_args(&p(&f), &p(&out), game, mic, c.as_deref()), true);
        run(app().clean_model()).or_else(|_| run(None))?;
        let after = media::probe(&out);
        if after.tracks != before.tracks || (after.dur - before.dur).abs() > 1.0 { return Err("fichier produit incomplet".into()); }
        // Même date : le clip garde sa place, ses marqueurs et sa miniature.
        std::fs::File::options().write(true).open(&out).and_then(|h| h.set_modified(at)).map_err(|e| e.to_string())?;
        std::fs::rename(&out, &f).map_err(|e| e.to_string())
    })();
    let _ = std::fs::remove_file(&out);
    match r { Ok(()) => { app().changed(); json!({ "ok": true }) } Err(e) => err(format!("Son non modifié ({e}). Le clip est intact.")) }
}
fn move_meta(from: &Path, to: Option<&Path>) {
    let a = app(); let (fk, tk) = (p(from), to.map(p));
    let mut st = a.st.lock().unwrap();
    if let Some(Value::Object(n)) = st.get_mut("names") { if let Some(v) = n.remove(&fk) { if let Some(t) = &tk { n.insert(t.clone(), v); } } }
    if let Some(Value::Array(fv)) = st.get_mut("favs") { let had = fv.iter().any(|x| x.as_str() == Some(&fk)); fv.retain(|x| x.as_str() != Some(&fk)); if had { if let Some(t) = tk { fv.push(json!(t)); } } }
}
pub fn delete(t: &str) -> Value {
    let Some(f) = file_of(t) else { return err("Clip introuvable. Actualise la galerie.") };
    let _g = THUMB.lock().unwrap();
    if trash::delete(&f).is_err() { return err("Impossible de déplacer ce clip dans la corbeille. Ferme les lecteurs externes puis réessaie."); }
    app().tokens.lock().unwrap().remove(t); move_meta(&f, None); app().save(); app().changed();
    json!({ "ok": true })
}
pub fn fav(t: &str) -> bool {
    let Some(f) = file_of(t) else { return false };
    let a = app(); let k = p(&f);
    let on = { let mut st = a.st.lock().unwrap(); let fv = st.entry("favs").or_insert(json!([])); let arr = fv.as_array_mut().unwrap();
        if arr.iter().any(|x| x.as_str() == Some(&k)) { arr.retain(|x| x.as_str() != Some(&k)); false } else { arr.push(json!(k)); true } };
    a.save(); on
}
pub fn rename(t: &str, name: &str) -> bool {
    let Some(f) = file_of(t) else { return false };
    let n: String = name.trim().chars().take(80).collect();
    { let mut st = app().st.lock().unwrap(); let names = st.entry("names").or_insert(json!({})); if let Some(m) = names.as_object_mut() { if n.is_empty() { m.remove(&p(&f)); } else { m.insert(p(&f), json!(n)); } } }
    app().save(); true
}

/// Montage : segments mis bout à bout (1080p 60 i/s, silence si un clip n'a pas de son).
pub struct Seg { pub file: PathBuf, pub start: f64, pub len: f64 }
fn montage_of(segs: &[Seg], label: &str) -> Value {
    let info: Vec<media::Probe> = segs.iter().map(|s| { let mut i = media::probe(&s.file); if s.len > 0.0 { i.dur = s.len; } i }).collect();
    let parts: Vec<String> = (0..segs.len()).map(|i| format!("[{i}:v]scale=1920:1080:force_original_aspect_ratio=decrease,pad=1920:1080:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=60,format=yuv420p[v{i}];{}",
        if info[i].audio { format!("[{i}:a]aresample=48000,aformat=channel_layouts=stereo[a{i}]") } else { format!("aevalsrc=0|0:d={}:s=48000[a{i}]", if info[i].dur > 0.0 { info[i].dur } else { 1.0 }) })).collect();
    let graph = format!("{};{}concat=n={}:v=1:a=1[v][a]", parts.join(";"), (0..segs.len()).map(|i| format!("[v{i}][a{i}]")).collect::<String>(), segs.len());
    let dir = app().root().join("Montages"); let _ = std::fs::create_dir_all(&dir);
    let dest = dir.join(core::clip_name(label, "mp4").replace(".mp4", &format!(" {}.mp4", short())));
    let out = tmp_in(&dir, "mp4");
    let mut args = s(["-y"]);
    for sg in segs { if sg.len > 0.0 { args.extend(s(["-ss".to_string(), format!("{:.2}", sg.start), "-t".into(), format!("{:.2}", sg.len)])); } args.extend(s(["-i".to_string(), p(&sg.file)])); }
    args.extend(s(["-filter_complex".to_string(), graph])); args.extend(s(["-map", "[v]", "-map", "[a]", "-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart"])); args.push(p(&out));
    let r = media::run(&args, true).and_then(|_| std::fs::rename(&out, &dest).map_err(|e| e.to_string()));
    let _ = std::fs::remove_file(&out);
    match r { Ok(()) => { app().changed(); json!({ "ok": true }) } Err(e) => err(format!("Montage impossible ({e}).")) }
}
pub fn montage(list: &[String]) -> Value {
    let files: Vec<PathBuf> = list.iter().filter_map(|t| file_of(t)).filter(|f| !core::is_png(&p(f))).take(20).collect();
    if files.len() < 2 { return err("Choisis au moins 2 clips."); }
    montage_of(&files.into_iter().map(|file| Seg { file, start: 0.0, len: 0.0 }).collect::<Vec<_>>(), "Montage")
}
/// Montage des buts : pour chaque but (ou marqueur) d'un clip, les 12 s avant et 3 s après.
pub fn goals(list: &[String]) -> Value {
    let markers: Vec<f64> = app().get("markers").as_array().map(|v| v.iter().filter_map(|x| x.as_f64()).collect()).unwrap_or_default();
    let mut segs: Vec<Seg> = vec![];
    for f in list.iter().filter_map(|t| file_of(t)).filter(|f| !core::is_png(&p(f))).rev() {
        let Some(mt) = std::fs::metadata(&f).ok().and_then(|m| m.modified().ok()).and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map(|d| d.as_millis() as f64) else { continue };
        let dur = media::probe(&f).dur; if dur <= 0.0 { continue; }
        let mut ends: Vec<f64> = markers.iter().filter(|m| **m <= mt && **m >= mt - (dur + 3.0) * 1000.0).map(|m| dur - (mt - m) / 1000.0).collect();
        ends.sort_by(|a, b| a.partial_cmp(b).unwrap());
        for t in ends {
            let (start, end) = ((t - 12.0).max(0.0), (t + 3.0).min(dur));
            if let Some(last) = segs.last_mut().filter(|l| l.file == f && start <= l.start + l.len) { last.len = last.len.max(end - last.start); }
            else if end - start > 2.0 { segs.push(Seg { file: f.clone(), start, len: end - start }); }
        }
    }
    if segs.is_empty() { return err("Aucun but dans ces clips (les buts Rocket League et la touche marqueur sont repérés tout seuls)."); }
    let n = segs.len(); montage_of(&segs[n.saturating_sub(30)..], "Montage des buts")
}
pub fn gif(t: &str, start: f64, end: Option<f64>) -> Value {
    let Some(f) = file_of(t).filter(|f| !core::is_png(&p(f))) else { return err("Clip introuvable.") };
    let dest = f.with_file_name(format!("{} (gif {}).gif", stem(&f), short())); let out = tmp_in(f.parent().unwrap(), "gif");
    let r = media::run(&core::gif_args(&p(&f), &p(&out), start, end), true).and_then(|_| std::fs::rename(&out, &dest).map_err(|e| e.to_string()));
    let _ = std::fs::remove_file(&out);
    match r { Ok(()) => { app().changed(); reveal(&dest); json!({ "ok": true }) } Err(e) => err(format!("GIF impossible ({e}).")) }
}
pub fn compress(t: &str) -> Value {
    let Some(f) = file_of(t).filter(|f| !core::is_png(&p(f))) else { return err("Clip introuvable.") };
    let dest = f.with_file_name(format!("{} (discord 10 Mo {}).mp4", stem(&f), short())); let out = tmp_in(f.parent().unwrap(), "mp4");
    let r = (|| -> Result<Value, String> {
        let dur = media::probe(&f).dur; if dur <= 0.0 { return Err("durée illisible".into()); }
        let lim = 10 * 1024 * 1024;
        for factor in [1.0, 0.85, 0.7] { media::run(&core::compress_args(&p(&f), &p(&out), dur, factor), true)?; if std::fs::metadata(&out).map(|m| m.len()).unwrap_or(u64::MAX) <= lim { break; } }
        let sz = std::fs::metadata(&out).map(|m| m.len()).unwrap_or(u64::MAX);
        if sz > lim { return Err("clip trop long pour 10 Mo, coupe-le d'abord".into()); }
        std::fs::rename(&out, &dest).map_err(|e| e.to_string())?; app().changed(); reveal(&dest);
        Ok(json!({ "ok": true, "mb": (sz as f64 / 104857.6).round() / 10.0 }))
    })();
    let _ = std::fs::remove_file(&out);
    r.unwrap_or_else(|e| err(format!("Compression impossible ({e}).")))
}
pub fn vertical(t: &str, mode: &str) -> Value {
    let Some(f) = file_of(t) else { return err("Clip introuvable.") };
    let vf = if mode == "zoom" { "scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,setsar=1" } else { "split[a][b];[a]scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,boxblur=24:2[bg];[b]scale=1080:-2[fg];[bg][fg]overlay=(W-w)/2:(H-h)/2,setsar=1" };
    let dest = f.with_file_name(format!("{} (vertical {} {}).mp4", stem(&f), if mode == "zoom" { "zoom" } else { "flou" }, short())); let out = tmp_in(f.parent().unwrap(), "mp4");
    let run = |enc: &str| { let mut a = s(["-y", "-fflags", "+genpts+discardcorrupt", "-i"]); a.push(p(&f)); a.extend(s(["-filter_complex".to_string(), format!("[0:v]{vf}[v]"), "-map".into(), "[v]".into(), "-map".into(), "0:a?".into()])); a.extend(core::enc_args(enc)); a.extend(s(["-fps_mode", "vfr", "-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart"])); a.push(p(&out)); media::run(&a, true) };
    let r = run(&crate::app::best_encoder()).or_else(|_| run("libx264")).and_then(|_| std::fs::rename(&out, &dest).map_err(|e| e.to_string()));
    let _ = std::fs::remove_file(&out);
    match r { Ok(()) => { app().changed(); reveal(&dest); json!({ "ok": true }) } Err(e) => err(format!("Export vertical impossible ({e}).")) }
}
pub fn duo(a1: &str, b1: &str) -> Value {
    let (Some(fa), Some(fb)) = (file_of(a1).filter(|f| !core::is_png(&p(f))), file_of(b1).filter(|f| !core::is_png(&p(f)))) else { return err("Choisis 2 clips vidéo.") };
    let dir = app().root().join("Montages"); let _ = std::fs::create_dir_all(&dir);
    let dest = dir.join(core::clip_name("Côte à côte", "mp4").replace(".mp4", &format!(" {}.mp4", short())));
    let mut args = s(["-y", "-i"]); args.push(p(&fa)); args.push("-i".into()); args.push(p(&fb));
    args.extend(s(["-filter_complex", "[0:v]scale=-2:720,setsar=1,fps=60[a];[1:v]scale=-2:720,setsar=1,fps=60[b];[a][b]hstack=inputs=2:shortest=1[v]", "-map", "[v]", "-map", "0:a?", "-shortest", "-c:v", "libx264", "-preset", "veryfast", "-crf", "21", "-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart"])); args.push(p(&dest));
    match media::run(&args, true) { Ok(()) => { app().changed(); json!({ "ok": true }) } Err(e) => { let _ = std::fs::remove_file(&dest); err(format!("Fusion impossible ({e}).")) } }
}
pub fn export(t: &str, dest: &Path) -> Value {
    let Some(f) = file_of(t) else { return err("Clip introuvable.") };
    if p(dest).to_lowercase() == p(&f).to_lowercase() { return err("Choisis un autre nom pour conserver le clip original."); }
    match to_mp4(&f, dest) { Ok(()) => { reveal(dest); json!({ "ok": true }) } Err(e) => err(e) }
}
pub fn copy_image(t: &str) -> bool {
    let Some(f) = file_of(t).filter(|f| core::is_png(&p(f))) else { return false };
    #[cfg(windows)] {
        let script = format!("Add-Type -AssemblyName System.Windows.Forms,System.Drawing; [System.Windows.Forms.Clipboard]::SetImage([System.Drawing.Image]::FromFile('{}'))", p(&f).replace('\'', "''"));
        let mut c = std::process::Command::new("powershell.exe"); c.args(["-NoProfile", "-STA", "-Command", &script]);
        return crate::win::hidden(&mut c).status().map(|s| s.success()).unwrap_or(false);
    }
    #[allow(unreachable_code)] { let _ = f; false }
}
pub fn copy_text(text: &str) {
    #[cfg(windows)] { let mut c = std::process::Command::new("powershell.exe"); c.args(["-NoProfile", "-Command", "Set-Clipboard -Value $env:CLIPZ_TEXT"]).env("CLIPZ_TEXT", text); let _ = crate::win::hidden(&mut c).status(); }
    #[cfg(not(windows))] { let _ = text; }
}
pub fn reveal_file(f: &Path) { reveal(f) }
