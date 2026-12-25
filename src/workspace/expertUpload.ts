async function pixels(file: File) {
  const bitmap = await createImageBitmap(file);
  try {
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    if (!ctx) throw Error('此浏览器无法读取图片。');
    canvas.width = 960;
    canvas.height = 540;
    ctx.fillStyle = 'white';
    ctx.fillRect(0, 0, 960, 540);
    const scale = Math.min(960 / bitmap.width, 540 / bitmap.height);
    const w = bitmap.width * scale,
      h = bitmap.height * scale;
    ctx.drawImage(bitmap, (960 - w) / 2, (540 - h) / 2, w, h);
    const data = ctx.getImageData(0, 0, 960, 540);
    return new Blob([new Uint8Array(data.data)]);
  } finally {
    bitmap.close();
  }
}

export async function expertUpload(params: Record<string, string>, file?: File) {
  const form = new FormData();
  for (const [key, value] of Object.entries(params)) form.append(key, value);
  if (file) {
    if (file.size > 12 * 1024 * 1024) throw Error('请选择 12 MB 以内的图片或视频。');
    if (!/^(image\/(jpeg|png|webp)|video\/(mp4|webm))$/.test(file.type)) throw Error('文件格式暂不支持。');
    const video = file.type.startsWith('video/');
    form.set('kind', video ? 'video' : 'image');
    form.append('asset', video ? file : await pixels(file), 'asset');
  } else form.set('kind', 'text');
  return form;
}
