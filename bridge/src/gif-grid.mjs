// GIF 九宫格：用 ffmpeg 从动图里均匀抽 9 帧，拼成 3×3 的 PNG，让主模型一次看完整段动作。
//
// 为什么不用视觉模型转述 GIF：抽帧成静态图后主模型自己看最准（表情包的梗、动作细节
// 不会在二次转述里丢）。Qwen 转述保留为可选开关（vision.qwen.enabled，默认 false）。
//
// 回退契约：ffmpeg 找不到 / 探测时长或抽帧失败 / 输出为空 → 返回 null，
// 调用方（qq_get_message_images）按原样把 gif 塞回 image block。
//
// 临时文件放在 %TEMP%\vision-gif-XXXXXX\（in.gif + grid.png），无论成败都删。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

/** 给模型看的一行说明，放在九宫格图片前面。 */
export const GIF_GRID_NOTE = '[GIF 九宫格] 按时间顺序：左上→右，先第一行后第二行；9 帧均匀取自整段动图。';

const FRAMES = 9; // 3×3
const CELL = 360; // 单帧最大边
const PADDING = 4; // 格子间距（白边）
const PIPELINE_TIMEOUT_MS = 45000;
const MAX_PNG_BYTES = 8 * 1024 * 1024;
// ffmpeg 只走 FFMPEG_PATH 或 PATH。不内置任何本机安装路径：
// 那会让别人装完只有作者机器能用，也会把目录结构写进公开仓库。

/**
 * 解析 ffmpeg 路径：FFMPEG_PATH（显式指定即不再回落，写错就按回退处理）
 * → 本机固定路径 → PATH 里的 ffmpeg。
 */
export function resolveFfmpeg() {
  const fromEnv = String(process.env.FFMPEG_PATH ?? '').trim();
  if (fromEnv) return fromEnv;
  return 'ffmpeg';
}

/** 从 `ffmpeg -i` 的 stderr 里解析时长（秒）；拿不到返回 0。 */
function parseDuration(text) {
  const match = /Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(String(text ?? ''));
  if (!match) return 0;
  const seconds = Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]);
  return Number.isFinite(seconds) && seconds > 0 ? seconds : 0;
}

async function probeDuration(ffmpeg, file) {
  try {
    const { stderr } = await execFileAsync(ffmpeg, ['-hide_banner', '-i', file], {
      timeout: 15000,
      windowsHide: true,
      maxBuffer: 4 * 1024 * 1024
    });
    return parseDuration(stderr);
  } catch (error) {
    // ffmpeg 只给输入不给输出时会以 1 退出，信息都在 stderr 里。
    return parseDuration(error?.stderr ?? '');
  }
}

function filterChain(fps) {
  return [
    `fps=${Number(fps).toFixed(6)}`,
    `scale=${CELL}:${CELL}:force_original_aspect_ratio=decrease`,
    `pad=${CELL}:${CELL}:(ow-iw)/2:(oh-ih)/2:color=white`,
    `tile=3x3:padding=${PADDING}:color=white`
  ].join(',');
}

/** 读 PNG 的 IHDR 宽高（不依赖图片库）。 */
function pngSize(buffer) {
  if (!buffer || buffer.length < 24) return null;
  if (buffer.readUInt32BE(0) !== 0x89504e47) return null;
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
}

/**
 * 把 GIF 渲染成 3×3 九宫格 PNG。
 *
 * @param {{data?: string, mimeType?: string, ffmpegPath?: string}} params
 *   data：GIF 的 base64；mimeType 只接受 image/gif（其它类型直接返回 null）；
 *   ffmpegPath：仅测试/特殊场景下覆盖解析结果。
 * @returns {Promise<null | {mimeType: 'image/png', data: string, width: number, height: number, bytes: number, duration: number, fps: number, note: string, ffmpeg: string}>}
 */
export async function renderGifGrid({ data, mimeType, ffmpegPath } = {}) {
  const mime = String(mimeType ?? '').toLowerCase();
  if (mime && mime !== 'image/gif') return null;
  const base64 = String(data ?? '').trim();
  if (!base64) return null;

  let buffer;
  try { buffer = Buffer.from(base64, 'base64'); } catch { return null; }
  if (!buffer.length) return null;

  const ffmpeg = String(ffmpegPath ?? '').trim() || resolveFfmpeg();
  if (!ffmpeg) return null;

  let dir = null;
  try {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vision-gif-'));
    const input = path.join(dir, 'in.gif');
    const output = path.join(dir, 'grid.png');
    fs.writeFileSync(input, buffer);

    const duration = await probeDuration(ffmpeg, input);
    const fps = duration > 0 ? Math.min(30, Math.max(0.01, FRAMES / duration)) : 1;

    const render = async (value) => {
      try { fs.rmSync(output, { force: true }); } catch {}
      await execFileAsync(ffmpeg, [
        '-y', '-hide_banner', '-loglevel', 'error', '-nostdin',
        '-i', input,
        '-vf', filterChain(value),
        '-frames:v', '1',
        output
      ], { timeout: PIPELINE_TIMEOUT_MS, windowsHide: true, maxBuffer: 8 * 1024 * 1024 });
      try {
        const png = fs.readFileSync(output);
        return png.length ? png : null;
      } catch {
        return null;
      }
    };

    // 主尝试：按整段时长均匀取 9 帧；拿不到时长时按约定退化成 fps=1。
    // 出不了图（帧数不足 9、解码失败等）就回退给调用方，不拿非均匀抽帧冒充“均匀取自整段”。
    let png = null;
    try { png = await render(fps); } catch {}
    if (!png || png.length > MAX_PNG_BYTES) return null;

    const size = pngSize(png);
    if (!size) return null;
    return {
      mimeType: 'image/png',
      data: png.toString('base64'),
      width: size.width,
      height: size.height,
      bytes: png.length,
      duration,
      fps,
      note: GIF_GRID_NOTE,
      ffmpeg
    };
  } catch {
    return null;
  } finally {
    // 无论成功失败都清理临时目录（含 in.gif / grid.png）。
    if (dir) {
      try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
    }
  }
}
