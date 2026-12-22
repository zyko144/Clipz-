// Pont entre l'interface et le cœur Rust de Clipz (remplace l'ancien preload Electron, mêmes noms).
(() => {
  const T = window.__TAURI__;
  if (!T) return; // aperçu dans un navigateur : l'interface utilise ses données de démo
  const invoke = T.core.invoke, listen = T.event.listen;
  const inv = (cmd) => (...x) => invoke(cmd, { a: x[0], b: x[1], c: x[2], d: x[3] });
  const on = (ch) => (fn) => { void listen(ch, (e) => fn(e.payload)); };
  window.hc = {
    list: inv('list'), open: inv('open'), root: inv('root'), copy: inv('copy'), fav: inv('fav'), rename: inv('rename'),
    remove: inv('remove'), trim: inv('trim'), soundInfo: inv('sound_info'), soundStems: inv('sound_stems'), soundSave: inv('sound_save'), exportMp4: inv('export_mp4'), discord: inv('discord'), saveNow: inv('save_now'), montage: inv('montage'), goals: inv('goals'), duo: inv('duo'),
    toFriend: inv('to_friend'), stats: inv('stats'), repair: inv('repair'), vertical: inv('vertical'), gif: inv('gif'), compress: inv('compress'), session: inv('session'), rlEnable: inv('rl_enable'),
    mobile: inv('mobile'), link: inv('link'), discordInvite: inv('noop'), launcher: inv('noop'), art: inv('art'), mics: inv('mics'), micTest: inv('mic_test'),
    supportList: inv('noop'), supportSend: inv('noop'),
    account: inv('account'), review: inv('review'), connexion: inv('connexion'), inscription: inv('inscription'), twofa: inv('twofa'), forgot: inv('forgot'),
    logout: inv('logout'), skip: inv('skip'), friends: inv('friends'), servers: inv('servers'), pairStart: inv('pair_start'), pairPoll: inv('pair_poll'), linkLauncher: inv('noop'),
    settings: inv('settings'), setSettings: inv('set_settings'), pickFolder: inv('pick_folder'), site: inv('site'),
    updGet: inv('upd_get'), updCheck: inv('upd_check'), updNow: inv('upd_now'), updLater: inv('upd_later'),
    win: (what) => { void invoke('win_ctl', { a: what }); },
    onCaptureStats: on('clips:captureStats'),
    onChanged: on('clips:changed'), onAccount: on('account:changed'), onUpdate: on('update:state'), onMax: on('win:max'), onFocus: on('win:focus'), onLinkLauncher: () => {},
  };
  // Fenêtre pas au premier plan : animations en pause (le jeu garde la carte graphique pour lui).
  const idle = (on) => document.body?.classList.toggle('idle', on);
  addEventListener('blur', () => idle(true)); addEventListener('focus', () => idle(false));
  document.addEventListener('visibilitychange', () => idle(document.hidden));
  // Barre de titre sans cadre : glisser la zone du haut déplace la fenêtre, double-clic agrandit.
  document.addEventListener('mousedown', (e) => {
    if (e.button !== 0 || !e.target.matches?.('.top, .auth, .drag')) return;
    const w = T.window.getCurrentWindow();
    if (e.detail === 2) void w.toggleMaximize(); else void w.startDragging();
  });
})();
