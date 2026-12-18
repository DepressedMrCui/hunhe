import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
process.env.SOUL_PROFILE='test';
process.env.SOUL_TEST_DIR=mkdtempSync(join(tmpdir(),'soul-kit-'));
const {bootstrap}=await import('../runtime/bootstrap.mjs');
const rt=await bootstrap();
const {engine}=await import('../runtime/engine.mjs');
const {commitImport,parseParts,guide}=await import('../runtime/import.mjs');
const {loadTonePack}=await import('../companion-gate/features/state-tone.js');
const e=engine(rt);
const examples=[...guide().matchAll(/```json\s*([^\x60]+)```/g)].map(m=>JSON.parse(m[1]));
const [card,month,days,stories,tone,one]=examples;
const pack=JSON.parse(readFileSync(new URL('../companion-gate/data/tone-packs/gentle.json',import.meta.url),'utf8'));
const stages=Object.entries(pack.stages).map(([n,data])=>({...data,format:'soul/1',role:card.role,kind:'stage',stage:Number(n)}));
const all=[card,month,days,stories,tone,...stages];
const text=JSON.stringify(all);
const preview=data=>e.action('previewImport',{text:JSON.stringify(data)});
const base='## 3. 人工规则\n保留原文。\n## 4. 自定义边界\n不变。';
const original={personaFull:'# 旧卡\n'+base,personaCore:'# 旧核心\n'+base};
rt.persona.write(original);
test('外部角色制作',async t=>{
  t.after(()=>e.close());
  await t.test('社交三栏可选，缺栏、重样和越界字段拦截',async()=>{
    const {social,...old}=tone;
    assert.ok((await preview([old,...stages])).pack);
    for(const bad of [null,{}, {...social,dislike:social.normal},{...social,owner:'越界'},{...social,normal:'长'.repeat(361)}])
      await assert.rejects(preview([{...tone,social:bad},...stages]),/社交性格/);
  });
  await t.test('模板六段可解析，多文件、代码围栏、转义和截断',()=>{
    assert.equal(examples.length,6);
    const v=JSON.stringify([{...card,identity:'引号 " 和括号 ]'}]);
    assert.equal(parseParts('```json\n'+v+'\n```\n'+v).length,2);
    assert.throws(()=>parseParts(text.slice(0,-3)));
  });
  await t.test('无效日期、时段缺口、睡眠事件、性格缺格、混名和未知字段在写入前拦截',async()=>{
    for(const mutate of [
      a=>a[1].days[0].date='2027-02-30',
      a=>a[2].days[0].items[1].start='07:20',
      a=>a[3].days[0].stories[0].time='01:00',
      a=>a[3].days[0].stories[1].time='10:45',
      a=>a[5]=one,a=>a[2].role='混入',a=>a[0].personaFull='覆盖',a=>a[4].id='../a',a=>a.pop()
    ]){const a=structuredClone(all);mutate(a);await assert.rejects(preview(a))}
    assert.deepEqual(rt.persona.read().values,original);
  });
  await t.test('拒绝过时预览，写入异常回滚',async()=>{
    const pr=await preview(all);
    assert.equal(pr.days.length,1);assert.ok(pr.curves[0].curve.length>=96);
    assert.deepEqual(rt.persona.read().values,original);
    const input={text,stamp:pr.stamp};
    await assert.rejects(e.action('commitImport',{...input,text:text.replace('叶岚，也叫','叶岚，又叫')}),/预检/);
    const before=rt.bond.archetype();
    await assert.rejects(commitImport(rt,async()=>({status:400}),input),/日程保存失败/);
    assert.deepEqual(rt.persona.read().values,original);
    assert.equal(rt.bond.archetype(),before);
  });
  await t.test('一次写入，保留人工基座，回读全部 45 格，重启仍可用',async()=>{
    const pr=await preview(all);
    const result=await e.action('commitImport',{text,stamp:pr.stamp});
    assert.ok(result.snapshot);
    for(const r of [rt,await bootstrap()]){
      const v=r.persona.read().values;
      assert.ok(v.personaFull.startsWith('# 叶岚')&&v.personaFull.endsWith(base)&&v.personaCore.endsWith(base));
      assert.equal(r.bond.archetype(),tone.id);
      assert.deepEqual(loadTonePack(tone.id,{stateDir:r.paths.stateDir}).stages,pack.stages);
      assert.deepEqual(loadTonePack(tone.id,{stateDir:r.paths.stateDir}).social,tone.social);
      assert.deepEqual(r.modules.life.preview(month.start).day.stories,stories.days[0].stories);
    }
    await assert.rejects(e.action('commitImport',{text,stamp:pr.stamp}),/预检/);
  });
});
