// Tests des fonctions pures de History Clips : node test/test-clips.mjs
import assert from 'node:assert/strict';
import { clipName, ffmpegArgs, gameLabel, safeName, unpacked, validAccel } from '../src/core.js';

assert.equal(safeName('Rocket League: <Pro>'), 'Rocket League Pro');
assert.equal(safeName('CON'), 'CON_');
assert.match(clipName('FiveM', 'mp4', new Date(2026, 8, 28, 21, 4, 3)), /^FiveM 2026-09-28 21-04-03\.mp4$/);
assert.equal(gameLabel({ desc: 'Rocket League', title: 'Rocket League (64-bit)', proc: 'RocketLeague' }), 'Rocket League');
assert.equal(gameLabel({ desc: '', title: '', proc: 'explorer' }), 'Bureau');
assert.equal(gameLabel({ desc: '', title: 'FiveM® by Cfx.re', proc: 'FiveM_GTAProcess' }), 'FiveM® by Cfx.re');
const trim = ffmpegArgs('a.webm', 'b.mp4', { start: 2, end: 12, reencode: true });
assert.deepEqual(trim.slice(0, 7), ['-y', '-ss', '2', '-i', 'a.webm', '-t', '10']);
assert.ok(trim.includes('libx264') && trim.includes('+faststart'));
assert.ok(ffmpegArgs('a.webm', 'b.mp4').includes('copy'), 'remise en MP4 sans réencoder la vidéo');
assert.equal(unpacked(['C:', 'app', 'resources', 'app.asar', 'node_modules', 'ffmpeg.exe'].join(process.platform === 'win32' ? '\\' : '/')).includes('app.asar.unpacked'), true);
assert.ok(validAccel('F8') && validAccel('Alt+F10') && validAccel('CommandOrControl+Shift+K') && validAccel('PrintScreen'));
assert.ok(!validAccel('K') && !validAccel('Space') && !validAccel('Alt+Alt+K') && !validAccel('Win+K'));
console.log('✅ History Clips : 15 vérifications');
import { artTerm, parseFg } from '../src/core.js';
const fgv = parseFg('FG|1234|88|1|Rocket League|Rocket League (64-bit, DX11)|RocketLeague|C:\\Jeux\\RL.exe');
assert.equal(fgv.hwnd, '1234'); assert.equal(fgv.full, true); assert.equal(fgv.exe, 'C:\\Jeux\\RL.exe');
assert.equal(parseFg('bruit'), null);
assert.deepEqual(parseFg('FG|1234|88|1|Game|Game|game|C:\\game.exe|-1920|0|0|1080').monitor, { x:-1920, y:0, width:1920, height:1080 });
assert.equal(artTerm('Rocket League (64-bit, DX11, Cooked)'), 'Rocket League');
assert.equal(artTerm('FiveM® by Cfx.re'), 'Grand Theft Auto V');
console.log('✅ History Clips : veilleur de jeu et images');
import { artMatch } from '../src/core.js';
assert.equal(artTerm('Bureau'), ''); assert.equal(artTerm('Clip'), '');
assert.ok(artMatch('Rocket League', 'Rocket League®'));
assert.ok(artMatch('Grand Theft Auto V', 'Grand Theft Auto V Legacy'));
assert.ok(!artMatch('Google Chrome', 'Chrome Racer'));
assert.ok(!artMatch('Discord', 'Disco Elysium'));
console.log('✅ History Clips : bonnes images de jeu');
{
  const { gifArgs, compressArgs, nativeMixArgs: mix } = await import('../src/core.js');
  const g = gifArgs('a.mp4', 'a.gif', { start: 2, end: 40 });
  if (g[g.indexOf('-t') + 1] !== '15.000') throw Error('GIF limité à 15 s');
  const c = compressArgs('a.mp4', 'b.mp4', { dur: 30 });
  if (parseInt(c[c.indexOf('-b:v') + 1]) * 30 / 8192 > 9.5) throw Error('Compression au-dessus de 10 Mo');
  if (!mix('v.mkv', [], 'o.mp4', 5, { hevc: true }).includes('hvc1')) throw Error('HEVC lisible sous Windows/Discord');
  console.log('✅ Clips 0.10 : GIF, compression Discord, HEVC');
}
{
  const { enableStatsIni, parseRl, findPeaks } = await import('../src/core.js');
  const a = enableStatsIni('');
  if (!a.text.includes('PacketSendRate=10') || !a.text.includes('WebPort=49124') || !a.changed) throw Error('ini vide activé');
  const b = enableStatsIni('[Autre]\r\nX=1\r\n[TAGame.MatchStatsExporter_TA]\r\nPacketSendRate=30\r\nPort=50000\r\nWebPort=0\r\n');
  if (!b.text.includes('PacketSendRate=30') || !b.text.includes('Port=50000') || b.webPort !== 49124 || !b.text.includes('[Autre]\r\nX=1')) throw Error('ini existant conservé');
  if (enableStatsIni(b.text).changed) throw Error('ini déjà actif');
  if (parseRl('{"Event":"GoalScored","Data":"{\\"Scorer\\":{\\"Name\\":\\"Ath\\"}}"}').data.Scorer.Name !== 'Ath') throw Error('Data en texte');
  const lv = Array.from({ length: 300 }, (_, i) => (i > 150 && i < 170 ? -15 : -50 + (i % 7)));
  const pk = findPeaks(lv);
  if (pk.length !== 1 || Math.abs(pk[0] - 16) > 1) throw Error(`pic attendu vers 16 s : ${pk}`);
  if (findPeaks(Array(300).fill(-40)).length) throw Error('aucun pic sur son plat');
  console.log('✅ Actions : ini Rocket League, messages Stats API, moments forts au son');
}
{
  const { readFile } = await import('node:fs/promises');
  const [a, b] = await Promise.all([readFile(new URL('../src/ui/mobile.js', import.meta.url), 'utf8'), readFile(new URL('../web/mobile.js', import.meta.url), 'utf8')]);
  if (a !== b) throw Error('web/mobile.js doit être une copie exacte de src/ui/mobile.js');
  console.log('✅ Mobile : appli en ligne et galerie du PC identiques');
}
{
  const { micClean, nativeMixArgs: mix, micMixArgs: mm } = await import('../src/core.js');
  const f = micClean('C:\\Users\\a b\\sh.rnnn');
  if (!f.includes("arnndn=m='C\\:/Users/a b/sh.rnnn'") || !f.startsWith('highpass')) throw Error(`chemin du modèle mal échappé : ${f}`);
  const g = mix('v', [{ file: 'm', kind: 'mic', delta: 0, clean: '/x.rnnn' }, { file: 'g', kind: 'game', delta: 0 }], 'o', 5);
  const graph = g[g.indexOf('-filter_complex') + 1];
  if (!/\[raw0\]highpass.*arnndn.*volume/.test(graph) || /\[raw1\]highpass/.test(graph)) throw Error('réduction de bruit seulement sur le micro mixé');
  if (micClean(null) !== '' || !mm('v', 'm', 'o', { cleanModel: '/x' })[mm('v', 'm', 'o', { cleanModel: '/x' }).indexOf('-filter_complex') + 1].includes('arnndn')) throw Error('option micro propre');
  console.log('✅ Micro propre : RNNoise sur le mix, piste « Micro seul » brute');
}
