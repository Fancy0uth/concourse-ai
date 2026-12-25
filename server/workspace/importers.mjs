import yauzl from 'yauzl';
import { SaxesParser } from 'saxes';
import { Parser } from 'htmlparser2';
import { check, Problem } from './base.mjs';

const MAX_XML = 6 * 1024 * 1024;
const MAX_TEXT = 220000;
export async function office(raw, type) {
  const wanted =
    type === 'docx' ? /^word\/document\.xml$/ : /^xl\/(?:sharedStrings|worksheets\/sheet\d+)\.xml$/;
  const entries = new Map();
  try {
    const zip = await new Promise((resolve, reject) =>
      yauzl.fromBuffer(raw, { lazyEntries: true, validateEntrySizes: true }, (err, file) =>
        err ? reject(err) : resolve(file)
      )
    );
    let count = 0,
      size = 0;
    try {
      await new Promise((resolve, reject) => {
        zip.once('end', resolve);
        zip.once('error', reject);
        zip.on('entry', (entry) => {
          if (++count > 1200 || entry.isEncrypted()) return reject(Error('invalid'));
          if (!wanted.test(entry.fileName)) return zip.readEntry();
          if (entries.has(entry.fileName) || entries.size >= 50 || size + entry.uncompressedSize > MAX_XML)
            return reject(Error('limit'));
          zip.openReadStream(entry, (err, stream) => {
            if (err) return reject(err);
            const buffers = [];
            stream.on('error', reject);
            stream.on('data', (part) => {
              size += part.length;
              if (size > MAX_XML) {
                stream.destroy();
                reject(Error('oversize'));
                return;
              }
              buffers.push(part);
            });
            stream.once('end', () => {
              entries.set(entry.fileName, Buffer.concat(buffers).toString('utf8'));
              zip.readEntry();
            });
          });
        });
        zip.readEntry();
      });
    } finally {
      zip.close();
    }
    const read = (xml, open, text, close) => {
      const sax = new SaxesParser({ xmlns: false });
      const tag = (node) => node.name.split(':').at(-1);
      const stop = () => {
        throw Error('unsupported xml');
      };
      let depth = 0;
      sax.on('doctype', stop);
      sax.on('error', stop);
      sax.on('opentag', (n) => {
        if (++depth > 100) stop();
        open(tag(n), n.attributes);
      });
      sax.on('text', text);
      sax.on('closetag', (n) => {
        depth--;
        close(tag(n));
      });
      sax.write(xml).close();
    };
    if (type === 'docx') {
      let body = '',
        inside = false;
      read(
        entries.get('word/document.xml'),
        (name) => {
          if (name === 't') inside = true;
          if (name === 'tab') body += '\t';
          if (name === 'br') body += '\n';
        },
        (text) => {
          if (inside) body += text;
        },
        (name) => {
          if (name === 't') inside = false;
          if (name === 'p' || name === 'tr') body += '\n';
        }
      );
      return [body];
    }
    const shared = [];
    let inText = false,
      cell = '',
      used = 0;
    if (entries.has('xl/sharedStrings.xml'))
      read(
        entries.get('xl/sharedStrings.xml'),
        (name) => {
          if (name === 't') inText = true;
          if (name === 'si') cell = '';
        },
        (text) => {
          if (inText) cell += text;
        },
        (name) => {
          if (name === 't') inText = false;
          if (name === 'si') shared.push(cell);
        }
      );
    return [...entries.keys()]
      .filter((k) => k.includes('/worksheets/'))
      .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))
      .map((file) => {
        let output = '',
          mode = '',
          formula = false;
        read(
          entries.get(file),
          (n, attrs) => {
            if (n === 'c') {
              cell = '';
              mode = attrs.t;
              formula = false;
            }
            if (n === 'f') formula = true;
            if (n === 'v' || n === 't') inText = true;
          },
          (text) => {
            if (inText) cell += text;
          },
          (n) => {
            if (n === 'v' || n === 't') inText = false;
            if (n === 'c' && !formula) {
              const value = mode === 's' ? shared[Number(cell)] || '' : cell;
              used += value.length + 1;
              if (used > MAX_TEXT) throw Error('limit');
              output += value + '\t';
            }
            if (n === 'row') output += '\n';
          }
        );
        return output;
      });
  } catch {
    throw new Problem(422, '文档无法解析。请检查文件类型、加密状态和解压后的大小。');
  }
}

export async function readSource(source) {
  // The full destination is selected from server configuration, without client
  // host/path substitution. Never relay headers, follow redirects or load assets.
  check(source, 403, '请选择管理员已允许的来源。');
  let body = '';
  try {
    const res = await fetch(source.url, {
      redirect: 'error',
      signal: AbortSignal.timeout(6000),
      headers: { Accept: 'text/plain,text/html,application/json' },
    });
    const mime = res.headers.get('content-type')?.split(';')[0];
    if (!res.ok || !['text/html', 'text/plain', 'application/json'].includes(mime)) throw Error('format');
    const decoder = new TextDecoder('utf-8', { fatal: true });
    let size = 0;
    for await (const chunk of res.body) {
      size += chunk.length;
      if (size > 1048576) throw Error('limit');
      body += decoder.decode(chunk, { stream: true });
    }
    body += decoder.decode();
    if (mime === 'text/plain') return [body];
    if (mime === 'application/json') {
      // Zendesk Help Center's public article and article-list envelopes. Never
      // follow next_page, links or credentials from remote content.
      const data = JSON.parse(body);
      const list = data.article ? [data.article] : data.articles;
      if (!Array.isArray(list) || !list.length || list.length > 100 || data.next_page || data.meta?.has_more)
        throw Error('one complete page required');
      return list.map((article) => {
        if (
          typeof article.title !== 'string' ||
          typeof article.body !== 'string' ||
          article.draft !== false ||
          article.outdated === true ||
          article.user_segment_id != null ||
          article.user_segment_ids?.length
        )
          throw Error('not public');
        const value = plainHtml(article.body).trim();
        if (!value) throw Error('missing article');
        return article.title + '\n' + value;
      });
    }
    return [plainHtml(body)];
  } catch {
    throw new Problem(502, '授权来源未返回完整的公开内容，请核对地址、可见范围与分页。');
  }
}
function plainHtml(body) {
  let hidden = 0,
    text = '';
  const skip = new Set(['script', 'style', 'nav', 'template', 'svg', 'iframe', 'noscript', 'head']);
  new Parser({
    onopentag(name) {
      if (skip.has(name)) hidden++;
    },
    onclosetag(name) {
      if (skip.has(name)) hidden--;
      if (!hidden && ['p', 'h1', 'h2', 'li', 'tr', 'br'].includes(name)) text += '\n';
    },
    ontext(value) {
      if (!hidden) text += value;
    },
  }).end(body);
  return text;
}
