// Les fragments arrivent dans l’ordre ; le processus principal reconstruit les clusters WebM.
let streams = [], recs = [], contexts = [], generation = 0;
function stopCapture() {
  for (const r of recs) if (r.state !== 'inactive') r.stop();
  recs = [];
  for (const s of streams) s.getTracks().forEach(t => t.stop());
  streams = [];
  for (const c of contexts) void c.close().catch(() => {});
  contexts = [];
}
window.rec.onStart(async (id, o = {}) => {
  const gen = ++generation; stopCapture();
  const own = stream => {
    if (gen !== generation) { stream.getTracks().forEach(t => t.stop()); throw Error('Capture annulée'); }
    streams.push(stream); return stream;
  };
  const h = o.height === 0 ? 2160 : [720, 1080, 1440].includes(o.height) ? o.height : 1080, fps = o.fps === 30 ? 30 : 60;
  const high = ['high', 'ultra'].includes(o.quality);
  const bitrate = Math.round((h >= 1440 ? (o.quality === 'ultra' ? 80 : high ? 64 : 40) : h === 1080 ? (o.quality === 'ultra' ? 50 : high ? 40 : 24) : (high ? 20 : 12)) * (fps === 60 ? 1 : 0.65) * 1_000_000);
  try {
    const captureHeight = o.nativeVideo ? 16 : h;
    const video = { width: { ideal: Math.round(captureHeight * 16 / 9), max: Math.round(captureHeight * 16 / 9) }, height: { ideal: captureHeight, max: captureHeight }, frameRate: { ideal: fps, max: fps } };
    const legacy = { mandatory: { chromeMediaSource: 'desktop', chromeMediaSourceId: id, maxWidth: Math.round(captureHeight * 16 / 9), maxHeight: captureHeight, maxFrameRate: fps } };
    const desktopAudio = { echoCancellation: false, noiseSuppression: false, autoGainControl: false, sampleRate: 48000, channelCount: 2, suppressLocalAudioPlayback: false };
    const screen = own(await navigator.mediaDevices.getDisplayMedia({ video, audio: o.audio !== false ? desktopAudio : false })
      .catch(() => navigator.mediaDevices.getUserMedia({ audio: o.audio === false ? false : { mandatory: { chromeMediaSource: 'desktop' } }, video: legacy }))
      .catch(() => navigator.mediaDevices.getDisplayMedia({ video, audio: false })));
    const videoTrack = screen.getVideoTracks()[0];
    if (videoTrack && !o.nativeVideo) {
      videoTrack.contentHint = 'motion';
      // Appliquer aussi après sélection : la valeur par défaut de la source peut rester à 30 i/s.
      if (videoTrack.applyConstraints) await videoTrack.applyConstraints({ frameRate: { ideal: fps, max: fps }, width: { ideal: Math.round(captureHeight * 16 / 9), max: Math.round(captureHeight * 16 / 9) }, height: { ideal: captureHeight, max: captureHeight } }).catch(() => {});
    }
    if (o.audio !== false && !screen.getAudioTracks().length) {
      const alt = await navigator.mediaDevices.getUserMedia({ audio: { mandatory: { chromeMediaSource: 'desktop' } }, video: { mandatory: { chromeMediaSource: 'desktop', maxWidth: 16, maxHeight: 16 } } }).catch(() => null);
      if (alt) { own(alt); const track = alt.getAudioTracks()[0]; alt.getVideoTracks().forEach(t => t.stop()); if (track) screen.addTrack(track); }
    }
    for (const track of screen.getAudioTracks()) if (track.applyConstraints) await track.applyConstraints({ echoCancellation: false, noiseSuppression: false, autoGainControl: false, sampleRate: 48000, channelCount: 2 }).catch(() => {});
    const micConstraints = { echoCancellation: false, noiseSuppression: false, autoGainControl: false, sampleRate: 48000, channelCount: 1 };
    let mic = null;
    if (o.mic) {
      // Choix du micro qui envoie VRAIMENT du son. Cas réels : Voicemeeter garde le micro USB pour lui
      // (le micro direct ne donne que du silence, la voix passe par « Voicemeeter Out B1 »),
      // et Virtual Audio Cable d’essai ne contient qu’une voix « trial ». Ordre : choix de l’utilisateur,
      // sorties Voicemeeter, micro par défaut de Windows, autres micros ; le premier qui n’est pas muet gagne.
      const TRIAL = /virtual audio cable|\bline \d+\b/i;
      const devices = ((await Promise.resolve(navigator.mediaDevices.enumerateDevices?.()).catch(() => [])) ?? []).filter(d => d.kind === 'audioinput' && d.deviceId && d.deviceId !== 'communications');
      const byDefault = devices.find(d => d.deviceId === 'default');
      const named = devices.filter(d => d.deviceId !== 'default');
      const order = [
        named.find(d => d.deviceId === o.micId && !TRIAL.test(d.label)),
        ...named.filter(d => /voicemeeter out b1/i.test(d.label)), ...named.filter(d => /voicemeeter out/i.test(d.label)),
        named.find(d => byDefault && d.groupId === byDefault.groupId && !TRIAL.test(d.label)),
        ...named.filter(d => !TRIAL.test(d.label)),
      ].filter((d, i, a) => d && a.indexOf(d) === i);
      // Silence numérique (que des zéros) = micro bloqué par un autre logiciel ou câble vide.
      const silent = async stream => {
        try {
          const ctx = new AudioContext(); await ctx.resume();
          const an = ctx.createAnalyser(); an.fftSize = 2048; ctx.createMediaStreamSource(stream).connect(an);
          const buf = new Float32Array(an.fftSize); let peak = 0;
          for (let i = 0; i < 15; i++) { await new Promise(r => setTimeout(r, 100)); an.getFloatTimeDomainData(buf); for (const v of buf) peak = Math.max(peak, Math.abs(v)); }
          void ctx.close(); return peak === 0;
        } catch { return false; }
      };
      let raw = null, first = null, mute = false;
      for (const d of order.length ? order : [null]) {
        const st2 = await navigator.mediaDevices.getUserMedia({ audio: d ? { ...micConstraints, deviceId: { exact: d.deviceId } } : micConstraints }).catch(() => null);
        if (!st2) continue;
        if (gen !== generation) { st2.getTracks().forEach(t => t.stop()); return; }
        if (!(await silent(st2))) { raw = st2; break; }
        if (!first) first = st2; else st2.getTracks().forEach(t => t.stop());
      }
      if (!raw && first) { raw = first; mute = true; }
      if (first && first !== raw) first.getTracks().forEach(t => t.stop());
      const track = raw?.getAudioTracks()[0], used = track?.label ?? '';
      const usedId = track?.getSettings?.().deviceId ?? '';
      if (raw && gen === generation) window.rec.state(`micdev:${used}|id=${usedId}${mute ? '|muet' : ''}${o.micId && usedId !== o.micId ? '|remplace' : ''}`);
      if (raw) {
        own(raw);
        // Certains micros envoient des horodatages qui sautent : l’horloge Web Audio donne une piste continue, à vitesse réelle.
        try {
          const ctx = new AudioContext({ sampleRate: 48000, latencyHint: 'playback' });
          await ctx.resume();
          const dest = ctx.createMediaStreamDestination(); dest.channelCount = 1;
          ctx.createMediaStreamSource(raw).connect(dest);
          contexts.push(ctx); mic = dest.stream;
        } catch { mic = raw; }
      }
    }
    if (gen !== generation) return;
    // Un profil h264 SEUL peut être annoncé compatible tout en supprimant l’audio.
    const types = screen.getAudioTracks().length ? ['video/webm;codecs=h264,opus', 'video/webm;codecs=vp8,opus', 'video/webm;codecs=vp9,opus'] : ['video/webm;codecs=h264', 'video/webm;codecs=vp8'];
    const mimeType = types.find(m => MediaRecorder.isTypeSupported(m));
    if (!mimeType && !o.nativeVideo) throw Error('Aucun encodeur compatible avec les pistes demandées.');
    let v;
    if (o.nativeVideo) {
      screen.getVideoTracks().forEach(t => t.stop());
      if (screen.getAudioTracks().length) v = new MediaRecorder(new MediaStream(screen.getAudioTracks()), { mimeType: 'audio/webm;codecs=opus', audioBitsPerSecond: 320_000 });
    } else v = new MediaRecorder(screen, { mimeType, videoBitsPerSecond: bitrate, audioBitsPerSecond: 320_000, videoKeyFrameIntervalDuration: 1000 });
    const m = mic?.getAudioTracks().length ? new MediaRecorder(mic, { mimeType: 'audio/webm;codecs=opus', audioBitsPerSecond: 256_000 }) : null;
    for (const [r, kind] of [[v, o.nativeVideo ? 'game' : 'video'], [m, 'mic']]) {
      if (!r) continue;
      let pending = Promise.resolve();
      r.ondataavailable = e => {
        if (!e.data.size) return;
        pending = pending.then(async () => { const bytes = await e.data.arrayBuffer(); if (gen === generation) window.rec.chunk(bytes, kind); }).catch(err => { if (gen === generation) window.rec.state(`error:${err.message}`); });
      };
      r.onerror = e => { if (gen === generation) { window.rec.state(`error:${e.error?.message ?? 'encodeur'}`); generation++; stopCapture(); } };
      recs.push(r);
    }
    for (const stream of [screen, mic].filter(Boolean)) for (const track of stream.getTracks()) track.addEventListener('ended', () => {
      if (gen === generation) { window.rec.state('error:La capture ou le périphérique audio a été déconnecté. Relance le replay.'); generation++; stopCapture(); }
    });
    for (const r of recs) r.start(1000);
    window.rec.state(['on', o.audio !== false && !screen.getAudioTracks().length ? 'noaudio' : '', o.mic && !m ? 'nomic' : ''].filter(Boolean).join(':'));
  } catch (err) { if (gen === generation) { window.rec.state(`error:${err?.message ?? err}`); generation++; stopCapture(); } }
});
window.rec.onStop(() => { generation++; stopCapture(); });
