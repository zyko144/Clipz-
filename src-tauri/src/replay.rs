// Replay en fond : la sortie Matroska de ffmpeg est découpée en clusters (~1 s) écrits sur le disque.
// Seules les dernières secondes sont gardées ; un clip recolle l'en-tête et les clusters voulus.
use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

fn vint(buf: &[u8], at: usize, id: bool) -> Result<Option<(usize, Option<u64>)>, String> {
    if at >= buf.len() { return Ok(None); }
    let (mut width, mut mask) = (1usize, 0x80u8);
    while width <= 8 && buf[at] & mask == 0 { width += 1; mask >>= 1; }
    if width > if id { 4 } else { 8 } { return Err("En-tête vidéo invalide".into()); }
    if at + width > buf.len() { return Ok(None); }
    let mut v: u64 = if id { buf[at] as u64 } else { (buf[at] & mask.wrapping_sub(1)) as u64 };
    for i in 1..width { v = v * 256 + buf[at + i] as u64; }
    let unknown = !id && v == (1u64 << (7 * width)) - 1;
    Ok(Some((width, if unknown { None } else { Some(v) })))
}
struct El { id: u64, size: Option<usize>, head: usize }
fn element(buf: &[u8], at: usize) -> Result<Option<El>, String> {
    let Some((iw, Some(id))) = vint(buf, at, true)? else { return Ok(None) };
    let Some((sw, size)) = vint(buf, at + iw, false)? else { return Ok(None) };
    if let Some(sz) = size { if sz > 64 * 1024 * 1024 { return Err("Élément vidéo trop volumineux".into()); } }
    Ok(Some(El { id, size: size.map(|x| x as usize), head: iw + sw }))
}
const CLUSTER: u64 = 0x1f43b675;
const SEGMENT: u64 = 0x18538067;
const TOP: [u64; 6] = [CLUSTER, 0x1c53bb6b, 0x1549a966, 0x1654ae6b, 0x1254c367, 0x114d9b74];

pub struct Part { pub time: f64, pub end: f64, pub data: Vec<u8> }

/// Découpe un flux Matroska en en-tête + clusters complets (même s'ils arrivent en morceaux).
#[derive(Default)]
pub struct Clusters { pending: Vec<u8>, pub header: Vec<u8>, started: bool, scale: f64 }
impl Clusters {
    pub fn new() -> Self { Self { scale: 1.0, ..Default::default() } }
    pub fn push(&mut self, bytes: &[u8]) -> Result<Vec<Part>, String> {
        self.pending.extend_from_slice(bytes);
        if self.pending.len() > 64 * 1024 * 1024 { return Err("Tampon vidéo trop volumineux".into()); }
        let mut out = vec![];
        loop {
            let Some(e) = element(&self.pending, 0)? else { break };
            if e.id == SEGMENT {
                // Taille d'origine inutilisable pour un replay raccourci : taille « inconnue ».
                self.header.extend_from_slice(&[0x18, 0x53, 0x80, 0x67, 0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff]);
                self.pending.drain(..e.head); continue;
            }
            let mut end = e.size.map(|s| e.head + s);
            if e.id == CLUSTER && end.is_none() {
                let mut at = e.head;
                while at < self.pending.len() {
                    let Some(c) = element(&self.pending, at)? else { break };
                    if TOP.contains(&c.id) { end = Some(at); break; }
                    let Some(cs) = c.size else { return Err("Sous-élément vidéo sans taille".into()) };
                    let next = at + c.head + cs;
                    if next > self.pending.len() { break; }
                    at = next;
                }
            }
            let Some(end) = end.filter(|e| *e <= self.pending.len()) else { break };
            let data: Vec<u8> = self.pending.drain(..end).collect();
            if e.id == CLUSTER {
                self.started = true;
                let (mut time, mut last_block) = (None, 0i64);
                let mut at = e.head;
                while at < data.len() {
                    let Some(c) = element(&data, at)? else { return Err("Cluster incomplet".into()) };
                    let Some(cs) = c.size else { return Err("Cluster incomplet".into()) };
                    let body = at + c.head;
                    if body + cs > data.len() { return Err("Cluster incomplet".into()); }
                    if c.id == 0xe7 { time = Some(data[body..body + cs].iter().fold(0f64, |n, b| n * 256.0 + *b as f64) * self.scale); }
                    let mut block_time = |pos: usize, len: usize| { if let Ok(Some((tw, _))) = vint(&data, pos, false) { if pos + tw + 2 <= pos + len { last_block = last_block.max(i16::from_be_bytes([data[pos + tw], data[pos + tw + 1]]) as i64); } } };
                    if c.id == 0xa3 { block_time(body, cs); }
                    if c.id == 0xa0 {
                        let mut b = body;
                        while b < body + cs { let Ok(Some(bl)) = element(&data, b) else { break }; let Some(bs) = bl.size else { break }; if bl.id == 0xa1 { block_time(b + bl.head, bs); } b += bl.head + bs; }
                    }
                    at = body + cs;
                }
                let Some(time) = time else { return Err("Horodatage vidéo absent".into()) };
                out.push(Part { time, end: time + last_block as f64 * self.scale, data });
            } else if !self.started {
                if e.id == 0x1549a966 {
                    let mut at = e.head;
                    while at < data.len() {
                        let Ok(Some(c)) = element(&data, at) else { break }; let Some(cs) = c.size else { break };
                        if c.id == 0x2ad7b1 { self.scale = data[at + c.head..at + c.head + cs].iter().fold(0f64, |n, b| n * 256.0 + *b as f64) / 1e6; }
                        at += c.head + cs;
                    }
                }
                self.header.extend_from_slice(&data);
                if self.header.len() > 1024 * 1024 { return Err("En-tête vidéo trop volumineux".into()); }
            }
        }
        Ok(out)
    }
}

pub struct Seg { pub file: PathBuf, pub time: f64, pub end: f64 }
#[derive(Default)]
pub struct Track { parser: Option<Clusters>, pub files: Vec<Seg>, next: u64, pub offset: f64 }
struct Inner { tracks: HashMap<&'static str, Track>, pins: HashMap<PathBuf, u32>, retired: HashSet<PathBuf>, session: Option<f64>, closed: bool }

pub struct Snapshot { pub mic: bool, pub game: bool, pub duration: f64, pub mic_coverage: Option<f64> }

/// Réglages de capture en cours : durée, définition, compression (propres au jeu ou généraux).
pub type Profile = (i64, i64, String);

/// Tampon du replay : un dossier par session, des segments par piste (video, game, mic).
pub struct ReplayBuffer { pub dir: PathBuf, pub profile: Profile, seconds: f64, fps: f64, inner: Mutex<Inner>, pub native: bool }
impl ReplayBuffer {
    pub fn new(dir: PathBuf, profile: Profile, fps: i64) -> Self {
        let _ = fs::create_dir_all(&dir);
        let mut tracks = HashMap::new();
        for k in ["video", "game", "mic"] { tracks.insert(k, Track { parser: Some(Clusters::new()), ..Default::default() }); }
        Self { dir, seconds: profile.0 as f64, profile, fps: fps.max(1) as f64, inner: Mutex::new(Inner { tracks, pins: HashMap::new(), retired: HashSet::new(), session: None, closed: false }), native: true }
    }
    pub fn set_offset(&self, kind: &str, ms: f64) { if let Some(t) = self.inner.lock().unwrap().tracks.get_mut(kind) { t.offset = ms; } }
    pub fn offset(&self, kind: &str) -> f64 { self.inner.lock().unwrap().tracks.get(kind).map(|t| t.offset).unwrap_or(0.0) }
    pub fn video_count(&self) -> usize { self.inner.lock().unwrap().tracks["video"].files.len() }
    pub fn last_video_time(&self) -> Option<f64> { self.inner.lock().unwrap().tracks["video"].files.last().map(|f| f.time) }
    pub fn closed(&self) -> bool { self.inner.lock().unwrap().closed }

    pub fn push(&self, kind: &'static str, bytes: &[u8]) -> Result<(), String> {
        let mut g = self.inner.lock().unwrap();
        if g.closed { return Ok(()); }
        let session = g.session;
        let parts = { let t = g.tracks.get_mut(kind).ok_or("Piste inconnue")?; t.parser.as_mut().unwrap().push(bytes)? };
        for part in parts {
            let (file, offset) = {
                let t = g.tracks.get_mut(kind).unwrap();
                let file = self.dir.join(format!("{kind}-{}.mkv", t.next)); t.next += 1;
                (file, t.offset)
            };
            fs::write(&file, &part.data).map_err(|e| format!("Disque plein ou inaccessible ({e})"))?;
            let mut drop = vec![];
            {
                let t = g.tracks.get_mut(kind).unwrap();
                t.files.push(Seg { file, time: part.time, end: part.end });
                // Pendant un enregistrement de session, tout ce qui suit son début est conservé.
                while t.files.len() > 2 && t.files[1].time < part.time - (self.seconds + 5.0) * 1000.0 && !session.map(|s| t.files[1].time + offset >= s - 2000.0).unwrap_or(false) {
                    drop.push(t.files.remove(0).file);
                }
            }
            for old in drop { if g.pins.contains_key(&old) { g.retired.insert(old); } else { let _ = fs::remove_file(old); } }
        }
        Ok(())
    }
    pub fn header(&self, kind: &str) -> Vec<u8> { self.inner.lock().unwrap().tracks[kind].parser.as_ref().unwrap().header.clone() }

    /// Enregistrement long (comme « Record » de Medal) : garde tout depuis maintenant jusqu'à l'arrêt.
    pub fn start_session(&self) -> Result<f64, String> {
        let mut g = self.inner.lock().unwrap();
        let last = g.tracks["video"].files.last().map(|f| f.time);
        match (g.closed, last) { (false, Some(t)) => { g.session = Some(t); Ok(t) } _ => Err("Le replay démarre : réessaie dans quelques secondes.".into()) }
    }
    pub fn session(&self) -> Option<f64> { self.inner.lock().unwrap().session }
    pub fn end_session(&self) { self.inner.lock().unwrap().session = None; }

    /// Copie les segments voulus (épinglés pour ne pas être effacés pendant la copie) dans des fichiers autonomes.
    pub fn snapshot(&self, video: &Path, mic: Option<&Path>, game: Option<&Path>, from: Option<f64>) -> Result<Snapshot, String> {
        let mut plan: Vec<(PathBuf, Vec<u8>, Vec<PathBuf>)> = vec![];
        let mut snap = Snapshot { mic: false, game: false, duration: 0.0, mic_coverage: None };
        {
            let mut g = self.inner.lock().unwrap();
            if g.closed { return Err("Le replay a redémarré. Réessaie dans quelques secondes.".into()); }
            let v = &g.tracks["video"];
            if v.files.len() < 2 { return Err("Clip pas encore prêt : quelques secondes d'enregistrement sont nécessaires.".into()); }
            let cutoff = from.unwrap_or(v.files.last().unwrap().time - self.seconds * 1000.0);
            let mut pins = vec![];
            for (kind, dest) in [("video", Some(video)), ("mic", mic), ("game", game)] {
                let Some(dest) = dest else { continue };
                let t = &g.tracks[kind]; if t.files.is_empty() { continue; }
                let first = t.files.iter().rposition(|f| f.time + t.offset <= cutoff).unwrap_or(0);
                let parts = &t.files[first..];
                if kind == "video" { snap.duration = (parts.last().unwrap().end - parts[0].time) / 1000.0 + 1.0 / self.fps; }
                if kind == "mic" && parts.len() > 2 {
                    let span = parts.last().unwrap().end - parts[0].time;
                    snap.mic_coverage = Some(if span > 0.0 { (parts.iter().map(|p| p.end - p.time + 20.0).sum::<f64>() / span).min(1.0) } else { 1.0 });
                }
                let files: Vec<PathBuf> = parts.iter().map(|p| p.file.clone()).collect();
                pins.extend(files.clone());
                plan.push((dest.to_path_buf(), t.parser.as_ref().unwrap().header.clone(), files));
                if kind == "mic" { snap.mic = true; }
                if kind == "game" { snap.game = true; }
            }
            for f in pins { *g.pins.entry(f).or_insert(0) += 1; }
        }
        // Copie hors du verrou : la capture continue pendant qu'un long clip est sauvegardé.
        let res = (|| -> Result<(), String> {
            for (dest, header, files) in &plan {
                let mut out = fs::File::create(dest).map_err(|e| e.to_string())?;
                out.write_all(header).map_err(|e| e.to_string())?;
                for f in files { let b = fs::read(f).map_err(|e| e.to_string())?; out.write_all(&b).map_err(|e| e.to_string())?; }
            }
            Ok(())
        })();
        let mut g = self.inner.lock().unwrap();
        for (_, _, files) in &plan { for f in files {
            let n = g.pins.get(f).copied().unwrap_or(1) - 1;
            if n > 0 { g.pins.insert(f.clone(), n); } else { g.pins.remove(f); if g.retired.remove(f) { let _ = fs::remove_file(f); } }
        } }
        res.map(|_| snap)
    }
    pub fn close(&self) {
        let mut g = self.inner.lock().unwrap();
        g.closed = true;
        if g.pins.is_empty() { let _ = fs::remove_dir_all(&self.dir); }
    }
}
impl Drop for ReplayBuffer { fn drop(&mut self) { let _ = fs::remove_dir_all(&self.dir); } }

#[cfg(test)]
mod tests {
    use super::*;
    fn el(id: &[u8], body: &[u8]) -> Vec<u8> { let mut v = id.to_vec(); v.push(0x80 | body.len() as u8); v.extend_from_slice(body); v }
    #[test] fn clusters_split() {
        let mut header = el(&[0x1a, 0x45, 0xdf, 0xa3], &[0x42, 0x86, 0x81, 0x01]);
        header.extend_from_slice(&[0x18, 0x53, 0x80, 0x67, 0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff]);
        let info = el(&[0x15, 0x49, 0xa9, 0x66], &el(&[0x2a, 0xd7, 0xb1], &[0x0f, 0x42, 0x40]));
        let c1 = el(&[0x1f, 0x43, 0xb6, 0x75], &[el(&[0xe7], &[0x00]), el(&[0xa3], &[0x81, 0x00, 0x21, 0x80, 1, 2])].concat());
        let c2 = el(&[0x1f, 0x43, 0xb6, 0x75], &[el(&[0xe7], &[0x03, 0xe8]), el(&[0xa3], &[0x81, 0x00, 0x00, 0x80, 1])].concat());
        let all = [header, info, c1, c2].concat();
        let mut p = Clusters::new(); let mut parts = vec![];
        for chunk in all.chunks(5) { parts.extend(p.push(chunk).unwrap()); }
        assert_eq!(parts.len(), 2); assert_eq!(parts[0].time, 0.0); assert_eq!(parts[0].end, 33.0); assert_eq!(parts[1].time, 1000.0);
        assert!(p.header.len() > 12);
    }
}
