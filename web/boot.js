// Appli en ligne : connexion au compte History, puis la galerie du PC est retrouvée toute seule (adresse sécurisée publiée par History Clips).
const g = id => document.getElementById(id);
const TOKEN = 'hc-token';
const api = async (path, opts = {}) => {
  const t = localStorage.getItem(TOKEN);
  const r = await fetch(path, { ...opts, headers: { 'Content-Type': 'application/json', ...(t ? { Authorization: `Bearer ${t}` } : {}) } });
  return { status: r.status, ...(await r.json().catch(() => ({}))) };
};
function gate(step, err = '') {
  g('gate').hidden = !step;
  g('login').hidden = step !== 'login'; g('twofa').hidden = step !== '2fa'; g('offline').hidden = step !== 'offline';
  g('gateSub').hidden = step === 'offline';
  g('err').textContent = err;
}
let ready, ticket = null;
window.CLIPS_READY = new Promise(r => { ready = r; });
async function findPc() {
  gate(null);
  const r = await api('/api/compte/clips/pc').catch(() => ({ status: 0 }));
  if (r.status === 401) { localStorage.removeItem(TOKEN); return gate('login', 'Session expirée, reconnecte-toi.'); }
  if (!r.url) return gate('offline');
  window.CLIPS_BASE = r.url; g('logout').hidden = false; ready();
}
window.CLIPS_OFFLINE = () => gate('offline');
g('login').addEventListener('submit', async e => {
  e.preventDefault(); g('err').textContent = '';
  const r = await api('/api/compte/connexion', { method: 'POST', body: JSON.stringify({ email: g('email').value.trim(), motDePasse: g('pass').value }) }).catch(() => ({ error: 'Serveur injoignable.' }));
  if (r.need2fa) { ticket = r.ticket; gate('2fa'); g('code').focus(); return; }
  if (!r.token) return gate('login', r.error ?? 'Connexion impossible.');
  localStorage.setItem(TOKEN, r.token); findPc();
});
g('twofa').addEventListener('submit', async e => {
  e.preventDefault();
  const r = await api('/api/compte/connexion/2fa', { method: 'POST', body: JSON.stringify({ ticket, code: g('code').value.replace(/\D/g, '') }) }).catch(() => ({}));
  if (!r.token) return gate('2fa', r.error ?? 'Code refusé.');
  localStorage.setItem(TOKEN, r.token); findPc();
});
g('retry').addEventListener('click', () => location.reload());
g('logout').addEventListener('click', () => { localStorage.removeItem(TOKEN); location.reload(); });
if (matchMedia('(display-mode: standalone)').matches) g('install').hidden = true;
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
if (localStorage.getItem(TOKEN)) findPc(); else gate('login');
