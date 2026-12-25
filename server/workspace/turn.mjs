import { createHmac, randomBytes } from 'node:crypto';
import { isIPv4 } from 'node:net';
import { readFileSync, realpathSync, statSync } from 'node:fs';
import { isAbsolute, relative, sep } from 'node:path';
import { project } from '../../scripts/runtime.mjs';

export function turnConfig(value) {
  // Only the deployment operator can choose the relay. Never use a URL from an SDP request.
  const { url, ip, minPort, maxPort, secret, ttl = 1200 } = value ?? {};
  const match =
    typeof url === 'string' &&
    url.match(/^(turns?):([a-z0-9.-]{1,253}):([1-9]\d{0,4})\?transport=(udp|tcp)$/i);
  if (
    !match ||
    !match[2].split('.').every((x) => /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/i.test(x)) ||
    Number(match[3]) > 65535 ||
    (match[1].toLowerCase() === 'turns' && match[4].toLowerCase() !== 'tcp') ||
    !isIPv4(ip) ||
    ip === '0.0.0.0' ||
    ip === '255.255.255.255' ||
    !Number.isInteger(minPort) ||
    !Number.isInteger(maxPort) ||
    minPort < 1024 ||
    maxPort > 65535 ||
    maxPort < minPort ||
    !Number.isInteger(ttl) ||
    ttl < 300 ||
    ttl > 3600 ||
    typeof secret !== 'string' ||
    !/^[A-Za-z0-9_+/=-]{32,256}$/.test(secret)
  )
    throw Error('请检查 TURN 服务、IPv4 地址、端口段和限时凭据配置。');
  function issue() {
    const username = Math.floor(Date.now() / 1000) + ttl + ':' + randomBytes(16).toString('hex');
    const credential = createHmac('sha1', secret).update(username).digest('base64');
    return { urls: url.toLowerCase(), username, credential };
  }
  return Object.freeze({ issue, media: () => ({ ice: issue(), ip, minPort, maxPort }) });
}

export function readTurn(file) {
  if (!file) return;
  if (!isAbsolute(file)) throw Error('TURN 配置需要项目外的绝对路径。');
  const path = realpathSync(file);
  const local = relative(realpathSync(project), path);
  if (
    (!local.startsWith('..' + sep) && !isAbsolute(local)) ||
    !statSync(path).isFile() ||
    statSync(path).size > 4096
  )
    throw Error('TURN 配置需要项目外的受限文件。');
  try {
    return turnConfig(JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, '')));
  } catch {
    throw Error('TURN 配置文件无效，已取消启动。');
  }
}
