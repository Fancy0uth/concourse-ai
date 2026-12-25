import assert from 'node:assert/strict';
import { browserLab, navigate, click, has, btn, capture, noOverflow } from './m4-browser-kit.mjs';
import { endpointMap, guest } from './m4-lab-kit.mjs';
import { syntheticCamera, mode, released, productImage, trialStock } from './camera-kit.mjs';

await browserLab(
  async ({ page, f, faults }) => {
    const inspect = (p) =>
      p.context().on('request', (req) => {
        if (!req.url().startsWith(f.origin + '/') && !/^(data|blob):/.test(req.url()))
          faults.push('Unexpected network destination');
      });
    const a = f.client(),
      b = f.client();
    await a.request('trial', {});
    await b.request('trial', {});
    const endpoints = endpointMap(await a.request('studio'));
    await trialStock(a);
    const k = await page('vision-kiosk', 1440, 1050);
    inspect(k);
    await syntheticCamera(k);
    let starts = 0;
    k.on('request', (r) => {
      if (r.url().endsWith('/visit/start')) starts++;
    });
    await k.goto(f.origin + '/p/' + endpoints.kiosk.token);
    const consent = async () => {
      await click(k, '靠近唤醒');
      await click(k, '同意并开启本次感应');
    };
    await consent();
    await has(k, /相机未授权/);
    await released(k);
    await mode(k, 'two');
    await consent();
    await has(k, /检测到多人/);
    await k.waitForTimeout(1800);
    assert.equal(starts, 0);
    await mode(k, 'one');
    await has(k, /请停留片刻/);
    const first = Date.now();
    await has(k, /已唤醒 ·/);
    assert(Date.now() - first > 1120);
    assert.equal(starts, 1);
    await capture(k, 'presence');
    await mode(k, 'empty');
    await has(k, /请单人站在屏幕/);
    await released(k);
    await btn(k, '靠近唤醒').waitFor();
    assert.equal(starts, 1);
    console.log('Local presence, consent denial, multi-person suppression, dwell, departure reset passed.');
    const admin = await page('photo-admin');
    inspect(admin);
    const [name, value] = a.headers().cookie.split('=');
    await admin.context().addCookies([{ name, value, url: f.origin, httpOnly: true }]);
    await admin.goto(f.origin);
    await navigate(admin, 'catalog');
    await click(admin, /商品库存 · /);
    const row = admin.locator('tr').filter({ hasText: 'BAY-BLUE' });
    await click(row, /参考图/);
    const sample = await productImage(admin, 'shirt');
    let stored;
    admin.on('request', (r) => {
      if (r.url().endsWith('/catalog/reference')) stored = r.postDataJSON();
    });
    await admin.getByLabel('参考图文件').setInputFiles(sample);
    await has(admin, '已提取 1 张参考图特征');
    assert(await btn(admin, '保存参考图特征').isDisabled());
    await admin.locator('dialog input[type=text],dialog input:not([type])').first().fill('DEMO-ORIGINAL-1');
    await admin.locator('dialog input[type=checkbox]').check();
    await capture(admin, 'product-reference');
    await click(admin, '保存参考图特征');
    await has(row, '参考图 · 1');
    assert(stored?.vectors[0]?.length === 1368);
    assert(!JSON.stringify(stored).includes(sample.buffer.toString('base64').slice(0, 150)));
    const link = 'catalog/reference';
    await a.request(link, stored, 409);
    const next = { ...stored, revision: 1 };
    await a.request(link, { ...next, vectors: ['AA=='] }, 422);
    await a.request(link, { ...next, consent: false }, 422);
    await b.request(link, stored, 409);
    const staff = await f.member(a, 'employee');
    await staff.request(link, next, 403);
    const other = guest(f.origin, endpointMap(await b.request('studio')).web);
    await other.start();
    assert(!(await other.request('visual')).items.some((x) => x.vectors?.length));
    const denied = guest(f.origin, endpoints.web);
    await denied.start();
    await denied.act('handoff');
    await denied.request('visual', null, 409);
    console.log('Reference upload, revision, team and role boundaries, manual handoff checked.');
    const web = await page('image-finder', 390, 844);
    inspect(web);
    const sent = [];
    web.on('request', (r) => {
      if (r.postData()) sent.push(r.postData());
    });
    await web.goto(f.origin + '/p/' + endpoints.web.token);
    const upload = async (p, kind) => {
      const file = await productImage(p, kind);
      await p.getByLabel('选择商品照片').setInputFiles(file);
      await p
        .getByRole('dialog')
        .getByRole('status')
        .filter({ hasText: /条码不在|已识别|相似款|细节不足|无法识别|接近|没有把握|登记商品|没有读到/ })
        .waitFor();
    };
    await click(web, '拍照找商品');
    await upload(web, 'empty');
    await has(web, /细节不足/);
    await upload(web, 'unknown');
    await has(web, /条码不在本店/);
    await upload(web, 'barcode');
    await has(web, /条码已识别/);
    await web.locator('.finder-choice').filter({ hasText: 'BAY-BLUE' }).waitFor();
    await upload(web, 'query');
    await has(web, /相似款|接近/);
    await noOverflow(web, 'mobile photo selection');
    await capture(web, 'product-matching');
    await web.locator('.finder-choice').filter({ hasText: 'BAY-BLUE' }).click();
    await has(web, /查看商品 BAY-BLUE/);
    await has(web, /海岸蓝球衣/);
    assert(sent.every((s) => s.length < 1800 && !/base64|vectors|image\/|\.png/.test(s)));
    await click(k, '门店选购');
    await click(k, '拍照找商品');
    await mode(k, 'product');
    const barcode = await productImage(k, 'barcode');
    await k.evaluate(async (encoded) => {
      window.productPhoto = new Image();
      window.productPhoto.src = 'data:image/png;base64,' + encoded;
      await window.productPhoto.decode();
    }, barcode.buffer.toString('base64'));
    await click(k, '同意并开启相机');
    await click(k, '拍摄并识别');
    await has(k, /条码已识别/);
    await released(k);
    await k.locator('.finder-choice').click();
    assert.equal(await k.getByLabel('门店商品', { exact: true }).inputValue(), 'BAY-BLUE');
    await capture(k, 'product-scan');
    await a.request(link, { ...next, vectors: [], remove: true });
    await click(web, '拍照找商品');
    await upload(web, 'shirt');
    await has(web, /尚未登记商品参考图/);
    console.log(
      'Real MobileNet comparison with a rotated photo, empty input, EAN-13 camera + file, unknown code, local-only data, explicit selection and revocation passed.'
    );
  },
  { args: ['--use-angle=swiftshader', '--use-fake-device-for-media-stream'] }
);
