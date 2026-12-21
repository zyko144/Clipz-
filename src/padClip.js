// Manette PlayStation : un appui sur le bouton choisi (R3 par défaut) garde un clip (lecture HID, sans pilote ni logiciel en plus).
const SONY = 0x054c;
const PADS = { 0x05c4: 'ds4', 0x09cc: 'ds4', 0x0ba0: 'ds4', 0x0ce6: 'ds5', 0x0df2: 'ds5' };

/** Boutons possibles pour clipper : [groupe d’octet, bit]. Groupe 0 = L1…R3 (Share, Options, L3, R3), groupe 1 = PS / pavé tactile. */
export const PAD_BUTTONS = { r3: [0, 0x80], l3: [0, 0x40], share: [0, 0x10], options: [0, 0x20], ps: [1, 0x01], touchpad: [1, 0x02] };
/** Le bouton est-il enfoncé dans ce rapport HID ? (USB et Bluetooth, DualShock 4 et DualSense) */
export function buttonDown(kind, data, button = 'r3') {
  const [group, bit] = PAD_BUTTONS[button] ?? PAD_BUTTONS.r3, id = data[0];
  let at;
  if (kind === 'ds5') at = id === 0x31 ? 10 : id === 0x01 ? (data.length >= 64 ? 9 : 6) : undefined;
  else at = id === 0x11 ? 8 : id === 0x01 ? 6 : undefined;
  return at === undefined ? null : Boolean(data[at + group] & bit);
}

/** Appui : un clip au moment où le bouton s’enfonce, puis rien jusqu’au relâchement (et 3 s minimum entre deux). */
export function pressDetector(onPress, { gap = 3000, now = Date.now } = {}) {
  let down = false, last = -Infinity;
  return state => {
    if (state === null || state === down) return;
    down = state;
    if (down && now() - last >= gap) { last = now(); onPress(); }
  };
}

/** Surveille les manettes branchées ; renvoie une fonction d’arrêt. */
export function watchPads(onPress, { button = 'r3', loadHid = () => import('node-hid') } = {}) {
  let stopped = false, scan = null;
  const open = new Map();
  const tick = async () => {
    if (stopped) return;
    try {
      const HID = (await loadHid()).default ?? await loadHid();
      const list = (await HID.devicesAsync()).filter(d => d.vendorId === SONY && PADS[d.productId] && d.path && !open.has(d.path));
      for (const d of list) {
        const dev = await HID.HIDAsync.open(d.path).catch(() => null);
        if (!dev) continue;
        if (stopped) { dev.close(); break; }
        const check = pressDetector(onPress);
        open.set(d.path, dev);
        dev.on('data', data => check(buttonDown(PADS[d.productId], data, button)));
        dev.on('error', () => { open.delete(d.path); dev.close().catch?.(() => {}); });
      }
    } catch { /* Module HID absent ou manette occupée : nouvelle tentative plus tard. */ }
    if (!stopped) scan = setTimeout(tick, 5000);
  };
  void tick();
  return () => { stopped = true; clearTimeout(scan); for (const dev of open.values()) { try { dev.close(); } catch { /* fermé */ } } open.clear(); };
}
