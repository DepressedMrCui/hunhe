// 人格卡：读写当前角色的 persona.full.md（桥注入用）与 persona.md（核心）。
//
// 角色目录由桥（bridge/src/character-persona.js）维护：`~/.dsh/surfcore/characters/`。
// 首次运行、或桥还没来得及跑过一次时，这里什么都没有。此时：
//   · 读 → 返回空态（character: null），不再抛「找不到当前角色目录」；
//   · 写 → 顺手建一个默认角色，保证写入有落点。
// 面板的客户端本来就能处理 character 为空（标题只显示「人格卡」）。
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { homedir } from 'node:os';

const DEFAULT_HOME = join(process.env.DSH_HOME ?? join(homedir(), '.dsh'), 'surfcore');
// 与 bridge/src/character-persona.js 的 CHARACTER_VERSION 保持一致。
const CHARACTER_VERSION = 1;
const DEFAULT_CHARACTER_NAME = '默认角色';

function readJson(file, fallback = null) {
  try { return JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/u, '')); }
  catch { return fallback; }
}
function readText(file) {
  try { return readFileSync(file, 'utf8'); } catch { return ''; }
}
function writeText(file, text) {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = file + '.' + process.pid + '.tmp';
  writeFileSync(tmp, text, 'utf8');
  renameSync(tmp, file);
}
function isValidCharacterId(id) {
  return /^[a-z0-9][a-z0-9_-]{0,39}$/u.test(String(id ?? ''));
}
function defaultPersona(name) {
  return `# 角色卡：${name}\n\n（在这里写这个人格卡：你是谁、说话方式、对谁温柔、边界。）\n`;
}

export function openPersonaSettings({ home = DEFAULT_HOME } = {}) {
  const charactersDir = join(home, 'characters');
  const currentFile = join(charactersDir, 'current.json');
  const indexFile = join(charactersDir, 'index.json');

  /** 当前角色；没有可用角色时返回 null（不再抛错）。 */
  function current() {
    const record = readJson(currentFile, null);
    const id = String(record?.id ?? '').trim();
    if (!isValidCharacterId(id)) return null;
    const dir = join(charactersDir, id);
    if (!existsSync(dir)) return null;
    return {
      id,
      name: String(record?.name ?? id),
      dir,
      full: join(dir, 'persona.full.md'),
      core: join(dir, 'persona.md'),
    };
  }

  /** 按桥的角色布局建一个默认角色，并把它设为当前。 */
  function createDefault(name = DEFAULT_CHARACTER_NAME) {
    const id = 'default';
    const dir = join(charactersDir, id);
    const persona = defaultPersona(name);
    mkdirSync(dir, { recursive: true });
    writeText(join(dir, 'persona.md'), persona);
    writeText(join(dir, 'persona.full.md'), persona);

    const now = new Date().toISOString();
    const manifest = {
      version: CHARACTER_VERSION, id, name,
      createdAt: now, updatedAt: now, source: 'default',
      persona: 'persona.md', memory: 'memory', bili: 'bili',
      personaMeta: { name },
    };
    writeText(join(dir, 'character.json'), JSON.stringify(manifest, null, 2) + '\n');
    writeText(currentFile, JSON.stringify({
      version: CHARACTER_VERSION, id, name, epoch: 0, dir, switchedAt: now,
    }, null, 2) + '\n');

    // 索引也写一份：桥的 readIndex() 在索引缺失时会按目录重建，但重建只收录
    // 带 character.json 的目录，写一份能让「角色列表」立刻一致。
    const previous = readJson(indexFile, null);
    const characters = (Array.isArray(previous?.characters) ? previous.characters : [])
      .filter((item) => item && item.id !== id);
    characters.push(manifest);
    writeText(indexFile, JSON.stringify({
      version: CHARACTER_VERSION, currentId: id, epoch: 0, characters,
    }, null, 2) + '\n');

    return current();
  }

  return {
    read() {
      const p = current();
      if (!p) {
        return {
          values: { personaFull: '', personaCore: '' },
          character: null,
          missing: true,
        };
      }
      return {
        values: { personaFull: readText(p.full), personaCore: readText(p.core) },
        character: { id: p.id, name: p.name },
        missing: false,
      };
    },

    write(values = {}) {
      const p = current() ?? createDefault();
      const full = typeof values.personaFull === 'string' ? values.personaFull : null;
      const core = typeof values.personaCore === 'string' ? values.personaCore : null;
      if (full === null && core === null) throw new Error('没有要保存的人格卡内容');
      for (const [name, text] of [['完整人格卡', full], ['核心人格卡', core]]) {
        if (text !== null && [...text].length > 200_000) throw new Error(name + '不能超过 20 万字');
      }
      mkdirSync(join(p.dir, 'backups'), { recursive: true });
      const stamp = new Date().toISOString().replace(/[:.]/gu, '-');
      const saved = [];
      for (const [file, text] of [[p.full, full], [p.core, core]]) {
        if (text === null) continue;
        if (existsSync(file)) copyFileSync(file, join(p.dir, 'backups',
          file.split(/[\\/]/u).pop() + '.bak-ui-' + stamp));
        writeText(file, text);
        saved.push(file.split(/[\\/]/u).pop());
      }
      return { saved: true, files: saved, character: { id: p.id, name: p.name } };
    },
  };
}
