import { publication, publicAddress } from './entry';
import { request } from './visit';

const base64 = (bytes: Uint8Array) => {
  let str = '';
  for (let i = 0; i < bytes.length; i += 8192) str += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(str);
};

// Only the final card leaves the browser, sealed with a one-time key. Neither the
// raw camera frame nor the AES key is sent to the application server.
export async function shareCard(jpeg: Blob, secret: string) {
  if (!crypto.subtle) throw Error('加密传输需要 HTTPS 或 localhost。');
  const key = crypto.getRandomValues(new Uint8Array(32));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const aes = await crypto.subtle.importKey('raw', key, 'AES-GCM', false, ['encrypt']);
  const bytes = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, aes, await jpeg.arrayBuffer());
  const sealed = new Uint8Array(12 + bytes.byteLength);
  sealed.set(iv);
  sealed.set(new Uint8Array(bytes), 12);
  const data = await request<{code: string; until: number}>('moment', secret, { consent: true, sealed: base64(sealed) });
  const part = base64(key).replaceAll('/', '_').replaceAll('+', '-').replace(/=+$/, '');
  return { ...data, secret, href: publicAddress + '#moment=' + data.code + '.' + part };
}

export function revokeCard(data: { code: string; secret: string }) {
  return request('moment-delete', data.secret, { code: data.code }).catch(() => {});
}

export async function claimCard() {
  const value = new URLSearchParams(location.hash.slice(1)).get('moment') || '';
  if (!crypto.subtle) throw Error('请通过 HTTPS 或 localhost 领取照片。');
  if (!/^[\w-]{43}\.[\w-]{43}$/.test(value)) throw Error('照片已领取或已失效。');
  const [code, secret] = value.split('.');
  history.replaceState(null, '', '?moment=received');
  const resp = await fetch(publication + '/api/visit/moment-claim', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, cache: 'no-store',
    body: JSON.stringify({ code }),
  });
  if (!resp.ok) throw Error('照片已领取或已失效。');
  const key = Uint8Array.from(atob(secret.replaceAll('_', '/').replaceAll('-', '+') + '='), c => c.charCodeAt(0));
  const sealed = new Uint8Array(await resp.arrayBuffer());
  const aes = await crypto.subtle.importKey('raw', key, 'AES-GCM', false, ['decrypt']);
  const jpeg = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: sealed.slice(0, 12) }, aes, sealed.slice(12));
  return new Blob([jpeg], { type: 'image/jpeg' });
}

export async function captureCard(video: HTMLVideoElement,place?:string) {
  if (!video.videoWidth || !video.videoHeight) throw Error('请等相机画面就绪。');
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d')!;
  canvas.width = 960;
  canvas.height = 960;
  ctx.fillStyle = '#f5f3e9';
  ctx.fillRect(0, 0, 960, 960);
  const scale = Math.max(896 / video.videoWidth, 720 / video.videoHeight);
  const w = 896 / scale, h = 720 / scale;
  ctx.save();
  ctx.translate(928, 32);
  ctx.scale(-1, 1);
  ctx.drawImage(video, (video.videoWidth - w) / 2, (video.videoHeight - h) / 2, w, h, 0, 0, 896, 720);
  ctx.restore();
  ctx.fillStyle = '#102f43';
  ctx.font = 'bold 51px sans-serif';
  ctx.fillText(place||'旅途愉快', 44, 845, 670);
  ctx.font = '24px sans-serif';
  ctx.fillText((place?'MOMENTS':'BON VOYAGE')+'   /   ' + new Date().toLocaleDateString('zh-CN'), 46, 904);
  ctx.strokeStyle = '#126e67';
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.arc(834, 854, 72, 0, 2 * Math.PI);
  ctx.stroke();
  ctx.fillStyle = '#126e67';
  ctx.textAlign = 'center';
  ctx.font = 'bold 42px sans-serif';
  ctx.fillText(place?'LX':'T2', 834, 860);
  ctx.font = '17px sans-serif';
  ctx.fillText('L I V E X', 834, 891);
  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(blob => {
      canvas.width = canvas.height = 0;
      if (blob) resolve(blob);
      else reject(Error('无法生成照片，请重试。'));
    }, 'image/jpeg', 0.9);
  });
}
