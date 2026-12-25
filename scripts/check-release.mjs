// This check supplements human review. It never reads runtime stores or prints
// matches. In a checkout it covers tracked and non-ignored untracked files.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readFile, readdir, lstat } from 'node:fs/promises';
import { posix, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const base=fileURLToPath(new URL('../',import.meta.url));
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
const local=name=>join(base,name);
const ignore=new Set(['node_modules','data','dist','site','.runtime','.venv','.git','__pycache__',
  '.local','temp','checks','test-results','playwright-report','verification','scripts/webview/bin','scripts/webview/obj']);
async function fromArchive(folder=''){
  const found=[];
  for(const entry of await readdir(local(folder),{withFileTypes:true})){
    const path=posix.join(folder,entry.name);
    if(ignore.has(path)||ignore.has(entry.name))continue;
    if(entry.isDirectory())found.push(...await fromArchive(path));
    else found.push(path);
  }
  return found;
}
const files=existsSync(local('.git'))?
  execFileSync('git',['ls-files','-z','--cached','--others','--exclude-standard'],{cwd:base})
    .toString().split('\0').filter(Boolean):await fromArchive();
const listing=new Set(files);
const root=new Set(['.gitignore','.gitattributes','.nvmrc','README.md','NOTICE.md','SECURITY.md','index.html',
  'package.json','package-lock.json','tsconfig.json','vite.config.ts','.github/workflows/verify.yml']);
const samples=new Set(['docs/samples/T2-guide.pdf','docs/samples/venue.json']);
const images=/^docs\/assets\/(?:terminal|guide|store|workspace|publish|engineering|kiosk)\.png$/;
const preset=/^public\/(?:lx-guide-[a-z]+\.webp|lx-studio-mark\.svg)$/;
const source=/^(?:src|server|showcase|media|tests|scripts)\/[\w./-]+\.(?:mjs|js|ts|tsx|mts|py|css|json|html|cfg|php|java|swift|xml|tpl|sql|go|sum|mod|in|lock|cs|csproj|Config|txt|md)$/;
const documents=/^docs\/[A-Z_]+\.md$/;
const blocked=/(^|\/)(?:node_modules|\.env(?:\..*)?|data|verification|backups?|dist|models?|secrets?|\.runtime|\.git|[.][.])(?:\/|$)|\.(?:log|sqlite\d*|bak|db|dump|zip|key|pem|exe|dll|pt|onnx|wasm|task|mp4|webm|mov|wav|mp3|tar|gguf|pfx|local|tflite|har)$/i;
const forbidden=[
  ['private path',/(?:[a-z]:[\\/](?:users|liveai|modelscope)[\\/]|\/(?:Users|home)\/[\w.-]+\/|\.gemini[/\\]|\.antigravity[/\\])/i],
  ['private key',/-----BEGIN (?:OPENSSH |RSA |EC |ENCRYPTED )?PRIVATE KEY-----/],
  ['service credential',/\b(?:github_pat_[\w]{22,}|gh[pousr]_[a-zA-Z0-9]{26,}|xox[baprs]-[\w-]{16,}|(?:AKIA|ASIA)[A-Z0-9]{16}|AIza[\w-]{35}|eyJ[a-zA-Z0-9_-]{18,}\.eyJ[a-zA-Z0-9_-]{8,}\.)/],
  ['credential in URI',/https?:\/\/[^\s\/:@]+:[^\s\/@]{5,}@/i],
  ['literal secret',/\b(?:api[_-]?key|access[_-]?token|client[_-]?secret|auth[_-]?token|private[_-]?key|password)\b["']?\s*[:=]\s*["'][a-zA-Z0-9+_/.=-]{16,}["']/i],
  ['session reference',/127\.0\.0\.1:\d+\/p\/[a-zA-Z0-9_-]{12,}/],
];
const findings=[];
const flag=(file,kind)=>findings.push(file+' ('+kind+')');
const portraits=[];
for(const file of [...listing].sort()){
  if(blocked.test(file)||!(root.has(file)||samples.has(file)||preset.test(file)||images.test(file)||source.test(file)||documents.test(file))){
    flag(file,'unapproved path');
    continue;
  }
  const info=await lstat(local(file));
  if(!info.isFile()||info.size>1_400_000){flag(file,'size or file type');continue;}
  const bytes=await readFile(local(file));
  if(preset.test(file)){
    portraits.push(bytes);
    if(file.endsWith('.webp')){
      if(bytes.subarray(8,12).toString()!=='WEBP'||/EXIF|XMP /.test(bytes.toString('latin1')))flag(file,'image metadata');
      continue;
    }
  }
  if(images.test(file)){
    if(bytes.readUInt32BE(0)!==0x89504e47||/eXIf|iTXt|tEXt|zTXt/.test(bytes.toString('latin1')))flag(file,'screenshot metadata');
    continue;
  }
  if(file.endsWith('.pdf')){
    if(digest(bytes)!=='5df7e4e9e38cdb768fdcabd5b0830791f32f63b2193952875fa7c2ba20fb13c2')flag(file,'sample PDF changed');
    continue;
  }
  const text=bytes.toString('utf8');
  if(text.includes('\0'))flag(file,'binary data');
  for(const [reason,re] of forbidden)if(re.test(text))flag(file,reason);
  if(file!=='scripts/check-m4-privacy.mjs'&&/\b(?:[sr]k_(?:test|live)_[\w-]{14,}|sk-(?:proj-)?[\w-]{20,}|Bearer [\w.~-]{19,})/.test(text))flag(file,'provider token');
  for(const [,domain] of text.matchAll(/[a-z0-9._+-]+@([a-z0-9.-]+\.[a-z]{2,28})\b/gi)){
    if(!/(?:^|\.)(?:invalid|test|example\.(?:com|net|org))$/i.test(domain))flag(file,'non-example email');
  }
  if(file.endsWith('.md')){
    for(const [,href] of text.matchAll(/\]\(([^)\s]+)\)/g)){
      const path=href.split('#')[0];
      if(!path||/^https:\/\//.test(path)||/^http:\/\/(?:localhost|127\.0\.0\.1):/.test(path))continue;
      const name=posix.join(posix.dirname(file),path);
      if(!listing.has(name))flag(file,'missing link to '+name);
    }
  }
}

assert.equal(portraits.length,13);
assert.equal(digest(Buffer.concat(portraits)),'32cd67384a3a9c6b75368e7465e771f0efb001ff7077ad434e0411b982fb971a','Review preset assets');
const outputs=(await readdir(local('site'))).sort();
assert.deepEqual(outputs,['.nojekyll','index.html'],'Publish only the standalone page');
const html=await readFile(local('site/index.html'),'utf8');
const inline=Array.from(html.matchAll(/<script>([\s\S]*?)<\/script>/g));
assert.equal(inline.length,1);
const cspHash=createHash('sha256').update(inline[0][1]).digest('base64');
assert(html.includes("script-src 'sha256-"+cspHash+"'"));
assert(html.includes("default-src 'none'"));
assert(!/<(?:script|iframe|audio|video)\b[^>]*\bsrc=/i.test(html));
assert(!/sourceMappingURL|localhost:\d{4}|\/api\/workspace|LIVEX_MEDIA_KEY|\.livex-runtime|\.sqlite/.test(html));
assert(html.includes('蓝鲸七号')&&html.includes('react-dom')&&html.includes('Three.js'),'Check bundled notices and sample');
assert(Buffer.byteLength(html)<1_500_000,'Review single-file size');
for(const [reason,re] of forbidden)if(re.test(html))flag('site/index.html',reason);
if(findings.length)throw Error('Review release inputs:\n'+findings.join('\n'));
console.log('Release guard passed for '+listing.size+' files. Static HTML SHA-256 '+digest(html));
