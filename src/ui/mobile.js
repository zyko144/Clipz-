// History Clips sur le téléphone : même galerie que sur le PC (clips, jeux, favoris, captures), lecture en qualité d’origine.
const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const size = b => (b >= 1e9 ? `${(b / 1e9).toFixed(1)} Go` : `${Math.max(1, Math.round(b / 1e6))} Mo`).replace('.', ',');
const when = t => new Date(t).toLocaleString('fr-FR', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const hue = g => [...g].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 40);
const mmss = s => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
let clips = [], art = {}, view = 'tout', game = null, cur = null;
// Sur le PC : adresses relatives. Dans l’appli en ligne : adresse sécurisée du PC (window.CLIPS_BASE).
const B = p => (window.CLIPS_BASE ?? '') + p;

function toast(m) { const t = $('toast'); t.textContent = m; t.hidden = false; clearTimeout(toast.t); toast.t = setTimeout(() => { t.hidden = true; }, 2600); }
async function load() {
  try {
    const r = await (await fetch(B('api/list'), { cache: 'no-store' })).json();
    clips = r.clips ?? []; art = r.art ?? {}; document.body.dataset.theme = r.theme ?? 'jaune';
  } catch { if (window.CLIPS_OFFLINE) return window.CLIPS_OFFLINE(); toast('PC injoignable : Clipz doit être ouvert, sur le même Wi-Fi'); }
  render();
}
const tag = c => /\((but|passe décisive|arrêt décisif|session)\)/i.exec(c.name)?.[1];
function card(c) {
  const k = tag(c), badge = k ? `${/but/i.test(k) ? '⚽' : k === 'session' ? '⏺' : '🔥'} ${esc(k)}` : c.marks?.length ? `🔥 ${c.marks.length}` : '';
  const img = B(c.image ? `f/${c.token}.png` : `t/${c.token}.jpg`);
  return `<button class="card" data-t="${esc(c.token)}"><div class="thumb"><img src="${img}" alt="" loading="lazy" decoding="async">${badge ? `<span class="badge">${badge}</span>` : ''}${c.fav ? '<span class="star">⭐</span>' : ''}</div><div class="info"><b>${esc(c.name)}</b><small>${esc(c.game)} · ${when(c.at)}${c.image ? '' : ` · ${size(c.size)}`}</small></div></button>`;
}
function render() {
  document.querySelectorAll('#tabs button').forEach(b => b.classList.toggle('on', b.dataset.v === view));
  const q = $('q').value.trim().toLowerCase(), match = c => !q || `${c.name} ${c.game}`.toLowerCase().includes(q);
  const games = [...new Set(clips.map(c => c.game))];
  $('chips').hidden = view !== 'tout' || games.length < 2;
  $('chips').innerHTML = `<button data-g="" class="${game ? '' : 'on'}">Tous</button>` + games.map(g => `<button data-g="${esc(g)}" class="${g === game ? 'on' : ''}">${esc(g)}</button>`).join('');
  let html = '';
  if (view === 'jeux') {
    html = games.filter(g => !q || g.toLowerCase().includes(q)).map(g => {
      const n = clips.filter(c => c.game === g && !c.image).length;
      const bg = art[g] ? `background-image:url('${esc(art[g])}')` : `background:linear-gradient(135deg,hsl(${hue(g)} 70% 28%),#120e0a)`;
      return `<button class="card game" data-g="${esc(g)}"><div class="thumb" style="${bg}">${art[g] ? '' : esc(g.slice(0, 1).toUpperCase())}<span>${esc(g)}<br><small>${n} clip${n > 1 ? 's' : ''}</small></span></div></button>`;
    }).join('');
  } else {
    const list = clips.filter(c => view === 'favs' ? c.fav : view === 'captures' ? c.image : !c.image).filter(c => view !== 'tout' || !game || c.game === game).filter(match);
    html = list.map(card).join('');
  }
  $('grid').innerHTML = html;
  $('empty').hidden = Boolean(html);
  $('empty').textContent = clips.length ? 'Rien ici pour l’instant.' : 'Aucun clip : en jeu, appuie sur ta touche de clip sur le PC.';
}
function open(c) {
  cur = c; $('player').hidden = false; document.body.style.overflow = 'hidden';
  $('pName').textContent = c.name; $('pMeta').textContent = `${c.game} · ${when(c.at)}${c.image ? '' : ` · ${size(c.size)}`}`;
  const src = B(`f/${c.token}.${c.ext || 'mp4'}`);
  $('pImg').hidden = !c.image; $('pVideo').hidden = c.image;
  if (c.image) $('pImg').src = src; else { $('pVideo').src = src; $('pVideo').play().catch(() => {}); }
  $('pDl').href = `${src}?dl=1`;
  paintFav();
  $('pMarks').innerHTML = '';
  $('pVideo').onloadedmetadata = () => {
    const d = $('pVideo').duration;
    $('pMarks').innerHTML = (c.marks ?? []).map(b => d - b).filter(t => t >= 0 && t <= d).sort((a, b) => a - b).map(t => `<button data-s="${t}">🔥 ${mmss(t)}</button>`).join('');
  };
  history.pushState({ player: true }, '');
}
function close() {
  if ($('player').hidden) return;
  $('pVideo').pause(); $('pVideo').removeAttribute('src'); $('pVideo').load();
  $('player').hidden = true; document.body.style.overflow = ''; cur = null;
}
const paintFav = () => { $('pFav').textContent = cur?.fav ? '★ Favori' : '☆ Favori'; $('pFav').classList.toggle('on', Boolean(cur?.fav)); };

$('tabs').addEventListener('click', e => { const b = e.target.closest('[data-v]'); if (b) { view = b.dataset.v; game = null; render(); scrollTo(0, 0); } });
$('chips').addEventListener('click', e => { const b = e.target.closest('[data-g]'); if (b) { game = b.dataset.g || null; render(); } });
$('grid').addEventListener('click', e => {
  const g = e.target.closest('.game'); if (g) { view = 'tout'; game = g.dataset.g; render(); scrollTo(0, 0); return; }
  const c = clips.find(x => x.token === e.target.closest('[data-t]')?.dataset.t); if (c) open(c);
});
$('q').addEventListener('input', render);
$('refresh').addEventListener('click', () => { load(); toast('↻ Actualisé'); });
$('back').addEventListener('click', () => history.back());
addEventListener('popstate', close);
$('pMarks').addEventListener('click', e => { const b = e.target.closest('[data-s]'); if (b) { $('pVideo').currentTime = Math.max(0, Number(b.dataset.s) - 3); $('pVideo').play().catch(() => {}); } });
$('pFav').addEventListener('click', async () => {
  if (!cur) return;
  try { const r = await (await fetch(B(`api/fav/${cur.token}`), { method: 'POST' })).json(); cur.fav = r.fav; paintFav(); render(); toast(r.fav ? '⭐ Ajouté aux favoris' : 'Retiré des favoris'); } catch { toast('PC injoignable'); }
});
document.addEventListener('visibilitychange', () => { if (!document.hidden && $('player').hidden) load(); });
(window.CLIPS_READY ?? Promise.resolve()).then(load);
