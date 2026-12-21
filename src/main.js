// History Clips : replay en fond (garde les dernières secondes au raccourci), galerie par jeu, découpe, partage Discord.
// Appli légère à part de History Launcher : même compte, même style. Une fenêtre qui se libère quand elle est cachée,
// un enregistreur caché qui ne tourne que pendant les parties (option) et passe après le jeu (priorité basse).
import { app, BrowserWindow, clipboard, desktopCapturer, dialog, globalShortcut, ipcMain, Menu, nativeImage, net, Notification, protocol, safeStorage, screen, session, shell, Tray } from 'electron';
import { spawn, execFile } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import http from 'node:http';
import { Readable } from 'node:stream';
import QRCode from 'qrcode';
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import updaterMod from 'electron-updater';
import { artMatch, artTerm, clipName, compressArgs, enableStatsIni, encArgs, findPeaks, gifArgs, parseRl, ffmpegArgs, micMixArgs, nativeMixArgs, gameLabel, isMedia, parseFg, safeName, unpacked, validAccel } from './core.js';

import { promisify } from 'node:util';
import { localGameArt, pulseArt } from './gameArt.js';
import { serveMedia } from './mediaFile.js';
import { watchPads } from './padClip.js';
import { startNativeCapture, CAPTURE_MODES } from './nativeCapture.js';
import { createCaptureRecovery } from './captureRecovery.js';
import { readCaptureDisplays, matchCaptureDisplay } from './captureDisplay.js';
import { ReplayBuffer } from './replay.js';
import { createUpdateController, createMediaJobs } from './updateController.js';

const mediaJobs = createMediaJobs();
const clipLocks = new Set();
const mediaHandle = (name, fn) => ipcMain.handle(name, (...args) => {
  const ids = (Array.isArray(args[1]) ? args[1] : [args[1]]).filter(x => typeof x === 'string');
  if (ids.some(id => clipLocks.has(id))) return { ok: false, error: 'Une opération utilise déjà ce clip. Attends sa fin puis réessaie.' };
  ids.forEach(id => clipLocks.add(id));
  return mediaJobs.run(() => fn(...args)).catch(e => ({ ok: false, error: e.message })).finally(() => ids.forEach(id => clipLocks.delete(id)));
});
const here = path.dirname(fileURLToPath(import.meta.url));
const ICON = path.join(here, 'ui', 'icon.png');
let API = 'https://vercel-ia.onrender.com';
// Adresse du serveur modifiable sans nouvelle version (changement d'hébergeur) : launcher-site/api.json.
// Seulement en https et chez un hébergeur connu.
fetch('https://zyko144.github.io/vercel-ia-/api.json', { signal: AbortSignal.timeout(6000) }).then((r) => (r.ok ? r.json() : null)).then((j) => {
  const u = String(j?.api ?? '').replace(/\/+$/, '');
  if (/^https:\/\/[\w.-]+\.(onrender\.com|vercel\.app|fly\.dev|railway\.app|koyeb\.app|up\.railway\.app)$/.test(u)) API = u;
}).catch(() => {});
const SITE = 'https://zyko144.github.io/vercel-ia-/clips/';
const firstInstance = app.requestSingleInstanceLock();
if (!firstInstance) app.quit();
app.setAppUserModelId('fr.historyia.clips');
// Sécurité : bac à sable pour toutes les fenêtres, aucune navigation / fenêtre / webview vers l'extérieur,
// outils développeur fermés dans la version installée (personne ne peut injecter de code dans l'appli)
if (process.platform === 'win32') app.enableSandbox();
app.on('web-contents-created', (_e, wc) => {
  wc.setWindowOpenHandler(() => ({ action: 'deny' }));
  wc.on('will-navigate', (ev, url) => { if (!String(url).startsWith('file:')) ev.preventDefault(); });
  wc.on('will-attach-webview', (ev) => ev.preventDefault());
  if (app.isPackaged) wc.on('devtools-opened', () => wc.closeDevTools());
});

app.commandLine.appendSwitch('disable-features', 'SpareRendererForSitePerProcess,MediaSessionService,HardwareMediaKeyHandling,Translate');
app.commandLine.appendSwitch('js-flags', '--max-old-space-size=256');
protocol.registerSchemesAsPrivileged([{ scheme: 'clip', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } }]);

// ---------- Réglages (fichier JSON dans le dossier de l'appli) ----------
const DEFAULTS = { replay: true, seconds: 30, height: 1080, fps: 60, quality: 'ultra', codec: 'h264', audio: true, hotClip: 'F8', hotShot: 'F9', hotMark: 'F7', hotRec: 'F10', hotReplay: 'CommandOrControl+F8', micClean: true, padClip: true, padButton: 'r3', autoGoal: false, autoMore: false, autoPeaks: true, actions: {}, markers: [], autostart: true, favs: [], names: {},
  source: 'screen', mic: false, micVol: 100, gameVol: 100, onlyGame: true, gamePriority: true, maxGB: 0, sound: true, theme: 'jaune', art2: {}, exes: {} };
const SET_FILE = () => path.join(app.getPath('userData'), 'reglages.json');
let st = { ...DEFAULTS };
const saveSt = () => writeFile(SET_FILE(), JSON.stringify(st)).catch(() => {});
const ROOT = () => st.dir || path.join(app.getPath('videos'), 'History Clips');

// Compte History (le même que History Launcher) : jeton chiffré par Windows
const tokenGet = () => { try { return st.token ? safeStorage.decryptString(Buffer.from(st.token, 'base64')) : null; } catch { return null; } };
const tokenSet = (t) => { st.token = t ? safeStorage.encryptString(t).toString('base64') : null; saveSt(); };

let win = null; let tray = null; let recWin = null; let recState = 'off'; let freeTimer = null;
const notify = (title, body) => { if (Notification.isSupported()) new Notification({ title, body, icon: ICON, silent: !st.sound }).show(); };
const send = (ch, v) => { if (win && !win.isDestroyed()) win.webContents.send(ch, v); };
const changed = () => send('clips:changed');

// Confirmation indépendante de la galerie, qui reste visible sans interrompre le jeu.
let clipNotice = null, clipNoticeReady = null, clipNoticeTimer = null, clipNoticeSerial = 0;
function prepareClipNotice() {
  if (clipNotice && !clipNotice.isDestroyed()) return clipNoticeReady;
  const notice = new BrowserWindow({ width: 260, height: 54,
    frame: false, transparent: true, resizable: false, movable: false, focusable: false, skipTaskbar: true, show: false,
    alwaysOnTop: true, hasShadow: false, autoHideMenuBar: true,
    webPreferences: { preload: path.join(here, 'clipNotice.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false, backgroundThrottling: false, autoplayPolicy: 'no-user-gesture-required' } });
  clipNotice = notice;
  notice.setAlwaysOnTop(true, 'screen-saver'); notice.setIgnoreMouseEvents(true);
  notice.on('closed', () => { if (clipNotice === notice) { clipNotice = null; clipNoticeReady = null; clearTimeout(clipNoticeTimer); } });
  clipNoticeReady = notice.loadFile(path.join(here, 'ui', 'clip-notice.html')).then(() => notice);
  return clipNoticeReady;
}
function notifyClip(label, phase = 'saving', detail = '') {
  const serial = ++clipNoticeSerial;
  const sound = phase === 'saving' && st.sound;
  const title = phase === 'saving' ? 'Clip pris — enregistrement en cours' : phase === 'saved' ? 'Clip bien enregistré' : 'Clip non enregistré';
  const fallback = () => { if (Notification.isSupported()) new Notification({ title, body: detail || label, icon: ICON, silent: !sound }).show(); };
  try {
    void prepareClipNotice().then(notice => {
      if (serial !== clipNoticeSerial || notice.isDestroyed() || app.quitting) return;
      const { workArea } = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
      notice.setPosition(workArea.x + workArea.width - 276, workArea.y + 16);
      notice.webContents.send('clip-notice:show', { game: label, phase, detail, sound });
      notice.showInactive();
      clearTimeout(clipNoticeTimer);
      // Cachée puis libérée : aucune fenêtre ne reste en mémoire entre deux clips.
      clipNoticeTimer = setTimeout(() => { if (notice.isDestroyed()) return; notice.hide(); clipNoticeTimer = setTimeout(() => { if (!notice.isDestroyed() && !notice.isVisible()) notice.destroy(); }, 8000); }, phase === 'error' ? 4500 : phase === 'saved' ? 1800 : 6000);
    }).catch(fallback);
  } catch { fallback(); }
}

// ---------- Fenêtre (sans cadre Windows, comme le launcher ; libérée 2 min après avoir été cachée) ----------
function createWindow() {
  win = new BrowserWindow({ width: 1280, height: 800, minWidth: 960, minHeight: 600, frame: false, backgroundColor: '#0b090e', icon: ICON, title: 'Clipz', show: false,
    webPreferences: { preload: path.join(here, 'preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false } });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.loadFile(path.join(here, 'ui', 'index.html'));
  win.once('ready-to-show', () => win.show());
  win.on('close', (e) => { if (!app.quitting) { e.preventDefault(); win.hide(); } });
  win.on('hide', () => { clearTimeout(freeTimer); freeTimer = setTimeout(() => { if (win && !win.isDestroyed() && !win.isVisible()) { win.destroy(); win = null; } }, 30_000); });
  win.on('blur', () => send('win:focus', false)); win.on('focus', () => send('win:focus', true));
  win.on('maximize', () => send('win:max', true));
  win.on('unmaximize', () => send('win:max', false));
}
function showWindow() { clearTimeout(freeTimer); if (!win || win.isDestroyed()) return createWindow(); win.show(); win.focus(); }
ipcMain.on('win', (_e, what) => {
  if (what === 'min') win?.minimize();
  else if (what === 'max') win?.isMaximized() ? win.unmaximize() : win?.maximize();
  else if (what === 'close') win?.close();
});

// ---------- Jeu au premier plan : un seul PowerShell léger qui prévient quand la fenêtre active change ----------
// (au lieu d'en lancer un à chaque clip : moins de travail pour le processeur pendant la partie)
const FG_LOOP = `$ErrorActionPreference='SilentlyContinue'; [Console]::OutputEncoding=[Text.Encoding]::UTF8
Add-Type -Name W -Namespace U -MemberDefinition '[DllImport("user32.dll")] public static extern System.IntPtr GetForegroundWindow(); [DllImport("user32.dll")] public static extern int GetWindowThreadProcessId(System.IntPtr h, out int p); [DllImport("user32.dll")] public static extern bool GetWindowRect(System.IntPtr h, out RECT r); [DllImport("user32.dll")] public static extern System.IntPtr MonitorFromWindow(System.IntPtr h, int f); [DllImport("user32.dll")] public static extern bool GetMonitorInfo(System.IntPtr m, ref MONITORINFO i); public struct RECT { public int L, T, R, B; } [System.Runtime.InteropServices.StructLayout(System.Runtime.InteropServices.LayoutKind.Sequential)] public struct MONITORINFO { public int cb; public RECT M; public RECT W; public int F; }'
$last=''
while ($true) {
  $h=[U.W]::GetForegroundWindow(); $p=0; [void][U.W]::GetWindowThreadProcessId($h,[ref]$p); $r=New-Object U.W+RECT; [void][U.W]::GetWindowRect($h,[ref]$r)
  $mi=New-Object U.W+MONITORINFO; $mi.cb=40; [void][U.W]::GetMonitorInfo([U.W]::MonitorFromWindow($h,2),[ref]$mi)
  $full = [int]($r.L -le $mi.M.L -and $r.T -le $mi.M.T -and $r.R -ge $mi.M.R -and $r.B -ge $mi.M.B)
  $line = "$h|$p|$full"
  $monitor = "$($mi.M.L)|$($mi.M.T)|$($mi.M.R)|$($mi.M.B)"
  $key = "$line|$monitor"
  if ($key -ne $last) { $x=Get-Process -Id $p; $last=$key; $exe=$x.Path; if (-not $exe) { $exe=(Get-CimInstance Win32_Process -Filter "ProcessId=$p").ExecutablePath }; [Console]::WriteLine("FG|$line|" + $x.MainModule.FileVersionInfo.FileDescription + '|' + $x.MainWindowTitle + '|' + $x.ProcessName + '|' + $exe + '|' + $monitor) }
  Start-Sleep -Milliseconds 3000
}`;
let fg = { hwnd: '0', full: false, game: 'Bureau', exe: '' };
let fgProc = null; let noGameTimer = null;
function startFgWatch() {
  if (process.platform !== 'win32' || fgProc || app.quitting || mediaJobs.closing) return;
  fgProc = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', FG_LOOP], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
  try { os.setPriority(fgProc.pid, os.constants.priority.PRIORITY_BELOW_NORMAL); } catch { /* pas grave */ }
  let buf = '';
  fgProc.stdout.on('data', (d) => {
    buf += d; const lines = buf.split(/\r?\n/); buf = lines.pop();
    for (const l of lines) { const v = parseFg(l); if (v) onForeground(v); }
  });
  fgProc.on('exit', () => { fgProc = null; if (!app.quitting) setTimeout(startFgWatch, 10_000); });
}
function onForeground(v) {
  if (mediaJobs.closing || app.quitting) return;
  const wasGame = fg.full && fg.game !== 'Bureau';
  fg = { ...v, game: gameLabel(v) };
  const isGame = fg.full && fg.game !== 'Bureau' && !/^(History Clips|Clipz|History Launcher)$/i.test(fg.game);
  if (isGame && fg.exe) { st.exes[safeName(fg.game)] = fg.exe; }
  rlWatch();
  if (!st.replay || !st.onlyGame && st.source !== 'game') return;
  if (isGame) {
    clearTimeout(noGameTimer);
    // « Jeu seulement » : on capture la fenêtre du jeu, on redémarre si on change de jeu
    const movedScreen = st.source === 'screen' && fg.monitor && recDisplayId !== gameDisplay().id;
    if (!recWin || movedScreen || (st.source === 'game' && recSource !== `window:${fg.hwnd}:0`)) restartReplay();
  } else if (wasGame && st.onlyGame) {
    // Revenu sur le bureau : on arrête après 1 min (le replay rend sa mémoire et ne coûte plus rien)
    clearTimeout(noGameTimer);
    noGameTimer = setTimeout(() => { if (!(fg.full && fg.game !== 'Bureau')) setReplay(false, true); }, 60_000);
  }
}
const inGame = () => fg.full && fg.game !== 'Bureau' && !/^(History Clips|Clipz|History Launcher)$/i.test(fg.game);

// ---------- Replay ----------
let nativeCapture = null, nativeFailed = false, captureBackend = 'compatible';
let nativeFailure = null, nativeStableAt = 0;
const captureRecovery = createCaptureRecovery(() => {
  if (!st.replay || app.quitting || mediaJobs.closing || st.source !== 'screen') return;
  nativeFailed = false; restartReplay();
});
function recordNativeFailure(err) {
  nativeFailed = true; nativeFailure = err.message; nativeStableAt = 0;
  void writeFile(path.join(app.getPath('userData'), 'capture-diagnostic.json'), JSON.stringify({ backend: 'compatible', reason: nativeFailure, target: st.fps, at: Date.now() })).catch(() => {});
}
let captureStats = null, lastCaptureLog = 0;
let recSource = null, recDisplayId = null, replayGeneration = 0, replayStarting = false;
function gameDisplay() {
  if (inGame() && fg.monitor) return screen.getDisplayMatching(screen.screenToDipRect(null, fg.monitor));
  return screen.getPrimaryDisplay();
}
async function pickSource() {
  if (st.source === 'game' && inGame()) {
    const id = `window:${fg.hwnd}:0`;
    const w = (await desktopCapturer.getSources({ types: ['window'], thumbnailSize: { width: 0, height: 0 } }).catch(() => [])).find((s) => s.id === id);
    if (w) return w;
  }
  const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } }).catch(() => []);
  const display = gameDisplay();
  return sources.find(s => String(s.display_id) === String(display.id)) ?? sources[0] ?? null;
}
async function setReplay(on, keepSetting = false) {
  if (on && (mediaJobs.closing || app.quitting)) return;
  if (!on) {
    replayGeneration++; replayStarting = false; captureStats = null; send('clips:captureStats', null);
    nativeCapture?.stop(); nativeCapture = null;
    if (recWin && !recWin.isDestroyed()) { recWin.webContents.send('rec:stop'); const w = recWin; setTimeout(() => { if (!w.isDestroyed()) w.destroy(); }, 500); }
    recWin = null; recSource = null; recState = keepSetting && st.replay ? 'wait' : 'off'; changed(); resetRing(); setPadClip();
    tray?.setToolTip(recState === 'wait' ? 'Clipz · en attente d’un jeu' : 'Clipz · replay en pause'); return;
  }
  if (st.onlyGame && process.platform === 'win32' && !inGame()) { recState = 'wait'; changed(); tray?.setToolTip('Clipz · en attente d’un jeu'); return; }
  if (replayStarting || (recWin && !recWin.isDestroyed())) return;
  const generation = ++replayGeneration; replayStarting = true;
  const src = await pickSource().finally(() => { if (generation === replayGeneration) replayStarting = false; });
  if (generation !== replayGeneration || mediaJobs.closing || app.quitting) return;
  if (!src) { recState = 'error:aucun écran trouvé'; changed(); return; }
  recSource = src.id;
  recDisplayId = screen.getAllDisplays().find(d => String(d.id) === String(src.display_id))?.id ?? null;
  recWin = new BrowserWindow({ show: false, width: 200, height: 100, webPreferences: { preload: path.join(here, 'recorder.cjs'), contextIsolation: true, sandbox: true, backgroundThrottling: false, autoplayPolicy: 'no-user-gesture-required' } });
  const me = recWin; recWin.on('closed', () => { if (recWin === me) recWin = null; });
  resetRing();
  await me.loadFile(path.join(here, 'ui', 'recorder.html'));
  if (generation !== replayGeneration || recWin !== me || me.isDestroyed()) return;
  captureBackend = 'compatible';
  // Mapper l'écran choisi à sa vraie sortie DXGI, même avec plusieurs écrans / GPU.
  if (process.platform === 'win32' && !nativeFailed && src.id.startsWith('screen:')) {
    const enc = st.codec === 'hevc' ? await hevcEncoder() : await bestEncoder();
    if (generation !== replayGeneration) return;
    if (enc !== 'libx264') {
      const display = screen.getAllDisplays().find(d => String(d.id) === String(src.display_id));
      let buffer = replayBuffer;
      try {
        if (!display) throw Error('Écran introuvable');
        const output = matchCaptureDisplay(await readCaptureDisplays(), display.bounds, r => screen.screenToDipRect(null, r));
        if (!output) throw Error('Sortie Windows ambiguë');
        const bin = await FFMPEG();
        if (generation !== replayGeneration) return;
        let slow = 0, handle = null, lastErr = null;
        // Du plus léger (tout sur GPU) au plus compatible ; le mode qui marche est retenu pour la suite.
        const modes = CAPTURE_MODES.slice(Math.max(0, CAPTURE_MODES.indexOf(st.captureMode)));
        for (const mode of modes) {
          handle = startNativeCapture(bin, { height: st.height, fps: st.fps, quality: st.quality, enc, mode, adapter: output.adapter, output: output.output, width: output.width, sourceHeight: output.height,
            onStats: stats => {
              if (generation !== replayGeneration) return;
              captureStats = { ...stats, encoder: enc, mode, target: st.fps, at: Date.now() };
              if (nativeStableAt && Date.now() - nativeStableAt > 10000) captureRecovery.reset();
              send('clips:captureStats', captureStats);
              // 120 i/s que le PC ne tient pas = micro-saccades : retour automatique à 60 i/s.
              slow = stats.fps < st.fps * .92 && Date.now() - nativeStableAt > 8000 ? slow + 1 : 0;
              if (slow >= 4 && st.fps === 120) { st.fps = 60; saveSt(); notify('Capture passée à 60 i/s', 'Ton PC ne tenait pas 120 i/s en jeu : 60 i/s donne des clips fluides, sans micro-saccades.'); restartReplay(); }
              if (Date.now() - lastCaptureLog > 5000) {
                lastCaptureLog = Date.now();
                void writeFile(path.join(app.getPath('userData'), 'capture-diagnostic.json'), JSON.stringify(captureStats)).catch(() => {});
              }
            } }, chunk => buffer.push('video', chunk), err => {
            if (generation !== replayGeneration) return;
            // Mode tout-GPU qui plante en route : on passe au mode suivant (jusqu’à l’ancien, fiable) au lieu du mode secours.
            const next = CAPTURE_MODES[CAPTURE_MODES.indexOf(mode) + 1];
            void writeFile(path.join(app.getPath('userData'), 'capture-diagnostic.json'), JSON.stringify({ mode, next: next ?? 'compatible', reason: err.message, at: Date.now() })).catch(() => {});
            if (next) { st.captureMode = next; saveSt(); restartReplay(); return; }
            recordNativeFailure(err);
            notify('Capture de secours', 'Reprise temporaire en mode compatible. Nouvelle tentative de capture native dans quelques secondes.');
            restartReplay(); captureRecovery.failed();
          });
          nativeCapture = handle;
          try { await handle.ready; lastErr = null; if (st.captureMode !== mode) { st.captureMode = mode; saveSt(); } break; }
          catch (err) { lastErr = err; handle.stop(); nativeCapture = null; if (generation !== replayGeneration) return; resetRing(); buffer = replayBuffer; }
        }
        if (lastErr) throw lastErr;
        if (generation !== replayGeneration) { handle.stop(); return; }
        captureBackend = 'native'; if (replayBuffer) replayBuffer.native = true;
        nativeFailure = null; nativeStableAt = Date.now();
      } catch (err) { if (generation !== replayGeneration) return; nativeCapture?.stop(); nativeCapture = null; recordNativeFailure(err); resetRing(); captureRecovery.failed(); }
    }
  }
  if (generation !== replayGeneration || me.isDestroyed()) return;
  me.webContents.send('rec:start', src.id, { seconds: st.seconds, height: st.height, fps: st.fps, quality: st.quality, audio: st.audio, mic: st.mic, micId: st.micId || '', nativeVideo: captureBackend === 'native' });
  tray?.setToolTip(`Clipz · replay actif (${st.hotClip} pour garder les ${st.seconds} dernières secondes)`);
}
let restarting = null;
const restartReplay = () => { clearTimeout(restarting); if (!st.replay) return; setReplay(false); restarting = setTimeout(() => setReplay(true).catch(() => {}), 800); };
// Garder le processus temps réel à priorité normale : le rétrograder peut hacher vidéo et audio en jeu.
function lowerPriority() {
  // Ne pas rétrograder le processus GPU : il porte aussi la capture et l’encodeur.
  const pids = [recWin?.webContents.getOSProcessId()].filter(Boolean);
  for (const pid of pids) { try { os.setPriority(pid, os.constants.priority.PRIORITY_NORMAL); } catch { /* pas grave */ } }
}
ipcMain.on('rec:state', (e, s) => {
  if (e.sender !== recWin?.webContents) return;
  if (s.startsWith('micdev:')) {
    const [label, ...flags] = s.slice(7).split('|');
    st.micLabel = label.slice(0, 120); st.micUsedId = (flags.find(f => f.startsWith('id=')) ?? '').slice(3, 200); st.micMuted = flags.includes('muet'); st.micVirtual = false;
    if (flags.includes('remplace') && !st.micMuted) notify('Micro corrigé', `Le micro choisi ne donnait aucun son. Clips enregistre maintenant : ${st.micLabel}`);
    if (st.micMuted) notify('Micro muet', 'Aucun micro n’envoie de son (bloqué par un autre logiciel ?). Dans Voicemeeter, choisis « Voicemeeter Out B1 » dans Paramètres › Enregistrement.');
    changed(); return;
  }
  if (s === 'empty') return notify('Clip pas encore prêt', 'Le replay vient de démarrer : réessaie dans quelques secondes.');
  if (s.startsWith('on')) {
    if (captureBackend === 'native' && nativeCapture && replayBuffer) { const offset = Math.max(0, Date.now() - nativeCapture.startedAt); replayBuffer.offsets.game = offset; replayBuffer.offsets.mic = offset; }
    recState = 'on'; st.noAudio = s.includes('noaudio'); st.noMic = s.includes('nomic');
    if (st.noAudio) notify('Son du PC indisponible', 'Vérifie la sortie audio Windows puis relance le replay. Aucun clip silencieux ne sera enregistré à ta place.');
    if (st.noMic) notify('Micro indisponible', 'Vérifie le micro et son autorisation Windows puis relance le replay.');
  } else { recState = s; if (s.startsWith('error')) nativeCapture?.stop(); }
  changed(); setPadClip();
  if (recState === 'on') lowerPriority();
  if (s.startsWith('error')) notify('Replay indisponible', `L’enregistrement n’a pas démarré (${s.slice(6, 120)}).`);
});

// Chaque session a son dossier : un redémarrage ne peut pas effacer le nouveau replay.
let replayBuffer = null, recSession = null;
// Replay précédent gardé 20 s après un redémarrage : le prochain clip peut reprendre ses dernières secondes.
let prevRing = null;
function resetRing() {
  const old = replayBuffer;
  if (old && !old.closed && old.tracks.video.files.length >= 2) {
    const before = prevRing; prevRing = { buffer: old, endedAt: Date.now() };
    void before?.buffer.close().catch(() => {});
    const keep = prevRing; setTimeout(() => { if (prevRing === keep) { prevRing = null; void keep.buffer.close().catch(() => {}); } }, 25_000);
  }
  if (recSession && recSession.buffer === old) { recSession = null; notify('Enregistrement interrompu', 'Le replay a redémarré (réglage changé ou jeu fermé).'); }
  replayBuffer = recWin ? new ReplayBuffer(path.join(app.getPath('temp'), 'history-clips-replay', randomUUID()), st.seconds, st.fps) : null;
  if (old && prevRing?.buffer !== old) void old.close().catch(() => {});
}
ipcMain.on('rec:chunk', (e, ab, kind) => {
  if (e.sender !== recWin?.webContents || !replayBuffer || !['video', 'mic', 'game'].includes(kind)) return;
  const buffer = replayBuffer;
  if (captureBackend === 'native' && kind === 'video') return;
  void buffer.push(kind, Buffer.from(ab)).catch(err => {
    if (buffer !== replayBuffer) return;
    recState = `error:${err.message}`; changed();
  });
});
/** Durée, début et présence de son d'un fichier (lu dans ce qu'affiche ffmpeg). */
async function probe(f) {
  const bin = await FFMPEG();
  const out = await new Promise((ok) => {
    let err = ''; const p = spawn(bin, ['-hide_banner', '-analyzeduration', '3000000', '-probesize', '5000000', '-i', f], { windowsHide: true });
    const timer = setTimeout(() => p.kill(), 12000);
    p.stderr.on('data', d => { err = (err + d).slice(-32768); });
    p.on('close', () => { clearTimeout(timer); ok(err); }); p.on('error', () => { clearTimeout(timer); ok(''); });
  });
  const d = /Duration: (\d+):(\d+):([\d.]+)/.exec(out); const st0 = /start: ([\d.-]+)/.exec(out);
  return { dur: d ? Number(d[1]) * 3600 + Number(d[2]) * 60 + Number(d[3]) : 0, start: st0 ? Number(st0[1]) : 0, audio: /Stream #.*Audio:/.test(out), h264: /Video: h264\b/.test(out), hevc: /Video: hevc\b/.test(out), tracks: (out.match(/Stream #.*Audio:/g) ?? []).length };
}
let savingClip = null;
const pendingClips = new Map();
const saveClip = (game, sess = null, tag = '') => {
  // Un arrêt de session attend la sauvegarde en cours au lieu d’être ignoré.
  if (sess) return Promise.resolve(savingClip).catch(() => {}).then(() => mediaJobs.run(() => saveClipWork(game, sess))).catch(err => { notify('Enregistrement non sauvegardé', err.message); return { ok: false, error: err.message }; });

  if (!savingClip) savingClip = mediaJobs.run(() => saveClipWork(game, null, tag)).catch(err => { notify('Clip non enregistré', err.message); return { ok: false, error: err.message }; }).finally(() => { savingClip = null; });
  return savingClip;
};
async function saveClipWork(game, sess = null, tag = '') {
  if (!sess && (!recWin || recState !== 'on')) {
    if (!st.replay) { st.replay = true; saveSt(); }
    if (st.onlyGame && !inGame() && !game) return notify('Aucun jeu en cours', 'Le replay démarre tout seul quand un jeu est en plein écran (réglable dans les réglages).');
    if (recWin) await setReplay(false, true);
    await setReplay(true);
    const message = `Replay en démarrage : attends quelques secondes puis rappuie sur ${st.hotClip}.`;
    notify('Replay activé', message);
    return { ok: false, error: message };
  }
  const buffer = sess?.buffer ?? replayBuffer, audioWanted = st.audio, micWanted = st.mic;
  const label = safeName(game ?? (inGame() ? fg.game : 'Bureau')) || 'Clip';
  const dir = path.join(ROOT(), label);
  const base = path.join(dir, `.${randomUUID()}`), encoded = `${base}.mp4`, joined = `${base}.joined.mp4`, list = `${base}.txt`;
  const pendingToken = `pending-${randomUUID()}`;
  const markPending = stage => {
    pendingClips.set(pendingToken, { token: pendingToken, game: label, name: 'Nouveau clip', at: Date.now(), size: 0, image: false, fav: false, url: '', pending: true, stage });
    changed();
  };
  const parts = [];
  try {
    if (!buffer) throw Error('Le replay n’est pas encore prêt.');
    if (buffer.tracks.video.files.length < 2) throw Error('Clip pas encore prêt : quelques secondes d’enregistrement sont nécessaires.');
    notifyClip(label);
    markPending('Copie du replay…');
    await mkdir(dir, { recursive: true });
    if (sess && (buffer !== replayBuffer || buffer.session === null)) throw Error('Le replay a redémarré pendant l’enregistrement : la session est perdue.');
    const main = await renderBuffer(buffer, `${base}.a`, sess ? buffer.session : null, markPending, sess);
    parts.push(main.file);
    let file = main.file, dur = main.dur;
    // Replay redémarré il y a peu (réglage changé, jeu relancé…) : on recolle la fin de l’ancien replay
    // pour garder la durée demandée au lieu d’un clip de quelques secondes.
    const prev = prevRing;
    if (!sess && prev && dur < st.seconds - 2 && Date.now() - prev.endedAt < 20_000 && prev.buffer.tracks.video.files.length >= 2) {
      const need = st.seconds - dur, last = prev.buffer.tracks.video.files.at(-1).time;
      const old = await renderBuffer(prev.buffer, `${base}.b`, last - need * 1000, () => {}, null).catch(() => null);
      if (old) {
        parts.push(old.file);
        await writeFile(list, `file '${old.file.replace(/'/g, "'\\''")}'\nfile '${main.file.replace(/'/g, "'\\''")}'\n`);
        const ok = await runFfmpeg(['-y', '-f', 'concat', '-safe', '0', '-i', list, '-map', '0', '-c', 'copy', '-movflags', '+faststart', joined]).then(() => true, () => false);
        const j = ok ? await probe(joined) : null;
        if (j?.dur > dur + 1) { file = joined; dur = j.dur; }
      }
    }
    markPending('Finalisation du clip…');
    const result = await probe(file);
    if (!result.dur || ((audioWanted || micWanted) && !result.audio)) throw Error('Le clip produit est incomplet : il n’a pas été ajouté à la galerie.');
    const out = path.join(dir, clipName(label, 'mp4').replace('.mp4', `${sess ? ' (session)' : tag ? ` (${tag})` : ''}-${randomUUID().slice(0, 6)}.mp4`));
    await rename(file, out);
    pendingClips.delete(pendingToken);
    notifyClip(label, 'saved');
    changed(); await saveSt(); void prune().catch(() => {});
    if (st.autoPeaks !== false) void markPeaks(out, result.dur, result.tracks).catch(() => {});
    return { ok: true };
  } catch (err) { notifyClip(label, 'error', err.message); return { ok: false, error: err.message }; }
  finally {
    if (pendingClips.delete(pendingToken)) changed();
    await Promise.all([encoded, joined, list, ...parts].map(f => rm(f, { force: true }).catch(() => {})));
  }
}
/** Un replay (pistes vidéo, jeu, micro) → MP4 propre, en partant de `from` (ms dans la piste vidéo) ou des dernières secondes. */
async function renderBuffer(buffer, base, from, markPending, sess = null) {
  const audioWanted = st.audio, micWanted = st.mic, micVolume = st.micVol, gameVolume = st.gameVol;
  const tmp = `${base}.webm`, micTmp = `${tmp}.micro.webm`, gameTmp = `${tmp}.game.webm`, encoded = `${base}.mp4`;
  const native = buffer.native ?? captureBackend === 'native';
  try {
    const snap = await buffer.snapshot(tmp, micWanted ? micTmp : null, native && audioWanted ? gameTmp : null, from).finally(() => { if (sess) buffer.endSession(); });
    if (snap.coverage?.mic < 0.7) {
      void writeFile(path.join(app.getPath('userData'), 'micro-diagnostic.json'), JSON.stringify({ coverage: snap.coverage, micId: st.micId || 'défaut', at: Date.now() })).catch(() => {});
      notify('Micro qui coupe', 'Ton micro n’envoie le son que par moments. Choisis-le dans Paramètres › Enregistrement › Micro et teste-le.');
    }
    markPending('Préparation audio et vidéo…');
    const [source, gameInfo, micInfo] = await Promise.all([
      probe(tmp), native && snap.game ? probe(gameTmp) : null, snap.mic ? probe(micTmp) : null,
    ]);
    if (audioWanted && !(native ? snap.game : source.audio)) throw Error('Le son du PC manque dans l’enregistrement. Relance le replay et vérifie la sortie audio Windows.');
    if (micWanted && !snap.mic) throw Error('Le micro n’a pas encore fourni de son. Vérifie son autorisation puis relance le replay.');
    if (native) {
      const audio = [];
      for (const [file, kind, volume] of [[snap.game && gameTmp, 'game', Math.max(0, Math.min(2, (gameVolume ?? 100)/100))], [snap.mic && micTmp, 'mic', Math.max(0, Math.min(2, (micVolume ?? 100)/100))]]) if (file) {
        const p = kind === 'game' ? gameInfo : micInfo; if (!p.audio) throw Error('Piste audio native illisible');
        audio.push({ file, kind, delta: p.start - source.start + buffer.offsets[kind]/1000, volume, clean: kind === 'mic' ? cleanModel() : null });
      }
      // Les segments du replay peuvent commencer après zéro : conserver seulement leur durée utile.
      if (!(snap.duration > 0)) throw Error('Durée native indisponible');
      // Si la réduction de bruit échoue, le clip est quand même gardé avec le micro brut.
      await runFfmpeg(nativeMixArgs(tmp, audio, encoded, snap.duration, { hevc: source.hevc })).catch(() => runFfmpeg(nativeMixArgs(tmp, audio.map(x => ({ ...x, clean: null })), encoded, snap.duration, { hevc: source.hevc })));
    }
    else if (snap.mic) await withMic(tmp, micTmp, encoded, micVolume, gameVolume, { video: source, mic: micInfo });
    else if (source.h264) await toMp4(tmp, encoded, { fixup: true, gameVolume: (gameVolume ?? 100)/100 });
    else await clean(tmp, encoded, { fixup: true, gameVolume: (gameVolume ?? 100)/100 });
    return { file: encoded, dur: snap.duration };
  } finally {
    await Promise.all([tmp, micTmp, gameTmp].map(f => rm(f, { force: true }).catch(() => {})));
  }
}
/** Clip avec micro : piste 1 = jeu + micro (volume réglable), piste 2 = micro seul (pour le montage). */
async function withMic(video, mic, out, micVolume, gameVolume = 100, known = null) {
  const [pv, pm] = known ? [known.video, known.mic] : await Promise.all([probe(video), probe(mic)]);
  if (!pm.audio) throw Error('La piste micro est illisible. Relance le replay avant de réessayer.');
  const opts = { cleanModel: cleanModel(), videoAudio: pv.audio, delta: pm.start - pv.start, volume: Math.max(0, Math.min(2, (micVolume ?? 100) / 100)), gameVolume: Math.max(0, Math.min(2, gameVolume / 100)) };
  if (pv.h264) {
    try { await runFfmpeg(micMixArgs(video, mic, out, { ...opts, copyVideo: true })); return; } catch { /* Repli si la source ne se remuxe pas. */ }
  }
  const enc = await bestEncoder();
  try { await runFfmpeg(micMixArgs(video, mic, out, { ...opts, enc })); }
  catch { await runFfmpeg(micMixArgs(video, mic, out, opts)).catch(() => runFfmpeg(micMixArgs(video, mic, out, { ...opts, cleanModel: null }))); }
}
// FFmpeg 8 livré avec l’appli (capture tout-GPU AMD/NVIDIA/Intel) ; ffmpeg-static seulement en développement.
let ffmpegBin = null;
const FFMPEG = async () => (ffmpegBin ??= await stat(path.join(process.resourcesPath ?? '', 'ffmpeg.exe')).then(() => path.join(process.resourcesPath, 'ffmpeg.exe'), async () => unpacked((await import('ffmpeg-static')).default)));
// Modèle RNNoise (voix) lu par ffmpeg hors de l’archive de l’appli.
const cleanModel = () => (st.micClean === false ? null : unpacked(path.join(here, 'models', 'sh.rnnn')));
const runFfmpeg = async (args) => { const bin = await FFMPEG(); return new Promise((resolve, reject) => { const p = spawn(bin, args, { windowsHide: true, stdio: 'ignore' }); try { if (st.gamePriority) os.setPriority(p.pid, os.constants.priority.PRIORITY_BELOW_NORMAL); } catch { /* pas grave */ } p.on('error', reject); p.on('close', (c) => (c === 0 ? resolve() : reject(new Error(`ffmpeg ${c}`)))); }); };
/** WebM du navigateur → MP4 (durée connue, lecture partout) ; vidéo copiée si possible, sinon réencodée. */
async function toMp4(src, out, opts = {}) {
  try { await runFfmpeg(ffmpegArgs(src, out, opts)); } catch { await clean(src, out, opts); }
}
// Encodeur vidéo : on teste une fois ceux de la carte graphique (rapides, n'enlèvent pas de FPS), sinon le processeur
let encoder = null;
async function bestEncoder() {
  if (encoder) return encoder;
  for (const enc of ['h264_nvenc', 'h264_qsv', 'h264_amf']) {
    const ok = await runFfmpeg(['-y', '-f', 'lavfi', '-i', 'color=black:s=320x240:d=0.3', ...encArgs(enc), '-f', 'null', '-']).then(() => true, () => false);
    if (ok) { encoder = enc; return enc; }
  }
  encoder = 'libx264'; return encoder;
}
// H.265 : même taille de fichier, nettement plus de détails (si la carte graphique sait l’encoder).
let hevc = null;
async function hevcEncoder() {
  const h264 = await bestEncoder();
  if (h264 === 'libx264') return h264;
  if (hevc) return hevc;
  const enc = h264.replace('h264', 'hevc');
  const ok = await runFfmpeg(['-y', '-f', 'lavfi', '-i', 'color=black:s=320x240:d=0.3', '-c:v', enc, '-f', 'null', '-']).then(() => true, () => false);
  hevc = ok ? enc : h264; return hevc;
}
/** MP4 réencodé proprement (lisible partout, horodatage net) : carte graphique d'abord, processeur en secours. */
async function clean(src, out, opts = {}) {
  const enc = await bestEncoder();
  try { await runFfmpeg(ffmpegArgs(src, out, { ...opts, reencode: true, enc })); } catch (err) {
    if (enc === 'libx264') throw err;
    await runFfmpeg(ffmpegArgs(src, out, { ...opts, reencode: true, enc: 'libx264' }));
  }
}
// Réparer sur une copie : l’original est conservé.
mediaHandle('clips:repair', async (_e, t) => {
  const f = fileOf(t); if (!f || /\.png$/i.test(f)) return { ok: false };
  const tmp = path.join(path.dirname(f), `.${randomUUID()}.mp4`);
  try {
    await clean(f, tmp, { fixup: true });
    if (!(await probe(tmp)).dur) throw Error('La vidéo réparée est vide.');
    const dest = f.replace(/\.(webm|mp4)$/i, ` (réparé ${randomUUID().slice(0,6)}).mp4`);
    await rename(tmp, dest); changed();
    return { ok: true, token: tokenOf(dest) };
  } catch (err) { return { ok: false, error: `Réparation impossible (${err.message}). L’original est conservé.` }; }
  finally { await rm(tmp, { force: true }).catch(() => {}); }
});
async function screenshot() {
  const d = gameDisplay();
  const size = { width: Math.round(d.size.width * d.scaleFactor), height: Math.round(d.size.height * d.scaleFactor) };
  const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: size });
  const src = sources.find(x => String(x.display_id) === String(d.id)) ?? sources[0];
  if (!src) return;
  const game = safeName(inGame() ? fg.game : 'Bureau') || 'Capture';
  const dir = path.join(ROOT(), game);
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, clipName(game, 'png')), src.thumbnail.toPNG());
  notify('📸 Capture enregistrée', game);
  changed();
}

// Après un plantage ou une coupure : vieux replays temporaires et clips à moitié écrits (fichiers cachés « .xxx »).
async function cleanupStale() {
  if (!firstInstance) return;
  await rm(path.join(app.getPath('temp'), 'history-clips-replay'), { recursive: true, force: true }).catch(() => {});
  await rm(path.join(app.getPath('temp'), 'history-clips-revoir'), { recursive: true, force: true }).catch(() => {});
  const old = Date.now() - 6 * 3600_000;
  for (const d of await readdir(ROOT(), { withFileTypes: true }).catch(() => [])) {
    if (!d.isDirectory() || d.name.startsWith('.')) continue;
    for (const f of await readdir(path.join(ROOT(), d.name)).catch(() => [])) {
      if (!f.startsWith('.') || !/\.(webm|mp4|gif)$/i.test(f)) continue;
      const file = path.join(ROOT(), d.name, f), s = await stat(file).catch(() => null);
      if (s && s.mtimeMs < old) await rm(file, { force: true }).catch(() => {});
    }
  }
}
// ---------- Moments forts : pics de son dans le clip (but, explosion, cris…) ----------
async function markPeaks(file, dur, tracks = 1) {
  // Dernière piste = jeu seul (sans micro) quand elle existe : les cris au micro ne comptent pas.
  const bin = await FFMPEG();
  const text = await new Promise(ok => {
    let out = ''; const p = spawn(bin, ['-hide_banner', '-nostats', '-i', file, '-map', `0:a:${Math.max(0, tracks - 1)}`, '-af', 'aresample=48000,asetnsamples=4800,astats=metadata=1:reset=1,ametadata=print:key=lavfi.astats.Overall.RMS_level:file=-', '-f', 'null', '-'], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    try { os.setPriority(p.pid, os.constants.priority.PRIORITY_BELOW_NORMAL); } catch { /* pas grave */ }
    p.stdout.on('data', d => { out += d; }); p.on('close', () => ok(out)); p.on('error', () => ok(''));
  });
  const levels = [...text.matchAll(/RMS_level=(-?[\d.]+|-inf)/g)].map(x => x[1] === '-inf' ? -90 : Number(x[1]));
  const peaks = findPeaks(levels, 0.1);
  if (!peaks.length || !dur) return;
  // Même format que les marqueurs : secondes avant la fin du clip.
  st.actions = Object.fromEntries([...Object.entries(st.actions ?? {}).slice(-400), [file, peaks.map(t => Math.round((dur - t) * 10) / 10)]]);
  await saveSt(); changed();
}

// ---------- Rocket League : API officielle « Stats API » (but, arrêt, démolition en direct) ----------
let rlAutoTried = false, rlWs = null, rlRetry = null, rlMe = '', rlState = 'off', rlReplay = false, rlLastAuto = 0, rlIni = null;
// Dossier de Rocket League : Windows ne donne pas toujours le chemin du jeu (anti-triche),
// on le cherche aussi dans les installations Epic Games et Steam.
const rlExe = () => Object.entries(st.exes ?? {}).find(([g, e]) => /rocket ?league/i.test(g) && /\.exe$/i.test(e))?.[1] ?? null;
async function rlFindRoot() {
  const has = async dir => (await stat(path.join(dir, 'TAGame', 'Config')).then(s => s.isDirectory(), () => false)) ? dir : null;
  const exe = rlExe(); if (exe) { const r = await has(path.join(path.dirname(exe), '..', '..')); if (r) return r; }
  const manifests = path.join(process.env.ProgramData ?? 'C:\\ProgramData', 'Epic', 'EpicGamesLauncher', 'Data', 'Manifests');
  for (const f of await readdir(manifests).catch(() => [])) {
    if (!f.endsWith('.item')) continue;
    const j = JSON.parse(await readFile(path.join(manifests, f), 'utf8').catch(() => '{}') || '{}');
    if (/rocket ?league/i.test(j.DisplayName ?? '') || j.AppName === 'Sugar') { const r = await has(j.InstallLocation ?? ''); if (r) return r; }
  }
  const steamRoots = [path.join(process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)', 'Steam'), 'C:\\Steam', 'D:\\Steam', 'D:\\SteamLibrary', 'E:\\SteamLibrary'];
  const vdf = await readFile(path.join(steamRoots[0], 'steamapps', 'libraryfolders.vdf'), 'utf8').catch(() => '');
  for (const m2 of vdf.matchAll(/"path"\s+"([^"]+)"/g)) steamRoots.push(m2[1].replace(/\\\\/g, '\\'));
  for (const root of steamRoots) { const r = await has(path.join(root, 'steamapps', 'common', 'rocketleague')); if (r) return r; }
  for (const dir of ['C:\\Program Files\\Epic Games\\rocketleague', 'D:\\Epic Games\\rocketleague', 'D:\\Program Files\\Epic Games\\rocketleague']) { const r = await has(dir); if (r) return r; }
  return null;
}
async function rlIniPaths() {
  const root = await rlFindRoot(); if (!root) return null;
  const dir = path.join(root, 'TAGame', 'Config');
  return { dir, user: path.join(dir, 'TAStatsAPI.ini'), def: path.join(dir, 'DefaultStatsAPI.ini') };
}
async function rlReadIni() {
  const p = await rlIniPaths(); if (!p) { rlIni = 'introuvable'; return null; }
  const file = await stat(p.user).then(() => p.user, () => p.def);
  const text = await readFile(file, 'utf8').catch(() => '');
  const r = enableStatsIni(text); st.rlPort = r.webPort;
  rlIni = r.changed ? 'à activer' : 'active'; return { file, ...r };
}
async function rlEnable(elevate = true) {
  const ini = await rlReadIni();
  if (!ini) return { ok: false, error: 'Lance Rocket League une fois en plein écran pour que Clips trouve le jeu.' };
  if (!ini.changed) return { ok: true, already: true };
  try { await writeFile(ini.file, ini.text); }
  catch (err) {
    if (!elevate) throw err;
    // Dossier du jeu protégé (Program Files) : copie avec l’autorisation Windows.
    const tmp = path.join(app.getPath('temp'), `history-clips-stats-${randomUUID()}.ini`);
    await writeFile(tmp, ini.text);
    const elevate = path.join(process.resourcesPath, 'elevate.exe');
    await new Promise((ok, ko) => spawn(elevate, ['cmd.exe', '/c', 'copy', '/y', tmp, ini.file], { windowsHide: true }).on('close', c => (c === 0 ? ok() : ko(Error('autorisation refusée')))).on('error', ko))
      .finally(() => rm(tmp, { force: true }).catch(() => {}));
  }
  await rlReadIni(); saveSt(); changed();
  return rlIni === 'active' ? { ok: true, restart: true } : { ok: false, error: 'Le fichier du jeu n’a pas pu être modifié.' };
}
ipcMain.handle('rl:enable', () => rlEnable().catch(err => ({ ok: false, error: err.message })));
function rlWatch() {
  clearTimeout(rlRetry);
  // Toujours connecté en jeu : les buts sont au moins marqués sur la barre du lecteur, même sans clip auto.
  const wanted = st.replay && inGame() && /rocket ?league/i.test(fg.game);
  if (!wanted) { const ws = rlWs; rlWs = null; rlState = 'off'; ws?.close(); return; }
  if (rlWs || typeof WebSocket !== 'function') return;
  if (rlIni === null || rlIni === 'introuvable') void rlReadIni().then(() => {
    // Activation automatique (sans fenêtre d’autorisation) ; sinon le bouton de Paramètres › Clips auto le fait.
    if (rlIni !== 'à activer' || rlAutoTried) return;
    rlAutoTried = true;
    rlEnable(false).then(r => { if (r.ok && !r.already) notify('Détection des buts activée', 'Redémarre Rocket League une fois : tes buts seront clippés tout seuls.'); })
      .catch(() => notify('Détection des buts à activer', 'Ouvre Paramètres › Clips auto › « Activer dans Rocket League » (Windows demandera l’autorisation).'));
  }).catch(() => {});
  const ws = new WebSocket(`ws://127.0.0.1:${st.rlPort || 49124}`); rlWs = ws;
  ws.onopen = () => { if (rlWs === ws) { rlState = 'on'; changed(); } };
  ws.onmessage = e => { if (rlWs === ws) onRl(parseRl(String(e.data))); };
  ws.onclose = () => { if (rlWs !== ws) return; rlWs = null; rlState = 'off'; rlRetry = setTimeout(rlWatch, 10_000); };
  ws.onerror = () => { try { ws.close(); } catch { /* fermé */ } };
}
function rlAction(kind, clip) {
  st.markers = [...(st.markers ?? []), Date.now()].slice(-500); saveSt();
  if (!clip || Date.now() - rlLastAuto < 8000 || recState !== 'on') return;
  rlLastAuto = Date.now();
  // Attendre la célébration pour qu’elle soit dans le clip.
  setTimeout(() => { void saveClip(fg.game, null, kind); }, 3000);
}
function onRl(m) {
  if (!m) return;
  const { event, data } = m;
  if (event === 'UpdateState') { const t = data.Game?.Target; if (!rlReplay && data.Game?.bHasTarget && t?.Name) rlMe = t.Name; return; }
  if (['RoundStarted', 'MatchCreated', 'MatchInitialized', 'CountdownBegin'].includes(event)) { rlReplay = false; return; }
  if (event === 'GoalScored') {
    const mine = rlMe && data.Scorer?.Name === rlMe, assist = rlMe && data.Assister?.Name === rlMe;
    rlReplay = true;
    rlAction(mine ? 'but' : assist ? 'passe décisive' : 'but', st.autoGoal && (mine || (assist && st.autoMore)));
    return;
  }
  // Seulement les actions importantes : pas de démolitions ni de simples arrêts.
  if (event === 'StatfeedEvent' && rlMe && data.MainTarget?.Name === rlMe && data.EventName === 'EpicSave') rlAction('arrêt décisif', st.autoMore);
}

// ---------- Mobile : tes clips sur le téléphone (même Wi-Fi), lien secret + QR code ----------
let mobileSrv = null;
const lanIp = () => {
  const all = Object.values(os.networkInterfaces()).flat().filter(i => i && i.family === 'IPv4' && !i.internal && !/^169\.254\./.test(i.address));
  return (all.find(i => /^192\.168\./.test(i.address)) ?? all.find(i => /^(10|172)\./.test(i.address)) ?? all[0])?.address ?? null;
};
const mobileUrl = () => (mobileSrv && lanIp() ? `http://${lanIp()}:${mobileSrv.address().port}/m/${st.mobileKey}/` : null);
async function setMobile(on) {
  if (!on) { stopTunnel(); const s = mobileSrv; mobileSrv = null; s?.close(); return; }
  if (mobileSrv) return;
  if (!st.mobileKey) { st.mobileKey = randomBytes(18).toString('base64url'); saveSt(); }
  const srv = http.createServer((req, res) => { mobileReq(req, res).catch(() => { if (!res.headersSent) res.writeHead(500); res.end(); }); });
  const listen = port => new Promise((ok, ko) => { srv.once('error', ko); srv.listen(port, '0.0.0.0', () => { srv.off('error', ko); ok(); }); });
  await listen(st.mobilePort || 47321).catch(() => listen(0));
  st.mobilePort = srv.address().port; saveSt(); mobileSrv = srv;
  void startTunnel().catch(() => {});
}
const MOBILE_FILES = { 'mobile.js': 'text/javascript; charset=utf-8', 'mobile.css': 'text/css; charset=utf-8', 'icon.png': 'image/png' };
async function mobileReq(req, res) {
  const u = new URL(req.url, 'http://x'), prefix = `/m/${st.mobileKey}/`;
  // L’appli mobile en ligne (https) lit la galerie à travers le tunnel : lien secret, sans cookie, donc CORS ouvert.
  res.setHeader('Access-Control-Allow-Origin', '*');
  const send = (code, type, body = '') => { res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' }); res.end(body); };
  if (req.method === 'OPTIONS') { res.setHeader('Access-Control-Allow-Methods', 'GET, POST, HEAD'); res.setHeader('Access-Control-Allow-Headers', 'Range'); return send(204, 'text/plain'); }
  if (!st.mobileKey || !u.pathname.startsWith(prefix)) return send(404, 'text/plain');
  const rest = decodeURIComponent(u.pathname.slice(prefix.length));
  if (rest === '') return send(200, 'text/html; charset=utf-8', await readFile(path.join(here, 'ui', 'mobile.html')));
  if (MOBILE_FILES[rest]) return send(200, MOBILE_FILES[rest], await readFile(path.join(here, 'ui', rest)));
  if (rest === 'api/list') {
    const clips = (await clipList()).filter(c => !c.pending).map(({ token, game, name, at, size, image, fav, marks, url }) => ({ token, game, name, at, size, image, fav, marks, ext: path.extname(url).slice(1) }));
    const art = Object.fromEntries([...new Set(clips.map(c => c.game))].map(g => [g, st.art2?.[g]?.img ?? null]));
    return send(200, 'application/json', JSON.stringify({ clips, art, theme: st.theme }));
  }
  let m = /^api\/fav\/([a-f0-9]+)$/.exec(rest);
  if (m && req.method === 'POST') {
    const f = fileOf(m[1]); if (!f) return send(404, 'application/json', '{}');
    st.favs = st.favs.includes(f) ? st.favs.filter(x => x !== f) : [...st.favs, f]; saveSt(); changed();
    return send(200, 'application/json', JSON.stringify({ fav: st.favs.includes(f) }));
  }
  m = /^t\/([a-f0-9]+)\.jpg$/.exec(rest);
  if (m) { const f = fileOf(m[1]); const jpg = f && !/\.png$/i.test(f) ? await thumbOf(f) : null; return jpg ? send(200, 'image/jpeg', await readFile(jpg)) : send(404, 'text/plain'); }
  m = /^f\/([a-f0-9]+)\.(mp4|webm|png)$/.exec(rest);
  if (m) {
    const f = fileOf(m[1]); if (!f) return send(404, 'text/plain');
    // Fichier d’origine, sans recompression : même qualité que sur le PC.
    const r = await serveMedia(f, req.headers.range, req.method), headers = Object.fromEntries(r.headers);
    if (u.searchParams.has('dl')) headers['Content-Disposition'] = `attachment; filename*=UTF-8''${encodeURIComponent(path.basename(f))}`;
    res.writeHead(r.status, headers);
    if (!r.body) return res.end();
    const body = Readable.fromWeb(r.body).on('error', () => res.destroy());
    res.on('close', () => body.destroy());
    body.pipe(res);
    return;
  }
  send(404, 'text/plain');
}
// ---------- Accès partout (4G, autre Wi-Fi) : tunnel https Cloudflare, adresse retrouvée par l’appli mobile via le compte ----------
const MOBILE_WEB = 'https://history-clips.vercel.app';
let tunnel = null, tunnelUrl = null, tunnelBeat = null;
let cloudflaredJob = null;
const ensureCloudflared = () => (cloudflaredJob ??= downloadCloudflared().finally(() => { cloudflaredJob = null; }));
async function downloadCloudflared() {
  const f = path.join(app.getPath('userData'), 'cloudflared.exe');
  await rm(`${f}.part`, { force: true }).catch(() => {});
  if (await stat(f).then(s => s.size > 5e6, () => false)) return f;
  const r = await fetch('https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-windows-amd64.exe', { signal: AbortSignal.timeout(180_000) });
  if (!r.ok) throw Error('téléchargement du tunnel impossible');
  await writeFile(`${f}.part`, Buffer.from(await r.arrayBuffer())); await rename(`${f}.part`, f);
  return f;
}
async function registerPc() {
  if (!tunnelUrl || !tokenGet() || !st.mobileKey) return;
  await api('/api/compte/clips/pc', { method: 'POST', body: { url: `${tunnelUrl}/m/${st.mobileKey}/`, nom: os.hostname() } });
}
async function startTunnel() {
  if (tunnel || !mobileSrv || !tokenGet() || process.platform !== 'win32') return;
  const bin = await ensureCloudflared();
  if (tunnel || !mobileSrv) return;
  const p = spawn(bin, ['tunnel', '--no-autoupdate', '--url', `http://127.0.0.1:${mobileSrv.address().port}`], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  tunnel = p;
  const onData = d => { const u = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/.exec(String(d))?.[0]; if (u && tunnel === p && !tunnelUrl) { tunnelUrl = u; void registerPc(); changed(); } };
  p.stdout.on('data', onData); p.stderr.on('data', onData);
  p.on('exit', () => { if (tunnel !== p) return; tunnel = null; tunnelUrl = null; if (st.mobile && !app.quitting) setTimeout(() => void startTunnel().catch(() => {}), 15_000); });
  clearInterval(tunnelBeat); tunnelBeat = setInterval(() => void registerPc(), 10 * 60_000);
}
function stopTunnel() {
  clearInterval(tunnelBeat); const p = tunnel; tunnel = null; tunnelUrl = null; p?.kill();
  if (tokenGet()) void api('/api/compte/clips/pc', { method: 'POST', body: { url: '' } });
}
ipcMain.handle('mobile:get', async () => {
  const url = mobileUrl();
  if (st.mobile) void startTunnel().catch(() => {});
  return { on: Boolean(st.mobile), url, web: MOBILE_WEB, away: tunnelUrl ? 'on' : tokenGet() ? 'starting' : 'login', webQr: await QRCode.toDataURL(MOBILE_WEB, { margin: 1, width: 220 }), qr: url ? await QRCode.toDataURL(url, { margin: 1, width: 220, color: { dark: '#000000', light: '#ffffff' } }) : null, noLan: Boolean(st.mobile && !lanIp()) };
});

// ---------- Revoir en jeu : les 20 dernières secondes dans une petite fenêtre par-dessus le jeu ----------
let replayView = null;
async function toggleReplayView() {
  if (replayView && !replayView.isDestroyed()) return replayView.close();
  const buffer = replayBuffer, v = buffer?.tracks.video.files;
  if (!buffer || recState !== 'on' || !v || v.length < 3) return notify('Revoir indisponible', 'Le replay doit tourner depuis quelques secondes.');
  const dir = path.join(app.getPath('temp'), 'history-clips-revoir'); await mkdir(dir, { recursive: true });
  const id = randomUUID(), raw = path.join(dir, `${id}.webm`), mp4 = path.join(dir, `${id}.mp4`);
  await buffer.snapshot(raw, null, null, v.at(-1).time - 19_000);
  // Remise en MP4 sans réencodage (instantané) ; le WebM du mode compatible se lit tel quel.
  const file = await runFfmpeg(['-y', '-fflags', '+genpts+discardcorrupt', '-i', raw, '-map', '0:v:0', '-an', '-c:v', 'copy', ...(/hevc/.test(nativeCapture ? (st.codec ?? '') : '') ? ['-tag:v', 'hvc1'] : []), '-movflags', '+faststart', mp4]).then(() => mp4, () => raw);
  const { workArea: wa } = gameDisplay();
  const w = Math.round(Math.min(640, wa.width * .34)), h = Math.round(w * 9 / 16) + 28;
  const win2 = new BrowserWindow({ x: wa.x + wa.width - w - 24, y: wa.y + wa.height - h - 24, width: w, height: h, frame: false, resizable: false, movable: false, focusable: false, skipTaskbar: true, alwaysOnTop: true, show: false, backgroundColor: '#000000', webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, autoplayPolicy: 'no-user-gesture-required' } });
  replayView = win2;
  win2.setAlwaysOnTop(true, 'screen-saver'); win2.setIgnoreMouseEvents(true);
  const timer = setTimeout(() => { if (!win2.isDestroyed()) win2.close(); }, 30_000);
  win2.on('closed', () => { clearTimeout(timer); if (replayView === win2) replayView = null; setTimeout(() => { for (const f of [raw, mp4]) rm(f, { force: true }).catch(() => {}); }, 2000); });
  await win2.loadFile(path.join(here, 'ui', 'replay.html'), { query: { src: `clip://f/${tokenOf(file)}${path.extname(file)}`, key: String(st.hotReplay ?? '').replace('CommandOrControl', 'Ctrl') } });
  if (!win2.isDestroyed()) win2.showInactive();
}

// ---------- Enregistrement de session (comme le mode « Record » de Medal) ----------
async function toggleSession() {
  if (recSession) {
    const s = recSession; recSession = null; changed(); updateTray();
    return saveClip(s.game, s);
  }
  if (!st.replay || !recWin || recState !== 'on' || !replayBuffer) {
    const error = 'Le replay doit être actif pour enregistrer : lance un jeu ou active le replay.';
    notify('Enregistrement impossible', error); return { ok: false, error };
  }
  const buffer = replayBuffer;
  await buffer.startSession();
  recSession = { buffer, game: safeName(inGame() ? fg.game : 'Bureau') || 'Session', at: Date.now() };
  notify('⏺ Enregistrement lancé', `Appuie sur ${st.hotRec} pour arrêter et garder la vidéo.`);
  changed(); updateTray(); return { ok: true };
}
ipcMain.handle('clips:session', () => toggleSession().catch(err => ({ ok: false, error: err.message })));

// ---------- Manette PlayStation : bouton au choix (R3 par défaut) = garder un clip (lu seulement quand le replay tourne) ----------
let stopPads = null;
function setPadClip() {
  const want = st.padClip !== false && process.platform === 'win32' && recState === 'on';
  if (want === Boolean(stopPads)) return;
  stopPads?.(); stopPads = null;
  if (want) stopPads = watchPads(() => { if (recState === 'on') void saveClip(); }, { button: st.padButton ?? 'r3' });
}

// ---------- Raccourcis ----------
function updateTray() {
  tray?.setContextMenu(Menu.buildFromTemplate([
    { label: 'Ouvrir Clipz', click: showWindow },
    { label: 'Garder un clip maintenant', click: () => saveClip() },
    { label: recSession ? '⏹ Arrêter l’enregistrement' : '⏺ Enregistrer la session', click: () => toggleSession().catch(() => {}) },
    { label: 'Mettre le replay en pause / reprendre', click: () => { st.replay = !st.replay; saveSt(); setReplay(st.replay).catch(() => {}); } },
    { type: 'separator' },
    { label: 'Quitter', click: () => { app.quitting = true; app.quit(); } },
  ]));
}
function registerHotkeys() {
  globalShortcut.unregisterAll();
  const bad = [];
  for (const [key, fn] of [['hotClip', () => saveClip()], ['hotShot', () => screenshot().catch(() => {})], ['hotMark', () => { st.markers = [...(st.markers ?? []), Date.now()].slice(-500); saveSt(); }], ['hotRec', () => toggleSession().catch(() => {})], ['hotReplay', () => toggleReplayView().catch(() => {})]]) { try { if (!globalShortcut.register(st[key], fn)) bad.push(key); } catch { bad.push(key); } }
  return bad;
}

// ---------- Galerie ----------
const tokens = new Map(); // jeton -> fichier (seuls les fichiers listés peuvent être lus)
const tokenOf = (f) => { const t = createHash('sha1').update(f).digest('hex').slice(0, 24); tokens.set(t, f); return t; };
async function listFiles() {
  const out = [];
  for (const d of await readdir(ROOT(), { withFileTypes: true }).catch(() => [])) {
    if (!d.isDirectory() || d.name.startsWith('.')) continue;
    for (const f of await readdir(path.join(ROOT(), d.name)).catch(() => [])) {
      if (!isMedia(f) || f.startsWith('.')) continue;
      const file = path.join(ROOT(), d.name, f);
      const s = await stat(file).catch(() => null);
      if (s) out.push({ file, dir: d.name, f, s });
    }
  }
  return out;
}
const clipList = async () => [...pendingClips.values(), ...(await listFiles()).map(({ file, dir, f, s }) => {
  const t = tokenOf(file);
  // Marqueurs (touche F7 en jeu : kill, victoire…) tombés dans ce clip : secondes avant la fin du clip
  const marks = (st.markers ?? []).filter((m) => m <= s.mtimeMs && m >= s.mtimeMs - ((st.seconds ?? 30) + 3) * 1000).map((m) => Math.round((s.mtimeMs - m) / 100) / 10);
  for (const x of st.actions?.[file] ?? []) if (marks.every(y => Math.abs(y - x) > 2)) marks.push(x);
  return { marks, token: t, game: dir, name: st.names[file] ?? f.replace(/\.(mp4|webm|png)$/i, ''), file: f, at: s.mtimeMs, size: s.size, image: /\.png$/i.test(f), fav: st.favs.includes(file), url: `clip://f/${t}${path.extname(f)}`, thumb: /\.png$/i.test(f) ? null : `clip://t/${t}.jpg?v=${Math.round(s.mtimeMs)}` };
})].sort((a, b) => b.at - a.at);
ipcMain.handle('clips:list', clipList);
// Espace maximum : les plus vieux clips (hors favoris) partent à la corbeille
async function prune() {
  if (!st.maxGB) return;
  const all = (await listFiles()).sort((a, b) => a.s.mtimeMs - b.s.mtimeMs);
  let total = all.reduce((t, x) => t + x.s.size, 0);
  for (const x of all) {
    if (total <= st.maxGB * 1e9) break;
    if (st.favs.includes(x.file)) continue;
    await shell.trashItem(x.file).catch(() => {}); total -= x.s.size;
  }
  changed();
}
const fileOf = (t) => tokens.get(String(t));
// Miniature d'un clip : faite une seule fois (petit JPG dans .miniatures), une à la fois pour ne pas charger le processeur
const thumbJobs = new Map(); let thumbChain = Promise.resolve();
function thumbOf(f) {
  if (mediaJobs.closing || clipLocks.has(tokenOf(f))) return Promise.resolve(null);
  const jpg = path.join(ROOT(), '.miniatures', `${createHash('sha1').update(f).digest('hex').slice(0, 20)}.jpg`);
  if (!thumbJobs.has(jpg)) {
    const thumbChainForJob = thumbChain;
    const job = mediaJobs.run(() => thumbChainForJob.then(async () => {
      const [a, b] = await Promise.all([stat(jpg).catch(() => null), stat(f).catch(() => null)]);
      if (a && b && a.mtimeMs >= b.mtimeMs) return jpg;
      await mkdir(path.dirname(jpg), { recursive: true });
      await runFfmpeg(['-y', '-ss', '1', '-i', f, '-frames:v', '1', '-vf', 'scale=480:-2', '-q:v', '5', jpg]).catch(() => runFfmpeg(['-y', '-i', f, '-frames:v', '1', '-vf', 'scale=480:-2', '-q:v', '5', jpg]));
      return jpg;
    })).catch(() => null).finally(() => setTimeout(() => thumbJobs.delete(jpg), 60_000));
    thumbChain = job; thumbJobs.set(jpg, job);
  }
  return thumbJobs.get(jpg);
}
ipcMain.handle('clips:open', (_e, t, how) => { const f = fileOf(t); if (!f) return false; if (how === 'folder') shell.showItemInFolder(f); else shell.openPath(f); return true; });
ipcMain.handle('clips:root', () => { mkdir(ROOT(), { recursive: true }).then(() => shell.openPath(ROOT())).catch(() => {}); return true; });
ipcMain.handle('clips:copy', async (_e, t) => { const f = fileOf(t); if (!f || !/\.png$/i.test(f)) return false; clipboard.writeImage(nativeImage.createFromPath(f)); return true; });
ipcMain.handle('clips:fav', (_e, t) => { const f = fileOf(t); if (!f) return false; st.favs = st.favs.includes(f) ? st.favs.filter((x) => x !== f) : [...st.favs, f]; saveSt(); return st.favs.includes(f); });
ipcMain.handle('clips:rename', (_e, t, name) => { const f = fileOf(t); if (!f) return false; const n = String(name ?? '').trim().slice(0, 80); if (n) st.names[f] = n; else delete st.names[f]; saveSt(); return true; });
mediaHandle('clips:delete', async (_e, t) => {
  const f = fileOf(t);
  if (!f) return { ok: false, error: 'Clip introuvable. Actualise la galerie.' };
  await thumbChain.catch(() => {});
  try { await shell.trashItem(f); }
  catch { return { ok: false, error: 'Impossible de déplacer ce clip dans la corbeille. Ferme les lecteurs externes puis réessaie.' }; }
  tokens.delete(String(t)); st.favs = st.favs.filter(x => x !== f); delete st.names[f];
  await saveSt(); changed();
  return { ok: true };
});
// Découpe : nouveau fichier « (coupé) » réencodé en bonne qualité, l'original est gardé
// Découpe réencodée en bonne qualité : en nouveau clip « (coupé) », ou à la place de l'original (qui part à la corbeille)
mediaHandle('clips:trim', async (_e, t, start, end, mode) => {
  const f = fileOf(t);
  if (!f || !Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= start) return { ok: false, error: 'Choisis un début avant la fin.' };
  const base = path.basename(f).replace(/\.(mp4|webm)$/i, '');
  const out = path.join(path.dirname(f), `.${randomUUID()}.mp4`);
  const dest = path.join(path.dirname(f), `${base} (coupé ${randomUUID().slice(0, 6)}).mp4`);
  try {
    await clean(f, out, { start, end });
    if (!(await probe(out)).dur) throw Error('La vidéo produite est vide.');
    await rename(out, dest);
    if (mode === 'replace') {
      await thumbChain.catch(() => {});
      // La copie terminée existe avant de déplacer l’original dans la corbeille.
      try { await shell.trashItem(f); }
      catch (err) { changed(); return { ok: false, error: `La copie découpée est conservée, mais l’original n’a pas pu être supprimé (${err.message}).` }; }
      if (st.names[f]) { st.names[dest] = st.names[f]; delete st.names[f]; }
      if (st.favs.includes(f)) st.favs = [...st.favs.filter(x => x !== f), dest];
      tokens.delete(String(t)); await saveSt();
    }
    changed(); return { ok: true, token: tokenOf(dest) };
  } catch (err) { return { ok: false, error: `Découpe impossible (${err.message}).` }; }
  finally { await rm(out, { force: true }).catch(() => {}); }
});
// Montage : plusieurs clips mis bout à bout en un seul (1080p 60 i/s, son gardé ou silence si le clip n'en a pas)
mediaHandle('clips:montage', async (_e, list) => {
  const files = (Array.isArray(list) ? list : []).map(fileOf).filter((f) => f && !/\.png$/i.test(f)).slice(0, 20);
  if (files.length < 2) return { ok: false, error: 'Choisis au moins 2 clips.' };
  return montageOf(files.map((file) => ({ file })), 'Montage');
});
// Montage des buts tout seul : pour chaque but (ou marqueur F7) d'un clip, les 12 s avant et 3 s après, bout à bout.
mediaHandle('clips:goals', async (_e, list) => {
  const segs = [];
  for (const f of (Array.isArray(list) ? list : []).map(fileOf).filter((f) => f && !/\.png$/i.test(f)).reverse()) {
    const s = await stat(f).catch(() => null); if (!s) continue;
    const { dur } = await probe(f); if (!dur) continue;
    const ends = (st.markers ?? []).filter((m) => m <= s.mtimeMs && m >= s.mtimeMs - (dur + 3) * 1000).map((m) => dur - (s.mtimeMs - m) / 1000).sort((a, b) => a - b);
    for (const t of ends) {
      const start = Math.max(0, t - 12), end = Math.min(dur, t + 3), last = segs.at(-1);
      if (last?.file === f && start <= last.start + last.len) last.len = Math.max(last.len, end - last.start); // deux buts proches : un seul passage
      else if (end - start > 2) segs.push({ file: f, start, len: end - start });
    }
  }
  if (!segs.length) return { ok: false, error: 'Aucun but dans ces clips (les buts Rocket League et la touche marqueur sont repérés tout seuls).' };
  return montageOf(segs.slice(-30), 'Montage des buts');
});
async function montageOf(segs, label) {
  const files = segs.map((s) => s.file);
  const info = await Promise.all(segs.map(async (s) => ({ ...(await probe(s.file)), ...(s.len ? { dur: s.len } : {}) })));
  const parts = files.map((_, i) => `[${i}:v]scale=1920:1080:force_original_aspect_ratio=decrease,pad=1920:1080:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=60,format=yuv420p[v${i}];${info[i].audio ? `[${i}:a]aresample=48000,aformat=channel_layouts=stereo[a${i}]` : `aevalsrc=0|0:d=${info[i].dur || 1}:s=48000[a${i}]`}`);
  const graph = `${parts.join(';')};${files.map((_, i) => `[v${i}][a${i}]`).join('')}concat=n=${files.length}:v=1:a=1[v][a]`;
  const dir = path.join(ROOT(), 'Montages'); await mkdir(dir, { recursive: true });
  const dest = path.join(dir, clipName(label, 'mp4').replace('.mp4', ` ${randomUUID().slice(0, 6)}.mp4`));
  const out = path.join(dir, `.${randomUUID()}.mp4`);
  try { await runFfmpeg(['-y', ...segs.flatMap((s) => [...(s.len ? ['-ss', s.start.toFixed(2), '-t', s.len.toFixed(2)] : []), '-i', s.file]), '-filter_complex', graph, '-map', '[v]', '-map', '[a]', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', out]); await rename(out, dest); changed(); return { ok: true }; }
  catch (err) { return { ok: false, error: `Montage impossible (${err.message}).` }; }
  finally { await rm(out, { force: true }).catch(() => {}); }
}
// Vertical 9:16 (TikTok, Shorts) : « flou » = toute l'image au centre sur un fond flouté, « zoom » = recadré au centre
// GIF du passage choisi (ou des 15 premières secondes).
mediaHandle('clips:gif', async (_e, t, start, end) => {
  const f = fileOf(t); if (!f || /\.png$/i.test(f)) return { ok: false };
  const dest = path.join(path.dirname(f), `${path.basename(f).replace(/\.(mp4|webm)$/i, '')} (gif ${randomUUID().slice(0, 6)}).gif`);
  const out = path.join(path.dirname(f), `.${randomUUID()}.gif`);
  try { await runFfmpeg(gifArgs(f, out, { start: Number(start) || 0, end: Number.isFinite(end) ? end : null })); await rename(out, dest); changed(); shell.showItemInFolder(dest); return { ok: true }; }
  catch (err) { return { ok: false, error: `GIF impossible (${err.message}).` }; }
  finally { await rm(out, { force: true }).catch(() => {}); }
});
// Version légère pour Discord : moins de 10 Mo, envoyable partout sans Nitro.
mediaHandle('clips:compress', async (_e, t) => {
  const f = fileOf(t); if (!f || /\.png$/i.test(f)) return { ok: false };
  const dest = path.join(path.dirname(f), `${path.basename(f).replace(/\.(mp4|webm)$/i, '')} (discord 10 Mo ${randomUUID().slice(0, 6)}).mp4`);
  const out = path.join(path.dirname(f), `.${randomUUID()}.mp4`);
  try {
    const { dur } = await probe(f); if (!dur) throw Error('durée illisible');
    for (const factor of [1, 0.85, 0.7]) {
      await runFfmpeg(compressArgs(f, out, { dur, factor }));
      if ((await stat(out)).size <= 10 * 1024 * 1024) break;
    }
    if ((await stat(out)).size > 10 * 1024 * 1024) throw Error('clip trop long pour 10 Mo, coupe-le d’abord');
    await rename(out, dest); changed(); shell.showItemInFolder(dest);
    return { ok: true, mb: Math.round((await stat(dest)).size / 104857.6) / 10 };
  } catch (err) { return { ok: false, error: `Compression impossible (${err.message}).` }; }
  finally { await rm(out, { force: true }).catch(() => {}); }
});
mediaHandle('clips:vertical', async (_e, t, mode) => {
  const f = fileOf(t); if (!f) return { ok: false };
  const vf = mode === 'zoom' ? 'scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,setsar=1'
    : 'split[a][b];[a]scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,boxblur=24:2[bg];[b]scale=1080:-2[fg];[bg][fg]overlay=(W-w)/2:(H-h)/2,setsar=1';
  // Un fichier par mode (avant : les deux écrivaient le même « (vertical) », l'un écrasait l'autre)
  const dest = path.join(path.dirname(f), `${path.basename(f).replace(/\.(mp4|webm)$/i, '')} (vertical ${mode === 'zoom' ? 'zoom' : 'flou'} ${randomUUID().slice(0, 6)}).mp4`);
  const out = path.join(path.dirname(f), `.${randomUUID()}.mp4`);
  const run = (enc) => runFfmpeg(['-y', '-fflags', '+genpts+discardcorrupt', '-i', f, '-filter_complex', `[0:v]${vf}[v]`, '-map', '[v]', '-map', '0:a?', ...encArgs(enc), '-fps_mode', 'vfr', '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', out]);
  try { await run(await bestEncoder()).catch(() => run('libx264')); await rename(out, dest); changed(); shell.showItemInFolder(dest); return { ok: true }; }
  catch (err) { return { ok: false, error: `Export vertical impossible (${err.message}).` }; }
  finally { await rm(out, { force: true }).catch(() => {}); }
});
// Lien de partage web : le clip (allégé) est mis en ligne 7 jours, lien copié
async function makeLink(f) {
  if (!tokenGet()) return { ok: false, error: 'Connecte ton compte History pour créer un lien.' };
  const ext = /\.png$/i.test(f) ? 'png' : 'mp4';
  const q = new URLSearchParams({ type: ext, nom: path.basename(f).slice(0, 80), jeu: path.basename(path.dirname(f)).slice(0, 80) });
  const r = await api(`/api/compte/clip/lien?${q}`, { method: 'POST', raw: await readFile(f) });
  return r.url ? { ok: true, url: r.url } : { ok: false, error: r.error ?? 'Lien impossible.' };
}
mediaHandle('clips:link', async (_e, t) => { const f = fileOf(t); if (!f) return { ok: false }; const r = await makeLink(f); if (r.ok) clipboard.writeText(r.url); return r; });
// Partage direct à un ami History (message avec le lien et son aperçu)
mediaHandle('clips:toFriend', async (_e, t, to) => {
  const f = fileOf(t); if (!f) return { ok: false };
  const l = await makeLink(f); if (!l.ok) return l;
  const r = await api('/api/compte/messages', { method: 'POST', body: { to: String(to ?? '').slice(0, 64), text: `🎬 ${path.basename(path.dirname(f))} : ${l.url}` } });
  return r?.error ? { ok: false, error: r.error } : { ok: true };
});
ipcMain.handle('clips:stats', async () => (tokenGet() ? api('/api/compte/clip/vues') : { error: 'Connecte ton compte History.' }));
// Clip à deux points de vue : deux clips côte à côte (même durée que le plus court), son du premier
mediaHandle('clips:duo', async (_e, a, b) => {
  const files = [fileOf(a), fileOf(b)];
  if (files.some((f) => !f || /\.png$/i.test(f))) return { ok: false, error: 'Choisis 2 clips vidéo.' };
  const dir = path.join(ROOT(), 'Montages'); await mkdir(dir, { recursive: true });
  const dest = path.join(dir, clipName('Côte à côte', 'mp4').replace('.mp4', ` ${randomUUID().slice(0, 6)}.mp4`));
  const graph = '[0:v]scale=-2:720,setsar=1,fps=60[a];[1:v]scale=-2:720,setsar=1,fps=60[b];[a][b]hstack=inputs=2:shortest=1[v]';
  try { await runFfmpeg(['-y', '-i', files[0], '-i', files[1], '-filter_complex', graph, '-map', '[v]', '-map', '0:a?', '-shortest', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '21', '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', dest]); changed(); return { ok: true }; }
  catch (err) { await rm(dest, { force: true }).catch(() => {}); return { ok: false, error: `Fusion impossible (${err.message}).` }; }
});
mediaHandle('clips:export', async (_e, t) => {
  const f = fileOf(t);
  if (!f) return { ok: false };
  const r = await dialog.showSaveDialog(win, { defaultPath: path.join(app.getPath('desktop'), path.basename(f).replace(/\.webm$/i, '.mp4')), filters: [{ name: 'Vidéo MP4', extensions: ['mp4'] }] });
  if (r.canceled || !r.filePath) return { ok: false, cancelled: true };
  if (path.resolve(r.filePath).toLowerCase() === path.resolve(f).toLowerCase()) return { ok: false, error: 'Choisis un autre nom pour conserver le clip original.' };
  try { await toMp4(f, r.filePath); shell.showItemInFolder(r.filePath); return { ok: true }; } catch (err) { return { ok: false, error: err.message }; }
});
ipcMain.handle('clips:save', () => saveClip(inGame() ? fg.game : 'Bureau'));

// Images des jeux : bannière Steam (recherche par nom) + icône du .exe
let genericExeIcon;
let steamRoots;
const artPending = new Map();
async function cachedArt(name, exe, remote) {
  const key = createHash('sha256').update(name).digest('hex');
  const dir = path.join(app.getPath('userData'), 'game-art');
  const dest = path.join(dir, `${key}.jpg`);
  const saved = await readFile(dest).catch(() => null);
  if (saved) return `data:image/jpeg;base64,${saved.toString('base64')}`;
  steamRoots ??= (async () => {
    const reg = process.platform === 'win32' ? await promisify(execFile)('reg.exe', ['query', 'HKCU\\Software\\Valve\\Steam', '/v', 'SteamPath'], { windowsHide: true, timeout: 3000 }).then(r => /SteamPath\s+REG_SZ\s+([^\r\n]+)/i.exec(r.stdout)?.[1]?.trim()).catch(() => null) : null;
    return [reg, path.join(process.env['ProgramFiles(x86)'] || 'C:/Program Files (x86)', 'Steam')].filter(Boolean);
  })();
  const pulse = await pulseArt(name).catch(() => ({}));
  const file = await localGameArt(await steamRoots, name, exe) ?? pulse.file;
  let bytes = file ? await readFile(file).catch(() => null) : null;
  remote ??= pulse.url;
  if (!bytes && remote) {
    const r = await fetch(remote, { signal: AbortSignal.timeout(8000) });
    if (!r.ok || !r.headers.get('content-type')?.startsWith('image/')) return null;
    const chunks = []; let size = 0;
    for await (const chunk of r.body) { size += chunk.length; if (size > 8 * 1024 * 1024) throw Error('Image trop grande'); chunks.push(chunk); }
    bytes = Buffer.concat(chunks);
  }
  if (!bytes) return null;
  const image = nativeImage.createFromBuffer(bytes); if (image.isEmpty()) return null;
  const size = image.getSize();
  const scale = Math.min(1, 960 / size.width, 540 / size.height);
  const jpg = image.resize({ width: Math.max(1, Math.round(size.width * scale)), height: Math.max(1, Math.round(size.height * scale)), quality: 'good' }).toJPEG(82);
  await mkdir(dir, { recursive: true }); await writeFile(dest, jpg);
  // Maximum 128 fonds conservés ; les plus anciens sont renouvelés à la demande.
  const files = (await readdir(dir)).filter(f => /^[a-f0-9]{64}\.jpg$/.test(f));
  if (files.length > 128) {
    const dated = await Promise.all(files.map(async f => ({ f, at: (await stat(path.join(dir, f))).mtimeMs })));
    for (const old of dated.sort((a,b) => a.at-b.at).slice(0, files.length-128)) await rm(path.join(dir, old.f), { force: true });
  }
  return `data:image/jpeg;base64,${jpg.toString('base64')}`;
}
ipcMain.handle('games:art', async (_e, names) => {
  const out = {};
  for (const name of (Array.isArray(names) ? names : []).slice(0, 40).map(String)) {
    if (!artTerm(name) || /roblox/i.test(name)) { out[name] = {}; continue; }
    let a = st.art2[name];
    if (!artPending.has(name)) artPending.set(name, cachedArt(name, st.exes[name], null).catch(() => null));
    let background = await artPending.get(name);
    if (!background && (!a || Date.now() - (a.at ?? 0) > (a.img ? 30 : 7) * 86_400_000)) {
      a = { at: Date.now() };
      try {
        const r = await (await fetch(`https://store.steampowered.com/api/storesearch/?term=${encodeURIComponent(artTerm(name))}&l=french&cc=FR`, { signal: AbortSignal.timeout(8000) })).json();
        // Seulement si Steam trouve vraiment CE jeu (sinon « Bureau » ou « Chrome » donnaient un jeu au hasard)
        const id = artTerm(name) ? r?.items?.find((x) => artMatch(artTerm(name), x.name))?.id : null;
        const classic = (f) => `https://cdn.cloudflare.steamstatic.com/steam/apps/${id}/${f}`;
        if (id) Object.assign(a, { img: classic('header.jpg'), logo: classic('logo.png'), hero: classic('library_hero.jpg') });
        // Adresses exactes des images (les jeux récents n'ont plus les anciennes), comme le launcher
        const input = { ids: [{ appid: Number(id) }], context: { language: 'french', country_code: 'FR' }, data_request: { include_assets: true } };
        const as = id && (await (await fetch(`https://api.steampowered.com/IStoreBrowseService/GetItems/v1/?input_json=${encodeURIComponent(JSON.stringify(input))}`, { signal: AbortSignal.timeout(8000) })).json())?.response?.store_items?.[0]?.assets;
        if (as?.asset_url_format) {
          const u = (f) => (f ? `https://shared.akamai.steamstatic.com/store_item_assets/${as.asset_url_format.replace('${FILENAME}', f)}` : null);
          const logoKey = Object.keys(as).find((k) => /logo/i.test(k) && typeof as[k] === 'string');
          Object.assign(a, { img: u(as.header ?? as.main_capsule) ?? a.img, hero: u(as.library_hero ?? as.library_hero_2x) ?? a.hero, logo: logoKey ? u(as[logoKey]) : a.logo });
        }
      } catch { /* hors ligne */ }
      st.art2[name] = a; saveSt();
    }
    let icon = null;
    // Une ancienne installation peut laisser un chemin périmé : Windows renvoie alors son icône générique.
    if (st.exes[name] && (await stat(st.exes[name]).catch(() => null))?.isFile()) {
      genericExeIcon ??= app.getFileIcon(path.join(app.getPath('temp'), 'history-missing-icon.exe'), { size: 'large' }).then(i => i.toDataURL()).catch(() => null);
      icon = await app.getFileIcon(st.exes[name], { size: 'large' }).then(i => i.isEmpty() ? null : i.toDataURL()).catch(() => null);
      if (icon === await genericExeIcon) icon = null;
    }
    if (!background && a?.img) {
      const remoteKey = `${name}:remote`;
      if (!artPending.has(remoteKey)) artPending.set(remoteKey, cachedArt(name, st.exes[name], a.img).catch(() => null));
      background = await artPending.get(remoteKey);
    }
    out[name] = { img: background, hero: background, icon };
    if (artPending.size > 160) artPending.delete(artPending.keys().next().value);
  }
  return out;
});

// ---------- Compte History (le même que le launcher) ----------
async function api(p, { method = 'GET', body = null, raw = null, token = tokenGet() } = {}) {
  try {
    const res = await fetch(`${API}${p}`, { method, headers: { 'X-History-Clips-Version': app.getVersion(), ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(raw ? { 'Content-Type': 'application/octet-stream' } : body ? { 'Content-Type': 'application/json' } : {}) }, body: raw ?? (body ? JSON.stringify(body) : undefined), signal: AbortSignal.timeout(raw ? 300_000 : 20_000) });
    return { status: res.status, ...(await res.json().catch(() => ({}))) };
  } catch { return { status: 0, error: 'Serveur injoignable, vérifie ta connexion.' }; }
}
const device = () => { st.deviceId ??= randomUUID(); return st.deviceId; };
function loggedIn(r) {
  if (!r.token) return { ok: false, error: r.error ?? 'Connexion impossible.' };
  st.compte = r.compte ?? null; st.skip = false; tokenSet(r.token); send('account:changed');
  if (st.mobile) setTimeout(() => void startTunnel().catch(() => {}), 500);
  return { ok: true, compte: st.compte };
}
// Avis sur l'appli (note, commentaire, capture facultative) : affichés dans le bandeau des avis du site
ipcMain.handle('support:list', () => tokenGet() ? api('/api/compte/support') : { error: 'Connecte-toi à ton compte History dans Paramètres → Compte.' });
ipcMain.handle('support:send', (_e, body) => {
  if (!tokenGet()) return { error: 'Connecte-toi à ton compte History dans Paramètres → Compte.' };
  if (JSON.stringify(body ?? {}).length > 1900000) return { error: 'Capture trop volumineuse.' };
  return api('/api/compte/support', { method: 'POST', body: { ...body, app: 'clips' } });
});
ipcMain.handle('review:send', async (_e, stars, comment, img) => {
  if (!tokenGet()) return { error: 'Connecte-toi à ton compte History (Paramètres › Compte) pour donner ton avis.' };
  const pic = /^data:image\/(png|jpeg|webp);base64,/.test(String(img ?? '')) && String(img).length < 1_900_000 ? img : null;
  return api('/api/avis?app=clips', { method: 'POST', body: { stars: Number(stars), comment: String(comment ?? '').slice(0, 500), img: pic } });
});
ipcMain.handle('account:get', async () => {
  if (!tokenGet()) return { compte: null, skipped: Boolean(st.skip) };
  const r = await api('/api/compte/moi');
  if (r.status === 401) { tokenSet(null); return { compte: null }; }
  if (r.compte) { st.compte = r.compte; saveSt(); }
  return { compte: r.compte ?? st.compte ?? null, offline: r.status === 0 };
});
for (const kind of ['inscription', 'connexion']) {
  ipcMain.handle(`account:${kind}`, async (_e, b) => {
    const r = await api(`/api/compte/${kind}`, { method: 'POST', token: null, body: { pseudo: String(b?.pseudo ?? '').slice(0, 40), email: String(b?.email ?? '').slice(0, 254), motDePasse: String(b?.motDePasse ?? '').slice(0, 128), appareil: device() } });
    if (r.need2fa) return { ok: false, need2fa: true, ticket: r.ticket };
    return loggedIn(r);
  });
}
ipcMain.handle('account:2fa', async (_e, ticket, code) => loggedIn(await api('/api/compte/connexion/2fa', { method: 'POST', token: null, body: { ticket: String(ticket ?? '').slice(0, 64), code: String(code ?? '').replace(/[^\w-]/g, '').slice(0, 20) } })));
ipcMain.handle('account:forgot', (_e, email) => api('/api/compte/mdp/oubli', { method: 'POST', token: null, body: { email: String(email ?? '').slice(0, 254) } }));
ipcMain.handle('account:logout', () => { tokenSet(null); st.compte = null; saveSt(); send('account:changed'); return true; });
ipcMain.handle('account:skip', () => { st.skip = true; saveSt(); return true; });
ipcMain.handle('account:friends', async () => ((await api('/api/compte/amis')).amis ?? []).map((a) => ({ id: a.id, pseudo: a.pseudo })));
// Connexion par code (autre PC) ou en un clic avec History Launcher (il valide le code tout seul)
let pairTicket = null;
ipcMain.handle('account:pairStart', async () => { const r = await api('/api/compte/lien/demande', { method: 'POST', token: null, body: { appareil: device(), nom: 'History Clips' } }); pairTicket = r.ticket ?? null; return r; });
ipcMain.handle('account:pairPoll', async () => {
  if (!pairTicket) return { error: 'Aucune demande en cours.' };
  const r = await api(`/api/compte/lien/attente?ticket=${encodeURIComponent(pairTicket)}`, { token: null });
  if (r.token) { pairTicket = null; return loggedIn(r); }
  return r;
});
// Connexion automatique avec History Launcher : on demande un code, on le note dans un fichier local
// (preuve pour le launcher que c'est bien History Clips sur ce PC, un site ne peut pas l'écrire), puis le launcher le valide seul.
const LINK_FILE = () => path.join(app.getPath('userData'), 'lien-launcher.json');
let linking = null;
async function autoLink() {
  if (tokenGet()) return { ok: true, already: true };
  if (!app.getApplicationNameForProtocol('history://')) return { ok: false, noLauncher: true };
  if (linking) return linking;
  linking = (async () => {
    const r = await api('/api/compte/lien/demande', { method: 'POST', token: null, body: { appareil: device(), nom: 'History Clips' } });
    if (!r.code) return { ok: false, error: r.error ?? 'Serveur injoignable.' };
    await writeFile(LINK_FILE(), JSON.stringify({ code: r.code, at: Date.now() }));
    await shell.openExternal(`history://clips/${r.code}`);
    for (let i = 0; i < 40 && !tokenGet(); i++) {
      await new Promise((ok) => setTimeout(ok, 3000));
      const p = await api(`/api/compte/lien/attente?ticket=${encodeURIComponent(r.ticket)}`, { token: null });
      if (p.token) { loggedIn(p); notify('🔗 Connecté avec History Launcher', `Compte ${p.compte?.pseudo ?? 'History'} relié à Clipz.`); break; }
      if (p.status === 410) break;
    }
    await rm(LINK_FILE(), { force: true }).catch(() => {});
    return { ok: Boolean(tokenGet()), code: r.code };
  })().finally(() => { linking = null; });
  return linking;
}
ipcMain.handle('account:launcher', () => autoLink());
ipcMain.handle('account:servers', async () => (await api('/api/compte/discord/serveurs')).serveurs ?? []);
mediaHandle('clips:discord', async (_e, t, to, guild) => {
  const f = fileOf(t);
  if (!f) return { ok: false };
  if (!tokenGet()) return { ok: false, error: 'Connecte ton compte History pour envoyer sur Discord.' };
  let file = f; let tmp = null;
  if (/\.webm$/i.test(f)) { tmp = path.join(os.tmpdir(), `hc-${Date.now()}.mp4`); await toMp4(f, tmp).catch(() => {}); file = tmp; }
  const s = await stat(file).catch(() => null);
  if (!s || s.size > 60 * 1024 * 1024) return { ok: false, error: 'Clip trop gros (60 Mo maximum) : coupe-le d’abord.' };
  const ext = path.extname(file).slice(1).toLowerCase();
  const q = new URLSearchParams({ type: ext, jeu: path.basename(path.dirname(f)).slice(0, 80), duree: String(st.seconds), source: 'clips', ...(to ? { a: String(to) } : {}), ...(/^\d{15,25}$/.test(String(guild ?? '')) ? { serveur: String(guild) } : {}) });
  const r = await api(`/api/compte/discord/clip?${q}`, { method: 'POST', raw: await readFile(file) });
  if (tmp) rm(tmp, { force: true }).catch(() => {});
  return r.ok ? { ok: true } : { ok: false, error: r.error ?? 'Envoi impossible.' };
});

// ---------- Réglages ----------
ipcMain.handle('settings:get', () => ({ ...st, noAudio: Boolean(st.noAudio), noMic: Boolean(st.noMic), token: undefined, art: undefined, art2: undefined, exes: undefined, names: undefined, favs: undefined, rec: recState, session: recSession?.at ?? null, rl: { state: rlState, me: rlMe || null, ini: rlIni }, actions: undefined, captureBackend, captureStats, nativeFailure, inGame: inGame() ? fg.game : null, dir: ROOT(), version: app.getVersion() }));
ipcMain.handle('settings:set', (_e, p) => {
  let replayChanged = false; let restart = false;
  if ('replay' in p) { st.replay = Boolean(p.replay); replayChanged = true; }
  if ([15, 30, 60, 120].includes(Number(p.seconds))) { st.seconds = Number(p.seconds); restart = true; }
  if ('height' in p && [0, 720, 1080, 1440].includes(Number(p.height))) { st.height = Number(p.height); restart = true; }
  if ([30, 60, 120].includes(Number(p.fps))) { st.fps = Number(p.fps); restart = true; }
  if (['standard', 'high', 'ultra'].includes(p.quality)) { st.quality = p.quality; restart = true; }
  if (['h264', 'hevc'].includes(p.codec)) { st.codec = p.codec; restart = true; }
  if (['screen', 'game'].includes(p.source)) { st.source = p.source; restart = true; }
  if ([0, 10, 20, 50, 100].includes(Number(p.maxGB))) { st.maxGB = Number(p.maxGB); prune().catch(() => {}); }
  if (['jaune', 'bleu', 'rouge', 'violet', 'vert', 'rose'].includes(p.theme)) st.theme = p.theme;
  for (const k of ['audio', 'mic', 'onlyGame', 'gamePriority', 'sound']) if (k in p) { st[k] = Boolean(p[k]); if (k !== 'sound') restart = true; }
  if ('micId' in p && typeof p.micId === 'string' && p.micId.length < 300) { st.micId = p.micId; restart = true; }
  for (const k of ['autoGoal', 'autoMore', 'autoPeaks', 'micClean']) if (k in p) st[k] = Boolean(p[k]);
  if ('padClip' in p || 'padButton' in p) {
    if ('padClip' in p) st.padClip = Boolean(p.padClip);
    if (['r3', 'l3', 'share', 'options', 'ps', 'touchpad'].includes(p.padButton)) st.padButton = p.padButton;
    stopPads?.(); stopPads = null; setPadClip();
  }
  if ('mobile' in p) { st.mobile = Boolean(p.mobile); void setMobile(st.mobile).catch(() => {}); }
  if (p.mobileReset) { st.mobileKey = randomBytes(18).toString('base64url'); void registerPc(); }
  if ('micVol' in p) st.micVol = Math.max(0, Math.min(200, Math.round(Number(p.micVol) || 0)));
  if ('gameVol' in p) st.gameVol = Math.max(0, Math.min(200, Math.round(Number(p.gameVol) || 0)));
  if ('autostart' in p) { st.autostart = Boolean(p.autostart); if (app.isPackaged) app.setLoginItemSettings({ openAtLogin: st.autostart, args: ['--demarrage'] }); }
  for (const k of ['hotClip', 'hotShot', 'hotMark', 'hotRec', 'hotReplay']) {
    if (!(k in p)) continue;
    if (!validAccel(p[k])) return { ok: false, error: 'Combinaison non valable (une lettre seule bloquerait ton clavier : ajoute Ctrl, Alt ou Maj).' };
    const old = st[k]; st[k] = p[k];
    if (registerHotkeys().includes(k)) { st[k] = old; registerHotkeys(); return { ok: false, error: 'Cette touche est déjà prise par une autre appli.' }; }
  }
  saveSt();
  if (replayChanged || restart) { nativeFailed = false; captureRecovery.reset(); }
  if (replayChanged) setReplay(st.replay).catch(() => {}); else if (restart) restartReplay();
  rlWatch();
  return { ok: true };
});
ipcMain.handle('settings:folder', async () => {
  const r = await dialog.showOpenDialog(win, { properties: ['openDirectory', 'createDirectory'] });
  if (r.canceled || !r.filePaths[0]) return null;
  st.dir = r.filePaths[0]; saveSt(); return st.dir;
});
ipcMain.handle('app:site', () => shell.openExternal(SITE));
// Bouton Discord : invitation vers le serveur History Clips (créée par le bot)
ipcMain.handle('app:discord', async () => { const r = await api('/api/discord/invite?app=clips', { token: null }); await shell.openExternal(r.url ?? SITE); return Boolean(r.url); });
// Lien bleu History Launcher : ouvre le launcher s'il est installé, sinon sa page de téléchargement
ipcMain.handle('app:launcher', async () => { const has = Boolean(app.getApplicationNameForProtocol('history://')); await shell.openExternal(has ? 'history://ouvrir' : 'https://zyko144.github.io/vercel-ia-/'); return has; });

// ---------- Mises à jour (comme le launcher : « Mettre à jour maintenant ? », sinon installée à la fermeture) ----------
const updater = updaterMod.autoUpdater;
const updates = createUpdateController(updater, {
  changed: (state) => {
    send('update:state', state);
    if (state.state === 'error' && mediaJobs.closing) {
      mediaJobs.reopen(); app.quitting = false; startFgWatch();
      if (st.replay) void setReplay(true).catch(() => {});
    }
  },
  prepare: async () => {
    await mediaJobs.drain();
    clearTimeout(restarting); clearTimeout(noGameTimer);
    await setReplay(false, true);
    if (fgProc) {
      const proc = fgProc;
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Le veilleur de jeu ne se ferme pas. Ferme Clips puis relance la mise à jour.')), 5000);
        proc.once('close', () => { clearTimeout(timer); resolve(); });
        proc.kill();
      });
    }
    await new Promise(resolve => setTimeout(resolve, 600));
    await saveSt();
  },
  available: (i) => {
    if ((!win || win.isDestroyed() || !win.isVisible()) && Notification.isSupported()) {
      const n = new Notification({ title: `Clipz ${i.version} est disponible`, body: 'Clique pour télécharger et installer la mise à jour.', icon: ICON });
      n.on('click', () => { showWindow(); setTimeout(() => send('update:state', updates.get()), 1500); }); n.show();
    }
    setTimeout(() => { if (updates.get().state === 'available') void updates.download(); }, 10 * 60_000);
  },
});
function startUpdater() {
  if (!app.isPackaged) return;
  updater.logger = { info: () => {}, warn: () => {}, debug: () => {}, error: (e) => { st.updError = String(e?.message ?? e).slice(0, 200); } };
  setTimeout(() => updates.check(), 8000); setInterval(() => updates.check(), 30 * 60_000);
}
ipcMain.handle('update:get', () => ({ ...updates.get(), current: app.getVersion(), packaged: app.isPackaged }));
ipcMain.handle('update:check', () => { if (!app.isPackaged) return { dev: true }; void updates.check(); return true; });
ipcMain.handle('update:later', () => { if (!app.isPackaged) return { dev: true }; void updates.download(); return true; });
ipcMain.handle('update:now', () => { if (!app.isPackaged) return { dev: true }; void updates.download(true); return true; });

// ---------- Liens history-clips:// (ouvert par History Launcher) ----------
function handleLink(argv) {
  const url = (argv ?? []).find((a) => /^history-clips:\/\//i.test(String(a)));
  if (!url) return;
  // Ouvert par le launcher pour se connecter : fait en fond, sans montrer la fenêtre si c'est déjà bon
  if (/lier/i.test(url)) { if (!tokenGet()) autoLink().catch(() => {}); return; }
  showWindow();
}

// ---------- Démarrage ----------
app.on('second-instance', (_e, argv) => { showWindow(); handleLink(argv); });
app.on('window-all-closed', (e) => e.preventDefault?.());
app.on('before-quit', (e) => {
  if (app.isPackaged && updates.canInstall() && !['installing', 'error'].includes(updates.get().state)) {
    e.preventDefault(); void updates.install(); return;
  }
  app.quitting = true; fgProc?.kill();
});
app.on('will-quit', () => { stopPads?.(); tunnel?.kill(); captureRecovery.stop(); globalShortcut.unregisterAll(); });
app.whenReady().then(async () => {
  try { st = { ...DEFAULTS, ...JSON.parse(await readFile(SET_FILE(), 'utf8')) }; } catch { /* premier lancement */ }
  // 0.10 : passage unique au mode Ultra (qualité constante type Medal).
  if (!st.q10) { if (st.quality === 'high') st.quality = 'ultra'; st.q10 = true; saveSt(); }
  // 0.14.2 : nouveau pipeline AMD (conversion NV12 sur le GPU) à réessayer même si l’ancien était retenu.
  // 0.14.4 : plus de clips automatiques aux buts (demande), les buts restent marqués sur la barre du lecteur.
  if (!st.noAutoClip) { st.autoGoal = false; st.autoMore = false; st.noAutoClip = true; saveSt(); }
  if (!st.cap2) { delete st.captureMode; st.cap2 = true; saveSt(); }
  await cleanupStale();
  if (st.mobile) void setMobile(true).catch(() => {});
  session.defaultSession.setPermissionRequestHandler((wc, perm, cb, details) => cb((perm === 'media' && wc === recWin?.webContents) || (perm === 'media' && wc === win?.webContents && !details?.mediaTypes?.includes('video')) || (perm === 'fullscreen' && wc === win?.webContents) || (perm === 'clipboard-sanitized-write' && wc === win?.webContents)));
  // Capture pour l'enregistreur : la source choisie (écran ou fenêtre du jeu), avec le son du PC en « loopback »
  session.defaultSession.setDisplayMediaRequestHandler(async (req, cb) => {
    if (req.frame !== recWin?.webContents.mainFrame) return cb({});
    const all = await desktopCapturer.getSources({ types: ['screen', 'window'], thumbnailSize: { width: 0, height: 0 } }).catch(() => []);
    const src = all.find((s) => s.id === recSource) ?? all.find((s) => s.id.startsWith('screen:'));
    cb(src ? { video: src, ...(st.audio && process.platform === 'win32' ? { audio: 'loopback' } : {}) } : {});
  });
  protocol.handle('clip', async (req) => {
    const u = new URL(req.url);
    const f = fileOf(u.pathname.replace(/^\//, '').replace(/\.\w+$/, ''));
    if (!f) return new Response('introuvable', { status: 404 });
    if (u.hostname === 't') { const jpg = await thumbOf(f); return jpg ? net.fetch(pathToFileURL(jpg).toString()) : new Response('', { status: 404 }); }
    return serveMedia(f, req.headers.get('range'), req.method);
  });
  if (app.isPackaged) { app.setLoginItemSettings({ openAtLogin: st.autostart, args: ['--demarrage'] }); app.setAsDefaultProtocolClient('history-clips'); }
  tray = new Tray(nativeImage.createFromPath(ICON).resize({ width: 16, height: 16 }));
  updateTray();
  tray.on('click', showWindow);
  registerHotkeys();
  startFgWatch();
  if (st.replay) setReplay(true).catch(() => {});
  if (!process.argv.includes('--demarrage')) createWindow();
  handleLink(process.argv);
  startUpdater();
  // Pas encore connecté et History Launcher installé : on se relie à son compte tout seul
  setTimeout(() => autoLink().catch(() => {}), 4000);
});
