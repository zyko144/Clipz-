// Lancement de ffmpeg : travaux de fond en priorité basse (le jeu passe avant), lecture des infos d'un fichier.
use crate::win::{self, Priority};
use std::io::Read;
use std::path::Path;
use std::process::{Command, Stdio};

fn cmd(args: &[String]) -> Command {
    let mut c = Command::new(crate::app::app().ffmpeg());
    win::hidden(c.args(args).stdin(Stdio::null()));
    c
}
fn low(child: &std::process::Child, low: bool) {
    if low && crate::app::app().get("gamePriority") != serde_json::json!(false) { win::child_priority(child, Priority::Below); }
}
pub fn run(args: &[String], background: bool) -> Result<(), String> {
    let mut child = cmd(args).stdout(Stdio::null()).stderr(Stdio::null()).spawn().map_err(|e| format!("ffmpeg introuvable ({e})"))?;
    low(&child, background);
    let st = child.wait().map_err(|e| e.to_string())?;
    if st.success() { Ok(()) } else { Err(format!("ffmpeg {}", st.code().unwrap_or(-1))) }
}
/// Sortie texte de ffmpeg (stdout + stderr).
pub fn output(args: &[String], background: bool) -> Result<String, String> {
    let mut child = cmd(args).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn().map_err(|e| e.to_string())?;
    low(&child, background);
    let mut err = child.stderr.take().unwrap();
    let t = std::thread::spawn(move || { let mut s = String::new(); let _ = err.read_to_string(&mut s); s });
    let mut out = String::new(); let _ = child.stdout.take().unwrap().read_to_string(&mut out);
    let _ = child.wait();
    Ok(out + &t.join().unwrap_or_default())
}

#[derive(Default, Debug)]
pub struct Probe { pub dur: f64, pub start: f64, pub audio: bool, pub h264: bool, pub hevc: bool, pub tracks: usize, pub mix: Option<(i64, i64)> }
/// Durée, début et pistes d'un fichier (lus dans ce qu'affiche ffmpeg).
pub fn probe(f: &Path) -> Probe {
    let p = f.to_string_lossy().to_string();
    let Ok(out) = output(&crate::core::s(["-hide_banner", "-analyzeduration", "3000000", "-probesize", "5000000", "-i", &p]), false) else { return Probe::default() };
    let d = regex::Regex::new(r"Duration: (\d+):(\d+):([\d.]+)").unwrap().captures(&out);
    let st = regex::Regex::new(r"start: ([\d.-]+)").unwrap().captures(&out);
    let audio_re = regex::Regex::new(r"Stream #.*Audio:").unwrap();
    let mix = regex::Regex::new(r"clipz-son (\d+) (\d+)").unwrap().captures(&out).and_then(|c| Some((c[1].parse().ok()?, c[2].parse().ok()?)));
    Probe {
        mix,
        dur: d.map(|c| c[1].parse::<f64>().unwrap_or(0.0) * 3600.0 + c[2].parse::<f64>().unwrap_or(0.0) * 60.0 + c[3].parse::<f64>().unwrap_or(0.0)).unwrap_or(0.0),
        start: st.and_then(|c| c[1].parse().ok()).unwrap_or(0.0),
        audio: audio_re.is_match(&out), tracks: audio_re.find_iter(&out).count(),
        h264: regex::Regex::new(r"Video: h264\b").unwrap().is_match(&out), hevc: regex::Regex::new(r"Video: hevc\b").unwrap().is_match(&out),
    }
}
