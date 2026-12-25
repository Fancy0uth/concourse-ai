import { readFile } from 'node:fs/promises';

// Read only the current audit, sample and acceptance tables for the report.
// Include text and known test artefacts. Never interpret markup as HTML or
// take a filesystem path from a table cell.
function plain(value) {
  return value
    .trim()
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replaceAll('`', '');
}
function rows(input, heading) {
  const body = input
    .replaceAll('\r\n', '\n')
    .split('## ' + heading + '\n')[1]
    ?.split(/\n##+ /)[0];
  if (!body) throw Error('对照文档中缺少 ' + heading);
  const data = body
    .split('\n')
    .filter((line) => line.startsWith('|'))
    .slice(2)
    .map((line) =>
      line
        .split('|')
        .slice(1, -1)
        .map((part) => part.trim())
    );
  if (!data.length || data.some((row) => row.length !== 3 || row.some((cell) => !cell))) {
    throw Error('验收表格内容不完整 ' + heading);
  }
  return data;
}
function cases(source, pattern) {
  const index = new Map();
  for (const line of source.split('\n')) {
    const [id, scenario, expected] = line.split('|').slice(1, -1).map(plain);
    if (!pattern.test(id)) continue;
    if (!scenario || !expected || index.has(id)) throw Error('无效或重复的验收编号 ' + id);
    index.set(id, { id, scenario, expected });
  }
  return index;
}

const local = 'compat/suite';
const media = 'compat-media/suite';
const aliases = new Map([
  ['m1', [local]],
  ['storage', [local]],
  ['demo-covers', [local]],
  ['demo-operations', [local]],
  ['commerce', [local]],
  ['routes', [local]],
  ['shop-ui', [local]],
  ['rtc', [media]],
  ['ui', [media]],
  ['devices', [media]],
  ['experiences', [local, media]],
  ['knowledge', ['knowledge', local, media]],
  ['conversation', ['conversation', media, 'compat-media/lam']],
]);

function mapCoverage(rows, index, fixes, keys) {
  const covered = new Set();
  const entries = rows.map(([title, scope, check]) => {
    const source = title.split('、').map((id) => {
      if (covered.has(id) || !index.has(id)) throw Error('无法唯一对应验收编号 ' + id);
      covered.add(id);
      return index.get(id);
    });
    const ids = fixes
      ? title === 'B7'
        ? [local]
        : check.split('、')
      : [...check.matchAll(/`([a-z0-9-]+)`/g)].map((match) => match[1]);
    const logs = [...new Set(fixes ? ids : ids.flatMap((id) => aliases.get(id) || [id]))];
    for (const key of logs) {
      if (!keys.has(key) || !/^[a-z0-9-]+(?:\/[a-z0-9-]+)?$/.test(key))
        throw Error('没有对应回归记录 ' + title + ' / ' + key);
    }
    if (!logs.length) throw Error('缺少回归依据 ' + title);
    return { title, scope: plain(scope), check: plain(check), source, logs };
  });
  const missing = [...index.keys()].filter((id) => !covered.has(id));
  if (missing.length) throw Error('未覆盖的验收编号 ' + missing.join('、'));
  return entries;
}

// The three public device categories, seven experiences, and six digital
// roles overlap. Keep them separate from the PRD and regression totals.
const taskNames = {
  终端: ['Hologram', 'Kiosk', 'QR Code'],
  体验: ['Navigate', 'TryOn', 'Spaces', 'Moments', 'Translate', 'Discover', 'Connect'],
  智能体: ['Phone', 'Discovery', 'Sales', 'Human Capital', 'Retention', 'Support'],
};
function publicTasks(parity, requirements, keys) {
  const remaining = new Set(
    Object.entries(taskNames).flatMap(([group, names]) => names.map((name) => group + ' · ' + name))
  );
  const labels = (text) => [...text.matchAll(/`([^`]+)`/g)].map((m) => m[1]);
  const data = rows(parity, '按官网名称复核').map(([title, scope, check]) => {
    if (!remaining.delete(title)) throw Error('官网名称不唯一或未登记 ' + title);
    const ids = labels(scope);
    if (!ids.length || new Set(ids).size !== ids.length || !ids.every((id) => requirements.has(id)))
      throw Error('官网对照中引用了无效验收编号 ' + title);
    const logs = [...new Set(labels(check).flatMap((name) => aliases.get(name) || [name]))];
    if (!logs.length || !logs.every((key) => keys.has(key))) throw Error('官网对照缺少对应回归记录 ' + title);
    return {
      title,
      scope: plain(scope),
      check: plain(check),
      source: ids.map((id) => requirements.get(id)),
      logs,
    };
  });
  if (remaining.size) throw Error('官网对照缺少 ' + [...remaining].join('、'));
  return data;
}

function descriptions(parity, heading) {
  return rows(parity, heading).map(([title, scope, check]) => ({
    title: plain(title),
    scope: plain(scope),
    check: plain(check),
  }));
}

export function mapAudit({ prd, findings, parity, verification }, keys) {
  const requirements = cases(prd, /^(?:G\d{2}|M[1-4]\.\d+)$/);
  const issues = cases(findings, /^[AB]\d+$/);
  if (!requirements.size || !issues.size) throw Error('未找到验收编号');
  return {
    tasks: publicTasks(parity, requirements, keys),
    simulations: descriptions(parity, '哪些界面仍有模拟数据'),
    replacements: descriptions(parity, '样例来源和替换方法'),
    requirements: mapCoverage(rows(parity, '按新版 PRD 逐项验收'), requirements, false, keys),
    fixes: mapCoverage(rows(verification, '修复索引'), issues, true, keys),
  };
}

export async function auditSources() {
  const [prd, findings, parity, verification] = await Promise.all(
    ['PRD', 'PARITY_AUDIT', 'PRODUCT_PARITY', 'VERIFICATION_PARITY'].map((name) =>
      readFile(new URL('../docs/' + name + '.md', import.meta.url), 'utf8')
    )
  );
  return { prd, findings, parity, verification };
}

// The offline template is derived from the same index. Leave the field
// outcome and proof empty, regardless of whether the local test passed.
export function fieldChecklist({ publicTasks, cases }) {
  const rows = [
    [
      '来源',
      '条目',
      'PRD 编号',
      '操作或复核任务',
      '验收条件',
      '本机证据与边界',
      '本机日志',
      '现场环境与版本',
      '现场结果',
      '证据编号',
      '复核日期',
    ],
    ...publicTasks.map((task) => [
      '官网',
      task.title,
      task.requirements.join('、'),
      task.scope,
      '按对应 PRD 编号逐项复核',
      task.check,
      task.logs.join('、'),
      '',
      '',
      '',
      '',
    ]),
    ...cases
      .filter(({ id }) => /^(?:G\d{2}|M[1-4]\.\d+)$/.test(id))
      .map((item) => [
        'PRD',
        item.scope,
        item.id,
        item.scenario,
        item.expected,
        item.check,
        item.logs.join('、'),
        '',
        '',
        '',
        '',
      ]),
  ];
  const field = (value) => {
    const text = value
      .replaceAll('\0', ' ')
      .replace(/[\r\n\t]/g, ' ')
      .trim();
    const prefix = /^[=+\-@＝＋－＠]/.test(text) ? "'" : '';
    return '"' + prefix + text.replaceAll('"', '""') + '"';
  };
  return '\uFEFF' + rows.map((row) => row.map(field).join(',')).join('\r\n') + '\r\n';
}
