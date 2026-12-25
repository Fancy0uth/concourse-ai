import charts from '../../server/size-charts.json';

// Do not send accidental uploads to the workspace. The server independently
// checks the exact bytes, the requested styles and the import revision.
export async function checkedCharts(files: File[]) {
  const allowed = Object.values(charts);
  if (!files.length || files.length > allowed.length) throw Error('请选择 1 到 4 份原始 PDF。');
  if (!globalThis.crypto?.subtle) throw Error('请通过 HTTPS 或本机地址打开工作台以核验文件。');
  const seen = new Set<string>();
  const valid: string[] = [];
  for (const file of files) {
    const entries = allowed.filter(item => file.size === item.bytes);
    if (!entries.length) throw Error('文件大小与已核验的原表不符，请检查版本。');
    const raw = await file.arrayBuffer();
    const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', raw));
    const hex = Array.from(hash, n => n.toString(16).padStart(2, '0')).join('');
    if (!entries.some(item => hex === item.sha256)) throw Error('文件与已核验的原表不一致。请使用未修改的 PDF。');
    if (seen.has(hex)) throw Error('同一份规格表只需选择一次。');
    seen.add(hex);
    valid.push(btoa(String.fromCharCode(...new Uint8Array(raw))));
  }
  return valid;
}
