// Revoir en jeu : les dernières secondes, sans le son (le jeu continue derrière), puis la fenêtre se ferme toute seule.
const d = window.__REVOIR ?? Object.fromEntries(new URLSearchParams(location.search)), v = document.getElementById('v');
document.getElementById('k').textContent = d.key ? `${d.key} pour fermer` : '';
v.src = d.src;
v.addEventListener('timeupdate', () => { if (v.duration) document.getElementById('p').style.width = `${(v.currentTime / v.duration) * 100}%`; });
const close = () => { try { void window.__TAURI__.window.getCurrentWindow().destroy(); } catch { window.close(); } };
v.addEventListener('ended', close);
v.addEventListener('error', close);
