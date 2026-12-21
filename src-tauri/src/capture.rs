// Capture du replay : vidéo par ffmpeg (Desktop Duplication + encodeur de la carte graphique, l'image ne quitte
// pas le GPU), son du PC (WASAPI loopback) et micro lus directement en Rust, encodés en Opus par de petits ffmpeg.
// Aucun navigateur caché : c'est ce qui rendait l'ancienne version lourde.
use crate::replay::ReplayBuffer;
use crate::win::{self, Priority};
use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use std::io::{BufRead, BufReader, Read, Write};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

#[derive(Clone, Debug, serde::Serialize)]
pub struct Stats { pub fps: f64, pub duplicates: f64, pub dropped: f64, #[serde(rename = "pendingMB")] pub pending_mb: f64 }

pub struct Native { child: Arc<Mutex<Option<Child>>>, stopped: Arc<AtomicBool>, pub started_at: Instant }
impl Native {
    pub fn stop(&self) { self.stopped.store(true, Ordering::SeqCst); if let Some(mut c) = self.child.lock().unwrap().take() { let _ = c.kill(); let _ = c.wait(); } }
}
impl Drop for Native { fn drop(&mut self) { self.stop(); } }

/// Lance la capture vidéo ; attend de vraies images encodées (10 s max) avant de la déclarer prête.
pub fn start_native(bin: &str, args: Vec<String>, fps: f64, buffer: Arc<ReplayBuffer>, on_stats: impl Fn(Stats) + Send + 'static, on_failure: impl Fn(String) + Send + 'static) -> Result<Native, String> {
    let mut cmd = Command::new(bin);
    win::hidden(cmd.args(&args).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()));
    let mut child = cmd.spawn().map_err(|e| format!("ffmpeg introuvable ({e})"))?;
    // Comme OBS : la capture passe juste avant les tâches de fond, pour ne pas sauter d'images quand le jeu charge le PC.
    win::child_priority(&child, Priority::Above);
    let mut stdout = child.stdout.take().unwrap();
    let stderr = child.stderr.take().unwrap();
    let child = Arc::new(Mutex::new(Some(child)));
    let stopped = Arc::new(AtomicBool::new(false));
    let ready = Arc::new(AtomicBool::new(false));
    let (tx, rx) = mpsc::channel::<Result<(), String>>();
    let fail: Arc<dyn Fn(String) + Send + Sync> = {
        let (stopped, ready, tx, child) = (stopped.clone(), ready.clone(), Mutex::new(tx.clone()), child.clone());
        let on_failure = Mutex::new(on_failure);
        Arc::new(move |e: String| {
            if stopped.swap(true, Ordering::SeqCst) { return; }
            if let Some(mut c) = child.lock().unwrap().take() { let _ = c.kill(); let _ = c.wait(); }
            if ready.load(Ordering::SeqCst) { (on_failure.lock().unwrap())(e) } else { let _ = tx.lock().unwrap().send(Err(e)); }
        })
    };
    // Début réel de la vidéo = maintenant - images déjà encodées / i/s : sert à recaler le son au montage.
    let first_frame: Arc<Mutex<Option<Instant>>> = Arc::new(Mutex::new(None));
    let mark_ready = { let (ready, tx) = (ready.clone(), Mutex::new(tx)); move || { if !ready.swap(true, Ordering::SeqCst) { let _ = tx.lock().unwrap().send(Ok(())); } } };
    let mark_ready = Arc::new(mark_ready);
    // Sortie vidéo → tampon du replay
    {
        let (fail, stopped, mark_ready) = (fail.clone(), stopped.clone(), mark_ready.clone());
        std::thread::spawn(move || {
            let _ = &mark_ready;
            let mut buf = vec![0u8; 256 * 1024];
            loop {
                match stdout.read(&mut buf) {
                    Ok(0) | Err(_) => break,
                    Ok(n) => {
                        if stopped.load(Ordering::SeqCst) { return; }
                        if let Err(e) = buffer.push("video", &buf[..n]) { fail(e); return; }
                    }
                }
            }
            fail("Capture native interrompue".into());
        });
    }
    // Progression ffmpeg → images par seconde réelles
    {
        let (fail, mark_ready, first_frame) = (fail.clone(), mark_ready.clone(), first_frame.clone());
        std::thread::spawn(move || {
            let mut values = std::collections::HashMap::<String, String>::new();
            let mut prev: Option<(Instant, f64, f64)> = None; let mut errors = String::new();
            for line in BufReader::new(stderr).lines().map_while(Result::ok) {
                let Some((k, v)) = line.split_once('=').filter(|(k, _)| ["frame", "fps", "dup_frames", "drop_frames", "out_time_us", "speed", "progress"].contains(k)) else {
                    if !line.is_empty() { errors.push_str(&line); errors.push('\n'); if errors.len() > 2000 { errors.drain(..errors.len() - 2000); } }
                    continue;
                };
                values.insert(k.into(), v.trim().into());
                if k != "progress" { continue; }
                let num = |k: &str| values.get(k).and_then(|v| v.parse::<f64>().ok()).unwrap_or(0.0);
                let (frames, dup) = (num("frame"), num("dup_frames"));
                if frames > 0.0 {
                    let mut ff = first_frame.lock().unwrap();
                    if ff.is_none() { *ff = Instant::now().checked_sub(Duration::from_secs_f64(frames / fps.max(1.0))).or(Some(Instant::now())); }
                    drop(ff); mark_ready();
                }
                let now = Instant::now();
                if let Some((at, pf, pd)) = prev { let el = now.duration_since(at).as_secs_f64(); if el > 0.0 { on_stats(Stats { fps: ((frames - pf) / el).max(0.0), duplicates: (dup - pd).max(0.0), dropped: num("drop_frames"), pending_mb: 0.0 }); } }
                prev = Some((now, frames, dup)); values.clear();
            }
            let tail: String = errors.chars().rev().take(160).collect::<String>().chars().rev().collect();
            fail(format!("Capture native interrompue {tail}"));
        });
    }
    match rx.recv_timeout(Duration::from_secs(10)) {
        Ok(Ok(())) => { let started_at = first_frame.lock().unwrap().unwrap_or_else(Instant::now); Ok(Native { child, stopped, started_at }) }
        Ok(Err(e)) => Err(e),
        Err(_) => { fail("Capture native sans image".into()); Err("Capture native sans image".into()) }
    }
}

// ---------- Son : WASAPI (loopback pour le son du PC) → PCM → ffmpeg Opus → tampon ----------
pub struct Audio { stop: Arc<AtomicBool>, child: Arc<Mutex<Option<Child>>> }
impl Audio { pub fn stop(&self) { self.stop.store(true, Ordering::SeqCst); if let Some(mut c) = self.child.lock().unwrap().take() { let _ = c.kill(); let _ = c.wait(); } } }
impl Drop for Audio { fn drop(&mut self) { self.stop(); } }

pub fn input_names() -> Vec<String> {
    cpal::default_host().input_devices().map(|d| d.filter_map(|d| d.name().ok()).collect()).unwrap_or_default()
}
fn find_input(name: &str) -> Option<cpal::Device> { cpal::default_host().input_devices().ok()?.find(|d| d.name().map(|n| n == name).unwrap_or(false)) }

/// Ouvre un flux et envoie des blocs f32 entrelacés ; le flux vit dans son propre fil (pas Send partout).
fn open_stream(device: cpal::Device, loopback: bool, stop: Arc<AtomicBool>) -> Result<(u32, u16, mpsc::Receiver<Vec<f32>>), String> {
    let cfg = if loopback { device.default_output_config() } else { device.default_input_config() }.map_err(|e| e.to_string())?;
    let (rate, ch, fmt) = (cfg.sample_rate().0, cfg.channels(), cfg.sample_format());
    let (tx, rx) = mpsc::channel::<Vec<f32>>();
    let (ok_tx, ok_rx) = mpsc::channel::<Result<(), String>>();
    std::thread::spawn(move || {
        let config: cpal::StreamConfig = cfg.into();
        let err = |_e: cpal::StreamError| {};
        let s = match fmt {
            cpal::SampleFormat::F32 => { let tx = tx.clone(); device.build_input_stream(&config, move |d: &[f32], _: &_| { let _ = tx.send(d.to_vec()); }, err, None) }
            cpal::SampleFormat::I16 => { let tx = tx.clone(); device.build_input_stream(&config, move |d: &[i16], _: &_| { let _ = tx.send(d.iter().map(|x| *x as f32 / 32768.0).collect()); }, err, None) }
            cpal::SampleFormat::I32 => { let tx = tx.clone(); device.build_input_stream(&config, move |d: &[i32], _: &_| { let _ = tx.send(d.iter().map(|x| *x as f32 / 2147483648.0).collect()); }, err, None) }
            cpal::SampleFormat::U16 => { let tx = tx.clone(); device.build_input_stream(&config, move |d: &[u16], _: &_| { let _ = tx.send(d.iter().map(|x| (*x as f32 - 32768.0) / 32768.0).collect()); }, err, None) }
            f => { let _ = ok_tx.send(Err(format!("format audio {f:?} non géré"))); return; }
        };
        let s = match s { Ok(s) => s, Err(e) => { let _ = ok_tx.send(Err(e.to_string())); return; } };
        if let Err(e) = s.play() { let _ = ok_tx.send(Err(e.to_string())); return; }
        let _ = ok_tx.send(Ok(()));
        while !stop.load(Ordering::SeqCst) { std::thread::sleep(Duration::from_millis(100)); }
        drop(s);
    });
    ok_rx.recv_timeout(Duration::from_secs(5)).map_err(|_| "périphérique audio muet".to_string())??;
    Ok((rate, ch, rx))
}

/// Pic du son reçu pendant `ms` : 0 = silence numérique (micro gardé par un autre logiciel ou câble vide).
fn peak_of(device: cpal::Device, ms: u64) -> Option<f32> {
    let stop = Arc::new(AtomicBool::new(false));
    let (_, _, rx) = open_stream(device, false, stop.clone()).ok()?;
    let end = Instant::now() + Duration::from_millis(ms); let mut peak = 0f32; let mut got = false;
    while Instant::now() < end { if let Ok(b) = rx.recv_timeout(Duration::from_millis(50)) { got = true; for v in b { peak = peak.max(v.abs()); } } }
    stop.store(true, Ordering::SeqCst);
    got.then_some(peak)
}

/// Choix du micro qui envoie VRAIMENT du son : choix de l'utilisateur, sorties Voicemeeter, micro par défaut, autres.
pub struct MicPick { pub name: String, pub muted: bool, pub replaced: bool }
pub fn pick_mic(wanted: &str) -> Option<MicPick> {
    let host = cpal::default_host();
    let trial = regex::Regex::new(r"(?i)virtual audio cable|\bline \d+\b").unwrap();
    let names = input_names();
    // Ancien identifiant (version Electron) ou micro débranché : choix automatique, sans alerte.
    let wanted = if names.iter().any(|n| n == wanted) { wanted } else { "" };
    let def = host.default_input_device().and_then(|d| d.name().ok());
    let mut order: Vec<String> = vec![];
    let mut add = |n: &str| { if !n.is_empty() && !trial.is_match(n) && !order.iter().any(|x| x == n) && names.iter().any(|x| x == n) { order.push(n.to_string()); } };
    add(wanted);
    for n in names.iter().filter(|n| n.to_lowercase().contains("voicemeeter out b1")) { add(n); }
    for n in names.iter().filter(|n| n.to_lowercase().contains("voicemeeter out")) { add(n); }
    if let Some(d) = &def { add(d); }
    for n in &names { add(n); }
    let mut first = None;
    for n in &order {
        let Some(d) = find_input(n) else { continue };
        match peak_of(d, 1200) {
            Some(p) if p > 0.0 => return Some(MicPick { name: n.clone(), muted: false, replaced: !wanted.is_empty() && n != wanted }),
            Some(_) if first.is_none() => first = Some(n.clone()),
            _ => {}
        }
    }
    first.map(|name| MicPick { replaced: !wanted.is_empty() && name != wanted, name, muted: true })
}

/// Test du micro dans les réglages : pic et part du temps où il envoie du son.
pub fn mic_test(name: &str) -> Result<(f32, f32), String> {
    let host = cpal::default_host();
    let d = if name.is_empty() { host.default_input_device() } else { find_input(name) }.ok_or("micro introuvable")?;
    let stop = Arc::new(AtomicBool::new(false));
    let (rate, ch, rx) = open_stream(d, false, stop.clone())?;
    let end = Instant::now() + Duration::from_secs(4);
    let (mut peak, mut live, mut frames) = (0f32, 0u32, 0u32);
    let block = (rate as usize * ch as usize) / 50;
    let mut acc: Vec<f32> = vec![];
    while Instant::now() < end {
        if let Ok(b) = rx.recv_timeout(Duration::from_millis(50)) { acc.extend(b); }
        while acc.len() >= block.max(1) {
            let part: Vec<f32> = acc.drain(..block.max(1)).collect();
            let rms = (part.iter().map(|v| v * v).sum::<f32>() / part.len() as f32).sqrt();
            peak = peak.max(rms); frames += 1; if rms > 0.0001 { live += 1; }
        }
    }
    stop.store(true, Ordering::SeqCst);
    Ok((peak, live as f32 / frames.max(1) as f32))
}

/// Démarre une piste audio du replay. `kind` = "game" (son du PC) ou "mic".
pub fn start_audio(bin: &str, kind: &'static str, mic_name: Option<&str>, buffer: Arc<ReplayBuffer>, video_start: Instant, on_error: impl Fn(String) + Send + 'static) -> Result<Audio, String> {
    let host = cpal::default_host();
    let (device, loopback) = match mic_name {
        None => (host.default_output_device().ok_or("aucune sortie audio Windows")?, true),
        Some(n) => (find_input(n).ok_or("micro introuvable")?, false),
    };
    let stop = Arc::new(AtomicBool::new(false));
    let (rate, ch, rx) = open_stream(device, loopback, stop.clone())?;
    let out_ch = if kind == "mic" { "1" } else { "2" };
    let bitrate = if kind == "mic" { "128k" } else { "256k" };
    let args = crate::core::s(["-hide_banner", "-loglevel", "error", "-f", "f32le", "-ar", &rate.to_string(), "-ac", &ch.to_string(), "-i", "pipe:0",
        "-af", "aresample=48000", "-ac", out_ch, "-c:a", "libopus", "-b:a", bitrate, "-application", "audio", "-frame_duration", "20",
        "-f", "matroska", "-cluster_time_limit", "1000", "-flush_packets", "1", "pipe:1"]);
    let mut cmd = Command::new(bin);
    win::hidden(cmd.args(&args).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null()));
    let mut child = cmd.spawn().map_err(|e| e.to_string())?;
    let mut stdin = child.stdin.take().unwrap();
    let mut stdout = child.stdout.take().unwrap();
    let child = Arc::new(Mutex::new(Some(child)));
    // Échantillons arrivés pendant le démarrage : jetés, la piste commence maintenant.
    while rx.try_recv().is_ok() {}
    // Décalage par rapport au début de la vidéo, pour recaler les pistes au montage du clip.
    buffer.set_offset(kind, video_start.elapsed().as_secs_f64() * 1000.0);
    // PCM → ffmpeg, avec du silence ajouté quand Windows n'envoie rien (aucun son joué) : piste continue, à vitesse réelle.
    {
        let stop = stop.clone();
        std::thread::spawn(move || {
            // La piste reste calée sur l'horloge : silence ajouté quand Windows n'envoie rien (> 100 ms),
            // échantillons en trop retirés si elle prend de l'avance (> 40 ms). Avant, le silence était ajouté
            // trop tôt (50 ms) puis le son en retard s'y ajoutait : la voix glissait de plus en plus derrière l'image.
            let start = Instant::now(); let mut written: i64 = 0; let frame = ch as usize; let rate_i = rate as i64;
            let (tol, gap_max) = (rate_i / 25, rate_i / 10);
            let mut bytes: Vec<u8> = Vec::with_capacity(64 * 1024);
            let silence = |bytes: &mut Vec<u8>, n: i64| bytes.extend(std::iter::repeat(0u8).take(n.max(0) as usize * frame * 4));
            while !stop.load(Ordering::SeqCst) {
                bytes.clear();
                let got = rx.recv_timeout(Duration::from_millis(20));
                let expected = (start.elapsed().as_secs_f64() * rate as f64) as i64;
                match got {
                    Ok(b) => {
                        let n = (b.len() / frame) as i64;
                        let behind = expected - n - written;
                        if behind > gap_max { let fill = behind - tol / 2; silence(&mut bytes, fill); written += fill; }
                        let ahead = written + n - expected;
                        let skip = if ahead > tol { (ahead - tol / 2).min(n) } else { 0 };
                        for v in &b[skip as usize * frame..] { bytes.extend_from_slice(&v.to_le_bytes()); }
                        written += n - skip;
                    }
                    Err(mpsc::RecvTimeoutError::Timeout) => { if expected - written > gap_max { let fill = expected - written - tol / 2; silence(&mut bytes, fill); written += fill; } }
                    Err(_) => break,
                }
                if !bytes.is_empty() && stdin.write_all(&bytes).is_err() { break; }
            }
        });
    }
    {
        let stop = stop.clone();
        std::thread::spawn(move || {
            let mut buf = vec![0u8; 64 * 1024];
            loop {
                match stdout.read(&mut buf) {
                    Ok(0) | Err(_) => break,
                    Ok(n) => { if let Err(e) = buffer.push(kind, &buf[..n]) { on_error(e); return; } }
                }
            }
            if !stop.load(Ordering::SeqCst) { on_error(if kind == "mic" { "Le micro a été déconnecté. Relance le replay.".into() } else { "La sortie audio a été déconnectée. Relance le replay.".into() }); }
        });
    }
    Ok(Audio { stop, child })
}
