// Revoir en jeu : les dernières secondes, sans le son (le jeu continue derrière), puis la fenêtre se ferme toute seule.
const d = window.__REVOIR ?? Object.fromEntries(new URLSearchParams(location.search)), v = document.getElementById('v');
document.getElementById('k').textContent = d.key ? `${d.key} pour fermer` : '';
v.src = d.src;
v.addEventListener('timeupdate', () => { if (v.duration) document.getElementById('p').style.width = `${(v.currentTime / v.duration) * 100}%`; });
const close = () => { try { void window.__TAURI__.window.getCurrentWindow().destroy(); } catch { window.close(); } };
// Bouton plein écran : la fenêtre prend tout l'écran et la vidéo repart en boucle ; on ressort = fermeture.
let full = false;
document.getElementById('fs').addEventListener('click', async () => {
  const w = window.__TAURI__?.window.getCurrentWindow(); if (!w) return;
  full = !full; await w.setFullscreen(full);
  if (full) { v.loop = true; v.controls = true; void v.play(); } else close();
});
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && full) close(); });
v.addEventListener('ended', () => { if (!full) close(); });
v.addEventListener('error', close);
