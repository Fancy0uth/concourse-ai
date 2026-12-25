import { readFileSync } from 'node:fs';
import { mediaCall } from '../media.mjs';
import { check, limiter, pick } from './base.mjs';

export const guides = JSON.parse(
  readFileSync(new URL('../../media/guides.json', import.meta.url), 'utf8')
).map(({ id, name, role }) => ({ id, name, role, image: '/lx-guide-' + id + '.webp' }));
const pigments = ['hair', 'jacket', 'trim', 'accent'];
const previews = limiter(24, 60000);

export async function renderLook(actor, { look, styleAllowed }) {
  check(styleAllowed === true, 400, '需另行取得在指定渠道使用实时造型的授权。');
  check(
    look && typeof look === 'object' && !Array.isArray(look) && Object.keys(look).length === 7,
    400,
    '请检查三维造型参数。'
  );
  const style = {
    base: pick(
      look.base,
      guides.map((g) => g.id)
    ),
    uniform: pick(look.uniform, ['scarf', 'headset', 'crew', 'tie', 'knit']),
    glasses: pick(look.glasses, ['ink', 'gold', 'none']),
  };
  for (const key of pigments) {
    check(typeof look[key] === 'string' && /^#[0-9a-f]{6}$/i.test(look[key]), 400, '造型需要六位颜色值。');
    style[key] = look[key].toLowerCase();
  }
  previews(actor);
  // The server re-renders at submission. An operator cannot substitute a
  // different thumbnail for the review, even with a modified web client.
  const image = await mediaCall('preview-guide', { look: style }, 5000).catch(() => null);
  check(
    typeof image?.jpeg === 'string' && image.jpeg.length < 120000 && image.jpeg.startsWith('/9j/'),
    503,
    '无法预览三维造型，请启动 LAM 实时引擎，或仅提交静态封面。'
  );
  return { look: style, thumb: 'data:image/jpeg;base64,' + image.jpeg };
}
