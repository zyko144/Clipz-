// Fonctions pures de History Clips (testées dans test/test-clips.mjs).
import path from 'node:path';

/** Nom de dossier Windows valide (caractères interdits retirés). */
export function safeName(name) {
  const s = String(name ?? '').replace(/[<>:"/\\|?*\u0000-\u001f]/g, '').replace(/[. ]+$/, '').trim().slice(0, 80);
  return /^(con|prn|aux|nul|com\d|lpt\d)$/i.test(s) ? `${s}_` : s;
}
/** « Rocket League 2026-09-28 21-14-03.mp4 » */
export function clipName(game, ext, d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${safeName(game) || 'Clip'} ${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}-${p(d.getMinutes())}-${p(d.getSeconds())}.${ext}`;
}
export const isMedia = (f) => /\.(mp4|webm|png)$/i.test(f);

/** Nom lisible du jeu au premier plan : description du programme, sinon titre de la fenêtre, sinon nom du processus. */
export function gameLabel({ desc = '', title = '', proc = '' } = {}) {
  const bad = /^(explorer|history clips|electron|desktop|program manager)$/i;
  for (const v of [desc, title, proc]) { const s = String(v ?? '').trim(); if (s && !bad.test(s) && s.length <= 60) return s; }
  return 'Bureau';
}

/** Arguments ffmpeg : remise en MP4 (durée et avance rapide corrects), avec ou sans découpe. */
/** Réglages d'encodage H.264 : carte graphique (NVIDIA, Intel, AMD) si elle est là, sinon processeur. Toujours lisible partout. */
export function encArgs(enc = 'libx264') {
  if (enc === 'h264_nvenc') return ['-c:v', 'h264_nvenc', '-preset', 'p4', '-rc', 'vbr', '-cq', '19', '-b:v', '0', '-pix_fmt', 'yuv420p'];
  if (enc === 'h264_qsv') return ['-c:v', 'h264_qsv', '-global_quality', '20'];
  if (enc === 'h264_amf') return ['-c:v', 'h264_amf', '-quality', 'balanced', '-rc', 'cqp', '-qp_i', '18', '-qp_p', '20', '-pix_fmt', 'yuv420p'];
  return ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-pix_fmt', 'yuv420p'];
}
/** Arguments ffmpeg : remise en MP4 (durée et avance rapide corrects), avec ou sans découpe. */
export function ffmpegArgs(src, out, { start = null, end = null, reencode = false, fixup = false, enc = 'libx264', gameVolume = 1 } = {}) {
  // fixup : replay recollé (en-tête + dernières secondes) → début abîmé ignoré, horodatage propre
  const a = fixup ? ['-y', '-fflags', '+genpts+discardcorrupt', '-err_detect', 'ignore_err'] : ['-y'];
  if (start != null) a.push('-ss', String(Math.max(0, start)));
  a.push('-i', src);
  if (end != null) a.push('-t', String(Math.max(0.5, end - (start ?? 0))));
  a.push('-map', '0:v:0', '-map', '0:a:0?');
  if (reencode) a.push(...encArgs(enc), '-vf', 'setpts=PTS-STARTPTS', '-fps_mode', 'vfr');
  else a.push('-c:v', 'copy');
  a.push('-af', `asetpts=PTS-STARTPTS,aresample=48000:async=1:first_pts=0,volume=${Math.max(0, Math.min(2, gameVolume))}` + (gameVolume > 1 ? ',alimiter=limit=0.95:level=false:latency=true' : ''), '-c:a', 'aac', '-b:a', '320k', '-ar', '48000', '-disposition:a:0', 'default', '-movflags', '+faststart', out);
  return a;
}
/** Jeu + micro audibles sur la piste par défaut ; micro isolé conservé pour le montage. */
export function micMixArgs(video, mic, out, { videoAudio, delta = 0, volume = 1, gameVolume = 1, enc = 'libx264', copyVideo = false, cleanModel = null }) {
  const shift = delta >= 0 ? `adelay=${Math.round(delta * 1000)}:all=1` : `atrim=start=${(-delta).toFixed(3)},asetpts=PTS-STARTPTS`;
  const graph = (copyVideo ? '' : '[0:v:0]setpts=PTS-STARTPTS[v];') + `[1:a:0]asetpts=PTS-STARTPTS,${shift},aresample=48000,asplit[mraw][m2];[mraw]${micClean(cleanModel)}volume=${volume}[m];` + (videoAudio ? `[0:a:0]asetpts=PTS-STARTPTS,aresample=48000,asplit[graw][game];[graw]volume=${gameVolume}[a];[a][m]amix=inputs=2:duration=longest:normalize=0,alimiter=limit=0.95:level=false:latency=true[mix]` : '[m]alimiter=limit=0.95:level=false:latency=true[mix]');
  return ['-y', '-fflags', '+genpts+discardcorrupt', '-i', video, '-fflags', '+genpts+discardcorrupt', '-i', mic, '-filter_complex', graph, '-map', copyVideo ? '0:v:0' : '[v]', '-map', '[mix]', '-map', '[m2]', ...(videoAudio ? ['-map', '[game]', '-metadata:s:a:2', 'title=Jeu + musique seuls', '-disposition:a:2', '0'] : []), ...(copyVideo ? ['-c:v', 'copy'] : encArgs(enc)), '-fps_mode', 'vfr', '-c:a', 'aac', '-b:a', '320k', '-ar', '48000', '-disposition:a:0', 'default', '-disposition:a:1', '0', '-metadata:s:a:0', 'title=Jeu + micro', '-metadata:s:a:1', 'title=Micro seul', '-movflags', '+faststart', out];
}
/** Micro plus propre : coupe le grondement (< 80 Hz) puis réduction de bruit RNNoise (clavier, ventilo, souffle). */
export const micClean = (model) => (model ? `highpass=f=80,arnndn=m='${String(model).replace(/\\/g, '/').replace(/'/g, "\\'").replace(/:/g, '\\:')}',` : '');
/** Chemin de ffmpeg dans l'appli installée (hors de l'archive asar). */
export const unpacked = (p) => String(p ?? '').replace(`app.asar${path.sep}`, `app.asar.unpacked${path.sep}`);

/** Accélérateur Electron valide : touche seule (F1-F24, Impr. écran…) ou n'importe quelle touche avec Ctrl/Alt/Maj. */
export function validAccel(accel) {
  const parts = String(accel ?? '').split('+'); const k = parts.pop(); const mods = parts;
  const KEY = /^([A-Z0-9]|F([1-9]|1\d|2[0-4])|Space|Tab|Up|Down|Left|Right|PrintScreen|Insert|Delete|Home|End|PageUp|PageDown|num[0-9]|numdec|numadd|numsub|nummult|numdiv|Plus|[;=,\-./`'[\]\\])$/;
  return KEY.test(k) && mods.every((m) => ['CommandOrControl', 'Alt', 'Shift'].includes(m)) && new Set(mods).size === mods.length && (mods.length > 0 || !/^[A-Z0-9]$|^(Space|Tab)$/.test(k));
}

/** Ligne du veilleur de fenêtre active : « FG|hwnd|pid|plein écran|description|titre|processus|chemin ». */
export function parseFg(line) {
  const m = String(line ?? '').split('|');
  if (m[0] !== 'FG' || m.length < 8) return null;
  const rect = m.slice(8, 12).map(Number);
  const monitor = rect.length === 4 && rect.every(Number.isFinite) && rect[2] > rect[0] && rect[3] > rect[1] ? { x: rect[0], y: rect[1], width: rect[2]-rect[0], height: rect[3]-rect[1] } : null;
  return { hwnd: m[1], pid: Number(m[2]), full: m[3] === '1', desc: m[4], title: m[5], proc: m[6], exe: m[7], ...(monitor ? { monitor } : {}) };
}
/** Nom à chercher sur Steam pour l'image du jeu (sans « (64-bit) », ® ou suffixes techniques). FiveM = GTA V. */
export function artTerm(name) {
  const s = String(name ?? '').replace(/\(.*?\)|[®™]|\bby\b.*$/gi, '').replace(/\s+/g, ' ').trim();
  if (/^(clip|clips|bureau|capture|captures|history clips|history launcher)$/i.test(s)) return '';
  return /fivem|gta ?v|grand theft auto v/i.test(s) ? 'Grand Theft Auto V' : s;
}
/** Le résultat Steam est-il bien ce jeu ? (noms comparés sans accents, espaces ni ponctuation) */
export function artMatch(term, name) {
  const n = (v) => String(v ?? '').normalize('NFD').replace(/[^a-z0-9]/gi, '').toLowerCase();
  const a = n(term); const b = n(name);
  return a.length >= 3 && b.length >= 3 && (a === b || b.startsWith(a) || a.startsWith(b));
}

/** Vidéo native inchangée, audio PC/micro synchronisés sur leur démarrage respectif. */
export function nativeMixArgs(video, audio, out, duration, { hevc = false } = {}) {
  const args = ['-y','-i',video], graph = [];
  const shift = delta => delta >= 0 ? `adelay=${Math.round(delta*1000)}:all=1` : `atrim=start=${(-delta).toFixed(3)},asetpts=PTS-STARTPTS`;
  audio.forEach((a,i) => {
    args.push('-i',a.file);
    graph.push(`[${i+1}:a:0]asetpts=PTS-STARTPTS,${shift(a.delta)},aresample=48000,apad,asplit[raw${i}][${a.kind === 'mic' ? 'mic' : 'game'}];[raw${i}]${a.kind === 'mic' ? micClean(a.clean) : ''}volume=${a.volume ?? 1}[a${i}]`);
  });
  if (audio.length) {
    graph.push(`${audio.map((_,i)=>`[a${i}]`).join('')}amix=inputs=${audio.length}:duration=longest:normalize=0,alimiter=limit=0.95:level=false:latency=true[mix]`);
    args.push('-filter_complex',graph.join(';'),'-map','0:v:0','-map','[mix]','-c:a','aac','-b:a','320k','-ar','48000','-disposition:a:0','default','-metadata:s:a:0','title=Jeu + micro');
    let track = 1;
    for (const [kind, title] of [['mic', 'Micro seul'], ['game', 'Jeu + musique seuls']]) if (audio.some(a => a.kind === kind)) {
      args.push('-map',`[${kind}]`,`-disposition:a:${track}`,'0',`-metadata:s:a:${track}`,'title='+title); track++;
    }
  } else args.push('-map','0:v:0','-an');
  return [...args,'-c:v','copy',...(hevc ? ['-tag:v','hvc1'] : []),'-t',String(duration),'-movflags','+faststart',out];
}

/** GIF net (palette calculée sur le passage) : 15 i/s, 480 px de large par défaut, 15 s max. */
export function gifArgs(src, out, { start = 0, end = null, width = 480, fps = 15 } = {}) {
  const from = Math.max(0, Number(start) || 0), dur = Math.min(15, Math.max(0.5, (end ?? from + 15) - from));
  return ['-y', '-ss', from.toFixed(3), '-t', dur.toFixed(3), '-i', src, '-filter_complex', `[0:v]fps=${fps},scale=${width}:-2:flags=lanczos,split[a][b];[a]palettegen=stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=4`, '-loop', '0', out];
}
/** MP4 qui tient sous la limite d’envoi Discord (10 Mo sans Nitro) : débit calculé sur la durée. */
export function compressArgs(src, out, { dur, targetMB = 9.5, factor = 1 } = {}) {
  const audio = 128, total = Math.floor((targetMB * 8192 * factor) / Math.max(1, dur));
  const video = Math.max(250, total - audio), height = video < 1800 ? 720 : 1080;
  return ['-y', '-i', src, '-map', '0:v:0', '-map', '0:a:0?', '-vf', `scale=-2:'min(${height},ih)'`, '-c:v', 'libx264', '-preset', 'faster', '-b:v', `${video}k`, '-maxrate', `${video}k`, '-bufsize', `${video * 2}k`, '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', `${audio}k`, '-ac', '2', '-movflags', '+faststart', out];
}

/** Active l’API officielle Stats de Rocket League dans son fichier ini (section MatchStatsExporter_TA). */
export function enableStatsIni(text = '') {
  const SEC = '[TAGame.MatchStatsExporter_TA]';
  const lines = String(text).split(/\r?\n/);
  let at = lines.findIndex(l => l.trim().toLowerCase() === SEC.toLowerCase());
  if (at < 0) { if (lines.length && lines.at(-1).trim()) lines.push(''); lines.push(SEC); at = lines.length - 1; }
  let end = lines.findIndex((l, i) => i > at && /^\s*\[/.test(l)); if (end < 0) end = lines.length;
  const get = k => { const l = lines.slice(at + 1, end).find(x => x.split('=')[0].trim().toLowerCase() === k.toLowerCase()); return l ? Number(l.split('=')[1]) : null; };
  const want = { PacketSendRate: get('PacketSendRate') > 0 ? get('PacketSendRate') : 10, Port: get('Port') > 0 ? get('Port') : 49123, WebPort: get('WebPort') > 0 ? get('WebPort') : 49124 };
  if (want.WebPort === want.Port) want.WebPort = want.Port + 1;
  const body = lines.slice(at + 1, end).filter(x => !['packetsendrate', 'port', 'webport'].includes(x.split('=')[0].trim().toLowerCase()));
  const out = [...lines.slice(0, at + 1), ...Object.entries(want).map(([k, v]) => `${k}=${v}`), ...body, ...lines.slice(end)];
  return { text: out.join('\r\n').replace(/(\r\n)*$/, '\r\n'), webPort: want.WebPort, changed: !(get('PacketSendRate') > 0 && get('WebPort') > 0) };
}
/** Message de l’API Stats : { Event, Data } (Data parfois en texte JSON). */
export function parseRl(raw) {
  try { const m = JSON.parse(raw); const data = typeof m.Data === 'string' ? JSON.parse(m.Data) : m.Data ?? {}; return m.Event ? { event: m.Event, data } : null; } catch { return null; }
}
/** Moments forts d’un clip : pics de son nets au-dessus du niveau habituel (but, explosion, cris…).
 *  levels = niveau RMS en dB toutes les `step` secondes ; renvoie les secondes depuis le début. */
export function findPeaks(levels, step = 0.1, { max = 4, gap = 5, rise = 10 } = {}) {
  const v = levels.map(x => (Number.isFinite(x) ? Math.max(-90, x) : -90));
  if (v.length < 30) return [];
  const w = Math.max(1, Math.round(0.5 / step));
  const smooth = v.map((_, i) => { const s = v.slice(Math.max(0, i - w), i + w + 1); return s.reduce((a, b) => a + b, 0) / s.length; });
  const sorted = [...smooth].sort((a, b) => a - b), median = sorted[Math.floor(sorted.length / 2)];
  // Relatif au niveau habituel du clip (le son du jeu peut être très bas), en ignorant le quasi-silence.
  const limit = Math.max(median + rise, -70);
  const cand = smooth.map((x, i) => ({ x, i })).filter(({ x, i }) => x >= limit && x >= (smooth[i - 1] ?? -99) && x >= (smooth[i + 1] ?? -99)).sort((a, b) => b.x - a.x);
  const out = [];
  for (const c of cand) { const t = c.i * step; if (out.every(o => Math.abs(o - t) >= gap)) out.push(t); if (out.length >= max) break; }
  return out.sort((a, b) => a - b).map(t => Math.round(t * 10) / 10);
}
