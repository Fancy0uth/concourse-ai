import { useEffect, useRef, useState } from 'react';
import { ScanLine, Camera, ImagePlus, X } from 'lucide-react';
import { releaseCamera, useCamera } from '../lib/camera';
import { still, recognize, type Result, type VisualCatalog } from '../lib/visual';
import './visual.css';

type Props = { load: () => Promise<VisualCatalog>; pick: (sku: string) => void; disabled?: boolean };

function Scanner({ load, pick, close, disabled }: Props & { close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const camera = useCamera('environment');
  const [busy, spin] = useState(false),
    [result, show] = useState<Result>(),
    [codeOnly, code] = useState(false);
  const sequence = useRef(0);
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    function hide() {
      if (document.hidden) {
        sequence.current++;
        close();
      }
    }
    document.addEventListener('visibilitychange', hide);
    return () => {
      sequence.current++;
      document.removeEventListener('visibilitychange', hide);
      el.close();
    };
  }, []);
  async function match(source: File | HTMLVideoElement) {
    const id = ++sequence.current;
    if (source instanceof File) camera.stop();
    spin(true);
    show(undefined);
    let canvas: HTMLCanvasElement | undefined;
    try {
      canvas = await still(source);
      camera.stop();
      if (id !== sequence.current) return;
      const list = await load();
      if (id !== sequence.current) return;
      const answer = await recognize(canvas, list, codeOnly);
      if (id === sequence.current) show(answer);
    } catch (e) {
      if (id === sequence.current)
        show({
          items: [],
          hint:
            e instanceof Error && /[\u4e00-\u9fff]/.test(e.message)
              ? e.message
              : '暂时无法识别，请检查相机、图片格式或改用文字查询。',
        });
    } finally {
      if (canvas) {
        canvas.width = 1;
        canvas.height = 1;
      }
      if (id === sequence.current) {
        camera.stop();
        spin(false);
      }
    }
  }
  return (
    <dialog
      className="lx-finder"
      aria-label="拍照找商品"
      ref={dialog}
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
    >
      <div className="finder-header">
        <strong>拍照找商品</strong>
        <button onClick={close} aria-label="关闭识别">
          <X size={19} />
        </button>
      </div>
      <p>仅在本机识别，不上传或保存照片。请单独拍摄商品正面或完整条码，避开人脸和个人信息。</p>
      <video ref={camera.video} autoPlay playsInline muted hidden={!camera.active} />
      <label className="finder-check">
        <input
          type="checkbox"
          checked={codeOnly}
          disabled={busy}
          onChange={(e) => {
            code(e.target.checked);
            show(undefined);
          }}
        />
        只读条码
      </label>
      <div className="finder-buttons">
        {camera.active || camera.pending ? (
          <>
            <button
              className="primary"
              onClick={() => void match(camera.video.current!)}
              disabled={!camera.active || busy}
            >
              拍摄并识别
            </button>
            <button disabled={busy} onClick={camera.stop}>
              关闭相机
            </button>
          </>
        ) : (
          <>
            <button
              className="primary"
              disabled={busy}
              onClick={() => {
                show(undefined);
                void camera.start();
              }}
            >
              <Camera size={17} />
              同意并开启相机
            </button>
            <label>
              <ImagePlus size={17} />
              选择照片
              <input
                type="file"
                aria-label="选择商品照片"
                accept="image/jpeg,image/png,image/webp"
                disabled={busy}
                onChange={(e) => {
                  const source = e.target.files?.[0];
                  e.target.value = '';
                  if (source) void match(source);
                }}
              />
            </label>
          </>
        )}
      </div>
      {camera.error && !result && <p role="alert">{camera.error}</p>}
      <p role="status">{busy ? '正在本机匹配…' : result?.hint}</p>
      {result?.items.map((item) => (
        <button
          disabled={disabled}
          key={item.sku}
          className="finder-choice"
          onClick={() => {
            close();
            pick(item.sku);
          }}
        >
          <span>
            {item.name}
            <small>{item.sku}</small>
          </span>
          查看
        </button>
      ))}
      <button className="finder-cancel" onClick={close}>
        返回手动选择
      </button>
    </dialog>
  );
}
export function VisualPicker(props: Props) {
  const [open, toggle] = useState(false);
  return (
    <>
      <button
        type="button"
        className="lx-link lx-find"
        disabled={props.disabled}
        onClick={() => {
          releaseCamera();
          toggle(true);
        }}
      >
        <ScanLine size={16} />
        拍照找商品
      </button>
      {open && <Scanner {...props} close={() => toggle(false)} />}
    </>
  );
}
