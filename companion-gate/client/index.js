window.__ModuleLoader__.load({
  id:'companion-gate',
  factory(require) {
    const { createElement:h, useEffect, useState, useRef, useCallback, useSyncExternalStore } = require('react');
    const id = 'companion-gate';
    const apiPath = '/dsh-companion/api/';
    const phases = {
      quiet:'夜间静默', disabled:'已停用', unavailable:'等待绑定会话加载', unbound:'未绑定测试会话',
      game_unbound:'等待绑定游戏会话', game_unavailable:'等待游戏会话加载',
      waiting_idle:'等待空闲确认', busy:'会话忙碌', countdown:'空闲计时',
      choosing:'等待主会话选择', waiting_result:'等待行动回执',
    };
    function createPageRegistry() {
      const pages = new Map();
      const listeners = new Set();
      let snapshot = [];
      function update() {
        snapshot = [...pages.values()].sort((a,b) => (a.order ?? 50)-(b.order ?? 50) || a.id.localeCompare(b.id));
        for (const listener of listeners) listener();
      }
      return {
        register(page) {
          if (!page.id || !page.label || typeof page.render !== 'function' || pages.has(page.id))
            throw new Error('页面定义无效或 ID 重复');
          pages.set(page.id,page);
          update();
          return () => { if (pages.get(page.id) === page) { pages.delete(page.id); update(); } };
        },
        list:() => snapshot,
        subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
      };
    }
    const pages = createPageRegistry();
    async function api(path, method = 'GET', data, signal) {
      const response = await fetch(apiPath + path, { method, signal,
        credentials:'same-origin', headers:{'X-Companion-UI':'1', ...(data ? {'Content-Type':'application/json'} : {})},
        body:data ? JSON.stringify(data) : undefined });
      const result = await response.json().catch(() => {throw new Error('服务响应异常 · HTTP '+response.status)});
      if (!response.ok) throw new Error(result.error || '请求失败');
      return result;
    }
    function useSettings(page) {
      const [data,setData] = useState(null);
      const [draft,setDraft] = useState(null);
      const [status,setStatus] = useState({ kind:'', text:'' });
      const [busy,setBusy] = useState(false);
      const active = useRef(null);
      const reload = useCallback(async () => {
        active.current?.abort();
        const controller = new AbortController();
        active.current = controller;
        setBusy(true);
        setStatus({kind:'',text:''});
        try {
          const result = await api(page,'GET',undefined,controller.signal);
          if (controller.signal.aborted) return;
          setData(result); setDraft(result.values);
        } catch (error) {
          if (!controller.signal.aborted) setStatus({kind:'error',text:error.message});
        } finally { if (!controller.signal.aborted) setBusy(false); }
      },[page]);
      useEffect(() => {void reload(); return () => active.current?.abort();},[reload]);
      async function saveValues(values) {
        setBusy(true);
        try {
          const result = await api(page,'PUT',{ values, revision:data.revision });
          const updated = await api(page);
          setData(updated); setDraft(updated.values);
          setStatus(result?.restart?.ok === false
            ? {kind:'error',text:'配置已保存，但桥重载失败：' + result.restart.error}
            : {kind:'success',text:'已保存并生效'});
        } catch (error) { setStatus({kind:'error',text:error.message}); }
        finally { setBusy(false); }
      }
      async function save(event) {
        event.preventDefault();
        await saveValues(draft);
      }
      const set = (field,value) => setDraft(old => ({...old,[field]:value}));
      return { data, draft, setDraft, set, status, busy, reload, save, saveValues };
    }
    function Status({status}) {
      return status.text ? h('p',{className:'cg-note cg-' + status.kind, role:status.kind === 'error' ? 'alert' : 'status'},status.text) : null;
    }
    function Frame({form,children}) {
      if (!form.data) return h('div',{className:'cg-card'},h(Status,{status:form.status}),
        form.busy ? h('p',{role:'status'},'正在加载…') : h('button',{onClick:form.reload},'重新加载'));
      return h('form',{onSubmit:form.save},
        h('div',{className:'cg-toolbar'},h(Status,{status:form.status}),
          !form.data.bound && h('span',{className:'cg-muted'},'绑定测试会话后可保存'),
          h('button',{type:'button',onClick:form.reload,disabled:form.busy},'重新加载'),
          h('button',{type:'submit',className:'cg-primary',disabled:form.busy || !form.data.bound || !form.draft},form.busy ? '处理中…' : '保存设置')),
        children);
    }
    const card = (title,...children) => h('section',{ className:'cg-card' },h('h2',null,title),...children);
    const fields = (...children) => h('div',{className:'cg-fields'},...children);
    function field(label,value,onChange,props = {}) {
      return h('label',{className:'cg-field', key:label},h('span',null,label),
        h('input',{value:value ?? '',onChange:e => onChange(e.target.value),...props}));
    }
    function textArea(label,value,onChange,maxLength=4000) {
      return h('label',{className:'cg-field cg-wide-field',key:label},h('span',null,label),
        h('textarea',{rows:3,maxLength,value:value ?? '',onChange:event => onChange(event.target.value)}));
    }
    function number(label,value,onChange,min,max,step=1) {
      return field(label,value,raw => onChange(raw === '' ? '' : Number(raw)),{type:'number',min,max,step,required:true});
    }
    function check(label,checked,onChange) {
      return h('label',{className:'cg-check'},h('input',{type:'checkbox',checked:!!checked,onChange:e => onChange(e.target.checked)}),label);
    }
    function slider(label,value,onChange,disabled) {
      return h('label',{className:'cg-field cg-slider-field',key:label},
        h('span',null,label+' × '+Number(value).toFixed(2)),
        h('input',{type:'range',min:0,max:3,step:0.05,value:Number(value),disabled,
          'aria-label':label,onChange:e => onChange(Number(e.target.value))}));
    }
    const info = (label,value) => h('div',{key:label},h('dt',null,label),h('dd',null,value ?? '—'));
    const elapsed = ms => {
      const seconds = Math.ceil(ms/1000);
      return Math.floor(seconds/60) + ':' + String(seconds%60).padStart(2,'0');
    };
    const stamp = at => Number.isFinite(at) ? new Date(at).toLocaleString('zh-CN',{hour12:false}) : '—';
    const seconds = [
      ['graceMs','空闲缓冲（秒）',0],['periodMs','提问周期（秒）',1],
      ['pollMs','检查间隔（秒）',0.2],['replyTimeoutMs','回复超时（秒）',0.001],
      ['timeoutMs','宿主等待超时（秒）',0.001],['turnStartMs','回合启动告警（秒）',0.001],
      ['groupActiveMs','群活跃窗口（秒）',0.001],
    ];
    const caps = {schedule:'日程',mood:'状态',previous:'上一轮',recent:'近期日记',actions:'候选',
      identity:'身份',silence:'静默时长',private:'私聊摘要',group:'群聊摘要'};
    function ProbePage({active}) {
      const form = useSettings('probe');
      const [live,setLive] = useState(null);
      const [pollError,setPollError] = useState('');
      useEffect(() => {
        if (!active) return;
        let timer;
        const controller = new AbortController();
        async function poll() {
          try { setLive(await api('probe','GET',undefined,controller.signal)); setPollError(''); }
          catch (error) { if (!controller.signal.aborted) setPollError(error.message); }
          if (!controller.signal.aborted) timer = setTimeout(poll,2500);
        }
        void poll();
        return () => { controller.abort(); clearTimeout(timer); };
      },[active]);
      const model = live ?? form.data;
      const draft = form.draft;
      return h(Frame,{form},draft && h('div',null,
        card('探针状态', h('dl',{className:'cg-metrics'},
          info('当前状态',phases[model?.status.phase] ?? '—'),
          info('距下次提问',typeof model?.status.remainingMs === 'number' ? elapsed(model.status.remainingMs) : '—'),
          info('角色',form.data.roleId),info('QQ 对话',form.data.conversationKey)),
          h('p',{className:'cg-muted'},'绑定会话 ',window.__SOUL__ ? '本地独立会话' : form.data.sessionId || '未绑定'),
          pollError && h('p',{role:'status',className:'cg-muted'},'状态刷新失败，保留上次结果。')),
        !window.__SOUL__ && card('探针自检',model?.diagnostics ? h('dl',{className:'cg-metrics'},
          info('主会话 agent',model.diagnostics.main.live ? (model.diagnostics.main.status ?? 'live') : '未创建'),
          info('主会话空闲',model.diagnostics.main.idle ? '是' : '否'),
          info('游戏会话',model.diagnostics.game.split
            ? (model.diagnostics.game.configured
              ? (model.diagnostics.game.live ? (model.diagnostics.game.status ?? 'live') : '未创建')
              : '未绑定')
            : '未分裂'),
          info('时钟',model.diagnostics.clock.remaining == null ? '未开始'
            : (model.diagnostics.clock.paused ? '暂停，剩 ' : '剩 ') + elapsed(model.diagnostics.clock.remaining)),
          info('上次跳过',model.diagnostics.lastSkip || '—'),
          info('绑定',model.diagnostics.bindingMismatch ? '不匹配' : (model.diagnostics.actual ? '匹配' : '等待加载')),
          info('resume',model.diagnostics.resumeInFlight ? '进行中' : (model.diagnostics.lastResumeError || '正常')))
          : h('p',{className:'cg-muted'},'等待自检数据…'),
          h('p',{className:'cg-muted'},'主会话/游戏会话未创建时，探针会尝试 agents.resume；30 秒退避。')),
        card('空闲与唤醒',check('启用自主性探针',draft.enabled,x => form.set('enabled',x)),
          fields(...(window.__SOUL__ ? seconds.slice(0,2) : seconds).map(([key,label,min]) => number(label,draft[key] === '' ? '' : draft[key]/1000,
            x => form.set(key,x === '' ? '' : Math.round(x*1000)),min,2147483,0.001)),
          field('允许的休息周期',Array.isArray(draft.restPeriods) ? draft.restPeriods.join(', ') : draft.restPeriods,x => form.set('restPeriods',x))),
          h('p',{className:'cg-muted'},'休息周期用逗号分隔，包含 1。一次时间修改会重新计算空闲周期。')),
        !window.__SOUL__ && card('独立游戏会话',
          check('用单独会话做数值决策',draft.gameMode ?? !!draft.gameSessionId,x => form.set('gameMode',x)),
          field('游戏会话 ID',draft.gameSessionId ?? '',x => form.set('gameSessionId',x.trim()),{maxLength:160}),
          h('p',{className:'cg-muted'},'绑定单独建立的 DSH 会话。选择由游戏会话返回，实际操作由主会话执行。')),
        !window.__SOUL__ && card('独立行动会话',
          field('行动会话 ID',draft.actionSessionId ?? '',x => form.set('actionSessionId',x.trim()),{maxLength:160}),
          field('人格文件',draft.actionPersonaFile ?? '',x => form.set('actionPersonaFile',x.trim()),{maxLength:1000}),
          h('p',{className:'cg-muted'},'留空则行动仍跑主会话；填写后探针行动改在独立 DSH 会话执行，并复用同一人格文件。主会话只收最近行动回执。')),
        !window.__SOUL__ && card('主动搭话目标',
          field('群里主动搭话只去这个群',draft.talkGroup ?? '',x => form.set('talkGroup',x.trim()),
            {placeholder:'group:群号',maxLength:60}),
          h('p',{className:'cg-muted'},'填 group:群号 或群号；其他群继续被动，不会主动搭话。留空则群聊动作不出现。')),
        !window.__SOUL__ && card('提问上下文',check('注入简短身份',draft.identityEnabled,x => form.set('identityEnabled',x)),
          fields(field('身份摘要',draft.identity === false ? '' : draft.identity,x => form.set('identity',x),{maxLength:2000}),
            number('总字数上限',draft.maxChars,x => form.set('maxChars',x),160,12000)),
          h('details',null,h('summary',null,'各块字数上限'),fields(...Object.entries(caps).map(([key,label]) =>
            number(label,draft.caps[key],x => form.set('caps',{...draft.caps,[key]:x}),0,12000))))),
        card('最近回执',model?.receipts.length ? h('ol',{className:'cg-receipts'},model.receipts.map(row =>
          h('li',{key:row.id},h('time',null,stamp(row.at)),h('span',null,row.summary || (row.kind === 'ask' ? '发起空闲选择' : '约定提醒已投递')),
            row.reason && h('small',null,row.reason)))) : h('p',{className:'cg-muted'},'暂时没有探针回执。'))));
    }
    function PetPage() {
      const [data,setData] = useState(null);
      const [draft,setDraft] = useState(null);
      const [live,setLive] = useState(null);
      const [note,setNote] = useState({kind:'',text:''});
      const [busy,setBusy] = useState(false);
      const [text,setText] = useState('');
      const load = useCallback(async () => {
        setBusy(true);
        try {
          const result = await api('desktop-pet');
          setData(result); setDraft(result.values);
          try { setLive(await api('desktop-pet/status')); } catch { setLive(null); }
        } catch (error) { setNote({kind:'error',text:error.message}); }
        finally { setBusy(false); }
      },[]);
      useEffect(() => { void load(); },[load]);
      const set = (key,value) => { setDraft(old => ({...old,[key]:value})); setNote({kind:'',text:''}); };
      async function save() {
        setBusy(true);
        try {
          const result = await api('desktop-pet','POST',{values:draft});
          setData(result); setDraft(result.values);
          setNote({kind:'success',text:'已保存并生效'});
          try { setLive(await api('desktop-pet/status')); } catch { setLive(null); }
        } catch (error) { setNote({kind:'error',text:error.message}); }
        finally { setBusy(false); }
      }
      async function test() {
        if (!text.trim()) return;
        setBusy(true);
        try {
          const result = await api('desktop-pet/say','POST',{text});
          setNote({kind:result.ok ? 'success' : 'error',text:result.ok ? '已发到桌宠' : '桌宠未连接或说话接口失败'});
        } catch (error) { setNote({kind:'error',text:error.message}); }
        finally { setBusy(false); }
      }
      if (!data || !draft) return h('div',{className:'cg-card'},busy ? '读取中…' : h('button',{onClick:load},'重新加载'), h(Status,{status:note}));
      return h('div',null,
        card('通用桌宠通道',
          h('p',{className:'cg-muted'},'不绑定 QQ 私聊；桌宠输入进入独立 DSH 会话，回复由桌宠本地朗读。支持本机 HTTP 或 Tailscale 私有地址。'),
          h('div',{className:'cg-metrics'},info('状态',live?.ok ? '在线' : (draft.enabled ? '离线' : '未启用')),
            info('会话',data.sessionId || live?.sessionId || '首次连接自动新建')),
          check('启用桌宠通道',draft.enabled,x => set('enabled',x)),
          field('桌宠地址',draft.baseUrl,x => set('baseUrl',x),{placeholder:'http://100.x.y.z:61950 或 https://主机.tailnet.ts.net:8443'}),
          field('令牌文件',draft.tokenFile,x => set('tokenFile',x),{placeholder:'<令牌文件路径>'}),
          field('会话 ID（留空自动新建）',draft.sessionId,x => set('sessionId',x)),
          fields(
            field('输入接口',draft.inputPath,x => set('inputPath',x)),
            field('说话接口',draft.sayPath,x => set('sayPath',x)),
            field('Host 头',draft.hostHeader,x => set('hostHeader',x))),
          fields(
            number('轮询毫秒',draft.pollMs,x => set('pollMs',x),250,5000),
            field('人格预置',draft.agentPreset,x => set('agentPreset',x)),
            field('工作目录',draft.cwd,x => set('cwd',x))),
          h('div',{className:'cg-toolbar'},
            h(Status,{status:note}),
            h('button',{type:'button',className:'cg-primary',disabled:busy,onClick:save},busy ? '处理中…' : '保存桌宠设置'),
            h('button',{type:'button',disabled:busy,onClick:load},'刷新状态'))),
        card('测试桌宠说话',
          h('div',{className:'cg-row'},
            field('文本',text,x => setText(x),{maxLength:2000}),
            h('button',{type:'button',className:'cg-primary',disabled:busy || !text.trim(),onClick:test},'发送'))));
    }
    function MemoryPage() {
      const form = useSettings('memory/settings');
      const [source,setSource] = useState(null);
      const [query,setQuery] = useState('');
      const [result,setResult] = useState(null);
      const [queryState,setQueryState] = useState({kind:'',text:''});
      const [entry,setEntry] = useState({layer:'L1',text:'',note:''});
      const [entriesState,setEntriesState] = useState({kind:'',text:''});
      const [savingEntry,setSavingEntry] = useState(false);
      const entryRequest = useRef(null);
      const inFlight = useRef(null);
      const draft = form.draft;
      useEffect(() => {
        setResult(null); setQueryState({kind:'',text:''});
        return () => inFlight.current?.abort();
      },[form.data?.revision]);
      async function preview() {
        inFlight.current?.abort();
        const request = new AbortController();
        inFlight.current = request;
        setQueryState({kind:'',text:'正在试查…'});
        setResult(null);
        try {
          const preview = await api('memory/preview','POST',{query},request.signal);
          if (!request.signal.aborted) { setResult(preview); setQueryState({kind:'',text:''}); }
        } catch (error) {
          if (!request.signal.aborted) setQueryState({kind:'error',text:error.message});
        }
      }
      async function saveEntry() {
        if (savingEntry) return;
        const request = entry.id
          ? {op:'set',id:entry.id,ifRevision:entry.revision,patch:{note:entry.note}}
          : {op:'append',patch:{layer:entry.layer,text:entry.text,note:entry.note}};
        const fingerprint = JSON.stringify(request);
        if (entryRequest.current?.fingerprint !== fingerprint)
          entryRequest.current = {fingerprint,id:crypto.randomUUID()};
        setSavingEntry(true);
        try {
          const result = await api('memory/entry','POST',{...request,operationId:entryRequest.current.id});
          entryRequest.current = null;
          setEntry({layer:entry.layer,text:'',note:''});
          setEntriesState({kind:'success',text:'已保存 ' + result.itemId});
          await form.reload();
        } catch (error) { setEntriesState({kind:'error',text:error.message}); }
        finally { setSavingEntry(false); }
      }
      const external = source ?? !!draft?.memoryDir;
      const recallStatus = {
        direct:'常规回忆已有结果，未触发联想。', disabled:'联想模式已关闭。',
        'no-cues':'常规回忆为空，联想词表中没有匹配的线索。',
        'no-match':'常规回忆为空，联想词未找到相关记录。',
        associated:'常规回忆为空，以下为联想回忆。',
      };
      const levels = {frozen:'永冻',core:'核心',important:'重要',normal:'普通'};
      function entries(label,rows) {
        return h('div',null,h('h3',null,label),rows.length ? h('ul',{className:'cg-memory-results'},rows.map((row,i) =>
          h('li',{key:row.sourceRef + i},h('code',null,row.sourceRef),h('span',null,
            row.level && h('strong',null,levels[row.level] + ' · '),row.text,
            row.match && h('small',{className:'cg-muted',style:{display:'block'}},
              '命中　' + row.match.words.join('、') + (row.match.tag ? '　标签「'+row.match.tag+'」' : '') +
              (row.match.rare ? '　含低频词' : '') + '　排序分 ' + row.match.score),
            row.matchedCues?.length ? h('small',{className:'cg-muted'},'（命中 ' + row.matchedCues.join('、') + '）') : null)))) :
          h('p',{className:'cg-muted'},'无匹配内容。'));
      }
      return h(Frame,{form},draft && h('div',null,
        card('小鲸鱼记忆库',
          h('dl',{className:'cg-metrics'},info('当前库',form.data.info?.source === 'external' ? '本机绑定库' : form.data.problem ? '读取失败' :
            form.data.writable ? '魂核本地库' : '公开样例库'),
            info('可见范围',{private:'私聊',group:'群聊'}[form.data.info?.scope]),
        info('可见记忆',form.data.info?.count ?? '—'),
        info('月记重点（计入 L1）',form.data.info?.layers?.monthly ?? 0),
        form.data.info?.layers ? info('L1 / L2',(form.data.info.layers.L1 ?? 0) + ' / ' + (form.data.info.layers.L2 ?? 0)) : null),
          form.data.problem && h('p',{role:'alert',className:'cg-error'},form.data.problem),
          h('label',{className:'cg-field'},h('span',null,'记忆库来源'),h('select',{value:external ? 'external' : 'sample',onChange:e => {
            const enabled = e.target.value === 'external'; setSource(enabled); if (!enabled) form.set('memoryDir','');
          }},h('option',{value:'sample'},'魂核本地库'),h('option',{value:'external'},'本机绑定库'))),
          external && field('本机绝对目录',draft.memoryDir,x => form.set('memoryDir',x),{required:true,placeholder:'D:\\角色数据'}),
          external && h('p',{className:'cg-muted'},'目录中的 binding.json 须与当前角色和 QQ 对话一致。')),
        card('召回设置',check('用于聊天和探针',draft.enabled,x => form.set('enabled',x)),fields(
          number('L1 事实条数',draft.limit,x => form.set('limit',x),1,10),
          number('L2 日记条数',draft.diaryLimit,x => form.set('diaryLimit',x),0,12),
          number('查看近期几天',draft.days,x => form.set('days',x),1,90),
          number('图扩散跳数',draft.graphHops,x => form.set('graphHops',x),0,2))),
        card('联想模式',check('常规回忆为空时联想',draft.associationEnabled,x => form.set('associationEnabled',x)),fields(
          number('联想回忆条数',draft.associationLimit,x => form.set('associationLimit',x),1,3),
          textArea('联想词表',draft.associationRules,x => form.set('associationRules',x))),
          h('p',{className:'cg-muted'},'每行填写「线索 -> 检索词」，同侧多个词用顿号隔开。按永冻、核心、重要、普通的顺序返回。')),
        card('只读试查',h('div',{className:'cg-row'},field('输入线索',query,setQuery,{maxLength:240,placeholder:'例如 雾凇邮局'}),
          h('button',{type:'button',disabled:!query.trim() || !form.data.bound,onClick:preview},'试查')),
          h('p',{className:'cg-muted'},'按聊天原句试查。可用具体线索唤醒月记重点，也可输入「上个月的月记」或「2026年12月的月记」。预览使用已保存参数，不增加召回次数。箭头表示近义词扩展。'),
          h(Status,{status:queryState}),result && h('div',null,
            h('p',null,'检索词　'+(result.keywords?.join('、') || '无有效词')),
            entries('记忆召回（L1 / L2）',result.facts),
            h('p',{className:'cg-muted'},recallStatus[result.status]),
            result.cues?.length ? h('p',null,'联想检索词　' + result.cues.join('、')) : null,
            result.association?.length ? entries('联想回忆',result.association) : null,
            result.diary?.length ? entries('明确询问近况 · 近期日记',result.diary) : null)),
        form.data.writable && card('保存记忆',
          h(Status,{status:entriesState}),
          h('label',{className:'cg-field'},h('span',null,'记忆类型'),h('select',{value:entry.layer,disabled:!!entry.id,
            onChange:e => setEntry({...entry,layer:e.target.value})},h('option',{value:'L1'},'L1 事实'),h('option',{value:'L2'},'L2 日记'))),
          h('label',{className:'cg-field'},h('span',null,'正文'),h('textarea',{maxLength:2000,value:entry.text,readOnly:!!entry.id,
            onChange:e => setEntry({...entry,text:e.target.value})})),
          field('备注',entry.note,note => setEntry({...entry,note}),{maxLength:500}),
          h('div',{className:'cg-row'},
            h('button',{type:'button',onClick:saveEntry,disabled:savingEntry || !entry.text.trim()},entry.id ? '保存备注' : '新增记忆'),
            entry.id && h('button',{type:'button',onClick:() => setEntry({layer:entry.layer,text:'',note:''})},'返回新增')),
          h('ul',{className:'cg-memory-results'},form.data.entries.map(row => h('li',{key:row.id},
            h('span',null,row.layer && h('strong',null,row.layer + ' · '),row.text,' · ',row.stateLabel,
              row.hits ? ' · 召回 ' + row.hits + ' 次' : ' · 尚未召回',
              row.lastHitAt ? ' · 最近 ' + memoryStamp(row.lastHitAt) : '',
              row.note && ' · ' + row.note),
            h('button',{type:'button',disabled:savingEntry,onClick:() => setEntry(row)},'编辑备注')))))));
    }
    const memoryStates = ['未更新','进行中','已完成','已取消','已过期','未知'];
    const memoryKinds = ['发生时','已过去'];
    const memoryLevels = ['core','important','normal'];
    const memoryTagLimit = 12;
    const memoryTagChars = 12;
    const memoryStamp = value => {
      const at = Number(value);
      return Number.isFinite(at) && at > 0 ? new Date(at < 1e12 ? at*1000 : at).toLocaleString('zh-CN',{hour12:false}) : '—';
    };
    const memoryPreview = (text,size = 40) => {
      const chars = [...String(text ?? '')];
      return chars.length > size ? chars.slice(0,size).join('') + '…' : chars.join('');
    };
    const memoryTags = row => Array.isArray(row?.tags)
      ? [...new Set(row.tags.filter(tag => typeof tag === 'string'))] : [];
    const emptyComposer = {text:'',kind:memoryKinds[0],tags:[],weight:0.5,note:'',occurred:''};
    function MemoryTagEditor({value,onChange,disabled = false,label = '召回词'}) {
      const tags = Array.isArray(value) ? value : [];
      const [entry,setEntry] = useState('');
      const [note,setNote] = useState('');
      function add() {
        const tag = entry.trim();
        if (!tag) { setEntry(''); return; }
        if ([...tag].length > memoryTagChars) { setNote('每个召回词最多 ' + memoryTagChars + ' 字'); return; }
        if (tags.includes(tag)) { setNote('这个召回词已经有了'); setEntry(''); return; }
        if (tags.length >= memoryTagLimit) { setNote('最多 ' + memoryTagLimit + ' 个召回词'); return; }
        onChange([...tags,tag]);
        setEntry('');
        setNote('');
      }
      return h('div',{className:'cg-field cg-memory-tags-field'},
        h('span',null,label),
        h('div',{className:'cg-tag-editor'},
          tags.map((tag,index) => h('span',{className:'cg-tag-chip',key:tag},
            '#' + tag,
            h('button',{type:'button',className:'cg-tag-remove',title:'删除 ' + tag,
              'aria-label':'删除召回词 ' + tag,disabled,
              onClick:() => onChange(tags.filter((item,i) => i !== index))},'×'))),
          h('input',{value:entry,disabled,maxLength:memoryTagChars,
            placeholder:tags.length ? '继续输入后回车' : '输入召回词后回车',
            onChange:e => { setEntry(e.target.value); setNote(''); },
            onKeyDown:e => {
              if (e.key === 'Enter') { e.preventDefault(); add(); }
              else if (e.key === 'Backspace' && !entry && tags.length) onChange(tags.slice(0,-1));
            }})),
        note && h('span',{className:'cg-error'},note),
        h('span',{className:'cg-muted'},'回车添加，点 × 删除；最多 ' + memoryTagLimit +
          ' 个，每个 ≤' + memoryTagChars + ' 字。少于 2 字的词不会进入检索。'));
    }
    function MemoryGraphPage({active}) {
      const [rows,setRows] = useState([]);
      const [meta,setMeta] = useState({ total:0,filtered:0,localL1:0,localL2:0,locals:[],limit:200,offset:0 });
      const [query,setQuery] = useState('');
      const [filter,setFilter] = useState('');
      const [kindFilter,setKindFilter] = useState('');
      const [levelFilter,setLevelFilter] = useState('');
      const [frozenFilter,setFrozenFilter] = useState('');
      const [openId,setOpenId] = useState('');
      const [draft,setDraft] = useState(null);
      const [dirty,setDirty] = useState(false);
      const [status,setStatus] = useState({kind:'',text:''});
      const [notice,setNotice] = useState({kind:'',text:''});
      const [busy,setBusy] = useState(false);
      const [loading,setLoading] = useState(false);
      const [reloadKey,setReloadKey] = useState(0);
      const [composer,setComposer] = useState(emptyComposer);
      const [creating,setCreating] = useState(false);
      const load = useCallback(async signal => {
        setLoading(true);
        try {
          const params = new URLSearchParams({limit:'200',offset:'0'});
          if (query.trim()) params.set('query',query.trim());
          if (filter) params.set('state',filter);
          if (kindFilter) params.set('kind',kindFilter);
          if (levelFilter) params.set('level',levelFilter);
          if (frozenFilter) params.set('frozen',frozenFilter);
          const result = await api('memory?' + params.toString(),'GET',undefined,signal);
          if (signal?.aborted) return;
          setRows(Array.isArray(result.items) ? result.items : []);
          setMeta({total:result.total ?? 0,filtered:result.filtered ?? 0,
            localL1:result.localL1 ?? 0,localL2:result.localL2 ?? 0,
            locals:Array.isArray(result.localEntries) ? result.localEntries : [],
            limit:result.limit ?? 200,offset:result.offset ?? 0});
          setStatus({kind:'',text:''});
        } catch (error) {
          if (!signal?.aborted) setStatus({kind:'error',text:error.message});
        } finally { if (!signal?.aborted) setLoading(false); }
      },[query,filter,kindFilter,levelFilter,frozenFilter]);
      useEffect(() => {
        if (!active) return;
        const controller = new AbortController();
        const timer = setTimeout(() => void load(controller.signal),
          query.trim() || filter || kindFilter || levelFilter || frozenFilter ? 250 : 0);
        return () => { clearTimeout(timer); controller.abort(); };
      },[active,load,reloadKey]);
      const editComposer = (key,value) => {
        setComposer(old => ({...old,[key]:value}));
        setNotice({kind:'',text:''});
      };
      async function createMemory(event) {
        event.preventDefault();
        if (creating) return;
        const text = composer.text.trim();
        if ([...text].length < 10) { setNotice({kind:'error',text:'正文至少 10 字'}); return; }
        setCreating(true);
        setNotice({kind:'',text:''});
        try {
          const payload = {text, kind:composer.kind, tags:composer.tags,
            weight:composer.weight === '' ? 0.5 : Number(composer.weight), note:composer.note};
          if (composer.occurred) {
            const at = new Date(composer.occurred);
            if (!Number.isFinite(at.getTime())) throw new Error('发生时间无效');
            payload.occurred = at.toISOString();
          }
          const result = await api('memory','POST',payload);
          const item = result.item;
          setComposer(emptyComposer);
          setNotice({kind:'success',text:'已新增 ' + item.id + '（' + (item.kind ?? memoryKinds[0]) +
            '，召回词 ' + memoryTags(item).length + ' 个）'});
          setQuery('');
          setFilter('');
          setKindFilter('');
          setLevelFilter('');
          setFrozenFilter('');
          setReloadKey(value => value + 1);
        } catch (error) { setNotice({kind:'error',text:error.message}); }
        finally { setCreating(false); }
      }
      function toggle(row) {
        if (openId === row.id) {
          if (dirty && !window.confirm('这条记忆还有未保存的修改，确定收起吗？')) return;
          setOpenId(''); setDraft(null); setDirty(false);
          return;
        }
        if (dirty && !window.confirm('当前记忆还有未保存的修改，确定切换吗？')) return;
        setOpenId(row.id);
        setDraft({state:row.state ?? '未知',note:row.note ?? '',tags:memoryTags(row),
          level:row.level ?? 'normal',frozen:row.frozen === true});
        setDirty(false);
        setStatus({kind:'',text:''});
      }
      const edit = (key,value) => {
        setDraft(old => ({...old,[key]:value}));
        setDirty(true);
        setStatus({kind:'',text:''});
      };
      async function save(row) {
        if (busy || !draft) return;
        setBusy(true);
        try {
          const result = await api('memory/' + encodeURIComponent(row.id),'PATCH',
            {state:draft.state,note:draft.note,tags:draft.tags,level:draft.level,frozen:draft.frozen});
          const updated = {...row,...result.item};
          const visible = item => (!filter || item.state === filter) &&
            (!kindFilter || item.kind === kindFilter) &&
            (!levelFilter || item.level === levelFilter) &&
            (!frozenFilter || String(item.frozen === true) === frozenFilter);
          const stillVisible = visible(updated);
          setRows(old => old.map(item => item.id === row.id ? updated : item).filter(visible));
          if (visible(row) && !stillVisible)
            setMeta(old => ({...old,filtered:Math.max(0,old.filtered-1)}));
          setDraft({state:updated.state,note:updated.note ?? '',tags:memoryTags(updated),
            level:updated.level ?? 'normal',frozen:updated.frozen === true});
          setDirty(false);
          setStatus({kind:'success',text:'已保存：' + updated.state + ' · ' + (updated.level ?? 'normal') +
            (updated.frozen ? ' · 永冻' : '') + ' · 召回词 ' + memoryTags(updated).length + ' 个' +
            (updated.note ? ' · ' + updated.note : '')});
        } catch (error) { setStatus({kind:'error',text:error.message}); }
        finally { setBusy(false); }
      }
      function renderRow(row) {
        const open = openId === row.id;
        const tags = memoryTags(row);
        const shown = tags.slice(0,3);
        return h('li',{key:row.id,className:open ? 'cg-memory-item cg-open' : 'cg-memory-item'},
          h('button',{type:'button',className:'cg-memory-rowhead','aria-expanded':open,
            onClick:() => toggle(row)},
            h('span',{className:'cg-badge','data-state':row.state ?? '未知'},row.state ?? '未知'),
            h('span',{className:'cg-level','data-level':row.level ?? 'normal'},row.level ?? 'normal'),
          row.layer && h('span',{className:'cg-level'},row.layer),
            row.frozen === true && h('span',{className:'cg-frozen'},'永冻'),
            row.archived === true && h('span',{className:'cg-muted'},'已归档'),
            h('span',{className:'cg-kind','data-kind':row.kind ?? memoryKinds[0]},row.kind ?? memoryKinds[0]),
            h('span',{className:'cg-memory-preview'},memoryPreview(row.text)),
            h('span',{className:'cg-memory-rowtags'},
              shown.map(tag => h('span',{className:'cg-memory-tag',key:tag},'#' + tag)),
              tags.length > shown.length && h('span',{className:'cg-memory-tag cg-more',key:'more',
                title:'还有 ' + (tags.length - shown.length) + ' 个召回词未展开'},
                '+' + (tags.length - shown.length))),
            h('time',null,memoryStamp(row.updated)),
            h('span',{className:'cg-memory-chevron','aria-hidden':true},open ? '▾' : '▸'),
            h('span',{className:'cg-memory-hits'},'命中 ' + (row.hits ?? 0) + ' 次')),
          open && draft && h('div',{className:'cg-memory-editor'},
            h('div',{className:'cg-memory-full',tabIndex:0,role:'textbox','aria-readonly':true,'aria-label':'记忆正文'},row.text),
            h('div',{className:'cg-memory-controls'},
              h('label',{className:'cg-field'},h('span',null,'状态'),
                h('select',{value:draft.state,onChange:e => edit('state',e.target.value)},
                  memoryStates.map(state => h('option',{key:state,value:state},state)))),
              h('label',{className:'cg-field'},h('span',null,'层级'),
                h('select',{value:draft.level,onChange:e => edit('level',e.target.value)},
                  memoryLevels.map(level => h('option',{key:level,value:level},level)))),
              h('label',{className:'cg-field cg-memory-note'},h('span',null,'备注'),
                h('textarea',{rows:2,maxLength:2000,value:draft.note,placeholder:'给这条记忆补一句备注',
                  onChange:e => edit('note',e.target.value)})),
              h('label',{className:'cg-check cg-memory-frozen'},
                h('input',{type:'checkbox',checked:draft.frozen,
                  onChange:e => edit('frozen',e.target.checked)}),
                h('span',null,'永冻')),
              h('button',{type:'button',className:'cg-primary',disabled:busy || !dirty,onClick:() => void save(row)},
                busy ? '保存中…' : '保存修改'),
              dirty && h('span',{className:'cg-muted'},'有未保存的修改')),
            h('p',{className:'cg-memory-stats'},'命中 ',String(row.hits ?? 0),' 次 · 最后命中 ',
              row.lastHitAt ? memoryStamp(row.lastHitAt) : '从未命中'),
            h(MemoryTagEditor,{value:draft.tags,onChange:value => edit('tags',value),disabled:busy}),
            h('p',{className:'cg-memory-recall'},h('strong',null,'召回依据：'),
              '按中文整词检索，忽略口语虚词、单字与消息占位符。低频实词或完整有效标签可单独命中。高频词需其他证据。排序综合 BM25、记忆权重及关联程度。永冻记忆也要通过相关性筛选。'),
            h('p',{className:'cg-muted'},'分类：',row.kind ?? memoryKinds[0],' · 更新于 ',memoryStamp(row.updated),
              row.occurredAt ? ' · 发生于 ' + memoryStamp(row.occurredAt) : '',
              row.stateAt ? ' · 状态变更于 ' + memoryStamp(row.stateAt) : ''),
            h('p',{className:'cg-muted'},'ID：',h('code',null,row.id))));
      }
      const composerSize = [...composer.text.trim()].length;
      return h('div',null,
        card('新增记忆',
          h('form',{className:'cg-memory-create',onSubmit:createMemory},
            h('label',{className:'cg-field cg-wide-field'},h('span',null,'正文（10–500 字）'),
              h('textarea',{rows:3,maxLength:500,value:composer.text,placeholder:'写一条要记住的事',
                onChange:e => editComposer('text',e.target.value)})),
            h('div',{className:'cg-memory-create-meta'},
              h('span',{className:'cg-muted'},composerSize + ' / 500 字'),
              h('span',{className:'cg-muted'},'新增会先备份识海文件，再原子写盘并写审计日志。')),
            h('div',{className:'cg-fields'},
              h('label',{className:'cg-field'},h('span',null,'分类'),
                h('select',{value:composer.kind,onChange:e => editComposer('kind',e.target.value)},
                  memoryKinds.map(kind => h('option',{key:kind,value:kind},kind)))),
              h('label',{className:'cg-field'},h('span',null,'权重（0–1）'),
                h('input',{type:'number',min:0,max:1,step:0.05,required:true,value:composer.weight,
                  onChange:e => editComposer('weight',e.target.value === '' ? '' : Number(e.target.value))})),
              h('label',{className:'cg-field'},h('span',null,'发生时间（可选）'),
                h('input',{type:'datetime-local',value:composer.occurred,
                  onChange:e => editComposer('occurred',e.target.value)}))),
            h(MemoryTagEditor,{value:composer.tags,onChange:value => editComposer('tags',value),disabled:creating}),
            h('label',{className:'cg-field cg-wide-field'},h('span',null,'备注（可选）'),
              h('textarea',{rows:2,maxLength:2000,value:composer.note,placeholder:'补一句背景或提醒',
                onChange:e => editComposer('note',e.target.value)})),
            h('div',{className:'cg-memory-create-actions'},
              h('button',{type:'submit',className:'cg-primary',disabled:creating || composerSize < 10 || composerSize > 500},
                creating ? '新增中…' : '新增记忆'),
              h(Status,{status:notice})))),
        card('记忆手动管理',
          h('div',{className:'cg-memory-toolbar'},
            h('label',{className:'cg-field'},h('span',null,'搜索正文/召回词'),
              h('input',{value:query,placeholder:'输入正文片段或召回词',maxLength:240,
                onChange:e => setQuery(e.target.value),
                onKeyDown:e => { if (e.key === 'Enter') { e.preventDefault(); setReloadKey(value => value+1); } }})),
            h('label',{className:'cg-field'},h('span',null,'状态筛选'),
              h('select',{value:filter,onChange:e => setFilter(e.target.value)},
                h('option',{value:''},'全部状态'),
                memoryStates.map(state => h('option',{key:state,value:state},state)))),
            h('label',{className:'cg-field'},h('span',null,'分类筛选'),
              h('select',{value:kindFilter,onChange:e => setKindFilter(e.target.value)},
                h('option',{value:''},'全部分类'),
                memoryKinds.map(kind => h('option',{key:kind,value:kind},kind)))),
            h('label',{className:'cg-field'},h('span',null,'层级筛选'),
              h('select',{value:levelFilter,onChange:e => setLevelFilter(e.target.value)},
                h('option',{value:''},'全部层级'),
                memoryLevels.map(level => h('option',{key:level,value:level},level)))),
            h('label',{className:'cg-field'},h('span',null,'永冻筛选'),
              h('select',{value:frozenFilter,onChange:e => setFrozenFilter(e.target.value)},
                h('option',{value:''},'全部'),
                h('option',{value:'true'},'仅永冻'),
                h('option',{value:'false'},'非永冻'))),
            h('button',{type:'button',disabled:loading,onClick:() => setReloadKey(value => value+1)},loading ? '加载中…' : '刷新'),
            h('span',{className:'cg-memory-count'},'共 ' +
            (meta.total + (meta.localL1 ?? 0) + (meta.localL2 ?? 0)) + ' 条（L1 ' +
            (meta.total + (meta.localL1 ?? 0)) + (meta.localL2 ? ' / L2 ' + meta.localL2 : '') +
            '） / 筛出 ' + meta.filtered + ' 条')),
          h(Status,{status}),
          h('p',{className:'cg-muted'},'点一行展开正文、分类与召回词。正文只读，可改状态、层级、永冻、备注和召回词；保存后立即写入识海文件。L2 日记由 companion_update 写入本地记忆库，计入总数；下方单独列出本地 L1/L2，避免和识海节点混在一起。'),
          !loading && !rows.length && h('p',{className:'cg-muted'},'没有符合条件的记忆。'),
          h('ul',{className:'cg-memory-list'},rows.map(renderRow))),
        card('本地 L1/L2 记忆（旧版遗留）',
          h('p',{className:'cg-muted'},'旧版本直接写进本地 SQLite 的记忆。新版 companion_update 已经改写到识海节点，' +
            '这里只保留历史条目；新记录请看上方识海列表。'),
          meta.locals?.length
            ? h('ul',{className:'cg-memory-results'},meta.locals.map(row => h('li',{key:row.id},
              h('span',null,h('strong',null,row.layer + ' · '),row.text,
                ' · ',row.stateLabel,
                ' · ',row.hits ? '召回 ' + row.hits + ' 次' : '尚未召回',
                row.lastHitAt ? ' · 最近 ' + memoryStamp(row.lastHitAt) : '',
                row.note && ' · ' + row.note)))) 
            : h('p',{className:'cg-muted'},'本地还没有 L1/L2 记忆。')));
    }
    function FriendsPage() {
      const empty = {qq:'',name:'',affinity:'0',note:'',aliases:[],tags:[],relation:'',tier:'',archived:false};
      const [entries,setEntries] = useState([]);
      const [draft,setDraft] = useState(empty);
      const [query,setQuery] = useState('');
      const [ownerQQ,setOwnerQQ] = useState('');
      const [status,setStatus] = useState({kind:'',text:''});
      const [busy,setBusy] = useState(false);
      const operation = useRef(null);
      const find = useCallback(async (term = '',signal) => {
        try {
          const result = await api('friends?query=' + encodeURIComponent(term),'GET',undefined,signal);
          if (!signal?.aborted) setEntries(result.entries);
        } catch (error) {
          if (!signal?.aborted) setStatus({kind:'error',text:error.message});
        }
      },[]);
      useEffect(() => {
        const controller = new AbortController();
        void find('',controller.signal);
        return () => controller.abort();
      },[find]);
      const set = (key,value) => setDraft(row => ({...row,[key]:value}));
      async function save(event) {
        event.preventDefault();
        if (busy) return;
        setBusy(true);
        try {
          const {id,revision,qq,name,note,affinity,archived,relation,tier,aliases,tags} = draft;
          const patch = {name,note,affinity:Number(affinity),archived,relation,tier,attitude:draft.attitude||'自动',
            aliases:Array.isArray(aliases) ? aliases : aliases.split(/[,，、]/u).map(x => x.trim()).filter(Boolean),
            tags:Array.isArray(tags) ? tags : tags.split(/[,，、]/u).map(x => x.trim()).filter(Boolean)};
          const command = id ? {op:'set',id,ifRevision:revision,patch} : {op:'append',patch:{...patch,qq}};
          const fingerprint = JSON.stringify(command);
          if (operation.current?.fingerprint !== fingerprint) operation.current = {fingerprint,id:crypto.randomUUID()};
          const result = await api('friends','POST',{...command,operationId:operation.current.id});
          operation.current = null;
          setDraft(result.saved);
          setStatus({kind:'success',text:'已保存 ' + result.saved.name});
          await find(query);
        } catch (error) { setStatus({kind:'error',text:error.message}); }
        finally { setBusy(false); }
      }
      async function importFile(event) {
        const file = event.target.files?.[0];
        event.target.value = '';
        if (!file || busy) return;
        setBusy(true);
        try {
          if (file.size > 220_000) throw new Error('导入文件过大');
          const data = JSON.parse((await file.text()).replace(/^\uFEFF/u,''));
          const result = await api('friends/import','POST',{ownerQQ:ownerQQ.trim(),data});
          setStatus({kind:'success',text:'导入 ' + result.imported + ' 张，跳过 ' + result.skipped + ' 张'});
          await find(query);
        } catch (error) { setStatus({kind:'error',text:error.message}); }
        finally { setBusy(false); }
      }
      const listValue = value => Array.isArray(value) ? value.join('、') : value;
      return h('div',null,
        h(Status,{status}),
        card('人物卡',h('div',{className:'cg-row'},
          field('按名称、QQ 或标签查找',query,setQuery),
          h('button',{type:'button',onClick:() => void find(query)},'查找'),
          h('button',{type:'button',onClick:() => setDraft(empty),disabled:busy},'新建')),
          entries.length ? h('ul',{className:'cg-memory-results'},entries.map(row =>
            h('li',{key:row.id},
              h('span',null,row.name,' · ',row.qq,
                ' · 二级 · '+row.socialAttitude,
                row.visits ? ' · 来信 '+row.visits.count+' 条 · 最近 '+new Date(row.visits.lastAt).toLocaleString('zh-CN') : '',
                ' · 长期好感 ',row.affinity,' · 当前好感 ',row.effectiveAffinity,
                row.archived ? ' · 已归档' : ''),
              h('button',{type:'button',disabled:busy,onClick:() => setDraft(row)},'编辑'))))
            : h('p',{className:'cg-muted'},'未找到人物卡。')),
        card(draft.id ? '编辑人物' : '新建人物',h('form',{onSubmit:save},
          fields(field('QQ 号',draft.qq,qq => set('qq',qq),{required:true,readOnly:!!draft.id}),
            field('名称',draft.name,name => set('name',name),{required:true,maxLength:40}),
            field('长期好感',draft.affinity,affinity => set('affinity',affinity),{type:'number',min:-10,max:10,step:'any',required:true}),
            field('别名',listValue(draft.aliases),value => set('aliases',value)),
            field('标签',listValue(draft.tags),value => set('tags',value)),
            field('关系',draft.relation,value => set('relation',value),{maxLength:200}),
            field('亲疏分档',draft.tier,value => set('tier',value),{maxLength:40}),
            h('label',{className:'cg-field'},h('span',null,'社交评价'),
              h('select',{value:draft.attitude||'自动',onChange:e=>set('attitude',e.target.value)},
                ['自动','讨厌','正常','熟人'].map(x=>h('option',{key:x,value:x},x))))),
          h('p',{className:'cg-muted'},'自动按关系、分档和当前好感判断。好感 ≤ -3 为讨厌，≥ 5 为熟人。手动选择优先，私下备注不参与。'),
          h('label',{className:'cg-field'},h('span',null,'私下备注'),
            h('textarea',{value:draft.note,maxLength:2000,onChange:e => set('note',e.target.value)})),
          draft.id && check('归档人物卡',draft.archived,value => set('archived',value)),
          h('button',{type:'submit',className:'cg-primary',disabled:busy},'保存人物卡'))),
        card('导入旧友人账',
          field('主人 QQ（可选）',ownerQQ,setOwnerQQ,{placeholder:'导入时跳过主人'}),
          h('label',{className:'cg-field'},h('span',null,'选择 friends.json'),
            h('input',{type:'file',accept:'.json,application/json',disabled:busy,onChange:importFile})),
          h('p',{className:'cg-muted'},'同一 QQ 已有记录时保留现有卡。')));
    }
    function Curve({curve}) {
      const [hour,setHour] = useState(12);
      const row = curve[hour];
      return h('div',null,h('div',{className:'cg-legend'},h('span',{className:'cg-energy-key'},'精力 0–100'),
        h('span',{className:'cg-mood-key'},'心情 −1 至 1')),
        h('div',{className:'cg-curve',role:'group','aria-label':'每小时状态，选择一小时查看数值'},
          curve.map((value,i) => h('button',{key:value.time,type:'button',className:'cg-hour',
            'aria-label':value.time,'aria-pressed':i===hour,onClick:() => setHour(i)},
            h('span',{className:'cg-bar cg-energy',style:{height:value.energy+'%'}}),
            h('span',{className:'cg-bar cg-mood',style:{height:Math.round((value.mood+1)*50)+'%'}}),
            i%4===0 && h('span',{className:'cg-hour-label'},value.time.slice(0,2))))),
        h('p',{className:'cg-curve-value','aria-live':'polite'},row.time,' · ',row.activity,' · 精力 ',row.energy,'/100 · 心情 ',row.mood.toFixed(2)));
    }
    function nextSlot(items) {
      const start = items.at(-1)?.end ?? '09:00';
      if (start === '24:00') return { start:'00:00',end:'01:00',activity:'',detail:'',reminderId:'' };
      const hour = Number(start.slice(0,2));
      const end = hour >= 23 ? '24:00' : String(hour+1).padStart(2,'0') + start.slice(2);
      return { start,end,activity:'',detail:'',reminderId:'' };
    }
    function LifePage() {
      const form = useSettings('life');
      const [date,setDate] = useState('');
      const [editing,setEditing] = useState('default');
      const [preview,setPreview] = useState(null);
      const [warning,setWarning] = useState('');
      const draft = form.draft;
      const current = form.data;
      const selected = date || current?.today.date || '';
      const duplicate = draft?.dates?.[selected];
      const day = editing === 'default' ? draft?.defaultDay : duplicate;
      const updateDay = newDay => editing === 'default' ? form.set('defaultDay',newDay) :
        form.set('dates',{...draft.dates,[selected]:newDay});
      const updateRow = (i,key,value) => updateDay({...day,items:day.items.map((item,n) => i===n ? {...item,[key]:value} : item)});
      const dayBias = (label,key) => field(label,day.affect?.[key],value => {
        const affect = {...day.affect};
        if (value === '') delete affect[key];
        else affect[key] = Number(value);
        updateDay({...day,affect});
      },{type:'number',min:-30,max:30,step:'any',placeholder:'使用日型默认值'});
      async function showDate() {
        setWarning('');
        try { setPreview(await api('life?date='+encodeURIComponent(selected))); }
        catch (error) { setPreview(null); setWarning(error.message); }
      }
      const shown = preview?.date === selected && preview.revision === current?.revision ? preview : current?.date === selected ? current : null;
      return h(Frame,{form},draft && h('div',null,
        card('今日状态',h('dl',{className:'cg-metrics'},info('当前',current.today.current || '自由活动'),
          info('下一项',current.today.next || '—'),info('剩余时间',current.today.remaining+' 分钟'),
          info('精力 / 心情',current.today.energy+'/100 · '+current.today.moodPoints+'/100 '+current.today.mood),
          current.today.offsets && info('反馈增量', '精力 ' + current.today.offsets.energy.toFixed(1) +
            ' · 心情 ' + current.today.offsets.mood.toFixed(1))),
          h('p',{className:'cg-muted'},current.today.date,' ',current.today.time)),
        card('安排与状态曲线',h('div',{className:'cg-row'},
          field('查看日期',selected,setDate,{type:'date'}),h('button',{type:'button',onClick:showDate},'查看已保存日程')),
          warning && h('p',{role:'alert',className:'cg-error'},warning),
          shown && h(Curve,{curve:shown.curve})),
        card('编辑日程',fields(field('角色时区',draft.timeZone,x => form.set('timeZone',x),{required:true}),
          h('label',{className:'cg-field'},h('span',null,'编辑范围'),h('select',{value:editing,onChange:e => setEditing(e.target.value)},
            h('option',{value:'default'},'默认日程'),h('option',{value:'date'},'所选日期 '+selected)))),
          editing === 'date' && fields(
            h('button',{type:'button',disabled:!!duplicate,onClick:() => updateDay(structuredClone(shown?.day ?? draft.defaultDay))},'建立日期覆盖'),
            h('button',{type:'button',disabled:!duplicate,onClick:() => {
              const dated = {...draft.dates}; delete dated[selected]; form.set('dates',dated);
            }},'恢复默认来源')),
          day && h('div',null,fields(field('当日类型（可自定义）',day.dayType?.name,x => updateDay({...day,dayType:{...day.dayType,name:x}}),{list:'cg-day-types'}),
            h('label',{className:'cg-field'},h('span',null,'未归类时的负荷'),h('select',{value:day.dayType?.load??'',onChange:e=>{
              const dayType={...day.dayType};
              if(e.target.value)dayType.load=e.target.value;else delete dayType.load;
              updateDay({...day,dayType});
            }},...Object.entries({'':'沿用默认',high:'高压',normal:'普通',rest:'休息',none:'不计每小时变化'}).map(([key,label])=>h('option',{key,value:key},label)))),
            field('心情底色',day.mood,x => updateDay({...day,mood:x})),
            dayBias('日型精力偏移','energy'),dayBias('日型心情偏移','mood')),
            h('datalist',{id:'cg-day-types'},[...new Set(Object.values(draft.dates??{}).map(d=>d.dayType?.name).filter(Boolean))].map(name => h('option',{key:name,value:name}))),
            h('div',{className:'cg-rows'},day.items.map((row,i) => h('div',{className:'cg-slot-row',key:i},
              field('开始',row.start,x => updateRow(i,'start',x),{placeholder:'09:00',required:true}),
              field('结束',row.end,x => updateRow(i,'end',x),{placeholder:'24:00',required:true}),
              field('活动',row.activity,x => updateRow(i,'activity',x),{required:true}),
              field('详情',row.detail,x => updateRow(i,'detail',x)),
              field('提醒标识',row.reminderId,x => updateRow(i,'reminderId',x),{placeholder:'留空即不提醒'}),
              h('button',{type:'button','aria-label':'删除时段 '+(i+1),onClick:() =>
                updateDay({...day,items:day.items.filter((_,index) => index!==i)})},'删除')))),
            h('button',{type:'button',onClick:() => updateDay({...day,items:[...day.items,nextSlot(day.items)]})},'添加时段'),
            h('p',{className:'cg-muted'},'时段按开始时间排列，跨午夜分两段。填写提醒标识后，距开始 15 分钟内可触发一次内部提醒。')))));
    }
    const calendarRequest = values => 'calendar?' + new URLSearchParams(values);
    const utcDate = date => new Date(date + 'T00:00:00Z');
    const isoDay = date => date.toISOString().slice(0,10);
    function monthDays(month) {
      const first = utcDate(month + '-01');
      const length = new Date(Date.UTC(first.getUTCFullYear(),first.getUTCMonth()+1,0)).getUTCDate();
      return { first:month + '-01', last:month + '-' + length, offset:(first.getUTCDay()+6)%7, length };
    }
    const taskLabels = {open:'待完成',done:'完成',skipped:'跳过',cancelled:'取消',unrecorded:'未记录'};
    function taskState(value, change, states, label) {
      return h('select',{value:value ?? 'unrecorded',onChange:e => change(e.target.value),'aria-label':label},
        states.map(state => h('option',{key:state,value:state},taskLabels[state])));
    }
    function CalendarPage({active}) {
      const [month,setMonth] = useState('');
      const [selected,setSelected] = useState('');
      const [calendar,setCalendar] = useState(null);
      const [plans,setPlans] = useState([]);
      const [planDraft,setPlanDraft] = useState(null);
      const [taskDraft,setTaskDraft] = useState(null);
      const [recordDraft,setRecordDraft] = useState(null);
      const [progress,setProgress] = useState(null);
      const [notice,setNotice] = useState({kind:'',text:''});
      const [busy,setBusy] = useState(false);
      const [refresh,refreshCalendar] = useState(0);
      const pending = useRef(null);
      useEffect(() => {
        if (!active) return;
        const controller = new AbortController();
        async function load() {
          try {
            const summary = await api(calendarRequest({view:'plans'}),'GET',undefined,controller.signal);
            const shown = month || summary.today.slice(0,7);
            const range = monthDays(shown);
            const results = await api(calendarRequest({view:'range',start:range.first,end:range.last}),'GET',undefined,controller.signal);
            if (controller.signal.aborted) return;
            setCalendar({...results,month:shown});
            setPlans(summary.plans);
            if (!selected) setSelected(summary.today);
          } catch (error) {
            if (!controller.signal.aborted) setNotice({kind:'error',text:error.message});
          }
        }
        void load();
        return () => controller.abort();
      },[active,month,selected,refresh]);
      const shownMonth = month || calendar?.month;
      const range = shownMonth ? monthDays(shownMonth) : null;
      const shown = calendar?.month === shownMonth ? calendar : null;
      const details = shown?.days.find(row => row.date === selected);
      function chooseDate(date) {
        setSelected(date);
        setTaskDraft(null); setRecordDraft(null); setProgress(null);
      }
      function moveMonth(delta) {
        const date = utcDate(shownMonth + '-01');
        date.setUTCMonth(date.getUTCMonth()+delta);
        const day = isoDay(date);
        setMonth(day.slice(0,7)); chooseDate(day);
      }
      async function save(type,value) {
        const form = {type,value,ifRevision:shown?.revision};
        const signature = JSON.stringify(form);
        if (pending.current?.signature !== signature) pending.current = {signature,operationId:crypto.randomUUID()};
        setBusy(true);
        try {
          await api('calendar','POST',{...form,operationId:pending.current.operationId});
          pending.current = null;
          setNotice({kind:'success',text:'日历已保存'});
          if(type==='task' && value.date && value.date!==selected) {
            setMonth(value.date.slice(0,7)); setSelected(value.date);
          }
          setTaskDraft(null); setRecordDraft(null); setPlanDraft(null); setProgress(null);
          refreshCalendar(value => value+1);
        } catch (error) { setNotice({kind:'error',text:error.message}); }
        finally { setBusy(false); }
      }
      async function showProgress(plan) {
        setProgress(null);
        try {
          const through = selected || calendar.today;
          const from = utcDate(through);
          from.setUTCDate(from.getUTCDate()-6);
          const [count, week] = await Promise.all([
            api(calendarRequest({view:'progress',planId:plan.id,end:through})),
            api(calendarRequest({view:'range',planId:plan.id,start:isoDay(from),end:through})),
          ]);
          setProgress({ ...count, days:week.days });
        } catch (error) { setNotice({kind:'error',text:error.message}); }
      }
      function updateDefinition(field,index,key,value) {
        setPlanDraft(old => ({...old,[field]:old[field].map((item,n) => n === index ? {...item,[key]:value} : item)}));
      }
      function definitions(field,title) {
        const metrics = field === 'metrics';
        return h('div',{className:'cg-plan-definitions'},h('h3',null,title),planDraft[field].map((item,i) =>
          h('div',{className:'cg-fields',key:i},
            fieldInput('项目 ID',item.id,value => updateDefinition(field,i,'id',value),{required:true,pattern:'[a-z0-9][a-z0-9_\\-]{0,79}'}),
            fieldInput('名称',item.title,value => updateDefinition(field,i,'title',value),{required:true,maxLength:120}),
            ...(metrics ? [
              fieldInput('单位',item.unit,value => updateDefinition(field,i,'unit',value),{maxLength:32}),
              fieldInput('参考下限',item.targetMin,value => updateDefinition(field,i,'targetMin',value === '' ? null : Number(value)),{type:'number',step:'any'}),
              fieldInput('参考上限',item.targetMax,value => updateDefinition(field,i,'targetMax',value === '' ? null : Number(value)),{type:'number',step:'any'}),
            ] : [fieldInput('任务说明',item.description,value => updateDefinition(field,i,'description',value))]),
            h('button',{type:'button',onClick:() => setPlanDraft(old => ({...old,[field]:old[field].filter((_,n) => n!==i)}))},'移除'))),
          h('button',{type:'button',onClick:() => setPlanDraft(old => ({...old,[field]:[...old[field],
            {id:'item_'+crypto.randomUUID().slice(0,8),title:'',...(metrics ? {unit:''} : {description:''})}]}))},'添加'+title));
      }
      const fieldInput = field;
      const submit = (type,value) => event => {event.preventDefault(); void save(type,value);};
      const taskField = (key,value) => setTaskDraft(old => ({...old,[key]:value}));
      const sources = {user:'用户相关',self:'角色自主',bond:'每日好感',career:'职业任务'};
      function newTask(source,parent) {
        setTaskDraft({date:selected,title:'',description:'',time:'',status:'open',source,
          parentId:parent?.id,parentTitle:parent?.title});
      }
      const planField = (key,value) => setPlanDraft(old => ({...old,[key]:value}));
      const recordField = (key,id,value) => setRecordDraft(old => ({...old,[key]:{...old[key],[id]:value}}));
      return h('div',null,
        notice.text && h('div',{className:'cg-calendar-notice'},h(Status,{status:notice})),
        card('计划日历',range ? h('div',null,
          h('div',{className:'cg-calendar-heading'},h('strong',null,shownMonth.replace('-',' 年 ')+' 月'),
            h('div',{className:'cg-row'},h('button',{onClick:() => moveMonth(-1)},'上个月'),
              h('button',{onClick:() => {setMonth(calendar.today.slice(0,7));chooseDate(calendar.today);}},'今天'),
              h('button',{onClick:() => moveMonth(1)},'下个月'),
              h('button',{onClick:() => refreshCalendar(value => value+1)},'刷新'))),
          h('div',{className:'cg-calendar-grid'},['一','二','三','四','五','六','日'].map(label =>
            h('span',{className:'cg-weekday',key:label},label)),
          ...Array.from({length:range.offset},(_,i) => h('span',{key:'blank'+i,'aria-hidden':true})),
          ...Array.from({length:range.length},(_,i) => {
            const date = shownMonth+'-'+String(i+1).padStart(2,'0');
            const info = shown?.days[i];
            const quantity = info ? info.tasks.filter(row => row.status !== 'cancelled').length + info.plans.length : 0;
            return h('button',{className:'cg-day',key:date,'aria-label':date,'aria-pressed':date===selected,
              'aria-current':date===calendar.today ? 'date' : undefined,onClick:() => chooseDate(date)},
              h('span',null,i+1),quantity>0 && h('small',null,quantity+' 项'));
          }))) : !notice.text && h('p',{role:'status'},'正在加载日历…')),
        details && card(selected,
          h('div',{className:'cg-row'},
            h('button',{onClick:() => setPlanDraft({title:'',description:'',start:selected,end:selected,weekdays:[1,2,3,4,5,6,7],tasks:[],metrics:[]})},'新建长期计划')),
          Object.entries(sources).map(([source,label]) => {
            const rows = details.tasks.filter(t => (t.source ?? 'user') === source);
            return h('section',{key:source,className:'cg-event-group'},
              h('div',{className:'cg-row'},h('h3',null,label+' · '+rows.filter(t=>t.status==='open').length+' 待办'),
                h('button',{'aria-label':'新增'+label+'事件',onClick:()=>newTask(source)},'＋ 新增')),
              rows.map(row => h('div',{className:'cg-calendar-item',key:row.id},
            h('div',null,h('strong',null,row.time ? row.time+' ' : '',row.title),
              row.origin && h('small',null,' · '+row.origin),
              row.parentTitle && h('p',null,'接续「'+row.parentTitle+'」'),
              row.description && h('p',null,row.description),row.outcome && h('p',null,
                (row.resultKind==='好的'?'职业成果':row.resultKind==='坏的'?'职业受挫':'实际进展')+' · '+row.outcome)),
            h('label',{className:'cg-check'},'状态',taskState(row.status,status => save('task',{id:row.id,status}),
              ['open','done','skipped','cancelled'], row.title+' 状态')),
            h('button',{onClick:() => setTaskDraft({...row})},'编辑待办'),
            h('button',{onClick:() => newTask(source,row)},'安排后续'))));
          }),
          !!details.plans.length && h('h3',null,'长期计划'),
          details.plans.map(row => h('div',{className:'cg-calendar-item',key:row.planId},
            h('div',null,h('strong',null,row.title),
              h('p',null,row.tasks.filter(item => item.status === 'done').length,' / ',row.tasks.length,' 项完成 · ',
                row.metrics.filter(item => item.value !== null).length,' / ',row.metrics.length,' 项已记录')),
            h('button',{onClick:() => setRecordDraft({planId:row.planId,date:selected,record:row,note:row.note,
              tasks:Object.fromEntries(row.tasks.map(item => [item.id,item.status === 'unrecorded' ? null : item.status])),
              metrics:Object.fromEntries(row.metrics.map(item => [item.id,item.value]))})},'填写每日记录')))),
        taskDraft && card((taskDraft.id ? '编辑待办' : '新增待办')+' · '+sources[taskDraft.source??'user'],h('form',{onSubmit:submit('task',taskDraft)},
          taskDraft.parentTitle && h('p',null,'接续「'+taskDraft.parentTitle+'」'),fields(
          field('待办名称',taskDraft.title,value => taskField('title',value),{required:true,maxLength:120}),
          field('日期',taskDraft.date,value => taskField('date',value),{type:'date',required:true}),
          field('时间',taskDraft.time,value => taskField('time',value),{type:'time'}),
          textArea('具体要求',taskDraft.description,value => taskField('description',value)),
          textArea('实际进展（最多 500 字）',taskDraft.outcome??'',value => taskField('outcome',value)),
          taskDraft.source==='career' && h('label',null,'职业节点（完成后可分享）',
            h('select',{value:taskDraft.resultKind??'',onChange:e=>taskField('resultKind',e.target.value)},
              h('option',{value:''},'仅记录进展'),h('option',{value:'好的'},'成果'),h('option',{value:'坏的'},'受挫')))),
          h('button',{type:'submit',disabled:busy,className:'cg-primary'},'保存待办'),' ',
          h('button',{type:'button',onClick:() => setTaskDraft(null)},'关闭'))),
        planDraft && card(planDraft.id ? '编辑计划' : '新建长期计划',h('form',{onSubmit:submit('plan',planDraft)},fields(
          field('计划名称',planDraft.title,value => planField('title',value),{required:true,maxLength:120}),
          field('开始日期',planDraft.start,value => planField('start',value),{type:'date',required:true}),
          field('结束日期',planDraft.end,value => planField('end',value),{type:'date',required:true}),
          textArea('计划说明',planDraft.description,value => planField('description',value))),
          h('div',{className:'cg-weekdays'},[1,2,3,4,5,6,7].map(n => h('span',{key:n},check('周'+'一二三四五六日'[n-1],planDraft.weekdays.includes(n),
            enabled => planField('weekdays',enabled ? [...planDraft.weekdays,n] : planDraft.weekdays.filter(day => day!==n)))))),
          definitions('tasks','每日待办'),definitions('metrics','记录指标'),
          planDraft.id && check('归档计划',planDraft.archived,value => planField('archived',value)),
          h('button',{type:'submit',disabled:busy,className:'cg-primary'},'保存计划'),' ',
          h('button',{type:'button',onClick:() => setPlanDraft(null)},'关闭'))),
        recordDraft && card('每日记录 · '+recordDraft.record.title,h('form',{onSubmit:submit('record',{
          planId:recordDraft.planId,date:recordDraft.date,note:recordDraft.note,tasks:recordDraft.tasks,metrics:recordDraft.metrics,
        })},fields(...recordDraft.record.tasks.map(item => h('label',{key:item.id,className:'cg-field'},item.title,
          taskState(recordDraft.tasks[item.id],state => recordField('tasks',item.id,state==='unrecorded' ? null : state),
            ['unrecorded','open','done','skipped'],item.title))),
          ...recordDraft.record.metrics.map(item => field(item.title+(item.unit ? '（'+item.unit+'）' : ''),recordDraft.metrics[item.id],
            value => recordField('metrics',item.id,value === '' ? null : Number(value)),{type:'number',step:'any',placeholder:'未记录'})),
          textArea('当天备注',recordDraft.note,value => setRecordDraft(old => ({...old,note:value})))),
          h('button',{type:'submit',disabled:busy,className:'cg-primary'},'保存记录'),' ',
          h('button',{type:'button',onClick:() => setRecordDraft(null)},'关闭'))),
        range && card('长期计划',plans.length ? plans.map(plan => h('div',{className:'cg-calendar-item',key:plan.id},
          h('div',null,h('strong',null,plan.title,plan.archived ? ' · 已归档' : ''),h('p',null,plan.start,' 至 ',plan.end),
            plan.description && h('p',null,plan.description)),
          h('button',{onClick:() => showProgress(plan)},'查看进度'),
          h('button',{onClick:() => setPlanDraft(structuredClone(plan))},'编辑计划'))) : h('p',{className:'cg-muted'},'暂无长期计划。')),
        progress && card(progress.plan.title+' · 进度',
          h('p',null,'截至 ',progress.through),
          h('dl',{className:'cg-metrics'},info('已到计划日',progress.progress.scheduledDays),info('已记录天数',progress.progress.daysWithRecords),
            info('待办全部完成的天数',progress.progress.allTasksDoneDays),info('记录指标次数',progress.progress.recordedMetrics)),
          h('h3',null,'截至所选日期的七天记录'),
          h('ul',{className:'cg-receipts'},progress.days.map(day => h('li',{key:day.date},
            h('time',null,day.date),h('span',null,day.plans.length ?
              day.plans[0].metrics.map(metric => metric.title+' '+(metric.value === null ? '未记录' : metric.value+' '+metric.unit))
                .concat(day.plans[0].tasks.map(item => item.title+' '+taskLabels[item.status])).join(' · ') || '未记录' : '无安排'))))));
    }
    const creativeKinds = {image:'生图',song:'SUNO 唱歌'};
    const referenceKinds = {base:'人物基底',cast:'人物',wardrobe:'我的衣柜',scene:'场景'};
    // 旧分类只用于显示历史素材（props 是「道具（旧）」），不再出现在新建/筛选里。
    const legacyKinds = {self:'人物三视图（旧）',friends:'闺蜜四人（旧）',props:'道具（旧）',work:'往期作品（旧）'};
    const kindLabels = {...referenceKinds,...legacyKinds};
    // 旧分类归并口径：人物基底独立不入衣柜随机池；人物含旧闺蜜四人，我的衣柜含旧人物三视图；props/work 只在「全部」里出现。
    const referenceGroups = {base:['base'],cast:['cast','friends'],wardrobe:['wardrobe','self'],scene:['scene']};
    const referenceOptions = Object.entries(referenceKinds).map(([value,label]) => ({value,label}));
    const referenceFilters = [{value:'',label:'全部'},...referenceOptions];
    const creativeStatus = {queued:'排队中',submitting:'提交中',remote:'生成中',done:'已保存',failed:'失败',
      downloading:'保存中',unknown:'待核对',waiting_settings:'等待恢复 API 设置'};
    const creativeReady = (provider,kind) => !!provider?.[kind]?.ready;
    const assetURL = id => apiPath + 'creation/file?asset=' + encodeURIComponent(id) + '&inline=1';
    const workURL = (job,file) => apiPath + 'creation/file?jobId=' + encodeURIComponent(job.id) +
      '&index=' + file.index + '&inline=1';
    // 图片失败时整块换成固定尺寸占位图，既不露文件名、也不把列表撑坏。
    function SafeImage({src,name,className,loading = 'lazy'}) {
      const needsBridge = typeof window !== 'undefined' && typeof window.__agResolveMediaUrl === 'function' &&
        typeof src === 'string' && src.startsWith('/dsh-companion/api/');
      const [resolved,setResolved] = useState(needsBridge ? '' : src);
      const [failed,setFailed] = useState(false);
      useEffect(() => {
        setFailed(false);
        if (!needsBridge) { setResolved(src); return; }
        let alive = true;
        setResolved('');
        window.__agResolveMediaUrl(src)
          .then(url => { if (alive) setResolved(url); })
          .catch(() => { if (alive) setFailed(true); });
        return () => { alive = false; };
      },[src,needsBridge]);
      if (failed) return h('span',{className:className + '-fallback',role:'img',
        'aria-label':(name || '图片') + ' 加载失败'},'图片不可用');
      if (!resolved) return h('span',{className:className + '-fallback',role:'img',
        'aria-label':(name || '图片') + ' 加载中'},'加载中…');
      return h('img',{className,src:resolved,alt:name,loading,onError:() => setFailed(true)});
    }
    function CreativeSettings({run}) {
      const [selected,select] = useState('image');
      const [settings,set] = useState(null);
      useEffect(() => { void run(async () => set(await api('creation/settings'))); },[]);
      if (!settings) return null;
      const part = settings[selected];
      const provider = settings.provider ?? {};
      const edit = (key,value) => set(current => ({...current,[selected]:{...current[selected],[key]:value}}));
      const names = {image:'生图 API',song:'SUNO API',delivery:'QQ 文件发送',auto:'自主性（已接管）'};
      const readyText = kind => provider[kind]?.ready ? '已就绪' : '还没配 API';
      const flavorName = flavor => flavor === 'seedance' ? 'Seedance' : 'OpenAI 兼容';
      // provider 类型：生图/唱歌都支持 openai 与 seedance；字段口径按 flavor 切换。
      const flavor = part.flavor ?? 'openai';
      const seedance = selected === 'image' && flavor === 'seedance';
      // 唱歌的 seedance 分支：纯文字歌词 + 曲风，不传私有音色。
      const songSuno = selected === 'song' && flavor === 'seedance';
      const ratioOptions = ['1:1','2:3','3:2','3:4','4:3','9:16','16:9'];
      return h('form',{className:'cg-creative-settings',onSubmit:event => {
        event.preventDefault();
        void run(async () => { set(await api('creation/settings','POST',settings)); return '已保存'; });
      }},
      h('p',{className:'cg-muted'},'生图 ' + readyText('image') +
        (provider.image?.flavor ? '（' + flavorName(provider.image.flavor) + '）' : '') +
        ' · SUNO ' + readyText('song') +
        (provider.song?.flavor ? '（' + flavorName(provider.song.flavor) + '）' : '') +
        ' · QQ 发送 ' + (provider.delivery?.ready ? '已配置' : '还没配')),
      h('nav',{className:'cg-creative-nav','aria-label':'创作设置'},Object.entries(names).map(([key,label]) =>
        h('button',{key,type:'button','aria-pressed':selected===key,onClick:() => select(key)},label))),
      card(names[selected],
        selected === 'auto' ? h('div',null,
          h('p',{className:'cg-note cg-muted'},'自主创作已由魂核探针接管：create.image / sing.* 由探针按日程与额度决定，' +
            '创作模块自己的自动触发已停用。下面的旧字段只保留兼容，不再生效。'),
          fields(field('旧：每日生图额度（不再生效）',part.imageLimit ?? 1,value => edit('imageLimit',Number(value)),{type:'number',disabled:true}),
            field('旧：每日唱歌额度（不再生效）',part.songLimit ?? 1,value => edit('songLimit',Number(value)),{type:'number',disabled:true})),
          h('p',{className:'cg-muted'},'探针的每日生图上限配置在 data/probe.json 的 creation.imagePerDay。'))
          : h('div',null,
            selected === 'image' && h('label',{className:'cg-field',key:'生图服务类型'},h('span',null,'生图 API'),
              h('select',{value:flavor,onChange:event => edit('flavor',event.target.value)},
                h('option',{value:'nanobanana'},'Antigravity 内置 Nano Banana（免外接 API）'),
                h('option',{value:'openai'},'OpenAI 兼容'),
                h('option',{value:'seedance'},'Seedance'))),
            selected === 'song' && h('label',{className:'cg-field',key:'唱歌服务类型'},h('span',null,'SUNO API'),
              h('select',{value:flavor,onChange:event => edit('flavor',event.target.value)},
                h('option',{value:'openai'},'OpenAI 兼容（私人音色）'),
                h('option',{value:'seedance'},'Seedance'))),
            !(selected === 'image' && flavor === 'nanobanana') && field('服务地址',part.base,value => edit('base',value),
              {placeholder:selected === 'delivery' ? 'http://127.0.0.1:3000'
                : seedance || songSuno ? 'https://api.seedance.nz' : 'https://relay.example/v1'}),
            !(selected === 'image' && flavor === 'nanobanana') && field(part.hasKey ? '替换密钥（已保存）' : '密钥',part.key ?? '',value => edit('key',value),
              {type:'password',autoComplete:'new-password'}),
            !(selected === 'image' && flavor === 'nanobanana') && part.hasKey && check('清空已保存密钥',!!part.clearKey,value => edit('clearKey',value)),
            selected !== 'delivery' && !(selected === 'image' && flavor === 'nanobanana') && h('label',{className:'cg-field',key:'模型'},h('span',null,'模型'),
              h('input',{value:part.model ?? '',onChange:event => edit('model',event.target.value),
                ...(seedance ? {list:'seedance-models',placeholder:'zhenzhen-image-g-v2.5-lowprice'}
                  : songSuno ? {list:'suno-models',placeholder:'suno-generation'} : {})})),
            selected === 'image' && flavor === 'nanobanana' && h('p',{className:'cg-muted'},'直接调用 Antigravity 内置 Nano Banana（image-generator），无需外部 API Key，自动附带人物基底三视图与服装/来图参考。'),
            selected === 'image' && flavor === 'nanobanana' && fields(
              h('label',{className:'cg-field',key:'分辨率'},h('span',null,'分辨率'),
                h('select',{value:part.resolution ?? '2k',onChange:event => edit('resolution',event.target.value)},
                  h('option',{value:'1k'},'1k'),h('option',{value:'2k'},'2k（推荐）'))),
              h('label',{className:'cg-field',key:'比例'},h('span',null,'比例'),
                h('select',{value:part.ratio ?? '1:1',onChange:event => edit('ratio',event.target.value)},
                  ratioOptions.map(value => h('option',{key:value,value},value))))),
            seedance && h('datalist',{id:'seedance-models'},['zhenzhen-image-g-v2.5-lowprice',
              'zhenzhen-image-g-v2.6-lowprice','qwen-image-2.1-turbo','gpt-image-2.6'].map(id => h('option',{key:id,value:id}))),
            songSuno && h('datalist',{id:'suno-models'},['suno-generation','suno-create-model']
              .map(id => h('option',{key:id,value:id}))),
            seedance && h('p',{className:'cg-muted'},'Base URL 不要带 /v1；常用模型：zhenzhen-image-g-v2.5-lowprice、' +
              'qwen-image-2.1-turbo、gpt-image-2.6（最终以密钥可用模型为准）。'),
            songSuno && h('p',{className:'cg-muted'},'Base URL 不要带 /v1；模型可填 suno。' +
              '这条链路只用歌词 + 曲风，不走私人音色，也不传 custom_model_id。'),
            selected === 'image' && !seedance && flavor !== 'nanobanana' && field('输出尺寸',part.size,value => edit('size',value),
              {placeholder:'1024x1024 或 auto'}),
            seedance && fields(
              h('label',{className:'cg-field',key:'分辨率'},h('span',null,'分辨率'),
                h('select',{value:part.resolution ?? '1k',onChange:event => edit('resolution',event.target.value)},
                  h('option',{value:'1k'},'1k'),h('option',{value:'2k'},'2k'))),
              h('label',{className:'cg-field',key:'比例'},h('span',null,'比例'),
                h('select',{value:part.ratio ?? '1:1',onChange:event => edit('ratio',event.target.value)},
                  ratioOptions.map(value => h('option',{key:value,value},value)))),
              field('最大费用 maxCost（元，可选）',part.maxCost ?? '',value => edit('maxCost',value),
                {type:'number',min:'0',step:'0.01',placeholder:'0.5'})),
            songSuno && field('最大费用 maxCost（元，可选）',part.maxCost ?? '',value => edit('maxCost',value),
              {type:'number',min:'0',step:'0.01',placeholder:'1'}),
            selected === 'song' && !songSuno && field('SUNO 私人音色模型 ID',part.voice,value => edit('voice',value)),
            selected === 'delivery' && h('p',{className:'cg-muted'},'由本机 OneBot 以 QQ 文件发送到当前绑定会话。'),
            selected !== 'delivery' && h('p',{className:'cg-muted'},provider[selected]?.ready
              ? '这个 provider 已就绪，探针会把成品发到当前会话。'
              : seedance ? '还没配 API：填完 Seedance 服务地址与模型后保存（默认 1k / 1:1）。'
              : songSuno ? '还没配 API：填完 Seedance 服务地址与音乐模型后保存。'
              : '还没配 API：填完服务地址与模型后保存。')),
        h('button',{type:'submit',className:'cg-primary'},'保存设置')));
    }
    function CreativeReferences({run}) {
      const [data,set] = useState(null);
      const [filter,setFilter] = useState('');
      const [archived,setArchived] = useState(false);
      const [draft,setDraft] = useState({kind:'cast',name:'',note:'',tags:''});
      const [file,setFile] = useState(null);
      const [links,setLinks] = useState({});
      const [editing,setEditing] = useState(null);
      const [detail,setDetail] = useState('');
      async function load(next = {}) {
        const query = new URLSearchParams();
        const date = next.date ?? data?.date;
        if (date) query.set('date',date);
        const category = next.category ?? filter;
        if (category) query.set('category',category);
        query.set('page',String(next.page ?? data?.page ?? 1));
        if (next.archived ?? archived) query.set('includeArchived','1');
        const preview = await api('creation/assets?' + query);
        set(preview); setLinks(preview.links);
      }
      useEffect(() => { void run(() => load({page:1})); },[]);
      if (!data) return null;
      const choices = data.choices ?? [];
      const linkableKinds = referenceKinds;
      function upload(event) {
        event.preventDefault();
        if (!file) return;
        void run(async () => {
          if (file.size > 4*1024*1024) throw new Error('参考图最大 4 MiB');
          const base64 = await new Promise((resolve,reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(String(reader.result).split(',')[1]);
            reader.onerror = () => reject(new Error('读取参考图失败'));
            reader.readAsDataURL(file);
          });
          await api('creation/assets','POST',{...draft,base64,
            tags:String(draft.tags ?? '').split(/[、,，\s]+/u).filter(Boolean)});
          setDraft({...draft,name:'',note:'',tags:''}); setFile(null);
          await load({page:1});
          return '素材已添加';
        });
      }
      function removeButton(entry) {
        if (entry.archived) return h('button',{type:'button',className:'cg-danger',onClick:() => void run(async () => {
          if (!window.confirm('彻底删除后文件不可恢复，确定？') ||
              !window.confirm('再确认一次：真的要彻底删除？')) return '已取消';
          await api('creation/assets?id=' + encodeURIComponent(entry.id) +
            '&hard=1&confirm=' + encodeURIComponent(entry.id),'DELETE');
          await load({}); return '已彻底删除';
        })},'彻底删除');
        return h('button',{type:'button',onClick:() => void run(async () => {
          if (!window.confirm('归档后不参与参考选择，文件保留。确定？')) return '已取消';
          await api('creation/assets?id=' + encodeURIComponent(entry.id),'DELETE');
          await load({}); return '已归档';
        })},'删除');
      }
      function detailView(entry) {
        return h('div',null,
          h(SafeImage,{className:'cg-creative-preview',src:assetURL(entry.id),name:entry.name,loading:'eager'}),
          h('dl',{className:'cg-metrics'},info('素材 ID',entry.id),
            info('分类',kindLabels[entry.kind] ?? entry.kind),info('文件',entry.filename),
            info('标签',entry.tags?.join('、') || '无'),info('备注',entry.note || '无'),
            info('创建时间',stamp(entry.createdAt)),info('归档',entry.archived ? '是' : '否')));
      }
      function editView(entry) {
        return h('form',{className:'cg-card',onSubmit:event => {
          event.preventDefault();
          void run(async () => {
            await api('creation/assets','PATCH',{id:entry.id,name:entry.name,kind:entry.kind,
              note:entry.note ?? '',
              tags:String(entry.tagText ?? '').split(/[、,，\s]+/u).filter(Boolean)});
            setEditing(null); await load({}); return '素材已保存';
          });
        }},
        fields(field('标题',entry.name,value => setEditing({...entry,name:value}),{required:true,maxLength:60}),
          h('label',{className:'cg-field',key:'分类'},h('span',null,'分类'),h('select',{value:entry.kind,
            onChange:event => setEditing({...entry,kind:event.target.value})},
            (Object.hasOwn(referenceKinds,entry.kind) ? []
              : [h('option',{key:entry.kind,value:entry.kind,disabled:true},
                (kindLabels[entry.kind] ?? entry.kind) + '（历史分类，仅保留）')]),
            referenceOptions.map(({value,label}) => h('option',{key:value,value},label)))),
          field('标签（顿号分隔，最多 8 个）',entry.tagText ?? '',value => setEditing({...entry,tagText:value})),
          field('备注',entry.note ?? '',value => setEditing({...entry,note:value}),{maxLength:200})),
        h('div',{className:'cg-row'},h('button',{type:'submit',className:'cg-primary'},'保存修改'),
          h('button',{type:'button',onClick:() => setEditing(null)},'取消')));
      }
      const activeBase = data.base ?? null;
      const entryView = entry => h('li',{className:'cg-creative-asset',key:entry.id},
        h('a',{href:assetURL(entry.id),target:'_blank',rel:'noreferrer'},
          h(SafeImage,{className:'cg-creative-thumb',src:assetURL(entry.id),name:entry.name})),
        h('div',{className:'cg-creative-asset-body'},
          h('strong',null,entry.name,activeBase?.id === entry.id ? '（当前基底）' : '',entry.archived ? '（已归档）' : ''),
          h('p',{className:'cg-muted'},(kindLabels[entry.kind] ?? entry.kind) +
            (entry.note ? ' · ' + entry.note : '') +
            (entry.tags?.length ? ' · #' + entry.tags.join(' #') : '')),
          h('div',{className:'cg-row'},
            h('button',{type:'button',onClick:() => setDetail(detail === entry.id ? '' : entry.id)},'看'),
            h('button',{type:'button',onClick:() => setEditing(editing?.id === entry.id ? null
              : {...entry,tagText:(entry.tags ?? []).join('、')})},'改'),
            !entry.archived && activeBase?.id !== entry.id && entry.kind !== 'work' && h('button',{type:'button',onClick:() => void run(async () => {
              if (entry.kind !== 'base' && !window.confirm('把「' + entry.name + '」设为全局固定人物基底（分类将切换为“人物基底”）？')) return '已取消';
              await api('creation/base','POST',{id:entry.id});
              await load({}); return '已设为固定人物基底';
            })},'设为基底'),
            removeButton(entry))),
        detail === entry.id ? detailView(entry) : null,
        editing?.id === entry.id ? editView(editing) : null);
      return h('div',null,
        card('固定人物基底（三视图）',
          activeBase ? h('div',{className:'cg-creative-asset'},
            h('a',{href:assetURL(activeBase.id),target:'_blank',rel:'noreferrer'},
              h(SafeImage,{className:'cg-creative-thumb',src:assetURL(activeBase.id),name:activeBase.name,loading:'eager'})),
            h('div',{className:'cg-creative-asset-body'},
              h('strong',null,activeBase.name),
              h('p',{className:'cg-muted'},activeBase.note || '每次生图/换装都会自动以这张三视图作为图 1 锁定人物五官、发型、头饰与身材，再叠加衣柜服装（图 2）。'),
              h('p',{className:'cg-muted'},'换装逻辑：图 1 人物基底（脱换素色基础服） + 图 2 衣柜服装（素体三视图或普通图） + 可选客串/场景。')))
          : h('p',{className:'cg-muted'},'尚未设置固定人物基底。可在下方「添加参考图」里选“人物基底”上传三视图，或点任意素材的「设为基底」。')),
        card('素材库',
          h('nav',{className:'cg-creative-nav','aria-label':'素材分类'},[
            ...referenceFilters.map(({value,label}) => h('button',{key:value || 'all',type:'button',
              'aria-pressed':filter===value,
              onClick:() => { setFilter(value); void run(() => load({category:value,page:1})); }},label)),
            h('button',{key:'archived',type:'button','aria-pressed':archived,
              onClick:() => { const next = !archived; setArchived(next); void run(() => load({archived:next,page:1})); }},'已归档'),
          ]),
          data.entries.length ? h('ul',{className:'cg-creative-assets'},data.entries.map(entryView))
            : h('p',{className:'cg-muted'},'这个分类还没有素材。'),
          h('div',{className:'cg-row'},
            h('button',{type:'button',disabled:data.page<=1,onClick:() => void run(() => load({page:data.page-1}))},'上一页'),
            h('span',{className:'cg-muted'},'第 '+data.page+' / '+data.pages+' 页 · 共 '+data.total+' 条'),
            h('button',{type:'button',disabled:data.page>=data.pages,onClick:() => void run(() => load({page:data.page+1}))},'下一页')),
          h('p',{className:'cg-muted'},'往期作品请在「作品」页查看；旧分类素材保留在「全部」里，可正常打开、改名或删除。')),
        card('日程参考图',field('日期',data.date,date => { if (date) void run(() => load({date,page:1})); },{type:'date'}),
          (data.schedule.activity || data.schedule.companion) && h('p',{className:'cg-muted'},
            [data.schedule.activity,data.schedule.companion].filter(Boolean).join(' · ')),
          fields(...Object.entries(linkableKinds).map(([key,label]) =>
            h('label',{className:'cg-field',key},h('span',null,label),h('select',{
              value:Object.hasOwn(links,key) ? links[key] ?? 'empty' : 'auto',
              onChange:event => {
                const next = {...links};
                if (event.target.value === 'auto') delete next[key];
                else next[key] = event.target.value === 'empty' ? null : event.target.value;
                setLinks(next);
              },
            },h('option',{value:'auto'},'按日程选择'),h('option',{value:'empty'},'留空'),
            (referenceGroups[key] ?? [key]).flatMap(kind =>
              choices.filter(entry => entry.kind === kind).map(entry =>
                h('option',{key:entry.id,value:entry.id},entry.name))))))),
          h('p',{className:'cg-muted'},data.resolved.length
            ? '当前已保存的参考：' + data.resolved.map(item => item.label+' · '+item.name).join('、')
            : '这天暂无匹配的参考图。'),
          h('button',{type:'button',className:'cg-primary',onClick:() => void run(async () => {
            await api('creation/links','POST',{date:data.date,links});
            await load({date:data.date}); return '已保存日期参考';
          })},'保存日期关联')),
        card('添加参考图',h('form',{onSubmit:upload},
          fields(h('label',{className:'cg-field',key:'分类'},h('span',null,'分类'),h('select',{value:draft.kind,
            onChange:event => setDraft({...draft,kind:event.target.value})},
            referenceOptions.map(({value,label}) => h('option',{key:value,value},label)))),
          field('素材名称',draft.name,name => setDraft({...draft,name}),{required:true,maxLength:60}),
          field('标签（顿号分隔）',draft.tags,tags => setDraft({...draft,tags}),{maxLength:160}),
          field('备注',draft.note,note => setDraft({...draft,note}),{maxLength:200}),
          h('label',{className:'cg-field'},h('span',null,'文件'),
            h('input',{type:'file',accept:'image/png,image/jpeg,image/webp',onChange:event => setFile(event.target.files[0])}))),
          h('button',{type:'submit',disabled:!file},'添加素材'))));
    }
    function CreationPage({active}) {
      const [tab,setTab] = useState('compose');
      const [jobs,setJobs] = useState([]);
      const [settings,setSettings] = useState(null);
      const [status,setStatus] = useState({kind:'',text:''});
      const [busy,setBusy] = useState(false);
      const pending = useRef(null);
      const running = useRef(false);
      const [draft,setDraft] = useState({kind:'image',title:'',style:'',prompt:'',schedule:true,deliver:false});
      const useSchedule=draft.kind==='image'&&draft.schedule;
      const edit = (key,value) => setDraft(current => ({...current,[key]:value}));
      async function run(action) {
        if (running.current) return;
        running.current = true; setBusy(true); setStatus({kind:'',text:''});
        try {
          const text = await action();
          if (text) setStatus({kind:'success',text});
        } catch (error) { setStatus({kind:'error',text:error.message}); }
        finally { running.current = false; setBusy(false); }
      }
      const loadJobs = useCallback(async signal => setJobs((await api('creation/jobs','GET',undefined,signal)).jobs),[]);
      const loadSettings = useCallback(async signal => setSettings(await api('creation/settings','GET',undefined,signal)),[]);
      useEffect(() => {
        if (!active) return;
        const request = new AbortController();
        void loadSettings(request.signal).catch(error => {
          if (!request.signal.aborted) setStatus({kind:'error',text:error.message});
        });
        return () => request.abort();
      },[active,loadSettings]);
      useEffect(() => {
        if (!active || tab !== 'works') return;
        const request = new AbortController();
        const refresh = () => void loadJobs(request.signal).catch(error => {
          if (!request.signal.aborted) setStatus({kind:'error',text:error.message});
        });
        refresh();
        const timer = setInterval(refresh,5000);
        return () => { clearInterval(timer); request.abort(); };
      },[active,tab,loadJobs]);
      async function download(job,file) {
        const params = new URLSearchParams({jobId:job.id,index:file.index});
        const response = await fetch(apiPath+'creation/file?'+params,{credentials:'same-origin',headers:{'X-Companion-UI':'1'}});
        if (!response.ok) throw new Error((await response.json()).error);
        const object = URL.createObjectURL(await response.blob());
        const anchor = document.createElement('a');
        anchor.href = object;
        const name = response.headers.get('content-disposition')?.split("UTF-8''")[1];
        anchor.download = name ? decodeURIComponent(name) : file.name;
        document.body.append(anchor); anchor.click(); anchor.remove();
        setTimeout(() => URL.revokeObjectURL(object),1000);
      }
      const provider = settings?.provider;
      const ready = creativeReady(provider,draft.kind);
      const providerLine = settings
        ? '生图 ' + (creativeReady(provider,'image') ? '已就绪' + (provider.image.model ? '（' + provider.image.model + '）' : '') : '还没配 API') +
          ' · SUNO ' + (creativeReady(provider,'song') ? '已就绪' + (provider.song.model ? '（' + provider.song.model + '）' : '') : '还没配 API') +
          ' · QQ 发送 ' + (provider?.delivery?.ready ? '已配置' : '还没配')
        : '正在读取 provider 状态…';
      const originLabel = origin => ({auto:'自主（旧）',probe:'探针',manual:'手动',panel:'面板',owner:'主人点图'}[origin] ?? origin);
      const tabs = {compose:'创作',works:'作品',references:'参考图',settings:'设置'};
      return h('div',{className:'cg-creative'},
        h('nav',{className:'cg-creative-nav','aria-label':'创作'},Object.entries(tabs).map(([key,label]) =>
          h('button',{key,type:'button','aria-pressed':tab===key,onClick:() => setTab(key),disabled:busy},label))),
        tab !== 'settings' && h('p',{className:'cg-muted'},providerLine),
        h(Status,{status}),
        tab === 'compose' && (settings && !ready
          ? card('还没配 API',
              h('p',null,'当前选择的是「' + creativeKinds[draft.kind] + '」，但 ' +
                (draft.kind === 'image' ? '生图' : 'SUNO') + ' provider 还没配置，探针也不会把这个选项给她。'),
              h('p',{className:'cg-muted'},'到「设置」里填写服务地址、模型' +
                (draft.kind === 'song' ? '和私人音色 ID' : '') + '，保存后探针菜单里才会出现对应行动。'),
              h('button',{type:'button',className:'cg-primary',onClick:() => setTab('settings')},'去配置'))
          : card('新建作品',
          h('form',{onSubmit:event => {
            event.preventDefault();
            void run(async () => {
              const token = JSON.stringify(draft);
              if (pending.current?.token !== token) pending.current = {token,id:crypto.randomUUID()};
              const prompt=draft.prompt.trim()||(useSchedule?'按当前日程画一张自然的生活照。':'');
              const result = await api('creation/jobs','POST',{...draft,prompt,schedule:useSchedule,operationId:pending.current.id});
              pending.current = null; edit('prompt',''); setTab('works');
              return '任务已受理 · ' + result.id.slice(0,8);
            });
          }},
          h('nav',{className:'cg-creative-nav','aria-label':'作品类型'},Object.entries(creativeKinds).map(([key,label]) =>
            h('button',{key,type:'button','aria-pressed':draft.kind===key,onClick:() => edit('kind',key)},label))),
          field('作品名（可选）',draft.title,title => edit('title',title),{maxLength:80}),
          draft.kind === 'song' && field('曲风（可选）',draft.style,style => edit('style',style),{maxLength:400}),
          draft.kind === 'image' && check('按当前日程生图',draft.schedule,value=>edit('schedule',value)),
          h('label',{className:'cg-field'},h('span',null,draft.kind === 'image' ? '画面要求'+(useSchedule?'（选填）':'') : '歌词'),
            h('textarea',{value:draft.prompt,maxLength:5000,required:!useSchedule,rows:6,placeholder:useSchedule?'留空则根据此刻的活动和人物基底画一张生活照。':'',onChange:event => edit('prompt',event.target.value)})),
          draft.kind === 'image' && h('p',{className:'cg-muted'},'主人在 QQ 私聊发图并要求生图时，优先使用固定人物基底和来图，完成后自动私发给主人。普通来图只临时参考。明确要求入柜或识别为标准服装三视图时才加入衣柜。'),
          window.__SOUL__ && check('完成后通过当前 QQ 连接私发给主人',draft.deliver,value=>edit('deliver',value)),
          h('p',{className:'cg-muted'},'提交会调用已配置的创作服务，可能产生费用。'),
          h('button',{type:'submit',className:'cg-primary',disabled:busy || (!useSchedule&&!draft.prompt.trim())},'提交创作')))),
        tab === 'works' && card('作品记录',
          settings?.works && h('p',{className:'cg-muted'},'存放位置 ',h('code',null,settings.works)),
          jobs.length ? h('ul',{className:'cg-creative-history'},jobs.map(job => h('li',{key:job.id},
            h('div',null,h('strong',null,job.title),h('p',{className:'cg-muted'},
              creativeKinds[job.kind]+' · '+stamp(job.createdAt)+' · '+originLabel(job.origin)+
              ' · '+(creativeStatus[job.status] ?? job.status)+(job.error ? ' · '+job.error : '')+
              (job.assetId ? ' · 已归档素材' : '')+(job.delivery?.error?' · '+job.delivery.error:''))),
            job.files.map(file => h('div',{className:'cg-row',key:file.index},
              String(file.mime).startsWith('image/') && h('a',{href:workURL(job,file),target:'_blank',rel:'noreferrer'},
                h(SafeImage,{className:'cg-creative-thumb',src:workURL(job,file),name:job.title})),
              h('button',{type:'button',disabled:busy,onClick:() => void run(() => download(job,file))},'下载 '+file.name),
              h('a',{href:workURL(job,file),target:'_blank',rel:'noreferrer'},'预览'),
              h('button',{type:'button',disabled:busy || !!job.deliveries[file.index] && job.deliveries[file.index].status !== 'failed',onClick:() => void run(async () => {
                const result = await api('creation/send','POST',{jobId:job.id,index:file.index});
                await loadJobs();
                if (result.status !== 'submitted') throw new Error(result.error ?? 'QQ 上传仍待核对');
                return 'QQ 文件上传已受理';
              })},job.deliveries[file.index] ? ({submitted:'QQ 已受理',failed:'重新发送',unknown:'发送待核对',sending:'发送中'}[job.deliveries[file.index].status]) : '私发给主人'))))))
            : h('p',{className:'cg-muted'},'暂无作品。')),
        active && tab === 'references' && h(CreativeReferences,{run}),
        active && tab === 'settings' && h(CreativeSettings,{run}));
    }
    const pressureLabels = {meeting:'拍摄/活动',commute:'赶路',work:'工作/直播',owner:'主人未交流',group:'当前群未交流'};
    const DEFAULT_SCHEDULE_PROMPT = [
      '你是鲸鲸的日程生成器。按她真实的生活、当前日期和外景/展会节奏，生成一份「默认日程」模板。',
      '只输出 JSON，不要解释，不要 Markdown。',
      '要求：',
      '1. 时段连续、不重叠，覆盖 00:00–24:00 或从合理起床到睡前；6–12 段。',
      '2. 活动要具体，能对应真实生活：起床、洗漱、吃饭、赶路、外景、逛展、拍场照、商演、盒饭、休息、回酒店等；不要写开会、通勤、上班这种通用模板，除非当天确实发生。',
      '3. detail 只写一句短细节（40 字内），不要写成小说；没有细节就留空。',
      '4. 日型名用中文，如「外景日」「逛展日」「宅家日」。',
      '5. 这是生成模板，不要编造今天已经发生的具体事件。',
    ].join('\n');
    function HistoryPage({active}) {
      const [data,setData] = useState(null);
      const [status,setStatus] = useState({kind:'',text:''});
      const [busy,setBusy] = useState(false);
      const [reloadKey,setReloadKey] = useState(0);
      useEffect(() => {
        if (!active) return;
        const controller = new AbortController();
        setBusy(true); setStatus({kind:'',text:''});
        api('state/history?hours=24', 'GET', undefined, controller.signal)
          .then(result => { if (!controller.signal.aborted) setData(result); })
          .catch(error => { if (!controller.signal.aborted) setStatus({kind:'error',text:error.message}); })
          .finally(() => { if (!controller.signal.aborted) setBusy(false); });
        return () => controller.abort();
      },[active,reloadKey]);
      const labels = {rest:'休息',wait:'等待',idle:'发呆','rest.short':'摸鱼小憩','meal.lunch':'午饭',
        'meal.dinner':'晚饭','meal.breakfast':'早餐','schedule.view':'看日程','memory.diary':'写日记',
        'plan.complete':'核对待办','plan.arrange':'安排计划','selfie.owner':'自拍给主人','selfie.group':'自拍给群',
        'talk.owner':'找主人','talk.group':'找群友','comfort.group':'找群友诉苦','sing.owner':'唱歌给主人','sing.group':'唱歌给群',
        'create.image':'画画','deferred.image':'定时画画','deferred.song':'定时唱歌'};
      const time = at => new Date(at).toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit',hour12:false});
      const signed = value => value === 0 ? '0' : (value > 0 ? '+' : '') + value;
      const valueCell = row => row.before && row.after
        ? row.before.mood + '→' + row.after.mood + '（' + signed(row.delta?.mood ?? 0) + '） / ' +
          row.before.energy + '→' + row.after.energy + '（' + signed(row.delta?.energy ?? 0) + '）'
        : '—';
      const historyRows = data ? (data.rows.length
        ? data.rows.map((row,index) => h('tr',{
          key:(row.turnId || row.at) + ':' + index,
          className:row.ok ? undefined : 'cg-history-error'
        },
          h('td',null,time(row.at)),
          h('td',null,labels[row.choice] ?? row.choice ?? '自动结算'),
          h('td',null,valueCell(row)),
          h('td',null,row.ok ? (row.outcome === 'checked' ? '已核对·无需改动' :
            row.outcome === 'completed' ? '完成' :
            row.outcome === 'sent' ? '已发送' :
            row.outcome === 'accepted' ? '已受理' :
            row.outcome === 'pending' ? '进行中' : '已选择') :
            '报错：' + (row.error || row.outcome))))
        : h('tr',null,h('td',{colSpan:4,className:'cg-muted'},'最近 24 小时还没有回合记录。'))) : null;
      const historyTable = data ? h('div',{className:'cg-history-scroll'},
        h('table',{className:'cg-history-table'},
          h('thead',null,h('tr',null,['时间','行动','心情 / 精力（前→后）','结果 / 报错']
            .map(text => h('th',{key:text,scope:'col'},text)))),
          h('tbody',null,historyRows))) : null;
      return h('div',null,
        h('div',{className:'cg-toolbar'},h(Status,{status}),
          h('button',{type:'button',disabled:busy,onClick:() => setReloadKey(value => value + 1)},
            busy ? '读取中…' : '刷新')),
        data ? h('div',null,
          card('当前快照',h('dl',{className:'cg-metrics'},
            info('心情',data.snapshot.mood + '/100'),info('精力',data.snapshot.energy + '/100'),
            info('修正偏移',data.snapshot.correction
              ? signed(data.snapshot.correction.mood) + ' / ' + signed(data.snapshot.correction.energy) : '无'),
            info('范围',stamp(Date.parse(data.from)) + ' — ' + stamp(Date.parse(data.to))))),
          card('最近 24 小时 · 每回合一条',
            h('p',{className:'cg-muted'},'只记行动、数值变化和报错，不保存她的回话正文。'),
            historyTable))
          : busy ? h('p',{role:'status'},'正在读取历史…') : null);
    }

    // ── 数值调测：总速率 + 当日明细 + 本月总览（原「数值」页已并入本页）──
    const balancePoint = value => Math.round(Number(value ?? 0) * 10) / 10;
    const signedPoint = value => {
      const point = balancePoint(value);
      return (point > 0 ? '+' : point < 0 ? '−' : '±') + balancePoint(Math.abs(point));
    };
    const signTone = value => value > 0 ? 'cg-good' : value < 0 ? 'cg-bad' : 'cg-flat';
    const kindTone = kind => kind === '好的' ? 'cg-good' : kind === '坏的' ? 'cg-bad' : 'cg-flat';
    // 旧进程没有新接口时给一句能看懂的提示，而不是“服务未挂载”。
    const readHint = error => /未挂载|找不到设置页/u.test(error.message)
      ? '只读接口未加载：当前 DSH 进程里的魂核还是旧版本，重新加载插件后可用。' : error.message;
    function SlotList({items}) {
      if (!items?.length) return h('p',{className:'cg-muted'},'当天没有日程时段。');
      return h('ul',{className:'cg-balance-list'},items.map(row => h('li',{key:row.start+row.end+row.activity},
        h('time',null,row.start+'–'+row.end),
        h('span',{className:'cg-balance-activity'},row.activity,
          row.detail ? h('small',{className:'cg-muted'},row.detail) : null),
        h('span',{className:'cg-delta '+signTone(row.mood)},'心情 '+signedPoint(row.mood)),
        h('span',{className:'cg-delta '+signTone(row.energy)},'精力 '+signedPoint(row.energy)))));
    }
    function StoryList({stories}) {
      if (!stories?.length) return h('p',{className:'cg-muted'},'当天没有随机事件。');
      return h('ul',{className:'cg-balance-list'},stories.map(row => h('li',{key:row.id},
        h('time',null,row.time),
        h('span',{className:'cg-kind-tag '+kindTone(row.kind)},row.kind+' · '+row.tag),
        h('span',{className:'cg-balance-text'},row.text),
        h('span',{className:'cg-delta '+signTone(row.delta.mood)},'心情 '+signedPoint(row.delta.mood)),
        h('span',{className:'cg-delta '+signTone(row.delta.energy)},'精力 '+signedPoint(row.delta.energy)),
        // 历史小数：只标注，不改值。新建/保存时要求整数点。
        row.legacyDecimal ? h('small',{className:'cg-note cg-muted'},'小数（历史）') : null,
        row.applied.mood !== row.delta.mood || row.applied.energy !== row.delta.energy
          ? h('small',{className:'cg-muted'},'结算 '+signedPoint(row.applied.mood)+' / '+signedPoint(row.applied.energy))
          : null)));
    }
    function DayEventList({events}) {
      return h('ul',{className:'cg-balance-list'},events.map(row => h('li',{key:row.id},
        h('time',null,row.start+'–'+row.end),
        h('span',{className:'cg-balance-activity'},row.title),
        h('span',{className:'cg-delta '+signTone(row.delta.mood)},'心情 '+signedPoint(row.delta.mood)),
        h('span',{className:'cg-delta '+signTone(row.delta.energy)},'精力 '+signedPoint(row.delta.energy)),
        row.legacyDecimal ? h('small',{className:'cg-note cg-muted'},'小数（历史）') : null)));
    }
    function DayDetail({summary}) {
      if (!summary) return h('p',{className:'cg-muted'},'正在加载当天明细…');
      const {totals} = summary;
      return h('div',{className:'cg-balance-day'},
        h('p',{className:'cg-muted'},summary.date+' · '+(summary.dayType || '默认日程')+
          (summary.planned ? ' · 已单独排期' : ' · 按默认日程（未单独排期）')+
          (summary.affect ? ' · 日型偏移 心情 '+signedPoint(summary.affect.mood ?? 0)+
            ' / 精力 '+signedPoint(summary.affect.energy ?? 0) : '')),
        h('h3',null,'日程时段与固有衰减'),
        h('p',{className:'cg-muted'},'每段是段首→段末的净变化（含前段在本段内的继续衰减），整段相加即当日结束时的固有累计。单位是 0–100 整数点。'),
        h(SlotList,{items:summary.items}),
        h('h3',null,'随机事件（stories）'),
        summary.storiesEnabled === false && summary.stories.length
          ? h('p',{className:'cg-note cg-muted'},'故事开关（stories.enabled）未开启：这些事件目前不计入实机心情/精力，仅用于校对事件净额。')
          : null,
        h(StoryList,{stories:summary.stories}),
        summary.events.length ? h('div',null,h('h3',null,'日程事件（events）'),h(DayEventList,{events:summary.events})) : null,
        h('dl',{className:'cg-metrics cg-balance-totals'},
          info('固有衰减合计','心情 '+signedPoint(totals.inherent.mood)+' / 精力 '+signedPoint(totals.inherent.energy)),
          info('事件合计','心情 '+signedPoint(totals.events.mood)+' / 精力 '+signedPoint(totals.events.energy)),
          info('当日净额','心情 '+signedPoint(totals.net.mood)+' / 精力 '+signedPoint(totals.net.energy))));
    }
    function PressurePage({active}) {
      const [mode,setMode] = useState('overview');
      const [selected,select] = useState('meeting');
      const [draft,setDraft] = useState(null);
      const [live,setLive] = useState(null);
      const [observation,setObservation] = useState('unknown');
      const [contacts,setContacts] = useState({});
      const [sample,setSample] = useState({mood:62,energy:75,minutes:240,activityMinutes:120,activity:'free',ownerAgo:360,groupAgo:180,online:true});
      const [trial,setTrial] = useState(null);
      const [status,setStatus] = useState({kind:'',text:''});
      const [busy,setBusy] = useState(false);
      const [day,setDay] = useState(null);
      const [dayNote,setDayNote] = useState('');
      const [month,setMonth] = useState(null);
      const [monthKey,setMonthKey] = useState('');
      const [monthNote,setMonthNote] = useState('');
      const [expanded,setExpanded] = useState('');
      const [details,setDetails] = useState({});
      const [detailNote,setDetailNote] = useState('');
      const [stateView,setStateView] = useState(null);
      const [stateTarget,setStateTarget] = useState({mood:'',energy:'',note:''});
      const [stateStatus,setStateStatus] = useState({kind:'',text:''});
      const [stateBusy,setStateBusy] = useState(false);
      const [schedulePrompt,setSchedulePrompt] = useState(() => {
        try { return localStorage.getItem('cg-schedule-prompt') || DEFAULT_SCHEDULE_PROMPT; }
        catch { return DEFAULT_SCHEDULE_PROMPT; }
      });
      const [wizardStatus,setScheduleStatus] = useState({kind:'',text:''});
      const [scheduleBusy,setScheduleBusy] = useState(false);
      const [wizard,setWizard] = useState(null);
      const [wizardBusy,setWizardBusy] = useState(false);
      const stateLoaded = useRef(false);
      const probe = useSettings('probe');
      const lock = useRef(false);
      const multiplierTimer = useRef(null);
      const multiplierLatest = useRef(probe);
      const detailRequest = useRef(null);
      const visited = useRef(false);
      multiplierLatest.current = probe;
      const multipliers = probe.draft?.multipliers ?? {gain:1,loss:1};
      useEffect(() => () => { clearTimeout(multiplierTimer.current); detailRequest.current?.abort(); },[]);
      async function load(signal,keepDraft = false) {
        const {live,observation,contacts,...settings} = await api('pressure/settings','GET',undefined,signal);
        if (signal?.aborted) return;
        if (!keepDraft) {setDraft(settings);setTrial(null);}
        setLive(live);setObservation(observation);setContacts(contacts);
      }
      async function loadState(signal) {
        try {
          const data = await api('state','GET',undefined,signal);
          if (signal?.aborted) return;
          setStateView(data);
          if (!stateLoaded.current) {
            stateLoaded.current = true;
            setStateTarget({mood:data.snapshot.mood,energy:data.snapshot.energy,note:''});
          }
        } catch (error) {
          if (!signal?.aborted) setStateStatus({kind:'error',text:error.message});
        }
      }
      async function regenerateSchedule() {
        if (scheduleBusy) return;
        setScheduleBusy(true); setScheduleStatus({kind:'',text:''});
        try {
          try { localStorage.setItem('cg-schedule-prompt', schedulePrompt); } catch { /* ignore */ }
          const result = await api('schedule/generate','POST',{prompt:schedulePrompt});
          setScheduleStatus({kind:'success',text:'默认日程已重新生成并保存（revision '+result.revision+'）'});
          await loadDay();
          await load(undefined,true);
        } catch (error) {
          setScheduleStatus({kind:'error',text:error.message});
        } finally { setScheduleBusy(false); }
      }
      useEffect(() => {
        if (!active) return;
        const controller = new AbortController();
        api('schedule/wizard','GET',undefined,controller.signal)
          .then(result => { if (!controller.signal.aborted) setWizard(result); })
          .catch(error => { if (!controller.signal.aborted) setScheduleStatus({kind:'error',text:error.message}); });
        return () => controller.abort();
      },[active]);
      async function wizardAction(action, extra = {}) {
        if (wizardBusy) return;
        setWizardBusy(true); setScheduleStatus({kind:'',text:''});
        try {
          const result = await api('schedule/wizard','POST',{action, prompts:wizard?.prompts, ...extra});
          setWizard(result);
          if (action === 'commit') {
            setScheduleStatus({kind:'success',text:'日程已写盘（revision '+(result.committedRevision ?? '?')+'）'});
            await loadDay(); await load(undefined,true);
          } else if (action === 'validate') {
            setScheduleStatus({kind:'success',text:'校验通过，可以提交'});
          } else if (action === 'generate') {
            setScheduleStatus({kind:'success',text:'已生成，先审阅再保存'});
          } else {
            setScheduleStatus({kind:'success',text:'已保存，进入下一块'});
          }
        } catch (error) { setScheduleStatus({kind:'error',text:error.message}); }
        finally { setWizardBusy(false); }
      }
      async function applyState(mode) {
        setStateBusy(true); setStateStatus({kind:'',text:''});
        try {
          const body = mode === 'clear' ? {clear:true}
            : {mode:'absolute',mood:Number(stateTarget.mood),energy:Number(stateTarget.energy),note:stateTarget.note};
          const data = await api('state', mode === 'clear' ? 'DELETE' : 'PUT', mode === 'clear' ? undefined : body);
          setStateView(data);
          setStateTarget({mood:data.snapshot.mood,energy:data.snapshot.energy,note:''});
          setStateStatus({kind:'success',text:'已应用：心情 '+data.snapshot.mood+' / 精力 '+data.snapshot.energy});
          await load(undefined,true);
        } catch (error) { setStateStatus({kind:'error',text:error.message}); }
        finally { setStateBusy(false); }
      }
      useEffect(() => {
        if (!active) return;
        const controller = new AbortController();
        void load(controller.signal,!!draft).catch(error => {
          if (!controller.signal.aborted) setStatus({kind:'error',text:error.message});
        });
        void loadState(controller.signal);
        return () => controller.abort();
      },[active]);
      // 回到本页时重取一次 probe：探针页可能刚保存过，避免乘数保存撞到旧版本。
      useEffect(() => {
        if (!active) {visited.current = false;return;}
        if (visited.current) return;
        visited.current = true;
        if (probe.data) void probe.reload();
      },[active]);
      async function loadDay(signal) {
        try {
          const summary = await api('life/day','GET',undefined,signal);
          if (signal?.aborted) return;
          setDay(summary); setDayNote('');
        } catch (error) { if (!signal?.aborted) setDayNote(readHint(error)); }
      }
      async function loadMonth(signal) {
        try {
          const data = await api('life/month'+(monthKey ? '?month='+encodeURIComponent(monthKey) : ''),
            'GET',undefined,signal);
          if (signal?.aborted) return;
          setMonth(data); setMonthNote('');
        } catch (error) { if (!signal?.aborted) setMonthNote(readHint(error)); }
      }
      // 只读拉取：当日明细与本月总览；乘数保存后 probe 版本变化，会重取一次。
      useEffect(() => {
        if (!active || mode !== 'overview') return;
        const controller = new AbortController();
        void loadDay(controller.signal);
        void loadMonth(controller.signal);
        return () => controller.abort();
      },[active,mode,monthKey,probe.data?.revision]);
      async function run(action) {
        if (lock.current) return;
        lock.current = true; setBusy(true); setStatus({kind:'',text:''});
        try {
          const msg = await action();
          if (msg) setStatus({kind:'success',text:msg});
        } catch (error) { setStatus({kind:'error',text:error.message}); }
        finally { lock.current = false; setBusy(false); }
      }
      const change = (section,key,value) => {
        setDraft(old => ({...old,[section]:{...old[section],[key]:value}}));setTrial(null);
      };
      const changeRule = (key,value) => {
        setDraft(old => ({...old,rules:{...old.rules,[selected]:{...old.rules[selected],[key]:value}}}));setTrial(null);
      };
      const measure = (key,value) => {setSample(old => ({...old,[key]:value}));setTrial(null);};
      const save = () => run(async () => {
        setDraft(await api('pressure/settings','PUT',draft));
        setTrial(null);
        await load(undefined,true);
        return '已应用到实机';
      });
      // 总速率仍走现有 probe 设置：拖动结束 300ms 后自动保存，结算时从配置读最新值。
      const changeMultiplier = (key,value) => {
        const next = {...multipliers,[key]:value};
        probe.set('multipliers',next);
        clearTimeout(multiplierTimer.current);
        multiplierTimer.current = setTimeout(() => {
          const current = multiplierLatest.current;
          if (!current.data?.bound || !current.draft) return;
          void current.saveValues({...current.data.values,multipliers:next});
        },300);
      };
      function shiftMonth(delta) {
        const base = month?.month ?? new Date().toISOString().slice(0,7);
        const date = new Date(Date.parse(base+'-01T00:00:00Z'));
        date.setUTCMonth(date.getUTCMonth()+delta);
        setMonthKey(date.toISOString().slice(0,7));
        setExpanded(''); setDetailNote('');
      }
      async function toggleDay(date) {
        if (expanded === date) {setExpanded('');return;}
        setExpanded(date); setDetailNote('');
        if (details[date]) return;
        detailRequest.current?.abort();
        const controller = new AbortController();
        detailRequest.current = controller;
        try {
          const summary = await api('life/day?date='+encodeURIComponent(date),'GET',undefined,controller.signal);
          if (controller.signal.aborted) return;
          setDetails(old => ({...old,[date]:summary}));
        } catch (error) { if (!controller.signal.aborted) setDetailNote(readHint(error)); }
      }
      const modes = {overview:'日程与数值',rules:'扣分规则',trial:'试算对照',settings:'压力与连接'};
      const stateCard = card('心情 / 精力（实机，state-core 快照）',
        stateView
          ? h('dl',{className:'cg-metrics'},
            info('当前心情',stateView.snapshot.mood+'/100'),
            info('当前精力',stateView.snapshot.energy+'/100'),
            info('修正偏移',stateView.correction
              ? '心情 '+signedPoint(stateView.correction.mood)+' / 精力 '+signedPoint(stateView.correction.energy)
              : '无'),
            info('修正备注',stateView.correction?.note || '—'),
            info('修正前装配值',stateView.raw.mood+' / '+stateView.raw.energy),
            info('来源拆分',stateView.snapshot.drivers.map(row =>
              (row.layer === 'correction' ? '手动修正' : row.layer) + ' ' +
              signedPoint(row.mood) + '/' + signedPoint(row.energy)).join('；')),
            info('快照时间',stamp(Date.parse(stateView.snapshot.at))))
          : h('p',{className:'cg-muted'},'正在读取 state-core 快照…'),
        stateStatus.text ? h(Status,{status:stateStatus}) : null,
        fields(
          number('校正为心情',stateTarget.mood,value => setStateTarget(old => ({...old,mood:value})),0,100,1),
          number('校正为精力',stateTarget.energy,value => setStateTarget(old => ({...old,energy:value})),0,100,1),
          field('备注',stateTarget.note,value => setStateTarget(old => ({...old,note:value})),{maxLength:200})),
        h('div',{className:'cg-toolbar'},
          h('button',{type:'button',disabled:stateBusy,onClick:() => void applyState('clear')},'清除修正'),
          h('button',{type:'button',className:'cg-primary',disabled:stateBusy,
            onClick:() => void applyState('absolute')},stateBusy ? '处理中…' : '应用为当前值')),
        h('p',{className:'cg-muted'},'写入 state/state-correction.json；下一次快照、探针块、面板“当前值”都读同一份 state-core 快照。这是当前值校正，不是游戏目标；日程/反馈会继续把数值拉走。'));
      const scheduleItems = day?.items ?? [];
      const scheduleTable = h('div',{className:'cg-balance-scroll'},h('table',{className:'cg-balance-table'},
        h('thead',null,h('tr',null,['时间','活动','详情','心情','精力'].map(label =>
          h('th',{key:label,scope:'col'},label)))),
        h('tbody',null,scheduleItems.length
          ? scheduleItems.map((row,index) => h('tr',{key:index},
            h('td',null,row.start+'–'+row.end),
            h('td',null,row.activity),
            h('td',null,row.detail || '—'),
            h('td',{className:signTone(row.mood)},signedPoint(row.mood)),
            h('td',{className:signTone(row.energy)},signedPoint(row.energy))))
          : h('tr',null,h('td',{colSpan:5,className:'cg-muted'},'当天没有日程时段。')))));
      const wizardPrompt = (key,label) => h('label',{className:'cg-field'},
        h('span',null,label),
        h('textarea',{value:wizard?.prompts?.[key] ?? '',rows:4,spellCheck:false,
          onChange:event => setWizard(old => old ? {...old,prompts:{...old.prompts,[key]:event.target.value}} : old)}));
      const wizardStage = wizard?.stage ?? 'window';
      const can = stage => wizardStage === stage;
      const wizardButton = (label, action, extra = {}, disabled = false) => h('button',{
        type:'button', className: action === 'commit' ? 'cg-primary' : undefined,
        disabled: wizardBusy || disabled,
        onClick:() => void wizardAction(action,{...extra,prompts:wizard?.prompts})
      }, wizardBusy ? '处理中…' : label);
      const typesTable = wizard?.types?.length
        ? h('div',{className:'cg-balance-scroll'},h('table',{className:'cg-balance-table'},
          h('thead',null,h('tr',null,['日期','日型','心情偏移','精力偏移'].map(label =>
            h('th',{key:label,scope:'col'},label)))),
          h('tbody',null,wizard.types.map(row => h('tr',{key:row.date},
            h('td',null,row.date),h('td',null,row.type || '—'),
            h('td',null,row.affect ? signedPoint(row.affect.mood ?? 0) : '—'),
            h('td',null,row.affect ? signedPoint(row.affect.energy ?? 0) : '—'))))))
        : null;
      const itemTable = wizard?.items?.length
        ? h('div',{className:'cg-balance-scroll'},h('table',{className:'cg-balance-table'},
          h('thead',null,h('tr',null,['日期','日型','时段数'].map(label =>
            h('th',{key:label,scope:'col'},label)))),
          h('tbody',null,wizard.items.map(row => h('tr',{key:row.date},
            h('td',null,row.date),h('td',null,row.type || '—'),h('td',null,row.count))))))
        : null;
      const storyTable = wizard?.stories?.length
        ? h('div',{className:'cg-balance-scroll'},h('table',{className:'cg-balance-table'},
          h('thead',null,h('tr',null,['日期','日型','故事数'].map(label =>
            h('th',{key:label,scope:'col'},label)))),
          h('tbody',null,wizard.stories.map(row => h('tr',{key:row.date},
            h('td',null,row.date),h('td',null,row.type || '—'),h('td',null,row.count))))))
        : null;
      const validationList = wizard?.validation?.checks?.length
        ? h('ul',{className:'cg-wizard-checks'},wizard.validation.checks.map((line,index) =>
          h('li',{key:index,className:line.startsWith('FAIL') ? 'cg-error' : undefined},line)))
        : null;
      const wizardBody = wizard ? h('div',null,
        h('div',{className:'cg-toolbar'},
          h('span',{className:'cg-muted'},'窗口 '+wizard.start+' 起 '+wizard.days+' 天 · 保留今天 '+wizard.preserve),
          h('button',{type:'button',disabled:wizardBusy,onClick:() => void wizardAction('reset')},'重置本向导')),
        h('section',{className:'cg-wizard-block '+(can('window') ? 'cg-wizard-active' : '')},
          h('h3',null,'1. 窗口'), wizardPrompt('window','窗口提示词'),
          h('p',{className:'cg-muted'},'保留日算窗口外：今天不改，从 '+wizard.start+' 起排 '+wizard.days+' 天。'),
          wizardButton('保存窗口，进入日型','save',{},!can('window'))),
        h('section',{className:'cg-wizard-block '+(can('types') ? 'cg-wizard-active' : '')},
          h('h3',null,'2. 日型'), wizardPrompt('types','日型提示词'),
          h('div',{className:'cg-toolbar'},
            wizardButton('生成 31 天日型','generate',{force:true},!['types','items','stories'].includes(wizardStage)),
            wizardButton('保存日型，进入时段','save',{},!can('types') || !wizard.types?.length)),
          typesTable),
        h('section',{className:'cg-wizard-block '+(can('items') ? 'cg-wizard-active' : '')},
          h('h3',null,'3. 时段'), wizardPrompt('items','时段提示词'),
          h('div',{className:'cg-toolbar'},
            wizardButton('生成时段','generate',{force:true},!['types','items','stories'].includes(wizardStage)),
            wizardButton('保存时段，进入故事','save',{},!can('items') || !wizard.items?.length)),
          itemTable),
        h('section',{className:'cg-wizard-block '+(can('stories') ? 'cg-wizard-active' : '')},
          h('h3',null,'4. 故事'), wizardPrompt('stories','故事提示词'),
          h('div',{className:'cg-toolbar'},
            wizardButton('生成故事','generate',{force:true},!['types','items','stories'].includes(wizardStage)),
            wizardButton('保存故事，进入校验','save',{},!can('stories') || !wizard.stories?.length)),
          storyTable),
        h('section',{className:'cg-wizard-block '+(can('validate') ? 'cg-wizard-active' : '')},
          h('h3',null,'5. 校验与写盘'), wizardPrompt('validate','校验提示词'),
          h('div',{className:'cg-toolbar'},
            wizardButton('跑三道校验','validate',{},!['validate','done'].includes(wizardStage)),
            wizardButton('提交写盘','commit',{},wizardStage !== 'validate' || !wizard.validation?.pass)),
          validationList,
          wizard.validation && h('p',{className:wizard.validation.pass ? 'cg-good' : 'cg-error'},
            wizard.validation.pass ? '校验通过' : '校验未通过，不能提交')))
        : h('p',{className:'cg-muted'},'正在读取生成向导…');
      const wizardCard = card('分阶段生成日程',
        h('p',{className:'cg-muted'},'按顺序逐块生成、审阅、保存；前一块保存后才能进入下一块。写盘只替换 dates，不动 defaultDay / timeZone / revisions，提交前会备份。'),
        wizardBody,
        wizardStatus.text ? h(Status,{status:wizardStatus}) : null);
      const scheduleCard = h('div',null,
        window.__SOUL__ ? null : wizardCard,
        card('当前日程预览（只读）',
          h('div',{className:'cg-toolbar'},h('button',{type:'button',onClick:() => void loadDay()},'刷新预览')),
          dayNote ? h('p',{className:'cg-note cg-error',role:'alert'},dayNote) : null,
          h('p',{className:'cg-muted'},'当前预览：'+(day?.date ?? '今天')+
            (day?.dayType ? ' · '+day.dayType : '')+' · '+(day?.planned ? '日期覆盖' : '默认日程')),
          scheduleTable));
      const balance = h('div',null,
        scheduleCard,
        stateCard,
        card('总速率（乘法，控制所有固有层）',
          probe.data
            ? fields(slider('收益',multipliers.gain,value => changeMultiplier('gain',value),probe.busy),
              slider('损失',multipliers.loss,value => changeMultiplier('loss',value),probe.busy))
            : h('p',{className:'cg-muted'},'正在加载总速率…'),
          h('p',{className:'cg-muted'},'只影响加/扣分强度，不改变事件本身。收益只作用于正向 delta，损失只作用于负向 delta，0 不缩放。拖动后自动保存，结算时读取当前配置。'),
          probe.status.text && h('p',{className:'cg-note cg-'+(probe.status.kind === 'error' ? 'error' : 'success')},probe.status.text),
          probe.data && !probe.data.bound && h('p',{className:'cg-muted'},'绑定测试会话后可保存乘数。')),
        card('今日计划与事件明细（按日期）',
          h('div',{className:'cg-balance-head'},
            h('strong',null,day?.date ?? live?.date ?? '今天'),
            h('button',{type:'button',disabled:busy,onClick:() => void loadDay()},'刷新当天')),
          dayNote ? h('p',{className:'cg-note cg-error',role:'alert'},dayNote) : null,
          h(DayDetail,{summary:day})),
        card('本月事件总览',
          h('div',{className:'cg-balance-head'},
            h('button',{type:'button',onClick:() => shiftMonth(-1),'aria-label':'上个月'},'‹'),
            h('strong',null,month?.month ?? (monthKey || '本月')),
            h('button',{type:'button',onClick:() => shiftMonth(1),'aria-label':'下个月'},'›'),
            h('span',{className:'cg-muted'},month ? '本月 '+month.daysInMonth+' 天，已排期 '+month.days.length+' 天' : '')),
          monthNote ? h('p',{className:'cg-note cg-error',role:'alert'},monthNote) : null,
          month && h('div',null,
            h('div',{className:'cg-balance-month-total'},
              h('span',{className:'cg-balance-pill '+(month.within.mood ? 'cg-ok' : 'cg-warn')},
                '本月心情合计 '+signedPoint(month.totals.events.mood)+' 点 · '+
                (month.within.mood ? '在 ±'+month.limits.mood+' 内' : '超出 ±'+month.limits.mood)),
              h('span',{className:'cg-balance-pill '+(month.within.energy ? 'cg-ok' : 'cg-warn')},
                '本月精力合计 '+signedPoint(month.totals.events.energy)+' 点 · '+
                (month.within.energy ? '在 ±'+month.limits.energy+' 内' : '超出 ±'+month.limits.energy)),
              h('span',{className:'cg-muted'},'日程固有合计 心情 '+signedPoint(month.totals.inherent.mood)+
                ' / 精力 '+signedPoint(month.totals.inherent.energy)+'（不计入 ±20 判定）')),
            h('p',{className:'cg-muted'},'事件数 = 故事（stories）+ 日程事件（events）；日程时段（items，含 detail）单独一列，不混进事件数。净额含时段固有衰减，累计为当月逐日累加；顶部 ±20 判定只计故事与日程事件。小数只会出现在历史数据里（新建要求整数点）。点日期展开当天明细。'),
            month.storiesEnabled === false && month.days.some(row => row.storyCount)
              ? h('p',{className:'cg-note cg-muted'},'故事开关（stories.enabled）未开启：本月事件净额目前不计入实机，只用于校对。')
              : null,
            month.days.length
              ? h('div',{className:'cg-balance-scroll'},h('table',{className:'cg-balance-table'},
                h('thead',null,h('tr',null,['日期','日型','事件数','时段','心情净额','精力净额','累计'].map(label =>
                  h('th',{key:label,scope:'col'},label)))),
                h('tbody',null,month.days.flatMap(item => [
                  h('tr',{key:item.date,className:item.date === day?.date ? 'cg-today' : undefined},
                    h('th',{scope:'row'},h('button',{type:'button','aria-expanded':expanded === item.date,
                      onClick:() => void toggleDay(item.date)},item.date.slice(5)+(expanded === item.date ? ' ▾' : ' ▸'))),
                    h('td',null,item.dayType || '—'),
                    h('td',null,
                      item.totalEventCount ?? (item.storyCount+item.eventCount),
                      item.storyCount+item.eventCount
                        ? h('small',{className:'cg-muted'},'（故事 '+item.storyCount+
                          '·日程事件 '+item.eventCount+'）') : null,
                      item.decimalCount ? h('small',{className:'cg-note cg-muted'},'小数（历史）'+item.decimalCount+' 条') : null),
                    h('td',null,item.itemCount,h('small',{className:'cg-muted'},'（items）')),
                    h('td',{className:signTone((item.net ?? item.events).mood)},signedPoint((item.net ?? item.events).mood)),
                    h('td',{className:signTone((item.net ?? item.events).energy)},signedPoint((item.net ?? item.events).energy)),
                    h('td',null,signedPoint((item.cumulativeNet ?? item.cumulative).mood)+' / '+
                      signedPoint((item.cumulativeNet ?? item.cumulative).energy))),
                  expanded === item.date && h('tr',{key:item.date+'-detail',className:'cg-balance-detail'},
                    h('td',{colSpan:7},
                      detailNote ? h('p',{className:'cg-note cg-error',role:'alert'},detailNote) : null,
                      h(DayDetail,{summary:details[item.date]}))),
                ].filter(Boolean)))))
              : h('p',{className:'cg-muted'},'这个月没有排期数据。'),
            month.missing.length
              ? h('p',{className:'cg-muted'},'未排期 '+month.missing.length+' 天：'+
                month.missing.slice(0,5).map(date => date.slice(5)).join('、')+
                (month.missing.length > 5 ? ' 等' : '')+'（按默认日程，无事件）')
              : null)));
      if (!draft) return h('div',{className:'cg-creative'},h(Status,{status}),
        h('p',{className:'cg-muted'},'压力调测设置未加载；下面先显示只读的速率与日程。'),
        h('div',{className:'cg-row'},h('button',{type:'button',onClick:() => void run(() => load()),disabled:busy},'加载压力调测设置')),
        balance);
      const row = draft.rules[selected];
      const sampleField = (label,k,min,max,step=1) => number(label,sample[k],v => measure(k,v),min,max,step);
      const ruleField = (label,k,min,max,step=1) => number(label,row[k],v => changeRule(k,v),min,max,step);
      function compare() {
        if (!trial) return null;
        const {currentLimits,draftLimits,current,draft} = trial;
        const lowest = (side,k) => Math.min(...side.map(point => point[k]));
        const minutesBelow = (side,k,limits) => side.slice(0,-1).reduce((sum,point,i) =>
          sum+(point[k] < limits[k][0] ? side[i+1].elapsed-point.elapsed : 0),0);
        const label = (side,k,limits) => lowest(side,k)+' / 低于下限约 '+minutesBelow(side,k,limits)+' 分钟';
        const points = (row,k,limits) => h('td',{className:row[k]<limits[k][0] ? 'cg-pressure-low' : undefined},row[k]);
        return h('div',null,
          h('dl',{className:'cg-metrics'},
            info('草稿最低心情',label(draft,'mood',draftLimits)),info('草稿最低精力',label(draft,'energy',draftLimits)),
            info('实机参数最低心情',label(current,'mood',currentLimits)),info('实机参数最低精力',label(current,'energy',currentLimits))),
          h('div',{className:'cg-pressure-scroll',tabIndex:0},h('table',{className:'cg-pressure-table'},
            h('thead',null,h('tr',null,['分钟','当前规则心情','草稿心情','当前规则精力','草稿精力','草稿单项压力（心情／精力）']
              .map(text => h('th',{key:text,scope:'col'},text)))),
            h('tbody',null,draft.map((point,i) => h('tr',{key:point.elapsed},
              h('th',{scope:'row'},point.elapsed),points(current[i],'mood',currentLimits),points(point,'mood',draftLimits),
              points(current[i],'energy',currentLimits),points(point,'energy',draftLimits),
              h('td',null,point.lines.filter(line => line.mood || line.energy)
                .map(line => line.label+' '+line.mood.toFixed(1)+'／'+line.energy.toFixed(1)).join('、') || '—')))))));
      }
      return h('div',{className:'cg-creative'},
        h('nav',{className:'cg-creative-nav','aria-label':'数值调测'},Object.entries(modes).map(([id,label]) =>
          h('button',{type:'button',key:id,'aria-pressed':mode===id,disabled:busy,onClick:() => setMode(id)},label))),
        h(Status,{status}),
        live && card('实机状态',h('dl',{className:'cg-metrics'},
          info('当前时间',live.time),info('今天是什么日',live.dayType || '—'),
          info('当前日程',live.current || '自由活动'),
          info('下一项日程',live.next || '—'),
          info('剩余时间',live.remaining+' 分钟'),
          info('实际心情 / 精力',live.mood+' / '+live.energy),
          info('当前周期压力',(live.pressure?.mood ?? 0).toFixed(1)+' / '+(live.pressure?.energy ?? 0).toFixed(1)),
          live.offsets && info('反馈增量','心情 '+signedPoint(live.offsets.mood)+' / 精力 '+signedPoint(live.offsets.energy))),
          live.pressure?.lines.some(row => row.mood || row.energy) &&
            h('p',{className:'cg-muted'},live.pressure.lines.filter(row => row.mood || row.energy)
              .map(row => row.label+' '+row.mood.toFixed(1)+'／'+row.energy.toFixed(1)).join('、')),
          h('p',{className:'cg-muted'},'角色时区 '+live.zone+' · 数据日期 '+(live.date ?? '—')),
          h('button',{type:'button',disabled:busy,onClick:() => void run(() => load(undefined,true))},'刷新状态')),
        mode === 'overview' && balance,
        mode === 'rules' && card('按项目调整',
          h('label',{className:'cg-field'},h('span',null,'项目'),h('select',{value:selected,onChange:e => select(e.target.value)},
            Object.entries(pressureLabels).map(([id,label]) => h('option',{key:id,value:id},label)))),
          check('启用 '+pressureLabels[selected],row.enabled,value => changeRule('enabled',value)),
          fields(ruleField('首扣等待（分钟）','delay',0,2880),ruleField('扣分间隔（分钟）','every',1,1440),
            ruleField('每次扣心情','mood',0,20,0.5),ruleField('每次扣精力','energy',0,20,0.5),
            ruleField('单项心情压力上限','moodCap',0,60,0.5),ruleField('单项精力压力上限','energyCap',0,60,0.5),
            !['owner','group'].includes(selected) && field('活动关键词（用顿号分隔）',row.keywords,
              value => changeRule('keywords',value),{maxLength:200})),
          h('p',{className:'cg-muted'},'同一日程段按拍摄/活动、赶路、工作/直播的顺序匹配一项。先试算，保存后才影响实机。')),
        mode === 'trial' && card('用同一场景比较',
          fields(sampleField('初始心情','mood',0,100),sampleField('初始精力','energy',0,100),
            sampleField('试算时长（分钟）','minutes',15,720),sampleField('活动持续（分钟）','activityMinutes',0,720),
            sampleField('主人多久没交流（分钟）','ownerAgo',0,2880),
            sampleField('群内多久没交流（分钟）','groupAgo',0,2880),
            h('label',{className:'cg-field'},h('span',null,'模拟日程'),h('select',{value:sample.activity,onChange:e => measure('activity',e.target.value)},
              Object.entries({work:'工作/直播',meeting:'拍摄/活动',commute:'赶路',free:'自由时间'})
                .map(([key,name]) => h('option',{key,value:key},name))))),
          check('模拟 QQ 接收链路正常',sample.online,value => measure('online',value)),
          h('button',{type:'button',disabled:busy,onClick:() => void run(async () => {
            setTrial(await api('pressure/preview','POST',{settings:draft,sample}));
          })},'计算对照'),compare()),
        mode === 'settings' && card('压力参数',fields(...['mood','energy'].flatMap(key => {
          const label = key === 'mood' ? '心情' : '精力';
          return [
            number(label+'周期压力总上限',draft.limits[key+'Cap'],v => change('limits',key+'Cap',v),0,80,0.5),
          ];
        }),number('停止累积后的恢复半衰期（分钟）',draft.limits.recovery,v => change('limits','recovery',v),15,480)),
          h('p',{className:'cg-muted'},'心情/精力的目标由游戏规则决定（长期维持高位），这里不再设置目标值；只调整压力参数和连接。'),
          h('details',null,h('summary',null,'桥接接收状态'),
            h('p',{className:'cg-muted'},observation==='online' ? '接收状态已确认' : '接收状态未知，暂停新的未交流扣分'),
            h('dl',{className:'cg-metrics'},...['owner','group'].map(key => info(
              key==='owner' ? '上次收到主人来信' : '上次收到本群定向来言',
              contacts[key] ? new Intl.DateTimeFormat('zh-CN',{timeZone:live?.zone ?? 'Asia/Shanghai',
                dateStyle:'short',timeStyle:'short'}).format(contacts[key]) : '无可信记录'))),
            !window.__SOUL__ && field('本机控制台地址',draft.bridge.address,v => change('bridge','address',v),{placeholder:'http://127.0.0.1:3100'}),
            !window.__SOUL__ && field(draft.bridge.hasKey ? '替换控制台令牌（已设置）' : '控制台令牌',
              draft.bridge.key ?? '',v => change('bridge','key',v),{type:'password',autoComplete:'new-password'}),
            !window.__SOUL__ && draft.bridge.hasKey && check('清空已保存令牌',!!draft.bridge.clearKey,v => change('bridge','clearKey',v)))),
        h('div',{className:'cg-row'},
          h('button',{type:'button',className:'cg-primary',onClick:save,disabled:busy},'保存并应用'),
          h('button',{type:'button',onClick:() => void run(() => load()),disabled:busy},'恢复已保存参数')));
    }
    function VoicePage() {
      const form = useSettings('voice');
      const [testText,setTestText] = useState('试音，听不听得清？');
      const [audio,setAudio] = useState(null);
      const [testing,setTesting] = useState(false);
      const [testError,setTestError] = useState('');
      useEffect(() => () => { if (audio?.url) URL.revokeObjectURL(audio.url); }, [audio]);
      async function test() {
        setTesting(true); setTestError(''); setAudio(null);
        try {
          const result = await api('voice/preview','POST',{query:testText});
          if (result?.ok === false) throw new Error(result.error || '试听失败');
          const bytes = Uint8Array.from(atob(result.base64), ch => ch.charCodeAt(0));
          const blob = new Blob([bytes],{type:result.mime || 'audio/wav'});
          setAudio({ url:URL.createObjectURL(blob), durationMs:result.durationMs, engine:result.engine });
        } catch (error) { setTestError(error.message); }
        finally { setTesting(false); }
      }
      const draft = form.draft, direct = form.data?.direct;
      const local = direct && draft?.doubaoUrl === 'http://127.0.0.1:8768';
      const changed = JSON.stringify(draft)!==JSON.stringify(form.data?.values);
      return h(Frame,{form},draft && h('div',null,
        card('语音开关',
          window.__SOUL__ && h('p',null,'主人在 QQ 私聊说「发条语音」或「想听听你的声音」即可点播。普通回复用文字，群聊和访客不发语音。'),
          check('启用语音',draft.enabled,x => form.set('enabled',x)),
          window.__SOUL__ && check('允许她偶尔自己选用语音（含主动探针）',!!draft.spontaneous,x => form.set('spontaneous',x)),
          window.__SOUL__ && h('p',{className:'cg-muted'},'自主语音适合安慰、晚安或分享惊喜。至少间隔 30 分钟和 6 条回复。明确点播不受间隔限制。说「别发语音」可暂停，重新点播后恢复。'),
          h('label',{className:'cg-field'},h('span',null,'引擎'),
            h('select',{value:draft.engine ?? 'auto',onChange:e => form.set('engine',e.target.value)},
              h('option',{value:'doubao'},'豆包复刻（推荐）'),
              h('option',{value:'auto'},'自动（豆包优先）'),
              h('option',{value:'sapi'},'系统语音'),
              h('option',{value:'index-tts'},'IndexTTS'),
              h('option',{value:'voxd'},'voxd'))),
          h('p',{className:'cg-muted'},local?'已读取本机凭据，豆包模式直接调用火山引擎。仅将朗读台词和语气参数提交合成，按服务商规则计费。':'豆包模式需要独立语音服务。系统语音使用本机 Windows 音色。'),
          !local && field('豆包服务地址',draft.doubaoUrl ?? '',x => form.set('doubaoUrl',x.trim()),{maxLength:200}),
          local ? h('label',{className:'cg-field'},h('span',null,'豆包复刻音色'),
            h('select',{value:draft.doubaoVoice==='doubao'?String(direct.defaultIndex):draft.doubaoVoice,onChange:e=>form.set('doubaoVoice',e.target.value)},
              ...Array.from({length:direct.count},(_,i)=>h('option',{key:i,value:String(i+1)},'音色 '+(i+1)+(i+1===direct.defaultIndex?' · 配置默认':''))))) :
          field('豆包音色',draft.doubaoVoice ?? '',x => form.set('doubaoVoice',x.trim()),{maxLength:80}),
          draft.engine==='voxd' && field('voxd 服务地址',draft.baseUrl,x=>form.set('baseUrl',x.trim()),{maxLength:200}),
          number('语速（负数更慢）',draft.doubaoRate,x => form.set('doubaoRate',x),-50,100,5),
          number('单条字数上限',draft.maxChars,x => form.set('maxChars',x),1,500),
          h('p',{className:'cg-muted'},'语速 -20 约慢 20%，-30 更慢；保存后立即生效，不用重启。')),
        card('试听',
          h('p',{className:'cg-muted'},changed?'请先保存设置，再试听新音色。':'试听只在本机播放，不发送 QQ。'),
          field('试听文本',testText,x => setTestText(x),{maxLength:120}),
          h('div',{className:'cg-toolbar'},
            h('button',{type:'button',onClick:test,disabled:testing||changed||!draft.enabled},testing ? '合成中…' : '试听'),
            testError && h('span',{className:'cg-note cg-error'},testError)),
          audio && h('div',null,
            h('audio',{src:audio.url,controls:true,autoPlay:true}),
            h('p',{className:'cg-muted'},'引擎 ' + audio.engine + ' · ' +
              (Number(audio.durationMs) / 1000).toFixed(1) + ' 秒')))));
    }
    function PersonaPage() {
      const form = useSettings('persona');
      const draft = form.draft;
      const character = form.data?.character;
      const [expand,setExpand]=useState(true);
      return h(Frame,{form},draft && h('div',{className:'cg-persona'+(expand?' cg-expand':'')},
        h('button',{type:'button',onClick:()=>setExpand(!expand)},expand?'切换为固定高度':'展开全文'),
        card('人格卡' + (character?.name ? ' · ' + character.name : ''),
          h('p',{className:'cg-muted'},'保存后桥下一轮读取人格卡时生效；写入前会自动备份到角色目录的 backups/。'),
          textArea('完整人格卡（桥注入用）',draft.personaFull,x => form.set('personaFull',x),200000),
          h('details',null,
            h('summary',null,'核心人格卡（旧 persona.md）'),
            textArea('核心人格卡',draft.personaCore,x => form.set('personaCore',x),200000)))));
    }
    function BondPage({active}) {
      const [data,setData] = useState(null);
      const [sliderScore,setSliderScore] = useState(0);
      const [reportDate,setReportDate] = useState('');
      const [reviewSessionId,setReviewSessionId] = useState('');
      const [reviewTime,setReviewTime] = useState('23:30');
      const [enabled,setEnabled] = useState(true);
      const [editingCell,setEditingCell] = useState(null);
      const [busy,setBusy] = useState(false);
      const [status,setStatus] = useState({kind:'',text:''});
      async function load() {
        setBusy(true);
        try {
          const res = await api('bond');
          setData(res);
          setSliderScore(res.score ?? 0);
          setReviewSessionId(res.reviewSessionId ?? '');
          setReviewTime(res.reviewTime ?? '23:30');
          setEnabled(res.enabled !== false);
          setReportDate(prev => {
            const list = res.settlements ?? [];
            if (prev && list.some(s => s.date === prev)) return prev;
            return list[0]?.date ?? (res.today?.date ?? '');
          });
        } catch (err) {
          setStatus({kind:'error',text:err.message});
        } finally { setBusy(false); }
      }
      useEffect(() => { if (active) void load(); },[active]);
      if (!data) return h('div',null,status.text ? h('p',{className:'cg-status cg-'+(status.kind||'info')},status.text) : h('p',{className:'cg-muted'},'正在读取长期好感状态…'));
      const stages = data.stages ?? [];
      const previewStageNum = stages.reduce((acc, st) => (sliderScore >= st.min ? st.stage : acc), 1);
      const previewStage = stages.find(st => st.stage === previewStageNum) ?? stages[0];
      const packs = data.packs ?? [];
      const activePack = data.activePack ?? null;
      const activeArchetype = data.archetype ?? activePack?.id ?? 'tsundere';
      const activeStageBlock = activePack?.stages?.[String(previewStageNum)] ?? null;
      const activeGrid = activeStageBlock?.cells ?? data.toneGrids?.[previewStageNum] ?? {};
      const today = data.today ?? {};
      const milestones = [
        ...stages.map(st => ({ score: st.min, label: 'S' + st.stage + ' ' + st.name.slice(0,2) })),
        { score: 1000, label: '1000 满' },
      ];
      async function saveScore(val) {
        setBusy(true); setStatus({kind:'',text:''});
        try {
          const res = await api('bond/score','POST',{score:val,reason:'panel_slider'});
          setData(res); setSliderScore(res.score);
          setStatus({kind:'success',text:'已将好感度调试为 ' + res.score + '（Stage ' + res.stage + ' · ' + res.stageInfo.name + '），下一条私聊立即切换对应九宫格'});
        } catch (err) { setStatus({kind:'error',text:err.message}); }
        finally { setBusy(false); }
      }
      async function switchArchetype(packId) {
        setBusy(true); setStatus({kind:'',text:''});
        try {
          const res = await api('bond/config','POST',{archetype:packId});
          setData(res);
          setEditingCell(null);
          const packName = res.activePack?.name || packId;
          setStatus({kind:'success',text:'已将性格底色切换为「' + packName + '」，下一条私聊立即切换对应 5×9 九宫格心理链（无需重启）'});
        } catch (err) { setStatus({kind:'error',text:err.message}); }
        finally { setBusy(false); }
      }
      function openCellEditor(cellKey, cell) {
        setEditingCell({
          packId: activePack?.id || activeArchetype,
          stage: previewStageNum,
          cellKey,
          name: cell?.name ?? '',
          subtitle: cell?.subtitle ?? '',
          want: cell?.want ?? '',
          transform: cell?.transform ?? '',
          avoid: cell?.avoid ?? '',
          doText: cell?.do ?? '',
          say: cell?.say ?? '',
          stickersText: Array.isArray(cell?.stickers) ? cell.stickers.join('、') : '',
        });
      }
      async function saveCellEdit(e) {
        e.preventDefault();
        if (!editingCell) return;
        setBusy(true); setStatus({kind:'',text:''});
        try {
          const stickers = editingCell.stickersText.split(/[,，、\s]+/u).map(s => s.trim()).filter(Boolean);
          const res = await api('bond/cell','POST',{
            packId: editingCell.packId,
            stage: editingCell.stage,
            cellKey: editingCell.cellKey,
            patch: {
              name: editingCell.name,
              subtitle: editingCell.subtitle,
              want: editingCell.want,
              transform: editingCell.transform,
              avoid: editingCell.avoid,
              do: editingCell.doText,
              say: editingCell.say,
              stickers,
            },
          });
          setData(res);
          setEditingCell(null);
          setStatus({kind:'success',text:'已保存格位「' + editingCell.name + '」的自定义配置（写入 state/tone-packs/' + editingCell.packId + '.json，下一轮生效）'});
        } catch (err) { setStatus({kind:'error',text:err.message}); }
        finally { setBusy(false); }
      }
      async function saveConfig(e) {
        e.preventDefault();
        setBusy(true); setStatus({kind:'',text:''});
        try {
          const res = await api('bond/config','POST',{enabled,reviewSessionId,reviewTime});
          setData(res);
          setStatus({kind:'success',text:'复盘配置已保存'});
        } catch (err) { setStatus({kind:'error',text:err.message}); }
        finally { setBusy(false); }
      }
      async function triggerReview() {
        setBusy(true); setStatus({kind:'',text:''});
        try {
          await api('bond/review','POST',{force:true});
          setStatus({kind:'success',text:'已生成复盘草稿，请到「人工审核」确认后入账'});
        } catch (err) { setStatus({kind:'error',text:err.message}); }
        finally { setBusy(false); }
      }
      const moodRows = [['high','亢奋'],['normal','正常'],['low','低落']];
      const energyCols = [['low','疲惫'],['normal','正常'],['high','旺盛']];
      const cellLabel = key => {
        const [m, e] = String(key || '').split(':');
        return (m === 'high' ? '亢奋' : m === 'low' ? '低落' : '正常') + ' + ' + (e === 'high' ? '旺盛' : e === 'low' ? '疲惫' : '正常');
      };
      const verdictLabels = {resonant:'接住了（加分）',perfunctory:'敷衍（0分）',missed:'漏接/冷场'};
      const settlements = data.settlements ?? [];
      const activeReportRow = settlements.find(r => r.date === reportDate) ?? settlements[0] ?? null;
      const reportText = activeReportRow?.dailyReport
        || (reportDate ? reportDate + ' 暂无陪伴结算日报（每日 ' + (data.reviewTime || '23:30') + ' 开启定时复盘后生成草稿，或点上方「立即试跑今日理性复盘」生成）。'
          : '还没有陪伴结算日报。每日复盘结算好感时会顺手生成并归档，之后可按日期翻看历史。');
      return h('div',null,
        status.text && h('p',{className:'cg-status cg-'+(status.kind||'info')},status.text),
        card('长期好感度 · 性格底色与调试滑块',
          h('dl',{className:'cg-metrics'},
            info('当前好感分',data.score + ' / ' + data.maxScore),
            info('当前阶段','Stage ' + data.stage + ' · ' + (data.stageInfo?.name ?? '')),
            info('当前性格包',(activePack?.name ?? activeArchetype)),
            info('距下一阶段',data.nextStage ? ('差 ' + data.pointsToNext + ' 分 → ' + data.nextStage.name) : '已达最高阶段'),
            info('累计陪伴天数',(data.companionDays ?? 0) + ' 天')),
          h('div',{style:{margin:'12px 0',padding:'10px 12px',border:'1px solid var(--cg-border, #333)',borderRadius:'8px'}},
            h('div',{style:{display:'flex',justifyContent:'space-between',alignItems:'baseline',marginBottom:'8px',flexWrap:'wrap',gap:'6px'}},
              h('strong',null,'外置性格包切换（基础人格已去性格化，切换零冲突）'),
              h('span',{className:'cg-muted'},'每套包含 5 阶段 × 9 格完整心理链与表情尺度')),
            h('div',{style:{display:'flex',gap:'8px',flexWrap:'wrap',marginBottom:'8px'}},
              packs.map(p => h('button',{
                key:p.id,type:'button',disabled:busy,
                className:p.id === activeArchetype ? 'cg-primary' : '',
                onClick:() => p.id !== activeArchetype && void switchArchetype(p.id),
              },p.name + (p.source === 'custom' ? '（已自定义）' : '')))),
            activePack && h('div',{className:'cg-muted',style:{fontSize:'12px',lineHeight:'1.5'}},
              activePack.description ? h('div',null,activePack.description) : null,
              activePack.coreDrive ? h('div',{style:{marginTop:'4px'}},'核心心理驱动：' + activePack.coreDrive) : null)),
          h('div',{style:{margin:'14px 0 6px'}},
            h('div',{style:{display:'flex',justifyContent:'space-between',alignItems:'baseline',marginBottom:'6px'}},
              h('strong',null,'调试滑块：' + sliderScore + ' 分 → Stage ' + previewStageNum + ' · ' + (activeStageBlock?.stageTitle ?? previewStage?.name ?? '')),
              h('span',{className:'cg-muted'},'拖动或点击下方阶段节点即可快速调试各阶段语气')),
            h('input',{type:'range',min:0,max:1000,step:1,value:sliderScore,
              style:{width:'100%',cursor:'pointer'},
              onChange:e => setSliderScore(Number(e.target.value))}),
            h('div',{style:{display:'flex',justifyContent:'space-between',gap:'4px',flexWrap:'wrap',marginTop:'6px'}},
              milestones.map(m => h('button',{
                key:m.score,type:'button',
                className:sliderScore === m.score ? 'cg-primary' : '',
                style:{padding:'3px 8px',fontSize:'12px'},
                onClick:() => setSliderScore(m.score),
              },m.score + ' · ' + m.label)))),
          (activeStageBlock?.intimacyRule || previewStage?.intimacyRule) && h('p',{className:'cg-muted',style:{marginTop:'8px'}},
            activeStageBlock?.intimacyRule || previewStage.intimacyRule),
          h('div',{className:'cg-row',style:{marginTop:'10px'}},
            h('button',{type:'button',className:'cg-primary',disabled:busy || sliderScore === data.score,onClick:() => void saveScore(sliderScore)},'应用调试分数'),
            h('button',{type:'button',disabled:busy || data.score === 0,onClick:() => void saveScore(0)},'重置为 0 分（初识）'),
            h('button',{type:'button',disabled:busy,onClick:() => void load()},'刷新'))),
        card('今日客观互动遥测（' + (today.date || '今日') + '）',
          h('dl',{className:'cg-metrics'},
            info('主人发消息 / 主动发起',(today.userMessages ?? 0) + ' 条 / 主动 ' + (today.userInitiated ?? 0) + ' 条'),
            info('探针主动聊天回应',(today.proactiveSentCount ?? 0) > 0
              ? ((today.proactiveRepliedCount ?? 0) + '/' + today.proactiveSentCount + '（' + (today.probeReplyRate ?? 0) + '%，均 ' + (today.avgProbeReplyMin ?? '-') + ' 分）')
              : '今日暂无主动探针'),
            info('情绪正面 / 踩雷评价','正面 ' + (today.positiveToneCount ?? 0) + '（渴求 ' + (today.wantHits ?? 0) + '） / 负面 ' + (today.negativeToneCount ?? 0) + '（踩雷 ' + (today.triggerHits ?? 0) + '）'),
            info('今日已分享事件',(today.randomEvents?.length ?? 0) + ' 件')),
          today.randomEvents?.length
            ? h('ul',{style:{margin:'8px 0 0',paddingLeft:'18px'}},today.randomEvents.map(ev =>
              h('li',{key:ev.id,className:'cg-muted'},
                (ev.inline?'聊天中':'主动')+' · '+(ev.lane==='career'?'职业':'日常')+' · '+
                (['good','好的'].includes(ev.kind)?'好事':['bad','坏的'].includes(ev.kind)?'坏事':ev.kind)+' · '+ev.tag+'　'+ev.text)))
            : h('p',{className:'cg-muted'},'今天还没有分享日常或职业好坏事件。')),
        card('独立理性复盘窗口设置',
          h('form',{onSubmit:saveConfig},
            check('启用每日理性复盘结算',enabled,setEnabled),
            fields(
              field('每日复盘时间（HH:MM）',reviewTime,setReviewTime,{maxLength:5}),
              !window.__SOUL__ && field('独立复盘会话 ID（留空则到点自动创建）',reviewSessionId,setReviewSessionId,{maxLength:80})),
            h('p',{className:'cg-muted'},'复盘在独立无角色扮演窗口运行，综合正面评价、主人主动聊天数、回复探针积极性与随机事件解决质量理性判分（单日硬封顶 -4 ~ +20，节奏 1–3 个月）。'),
            h('div',{className:'cg-row'},
              h('button',{type:'submit',className:'cg-primary',disabled:busy},'保存复盘设置'),
              h('button',{type:'button',disabled:busy,onClick:() => void triggerReview()},'立即试跑今日理性复盘')))),
        card('今日陪伴结算日报',
          h('div',{className:'cg-row',style:{alignItems:'center',flexWrap:'wrap',marginBottom:'8px'}},
            h('label',{className:'cg-field',style:{margin:0,minWidth:'160px'}},
              h('span',null,'选择日期查看历史'),
              h('input',{type:'date',value:reportDate || activeReportRow?.date || '',
                onChange:e => setReportDate(e.target.value)})),
            settlements.length > 0 && h('label',{className:'cg-field',style:{margin:0,minWidth:'180px'}},
              h('span',null,'已归档日报（' + settlements.length + ' 天）'),
              h('select',{value:activeReportRow?.date ?? '',
                onChange:e => setReportDate(e.target.value)},
                settlements.map(r => h('option',{key:r.date,value:r.date},
                  r.date + '（' + (r.totalDelta >= 0 ? '+' : '') + r.totalDelta + '｜S' + r.afterStage + '）'))))),
          h('textarea',{
            readOnly:true,
            rows:12,
            value:reportText,
            style:{width:'100%',fontFamily:'inherit',lineHeight:'1.6',whiteSpace:'pre-wrap',resize:'vertical'},
          }),
          h('p',{className:'cg-muted'},'每日结算好感时顺手生成，包含当日心情/体力走势、做得好的地方与了解她的认知线索；可通过上方日期框或下拉列表随时翻看历史日报。')),
        card((activePack?.name ?? activeArchetype) + ' · Stage ' + previewStageNum + '（' + (activeStageBlock?.stageTitle ?? previewStage?.name ?? '') + '）专属九宫格（9 格）',
          h('p',{className:'cg-muted'},'每格采用「底层渴望 → 性格转化 → 雷点 → 做 → 说 → 表情」五环心理链；运行时仅注入当前性格包与当前阶段的 1 套九宫格。点任意格位「编辑」可微调并写盘生效。'),
          activeStageBlock && h('p',{className:'cg-muted',style:{fontSize:'12px'}},
            '本阶段允许表情：' + ((activeStageBlock.allowedStickers ?? []).join('、') || '无') +
            ' ｜ 禁发表情：' + ((activeStageBlock.forbiddenStickers ?? []).join('、') || '无')),
          editingCell && editingCell.stage === previewStageNum && h('form',{
            onSubmit:saveCellEdit,
            style:{margin:'10px 0 14px',padding:'12px',border:'1px solid var(--cg-accent, #5b8def)',borderRadius:'8px'},
          },
            h('strong',null,'正在编辑格位：Stage ' + editingCell.stage + ' · ' + cellLabel(editingCell.cellKey)),
            fields(
              field('格位名称',editingCell.name,v => setEditingCell(o => ({...o,name:v})),{maxLength:40}),
              field('副标题',editingCell.subtitle,v => setEditingCell(o => ({...o,subtitle:v})),{maxLength:80})),
            textArea('1. 底层渴望（want）',editingCell.want,v => setEditingCell(o => ({...o,want:v})),260),
            textArea('2. 性格转化（transform：底层渴望如何扭曲/包装成该性格的外在反应）',editingCell.transform,v => setEditingCell(o => ({...o,transform:v})),260),
            textArea('3. 雷点（avoid）',editingCell.avoid,v => setEditingCell(o => ({...o,avoid:v})),260),
            textArea('4. 行为规范（do）',editingCell.doText,v => setEditingCell(o => ({...o,doText:v})),300),
            textArea('5. 话术与硬约束（say：含字数、禁用标点与示范口吻）',editingCell.say,v => setEditingCell(o => ({...o,say:v})),360),
            field('6. 推荐表情包（顿号/逗号分隔，如：嫌弃、炸毛；留空=纯文字）',editingCell.stickersText,v => setEditingCell(o => ({...o,stickersText:v})),{maxLength:120}),
            h('div',{className:'cg-row',style:{marginTop:'8px'}},
              h('button',{type:'submit',className:'cg-primary',disabled:busy},'保存本格覆盖'),
              h('button',{type:'button',disabled:busy,onClick:() => setEditingCell(null)},'取消'))),
          h('div',{style:{overflowX:'auto'}},
            h('table',{className:'cg-history-table'},
              h('thead',null,h('tr',null,
                h('th',null,'心情 \\ 精力'),
                ...energyCols.map(([,label]) => h('th',{key:label},label)))),
              h('tbody',null,moodRows.map(([mk,ml]) => h('tr',{key:mk},
                h('th',null,ml),
                ...energyCols.map(([ek]) => {
                  const ck = mk + ':' + ek;
                  const c = activeGrid[ck];
                  return h('td',{key:ek,style:{verticalAlign:'top',fontSize:'12px',lineHeight:'1.45',minWidth:'220px'}},
                    h('div',{style:{display:'flex',justifyContent:'space-between',alignItems:'center',gap:'6px',marginBottom:'4px'}},
                      h('strong',null,(c?.name ?? '-') + (c?.subtitle ? ' · ' + c.subtitle : '')),
                      h('button',{type:'button',style:{padding:'1px 6px',fontSize:'11px'},disabled:busy,
                        onClick:() => openCellEditor(ck, c)},'编辑')),
                    h('div',{className:'cg-muted'},'渴望：' + (c?.want ?? '')),
                    c?.transform ? h('div',{className:'cg-muted'},'转化：' + c.transform) : null,
                    h('div',{className:'cg-muted'},'雷点：' + (c?.avoid ?? '')),
                    c?.say ? h('div',{style:{marginTop:'3px'}},'说：' + c.say) : null,
                    h('div',{className:'cg-muted',style:{marginTop:'2px'}},'表情：' + (c?.stickers?.length ? c.stickers.join(' / ') : '纯文字')));
                }))))))),
        card('每日复盘结算记录',
          data.settlements?.length
            ? h('table',{className:'cg-history-table'},
              h('thead',null,h('tr',null,
                h('th',null,'日期'),h('th',null,'分数变化'),h('th',null,'日常 / 事件'),h('th',null,'阶段'),h('th',null,'复盘结论'))),
              h('tbody',null,data.settlements.map(row => h('tr',{key:row.date},
                h('td',null,row.date),
                h('td',null,row.beforeScore + ' → ' + row.afterScore + ' (' + (row.totalDelta >= 0 ? '+' : '') + row.totalDelta + ')'),
                h('td',null,(row.dailyDelta >= 0 ? '+' : '') + row.dailyDelta + ' / ' + (row.eventBonus >= 0 ? '+' : '') + row.eventBonus),
                h('td',null,'S' + row.beforeStage + (row.afterStage !== row.beforeStage ? ' → S' + row.afterStage : '')),
                h('td',null,
                  h('div',null,row.summary || '—'),
                  row.eventJudgments?.length ? h('div',{className:'cg-muted',style:{fontSize:'12px'}},
                    row.eventJudgments.map(j => (verdictLabels[j.verdict] ?? j.verdict) + ' (' + (j.delta >= 0 ? '+' : '') + j.delta + '): ' + j.reason).join('；')) : null)))))
            : h('p',{className:'cg-muted'},'还没有每日复盘结算记录。开启定时复盘或点击「立即试跑今日理性复盘」后会显示在这里。')));
    }
    const registered = [
      {id:'probe',label:'魂核',order:10,render:ProbePage},
      {id:'bond',label:'长期好感',order:11,render:BondPage},
      {id:'pet',label:'桌宠',order:14,render:PetPage},
      {id:'persona',label:'人格',order:12,render:PersonaPage},

      {id:'voice',label:'语音',order:15,render:VoicePage},
      {id:'memory',label:'记忆体',order:20,render:MemoryPage},
      {id:'memory-graph',label:'记忆管理',order:22,render:MemoryGraphPage},
      {id:'pressure',label:'日程安排',order:30,render:PressurePage},
      {id:'history',label:'状态历史',order:33,render:HistoryPage},
      {id:'creation',label:'创作',order:35,render:CreationPage},
      {id:'friends',label:'友人账',order:25,render:FriendsPage},
      {id:'calendar',label:'待办与约定',order:40,render:CalendarPage},
    ];
    if (window.__SOUL__) window.__SOUL__.components = Object.fromEntries([...registered,{id:'life',render:LifePage}].map(p=>[p.id,p.render]));
    for (const page of registered) pages.register(page);
    function Panel() {
      const [selected,setSelection] = useState('probe');
      const [visited,setVisited] = useState(['probe']);
      const items = useSyncExternalStore(pages.subscribe,pages.list,pages.list);
      const selection = items.some(page => page.id === selected) ? selected : 'probe';
      function select(id) {
        setSelection(id);
        setVisited(old => old.includes(id) ? old : [...old,id]);
      }
      return h('div',{className:'cg-panel'},
        !window.__ANTIGRAVITY_MCP_APP__ && h('link',{rel:'stylesheet',href:'/dsh-companion/panel.css'}),
        h('div',{className:'cg-shell'},
          h('header',{className:'cg-header'},h('h1',null,'魂核')),
          h('nav',{className:'cg-tabs',role:'tablist','aria-label':'魂核模块',onKeyDown:e => {
            if (!['ArrowLeft','ArrowRight','Home','End'].includes(e.key)) return;
            const index = items.findIndex(item => item.id === selection);
            const next = e.key === 'Home' ? 0 : e.key === 'End' ? items.length-1 :
              (index+items.length+(e.key === 'ArrowRight' ? 1 : -1))%items.length;
            e.preventDefault(); select(items[next].id); e.currentTarget.children[next].focus();
          }},items.map(page => h('button',{key:page.id,id:'cg-tab-'+page.id,role:'tab','aria-controls':'cg-page-'+page.id,
            'aria-selected':page.id===selection,tabIndex:page.id===selection ? 0 : -1,onClick:() => select(page.id)},page.label))),
          items.filter(page => visited.includes(page.id)).map(page => h('section',{key:page.id,id:'cg-page-'+page.id,
            hidden:page.id!==selection,role:'tabpanel','aria-labelledby':'cg-tab-'+page.id},h(page.render,{active:page.id===selection})))));
    }
    function Icon({size=20}) {
      return h('span',{'aria-hidden':true,style:{width:size,height:size,display:'grid',placeItems:'center'}},'◈');
    }
    return {
      inject:['slots'],
      apply(ctx) {
        ctx.slots.inject('main',() => ctx.slots.register({name:'main',key:id},Panel));
        ctx.slots.inject('sidebar.panellist',() => ctx.slots.register({name:'sidebar.panellist',id,order:25,label:'魂核'},Icon));
      },
      createPageRegistry,
      registerPage:pages.register,
      // 参考图分类的唯一口径：下拉/筛选都从 referenceOptions 渲染，离线测试也读这里。
      referenceCatalog:{kinds:referenceKinds,legacy:legacyKinds,groups:referenceGroups,options:referenceOptions},
    };
  },
});



