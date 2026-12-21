let lastShow = '';
void window.__TAURI__.event.listen('clip-notice:show', ({ payload }) => {
const { game, phase, detail, sound } = payload;
// Le même message peut arriver deux fois (envoyé avant et après le chargement) : un seul carillon.
const key = JSON.stringify(payload); const again = key === lastShow; lastShow = key;
document.body.className = phase;
document.getElementById('title').textContent = phase === 'saving' ? 'Clip pris' : phase === 'saved' ? 'Clip gardé' : 'Clip non enregistré';
document.getElementById('state').textContent = phase === 'saving' ? '●' : phase === 'saved' ? '✓' : '!';
document.getElementById('game').textContent = phase === 'error' ? detail || game || '' : game || '';
// Un seul carillon, sans dépendre des sons ou du mode concentration Windows.
if (sound && phase === 'saving' && !again) {
  try {
    const audio = new AudioContext();
    void audio.resume().then(() => {
      const start = audio.currentTime;
      const oscillator = audio.createOscillator(), gain = audio.createGain();
      oscillator.type = 'sine';
      oscillator.frequency.setValueAtTime(660, start);
      oscillator.frequency.setValueAtTime(880, start + .1);
      gain.gain.setValueAtTime(0, start);
      gain.gain.linearRampToValueAtTime(.12, start + .015);
      gain.gain.exponentialRampToValueAtTime(.001, start + .35);
      oscillator.connect(gain).connect(audio.destination);
      oscillator.start(start); oscillator.stop(start + .36);
      oscillator.onended = () => { void audio.close(); };
    }).catch(() => { void audio.close(); });
  } catch { /* La confirmation visuelle reste disponible sans sortie audio. */ }
}
});
