import test from 'node:test';
import {createServer} from 'node:http';
import {once} from 'node:events';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));

function runHook(payload, env = {}) {
  const out = execFileSync(process.execPath, [join(ROOT, 'hooks', 'pre-tool-use.mjs')], {
    input: JSON.stringify(payload),
    env: { ...process.env, ...env },
    encoding: 'utf8',
    timeout: 10000,
  });
  return JSON.parse(out.trim() || '{}');
}

test('Antigravity window adapter routes chat/logic/story with zero API keys', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'hh-ag-llm-'));
  const prevTestDir = process.env.SOUL_TEST_DIR;
  const prevProfile = process.env.SOUL_PROFILE;
  process.env.SOUL_TEST_DIR = tmp;
  process.env.SOUL_PROFILE = 'test';
  const calls = [];
  globalThis.__AG_WINDOW_MOCK__ = async (req) => {
    calls.push(req);
    return {
      choices: [{ message: { role: 'assistant', content: '{"ok":true,"reply":"测试通过"}' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 42, completion_tokens: 12 },
    };
  };
  try {
    const { model } = await import(`../runtime/model.mjs?ag=${Date.now()}`);
    const llm = model();
    llm.configure({
      url: 'antigravity://window',
      model: 'antigravity',
      temperature: 0.75,
      priceIn: 0,
      priceOut: 0,
      window: 65536,
      qqUrl: 'ws://127.0.0.1:3001',
      owner: '100001',
      visionMode: 'chat',
      routes: {
        logic: { url: 'antigravity://window', model: 'antigravity', temperature: 0.2, window: 32768, priceIn: 0, priceOut: 0, priceCached: null },
        story: { url: 'antigravity://window', model: 'antigravity', temperature: 0.85, window: 65536, priceIn: 0, priceOut: 0, priceCached: null },
      },
    });
    const st = llm.settings();
    assert.equal(st.chatKeyMissing, false);
    assert.equal(st.routeStatus.logic.problem, '');
    assert.equal(st.routeStatus.story.problem, '');

    const rChat = await llm.ask('chat', 'system prompt', '{"text":"你好"}');
    assert.equal(rChat.reply, '测试通过');
    const rLogic = await llm.ask('probe', 'logic prompt', '{"step":1}');
    assert.equal(rLogic.ok, true);
    assert.equal(calls.length, 2);
    assert.equal(calls[0].lane, 'chat');
    assert.equal(calls[1].lane, 'logic');
  } finally {
    delete globalThis.__AG_WINDOW_MOCK__;
    if (prevTestDir === undefined) delete process.env.SOUL_TEST_DIR; else process.env.SOUL_TEST_DIR = prevTestDir;
    if (prevProfile === undefined) delete process.env.SOUL_PROFILE; else process.env.SOUL_PROFILE = prevProfile;
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('Nano Banana creation flavor needs no external API key and preserves Base Ref #1 + Wardrobe Ref #2', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'hh-ag-nb-'));
  const pngBytes = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64',
  );
  let captured = null;
  globalThis.__AG_IMAGE_MOCK__ = async (req) => {
    captured = req;
    return { sources: [{ base64: pngBytes.toString('base64') }] };
  };
  try {
    const { openCreation } = await import(`../companion-gate/providers/creation.js?nb=${Date.now()}`);
    const creation = openCreation({
      roleId: '小鲸鱼',
      conversationKey: 'private:100001',
      stateDir: join(tmp, 'state'),
      creationDir: join(tmp, 'creation'),
    }, {
      life: () => ({ date: '2026-12-22', current: { activity: '休息' }, day: { dayType: { name: '休息日' } } }),
    });
    const cur = creation.settings();
    const saved = creation.configure({
      revision: cur.revision,
      image: { flavor: 'nanobanana', resolution: '2k', ratio: '3:4' },
      song: cur.song,
      delivery: cur.delivery,
      auto: cur.auto,
    });
    assert.equal(saved.provider.image.ready, true);
    assert.equal(saved.provider.image.flavor, 'nanobanana');

    const baseAsset = await creation.addAsset({ kind: 'base', name: '固定基底三视图', base64: pngBytes.toString('base64') });
    const outfitAsset = await creation.addAsset({ kind: 'wardrobe', name: '白蓝蕾丝裙', base64: pngBytes.toString('base64') });
    const job = creation.submit({ kind: 'image', prompt: '在窗边微笑自拍', refs: ['白蓝蕾丝裙'] }, { kind: 'manual', id: 'nb-1' });
    let done = null;
    for (let i = 0; i < 40; i++) {
      done = creation.list().find((j) => j.id === job.id);
      if (done?.status === 'done' || done?.status === 'failed') break;
      await new Promise((r) => setTimeout(r, 50));
    }
    assert.equal(done?.status, 'done');
    assert.equal(done?.files?.length, 1);
    assert.equal(captured?.resolution, '2k');
    assert.equal(captured?.refs?.[0]?.id, baseAsset.id);
    assert.equal(captured?.refs?.[1]?.id, outfitAsset.id);
    creation.stop();
  } finally {
    delete globalThis.__AG_IMAGE_MOCK__;
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('PreToolUse hook strictly isolates ag-llm and ag-image windows while passing through normal sessions', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'hh-ag-hook-'));
  const freshDir = join(tmp, 'fresh');
  mkdirSync(join(freshDir, 'vision-staging', 'c1'), { recursive: true });
  mkdirSync(join(freshDir, 'creation-staging', 'j1'), { recursive: true });
  writeFileSync(join(freshDir, 'sessions.json'), JSON.stringify({
    version: 1,
    byConvId: {
      'conv-llm': { conversationId: 'conv-llm', role: 'ag-llm' },
      'conv-img': { conversationId: 'conv-img', role: 'ag-image' },
    },
  }));
  const env = { SOUL_DATA_DIR: tmp, SOUL_PROFILE: 'fresh' };
  try {
    // Unbound normal workspace conversation passes through untouched
    assert.deepEqual(runHook({ conversationId: 'normal-conv', toolCall: { name: 'run_command', args: {} } }, env), {});

    // ag-llm allows ONLY read_file on vision-staging/*.png/jpg (and emits permissionOverrides so no prompt pops up)
    const allowVis = runHook({
      conversationId: 'conv-llm',
      toolCall: { name: 'read_file', args: { Path: join(freshDir, 'vision-staging', 'c1', 'img_1.png') } },
    }, env);
    assert.equal(allowVis.decision, 'allow');
    assert.ok(Array.isArray(allowVis.permissionOverrides) && allowVis.permissionOverrides.some((p) => p.startsWith('read_file(')));
    const allowVid = runHook({
      conversationId: 'conv-llm',
      toolCall: { name: 'read_file', args: { Path: join(freshDir, 'vision-staging', 'c1', 'video_1.mp4') } },
    }, env);
    assert.equal(allowVid.decision, 'allow');
    assert.ok(Array.isArray(allowVid.permissionOverrides) && allowVid.permissionOverrides.some((p) => p.startsWith('read_file(')));
    assert.equal(runHook({
      conversationId: 'conv-llm',
      toolCall: { name: 'read_file', args: { Path: 'C:/Users/Public/secret.mp4' } },
    }, env).decision, 'deny');
    assert.equal(runHook({
      conversationId: 'conv-llm',
      toolCall: { name: 'read_file', args: { Path: 'C:/Windows/win.ini' } },
    }, env).decision, 'deny');
    assert.equal(runHook({
      conversationId: 'conv-llm',
      toolCall: { name: 'run_command', args: { CommandLine: 'whoami' } },
    }, env).decision, 'deny');
    assert.equal(runHook({
      conversationId: 'conv-llm',
      toolCall: { name: 'invoke_subagent', args: { TypeName: 'image-generator' } },
    }, env).decision, 'deny');

    // ag-image allows ONLY invoke_subagent(image-generator) + read_file on creation-staging/* with permissionOverrides
    const allowSub = runHook({
      conversationId: 'conv-img',
      toolCall: { name: 'invoke_subagent', args: { TypeName: 'image-generator', Role: 'Companion Image Generator' } },
    }, env);
    assert.equal(allowSub.decision, 'allow');
    assert.deepEqual(allowSub.permissionOverrides, ['invoke_subagent(image-generator)']);
    assert.equal(runHook({
      conversationId: 'conv-img',
      toolCall: { name: 'invoke_subagent', args: { TypeName: 'research' } },
    }, env).decision, 'deny');
    const allowRef = runHook({
      conversationId: 'conv-img',
      toolCall: { name: 'read_file', args: { Path: join(freshDir, 'creation-staging', 'j1', 'ref_1.png') } },
    }, env);
    assert.equal(allowRef.decision, 'allow');
    assert.ok(Array.isArray(allowRef.permissionOverrides) && allowRef.permissionOverrides.some((p) => p.startsWith('read_file(')));
    assert.equal(runHook({
      conversationId: 'conv-img',
      toolCall: { name: 'write_file', args: { Path: 'C:/evil.txt' } },
    }, env).decision, 'deny');
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('hunhe-mcp-server responds to stdio handshake and registers SoulCore 0.2.23 panel UI', async t => {
  const methods=[];
  let plugin=false;
  const mock=createServer((req,res)=>{
    methods.push(req.method);
    if(plugin)res.setHeader('X-Hunhe-Channel','antigravity');
    res.end('{}');
  });
  mock.listen(0,'127.0.0.1');await once(mock,'listening');
  t.after(()=>mock.close());
  const child = spawn(process.execPath, [join(ROOT, 'mcp', 'hunhe-mcp-server.mjs')], {
    stdio: ['pipe', 'pipe', 'pipe'],
    env:{...process.env,SOUL_PORT:String(mock.address().port)},
  });
  let buf = '';
  const pending = new Map();
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    buf += chunk;
    for (let nl = buf.indexOf('\n'); nl !== -1; nl = buf.indexOf('\n')) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line) continue;
      try {
        const msg = JSON.parse(line);
        if (msg.id !== undefined && pending.has(msg.id)) {
          pending.get(msg.id)(msg);
          pending.delete(msg.id);
        }
      } catch {}
    }
  });
  const rpc = (method, params = {}, id = Math.floor(Math.random() * 1e6)) => new Promise((res, rej) => {
    const t = setTimeout(() => rej(new Error('timeout ' + method)), 8000);
    pending.set(id, (msg) => { clearTimeout(t); res(msg); });
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  });
  try {
    const init = await rpc('initialize', {
      protocolVersion: '2025-03-26',
      capabilities: {},
      clientInfo: { name: 'test', version: '1.0.0' },
    });
    assert.equal(init.result.serverInfo.name, 'companion-gate');
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
    const tools = await rpc('tools/list');
    const names = tools.result.tools.map((t) => t.name);
    assert.ok(names.includes('companion_panel'));
    assert.ok(names.includes('companion_app_request'));
    assert.ok(names.includes('companion_status'));
    const status=async()=>JSON.parse((await rpc('tools/call',{name:'companion_status',arguments:{}})).result.content[0].text);
    assert.equal((await status()).ok,false);
    assert.deepEqual(methods,['HEAD']); // 同端口的其他版本不能收到操作
    plugin=true;
    assert.equal((await status()).ok,true);
    assert.deepEqual(methods,['HEAD','HEAD','POST']);
    const resources = await rpc('resources/list');
    assert.ok(resources.result.resources.some((r) => r.uri === 'ui://companion-gate/panel.html'));
  } finally {
    child.kill();
  }
});

test('Owner private chat video & mp4 file watching is owner-only, caches mp4, enforces size limit, and degrades on non-AG routes', async () => {
  const { collectVideos, videoParts, cachedVideo } = await import('../runtime/media.mjs');
  const { model } = await import('../runtime/model.mjs');
  const { onebot } = await import('../runtime/onebot.mjs');
  const { WebSocketServer } = await import('ws');
  const { createServer } = await import('node:http');
  const { once } = await import('node:events');

  // Minimal valid ISO BMFF MP4 header bytes (`....ftypisom....`)
  const sampleMp4 = Buffer.from([
    0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70,
    0x69, 0x73, 0x6f, 0x6d, 0x00, 0x00, 0x02, 0x00,
    0x69, 0x73, 0x6f, 0x6d, 0x6d, 0x70, 0x34, 0x31,
  ]);
  const b64Mp4 = 'base64://' + sampleMp4.toString('base64');

  // 1. Direct collection, SSRF guard & size limit check
  const collected = await collectVideos([
    { label: '视频', kind: 'video', isFile: false, name: 'clip.mp4', data: { base64: b64Mp4 } },
    { label: '视频', kind: 'video', isFile: true, name: 'huge.mp4', data: { size: 99 * 1024 * 1024 } },
  ]);
  const ssrfBlocked = await collectVideos([
    { label: '视频', kind: 'video', isFile: true, name: 'evil.mp4', data: { url: 'http://127.0.0.1/asn.com/qqdownloadftnv5' } },
  ]);
  assert.match(ssrfBlocked[0].error, /白名单/);
  assert.equal(collected.length, 2);
  assert.ok(collected[0].id?.endsWith('.mp4'));
  assert.ok(cachedVideo(collected[0].id)?.path);
  assert.equal(collected[1].tooLarge, true);
  assert.match(collected[1].error, /上限/);

  const vParts = videoParts(collected);
  assert.equal(vParts.length, 1);
  assert.equal(vParts[0].type, 'video_file');
  assert.equal(vParts[0].video_file.mime, 'video/mp4');

  // 2. model.visual: owner + Antigravity gets video_file; public gets stripped; non-AG degrades cleanly
  const m = model();
  m.configure({ url: 'antigravity://window', model: 'antigravity', visionMode: 'chat', owner: '123456', qqUrl: 'ws://127.0.0.1:3001', temperature: 0, priceIn: 0, priceOut: 0 });
  const ownerVis = await m.visual([collected[0]], false);
  assert.equal(ownerVis.hasVideo, true);
  assert.equal(ownerVis.parts?.length, 1);
  assert.equal(ownerVis.parts[0].type, 'video_file');
  const pubVis = await m.visual([collected[0]], true);
  assert.ok(!pubVis.parts?.length);

  m.configure({ url: 'https://api.example.invalid/v1', model: 'gpt-4o', key: 'k', visionMode: 'chat', owner: '123456', qqUrl: 'ws://127.0.0.1:3001', temperature: 0, priceIn: 0, priceOut: 0 });
  const nonAgVis = await m.visual([collected[0]], false);
  assert.equal(nonAgVis.unreadable, true);
  assert.match(nonAgVis.visual, /不支持直接看视频/);

  // 3. OneBot: owner private video & mp4 file trigger receive() with media(); group/visitor video is strictly ignored
  const server = createServer();
  const wss = new WebSocketServer({ server });
  let sock;
  wss.on('connection', (s) => {
    sock = s;
    s.on('message', (raw) => {
      const q = JSON.parse(raw);
      const data = q.action === 'get_login_info' ? { user_id: 555555 }
        : q.action === 'get_status' ? { online: true }
        : q.action === 'get_file' ? { base64: b64Mp4 }
        : {};
      s.send(JSON.stringify({ echo: q.echo, retcode: 0, data }));
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const received = [];
  const qq = onebot(async (text, _ws, ev) => {
    const media = ev.media ? await ev.media() : undefined;
    received.push({ kind: ev.kind, text, media });
  }, () => {}, { waitMs: 0, canSee: () => true });
  try {
    qq.connect({ url: 'ws://127.0.0.1:' + server.address().port, owner: '123456', groups: ['444444'], visitors: true, visitorWhitelist: ['777777'] });
    for (let i = 0; i < 40 && qq.status() !== '已连接'; i++) await new Promise((r) => setTimeout(r, 25));
    assert.equal(qq.status(), '已连接');
    const nowSec = Math.floor(Date.now() / 1000);
    // Group video with @ -> text has no [视频] and no media
    sock.send(JSON.stringify({
      post_type: 'message', message_type: 'group', sub_type: 'normal', group_id: 444444, user_id: 123456, message_id: 901, time: nowSec,
      message: [{ type: 'at', data: { qq: '555555' } }, { type: 'video', data: { file: 'grp.mp4', base64: b64Mp4 } }],
    }));
    // Visitor private video -> strictly ignored (text becomes empty -> dropped)
    sock.send(JSON.stringify({
      post_type: 'message', message_type: 'private', sub_type: 'friend', user_id: 777777, message_id: 902, time: nowSec,
      message: [{ type: 'video', data: { file: 'vis.mp4', base64: b64Mp4 } }],
    }));
    // Owner private video + private mp4 file -> both received and resolved!
    sock.send(JSON.stringify({
      post_type: 'message', message_type: 'private', sub_type: 'friend', user_id: 123456, message_id: 903, time: nowSec,
      message: [{ type: 'video', data: { file: 'owner.mp4', base64: b64Mp4 } }, { type: 'text', data: { text: '帮我看看这个分镜' } }],
    }));
    sock.send(JSON.stringify({
      post_type: 'message', message_type: 'private', sub_type: 'friend', user_id: 123456, message_id: 904, time: nowSec,
      message: [{ type: 'file', data: { name: 'pv-cut.mp4', file: 'pv-cut.mp4', file_id: 'f1', base64: b64Mp4 } }],
    }));
    for (let i = 0; i < 40 && received.length < 3; i++) await new Promise((r) => setTimeout(r, 30));
    const grp = received.find((r) => r.kind === 'group');
    assert.ok(grp && !grp.media, 'group video must not be downloaded');
    assert.ok(!received.some((r) => r.kind === 'visitor'), 'visitor video must be ignored');
    const ownerMsgs = received.filter((r) => r.kind === 'owner');
    assert.equal(ownerMsgs.length, 2);
    assert.equal(ownerMsgs[0].media?.[0]?.kind, 'video');
    assert.ok(ownerMsgs[0].media?.[0]?.id?.endsWith('.mp4'));
    assert.equal(ownerMsgs[1].media?.[0]?.kind, 'video');
    assert.equal(ownerMsgs[1].media?.[0]?.name, 'pv-cut.mp4');
  } finally {
    qq.disconnect();
    wss.close();
    server.close();
  }
});
