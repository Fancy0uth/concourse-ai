import assert from 'node:assert/strict';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { browserLab, click, has, btn, capture, noOverflow } from './m4-browser-kit.mjs';
import { endpointMap } from './m4-lab-kit.mjs';

await browserLab(
  async ({ f, page }) => {
    const a = f.client();
    await a.request('trial', {});
    const store = '北岸设计展厅';
    await a.request('organizations', { name: store });
    const { profile } = await a.request('catalog');
    const source =
      'sku,name,category,price,size,qty,aisle,family,finish\n' +
      'OAK-22,海岸单椅,家居,679,海水蓝,5,A01,CHAIR,#2565c7\n' +
      'OAK-22,海岸单椅,家居,679,珊瑚粉,3,A01,CHAIR,#eb736d\n' +
      'OAK-33,岛屿单椅,家居,815,深灰,0,A01,CHAIR,#4d4556\n' +
      'PINE-2,原野小几,家居,339,松木,6,A02,TABLE,#df9a65\n' +
      'MIST,和风立灯,家居,129,浅藤黄,2,A03,LAMP,#ffe0a0';
    const data = { source, revision: profile.revision, store, sample: true };
    for (const input of [
      source.replace('#eb736d', ''),
      source.replace('#eb736d', 'invalid'),
      source.replace('LAMP', 'SHOE'),
    ]) {
      await a.request('catalog/import', { ...data, source: input }, 400);
    }
    const { preview } = await a.request('catalog/import', data);
    await a.request('catalog/import', { ...data, preview, confirm: true });
    const studio = await a.request('studio');
    await a.request('preview', { revision: studio.revision, query: '怎么去展厅' });
    const release = await a.request('publish', {
      revision: studio.revision,
      note: '试验空间',
      channels: ['kiosk'],
      generations: { kiosk: 0 },
    });
    const k = await page('room', 1440, 1140);
    k.setDefaultTimeout(20000);
    await k.goto(f.origin + '/p/' + endpointMap(release).kiosk.token);
    await click(k, '空间搭配');
    const room = k.getByRole('region', { name: '空间体验' });
    await has(room, /北岸设计展厅/);
    assert.doesNotMatch(await k.locator('body').innerText(), /T2|B12|PUMA|星巴克/);
    const canvas = room.getByLabel('三维休息室', { exact: true });
    async function pixels() {
      const png = await loadImage(await canvas.screenshot());
      const ctx = createCanvas(480, 320).getContext('2d');
      ctx.drawImage(png, 0, 0, 480, 320);
      return ctx.getImageData(0, 0, 480, 320).data;
    }
    await has(room, /海岸单椅 · 海水蓝/);
    const blue = await pixels();
    await click(room, '椅子换成珊瑚粉');
    await has(room, /海岸单椅 · 珊瑚粉/);
    const pink = await pixels();
    let changes = 0;
    for (let i = 0; i < pink.length; i += 4)
      if (blue[i + 2] > blue[i] + 30 && pink[i] > pink[i + 2] + 30) changes++;
    assert(changes > 400, 'Rendered fabric did not switch: ' + changes);
    await room.getByLabel('家具款式').selectOption('OAK-33');
    await has(room, /岛屿单椅 · 深灰/);
    assert(await btn(room, '选购同款').isDisabled());
    await click(room, '撤销');
    await has(room, /海岸单椅 · 珊瑚粉/);
    await click(room, '看看边几');
    await has(room, /原野小几 · 松木/);
    await click(room, '撤销');
    await has(room, /海岸单椅 · 珊瑚粉/);
    await capture(k, 'space-room');
    await click(room, '选购同款');
    const choice = k.getByLabel('门店商品');
    await choice.waitFor();
    assert.equal(await choice.inputValue(), 'OAK-22');
    assert.equal(await btn(k, '珊瑚粉 · 余 3').getAttribute('aria-pressed'), 'true');
    await click(k, '空间搭配');
    await has(room, /海岸单椅 · 海水蓝/);
    await k.setViewportSize({ width: 390, height: 844 });
    await noOverflow(k, '3D room');
    console.log(
      'Empty space → material import, tenant name, ' +
        changes +
        ' seat pixels recolored, distinct SKU, undo, out of stock and checkout selection verified.'
    );
  },
  { args: ['--use-angle=swiftshader'] }
);
