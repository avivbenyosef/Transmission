// End-to-end check of the page in headless Chrome with a fake camera.
// Usage: node test/page.check.mjs [path-to-y4m]
// Uses the Chrome DevTools protocol directly, so it needs no npm packages.
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, existsSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..');
const clip = resolve(process.argv[2] || join(here, 'fixtures/person.y4m'));
const shotDir = process.env.SHOT_DIR || mkdtempSync(join(tmpdir(), 'vanish-shots-'));
const PORT = 4799;
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const server = spawn('python3', [join(root, 'server.py'), '--port', String(PORT), '--dry-run'], {
  stdio: ['ignore', 'pipe', 'inherit'],
});
await new Promise((ok) => server.stdout.once('data', ok));

const profile = mkdtempSync(join(tmpdir(), 'vanish-profile-'));
const chrome = spawn(CHROME, [
  '--headless=new',
  `--user-data-dir=${profile}`,
  '--remote-debugging-port=0',
  '--use-fake-device-for-media-stream',
  '--use-fake-ui-for-media-stream',
  `--use-file-for-fake-video-capture=${clip}`,
  '--autoplay-policy=no-user-gesture-required',
  // Headless Chrome still plays sound on the speakers. The effect sound must not be heard during tests.
  '--mute-audio',
  '--window-size=1280,720',
  '--no-first-run',
  '--enable-gpu',
  '--use-angle=metal',
  'about:blank',
], { stdio: 'ignore' });

let failed = false;
const check = (ok, label, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? `  (${detail})` : ''}`);
  if (!ok) failed = true;
};

try {
  const portFile = join(profile, 'DevToolsActivePort');
  for (let i = 0; i < 100 && !existsSync(portFile); i++) await sleep(100);
  const debugPort = readFileSync(portFile, 'utf8').split('\n')[0];
  const targets = await (await fetch(`http://127.0.0.1:${debugPort}/json`)).json();
  const page = targets.find((t) => t.type === 'page');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((ok, bad) => { ws.onopen = ok; ws.onerror = bad; });
  let nextId = 1;
  const waiting = new Map();
  const logs = [];
  ws.onmessage = (message) => {
    const data = JSON.parse(message.data);
    if (data.id && waiting.has(data.id)) {
      waiting.get(data.id)(data);
      waiting.delete(data.id);
    } else if (data.method === 'Runtime.consoleAPICalled') {
      logs.push(`${data.params.type}: ${data.params.args.map((a) => a.value ?? a.description).join(' ')}`);
    } else if (data.method === 'Runtime.exceptionThrown') {
      logs.push(`exception: ${data.params.exceptionDetails.exception?.description || data.params.exceptionDetails.text}`);
    }
  };
  const send = (method, params = {}) => new Promise((ok) => {
    const id = nextId++;
    waiting.set(id, ok);
    ws.send(JSON.stringify({ id, method, params }));
  });
  const evaluate = async (expression) => {
    const reply = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (reply.result?.exceptionDetails) throw new Error(reply.result.exceptionDetails.exception?.description || 'evaluate failed');
    return reply.result?.result?.value;
  };
  const shot = async (name) => {
    const reply = await send('Page.captureScreenshot', { format: 'png' });
    const file = join(shotDir, `${name}.png`);
    writeFileSync(file, Buffer.from(reply.result.data, 'base64'));
    return file;
  };
  const snapshot = () => evaluate('JSON.stringify(window.vanishCam ? {running: window.vanishCam.running, ...window.vanishCam.snapshot} : null)').then(JSON.parse);
  const waitFor = async (label, test, timeout = 30000) => {
    const end = Date.now() + timeout;
    let last;
    while (Date.now() < end) {
      last = await snapshot().catch(() => null);
      if (last && test(last)) return last;
      await sleep(150);
    }
    throw new Error(`timed out waiting for: ${label}. Last: ${JSON.stringify(last)}`);
  };

  await send('Runtime.enable');
  await send('Page.enable');
  await send('Page.navigate', { url: `http://127.0.0.1:${PORT}/?manual` });
  await sleep(800);
  await evaluate("localStorage.clear(); document.getElementById('startBtn').click(); true");

  const started = await waitFor('page running with a mask', (s) => s.running && s.maskReady, 60000);
  check(true, 'camera and models start', `${started.size.join('x')}`);
  await sleep(2500);
  const idle = await snapshot();
  const expectPerson = !clip.includes('empty');
  check(idle.hasFace === expectPerson, expectPerson ? 'face is found' : 'no face in an empty room');
  // The model can mark a few stray pixels in an empty frame, so "no person" means a tiny area.
  const maskArea = idle.maskBox ? idle.maskBox.w * idle.maskBox.h : 0;
  check(expectPerson ? maskArea > 0.1 : maskArea < 0.02, expectPerson ? 'person mask is found' : 'no person mask in an empty room', `${(maskArea * 100).toFixed(1)}% of the frame`);
  check(idle.fps > 8, 'frames keep flowing', `${idle.fps.toFixed(1)} fps`);
  check(idle.coverage > 0.3, 'background plate is learned', `${Math.round(idle.coverage * 100)}%`);
  check(idle.state === 'IDLE', 'stays idle without the gesture', idle.state);
  console.log('shot', await shot('1-idle'));

  await evaluate('window.vanishCam.machine.options.vanishMs = 1500; window.vanishCam.testVanish(); true');
  await waitFor('vanishing', (s) => s.state === 'VANISHING', 5000);
  await sleep(600);
  console.log('shot', await shot('2-vanishing'));
  await waitFor('gone', (s) => s.state === 'GONE' || s.state === 'DONE', 5000);
  await sleep(200);
  console.log('shot', await shot('3-gone'));
  await waitFor('done', (s) => s.state === 'DONE', 5000);
  const toastAfterTest = await evaluate("document.getElementById('toast').textContent");
  check(/not ended/.test(toastAfterTest), 'test run does not end the call', toastAfterTest);

  await evaluate('window.vanishCam.comeBack(); true');
  await waitFor('back to idle', (s) => s.state === 'IDLE', 5000);
  check(true, 'come back returns to idle');

  // Use the real keyboard shortcut and effect timings, not the slow teleport override.
  check(await evaluate(`document.getElementById('exit').value === 'foreheadTouch'`),
    'teleport is the default active exit');
  await evaluate(`delete window.vanishCam.machine.options.vanishMs;
    document.getElementById('toast').textContent = '';
    window.dispatchEvent(new KeyboardEvent('keydown', {key:'b'})); true`);
  await waitFor('abduction', (s) => s.state === 'VANISHING', 5000);
  check(await evaluate(`(async () => window.vanishCam.machine.effect ===
    (await import('./effects/abduction.js')).abduction)()`), 'B selects abduction');
  await sleep(900);
  console.log('shot', await shot('4-abduction'));
  await waitFor('abduction preview done', (s) => s.state === 'DONE', 6000);
  check(await evaluate(`/Test run: the call was not ended/.test(document.getElementById('toast').textContent)`),
    'abduction preview does not end the call');
  await evaluate('window.vanishCam.comeBack(); true');
  await waitFor('abduction return', (s) => s.state === 'IDLE', 5000);
  check(await evaluate(`document.getElementById('exit').value === 'foreheadTouch'`),
    'preview leaves the active exit unchanged');
  check(!(await snapshot()).trackingArms, 'preview does not activate pose tracking');
  check(await evaluate(`(() => {
    const selector = document.getElementById('exit');
    selector.value = 'handsRaised';
    selector.dispatchEvent(new Event('change'));
    return document.getElementById('foreheadSettings').hidden &&
      JSON.parse(localStorage.getItem('vanish-cam-settings')).gesture === 'handsRaised';
  })()`), 'selecting abduction saves it and hides forehead controls');
  await waitFor('arm tracking after switching exits', (s) => s.trackingArms);
  await evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', {key:'d'})); true`);
  await sleep(300);
  console.log('shot', await shot('5-arm-tracking'));
  await evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', {key:'d'})); true`);

  // Scan a green wall, then show the fixture with a changing light beside it.
  await evaluate(`(async () => {
    window.originalCamera = document.getElementById('cam').srcObject;
    window.wall = document.createElement('canvas');
    wall.width = originalCamera.getVideoTracks()[0].getSettings().width;
    wall.height = originalCamera.getVideoTracks()[0].getSettings().height;
    window.fixture = await createImageBitmap(document.getElementById('cam'));
    window.light = null;
    window.paint = setInterval(() => {
      const ctx = wall.getContext('2d');
      ctx.fillStyle = '#229944';
      ctx.fillRect(0, 0, wall.width, wall.height);
      if (light) {
        ctx.drawImage(fixture, 0, 0);
        ctx.fillStyle = light;
        ctx.fillRect(40, 40, 100, 100);
      }
    }, 40);
    document.getElementById('cam').srcObject = wall.captureStream(25);
    await document.getElementById('cam').play();
  })()`);
  await evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', {key:'s'}));
    window.vanishCam.testVanish(); document.getElementById('beamBtn').click(); true`);
  const countdown = await snapshot();
  check(countdown.scanning && countdown.state === 'IDLE', 'scan blocks test effect');
  await waitFor('room locked', s => s.plateLocked && !s.scanning, 8000);
  await evaluate(`window.light = 'red'`);
  await evaluate(`document.getElementById('scanBtn').click(); document.getElementById('scanBtn').click(); true`);
  const cancelled = await snapshot();
  check(cancelled.plateLocked && !cancelled.scanning, 'cancel preserves locked room');
  await sleep(1000);

  // A real run: the gesture path ends in a hang-up request. The server is in dry-run mode.
  await evaluate("window.vanishCam.machine.options.vanishMs = 300; window.vanishCam.machine.trigger(performance.now()); true");
  const sample = () => evaluate(`[[90,90],[640,360]].map(([x,y]) =>
    Array.from(document.getElementById('out').getContext('2d').getImageData(x,y,1,1).data))`);
  await waitFor('gone after real run', s => s.state === 'GONE', 8000);
  const [red, center] = await sample();
  await evaluate(`window.light = 'blue'`);
  await waitFor('done after real run', (s) => s.state === 'DONE', 8000);
  const [blue, later] = await sample();
  check(red[0] > 220 && blue[2] > 220 && blue[0] < 40, 'light changes while gone', JSON.stringify([red, blue]));
  const green = ([r,g,b]) => Math.abs(r-34)<6 && Math.abs(g-153)<6 && Math.abs(b-68)<6;
  check([center, later].every(pixel => green(pixel) === expectPerson),
    'only the person is replaced by the scan', JSON.stringify([center, later]));
  await evaluate("document.getElementById('liveBackground').click(); true");
  await sleep(300);
  check((await sample()).every(green), 'frozen mode restores the full scan without rescanning');
  // The server looks for a call in several apps before it answers, so wait for its message.
  let toastAfterReal = '';
  for (let i = 0; i < 60; i++) {
    toastAfterReal = await evaluate("document.getElementById('toast').textContent");
    if (toastAfterReal && !/Test run|Practice/.test(toastAfterReal)) break;
    await sleep(150);
  }
  check(toastAfterReal.length > 0 && !/Test run|Practice/.test(toastAfterReal), 'real run asks the server to hang up', toastAfterReal);

  // MediaPipe prints its startup notes through console.error with an INFO or W prefix.
  const errors = logs.filter((l) => /^(error|exception)/.test(l) && !/^error: (INFO|W\d|I\d)/.test(l));
  check(errors.length === 0, 'no console errors', errors.slice(0, 3).join(' | '));
  if (process.env.VERBOSE) console.log(logs.join('\n'));
  ws.close();
} catch (error) {
  failed = true;
  console.log(`FAIL  ${error.message}`);
} finally {
  chrome.kill();
  server.kill();
  await sleep(300);
  rmSync(profile, { recursive: true, force: true });
}
console.log(`screenshots: ${shotDir}`);
process.exit(failed ? 1 : 0);
