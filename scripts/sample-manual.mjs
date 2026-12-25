// The only document allowed into the static build is the checked-in example.
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { parsePdf, split } from '../server/knowledge.mjs';

export async function sampleManual() {
  const data = await readFile(new URL('../docs/samples/T2-guide.pdf', import.meta.url));
  const digest = createHash('sha256').update(data).digest('hex');
  if (digest !== '5df7e4e9e38cdb768fdcabd5b0830791f32f63b2193952875fa7c2ba20fb13c2') {
    throw Error('Sample PDF changed. Review the document before including it in any public build.');
  }
  const { pages, reviewPages } = await parsePdf(data);
  if (pages.length !== 4 || pages[3] || !pages[1].includes('蓝鲸七号')) {
    throw Error('Expected three text pages and one scan. Check the sample PDF and extraction configuration.');
  }
  const chunks = split(pages);
  const fingerprint = createHash('sha256').update(JSON.stringify([pages, 'ALL', 'public', 'T2'])).digest('hex');
  return {
    id: 'kb-quickstart-t2', tenant: 'local-studio', title: 'T2 旅客服务手册',
    category: 'PDF 手册', audience: 'public', venue: 'T2', skuScope: 'ALL',
    sourceType: 'pdf', tags: [], fingerprint, pageCount: pages.length,
    emptyPages: 1, ocrPages: [], reviewPages, index: 'keyword', chunks,
    content: chunks[0].text, updatedAt: '2026-12-25T00:00:00Z',
  };
}
