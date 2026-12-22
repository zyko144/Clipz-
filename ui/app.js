// Interface de History Clips : accueil, galerie, jeux (avec leurs images), lecteur + découpe, Discord, compte, réglages.
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const size = (b) => (b >= 1e9 ? `${(b / 1e9).toFixed(1)} Go` : `${Math.max(1, Math.round(b / 1e6))} Mo`).replace('.', ',');
const when = (t) => new Date(t).toLocaleString('fr-FR', { dateStyle: 'medium', timeStyle: 'short' });
const sec = (s) => `${Number(s).toFixed(1).replace('.', ',')} s`;
const STEAM = (id, f) => `https://cdn.akamai.steamstatic.com/steam/apps/${id}/${f}`;
// Aperçu dans un navigateur (sans l'appli) : quelques clips d'exemple
const DEMO = {
  list: async () => [['Rocket League', 3], ['FiveM', 2], ['Fortnite', 1]].flatMap(([g, n], i) => Array.from({ length: n }, (_, k) => ({ marks: k === 1 ? [4, 12] : [], token: `${i}${k}`, game: g, name: i === 0 && k === 0 ? 'Rocket League 2026-12-13 23-41-07 (but)' : `${g} ${k + 1}`, at: Date.now() - (i * 3 + k) * 3_600_000, size: 42e6, image: false, fav: k === 0, url: '' }))),
  art: async () => ({ 'Rocket League': { img: STEAM(252950, 'header.jpg'), logo: STEAM(252950, 'logo.png'), hero: STEAM(252950, 'library_hero.jpg') }, FiveM: { img: STEAM(271590, 'header.jpg'), logo: STEAM(271590, 'logo.png'), hero: STEAM(271590, 'library_hero.jpg') }, Fortnite: {} }),
  settings: async () => ({ micClean: true, hotReplay: 'CommandOrControl+F8', rl: { state: 'on', me: 'Ath', ini: 'active' }, hotMark: 'F7', hotRec: 'F10', quality: 'ultra', codec: 'h264', session: null, replay: true, rec: 'on', inGame: 'Rocket League', seconds: 30, height: 1080, fps: 60, audio: true, sound: true, source: 'screen', onlyGame: true, gamePriority: true, maxGB: 0, theme: 'jaune', hotClip: 'F8', hotShot: 'F9', autostart: true, dir: 'C:\\Users\\toi\\Videos\\History Clips', version: 'démo' }),
  account: async () => ({ compte: { pseudo: 'Alex' } }), mobile: async () => ({ on: true, url: 'http://192.168.1.24:47321/m/k3y-secr3t/', qr: 'icon.png', web: 'https://history-clips.vercel.app', webQr: 'icon.png', away: 'on' }), setSettings: async () => ({ ok: true }), updGet: async () => ({ state: 'idle' }),
};
const api = new Proxy(window.hc ?? DEMO, { get: (t, k) => t[k] ?? (typeof k === 'string' && k.startsWith('on') ? () => {} : async () => null) });
const toast = (m) => { const t = $('toast'); t.textContent = String(m).replace(/^\p{Extended_Pictographic}\uFE0F?\s*/u, ''); t.hidden = false; clearTimeout(toast.t); toast.t = setTimeout(() => { t.hidden = true; }, 3200); };
const keyText = (a) => String(a ?? '').replace('CommandOrControl', 'Ctrl').replace('Shift', 'Maj').replace('PrintScreen', 'Impr. écran').split('+').map((k) => `<kbd>${esc(k)}</kbd>`).join('');
const hue = (g) => [...g].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 40);

let clips = []; let settings = {}; let art = {}; let view = 'home'; let game = null; let sortBy = 'new'; let cur = null; let compte = null;

// ---------- Icône et image d'un jeu ----------
const brandIcon = g => /^bureau$/i.test(g) ? 'brands/windows.svg' : /roblox/i.test(g) ? (/studio/i.test(g) ? 'brands/robloxstudio.svg' : 'brands/roblox.svg') : null;
function gico(g) {
  const brand = brandIcon(g);
  if (brand) return `<img class="gico brand-icon" src="${brand}" alt="">`;
  const a = art[g] ?? {};
  if (a.icon) return `<img class="gico" src="${esc(a.icon)}" alt="">`;
  // Image par-dessus la lettre : si elle ne charge pas, la lettre colorée reste
  return `<span class="gico" style="background:${a.img ? `url('${esc(a.img)}') center / cover, ` : ''}hsl(${hue(g)} 80% 60%)">${a.img ? '' : esc(g.slice(0, 1).toUpperCase())}</span>`;
}
const gamePlaceholder = g => brandIcon(g) ? `<img class="game-brand" src="${brandIcon(g)}" alt="">` : `<span class="gletter">${esc(g.slice(0, 1))}</span>`;
const gameBackground = g => /^bureau$/i.test(g) ? 'brands/windows-background.svg' : /roblox/i.test(g) ? 'brands/roblox-background.jpg' : art[g]?.img || clips.find(c => c.game === g && (c.thumb || c.image))?.thumb || clips.find(c => c.game === g && c.image)?.url;
// Jaquette verticale façon bibliothèque Steam ; sinon une image du jeu recadrée avec son nom dessus.
const gameCover = g => {
  const c = art[g]?.cover;
  if (c) return lazyImg(c, 'cover');
  const src = /roblox/i.test(g) ? 'brands/roblox-cover.jpg' : gameBackground(g);
  return `${src ? lazyImg(src, 'cover') : ''}<span class="cover-name">${brandIcon(g) ? `<img src="${brandIcon(g)}" alt="">` : ''}${esc(g)}</span>`;
};
const gamePicture = g => { const src = gameBackground(g); return src ? `<img class="game-backdrop" src="${esc(src)}" loading="lazy" decoding="async" alt=""><img class="game-picture" src="${esc(src)}" loading="lazy" decoding="async" alt="">` : gamePlaceholder(g); };
const gbg = g => `background:${gameBackground(g) ? `linear-gradient(#0006,#0006),url('${esc(gameBackground(g))}') center / cover, ` : ''}linear-gradient(135deg,hsl(${hue(g)} 70% 45%),#0b0e14)`;
function card(c) {
  if (c.pending) return `<button class="card glass pending" disabled aria-busy="true"><div class="thumb"></div><div class="info"><b>Clip pris · ${esc(c.stage)}</b><small class="meta">${gico(c.game)}<span>${esc(c.game)} · disponible à la fin de la sauvegarde</span></small></div></button>`;
  const poster = !c.url && art[c.game]?.img ? ` style="background-image:url('${esc(art[c.game].img)}')"` : '';
  return `<button class="card glass" data-t="${esc(c.token)}"><div class="thumb"${poster}>${c.thumb ? lazyImg(c.thumb) : ''}</div>
    <div class="info"><b>${c.fav ? '<svg class="star ico" viewBox="0 0 24 24"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>' : ''}${esc(c.name)}</b><small class="meta">${gico(c.game)}<span>${esc(c.game)} · ${shortWhen(c.at)} · ${size(c.size)}${c.image ? ' · 📸' : ''}${(() => { const k = /\((but|passe décisive|arrêt décisif|session)\)/i.exec(c.name)?.[1]; return k ? '' : c.marks?.length ? ` · 🔥 ${c.marks.length}` : ''; })()}</span></small></div></button>`;
}
// Date courte sur les cartes ; la page « Mes clips » range déjà par période.
const shortWhen = (t) => { const d = new Date(t), h = d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' }), n = daysAgo(t); return n === 0 ? h : n === 1 ? `hier ${h}` : `${d.toLocaleDateString('fr-FR', { day: 'numeric', month: 'short', ...(d.getFullYear() !== new Date().getFullYear() && { year: 'numeric' }) })} ${h}`; };
const daysAgo = (t) => Math.round((new Date().setHours(0, 0, 0, 0) - new Date(t).setHours(0, 0, 0, 0)) / 86_400_000);
const period = (t) => { const n = daysAgo(t); if (n <= 0) return 'Aujourd’hui'; if (n === 1) return 'Hier'; if (n < 7) return 'Cette semaine'; const m = new Date(t).toLocaleDateString('fr-FR', { month: 'long', year: 'numeric' }); return m[0].toUpperCase() + m.slice(1); };
function cards(l) {
  if (sortBy === 'big') return l.map(card).join('');
  let last = '';
  return l.map((c) => { const p = period(c.at), head = p !== last ? `<h2 class="period">${p}</h2>` : ''; last = p; return head + card(c); }).join('');
}
const emptyMsg = (t = 'Aucun clip ici pour l’instant') => `<div class="empty"><b>${t}</b>En jeu, appuie sur ${keyText(settings.hotClip ?? 'F8')} pour garder les ${settings.seconds ?? 30} dernières secondes.</div>`;
const games = () => [...new Set(clips.map((c) => c.game))].sort((a, b) => clips.filter((c) => c.game === b).length - clips.filter((c) => c.game === a).length);

// ---------- Images : chargées à l'approche de l'écran, libérées dès qu'elles en sortent ----------
const near = new IntersectionObserver((l) => { for (const { target: i, isIntersecting } of l) { if (!isIntersecting) i.removeAttribute('src'); else if (!i.src) i.src = i.dataset.src; } }, { root: $('main'), rootMargin: '300px' });
const lazyImg = (src, cls = '') => `<img${cls && ` class="${cls}"`} data-src="${esc(src)}" decoding="async" alt="">`;
// Même contenu = rien à refaire (pas d'images rechargées à chaque changement).
function put(el, html) {
  if (el.shown === html) return;
  el.querySelectorAll('img[data-src]').forEach((i) => near.unobserve(i));
  el.innerHTML = el.shown = html;
  el.querySelectorAll('img[data-src]').forEach((i) => near.observe(i));
}

// ---------- Chargement ----------
let artQueue = Promise.resolve(), loadGeneration = 0;
async function load() {
  const generation = ++loadGeneration;
  const listed = await api.list().catch(() => []) ?? [];
  if (generation !== loadGeneration) return;
  clips = listed;
  const gs = games();
  const missing = gs.filter((g) => !art[g]);
  // Afficher les clips immédiatement ; une seule recherche d’image à la fois en arrière-plan.
  for (const g of missing) {
    art[g] = {};
    artQueue = artQueue.then(async () => {
      Object.assign(art, await api.art([g]).catch(() => ({})) ?? {});
      paintLibrary();
    }).catch(() => {});
  }
  paintLibrary();
}
function paintLibrary() {
  const gs = games();
  $('games').innerHTML = gs.slice(0, 8).map((g) => `<button data-g="${esc(g)}" class="${view === 'game' && game === g ? 'on' : ''}">${gico(g)}${esc(g)}<em>${clips.filter((c) => c.game === g).length}</em></button>`).join('');
  $('nTout').textContent = clips.filter((c) => !c.image).length || '';
  $('nJeux').textContent = gs.length || '';
  $('nFavs').textContent = clips.filter((c) => c.fav).length || '';
  $('nCaps').textContent = clips.filter((c) => c.image).length || '';
  render();
}
function show(v, g = null) {
  view = v; game = g;
  document.querySelectorAll('.side [data-v]').forEach((b) => b.classList.toggle('on', b.dataset.v === v));
  document.querySelectorAll('#games [data-g]').forEach((b) => b.classList.toggle('on', v === 'game' && b.dataset.g === g));
  const panel = ['tout', 'favs', 'captures'].includes(v) ? 'list' : v;
  document.querySelectorAll('.view').forEach((s) => s.classList.toggle('on', s.id === `v-${panel}`));
  if (v === 'reglages') paintSettings();
  render(); $('main').scrollTop = 0;
}
function render() {
  const q = $('search').value.trim().toLowerCase();
  const day = (t) => { const d = new Date(t); return `${d.toLocaleDateString('fr-FR')} ${d.toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}`; };
  const match = (c) => !q || `${c.name} ${c.game} ${day(c.at)}`.toLowerCase().includes(q); // nom, jeu ou date (« 12/10 », « octobre », « samedi »)
  const sorted = (l) => [...l].sort((a, b) => (sortBy === 'old' ? a.at - b.at : sortBy === 'big' ? b.size - a.size : b.at - a.at));
  if (q && !['tout', 'favs', 'captures', 'game'].includes(view)) { show('tout'); return; }
  if (view === 'home') return renderHome();
  if (view === 'jeux') {
    put($('gamegrid'), games().filter((g) => !q || g.toLowerCase().includes(q)).map((g) => { const n = clips.filter((c) => c.game === g); return `<button class="gcard glass" data-g="${esc(g)}"><div class="gart" style="background:linear-gradient(160deg,hsl(${hue(g)} 60% 28%),#0c0d12)">${gameCover(g)}</div><div class="gmeta">${gico(g)}<span><b>${esc(g)}</b><small>${n.filter((c) => !c.image).length} clips · ${n.filter((c) => c.image).length} captures · ${size(n.reduce((t, c) => t + c.size, 0))}</small></span></div></button>`; }).join('') || emptyMsg('Aucun jeu pour l’instant'));
    return;
  }
  if (view === 'game') {
    const a = art[game] ?? {};
    const n = clips.filter((c) => c.game === game);
    $('ghero').setAttribute('style', a.hero || a.img ? `background:url('${esc(a.hero ?? a.img)}') center / cover, linear-gradient(135deg,hsl(${hue(game)} 70% 45%),#0b0e14)` : gbg(game));
    $('ghero').innerHTML = `<button class="back" data-v="jeux">‹ Jeux</button>${a.logo ? `<img class="glogo" src="${esc(a.logo)}" alt="${esc(game)}">` : `<h1>${esc(game)}</h1>`}<div class="gsub"><b>${n.filter((c) => !c.image).length}</b> clips · <b>${n.filter((c) => c.image).length}</b> captures<br><small>${size(n.reduce((t, c) => t + c.size, 0))}</small>${game === 'Bureau' || game === 'Montages' ? '' : `<br><button type="button" class="btn sm" id="gSet">${perGameLabel(game)}</button>`}</div>`;
    put($('ggrid'), cards(sorted(n.filter(match))) || emptyMsg());
    return;
  }
  if (['tout', 'favs', 'captures'].includes(view)) {
    for (const id of ['goalsBtn', 'bestOfBtn', 'montageBtn', 'statsBtn']) $(id).hidden = view === 'captures'; // réservés aux vidéos
    $('listTitle').textContent = { tout: 'Mes clips', favs: 'Favoris', captures: 'Captures' }[view];
    const l = clips.filter((c) => (view === 'tout' ? !c.image || q : view === 'favs' ? c.fav : c.image)).filter(match);
    put($('grid'), cards(sorted(l)) || (q ? '<div class="empty"><b>Aucun résultat</b>Essaie un nom de jeu, de clip ou une date (« octobre », « 12/10 »).</div>' : view === 'favs' ? '<div class="empty"><b>Aucun favori</b>Ouvre un clip et clique sur l’étoile pour le retrouver ici.</div>' : view === 'captures' ? `<div class="empty"><b>Aucune capture</b>En jeu, appuie sur ${keyText(settings.hotShot ?? 'F9')} pour prendre une image.</div>` : emptyMsg()));
  }
}
// ---------- Réglages propres à un jeu : ce qui est vide suit les réglages généraux ----------
const gameOpt = (g, k) => settings.perGame?.[g]?.[k] ?? settings[k];
const heightText = (h) => (Number(h) ? `${h}p` : 'Native');
function perGameLabel(g) {
  const o = settings.perGame?.[g];
  return o ? [o.seconds && `${o.seconds} s`, o.height != null && heightText(o.height), o.quality && { ultra: 'Ultra', high: 'Détails élevés', standard: 'Standard' }[o.quality]].filter(Boolean).join(' · ') : 'Réglages du jeu';
}
function gameSettings(g) {
  const o = settings.perGame?.[g] ?? {};
  // Mêmes choix que les réglages généraux
  const pick = (id, label, k) => { const src = $(id); const now = [...src.options].find((x) => x.value === String(settings[k]))?.textContent.replace(/ [(·].*/, '') ?? ''; return `<div class="row"><span>${label}</span><select id="pg-${k}"><option value="">Comme partout (${esc(now)})</option>${[...src.options].map((x) => `<option value="${esc(x.value)}"${String(o[k] ?? '') === x.value ? ' selected' : ''}>${esc(x.textContent)}</option>`).join('')}</select></div>`; };
  ask(esc(g), `<p class="fine">Appliqués tout seuls dès que tu lances ce jeu.</p>${pick('sSeconds', 'Durée d’un clip', 'seconds')}${pick('sHeight', 'Qualité', 'height')}${pick('sQuality', 'Compression', 'quality')}`, async () => {
    const v = (k) => $(`pg-${k}`).value, n = (k) => (v(k) === '' ? null : Number(v(k)));
    await setP({ perGame: { game: g, seconds: n('seconds'), height: n('height'), quality: v('quality') || null } }, `✅ Réglages de ${g} enregistrés`);
  });
}
function renderHome() {
  const perRow = Math.max(1, Math.floor((($('v-home').clientWidth || 1200) + 18) / 288)); // deux rangées pleines, jamais de trou
  const vids = clips.filter((c) => !c.image); const rec = settings.rec ?? 'off'; const on = rec === 'on'; const wait = rec === 'wait';
  const err = String(rec).startsWith('error') ? rec.slice(6) : '';
  const g = settings.inGame; const top = games()[0];
  const bg = art[g ?? top]?.hero ?? art[g ?? top]?.img;
  $('backdrop').style.backgroundImage = bg ? `url('${bg.replace(/'/g, '%27')}')` : '';
  put($('v-home'), `<section class="hero glass">${bg ? `<div class="hbg" style="background-image:url('${esc(bg)}')"></div>` : ''}<div class="recdot ${on ? 'on' : wait ? 'wait' : ''}"><i></i></div>
    <div class="herotxt"><h2>${on ? `Replay actif${g ? ` sur ${esc(g)}` : ''}` : wait ? 'Prêt, en attente d’un jeu' : settings.replay ? 'Replay en démarrage…' : 'Replay en pause'}</h2>
    <p>${wait ? 'Le replay démarre tout seul dès qu’un jeu passe en plein écran.' : `${keyText(settings.hotClip)} garde les ${gameOpt(g, 'seconds')} dernières secondes, ${keyText(settings.hotShot)} prend une capture.`}</p>
    <p class="fine">${settings.source === 'game' ? 'Le jeu seulement' : 'Écran entier'}, ${heightText(gameOpt(g, 'height'))} à ${settings.fps} images/s${settings.audio ? '' : ', sans le son'}</p>${err ? `<p class="err">⚠ L’enregistrement n’a pas démarré : ${esc(err)}</p>` : ''}${settings.noAudio && on ? '<p class="err">🔇 Windows ne donne pas le son du PC : vérifie ta sortie audio par défaut (Paramètres Windows › Son) puis redémarre Clipz.</p>' : ''}${settings.noMic && on ? '<p class="err">🎙 Micro indisponible : vérifie son branchement et son autorisation Windows, puis relance le replay.</p>' : ''}</div>
    <div class="heroact"><button type="button" class="btn" data-act="toggle">${settings.replay ? '⏸ Pause' : '▶ Activer'}</button><button type="button" class="btn" data-v="reglages">⚙ Réglages</button></div></section>
  <div class="row-head"><h2>Derniers clips</h2><small class="hint">${vids.length} clip${vids.length > 1 ? 's' : ''}, ${size(clips.reduce((t, c) => t + c.size, 0))} sur le disque</small>${vids.length > perRow * 2 ? '<button class="seeall" data-v="tout">Voir tout ›</button>' : ''}</div><div class="grid">${vids.slice(0, perRow * 2).map((c) => card(c)).join('') || emptyMsg()}</div>
  ${games().length ? `<div class="row-head"><h2>Tes jeux</h2><button class="seeall" data-v="jeux">Voir tout ›</button></div><div class="gamegrid">${games().slice(0, 6).map((x) => `<button class="gcard glass" data-g="${esc(x)}"><div class="gart" style="background:linear-gradient(160deg,hsl(${hue(x)} 60% 28%),#0c0d12)">${gameCover(x)}</div><div class="gmeta">${gico(x)}<span><b>${esc(x)}</b><small>${clips.filter((c) => c.game === x).length} fichiers</small></span></div></button>`).join('')}</div>` : ''}`);
}

// ---------- Navigation (un seul écouteur pour tous les clics) ----------
document.addEventListener('click', (e) => {
  const t = e.target;
  if (t.closest('[data-close]')) return t.closest('dialog').close();
  const w = t.closest('[data-win]'); if (w) return api.win(w.dataset.win);
  const v = t.closest('[data-v]'); if (v) return show(v.dataset.v);
  const g = t.closest('[data-g]'); if (g) return show('game', g.dataset.g);
  const c = t.closest('[data-t]');
  if (c && sel && !c.closest('dialog')) { const t2 = c.dataset.t; if (sel.has(t2)) sel.delete(t2); else sel.add(t2); return paintSel(); }
  if (c && picks && !c.closest('dialog')) { const k = picks.indexOf(c.dataset.t); if (k >= 0) picks.splice(k, 1); else picks.push(c.dataset.t); return paintPicks(); }
  if (c) return openViewer(clips.find((x) => x.token === c.dataset.t));
  if (t.closest('#gSet')) return gameSettings(game);
  const s = t.closest('#sort [data-s]'); if (s) { sortBy = s.dataset.s; document.querySelectorAll('#sort button').forEach((b) => b.classList.toggle('on', b === s)); return render(); }
  const act = t.closest('[data-act]')?.dataset.act;
  if (act === 'toggle') setP({ replay: !settings.replay }, settings.replay ? '⏸ Replay en pause' : '🔴 Replay actif');
});
$('search').addEventListener('input', render);
addEventListener('resize', () => { if (view === 'home') { clearTimeout(render.t); render.t = setTimeout(render, 150); } });
// Logo du jeu introuvable : on affiche son nom à la place
document.addEventListener('error', (e) => { if (e.target.classList?.contains('glogo')) e.target.outerHTML = `<h1>${esc(e.target.alt)}</h1>`; }, true);
// Survol : la vidéo n'est chargée que sur la carte survolée (une seule à la fois), puis libérée
$('main').addEventListener('mouseover', (e) => {
  const card = e.target.closest('.card'); if (!card || card.querySelector('video')) return;
  const c = clips.find((x) => x.token === card.dataset.t); if (!c || c.image || !c.url || clipBusy.has(c.token)) return;
  const v = document.createElement('video'); v.muted = true; v.loop = true; v.src = c.url; v.play().catch(() => {});
  card.querySelector('.thumb').prepend(v);
});
$('main').addEventListener('mouseout', (e) => { const card = e.target.closest('.card'); const v = card?.querySelector('video'); if (v && !card.contains(e.relatedTarget)) { v.pause(); v.removeAttribute('src'); v.load(); v.remove(); } });
$('saveNow')?.addEventListener('click', async () => {
  if ($('saveNow').disabled) return; $('saveNow').disabled = true; toast('🎬 Clip en cours d’enregistrement…');
  try { const r = await api.saveNow(); if (r) toast(r.ok ? '🎬 Clip enregistré' : r.error ?? 'Clip pas encore prêt'); }
  catch (e) { toast(`Clip non enregistré : ${e.message}`); }
  finally { $('saveNow').disabled = false; }
});
$('profile').addEventListener('click', () => (compte ? (show('reglages'), pane('acct')) : openAuth()));
api.onChanged(async () => { settings = await api.settings() ?? settings; paintPill(); load(); });
api.onFocus((f) => document.body.classList.toggle('idle', !f));
api.onCaptureStats?.(stats => {
  $('captureStats').textContent = stats ? `Encodeur : ${Math.round(stats.fps)} i/s mesurées (cible ${stats.target}) · ${stats.duplicates} images répétées sur le dernier relevé` : 'La cadence mesurée apparaît pendant la capture native.';
});
api.onMax((m) => { const b = document.querySelector('[data-win=max]'); b.innerHTML = m ? '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="5" y="9" width="10" height="10" rx="2"/><path d="M9 9V7a2 2 0 0 1 2-2h6a2 2 0 0 1 2 2v6a2 2 0 0 1-2 2h-2"/></svg>' : '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="2"/></svg>'; b.title = m ? 'Restaurer' : 'Agrandir'; });

// ---------- Lecteur + découpe ----------
function openViewer(c) {
  if (!c || c.pending) return;
  releaseClipMedia(); cur = c;
  $('vStatus').hidden = true;
  $('vTitle').textContent = c.name; $('vSub').textContent = [c.game, when(c.at), c.size ? size(c.size) : ''].filter(Boolean).join(' · ');
  $('vStage').style.removeProperty('--ar');
  $('vImg').hidden = !c.image; $('vVideo').hidden = c.image; $('trim').hidden = c.image; $('doTrim').hidden = c.image; $('tSel').hidden = c.image; $('vExport').hidden = c.image; $('vCopy').hidden = !c.image;   $('vVertical').hidden = c.image; document.querySelectorAll('.vgroup')[1].hidden = c.image;
  if (c.image) $('vImg').src = c.url; else { $('vVideo').src = c.url; $('vVideo').load(); $('vVideo').play().catch(e => { if (cur === c && e.name !== 'AbortError') { $('vStatus').hidden = false; $('vStatus').textContent = 'Clique sur Lecture. Si le clip reste bloqué, ouvre-le depuis son dossier ou réessaie sa réparation.'; } }); }
  $('vFav').classList.toggle('on', Boolean(c.fav));
  $('viewer').showModal();
  $('vSon').hidden = true;
  if (!c.image) api.soundInfo(c.token).then((r) => { if (!r?.ok || cur !== c) return; $('sonMic').value = r.mic; $('sonGame').value = r.game; paintSon(); $('sonSave').hidden = true; $('vSon').hidden = false; }).catch(() => {});
}
// ---------- Voix et jeu : deux curseurs, écoutés en direct puis écrits dans le clip ----------
let son = null; // { audio, gains, ctx } pendant l'écoute du mélange
function paintSon() {
  for (const [i, o, k] of [['sonMic', 'oSonMic', 'mic'], ['sonGame', 'oSonGame', 'game']]) { $(o).textContent = `${$(i).value} %`; if (son?.gains) son.gains[k].gain.value = $(i).value / 100; }
}
function stopSon() { if (!son) return; const s = son; son = null; for (const a of Object.values(s.audio ?? {})) releaseVideo(a); s.ctx?.close(); $('vVideo').muted = false; }
function syncSon() {
  if (!son?.audio) return;
  $('vVideo').muted = true; // le son vient des deux pistes
  for (const a of Object.values(son.audio)) {
    if (!a.seeking && Math.abs(a.currentTime - $('vVideo').currentTime) > 0.12) a.currentTime = $('vVideo').currentTime;
    a.playbackRate = $('vVideo').playbackRate;
    if ($('vVideo').paused || $('vVideo').seeking) a.pause(); else a.play().catch(() => {});
  }
}
async function startSon() {
  const c = cur, me = son = {};
  const r = await clipAction(c, () => api.soundStems(c.token));
  if (son !== me) return;
  if (!r?.ok) { son = null; return; } // sans écoute en direct, l'enregistrement marche quand même
  const ctx = new AudioContext(); const audio = {}, gains = {};
  for (const k of ['mic', 'game']) {
    const a = new Audio(); a.crossOrigin = 'anonymous'; a.src = `${r[k]}?v=${Date.now()}`; audio[k] = a;
    gains[k] = ctx.createGain(); ctx.createMediaElementSource(a).connect(gains[k]).connect(ctx.destination);
  }
  Object.assign(me, { ctx, audio, gains }); paintSon(); syncSon();
}
for (const id of ['sonMic', 'sonGame']) $(id).addEventListener('input', () => { if (!son) startSon(); $('sonSave').hidden = false; paintSon(); });
for (const ev of ['play', 'pause', 'seeked', 'seeking', 'ratechange', 'timeupdate']) $('vVideo').addEventListener(ev, syncSon);
$('sonSave').addEventListener('click', async () => {
  const c = cur, at = $('vVideo').currentTime, game = Number($('sonGame').value), mic = Number($('sonMic').value);
  $('sonSave').disabled = true; toast('Enregistrement du son…');
  releaseClipMedia(); // le fichier doit être libre pour être remplacé
  const r = await clipAction(c, () => api.soundSave(c.token, game, mic));
  $('sonSave').disabled = false; toast(r?.ok ? '✅ Son du clip enregistré' : r?.error ?? 'Son non modifié');
  if (cur === c && $('viewer').open) { openViewer(c); $('vVideo').addEventListener('loadedmetadata', () => { $('vVideo').currentTime = at; }, { once: true }); }
});
// ---------- Découpe : timeline avec poignées, bande d'images, lecture de la sélection ----------
const V = $('vVideo');
let filmGeneration = 0; const clipBusy = new Set(), previewVideos = new Set();
function releaseVideo(v) { v.pause(); v.removeAttribute('src'); v.load(); }
function releaseClipMedia() {
  stopSon();
  filmGeneration++;
  for (const v of previewVideos) releaseVideo(v);
  previewVideos.clear();
  document.querySelectorAll('.card video').forEach(v => { releaseVideo(v); v.remove(); });
  releaseVideo(V);
}
async function clipAction(c, fn) {
  if (!c || clipBusy.has(c.token)) return null;
  clipBusy.add(c.token);
  try { return await fn(); }
  catch (e) { toast(`Impossible : ${e.message ?? 'réessaie dans un instant'}`); return null; }
  finally { clipBusy.delete(c.token); }
}
let dur = 0; let tA = 0; let tB = 0; let selPlay = false;
const selLabel = (on) => { if ($('playSel')) $('playSel').innerHTML = on ? '<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><rect x="14" y="4" width="4" height="16" rx="1"/><rect x="6" y="4" width="4" height="16" rx="1"/></svg><span>Pause</span>' : '<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><polygon points="6 3 20 12 6 21 6 3"/></svg><span>Lire la sélection</span>'; };
const pct = (t) => `${dur ? (t / dur) * 100 : 0}%`;
function paintTrim() {
  $('tlSel').style.left = pct(tA); $('tlSel').style.width = `calc(${pct(tB)} - ${pct(tA)})`;
  $('shadeL').style.width = pct(tA); $('shadeR').style.width = `calc(100% - ${pct(tB)})`;
  $('tSel').textContent = `Sélection : ${sec(tB - tA)}`;
}
const setA = (t) => { tA = Math.max(0, Math.min(t, tB - 0.5)); paintTrim(); };
const setB = (t) => { tB = Math.min(dur, Math.max(t, tA + 0.5)); paintTrim(); };
// Clip illisible (souvent un ancien replay aux horodatages abîmés) : réparé tout seul puis rouvert
const repaired = new Set();
V.addEventListener('error', async () => {
  const c = cur;
  if (!c || c.image || !V.getAttribute('src') || repaired.has(c.token)) return;
  repaired.add(c.token); releaseClipMedia();
  $('vStatus').hidden = false; $('vStatus').textContent = 'Réparation du clip en cours… L’original est conservé.';
  const r = await clipAction(c, () => api.repair(c.token));
  if (cur !== c || !$('viewer').open) return;
  if (!r?.ok) { $('vStatus').textContent = r?.error ?? 'Ce clip ne peut pas être lu. Son fichier original est conservé.'; return; }
  await load(); const fixed = clips.find(x => x.token === r.token);
  if (fixed && cur === c && $('viewer').open) { repaired.add(fixed.token); openViewer(fixed); toast('✅ Copie réparée créée'); }
});
// Le lecteur prend le format exact de la vidéo : aucune bande noire autour.
const fitStage = (w, h) => { if (w && h) $('vStage').style.setProperty('--ar', String(w / h)); };
$('vImg').addEventListener('load', () => fitStage($('vImg').naturalWidth, $('vImg').naturalHeight));
V.addEventListener('loadedmetadata', () => { fitStage(V.videoWidth, V.videoHeight); dur = Number.isFinite(V.duration) ? V.duration : 0; tA = 0; tB = dur; paintTrim(); filmstrip(cur); paintMarks(); });
// Marqueurs posés en jeu (touche F7) : repères sur la timeline, clic = on y va
function paintMarks() { $('tl').querySelectorAll('.mk').forEach((x) => x.remove()); for (const b of cur?.marks ?? []) { const t = dur - b; if (t >= 0 && t <= dur) $('tl').insertAdjacentHTML('beforeend', `<button type="button" class="mk" style="left:${pct(t)}" data-mk="${t}" title="Marqueur à ${sec(t)}"></button>`); } }
$('tl').addEventListener('pointerdown', (e) => { const m = e.target.closest('[data-mk]'); if (m) { e.stopPropagation(); V.currentTime = Number(m.dataset.mk); } }, true);
V.addEventListener('timeupdate', () => {
  $('tlPh').style.left = pct(V.currentTime);
  if (selPlay && V.currentTime >= tB) { V.pause(); V.currentTime = tA; selPlay = false; selLabel(false); }
});
// Bande d'images : 10 vignettes prises dans la vidéo
async function filmstrip(c) {
  const gen = ++filmGeneration, strip = $('strip'); strip.innerHTML = '';
  if (!c?.url || !dur) return;
  const duration = dur, v = document.createElement('video'); v.muted = true; v.preload = 'auto';
  previewVideos.add(v);
  const ready = (event, action) => new Promise(resolve => {
    const done = () => { clearTimeout(timer); v.removeEventListener(event, done); v.removeEventListener('error', done); resolve(); };
    const timer = setTimeout(done, 2000); v.addEventListener(event, done, { once: true }); v.addEventListener('error', done, { once: true }); action();
  });
  try {
    await ready('loadeddata', () => { v.src = c.url; });
    for (let i = 0; i < 10 && gen === filmGeneration && cur === c && v.readyState >= 2; i++) {
      await ready('seeked', () => { v.currentTime = duration * (i + 0.5) / 10; });
      if (gen !== filmGeneration || cur !== c || v.readyState < 2) break;
      const cv = document.createElement('canvas'); cv.width = 160; cv.height = 90;
      cv.getContext('2d').drawImage(v, 0, 0, 160, 90); strip.append(cv);
    }
  } catch { /* La lecture reste utilisable si les vignettes ne sont pas disponibles. */ }
  finally { releaseVideo(v); previewVideos.delete(v); }
}
// Glisser : une poignée, toute la sélection, ou un clic pour placer la lecture
// Glisser : une poignée, toute la sélection, ou un simple clic pour placer la lecture (même dans la sélection).
// La vidéo ne suit qu'une fois par image affichée (pas à chaque mouvement de souris) : glissé fluide, sans à-coups.
let seekTo = null;
const seek = (t) => { if (seekTo == null) requestAnimationFrame(() => { if (seekTo != null) V.currentTime = seekTo; seekTo = null; }); seekTo = t; };
$('tl').addEventListener('pointerdown', (e) => {
  if (!dur || e.button !== 0) return;
  e.preventDefault();
  const tl = $('tl'); const r = tl.getBoundingClientRect(); const at = (x) => Math.max(0, Math.min(dur, ((x - r.left) / r.width) * dur));
  const h = e.target.closest('[data-h]')?.dataset.h; const onSel = !h && e.target.closest('#tlSel'); const x0 = e.clientX; const t0 = at(x0); const a0 = tA; const b0 = tB;
  let moved = false;
  tl.setPointerCapture(e.pointerId); tl.classList.add('dragging');
  if (!h && !onSel) { seek(t0); }
  const move = (ev) => {
    if (!moved && Math.abs(ev.clientX - x0) < 4) return; // petit tremblement = simple clic
    moved = true;
    const t = at(ev.clientX);
    if (h === 'a') { setA(t); seek(tA); } else if (h === 'b') { setB(t); seek(tB); }
    else if (onSel) { const d = Math.max(-a0, Math.min(dur - b0, t - t0)); tA = a0 + d; tB = b0 + d; paintTrim(); seek(tA); }
    else seek(t);
  };
  const up = () => {
    tl.classList.remove('dragging');
    if (!moved && onSel) seek(t0); // clic dans la sélection : on se place là
    tl.removeEventListener('pointermove', move); tl.removeEventListener('pointerup', up); tl.removeEventListener('pointercancel', up);
  };
  tl.addEventListener('pointermove', move); tl.addEventListener('pointerup', up); tl.addEventListener('pointercancel', up);
});
$('setA')?.addEventListener('click', () => setA(V.currentTime));
$('setB')?.addEventListener('click', () => setB(V.currentTime));
$('resetSel')?.addEventListener('click', () => { tA = 0; tB = dur; paintTrim(); });
$('playSel')?.addEventListener('click', () => {
  if (selPlay) { V.pause(); selPlay = false; selLabel(false); return; }
  V.currentTime = tA; V.play().catch(() => {}); selPlay = true; selLabel(true);
});
document.addEventListener('keydown', (e) => {
  if (!$('viewer').open || cur?.image || e.target.matches('input, textarea')) return;
  if (e.key === 'i' || e.key === 'I') setA(V.currentTime);
  else if (e.key === 'o' || e.key === 'O') setB(V.currentTime);
  else if (e.key === ' ') { e.preventDefault(); V.paused ? V.play().catch(() => {}) : V.pause(); }
  else if (e.key === 'ArrowLeft') V.currentTime = Math.max(0, V.currentTime - (e.shiftKey ? 1 : 0.1));
  else if (e.key === 'ArrowRight') V.currentTime = Math.min(dur, V.currentTime + (e.shiftKey ? 1 : 0.1));
});
V.addEventListener('dblclick', () => V.requestFullscreen?.().catch(() => {}));
// Valider : nouveau clip ou à la place de l'original
$('doTrim').addEventListener('click', () => {
  if (!dur || (tA < 0.05 && tB > dur - 0.05)) return toast('Déplace les poignées pour choisir le passage à garder.');
  ask(`✂ Garder ${sec(tB - tA)}`, `<p class="fine">De ${sec(tA)} à ${sec(tB)}. Comment l’enregistrer ?</p><div class="choice"><button type="button" class="btn play" data-to="new">💾 Nouveau clip<small>l’original reste intact</small></button><button type="button" class="btn" data-to="replace">♻ Remplacer l’original<small>l’ancien part à la corbeille</small></button></div>`, null, async (mode) => {
    toast('✂ Découpe en cours…');
    const c = cur, start = tA, end = tB;
    if (mode === 'replace') releaseClipMedia();
    const r = await clipAction(c, () => api.trim(c.token, start, end, mode));
    if (!r?.ok) { if (mode === 'replace' && cur === c) openViewer(c); return toast(r?.error ?? 'Découpe impossible'); }
    toast(mode === 'replace' ? '♻ Clip remplacé par le passage choisi' : '💾 Nouveau clip enregistré');
    if (mode === 'replace') $('viewer').close();
    load();
  });
});
$('vFav').addEventListener('click', async () => { cur.fav = await api.fav(cur.token); $('vFav').classList.toggle('on', Boolean(cur.fav)); toast(cur.fav ? '⭐ Ajouté aux favoris' : 'Retiré des favoris'); load(); });
$('vRename').addEventListener('click', () => ask('✏ Renommer le clip', `<input type="text" id="mName" maxlength="80" value="${esc(cur.name)}">`, async () => { await api.rename(cur.token, $('mName').value); $('vTitle').textContent = $('mName').value || cur.name; load(); }));
$('vFolder').addEventListener('click', () => api.open(cur.token, 'folder'));
$('vCopy').addEventListener('click', async () => toast((await api.copy(cur.token)) ? '📋 Image copiée' : 'Copie impossible'));
$('vExport').addEventListener('click', async () => { toast('⬇ Export en MP4…'); const c = cur; const r = await clipAction(c, () => api.exportMp4(c.token)); if (!r?.cancelled) toast(r?.ok ? '⬇ Exporté en MP4' : r?.error ?? 'Export impossible'); });
// Suppression : notre propre fenêtre de confirmation (plus l'alerte Windows)
function confirmDelete(c, after) {
  ask('🗑 Supprimer ce clip ?', `<p class="fine">« ${esc(c.name)} » part dans la corbeille : tu peux encore le récupérer.</p><div class="choice"><button type="button" class="btn danger" data-to="yes">🗑 Supprimer</button><button type="button" class="btn" data-to="no">Annuler</button></div>`, null, async (v) => {
    if (v !== 'yes') return;
    await clipAction(c, async () => {
      releaseClipMedia();
      const r = await api.remove(c.token).catch(e => ({ ok: false, error: e.message }));
      if (r?.ok || r === true) { toast('🗑 Clip supprimé'); after?.(); await load(); }
      else { if ($('viewer').open && cur === c) openViewer(c); toast(r?.error ?? 'Suppression impossible'); }
    });
  });
}
$('vDelete').addEventListener('click', () => confirmDelete(cur, () => $('viewer').close()));
$('viewer').addEventListener('close', () => { releaseClipMedia(); cur = null; });

// ---------- Discord ----------
$('vDiscord')?.addEventListener('click', () => shareDiscord(cur));
// Envoi : serveur History Clips, un autre serveur où le bot est (salon « clips-history »), ou en privé à un ami
async function shareDiscord(c) {
  if (!c) return;
  if (!compte) { toast('Connecte ton compte History pour envoyer sur Discord'); return openAuth(); }
  const [amis, servs] = await Promise.all([api.friends().catch(() => []), api.servers().catch(() => [])]);
  const sv = (servs ?? []).map((g) => `<button type="button" class="btn ${g.home ? 'play' : ''}" data-to="g:${esc(g.id)}">${g.icon ? `<img src="${esc(g.icon)}" alt="" class="gicon">` : '📢'} ${g.home ? 'Serveur History Clips' : `${esc(g.name)} <small>· salon clips-history</small>`}</button>`).join('');
  ask('📤 Envoyer sur Discord', `<div class="pick">${sv || '<button type="button" class="btn play" data-to="">📢 Serveur History Clips</button>'}${(amis ?? []).map((a) => `<button type="button" class="btn ghost" data-to="${esc(a.id)}">💬 En privé à ${esc(a.pseudo)}</button><button type="button" class="btn ghost" data-to="h:${esc(a.id)}">📨 Message History à ${esc(a.pseudo)}</button>`).join('')}</div><p class="fine">Pour partager sur un autre serveur, ajoute le bot History Clips dessus : il crée tout seul le salon <b>clips-history</b>. Ton compte Discord doit être lié dans History Launcher.</p>`, null, async (to) => {
    toast('📤 Envoi du clip…');
    const r = await clipAction(c, () => to.startsWith('h:') ? api.toFriend(c.token, to.slice(2)) : to.startsWith('g:') ? api.discord(c.token, '', to.slice(2)) : api.discord(c.token, to));
    toast(r?.ok ? (to.startsWith('h:') ? '✅ Clip envoyé à ton ami dans History' : '✅ Clip envoyé sur Discord') : r?.error ?? 'Envoi impossible');
  });
}

// ---------- Vertical (TikTok, Shorts) et lien de partage ----------
function vertical(c) {
  ask('📱 Exporter en vertical (9:16)', '<div class="choice"><button type="button" class="btn play" data-to="flou">🌫 Image entière<small>sur un fond flouté</small></button><button type="button" class="btn" data-to="zoom">🔍 Zoom au centre<small>plein écran, bords coupés</small></button></div>', null, async (mode) => {
    toast('📱 Export vertical en cours…');
    const r = await clipAction(c, () => api.vertical(c.token, mode)); toast(r?.ok ? '📱 Clip vertical prêt (dans le même dossier)' : r?.error ?? 'Export impossible'); if (r?.ok) load();
  });
}
async function shareLink(c) {
  if (!compte) { toast('Connecte ton compte History pour créer un lien'); return openAuth(); }
  toast('🔗 Mise en ligne du clip…');
  const r = await clipAction(c, () => api.link(c.token));
  toast(r?.ok ? '🔗 Lien copié ! Colle-le où tu veux (valable 7 jours)' : r?.error ?? 'Lien impossible');
}
$('vVertical').addEventListener('click', () => vertical(cur));
$('vGif')?.addEventListener('click', async () => {
  const c = cur, full = !dur || (tA < 0.05 && tB > dur - 0.05);
  toast(full ? '🎞 GIF des 15 premières secondes… (choisis un passage avec les poignées pour le viser)' : '🎞 Création du GIF…');
  const r = await clipAction(c, () => api.gif(c.token, full ? 0 : tA, full ? null : tB));
  toast(r?.ok ? '🎞 GIF prêt (dans le même dossier)' : r?.error ?? 'GIF impossible');
});
$('vCompress')?.addEventListener('click', async () => {
  const c = cur; toast('🗜 Compression pour Discord…');
  const r = await clipAction(c, () => api.compress(c.token));
  toast(r?.ok ? `🗜 Version Discord prête : ${String(r.mb ?? '').replace('.', ',')} Mo` : r?.error ?? 'Compression impossible'); if (r?.ok) load();
});
$('vLink').addEventListener('click', () => shareLink(cur));

// ---------- Sélection : cocher plusieurs clips pour les supprimer d'un coup ----------
let sel = null;
function paintSel() {
  document.body.classList.toggle('selecting', Boolean(sel)); $('selBar').hidden = !sel;
  document.querySelectorAll('.card').forEach((c) => c.classList.toggle('chosen', Boolean(sel?.has(c.dataset.t))));
  if (!sel) return;
  const n = sel.size; $('selCount').textContent = `${n} clip${n > 1 ? 's' : ''} sélectionné${n > 1 ? 's' : ''}`; $('selDelete').disabled = !n;
}
$('selectBtn').addEventListener('click', () => { picks = null; paintPicks(); sel = sel ? null : new Set(); paintSel(); });
$('selCancel').addEventListener('click', () => { sel = null; paintSel(); });
addEventListener('keydown', (e) => { if (e.key === 'Escape' && sel && !document.querySelector('dialog[open]')) { sel = null; paintSel(); } });
$('selDelete').addEventListener('click', () => {
  const list = [...(sel ?? [])]; if (!list.length) return;
  ask(`🗑 Supprimer ${list.length} clip${list.length > 1 ? 's' : ''} ?`, `<p class="fine">Ils partent dans la corbeille : tu peux encore les récupérer.</p><div class="choice"><button type="button" class="btn danger" data-to="yes">🗑 Supprimer</button><button type="button" class="btn" data-to="no">Annuler</button></div>`, null, async (v) => {
    if (v !== 'yes') return;
    sel = null; paintSel(); releaseClipMedia(); toast('🗑 Suppression…');
    let ok = 0;
    for (const t of list) { const r = await api.remove(t).catch(() => null); if (r?.ok || r === true) ok++; }
    toast(ok === list.length ? `🗑 ${ok} clip${ok > 1 ? 's' : ''} supprimé${ok > 1 ? 's' : ''}` : `🗑 ${ok} sur ${list.length} supprimés (les autres sont en cours d’utilisation)`);
    load();
  });
});

// ---------- Montage : choisir plusieurs clips dans l'ordre, puis les assembler ----------
let picks = null;
function paintPicks() {
  document.body.classList.toggle('picking', Boolean(picks)); $('montageBar').hidden = !picks;
  document.querySelectorAll('.card .pickn').forEach((x) => x.remove());
  if (!picks) return;
  picks.forEach((t, i) => document.querySelector(`.card[data-t="${CSS.escape(t)}"] .thumb`)?.insertAdjacentHTML('beforeend', `<span class="pickn">${i + 1}</span>`));
  $('montageCount').textContent = `${picks.length} clip${picks.length > 1 ? 's' : ''} choisi${picks.length > 1 ? 's' : ''}`;
}
$('montageBtn').addEventListener('click', () => { sel = null; paintSel(); picks = picks ? null : []; paintPicks(); if (picks) toast('🎞 Clique sur les clips à assembler, dans l’ordre'); });
$('montageCancel').addEventListener('click', () => { picks = null; paintPicks(); });
$('duoGo').addEventListener('click', async () => {
  if (picks?.length !== 2) return toast('Choisis exactement 2 clips (ton point de vue et celui de ton pote).');
  const [a, b] = picks; picks = null; paintPicks(); toast('🆚 Fusion côte à côte en cours…');
  const r = await clipAction({ token: 'montage' }, () => api.duo(a, b)); toast(r?.ok ? '🆚 Clip côte à côte prêt : dossier « Montages »' : r?.error ?? 'Fusion impossible'); if (r?.ok) load();
});
$('statsBtn').addEventListener('click', async () => {
  const r = await api.stats();
  ask('📊 Vues de tes liens', r?.liens?.length ? `<div class="pick">${r.liens.map((l) => `<div class="statrow"><b>${esc(l.nom ?? l.jeu ?? 'Clip')}</b><span>${esc(l.jeu ?? '')}</span><em>👁 ${l.vues}</em><small>jusqu’au ${new Date(l.exp).toLocaleDateString('fr-FR')}</small></div>`).join('')}</div>` : `<p class="fine">${esc(r?.error ?? 'Aucun lien actif : « 🔗 Lien » sur un clip crée une page à partager (7 jours).')}</p>`);
});
$('montageGo').addEventListener('click', async () => {
  if ((picks?.length ?? 0) < 2) return toast('Choisis au moins 2 clips.');
  const list = picks; picks = null; paintPicks(); toast(`🎞 Montage de ${list.length} clips en cours…`);
  const r = await clipAction({token: 'montage'}, () => api.montage(list)); toast(r?.ok ? '🎞 Montage prêt : dossier « Montages »' : r?.error ?? 'Montage impossible'); if (r?.ok) load();
});

// Best-of de la semaine : favoris des 7 derniers jours (sinon les 6 derniers clips), assemblés en une vidéo
// Montage des buts : un bouton, les 12 s avant chaque but des clips affichés, bout à bout.
$('goalsBtn').addEventListener('click', async () => {
  const list = clips.filter((c) => !c.image && !c.pending && c.marks?.length && (view !== 'game' || c.game === game)).slice(0, 30).map((c) => c.token);
  if (!list.length) return toast('Aucun but dans ces clips pour l’instant.');
  toast(`⚽ Montage des buts de ${list.length} clip${list.length > 1 ? 's' : ''} en cours…`);
  const r = await clipAction({ token: 'montage' }, () => api.goals(list)); toast(r?.ok ? '⚽ Montage des buts prêt : dossier « Montages »' : r?.error ?? 'Montage impossible'); if (r?.ok) load();
});
$('bestOfBtn').addEventListener('click', async () => {
  const week = clips.filter((c) => !c.image && Date.now() - c.at < 7 * 86_400_000).sort((a, b) => a.at - b.at);
  const favs = week.filter((c) => c.fav);
  const list = (favs.length >= 2 ? favs : week.slice(-6)).slice(-12).map((c) => c.token);
  if (list.length < 2) return toast('Il faut au moins 2 clips cette semaine.');
  toast(`⭐ Best-of de ${list.length} clips en cours…`);
  const r = await clipAction({ token: 'montage' }, () => api.montage(list)); toast(r?.ok ? '⭐ Best-of prêt : dossier « Montages »' : r?.error ?? 'Best-of impossible'); if (r?.ok) load();
});

// ---------- Discord et History Launcher ----------
$('discordBtn')?.addEventListener('click', async () => { toast('🎮 Ouverture du serveur Discord…'); await api.discordInvite(); });
$('launcherLink')?.addEventListener('click', async () => { const has = await api.launcher(); toast(has ? '🚀 Ouverture de History Launcher…' : '⬇ Page de téléchargement de History Launcher'); });

// ---------- Clic droit sur un clip ----------
const MI = {play:'<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><polygon points="6 3 20 12 6 21 6 3"/></svg>',copy:'<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>',send:'<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><path d="m22 2-7 20-4-9-9-4Z"/><path d="M22 2 11 13"/></svg>',link:'<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg>',phone:'<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><rect x="5" y="2" width="14" height="20" rx="2"/><path d="M12 18h.01"/></svg>',download:'<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="m7 10 5 5 5-5"/><path d="M12 15V3"/></svg>',star:'<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>',pencil:'<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/></svg>',folder:'<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/></svg>',trash:'<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/></svg>'};
// Menu dans la couche du dessus (popover) : toujours au-dessus des clips, jamais caché derrière.
const menu = document.createElement('div'); menu.className = 'ctx'; menu.popover = 'manual'; document.body.append(menu);
Object.defineProperty(menu, 'hidden', { get: () => !menu.matches(':popover-open'), set: (v) => { try { v ? menu.hidePopover() : menu.showPopover(); } catch { /* déjà dans cet état */ } } });
document.addEventListener('contextmenu', (e) => {
  const el = e.target.closest('[data-t]'); if (!el) return;
  e.preventDefault();
  const c = clips.find((x) => x.token === el.dataset.t); if (!c) return;
  menu.innerHTML = `<b>${esc(c.name)}</b><button data-m="open">${MI.play}Ouvrir</button>${c.image ? `<button data-m="copy">${MI.copy}Copier l’image</button>` : `<button data-m="link">${MI.link}Copier un lien de partage</button><button data-m="vertical">${MI.phone}Exporter en vertical</button><button data-m="export">${MI.download}Exporter en MP4</button>`}<button data-m="fav">${MI.star}${c.fav ? 'Retirer des favoris' : 'Ajouter aux favoris'}</button><button data-m="rename">${MI.pencil}Renommer</button><button data-m="folder">${MI.folder}Afficher dans le dossier</button><hr><button data-m="delete" class="danger">${MI.trash}Supprimer</button>`;
  menu.hidden = false;
  menu.style.left = `${Math.min(e.clientX, innerWidth - menu.offsetWidth - 8)}px`; menu.style.top = `${Math.min(e.clientY, innerHeight - menu.offsetHeight - 8)}px`;
  menu.onclick = async (ev) => {
    const m = ev.target.closest('[data-m]')?.dataset.m; if (!m) return;
    menu.hidden = true; cur = c;
    if (m === 'open') openViewer(c);
    else if (m === 'discord') shareDiscord(c);
    else if (m === 'copy') toast((await api.copy(c.token)) ? '📋 Image copiée' : 'Copie impossible');
    else if (m === 'export') { const r = await clipAction(c, () => api.exportMp4(c.token)); if (!r?.cancelled) toast(r?.ok ? '⬇ Exporté en MP4' : r?.error ?? 'Export impossible'); }
    else if (m === 'fav') { await api.fav(c.token); load(); }
    else if (m === 'rename') ask('✏ Renommer le clip', `<input type="text" id="mName" maxlength="80" value="${esc(c.name)}">`, async () => { await api.rename(c.token, $('mName').value); load(); });
    else if (m === 'folder') api.open(c.token, 'folder');
    else if (m === 'link') shareLink(c);
    else if (m === 'vertical') vertical(c);
    else if (m === 'delete') confirmDelete(c);
  };
});
addEventListener('pointerdown', (e) => { if (!menu.contains(e.target)) menu.hidden = true; }, true);
addEventListener('blur', (e) => { if (e.target === window) menu.hidden = true; });
addEventListener('keydown', (e) => { if (e.key === 'Escape') menu.hidden = true; });

// Petite fenêtre : ok() pour « Valider », pick(valeur) pour les boutons data-to
// ---------- Mobile : QR code à scanner, galerie sur le téléphone ----------
async function showMobile() {
  const m = await api.mobile() ?? { on: false };
  const away = m.away === 'on' ? '✅ Prêt : ouvre l’appli, connecte-toi, tes clips apparaissent' : m.away === 'starting' ? '⏳ Connexion sécurisée en cours… (quelques secondes)' : '⚠ Connecte ton compte History sur ce PC pour l’accès partout';
  const body = !m.on
    ? `<p class="fine">Regarde tes clips sur ton téléphone, en qualité d’origine, avec les mêmes catégories que sur le PC : chez toi en Wi-Fi ou ailleurs en 4G/5G.</p><div class="choice"><button type="button" class="btn play" data-to="on">📱 Activer l’accès mobile<small>Windows peut demander d’autoriser Clipz : accepte</small></button></div>`
    : `<div class="mobileqr"><img src="${m.webQr}" alt="QR code"><div><p><b>1. Scanne pour ouvrir l’appli Clipz</b></p><code>${esc(m.web)}</code><p><b>2. Ajoute-la à l’écran d’accueil</b> <span class="fine">(Partager › Sur l’écran d’accueil)</span></p><p><b>3. Connecte-toi avec ton compte History</b></p><p class="fine">${away}</p></div></div>
       ${m.url ? `<details class="lan"><summary>Chez toi, sur le même Wi-Fi (le plus rapide)</summary><div class="mobileqr"><img src="${m.qr}" alt="QR code Wi-Fi"><div><p class="fine">Lien direct vers ton PC, sans passer par Internet :</p><code>${esc(m.url)}</code></div></div></details>` : ''}
       <div class="choice"><button type="button" class="btn ghost" data-to="reset">🔑 Changer le lien secret</button><button type="button" class="btn ghost danger" data-to="off">Désactiver</button></div>`;
  ask('📱 Tes clips sur mobile', body, null, async v => {
    await setP(v === 'on' ? { mobile: true } : v === 'off' ? { mobile: false } : { mobileReset: true }, v === 'on' ? '📱 Accès mobile activé' : v === 'off' ? 'Accès mobile coupé' : '🔑 Nouveau lien secret');
    if (v !== 'off') setTimeout(showMobile, 1500);
  });
}
$('mobileBtn').addEventListener('click', showMobile);
function ask(title, html, ok, pick) {
  $('modalBox').innerHTML = `<div class="vhead"><h2>${title}</h2><button type="button" class="x" data-close>✕</button></div>${html}${ok ? '<div class="row" style="justify-content:flex-end;margin-top:10px"><button type="button" class="btn play" id="mOk">Valider</button></div>' : ''}`;
  $('modal').showModal();
  let submitted = false;
  $('modalBox').onclick = async (e) => {
    const b = e.target.closest('[data-to]'), confirm = e.target.id === 'mOk';
    if ((!confirm && !b) || submitted) return;
    submitted = true; $('modal').close();
    try { if (confirm) await ok?.(); else await pick?.(b.dataset.to); }
    catch (err) { toast(`Impossible : ${err.message ?? 'réessaie'}`); }
  };
}

// ---------- Compte (même logique que History Launcher) ----------
let authMode = 'connexion'; let ticket2fa = null; let pairTimer = null;
function openAuth() { $('auth').hidden = false; authView('form'); }
function authView(which) {
  $('authForm').hidden = which !== 'form'; $('authTabs').hidden = which !== 'form'; $('authStep').hidden = which !== '2fa'; $('authPair').hidden = which !== 'pair';
  document.querySelector('.authlinks').hidden = which !== 'form'; 
  if (which !== 'pair') clearInterval(pairTimer);
}
$('authTabs').addEventListener('click', (e) => {
  const b = e.target.closest('[data-auth]'); if (!b) return;
  authMode = b.dataset.auth;
  document.querySelectorAll('#authTabs button').forEach((x) => x.classList.toggle('on', x === b));
  $('pseudoField').hidden = authMode !== 'inscription'; $('authGo').textContent = authMode === 'inscription' ? 'Créer mon compte' : 'Se connecter'; $('authErr').textContent = '';
});
$('authForm').addEventListener('submit', async (e) => {
  e.preventDefault(); $('authErr').textContent = ''; $('authGo').disabled = true;
  const r = await api[authMode]({ pseudo: $('aPseudo').value.trim(), email: $('aEmail').value.trim(), motDePasse: $('aPass').value }).catch(() => null);
  $('authGo').disabled = false;
  if (r?.need2fa) { ticket2fa = r.ticket; authView('2fa'); $('stepCode').focus(); return; }
  if (r?.ok) return done(r.compte); $('authErr').textContent = r?.error ?? 'Connexion impossible.';
});
$('authStep').addEventListener('submit', async (e) => {
  e.preventDefault();
  const r = await api.twofa(ticket2fa, $('stepCode').value.trim());
  if (r?.ok) return done(r.compte); $('stepErr').textContent = r?.error ?? 'Code refusé.';
});
$('stepBack').addEventListener('click', () => authView('form'));
$('pairBack').addEventListener('click', () => authView('form'));
$('authSkip').addEventListener('click', () => { api.skip(); $('auth').hidden = true; });
$('authForgot').addEventListener('click', async () => {
  const email = $('aEmail').value.trim();
  if (!email) { $('authErr').textContent = 'Écris ton e-mail puis clique sur « Mot de passe oublié ? ».'; return; }
  await api.forgot(email); $('authErr').textContent = '📧 Si ce compte existe, un e-mail vient de partir. Change ton mot de passe depuis History Launcher.';
});
function pollPair() {
  clearInterval(pairTimer);
  pairTimer = setInterval(async () => { const r = await api.pairPoll(); if (r?.ok) { clearInterval(pairTimer); done(r.compte); } else if (r?.status === 410) { clearInterval(pairTimer); $('pairText').textContent = 'Code expiré, recommence.'; } }, 2500);
}
$('authPairBtn')?.addEventListener('click', async () => {
  authView('pair'); $('pairTitle').textContent = '💻 Connexion avec un autre PC'; $('pairCode').textContent = '····-····';
  const r = await api.pairStart(); if (r?.code) { $('pairCode').textContent = r.code; pollPair(); } else $('pairText').textContent = r?.error ?? 'Serveur injoignable.';
});
async function linkLauncher() {
  $('auth').hidden = false; authView('pair'); $('pairTitle').textContent = '🔗 Connexion avec History Launcher'; $('pairCode').textContent = '····-····';
  $('pairText').innerHTML = 'History Launcher s’ouvre et valide la connexion tout seul…';
  const r = await api.linkLauncher();
  if (r?.ok) return done((await api.account())?.compte);
  if (r?.noLauncher) { $('pairText').innerHTML = 'History Launcher n’est pas installé sur ce PC : connecte-toi avec ton e-mail, ou avec un code depuis un autre PC.'; $('pairCode').textContent = '—'; }
  else $('pairText').textContent = r?.error ?? 'Connexion pas validée : ouvre History Launcher et connecte-toi, puis réessaie.';
}
$('authLauncher')?.addEventListener('click', linkLauncher);

function done(c) { compte = c ?? compte; $('auth').hidden = true; paintProfile(); toast(`👤 Connecté${compte?.pseudo ? ` : ${compte.pseudo}` : ''}`); if (view === 'reglages') paintSettings(); }
function paintProfile() {
  $('pName').textContent = compte?.pseudo ?? 'Invité'; $('pSub').textContent = compte ? 'Compte History' : 'Se connecter';
  const av = $('avatar'); av.textContent = compte ? (compte.pseudo ?? 'H').slice(0, 1).toUpperCase() : '?';
  av.style.backgroundImage = compte?.avatar && /^https:|^data:image\//.test(compte.avatar) ? `url('${compte.avatar}')` : '';
  if (compte?.avatar) av.textContent = '';
}
api.onAccount(async () => { compte = (await api.account())?.compte ?? null; paintProfile(); if (compte) { $('auth').hidden = true; if (view === 'reglages') paintSettings(); } });

// ---------- Réglages ----------
const THEMES = { bleu: '#5b9cf0', rouge: '#ff4d5e', violet: '#b36bff', vert: '#2ee07a', rose: '#ff5fb4' };
function pane(p) { document.querySelectorAll('#setnav button').forEach((b) => b.classList.toggle('on', b.dataset.p === p)); document.querySelectorAll('.pane').forEach((x) => x.classList.toggle('on', x.dataset.p === p)); }
$('setnav').addEventListener('click', (e) => { const b = e.target.closest('[data-p]'); if (b) pane(b.dataset.p); });
async function paintSettings() {
  settings = await api.settings() ?? settings;
  const s = settings;
  $('captureStats').textContent = s.captureBackend === 'native' && s.captureStats ? `Encodeur : ${Math.round(s.captureStats.fps)} i/s mesurées (cible ${s.fps})` : s.nativeFailure ? 'Mode compatible actif après une interruption de capture : la fluidité peut être réduite.' : 'La cadence mesurée apparaît pendant la capture native.';
  $('sReplay').checked = s.replay; $('sSeconds').value = String(s.seconds); $('sHeight').value = String(s.height); $('sFps').value = String(s.fps);
  void fillMics(s.micId ?? '');
  $('sMicClean').checked = s.micClean !== false; $('sPadClip').checked = s.padClip !== false; $('sPadButton').value = s.padButton ?? 'r3';
  $('sAutoGoal').checked = Boolean(s.autoGoal); $('sAutoMore').checked = Boolean(s.autoMore); $('sAutoPeaks').checked = s.autoPeaks !== false;
  const rl = s.rl ?? {};
  $('rlStatus').textContent = rl.state === 'on' ? `✅ Rocket League connecté${rl.me ? ` · joueur : ${rl.me}` : ''}` : rl.ini === 'active' ? '✅ Activé dans Rocket League (se connecte pendant tes parties)' : rl.ini === 'à activer' ? '⚠ Pas encore activé dans Rocket League' : 'Lance Rocket League une fois en plein écran pour que Clipz le trouve.';
  $('rlEnable').hidden = rl.ini === 'active' || rl.state === 'on';
  $('sQuality').value = s.quality ?? 'ultra'; $('sCodec').value = s.codec ?? 'h264';
  $('sAudio').checked = s.audio; $('sMic').checked = Boolean(s.mic); $('sMicVol').value = String(s.micVol ?? 100); $('oMicVol').textContent = `${s.micVol ?? 100} %`; $('sSound').checked = s.sound; $('sOnlyGame').checked = s.onlyGame; $('sPriority').checked = s.gamePriority; $('sAuto').checked = s.autostart;
  $('sGameVol').value = String(s.gameVol ?? 100); $('oGameVol').textContent = `${s.gameVol ?? 100} %`;
  $('sMicDelay').value = String(s.micDelay ?? 0); $('oMicDelay').textContent = delayLabel(s.micDelay ?? 0);
  $('sMax').value = String(s.maxGB ?? 0); $('sDir').textContent = s.dir; $('sVer').textContent = `Clipz ${s.version}`;
  document.querySelectorAll('#sSource button').forEach((b) => b.classList.toggle('on', b.dataset.val === s.source));
  document.querySelectorAll('[data-hk]').forEach((b) => { b.innerHTML = keyText(s[b.dataset.hk]); });
  $('themes').innerHTML = Object.entries(THEMES).map(([k, c]) => `<button type="button" data-theme="${k}" class="${s.theme === k ? 'on' : ''}"><i style="background:${c};color:${c}"></i>${k}</button>`).join('');
  $('acct').innerHTML = compte ? `<div class="acctbox"><span class="avatar">${esc((compte.pseudo ?? 'H').slice(0, 1).toUpperCase())}</span><div><b>${esc(compte.pseudo ?? 'Connecté')}</b><p class="fine">Tes liens de partage et l’accès mobile utilisent ce compte.</p></div></div><button type="button" class="btn ghost sm" id="aOut">Se déconnecter</button>`
    : '<p class="fine">Connecte-toi pour envoyer tes clips sur Discord et à tes amis.</p><button type="button" class="btn play" id="aIn">Se connecter</button>';
}
const setP = async (p, msg) => { const r = await api.setSettings(p); if (r?.ok === false) toast(r.error); else if (msg) toast(msg); settings = await api.settings() ?? settings; paintPill(); render(); return r; };
$('sReplay').addEventListener('change', (e) => setP({ replay: e.target.checked }, e.target.checked ? '🔴 Replay actif' : '⏸ Replay en pause'));
$('sQuality').addEventListener('change', e => setP({ quality: e.target.value }, '✅ Qualité de compression enregistrée'));
$('sCodec').addEventListener('change', e => setP({ codec: e.target.value }, e.target.value === 'hevc' ? '✅ H.265 activé (repli auto en H.264 si la carte ne le gère pas)' : '✅ H.264 activé'));
for (const [id, k] of [['sSeconds', 'seconds'], ['sHeight', 'height'], ['sFps', 'fps'], ['sMax', 'maxGB']]) $(id).addEventListener('change', (e) => setP({ [k]: Number(e.target.value) }, '✅ Réglage enregistré'));
// ---------- Choix et test du micro ----------
async function fillMics(cur) {
  // Micros vus par Windows (les mêmes que ceux qu'utilise l'enregistreur).
  const list = ((await api.mics()) ?? []).map(name => ({ deviceId: name, label: name }));
  const TRIAL = /virtual audio cable|\bline \d+\b/i;
  $('sMicDev').innerHTML = '<option value="">Automatique (le premier micro qui envoie vraiment du son)</option>' + list.map((d, i) => `<option value="${esc(d.deviceId)}">${esc(d.label || `Micro ${i + 1}`)}${TRIAL.test(d.label) ? ' ⚠ câble virtuel' : /voicemeeter out b1/i.test(d.label) ? ' ✔ conseillé avec Voicemeeter' : ''}</option>`).join('');
  $('sMicDev').value = cur ?? '';
  if (settings.micLabel) $('micInfo').textContent = settings.micMuted ? `⚠ aucun son reçu de : ${settings.micLabel}` : `enregistré : ${settings.micLabel}`;
}
for (const [id, k, on, off] of [['sPadClip', 'padClip', '🎮 Clip à la manette activé', 'Clip à la manette coupé'], ['sMicClean', 'micClean', '✨ Micro nettoyé dans les prochains clips', 'Micro brut'], ['sAutoGoal', 'autoGoal', '⚽ Clip auto de tes buts activé', 'Clip auto des buts coupé'], ['sAutoMore', 'autoMore', '✅ Passes et arrêts décisifs aussi', 'Seulement les buts'], ['sAutoPeaks', 'autoPeaks', '🔥 Moments forts marqués', 'Moments forts non marqués']]) $(id).addEventListener('change', e => setP({ [k]: e.target.checked }, e.target.checked ? on : off));
$('rlEnable').addEventListener('click', async () => {
  const r = await api.rlEnable();
  toast(r?.ok ? (r.already ? '✅ Déjà activé' : '✅ Activé : redémarre Rocket League une fois') : r?.error ?? 'Activation impossible'); paintSettings();
});
$('sPadButton').addEventListener('change', e => setP({ padButton: e.target.value }, `🎮 Clip sur ${e.target.selectedOptions[0].textContent}`));
$('sMicDev').addEventListener('change', e => setP({ micId: e.target.value }, '🎙 Micro choisi : le replay redémarre'));
$('micTest').addEventListener('click', async () => {
  const b = $('micTest'); if (b.disabled) return; b.disabled = true;
  try {
    // Teste exactement le micro que l'enregistreur utilise (sinon « OK » au test mais silence dans le clip).
    const id = $('sMicDev').value || settings.micUsedId || '';
    $('micInfo').textContent = 'parle maintenant…'; $('micLvl').style.width = '100%';
    const r = await api.micTest(id);
    if (!r?.ok) throw Error(r?.error);
    $('micInfo').textContent = r.peak < 0.003 ? '❌ aucun son : mauvais micro ou micro coupé' : r.ratio < 0.6 ? '⚠ le son coupe par moments : essaie un autre micro' : '✅ micro OK';
  } catch { $('micInfo').textContent = '❌ micro inaccessible (autorisation Windows ?)'; }
  finally { $('micLvl').style.width = '0'; b.disabled = false; }
});
$('sMicVol').addEventListener('input', (e) => { $('oMicVol').textContent = `${e.target.value} %`; });
$('sMicVol').addEventListener('change', (e) => setP({ micVol: Number(e.target.value) }, '🎙 Volume du micro enregistré'));
const delayLabel = (v) => Number(v) === 0 ? '0 ms' : `${Number(v) > 0 ? '+' : ''}${v} ms`;
$('sMicDelay').addEventListener('input', (e) => { $('oMicDelay').textContent = delayLabel(e.target.value); });
$('sMicDelay').addEventListener('change', (e) => setP({ micDelay: Number(e.target.value) }, '🎙 Synchro de la voix enregistrée (clips suivants)'));
$('sGameVol').addEventListener('input', (e) => { $('oGameVol').textContent = `${e.target.value} %`; });
$('sGameVol').addEventListener('change', (e) => setP({ gameVol: Number(e.target.value) }, '🎵 Volume du jeu et de la musique enregistré'));
for (const [id, k] of [['sMic', 'mic'], ['sAudio', 'audio'], ['sSound', 'sound'], ['sOnlyGame', 'onlyGame'], ['sPriority', 'gamePriority'], ['sAuto', 'autostart']]) $(id).addEventListener('change', (e) => setP({ [k]: e.target.checked }, '✅ Réglage enregistré'));
$('sSource').addEventListener('click', async (e) => { const b = e.target.closest('[data-val]'); if (b) { await setP({ source: b.dataset.val }, b.dataset.val === 'game' ? '🎮 Seul le jeu sera filmé' : '🖥 Tout l’écran sera filmé'); paintSettings(); } });
$('sPreset').addEventListener('click', async (e) => {
  const v = e.target.closest('[data-val]')?.dataset.val; if (!v) return;
  await setP({ perf: { height: 720, fps: 30 }, eq: { height: 1080, fps: 60 }, qual: { height: 0, fps: 60, quality: 'ultra' } }[v], '⚡ Réglage appliqué'); paintSettings();
});
$('themes').addEventListener('click', async (e) => { const b = e.target.closest('[data-theme]'); if (!b) return; document.body.dataset.theme = b.dataset.theme; await setP({ theme: b.dataset.theme }); paintSettings(); });
$('sPick').addEventListener('click', async () => { const d = await api.pickFolder(); if (d) { $('sDir').textContent = d; load(); } });
$('sOpenDir').addEventListener('click', () => api.root());
$('openSite')?.addEventListener('click', () => api.site());
// Avis : note, commentaire et capture facultatifs, ajoutés au bandeau des avis du site
$('openReview')?.addEventListener('click', () => {
  let stars = 0; let img = null;
  $('modalBox').innerHTML = `<h2>⭐ Ton avis sur Clipz</h2><p class="fine">Il s’affichera sur le site, avec ton pseudo.</p>
    <div class="rvstars">${[1, 2, 3, 4, 5].map((n) => `<button type="button" data-rv="${n}">★</button>`).join('')}</div>
    <textarea id="rvText" maxlength="500" rows="3" placeholder="Ton commentaire (facultatif)"></textarea>
    <label class="btn sm">🖼 Ajouter une capture (facultatif)<input type="file" id="rvImg" accept="image/png,image/jpeg,image/webp" hidden></label> <small class="fine" id="rvInfo"></small>
    <div class="row"><button type="button" class="btn" data-rvx="1">Annuler</button><button type="button" class="btn play" id="rvSend">Envoyer</button></div>`;
  $('modal').showModal();
  $('modalBox').onclick = async (e) => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.rv) { stars = Number(b.dataset.rv); $('modalBox').querySelectorAll('[data-rv]').forEach((x) => x.classList.toggle('on', Number(x.dataset.rv) <= stars)); return; }
    if (b.dataset.rvx) return $('modal').close();
    if (b.id === 'rvSend') {
      if (!stars) return toast('Choisis une note de 1 à 5 étoiles');
      const r = await api.review(stars, $('rvText').value, img);
      if (r?.ok) { $('modal').close(); toast('Merci pour ton avis ! Il est sur le site 🙏'); } else toast(r?.error ?? 'Impossible pour l’instant');
    }
  };
  $('rvImg').onchange = async () => {
    const f = $('rvImg').files[0]; if (!f) return;
    const bmp = await createImageBitmap(f); const k = Math.min(1, 1280 / Math.max(bmp.width, bmp.height));
    const c = Object.assign(document.createElement('canvas'), { width: Math.round(bmp.width * k), height: Math.round(bmp.height * k) });
    c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height); img = c.toDataURL('image/jpeg', 0.82);
    $('rvInfo').textContent = `✓ ${f.name}`;
  };
});
$('acct').addEventListener('click', async (e) => {
  if (e.target.id === 'aOut') { await api.logout(); compte = null; paintProfile(); paintSettings(); toast('👋 Déconnecté'); }
  if (e.target.id === 'aIn') openAuth();
});
document.querySelectorAll('[data-hk]').forEach((b) => b.addEventListener('click', () => {
  b.textContent = 'Appuie sur ta touche…';
  const onKey = async (ev) => {
    ev.preventDefault(); ev.stopPropagation();
    if (['Control', 'Alt', 'Shift', 'Meta'].includes(ev.key)) return;
    document.removeEventListener('keydown', onKey, true);
    if (ev.key === 'Escape') { b.innerHTML = keyText(settings[b.dataset.hk]); return; }
    const NAMED = { ' ': 'Space', Tab: 'Tab', PrintScreen: 'PrintScreen', Insert: 'Insert', Delete: 'Delete', Home: 'Home', End: 'End', PageUp: 'PageUp', PageDown: 'PageDown', '+': 'Plus' };
    const pad = /^Numpad(\d)$/.exec(ev.code)?.[1] ?? { NumpadAdd: 'add', NumpadSubtract: 'sub', NumpadMultiply: 'mult', NumpadDivide: 'div', NumpadDecimal: 'dec' }[ev.code];
    const key = pad != null ? `num${pad}` : NAMED[ev.key] ?? (ev.key.startsWith('Arrow') ? ev.key.slice(5) : /^F\d{1,2}$/.test(ev.key) ? ev.key : ev.key.length === 1 ? ev.key.toUpperCase() : null);
    if (!key) { toast('Touche non prise en charge'); b.innerHTML = keyText(settings[b.dataset.hk]); return; }
    const accel = [ev.ctrlKey && 'CommandOrControl', ev.altKey && 'Alt', ev.shiftKey && 'Shift', key].filter(Boolean).join('+');
    const r = await setP({ [b.dataset.hk]: accel }, '⌨ Raccourci enregistré');
    b.innerHTML = keyText(r?.ok === false ? settings[b.dataset.hk] : accel);
  };
  document.addEventListener('keydown', onKey, true);
}));
let recTimer = null;
function paintRec() {
  const at = settings.session, b = $('recBtn');
  if (!b) return;
  b.classList.toggle('live', Boolean(at));
  if (!at) { clearInterval(recTimer); recTimer = null; b.textContent = '⏺ Enregistrer'; return; }
  const s = Math.max(0, Math.floor((Date.now() - at) / 1000));
  b.textContent = `⏹ Arrêter · ${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  recTimer ??= setInterval(paintRec, 1000);
}
$('recBtn')?.addEventListener('click', async () => {
  const stopping = Boolean(settings.session);
  if (stopping) toast('⏹ Enregistrement arrêté : préparation de la vidéo…');
  const r = await api.session();
  if (r?.ok === false) toast(r.error ?? 'Enregistrement impossible'); else if (!stopping) toast(`⏺ Enregistrement lancé (${keyText(settings.hotRec).replace(/<[^>]+>/g, '')} pour arrêter)`); else if (r?.ok) toast('🎬 Session enregistrée dans tes clips');
  settings = await api.settings() ?? settings; paintRec();
});
function paintPill() {
  paintRec();
  const rec = settings.rec ?? 'off';
  $('replayPill').classList.toggle('on', rec === 'on'); $('replayPill').classList.toggle('wait', rec === 'wait');
  $('replayPill').querySelector('span').innerHTML = rec === 'on' ? `REC · ${keyText(settings.hotClip)}` : rec === 'wait' ? 'En attente d’un jeu' : settings.replay ? 'Replay…' : 'Replay en pause';
  document.body.dataset.theme = settings.theme && settings.theme !== 'jaune' ? settings.theme : 'bleu';
}

// ---------- Mises à jour (comme le launcher) ----------
let askedVersion = null;
function paintUpdate(u) {
  if (!u) return;
  if (u.state === 'available' && askedVersion !== u.version) {
    askedVersion = u.version; $('updDlgTitle').textContent = `🎉 Clipz ${u.version} est disponible`;
    $('updDlgNotes').textContent = u.notes || 'Nouveautés et corrections. Tes clips et tes réglages sont conservés.';
    if (!$('updDlg').open) $('updDlg').showModal();
  }
  $('updPill').hidden = !['available', 'ready', 'error'].includes(u.state);
  $('updPill').textContent = u.state === 'error' ? '↻ Réessayer la mise à jour' : u.state === 'ready' ? `⬆ Redémarrer pour la v${u.version}` : `⬆ Mettre à jour (v${u.version})`;
  $('updScreen').hidden = !(['progress', 'preparing', 'installing'].includes(u.state) && u.now);
  $('updTitle').textContent = `Mise à jour v${u.version ?? ''}`; $('updFill').style.width = `${u.percent ?? 0}%`; $('updText').textContent = u.state === 'preparing' ? 'Fin des exports en cours et fermeture de l’enregistreur…' : u.state === 'installing' ? 'Ouverture de l’installateur de Clipz…' : `Téléchargement… ${u.percent ?? 0} %`;
  $('updCheck').disabled = ['checking', 'progress', 'preparing', 'installing'].includes(u.state);
  $('updStatus').textContent = { checking: 'Recherche…', uptodate: '✅ Tu as la dernière version.', available: `Nouvelle version v${u.version} disponible.`, progress: `Téléchargement ${u.percent ?? 0} %…`, ready: `v${u.version} prête : elle s’installe au redémarrage.`, preparing: 'Préparation : les exports en cours sont conservés.', installing: 'Installation en cours…', error: `Mise à jour interrompue : ${u.error ?? ''}. Réessaie avec le bouton en haut. Si l’installateur indique « anciens fichiers : 2 », quitte Clips depuis son icône près de l’horloge puis relance l’installateur. Si cela persiste, redémarre Windows avant de réessayer.` }[u.state] ?? 'Les mises à jour s’installent toutes seules.';
}
$('updPill').addEventListener('click', () => api.updNow());
$('updYes').addEventListener('click', () => { $('updDlg').close(); api.updNow(); });
$('updLater').addEventListener('click', () => { $('updDlg').close(); api.updLater(); toast('⬆ Téléchargement en arrière-plan ; installation après fermeture de Clips'); });
$('updCheck').addEventListener('click', async () => { const r = await api.updCheck(); if (r?.dev) $('updStatus').textContent = 'Version développeur : pas de mise à jour automatique.'; });
api.onUpdate(paintUpdate);

(async () => {
  settings = await api.settings() ?? {}; paintPill();
  const a = await api.account().catch(() => null); compte = a?.compte ?? null; paintProfile();
  if (!compte && !a?.skipped) openAuth();
  paintUpdate(await api.updGet());
  load();
})();



// ---------- Icônes fines à la place des émojis (boutons, menus, titres), comme dans Pulse ----------
const EMO = {"🎬": "<rect x=\"2\" y=\"7\" width=\"20\" height=\"14\" rx=\"2\"/><path d=\"m2 11 20-4M7 6l2 4M13 5l2 4\"/>", "⚡": "<path d=\"M13 2 3 14h9l-1 8 10-12h-9l1-8Z\"/>", "🤖": "<path d=\"M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9Z\"/><path d=\"M19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8Z\"/>", "⌨": "<rect x=\"2\" y=\"6\" width=\"20\" height=\"12\" rx=\"2\"/><path d=\"M6 10h.01M10 10h.01M14 10h.01M18 10h.01M7 14h10\"/>", "📁": "<path d=\"M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z\"/>", "🎨": "<circle cx=\"13.5\" cy=\"6.5\" r=\"1\"/><circle cx=\"17.5\" cy=\"10.5\" r=\"1\"/><circle cx=\"8.5\" cy=\"7.5\" r=\"1\"/><circle cx=\"6.5\" cy=\"12.5\" r=\"1\"/><path d=\"M12 2a10 10 0 0 0 0 20c1.1 0 2-.9 2-2 0-.5-.2-1-.5-1.3-.3-.4-.5-.8-.5-1.3 0-1.1.9-2 2-2h2.3A5.7 5.7 0 0 0 22 9.7C22 5.4 17.5 2 12 2Z\"/>", "👤": "<circle cx=\"12\" cy=\"8\" r=\"4\"/><path d=\"M4 21a8 8 0 0 1 16 0\"/>", "⬆": "<circle cx=\"12\" cy=\"12\" r=\"10\"/><path d=\"m16 12-4-4-4 4M12 16V8\"/>", "⚽": "<path d=\"M6 9H4.5a2.5 2.5 0 0 1 0-5H6M18 9h1.5a2.5 2.5 0 0 0 0-5H18M4 22h16M10 14.66V17c0 .55-.47.98-.97 1.21C7.85 18.75 7 20.24 7 22M14 14.66V17c0 .55.47.98.97 1.21C16.15 18.75 17 20.24 17 22M18 2H6v7a6 6 0 0 0 12 0V2Z\"/>", "⭐": "<polygon points=\"12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2\"/>", "📊": "<path d=\"M3 3v18h18\"/><path d=\"M7 16v-4M12 16V8M17 16v-7\"/>", "🎞": "<rect x=\"2\" y=\"2\" width=\"20\" height=\"20\" rx=\"2.18\"/><path d=\"M7 2v20M17 2v20M2 12h20M2 7h5M2 17h5M17 17h5M17 7h5\"/>", "📱": "<rect x=\"5\" y=\"2\" width=\"14\" height=\"20\" rx=\"2\"/><path d=\"M12 18h.01\"/>", "⏸": "<rect x=\"14\" y=\"4\" width=\"4\" height=\"16\" rx=\"1\"/><rect x=\"6\" y=\"4\" width=\"4\" height=\"16\" rx=\"1\"/>", "▶": "<polygon points=\"6 3 20 12 6 21 6 3\"/>", "⚙": "<circle cx=\"12\" cy=\"12\" r=\"3\"/><path d=\"M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z\"/>", "🖥": "<rect x=\"2\" y=\"3\" width=\"20\" height=\"14\" rx=\"2\"/><path d=\"M8 21h8M12 17v4\"/>", "🎮": "<path d=\"M6 11h4M8 9v4M15 12h.01M18 10h.01\"/><rect x=\"2\" y=\"6\" width=\"20\" height=\"12\" rx=\"6\"/>", "🎙": "<rect x=\"9\" y=\"2\" width=\"6\" height=\"12\" rx=\"3\"/><path d=\"M19 10v1a7 7 0 0 1-14 0v-1M12 18v4\"/>", "🗑": "<path d=\"M3 6h18M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2\"/>", "🔗": "<path d=\"M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71\"/><path d=\"M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71\"/>", "💾": "<path d=\"M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2Z\"/><path d=\"M17 21v-8H7v8M7 3v5h8\"/>", "♻": "<path d=\"M3 12a9 9 0 0 1 15-6.7L21 8M21 3v5h-5M21 12a9 9 0 0 1-15 6.7L3 16M3 21v-5h5\"/>", "✂": "<circle cx=\"6\" cy=\"6\" r=\"3\"/><circle cx=\"6\" cy=\"18\" r=\"3\"/><path d=\"M20 4 8.12 15.88M14.47 14.48 20 20M8.12 8.12 12 12\"/>", "✏": "<path d=\"M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z\"/>", "📤": "<path d=\"m22 2-7 20-4-9-9-4Z\"/><path d=\"M22 2 11 13\"/>", "💻": "<rect x=\"3\" y=\"4\" width=\"18\" height=\"12\" rx=\"2\"/><path d=\"M2 20h20\"/>", "🔑": "<circle cx=\"7.5\" cy=\"15.5\" r=\"5.5\"/><path d=\"m21 2-9.6 9.6M15.5 7.5l3 3L22 7l-3-3\"/>", "🔐": "<rect x=\"3\" y=\"11\" width=\"18\" height=\"11\" rx=\"2\"/><path d=\"M7 11V7a5 5 0 0 1 10 0v4\"/>", "📸": "<path d=\"M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3Z\"/><circle cx=\"12\" cy=\"13\" r=\"3\"/>", "🔴": "<circle cx=\"12\" cy=\"12\" r=\"6\"/>", "⏺": "<circle cx=\"12\" cy=\"12\" r=\"6\"/>", "⏹": "<rect x=\"6\" y=\"6\" width=\"12\" height=\"12\" rx=\"2\"/>", "📋": "<rect x=\"9\" y=\"9\" width=\"13\" height=\"13\" rx=\"2\"/><path d=\"M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1\"/>", "🚀": "<path d=\"M4.5 16.5c-1.5 1.26-2 5-2 5s3.74-.5 5-2c.71-.84.7-2.13-.09-2.91a2.18 2.18 0 0 0-2.91-.09ZM12 15l-3-3a22 22 0 0 1 2-3.95A12.88 12.88 0 0 1 22 2c0 2.72-.78 7.5-6 11a22.35 22.35 0 0 1-4 2Z\"/>"};
const EMO_RE = /^\s*(\p{Extended_Pictographic}|[\u2300-\u23ff\u2600-\u27bf\u2b00-\u2bff])\ufe0f?\s*/u;
function iconify() {
  for (const el of document.querySelectorAll('button, h3, .row > span, label.toggle, summary')) {
    if (el.closest('#toast, .ctx, .viewer, .rvstars')) continue;
    const t = [...el.childNodes].find((n) => n.nodeType === 3 && n.textContent.trim());
    const m = t?.textContent.match(EMO_RE); if (!m) continue;
    t.textContent = t.textContent.slice(m[0].length);
    const k = m[1], path = EMO[k] ?? EMO[k.replace(/\ufe0f/g, '')];
    if (path) t.before(Object.assign(document.createElementNS('http://www.w3.org/2000/svg', 'svg'), {}));
    if (path) { const sv = t.previousSibling; sv.setAttribute('viewBox', '0 0 24 24'); sv.setAttribute('class', 'ico'); sv.innerHTML = path; }
  }
}
let iconQueued = false;
new MutationObserver(() => { if (!iconQueued) { iconQueued = true; requestAnimationFrame(() => { iconQueued = false; iconify(); }); } }).observe(document.body, { childList: true, subtree: true, characterData: true });
iconify();
