import {appendFileSync,mkdirSync} from 'node:fs';
import {join,dirname} from 'node:path';
import {homedir} from 'node:os';
export function openProbeLog(config) {
  const receipts = config.activityDir ?? join(process.env.DSH_HOME ?? join(homedir(), '.dsh'),
    'companion-gate-test', 'receipts');
  const file = config.probeLogFile ?? join(dirname(receipts), 'probe.log');
  let ready = false;
  return line => {
    try {
      if (!ready) { mkdirSync(dirname(file), { recursive:true }); ready = true; }
      appendFileSync(file, new Date().toISOString() + ' ' + line + '\n');
    } catch { ready = false; }
  };
}

