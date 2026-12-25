// Pure scoring shared by two callers. Only supply passages already filtered to
// the current audience. The server checks each document again after embedding.
const clean = s => s.normalize('NFKC').toLowerCase();
const compact = s => clean(s).replace(/[^\p{L}\p{N}]/gu, '');
const stop = new Set('请问 一下 这个 那个 怎么 如何 什么 哪些 多少 需要 是否 可以 在哪 哪里 哪儿 哪边 里面 有什 一些 哪个 的是 的话 能否 请给 请教 我想 告诉 你好 想问 请帮 帮我 what how when where the are for can you and does is it to my do'.split(' '));

export function terms(text) {
  const out = new Map();
  const add = key => { if (key && !stop.has(key)) out.set(key, (out.get(key) || 0) + 1); };
  for (const word of clean(text).match(/[\u3400-\u9fff]+|[a-z0-9]+/g) || []) {
    if (/^[a-z0-9]/.test(word)) {
      if (word.length > 1) add(word);
    } else {
      for (let i = 1; i < word.length; i++) add(word.slice(i - 1, i + 1));
    }
  }
  return out;
}

export function split(pages) {
  const chunks = [];
  for (let p = 0; p < pages.length; ++p) {
    const text = pages[p].trim();
    let start = 0;
    while (start < text.length) {
      let end = start + 380;
      if (end < text.length) {
        const window = text.slice(start, end);
        const cut = Math.max(...['。', '\n', '.', '！', '？', ' '].map(t => window.lastIndexOf(t)));
        if (cut >= 200) end = start + cut + 1;
      }
      const body = text.slice(start, end).trim();
      if (body) chunks.push({ page: p + 1, text: body });
      if (end >= text.length) break;
      start = end - 48;
    }
  }
  return chunks;
}

// Preserve instructions from a *single authorized passage*. A numbered guide
// often ranks a short heading ahead of the actual steps. Never stitch pages.
function processGuide(sentences,best,query){
  if(!/如何|怎么|流程|步骤|办理方式|\bhow (?:do|can|to)\b/i.test(query) ||
    /在哪里|在哪|怎么走|怎么去|位置|几[时点]|多少|编号|口令|密码|费用|价格/.test(query))return;
  const headings=[];
  for(const [i,line] of sentences.entries()){
    if(/^\d+\s*\/\s*\d+$/.test(line))continue;
    const hit=line.match(/^(?:步骤\s*)?0?([1-9]\d?)[.．、)）\s]\s*\S/);
    if(hit)headings.push({n:Number(hit[1]),i});
  }
  if(headings.length<2||headings.length>8||headings.some((h,j)=>h.n!==j+1))return;
  const start=headings[0].i;
  const intro=sentences[start-1];
  if(best.i>headings.at(-1).i+2)return;
  const parts=[];
  if(intro&&/[。！？.!?]$/.test(intro)&&intro.length<100)parts.push(intro);
  for(const [j,h] of headings.entries()){
    const heading=sentences[h.i];
    if(/[。！？.!?]$/.test(heading)){parts.push(heading);continue;}
    const first=sentences[h.i+1];
    if(!first||!/[。！？.!?]$/.test(first))return;
    parts.push(first);
    const next=sentences[h.i+2];
    if(h.i+2<(headings[j+1]?.i??sentences.length)&&next&&/[。！？.!?]$/.test(next))parts.push(next);
  }
  const result=parts.join('\n');
  return result.length<=240?result:undefined;
}
function excerpt(text, queryTerms,query) {
  const sentences = text.split(/(?<=[。！？；\n])|(?<=[.!?])\s+/).map(s => s.trim()).filter(Boolean);
  const weight = line => [...terms(line).keys()].filter(x => queryTerms.has(x)).length;
  // Prefer a sentence over a page header when the same terms occur in both.
  const ranked = sentences.map((line, i) => ({ i, line, score: weight(line), sentence: /[。！？；.!?]$/.test(line) }));
  const best = ranked.sort((a, b) => b.score - a.score || Number(b.sentence) - Number(a.sentence))[0];
  if (!best || !best.score) return text.slice(0, 240);
  const procedure=processGuide(sentences,best,query);
  if(procedure)return procedure;
  if (best.line.length < 16 && !best.sentence) {
    const body = sentences.slice(best.i + 1, best.i + 5).find(s => /[。！？；.!?]$/.test(s));
    if (body) return body.slice(0, 240);
  }
  return best.line.slice(0, 240);
}

export function rankPassages({ corpus, query, tokens = terms(query), sku, visible, similarity }) {
  if (!tokens.size || !corpus.length) return [];
  const weights = new Map();
  for (const t of tokens.keys()) {
    const df = corpus.filter(row => row.frequencies.has(t)).length;
    weights.set(t, Math.log(1 + (corpus.length - df + 0.5) / (df + 0.5)));
  }
  const total = [...weights.values()].reduce((a, b) => a + b, 0) || 1;
  const avg = corpus.reduce((n, row) => n + row.frequencies.size, 0) / corpus.length || 1;
  const hits = [];
  for (const { doc, chunk, index, frequencies, header } of corpus) {
    if (!visible(doc)) continue;
    let score = 0, matches = 0, tagScore = 0;
    for (const [t, idf] of weights) {
      const tf = frequencies.get(t) || 0;
      if (tf) {
        matches++;
        score += idf * tf * 2.2 / (tf + 1.2 * (0.25 + 0.75 * frequencies.size / avg));
      }
      if (header.has(t)) tagScore += idf;
    }
    const exact = compact(query).length >= 3 && compact(chunk.text).includes(compact(query));
    const comparison = similarity?.(doc, chunk);
    const hybrid = comparison !== undefined;
    const semantic = comparison ?? 0;
    const lexical = Math.min(1, (score + tagScore * 0.25) / total);
    if (!exact && matches === 0 && tagScore / total < 0.6 && semantic < 0.71) continue;
    if (!exact && matches < 2 && lexical < 0.15 && semantic < 0.56) continue;
    const rank = (hybrid ? lexical * 0.60 + Math.max(0, semantic - 0.32) * 0.90 : lexical * 0.82)
      + (exact ? 0.4 : 0) + (doc.skuScope && doc.skuScope === sku ? 0.07 : 0);
    if (!exact && rank < 0.22) continue;
    hits.push({
      id: doc.id, title: doc.title, category: doc.category, sourceType: doc.sourceType,
      page: doc.sourceType === 'pdf' ? chunk.page : undefined, content: chunk.text,
      sheet: doc.sourceType === 'xlsx' ? chunk.page : undefined, section: index + 1,
      quote: doc.skuScope === sku && sku && !doc.chunks && chunk.text.length <= 240 && doc.sourceType === 'doc'
        ? chunk.text : excerpt(chunk.text, tokens,query), confidence: Number(Math.min(1, rank).toFixed(3)),
      ocr: !!doc.ocrPages?.includes(chunk.page),
      method: hybrid ? 'hybrid' : 'keyword',
    });
  }
  const seen = new Set();
  return hits.sort((a, b) => b.confidence - a.confidence).filter(hit => {
    const key = hit.id + '/' + (hit.page ?? hit.sheet);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  }).slice(0, 3);
}
