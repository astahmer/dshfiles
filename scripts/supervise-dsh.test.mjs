import assert from 'node:assert/strict'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { superviseDsh } from './supervise-dsh.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const controller = pathToFileURL(join(root, 'plugins/@dshfiles/thread-sidebar/src/restart-controller.ts')).href

async function fixture(t, mode) {
  const home = await mkdtemp(join(tmpdir(), 'dsh-supervisor-test-'))
  t.after(async () => {
    assert.equal(dirname(resolve(home)), resolve(tmpdir()))
    assert.ok(home.startsWith(join(resolve(tmpdir()), 'dsh-supervisor-test-')))
    await rm(home, { recursive: true, force: true })
  })
  const program = join(home, 'core.mjs')
  await writeFile(
    program,
    `
import {readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {createRestartController} from ${JSON.stringify(controller)};
const home=process.env.DSH_HOME;
const path=join(home,'runs.json');
const previous=JSON.parse(await readFile(path,'utf8').catch(()=>'[]'));
previous.push({runId:process.env.DSH_RESTART_RUN_ID,requestPath:process.env.DSH_RESTART_REQUEST_PATH});
await writeFile(path,JSON.stringify(previous));
const mode=${JSON.stringify(mode)};
if(previous.length===1){
 if(mode==='native-request'){
  const controller=createRestartController({appExit:code=>process.exit(code)},{scheduleExit:exit=>void exit(),recordRunningSessions:async()=>{await writeFile(join(home,'flushed'),'yes')}});
  if(!controller.available) throw new Error('Native controller unavailable under supervisor');
  await controller.request();
 } else if(mode==='wrong-marker'){
  await writeFile(process.env.DSH_RESTART_REQUEST_PATH,'wrong-run-id');process.exit(75);
 } else if(mode==='no-marker'){process.exit(75)}
 else if(mode==='crash'){process.exit(9)}
 else if(mode==='killed'){process.kill(process.pid,'SIGKILL')}
 else if(mode==='killed-after-request'){
  await writeFile(process.env.DSH_RESTART_REQUEST_PATH,process.env.DSH_RESTART_RUN_ID);
  process.kill(process.pid,'SIGKILL');
 }
 else if(mode==='url'){
  const {watchFile,unwatchFile}=await import('node:fs');
  const {stat}=await import('node:fs/promises');
  const recorded=new Promise((resolveRecorded,rejectRecorded)=>{
   const watched=join(home,'runtime/web-url');
   const timer=setTimeout(()=>{unwatchFile(watched);rejectRecorded(new Error('Launch URL not recorded'))},3000);
   // No kernel inotify watch is needed for this short-lived fixture.
   watchFile(watched,{interval:20},async()=>{
    const url=await readFile(join(home,'runtime/web-url'),'utf8').catch(()=>'');
    if(!url.includes('synthetic-fixture-only'))return;
    const info=await stat(join(home,'runtime/web-url'));
    if((info.mode&0o777)!==0o600)throw new Error('Launch URL file is not private');
    await writeFile(join(home,'url-checked'),'yes');
    clearTimeout(timer);unwatchFile(watched);resolveRecorded();
   });
  });
  process.stdout.write('dsh manuel: http://127.0.0.1:12345/?tok');
  process.stdout.write('en=synthetic-fixture-only\\n');
  await recorded;
 } else if(mode==='wait'){
  process.stdout.write('fixture-ready\\n');
  setInterval(()=>{},10000);
 }
}
`,
  )
  let output = ''
  const options = {
    home,
    command: process.execPath,
    args: ['--experimental-strip-types', program],
    cwd: home,
    env: { PATH: process.env.PATH, HOME: home },
    stdout: {
      write: chunk => {
        output += String(chunk)
        return true
      },
    },
  }
  return { home, options, runs: async () => JSON.parse(await readFile(join(home, 'runs.json'), 'utf8')), output: () => output }
}

test('native restart controller is available and its confirmed request restarts exactly once', async t => {
  const f = await fixture(t, 'native-request')
  const preparation = [{ command: process.execPath, args: ['-e', 'require("node:fs").appendFileSync("prepared", "x")'] }]
  assert.equal(await superviseDsh({ ...f.options, stdout: process.stdout, preparation }), 0)
  assert.equal(await readFile(join(f.home, 'prepared'), 'utf8'), 'xx')
  const runs = await f.runs()
  assert.equal(runs.length, 2)
  assert.notEqual(runs[0].runId, runs[1].runId)
  assert.equal(await readFile(join(f.home, 'flushed'), 'utf8'), 'yes')
  for (const run of runs) assert.equal(run.requestPath, join(f.home, 'runtime', `dsh-web-restart-${run.runId}.request`))
  assert.deepEqual(await readdir(join(f.home, 'runtime')), [])
})

for (const mode of ['wrong-marker', 'no-marker', 'crash']) {
  test(`${mode} never triggers an automatic restart`, async t => {
    const f = await fixture(t, mode)
    assert.equal(await superviseDsh(f.options), mode === 'crash' ? 9 : 75)
    assert.equal((await f.runs()).length, 1)
  })
}

test('each restart re-reads the launch plan, so safe mode on or off applies to the next Host', async t => {
  const f = await fixture(t, 'native-request')
  const plans = []
  const warnings = captureStderr(t)
  const plan = () => {
    const safe = plans.length === 0
    plans.push(safe)
    return safe
      ? { args: [...f.options.args, 'safe'], preparation: [], notice: 'Safe mode: booting web-safe' }
      : { args: f.options.args, preparation: [{ command: process.execPath, args: ['-e', 'require("node:fs").appendFileSync("prepared", "x")'] }] }
  }
  assert.equal(await superviseDsh({ ...f.options, args: undefined, stdout: process.stdout, plan }), 0)
  assert.deepEqual(plans, [true, false])
  assert.equal(await readFile(join(f.home, 'prepared'), 'utf8'), 'x')
  assert.equal((await f.runs()).length, 2)
  assert.ok(warnings.some(line => line.includes('Safe mode: booting web-safe')))
})

test('startup preparation failure never launches a Host', async t => {
  const f = await fixture(t, 'native-request')
  assert.equal(await superviseDsh({ ...f.options, stdout: process.stdout, preparation: [{ command: process.execPath, args: ['-e', 'process.exit(7)'] }] }), 7)
  await assert.rejects(f.runs(), /ENOENT/)
})

/** Record the supervisor's own warnings: spawn needs a real stream for the Host's stderr. */
function captureStderr(t) {
  const lines = []
  const write = process.stderr.write
  process.stderr.write = (chunk, ...rest) => (lines.push(String(chunk)), write.call(process.stderr, chunk, ...rest))
  t.after(() => {
    process.stderr.write = write
  })
  return lines
}

test('a Host killed by a signal reports that signal, not a blanket 143', async t => {
  const f = await fixture(t, 'killed')
  const warnings = captureStderr(t)
  assert.equal(await superviseDsh(f.options), 137)
  assert.equal((await f.runs()).length, 1)
  assert.ok(warnings.some(line => /Host \d+ ended with signal SIGKILL \(status 137\); restart request absent\./.test(line)))
})

test('a Host that dies by a signal after asking for a restart is not restarted, and the supervisor says why', async t => {
  const f = await fixture(t, 'killed-after-request')
  const warnings = captureStderr(t)
  assert.equal(await superviseDsh(f.options), 137)
  assert.equal((await f.runs()).length, 1)
  assert.ok(warnings.some(line => line.includes('restart request confirmed')))
  assert.ok(warnings.some(line => line.includes('died by SIGKILL before exiting with 75, so DSH stays stopped')))
  assert.ok(!warnings.some(line => line.includes('Supervisor received')))
})

test('a preparation step killed by a signal reports that signal', async t => {
  const f = await fixture(t, 'native-request')
  const warnings = captureStderr(t)
  const preparation = [{ command: process.execPath, args: ['-e', 'process.kill(process.pid, "SIGKILL")'] }]
  assert.equal(await superviseDsh({ ...f.options, stdout: process.stdout, preparation }), 137)
  assert.ok(warnings.some(line => line.includes('Startup preparation failed (signal SIGKILL (status 137))')))
  await assert.rejects(f.runs(), /ENOENT/)
})

test('termination stops only its child and suppresses restart', async t => {
  const f = await fixture(t, 'wait')
  const warnings = captureStderr(t)
  let requested = false
  const stdout = {
    write: chunk => {
      if (!requested && String(chunk).includes('fixture-ready')) {
        requested = true
        process.emit('SIGTERM')
      }
      return true
    },
  }
  assert.equal(await superviseDsh({ ...f.options, stdout }), 143)
  assert.equal((await f.runs()).length, 1)
  assert.ok(warnings.some(line => line.includes('Supervisor received SIGTERM; stopping the Host and not restarting it.')))
})

/**
 * Run the supervisor in its own process, as launch-dsh does, so a signal meets Node's real default handler. Its fake
 * core drains like DSH core: the first SIGINT starts a slow shutdown, a second one exits at once; `ignore` models a
 * Host whose event loop is blocked and never acts on a signal.
 */
async function signalledSupervisor(t, { core, forceKillAfterMs }) {
  const { spawn } = await import('node:child_process')
  const home = await mkdtemp(join(tmpdir(), 'dsh-supervisor-test-'))
  t.after(async () => {
    assert.ok(home.startsWith(join(resolve(tmpdir()), 'dsh-supervisor-test-')))
    await rm(home, { recursive: true, force: true })
  })
  const program = join(home, 'core.mjs')
  await writeFile(
    program,
    `
import {writeFileSync} from 'node:fs';
const mode=${JSON.stringify(core)};
let interrupts=0;
process.on('SIGINT',()=>{
 if(mode==='ignore')return;
 if(++interrupts>1)process.exit(130);
 setTimeout(()=>process.exit(130),4000);
});
setInterval(()=>{},10000);
writeFileSync(${JSON.stringify(join(home, 'core.pid'))},String(process.pid));
`,
  )
  const driver = join(home, 'driver.mjs')
  await writeFile(
    driver,
    `
import {superviseDsh} from ${JSON.stringify(pathToFileURL(join(root, 'scripts/supervise-dsh.mjs')).href)};
process.exitCode=await superviseDsh({home:${JSON.stringify(home)},command:process.execPath,args:[${JSON.stringify(program)}],cwd:${JSON.stringify(home)},env:{PATH:process.env.PATH,HOME:${JSON.stringify(home)}}${forceKillAfterMs === undefined ? '' : `,forceKillAfterMs:${forceKillAfterMs}`}});
`,
  )
  const supervisor = spawn(process.execPath, [driver], { stdio: ['ignore', 'ignore', 'pipe'] })
  let stderr = ''
  supervisor.stderr.on('data', chunk => (stderr += String(chunk)))
  const exited = new Promise(resolveExit => supervisor.once('exit', (code, signal) => resolveExit({ code, signal, at: Date.now() })))
  const corePid = await (async () => {
    for (let attempt = 0; attempt < 200; attempt++) {
      const pid = await readFile(join(home, 'core.pid'), 'utf8').catch(() => '')
      if (pid !== '') return Number(pid)
      await new Promise(resolveWait => setTimeout(resolveWait, 25))
    }
    throw new Error('fake core never started')
  })()
  const alive = pid => {
    try {
      process.kill(pid, 0)
      return true
    } catch {
      return false
    }
  }
  t.after(() => {
    if (alive(corePid)) process.kill(corePid, 'SIGKILL')
  })
  return { supervisor, exited, corePid, alive, stderr: () => stderr }
}

test('a repeated Ctrl+C escalates to the Host and the supervisor never exits before it', async t => {
  const run = await signalledSupervisor(t, { core: 'drain' })
  const start = Date.now()
  run.supervisor.kill('SIGINT')
  await new Promise(resolveWait => setTimeout(resolveWait, 200))
  run.supervisor.kill('SIGINT')
  const result = await run.exited
  // Without escalation the second SIGINT killed the supervisor and orphaned a Host still draining.
  assert.equal(run.alive(run.corePid), false, 'the Host outlived its supervisor')
  assert.deepEqual({ code: result.code, signal: result.signal }, { code: 130, signal: null })
  assert.ok(result.at - start < 2000, `exit took ${result.at - start} ms; the second Ctrl+C must not wait out the drain`)
})

test('a Host that never acts on the signal is force-killed after the grace period', async t => {
  const run = await signalledSupervisor(t, { core: 'ignore', forceKillAfterMs: 300 })
  const start = Date.now()
  run.supervisor.kill('SIGINT')
  const result = await run.exited
  assert.equal(run.alive(run.corePid), false, 'the Host outlived its supervisor')
  assert.equal(result.code, 130)
  assert.ok(result.at - start < 3000, `exit took ${result.at - start} ms`)
  assert.match(run.stderr(), /still running 300 ms after SIGINT; killing it/)
})

test('split launch URL is privately recorded during the run and removed at exit', async t => {
  const f = await fixture(t, 'url')
  assert.equal(await superviseDsh(f.options), 0)
  assert.match(f.output(), /synthetic-fixture-only/)
  assert.equal(await readFile(join(f.home, 'url-checked'), 'utf8'), 'yes')
  await assert.rejects(readFile(join(f.home, 'runtime/web-url')), /ENOENT/)
})
