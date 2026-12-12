// Temporary (#618): VoiceOver with Safari on the macOS runner. For each round:
// open the fixture, let VoiceOver land on the focused button, press it with
// VO-Space, then poll VoiceOver's last spoken phrase every 150 ms for 35 s.
// Writes <out>/vo.jsonl (every change of the last phrase, with Date.now())
// and <out>/vo-log-<round>.json (Guidepup's spoken phrase log).
//   node vo.mjs <out> [rounds]
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import guidepup from '@guidepup/guidepup';

const { voiceOver } = guidepup;

const out = path.resolve(process.argv[2]);
const rounds = Number(process.argv[3] || 3);
fs.mkdirSync(out, { recursive: true });
const record = (entry) => fs.appendFileSync(path.join(out, 'vo.jsonl'), `${JSON.stringify({ t: Date.now(), ...entry })}\n`);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

await voiceOver.start();
try {
  for (let round = 1; round <= rounds; round += 1) {
    // A fresh Safari each round, so the VO cursor starts on this page.
    spawnSync('osascript', ['-e', 'tell application "Safari" to quit']);
    await sleep(2000);
    record({ round, ev: 'open' });
    spawnSync('open', ['-a', 'Safari', `http://127.0.0.1:8618/?round=${round}`]);
    const pageLog = path.join(out, 'page.jsonl');
    const loaded = () => fs.existsSync(pageLog) && fs.readFileSync(pageLog, 'utf8').includes(`"round":"${round}","ev":"load"`);
    for (let i = 0; i < 60 && !loaded(); i += 1) await sleep(500);
    record({ round, ev: 'loaded', ok: loaded() });
    await sleep(3000);
    await voiceOver.clearSpokenPhraseLog();
    // VoiceOver follows keyboard focus to the autofocused button; read it
    // once so the log shows where the VO cursor is, then press it.
    record({ round, ev: 'item', text: await voiceOver.itemText() });
    await voiceOver.act();
    record({ round, ev: 'pressed' });
    let last = '';
    const end = Date.now() + 30000;
    while (Date.now() < end) {
      const phrase = await voiceOver.lastSpokenPhrase();
      if (phrase !== last) { record({ round, ev: 'phrase', text: phrase }); last = phrase; }
      await sleep(150);
    }
    fs.writeFileSync(path.join(out, `vo-log-${round}.json`), `${JSON.stringify(await voiceOver.spokenPhraseLog(), null, 1)}\n`);
    // Let the 40 s work end before the next round's page.
    await sleep(8000);
  }
} finally {
  await voiceOver.stop();
}
