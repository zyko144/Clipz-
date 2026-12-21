import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';
const source = await readFile(new URL('../src/ui/recorder.js', import.meta.url), 'utf8');
const track = kind => ({ kind, stopped: false, stop() { this.stopped = true; }, addEventListener() {}, async applyConstraints(c) { this.constraints = c; } });
const stream = tracks => ({ getTracks: () => tracks, getAudioTracks: () => tracks.filter(t => t.kind === 'audio'), getVideoTracks: () => tracks.filter(t => t.kind === 'video'), addTrack: t => tracks.push(t) });
let start, stop; const made = [], states = [], chunks = [];
class Recorder {
  static isTypeSupported(mime) { return !mime.includes('h264,opus'); }
  constructor(s, opts) { this.stream = s; this.opts = opts; this.state = 'inactive'; made.push(this); }
  start() { this.state = 'recording'; } stop() { this.state = 'inactive'; }
}
const screen = stream([track('video'),track('audio')]), mic = stream([track('audio')]);
const context = { MediaRecorder: Recorder, navigator: { mediaDevices: { getDisplayMedia: async () => screen, getUserMedia: async () => mic } }, window: { rec: { onStart: fn => start = fn, onStop: fn => stop = fn, state: s => states.push(s), chunk: (data, kind) => chunks.push({ data, kind }) } } };
vm.runInNewContext(source, context);
await start('screen:1', { audio: true, mic: true });
assert.equal(made[0].opts.mimeType, 'video/webm;codecs=vp8,opus', 'aucun repli H264 sans audio');
assert.equal(made[0].opts.videoBitsPerSecond, 24000000);
assert.equal(screen.getVideoTracks()[0].contentHint, 'motion');
assert.equal(screen.getVideoTracks()[0].constraints.frameRate.ideal, 60);
assert.equal(screen.getVideoTracks()[0].constraints.height.ideal, 1080);
assert.equal(made[1].opts.mimeType, 'audio/webm;codecs=opus'); assert.equal(states.at(-1), 'on');
assert.equal(made[0].opts.audioBitsPerSecond, 320000, 'musique en débit élevé');
assert.equal(made[1].opts.audioBitsPerSecond, 256000, 'micro en débit élevé');
let resolveFirst;
made[0].ondataavailable({ data: { size: 1, arrayBuffer: () => new Promise(r => resolveFirst = r) } });
made[0].ondataavailable({ data: { size: 1, arrayBuffer: async () => 2 } });
await new Promise(r => setImmediate(r)); assert.equal(chunks.length, 0);
resolveFirst(1); await new Promise(r => setImmediate(r));
assert.deepEqual(chunks.map(c => c.data), [1,2], 'conversion asynchrone conserve l’ordre des fragments');
stop(); assert.ok([...screen.getTracks(),...mic.getTracks()].every(t => t.stopped));
let resolveCapture; const late = stream([track('video')]);
context.navigator.mediaDevices.getDisplayMedia = () => new Promise(r => resolveCapture = r);
const pending = start('screen:1', { audio: false }); stop(); resolveCapture(late); await pending;
assert.ok(late.getTracks().every(t => t.stopped), 'capture tardive libérée après arrêt');
console.log('✅ Enregistreur : codec avec son, micro, ordre des fragments, arrêt et capture tardive');

// Mode natif : ne pas encoder une seconde vidéo dans Chromium ; seulement le loopback et le micro.
const nativeScreen=stream([track('video'),track('audio')]), nativeMic=stream([track('audio')]);
context.navigator.mediaDevices.getDisplayMedia=async()=>nativeScreen;
context.navigator.mediaDevices.getUserMedia=async()=>nativeMic;
context.MediaStream=function(tracks){return stream(tracks);};
const count=made.length;
await start('screen:1',{nativeVideo:true,audio:true,mic:true});
assert.ok(nativeScreen.getVideoTracks()[0].stopped);
assert.equal(made[count].opts.mimeType,'audio/webm;codecs=opus');
assert.equal(made[count].opts.audioBitsPerSecond,320000);
assert.equal(nativeScreen.getAudioTracks()[0].constraints.autoGainControl,false);
assert.equal(states.at(-1),'on');stop();
console.log('✅ Native : capture vidéo navigateur arrêtée, audio stéréo 48 kHz sans gain automatique');

const detailedScreen=stream([track('video')]);
context.navigator.mediaDevices.getDisplayMedia=async()=>detailedScreen;
const detailedIndex=made.length;
await start('screen:1',{quality:'high',height:1080,fps:60,audio:false});
assert.equal(made[detailedIndex].opts.videoBitsPerSecond,40000000,'détails élevés également transmis au mode compatible');
stop();
{
  // Câble virtuel choisi (Virtual Audio Cable d'essai) : remplacé par le vrai micro.
  const src = await (await import('node:fs/promises')).readFile(new URL('../src/ui/recorder.js', import.meta.url), 'utf8');
  const asked = [], states2 = [];
  const tr = (kind, label = '') => ({ kind, label, contentHint: '', applyConstraints: async () => {}, stop() {}, addEventListener() {} });
  const st = tracks => ({ getTracks: () => tracks, getVideoTracks: () => tracks.filter(t => t.kind === 'video'), getAudioTracks: () => tracks.filter(t => t.kind === 'audio'), addTrack() {} });
  const devices = [{ kind: 'audioinput', deviceId: 'default', groupId: 'g1', label: 'Par défaut - Line 1 (Virtual Audio Cable)' }, { kind: 'audioinput', deviceId: 'vac', groupId: 'g1', label: 'Line 1 (Virtual Audio Cable)' }, { kind: 'audioinput', deviceId: 'maono', groupId: 'g2', label: 'Microphone (Maono PD200X)' }];
  let startFn;
  vm.runInNewContext(src, { MediaRecorder: class { static isTypeSupported() { return true; } constructor() { this.state = 'inactive'; } start() {} stop() {} }, MediaStream: class { constructor(t) { this.t = t; } getAudioTracks() { return this.t; } },
    navigator: { mediaDevices: { getDisplayMedia: async () => st([tr('video'), tr('audio')]), enumerateDevices: async () => devices, getUserMedia: async c => { asked.push(c.audio?.deviceId?.exact); return st([tr('audio', 'Microphone (Maono PD200X)')]); } } },
    window: { rec: { onStart: f => startFn = f, onStop() {}, state: s => states2.push(s), chunk() {} } } });
  await startFn('screen:1', { audio: true, mic: true, micId: 'vac', nativeVideo: true });
  assert.equal(asked.at(-1), 'maono', 'vrai micro choisi à la place du câble virtuel');
  assert.ok(states2.some(s => s.startsWith('micdev:Microphone (Maono PD200X)') && s.includes('|remplace')), 'Clips prévient du remplacement');
  console.log('✅ Micro : câble audio virtuel évité, vrai micro utilisé');
}
{
  // Voicemeeter garde le micro USB : le micro direct est muet (que des zéros), la voix passe par Voicemeeter Out B1.
  const src = await (await import('node:fs/promises')).readFile(new URL('../src/ui/recorder.js', import.meta.url), 'utf8');
  const asked = [], states3 = [];
  const tr = (kind, label = '', id = '') => ({ kind, label, contentHint: '', applyConstraints: async () => {}, stop() {}, addEventListener() {}, getSettings: () => ({ deviceId: id }) });
  const st = tracks => ({ getTracks: () => tracks, getVideoTracks: () => tracks.filter(t => t.kind === 'video'), getAudioTracks: () => tracks.filter(t => t.kind === 'audio'), addTrack() {}, id: tracks[0]?.label });
  const labels = { maono: 'Microphone (Maono PD300X Microphone)', vm: 'Voicemeeter Out B1 (VB-Audio Voicemeeter VAIO)' };
  const devices = [{ kind: 'audioinput', deviceId: 'default', groupId: 'g2', label: 'Par défaut' }, { kind: 'audioinput', deviceId: 'maono', groupId: 'g2', label: labels.maono }, { kind: 'audioinput', deviceId: 'vm', groupId: 'g3', label: labels.vm }];
  class Ctx { constructor() {} resume() { return Promise.resolve(); } close() { return Promise.resolve(); } createAnalyser() { const a = { fftSize: 2048, getFloatTimeDomainData: b => b.fill(this.src === labels.maono ? 0 : 0.01) }; return a; } createMediaStreamSource(s) { this.src = s.id; return { connect() {} }; } createMediaStreamDestination() { return { stream: {}, channelCount: 1 }; } }
  let startFn;
  vm.runInNewContext(src, { setTimeout: (f) => setImmediate(f), AudioContext: Ctx, Float32Array, MediaRecorder: class { static isTypeSupported() { return true; } constructor() { this.state = 'inactive'; } start() {} stop() {} }, MediaStream: class { constructor(t) { this.t = t; } getAudioTracks() { return this.t; } },
    navigator: { mediaDevices: { getDisplayMedia: async () => st([tr('video'), tr('audio')]), enumerateDevices: async () => devices, getUserMedia: async c => { const id = c.audio?.deviceId?.exact; asked.push(id); return st([tr('audio', labels[id], id)]); } } },
    window: { rec: { onStart: f => startFn = f, onStop() {}, state: s => states3.push(s), chunk() {} } } });
  await startFn('screen:1', { audio: true, mic: true, micId: 'maono', nativeVideo: true });
  assert.deepEqual(asked, ['maono', 'vm'], 'micro muet écarté, Voicemeeter Out B1 essayé ensuite');
  assert.ok(states3.some(s => s.startsWith(`micdev:${labels.vm}|id=vm`) && s.includes('|remplace')), 'Voicemeeter Out B1 utilisé');
  console.log('✅ Micro : micro bloqué par Voicemeeter détecté (silence), Voicemeeter Out B1 utilisé');
}
