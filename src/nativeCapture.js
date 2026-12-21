import { spawn } from 'node:child_process';
import os from 'node:os';

// Desktop Duplication Windows + encodeur matériel ; aucun encodeur CPU continu en secours.
const HW = ['h264_nvenc', 'h264_amf', 'h264_qsv', 'hevc_nvenc', 'hevc_amf', 'hevc_qsv'];
export function nativeCaptureArgs({ height = 1080, fps = 60, enc, width = 1920, sourceHeight = 1080, adapter = 0, output = 0, quality = 'ultra', mode = 'legacy' }) {
  if (!HW.includes(enc)) throw Error('Encodeur matériel indisponible');
  fps = [30, 60, 120].includes(fps) ? fps : 60;
  // 0 = résolution native de l’écran (aucun redimensionnement, le plus net).
  height = [0,720,1080,1440].includes(height) ? height : 1080;
  const scale = height ? Math.min(1, height/sourceHeight, (height*16/9)/width) : 1;
  const w = Math.max(2, Math.floor(width*scale/2)*2), h = Math.max(2, Math.floor(sourceHeight*scale/2)*2);
  if (!Number.isInteger(adapter) || adapter < 0 || !Number.isInteger(output) || output < 0) throw Error('Écran de capture invalide');
  const ultra = quality === 'ultra', high = quality !== 'standard', hevc = enc.startsWith('hevc'), vendor = enc.split('_')[1];
  const rate = Math.round((h > 1080 ? (high ? 64 : 40) : h > 720 ? (high ? 40 : 24) : (high ? 20 : 12)) * (fps === 30 ? .65 : fps === 120 ? 1.5 : 1));
  const resize = w !== width || h !== sourceHeight;
  const grab = `ddagrab=output_idx=${output}:framerate=${fps}:draw_mouse=1`;
  // « gpu » : l’image ne quitte jamais la carte graphique (FFmpeg 8 : l’encodeur AMD/NVIDIA lit directement
  // la texture BGRA de l’écran, redimensionnement par le GPU). Plus de copie de 500 Mo/s par le processeur :
  // moins de CPU, moins de mémoire et plus d’images sautées quand le jeu charge le PC.
  const gpu = mode !== 'legacy';
  const filters = gpu
    // AMD/Intel : conversion BGRA → NV12 par le processeur vidéo de la carte (texture marquée pour l’encodeur).
    // L’AMF refuse la texture BGRA brute de ddagrab (« nothing was encoded », constaté sur une carte AMD).
    ? grab + (resize || vendor !== 'nvenc' ? `,scale_d3d11=width=${w}:height=${h}:format=nv12` : '') + (vendor === 'qsv' ? ',hwmap=derive_device=qsv,format=qsv' : '')
    : grab + (vendor === 'nvenc' && !resize ? '' : ',hwdownload,format=bgra' + (resize ? `,scale=${w}:${h}:flags=bicubic` : '') + ',format=nv12');
  let encoder, bitrate;
  if (ultra) {
    // Ultra : beaucoup de débit pour les scènes rapides (gazon, boosts) mais plafonné,
    // pour des fichiers qui se relisent sans saccade sur PC comme sur téléphone.
    const target = Math.round(rate * 1.25), peak = Math.round(rate * 1.9);
    bitrate = vendor === 'qsv' ? [] : vendor === 'nvenc' ? ['-b:v', '0', '-maxrate', `${peak}M`, '-bufsize', `${peak*2}M`] : ['-b:v', `${target}M`, '-maxrate', `${peak}M`, '-bufsize', `${peak*2}M`];
    encoder = vendor === 'nvenc' ? ['-preset','p4','-tune','hq','-rc','vbr','-cq','17','-spatial-aq','1','-aq-strength','8']
      : vendor === 'amf' ? ['-quality', h > 1080 || fps > 60 ? 'balanced' : 'quality','-rc','vbr_peak','-vbaq','1','-preanalysis','0', ...(mode === 'gpu' ? ['-high_motion_quality_boost_enable','1'] : [])]
      : ['-preset','veryfast','-global_quality','20'];
  } else {
    bitrate = ['-b:v',`${rate}M`,'-maxrate',`${rate*2}M`,'-bufsize',`${rate*2}M`];
    encoder = vendor === 'nvenc' ? ['-preset','p3','-tune','hq','-rc','vbr','-cq',high ? '16' : '18'] : vendor === 'amf' ? ['-quality','balanced','-rc','vbr_peak','-vbaq',high ? '1' : '0','-preanalysis','0'] : ['-preset','veryfast'];
  }
  // Sur un pipe non seekable FFmpeg limite sinon les clusters à 32 Ko :
  // à 24 Mb/s cela produit près d'un fichier par image et sature les écritures du replay.
  return ['-hide_banner','-loglevel','warning','-stats_period','1','-progress','pipe:2','-nostats','-init_hw_device',`d3d11va=desktop:${adapter}`,'-filter_hw_device','desktop','-f','lavfi','-i',filters,'-an','-c:v',enc,...encoder,'-profile:v',hevc ? 'main' : 'high',...bitrate,'-g',String(fps),'-bf','0','-fps_mode','cfr','-f','matroska','-cluster_time_limit','1000','-cluster_size_limit','16777216','-flush_packets','1','pipe:1'];
}
/** Pipelines essayés dans l’ordre : tout sur GPU (+ options récentes), tout sur GPU simple, puis l’ancien. */
export const CAPTURE_MODES = ['gpu', 'gpu-basic', 'legacy'];
export function startNativeCapture(bin, options, onChunk, onFailure, spawnImpl = spawn) {
  const child = spawnImpl(bin, nativeCaptureArgs(options), { windowsHide: true, stdio: ['ignore','pipe','pipe'] });
  // Comme OBS : la capture passe juste avant les tâches de fond, pour ne pas sauter d’images quand le jeu charge le PC.
  try { if (child.pid) os.setPriority(child.pid, os.constants.priority.PRIORITY_ABOVE_NORMAL); } catch { /* pas grave */ }
  let stopped = false, ready = false, error = '', resolveReady, rejectReady;
  const result = { startedAt: 0, stats: null, ready: new Promise((r,j) => { resolveReady=r; rejectReady=j; }), stop: () => { stopped=true; clearTimeout(timer); child.kill(); if (!ready) rejectReady(Error('Capture arrêtée')); } };
  const fail = e => { if (stopped) return; stopped=true; clearTimeout(timer); child.kill(); if (!ready) rejectReady(e); else onFailure(e); };
  const timer = setTimeout(() => fail(Error('Capture native sans image')), 10000);
  let progress = '', values = {}, previous = null, pendingBytes = 0, outBytes = 0;
  // Prête seulement quand de vraies images sont encodées : l’en-tête du fichier arrive avant,
  // même si l’encodeur plante à la première image (cas réel AMD : boucle de redémarrages et clips de 2 s).
  const markReady = () => { if (ready || stopped) return; ready = true; result.startedAt = Date.now(); clearTimeout(timer); resolveReady(); };
  child.stderr.on('data', b => {
    progress += b.toString();
    const lines = progress.split(/\r?\n/); progress = lines.pop().slice(-2000);
    for (const line of lines) {
      const m = /^(frame|fps|dup_frames|drop_frames|out_time_us|speed|progress)=(.*)$/.exec(line);
      if (!m) { if (line) error=(error+line+'\n').slice(-2000); continue; }
      values[m[1]] = m[2];
      if (m[1] !== 'progress') continue;
      if (Number(values.frame) > 0) markReady();
      const now = Date.now(), frames = Number(values.frame), duplicates = Number(values.dup_frames) || 0;
      if (previous && now > previous.at && Number.isFinite(frames)) {
        const elapsed = (now - previous.at)/1000;
        result.stats = { fps: Math.max(0, (frames-previous.frames)/elapsed), duplicates: Math.max(0, duplicates-previous.duplicates), dropped: Number(values.drop_frames) || 0, pendingMB: pendingBytes/1048576 };
        options.onStats?.(result.stats);
      }
      previous = { at: now, frames, duplicates }; values = {};
    }
  });
  child.stdout.on('data', b => {
    if (stopped) return;
    outBytes += b.length; if (outBytes > 512 * 1024) markReady();
    child.stdout.pause();
    pendingBytes += b.length;
    Promise.resolve().then(() => onChunk(b)).then(() => { pendingBytes -= b.length; if (!stopped) child.stdout.resume(); }).catch(fail);
  });
  child.on('error', fail);
  child.on('close', code => fail(Error(`Capture native interrompue (${code}) ${error.slice(-160)}`)));
  return result;
}
