// 能力路由器的一行诊断日志。沿用 probe.log 的落盘方式：先写文件，失败也绝不影响主流程。
import { appendFileSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

export function openCapabilityLog(config = {}) {
  const explicit = typeof config.capabilityLogFile === 'string' && !!config.capabilityLogFile;
  // node --test 的其它用例也会挂载 apply；没有显式路径时不要把测试输入写进真实
  // ~/.dsh。生产进程不设 NODE_TEST_CONTEXT，仍按默认位置落盘。
  if (!explicit && process.env.NODE_TEST_CONTEXT) return () => {};
  const folder = config.activityDir ?? join(process.env.DSH_HOME ?? join(homedir(), '.dsh'), 'companion-gate-test');
  const file = config.capabilityLogFile ?? join(folder, 'capability.log');
  let ready = false;
  return line => {
    try {
      if (!ready) { mkdirSync(dirname(file), { recursive:true }); ready = true; }
      appendFileSync(file, new Date().toISOString() + ' ' + line + '\n');
    } catch { ready = false; }
  };
}
