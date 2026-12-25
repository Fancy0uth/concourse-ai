// Browser-test fixtures only. This never touches a physical camera or a microphone.
const accelerated = process.argv.includes('--gpu') || process.env.LIVEX_FIT_GPU === '1';
export const fittingBrowserArgs = [
  ...(accelerated ? ['--enable-gpu', '--force-high-performance-gpu'] : ['--use-angle=swiftshader']),
  '--use-fake-device-for-media-stream',
];

// Record device labels and counts only. No source pixels or coordinates.
export async function verifyFittingDevice(page, label, legs = false) {
  const start = Date.now();
  if (accelerated) {
    await page.waitForFunction(({ label, legs }) => {
      const c = document.querySelector('canvas[aria-label="' + label + '"]');
      const phase = window.fitDevices;
      return c?.dataset.surface === 'mesh' && phase.pose === 'GPU' &&
        (legs || (phase.layers === 'GPU' && phase.masks > 0 && c.dataset.occlusion === 'layers'));
    }, { label, legs }, { timeout: 30000 });
  }
  const info = await page.evaluate(() => window.fitDevices);
  console.log('Fitting devices', label, JSON.stringify(info), 'waited', Date.now() - start, 'ms');
  return info;
}

export async function syntheticCamera(p, pose = '') {
  if (pose) await p.addInitScript(() => {
    const seen = window.fitDevices = { CPU: 0, GPU: 0, masks: 0 };
    window.Worker = class extends window.Worker {
      constructor(...args) {
        super(...args);
        this.addEventListener('message', ({ data }) => {
          const r = data?.result;
          if (!['GPU', 'CPU'].includes(r?.poseDevice) || r.points?.length !== 1) return;
          seen.pose = r.poseDevice;
          seen[r.poseDevice]++;
          seen.layers = r.layerDevice;
          if (r.mask) seen.masks++;
        });
      }
    };
  });
  await p.addInitScript(
    ({ pose }) => {
      window.inputMode = 'denied';
      window.tracks = [];
      navigator.mediaDevices.getUserMedia = async ({ video, audio }) => {
        if (!video || audio || window.inputMode === 'denied')
          throw new DOMException('No fixture', 'NotAllowedError');
        const img = new Image();
        img.src = '/lx-guide-lan.webp';
        await img.decode();
        const body = new Image();
        if (pose) {
          body.src = 'data:image/jpeg;base64,' + pose;
          await body.decode();
        }
        const canvas = document.createElement('canvas');
        canvas.width = 864;
        canvas.height = 648;
        const ctx = canvas.getContext('2d');
        const stream = canvas.captureStream(18),
          track = stream.getVideoTracks()[0];
        window.tracks.push(track);
        function draw() {
          if (track.readyState !== 'live') return;
          if (window.inputMode === 'frozen') {
            setTimeout(draw, 55);
            return;
          }
          ctx.fillStyle = '#222';
          ctx.fillRect(0, 0, 864, 648);
          switch (window.inputMode) {
            case 'two':
              ctx.drawImage(img, 0, 30, 432, 576);
              ctx.drawImage(img, 432, 30, 432, 576);
              break;
            case 'one':
              ctx.drawImage(img, 0, -65, 864, 1152);
              break;
            case 'pose':
              ctx.drawImage(body, 0, 35, 864, 577);
              break;
            case 'side':
              ctx.drawImage(body, 100, 35, 864, 577);
              break;
            case 'pair':
              ctx.drawImage(body, 207, 100, 586, 567, 0, 90, 432, 418);
              ctx.drawImage(body, 207, 100, 586, 567, 432, 90, 432, 418);
              break;
            case 'farPair':
              ctx.drawImage(body, 0, 120, 432, 290);
              ctx.drawImage(body, 432, 120, 432, 290);
              break;
            case 'product':
              if (window.productPhoto) ctx.drawImage(window.productPhoto, 108, 0, 648, 648);
              break;
          }
          setTimeout(draw, 55);
        }
        draw();
        return stream;
      };
    },
    { pose }
  );
}
export const mode = (p, kind) =>
  p.evaluate((k) => {
    window.inputMode = k;
  }, kind);
export const released = (p) => p.waitForFunction(() => window.tracks.every((t) => t.readyState === 'ended'));

export async function trialStock(a) {
  const source =
    'sku,name,category,price,qty,size,aisle,highlight,family,color,tint,barcode\n' +
    'BAY-BLUE,海岸蓝球衣,服装,239.90,6,M,东区 2F,轻量透气,JERSEY,海蓝,#1255AE,6901234567892\n' +
    'BAY-BLUE,海岸蓝球衣,服装,239.90,3,L,东区 2F,轻量透气,JERSEY,海蓝,#1255AE,6901234567892\n' +
    'BAY-RED,海岸红球衣,服装,259.00,4,L,东区 2F,训练系列,JERSEY,枣红,#ae2540,';
  const req = {
    source,
    store: '北岸测试店',
    sample: true,
    revision: (await a.request('catalog')).profile.revision,
  };
  const pre = await a.request('catalog/import', req);
  await a.request('catalog/import', { ...req, preview: pre.preview, confirm: true });
}
export async function productImage(p, kind) {
  const base64 = await p.evaluate((k) => {
    const c = document.createElement('canvas');
    c.width = c.height = 720;
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#f7f7f7';
    ctx.fillRect(0, 0, 720, 720);
    if (k === 'shirt' || k === 'query' || k === 'red') {
      if (k === 'query') {
        ctx.translate(29, -17);
        ctx.rotate(0.044);
      }
      ctx.fillStyle = k === 'red' ? '#ae2540' : '#1255AE';
      ctx.fill(
        new Path2D(
          'M140 118 L285 70 Q355 180 435 70 L580 118 L666 264 L550 321 L529 282 L540 642 L180 642 L191 282 L170 321 L54 264 Z'
        )
      );
      ctx.fillStyle = 'white';
      ctx.fillRect(180, 578, 360, 12);
      ctx.fillRect(180, 611, 360, 18);
      ctx.font = 'bold 172px Arial';
      ctx.fillText('21', 260, 420);
      ctx.font = 'bold 50px Arial';
      ctx.fillText('NORTH', 268, 238);
    } else if (k === 'barcode' || k === 'unknown') {
      const digits = k === 'barcode' ? '6901234567892' : '4006381333931';
      const left = [
        '0001101',
        '0011001',
        '0010011',
        '0111101',
        '0100011',
        '0110001',
        '0101111',
        '0111011',
        '0110111',
        '0001011',
      ];
      const parity = digits[0] === '6' ? 'LGGGLL' : 'LGLLGG';
      const flip = (str) => str.replace(/[01]/g, (v) => (v === '1' ? '0' : '1'));
      let bars = '101';
      for (let i = 1; i <= 6; i++) {
        const bits = left[+digits[i]];
        bars += parity[i - 1] === 'L' ? bits : flip([...bits].reverse().join(''));
      }
      bars += '01010';
      for (let i = 7; i < digits.length; i++) bars += flip(left[+digits[i]]);
      bars += '101';
      ctx.fillStyle = 'black';
      for (let i = 0; i < bars.length; i++) if (bars[i] === '1') ctx.fillRect(75 + i * 6, 110, 6, 420);
      ctx.font = '52px monospace';
      ctx.fillText(digits, 140, 609);
    }
    return c.toDataURL('image/png').split(',')[1];
  }, kind);
  return { name: kind + '.png', mimeType: 'image/png', buffer: Buffer.from(base64, 'base64') };
}
