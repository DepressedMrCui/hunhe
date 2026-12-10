// 创作运行链路的文案层（0.2.0-test.12）
//
// 探针选中 create.image / sing.* 之后不再让主会话代写提示词：由这里按当前
// 日程（活动、细节、心情）生成生图提示词、原创歌词和作品名，再交给
// providers/creation.js 的 submit → status → archive → send 链路。
// 全部是纯函数（不读文件、不联网），离线假 provider 测试可直接断言。

const clean = (text,max) => [...String(text ?? '').replace(/[\r\n\t]+/gu,' ').trim()].slice(0,max).join('');
// 日程里的活动/细节常常自带句号，直接接「，」会出现「。，」——送 SUNO 的歌词里先削掉。
const clip = (text,max) => clean(text,max).replace(/[，。；、,.!?！？\s]+$/u,'');
const dayOf = life => clean(life?.date ?? '',10);
const hanCount = text => (String(text ?? '').match(/\p{Script=Han}/gu) ?? []).length;

// 生图提示词统一成平铺格式：风格、镜头、主要人物/客串人物参考图名、要做什么。
// 参考图名称直接来自素材库 name；不再把“这是谁”展开成长段描述，生图模型按 refs 对名字。
export function imagePrompt(life = {}, { refs = [], choice = '', audience = 'owner' } = {}) {
  const activity = clean(life.current?.activity ?? '',40);
  const detail = clean(life.current?.detail ?? '',80);
  const story = latestStory(life);
  const named = Array.isArray(refs) ? refs.filter(row => row && typeof row.name === 'string' && row.name.trim()) : [];
  const main = named.find(row => ['wardrobe','self'].includes(row.kind))?.name
    ?? named[0]?.name ?? '鲸鲸';
  const cast = named.filter(row => ['cast','friends'].includes(row.kind)).map(row => row.name);
  const scene = named.filter(row => row.kind === 'scene').map(row => row.name).join('、');
  const shot = /selfie/iu.test(choice) ? '自拍近景'
    : /睡|床|居家|被窝|沙发/u.test(activity) ? '中近景'
      : /外景|会场|商场|街|展/u.test(activity) ? '中远景' : '近景';
  const doing = [activity ? '在' + activity : '', detail, story ? '还遇到：' + story : '']
    .filter(Boolean).join('，').replace(/^在在/u,'在');
  return [
    '新海诚2D动画',
    shot,
    '主要人物：' + main,
    cast.length ? '客串人物：' + cast.join('、') : '',
    scene ? '场景参考：' + scene : '',
    '做什么：' + (doing || '按当前日程自然活动，生活感，克制'),
  ].filter(Boolean).join('，');
}

// 故事层（只读）：life.stories 来自魂核 stateAt()，已经按当前时刻筛过、带时间衰减。
// 取最近一条小事件写进桥段；没有故事时返回空串。这里只读 life 快照，不写 state。
function latestStory(life = {}) {
  const rows = (Array.isArray(life?.stories) ? life.stories : [])
    .filter(row => typeof row?.text === 'string' && row.text.trim());
  if (!rows.length) return '';
  const latest = rows.reduce((best,row) =>
    (Number(row.start) || 0) >= (Number(best.start) || 0) ? row : best);
  return clip(latest.text,32);
}

export function storyLine(life = {}) {
  const text = latestStory(life);
  return text ? '今天还有件小事：' + text + '，' : '';
}

// ---- SUNO 曲风与歌词 ----------------------------------------------------
//
// 依据：https://api.seedance.nz/docs/llms.txt
//   「Suno 音乐（独立分类）— /v1/music/*」与「Suno 概览与任务查询 #suno-overview」
//   明确写着：style（主生成）不超过 1000 个字符；custom=true 时 prompt 是歌词，
//   不超过 5000 个字符；BPM / 调式 / 乐器没有结构化字段，只能写进 style 让
//   模型理解；duration_s 只在部分「生成」接口可用，主生成实测返回
//   「duration_s is not supported for this action」，所以时长只能靠歌词长度
//   自然拉长，不能在这条链路里指定。
//
// 四个曲风（后半夜/低精力 → 摇篮曲，心情 ≥75 → 流行摇滚，心情 <40 → 慢摇/
// 蓝调，其余 → 民谣）。每段英文 style 按「风格标签 → 主奏乐器 2–3 件 → 伴奏
// → 鼓组 → BPM → 调式 → 人声质感 → 制作感受」拼，控制在 120–220 字符。
// 可调位置：每段常量里的 BPM 数字、乐器与形容词；改完跑 node --test 会校验
// 长度与四个分支。
const SONG_STYLES = Object.freeze({
  lullaby: 'lullaby, slow acoustic ballad, fingerpicked nylon guitar, soft upright piano, ' +
    'warm strings, 62 bpm, major key, breathy female solo vocal, no male vocal, ' +
    'analog warmth, quiet bedroom, no autotune',
  poprock: 'uplifting pop rock, bright electric guitar riffs, driving live drums, punchy bass, ' +
    '134 bpm, major key, clear energetic female solo vocal, no male vocal, handclaps, ' +
    'stadium chorus, analog warmth, no autotune',
  blues: 'slow blues rock, electric guitar, upright piano, sparse brushed drums, ' +
    '78 bpm, minor key, husky restrained female solo vocal, no male vocal, ' +
    'late-night ambience, analog warmth, no autotune',
  folk: 'acoustic folk, fingerpicked nylon guitar, light tambourine, soft shaker, 92 bpm, major key, ' +
    'warm female solo vocal, no male vocal, slightly breathy, analog warmth, intimate living-room recording, no autotune',
});

const SONG_PLANS = Object.freeze({
  lullaby: Object.freeze({genre:'摇篮曲',style:SONG_STYLES.lullaby,tempo:'极慢',key:'大调',bpm:'55-70'}),
  poprock: Object.freeze({genre:'流行摇滚',style:SONG_STYLES.poprock,tempo:'中快',key:'大调',bpm:'125-145'}),
  blues: Object.freeze({genre:'慢摇 / 蓝调',style:SONG_STYLES.blues,tempo:'慢',key:'小调',bpm:'70-85'}),
  folk: Object.freeze({genre:'民谣',style:SONG_STYLES.folk,tempo:'中速',key:'大调',bpm:'85-105'}),
});

const clampPoints = value => Math.max(0,Math.min(100,Math.round(value)));
const moodPoints = life => {
  const mood = life?.mood;
  if (Number.isFinite(mood)) return clampPoints(mood);
  if (Number.isFinite(mood?.points)) return clampPoints(mood.points);
  if (Number.isFinite(mood?.score)) return clampPoints(mood.score);
  if (Number.isFinite(mood?.valence)) return clampPoints(mood.valence * 50 + 50);
  return 50;
};
const energyPoints = life => {
  const value = Number.isFinite(life?.energy) ? life.energy : life?.mood?.energyPoints;
  return Number.isFinite(value) ? clampPoints(value) : 60;
};
const minutesOf = time => {
  const match = /^(\d{1,2}):(\d{2})/u.exec(String(time ?? '').trim());
  if (!match) return null;
  const hour = Number(match[1]), minute = Number(match[2]);
  return hour >= 0 && hour < 24 && minute >= 0 && minute < 60 ? hour * 60 + minute : null;
};
// 23:30–05:00（含 23:30，不含 05:00）算后半夜；后半夜永远压过心情。
const isLateNight = time => {
  const minute = minutesOf(time);
  return minute !== null && (minute >= 23 * 60 + 30 || minute < 5 * 60);
};
const timeWord = time => {
  const minute = minutesOf(time);
  if (minute === null) return '今天';
  if (minute < 5 * 60) return '凌晨';
  if (minute < 9 * 60) return '清早';
  if (minute < 12 * 60) return '上午';
  if (minute < 13 * 60 + 30) return '中午';
  if (minute < 18 * 60) return '下午';
  if (minute < 19 * 60 + 30) return '傍晚';
  return '晚上';
};

export function songPlan(life = {}) {
  const mood = moodPoints(life);
  const energy = energyPoints(life);
  const branch = isLateNight(life?.time) || energy < 25 ? 'lullaby'
    : mood >= 75 ? 'poprock'
      : mood < 40 ? 'blues' : 'folk';
  const plan = SONG_PLANS[branch];
  return {genre:plan.genre,style:plan.style,tempo:plan.tempo,key:plan.key,bpm:plan.bpm};
}

export function songStyle(life = {}) {
  return songPlan(life).style;
}

// 场景包：只用来挑「具象物件」和「小动静」。文字仍以日程的 activity/detail
// 为准（下面 songPrompt 会先放活动、再放细节），这里只是补足画面。
const SCENES = Object.freeze({
  ktv: Object.freeze({
    place:'包厢',
    line2:'麦克风递到我手里，切歌还亮着',
    detailFallback:'点歌屏的光，照在每个人脸上',
    complaint:['说好唱两首，嗓子先哑了','说好不抢，手比谁都快','这首唱完就回家，说了三遍'],
    sounds:['隔壁包厢还在吼那首老歌','切歌的提示音又响了一遍','沙发陷下去一块'],
    chorus:['{you}听，麦克风还热着','就这一句，跟着我吼','{you}听，切歌也别切走','跑调也没关系'],
  }),
  shopping: Object.freeze({
    place:'商场',
    line2:'镜子有点窄，帽子戴了又摘',
    detailFallback:'橱窗里的灯，把影子拉得很长',
    complaint:['说好只逛一圈，腿先投了降','这顶帽子，到底戴给谁看','嘴上说不买，袋子先沉了'],
    sounds:['商场的广播念着打烊时间','电梯上上下下，像在打拍子','试衣间的帘子拉了一半'],
    chorus:['{you}听，帽子还扣在我头上','就这一句，跟着我哼','{you}听，镜子里的我在笑','跑调也没关系'],
  }),
  sleep: Object.freeze({
    place:'房间',
    line2:'枕头翻了个面，还是没睡意',
    detailFallback:'被子盖到下巴，还是觉得冷',
    complaint:['说好早睡，又拖到天快亮','闹钟全关了，梦还是被打断','眼睛闭上了，脑子还在开会'],
    sounds:['楼上的水管滴了一声','窗外有车开过，光扫过天花板','冰箱在客厅嗡嗡地响'],
    chorus:['{you}听，被子盖到下巴','就这一句，轻轻的','{you}听，窗帘漏进一条光','睡着也没关系'],
  }),
  work: Object.freeze({
    place:'工位',
    line2:'椅子转了半圈，屏幕还亮着',
    detailFallback:'会开到一半，人已经走神',
    complaint:['说好不加班，椅子先粘住了','会开到一半，人已经走神','杯子里的水，凉了也没喝'],
    sounds:['空调风吹得纸角发抖','键盘敲到一半停住','走廊的灯忽明忽暗'],
    chorus:['{you}听，杯子里的水凉了','就这一句，跟着我哼','{you}听，空调还在吹','走神也没关系'],
  }),
  kitchen: Object.freeze({
    place:'厨房',
    line2:'泡面在锅里，碗还没洗',
    detailFallback:'热气把窗户糊住，看不清外面',
    complaint:['说好随便吃点，还是煮多了','面坨了，才想起没放盐','端着碗站了很久，忘了饿'],
    sounds:['水龙头没拧紧，滴答滴答','锅盖被热气顶了一下','冰箱门开了又关上'],
    chorus:['{you}听，泡面还冒着热气','就这一句，跟着我哼','{you}听，碗边还沾着汤','烫嘴也没关系'],
  }),
  commute: Object.freeze({
    place:'地铁',
    line2:'扶手抓在手里，耳机塞在兜里',
    detailFallback:'车厢晃一下，所有人都跟着晃',
    complaint:['说好不挤，还是上了这班车','扶手抓得再紧，也晃','耳机没电了，只好听报站'],
    sounds:['地铁进站，风先到了','耳机里那首歌又循环','报站声把话打断'],
    chorus:['{you}听，地铁晃过这一站','就这一句，抓着扶手哼','{you}听，耳机里刚好放到','坐过站也没关系'],
  }),
  room: Object.freeze({
    place:'房间',
    line2:'椅子搭着外套，台灯亮着一半',
    detailFallback:'窗外没什么声音，房间很安静',
    complaint:['说好早点睡，手机先不同意','窗帘拉上了，脑子还亮着','什么都没做，一天就过去了'],
    sounds:['楼下的车开过又安静','灯管轻轻响了一下','手机在桌上震了震'],
    chorus:['{you}听，台灯还亮着一半','就这一句，跟着我哼','{you}听，杯子放在窗台上','安静也没关系'],
  }),
});

function sceneOf(life = {}) {
  const text = [life?.current?.activity,life?.current?.detail]
    .filter(value => typeof value === 'string' && value).join(' ');
  if (/KTV|ktv|唱歌|麦克风|抢麦|包厢/u.test(text)) return 'ktv';
  if (/逛|商场|帽子|饰品|橱窗|购物/u.test(text)) return 'shopping';
  if (/睡|起床|被|枕|闹钟|窗帘/u.test(text)) return 'sleep';
  if (/地铁|公交|通勤|站台|扶手/u.test(text)) return 'commute';
  if (/做饭|煮|泡面|厨房|碗|吃/u.test(text)) return 'kitchen';
  if (/工作|上班|开会|电脑|键盘|屏幕|写/u.test(text)) return 'work';
  return 'room';
}

function activityText(life, sceneId) {
  let text = clip(life?.current?.activity ?? '',12);
  if (sceneId === 'ktv') text = text.replace(/KTV/giu,'').trim() || '嗨歌';
  return text || '发呆';
}

function preChorus(mood, plan) {
  const lines = mood >= 75
    ? ['其实我今天，想大声一点','开心得有点，没地方放']
    : mood < 40
      ? ['其实我没那么难过','就是有点累，说不清']
      : ['其实我在想，慢一点也行','有些话到嘴边，又绕了个弯'];
  const turn = plan.genre === '摇篮曲' ? '那就小声唱，别把夜吵醒'
    : plan.genre === '流行摇滚' ? '那就大声点，反正今晚不睡'
      : plan.genre === '慢摇 / 蓝调' ? '那就慢慢唱，反正没人催'
        : '那就随便唱，反正你在听';
  return [...lines,turn];
}

function bridgeLines(life, scene) {
  const story = latestStory(life);
  if (story) return ['今天还出了件小事',clip(story,24),'我把它写进这一段'];
  return scene.sounds;
}

// 去掉最后一个汉字（保留标点，避免把句子截成半个词之外的标点残留）。
function dropLastHan(text) {
  const chars = [...text];
  for (let index = chars.length - 1; index >= 0; index -= 1) {
    if (/\p{Script=Han}/u.test(chars[index])) {
      chars.splice(index,1);
      break;
    }
  }
  return chars.join('').replace(/[，、,]$/u,'');
}

// 歌词太长时只削「不重复的那几段」，副歌原样保留两次，保证能跟着重复。
function fitGroups(groups,limit) {
  const lines = groups.flat();
  let guard = 0;
  while (hanCount(lines.join('\n')) > limit && guard < 80) {
    let longest = -1;
    for (let index = 0; index < lines.length; index += 1) {
      if (hanCount(lines[index]) <= 6) continue;
      if (longest < 0 || hanCount(lines[index]) > hanCount(lines[longest])) longest = index;
    }
    if (longest < 0) break;
    lines[longest] = dropLastHan(lines[longest]);
    guard += 1;
  }
  let cursor = 0;
  for (const group of groups) {
    for (let index = 0; index < group.length; index += 1) group[index] = lines[cursor++];
  }
}

export function songPrompt(life = {}, {audience = 'owner'} = {}) {
  const mood = moodPoints(life);
  const plan = songPlan(life);
  const sceneId = sceneOf(life);
  const scene = SCENES[sceneId];
  const you = audience === 'group' ? '你们' : '你';
  const detail = clip(life?.current?.detail ?? '',24) || scene.detailFallback;
  const activity = activityText(life,sceneId);
  const doing = activity.startsWith('在') ? activity : '在' + activity;
  const complaint = scene.complaint[mood % scene.complaint.length];
  const chorus = scene.chorus.map(line => line.replace('{you}',you));
  const verse = [
    timeWord(life.time) + '的' + scene.place + '，我' + doing,
    scene.line2,
    detail,
    complaint,
  ];
  const pre = preChorus(mood,plan);
  const bridge = bridgeLines(life,scene).map(line => line.replace('{you}',you));
  // 预算：副歌会出现两次，先把不重复的三段压到 200 - 2×副歌 字以内。
  fitGroups([verse,pre,bridge],Math.max(60,200 - 2 * hanCount(chorus.join('\n'))));
  const sections = [
    ['【主歌一】',verse],
    ['【预副歌】',pre],
    ['【副歌】',chorus],
    ['【桥段】',bridge],
    ['【副歌】',chorus],
  ];
  return sections.map(([header,lines]) => [header,...lines].join('\n')).join('\n');
}

// 测试/离线预览用：只统计歌词正文（不含【】段落标题与空行）。
export function songLyricStats(lyrics) {
  const lines = String(lyrics ?? '').split('\n')
    .filter(line => line && !/^【[^】]+】$/u.test(line));
  return {lines:lines.length,chars:hanCount(lines.join('\n'))};
}

export function creationTitle(kind,life = {},audience = 'owner') {
  const day = dayOf(life);
  if (kind === 'song')
    return (audience === 'group' ? '唱给群友' : '唱给主人') + (day ? ' · ' + day.slice(5) : '');
  return '给主人的画' + (day ? ' · ' + day.slice(5) : '');
}

// 一次创作请求：kind + prompt + 标题 + 曲风（生图没有曲风）。
// style 是 120–220 字符的英文描述，直接交给 SUNO；genre 是中文短标签，
// 留给面板显示（creation.submit 目前只白名单 prompt/title/style）。
export function creationRequest(kind,life = {},audience = 'owner',{refs = [],choice = ''} = {}) {
  const request = {kind,prompt:kind === 'song' ? songPrompt(life,{audience}) : imagePrompt(life,{refs,choice,audience}),
    title:creationTitle(kind,life,audience)};
  if (kind === 'song') {
    const plan = songPlan(life);
    request.style = plan.style;
    request.genre = plan.genre;
  }
  return request;
}

// 失败回执：下一轮注入块直接用这句话告诉她为什么没做成。
export function failureNote(kind,result) {
  const label = kind === 'song' ? '唱歌' : '生图';
  const stage = result?.stage === 'generate' ? '生成失败'
    : result?.stage === 'archive' ? '成品归档失败' : '提交失败';
  return '【创作回执】上次' + label + stage + '：' + clean(result?.error ?? '未知原因',80) + '。';
}

// 探针直连创作完成后的配文：不能只丢一张图/一段音频，至少说一句是什么。
export function creativeCaption(kind, life = {}, audience = 'owner') {
  const who = audience === 'group' ? '你们' : '你';
  const activity = String(life?.current?.activity ?? '').trim();
  if (kind === 'song') return '唱了一段，给' + who + '听听。';
  return '画好了。' + (activity ? '今天在' + activity + '，' : '') + '给' + who + '看看。';
}

// 成功/发送回执：成品已经落盘，QQ 通道发得出去就报发送结果，发不出去就写真话。
export function deliveryNote(result,kind = 'image') {
  if (!result?.asset) return '';
  const name = clean(result.asset.name || (kind === 'song' ? '歌曲' : '画'),40);
  const file = (result.job?.files ?? [])[0];
  const path = file ? 'works/' + result.job.id + '/' + file.name : '';
  if (!result.delivery) return '【创作回执】' + name + '已保存' + (path ? '（' + path + '）' : '') + '，未尝试 QQ 发送。';
  if (result.delivery.status === 'submitted')
    return '【创作回执】' + name + '已保存' + (path ? '（' + path + '）' : '') + '，已交给本机 QQ 文件服务。';
  return '【创作回执】' + name + '已保存' + (path ? '（' + path + '）' : '') + '，QQ 发送失败：' +
    clean(result.delivery.error ?? '未知原因',70) + '。已尝试本机文件服务和原生发送，成品仍在作品库。';
}
