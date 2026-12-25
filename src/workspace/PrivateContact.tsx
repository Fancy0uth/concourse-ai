import { useRef, useState } from 'react';
import { publication } from '../lib/entry';
import { checked, err, Field, Modal, values } from './core';

export const purposes = { product: '商品咨询', visit: '到店安排', support: '售后协助', demo: '预约演示' };
type Receipt = { org: string; id: string; expires: string; proof: string };
async function send(url: string, body: object, secret?: string) {
  const r = await checked(
    await fetch(url, {
      method: 'POST',
      credentials: 'omit',
      redirect: 'error',
      cache: 'no-store',
      signal: AbortSignal.timeout(15000),
      referrerPolicy: 'no-referrer',
      headers: {
        'Content-Type': 'application/json',
        ...(secret ? { Authorization: 'Bearer ' + secret } : {}),
      },
      body: JSON.stringify(body),
    })
  );
  return r.json();
}

function Contact({
  ticket,
  secret,
  storage,
  withdraw,
}: {
  ticket?: string;
  secret?: string;
  storage?: string;
  withdraw?: string;
}) {
  const proof = useRef(crypto.randomUUID());
  const [kind, choose] = useState('email');
  const [receipt, save] = useState<Receipt | undefined>(() => {
    if (withdraw) {
      const [org, id, proof] = withdraw.split('.');
      return { org, id, proof, expires: '' };
    }
    if (storage)
      try {
        return JSON.parse(sessionStorage.getItem(storage) || 'null') || undefined;
      } catch {
        return undefined;
      }
  });
  const [busy, spin] = useState(false);
  const [issue, warn] = useState('');
  const [revoked, finish] = useState(false);
  const link = receipt
    ? location.origin + '/#withdraw=' + [receipt.org, receipt.id, receipt.proof].join('.')
    : '';
  async function submit(values: Record<string, string>) {
    if (busy) return;
    spin(true);
    warn('');
    try {
      const data = await send(
        ticket ? '/privacy/contact' : publication + '/api/lead',
        {
          ticket,
          proof: proof.current,
          contact: values.contact.trim(),
          kind,
          purpose: values.purpose,
          policy: 'request-contact-v1',
          consent: values.consent === 'yes',
          crm: values.crm === 'yes',
        },
        secret
      );
      const result = { ...data, proof: proof.current };
      if (storage)
        try {
          sessionStorage.setItem(storage, JSON.stringify(result));
        } catch {
          /* keep printable link */
        }
      save(result);
    } catch (e) {
      warn(err(e));
    } finally {
      spin(false);
    }
  }
  async function revoke() {
    if (busy || !receipt) return;
    spin(true);
    warn('');
    try {
      await send('/privacy/withdraw', { id: receipt.id, org: receipt.org, proof: receipt.proof });
      finish(true);
      if (storage)
        try {
          sessionStorage.removeItem(storage);
        } catch {
          /* nothing else to do */
        }
    } catch (e) {
      warn(err(e));
    } finally {
      spin(false);
    }
  }
  return (
    <div className="lx-stack">
      {revoked ? (
        <p role="status" className="lx-info">
          授权已撤回，工作台中的联系方式已清除。
        </p>
      ) : receipt ? (
        <>
          {!withdraw && (
            <>
              <h3>已登记联系申请</h3>
              <p>
                授权截至 {new Date(receipt.expires).toLocaleDateString('zh-CN')}
                。请私下保存下方链接，以便会话结束后撤回。任何持有链接的人均可撤回本次申请。
              </p>
              <Field title="专用撤回链接">
                <textarea rows={4} readOnly value={link} onFocus={(e) => e.currentTarget.select()} />
              </Field>
              <button
                className="lx-btn"
                onClick={() =>
                  navigator.clipboard.writeText(link).then(
                    () => warn('已复制撤回链接。'),
                    () => warn('请选中并手动复制链接。')
                  )
                }
              >
                复制撤回链接
              </button>
            </>
          )}
          <p>撤回会停止后续联系，清除工作台内的联系方式。已授权的外部线索编号需要另行停用。</p>
          <button type="button" className="lx-btn danger" disabled={busy} onClick={() => void revoke()}>
            撤回联系授权
          </button>
        </>
      ) : (
        <form
          className="lx-form"
          onSubmit={(e) => {
            e.preventDefault();
            void submit(values(e.currentTarget));
          }}
        >
          <p>自愿填写，不影响继续咨询。请勿在对话中直接填写电话或邮箱。</p>
          <Field title="希望获得的帮助">
            <select name="purpose">
              {Object.entries(purposes).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
          </Field>
          <Field title="联系渠道">
            <select value={kind} onChange={(e) => choose(e.target.value)}>
              <option value="email">电子邮箱</option>
              <option value="phone">电话</option>
            </select>
          </Field>
          <Field title={kind === 'email' ? '电子邮箱' : '联系电话'}>
            <input
              name="contact"
              autoComplete="off"
              required
              key={kind}
              maxLength={kind === 'phone' ? 16 : 200}
              type={kind === 'phone' ? 'tel' : 'email'}
              placeholder={kind === 'email' ? '邮箱地址' : '7 至 15 位数字，可含国家区号'}
            />
          </Field>
          <label className="lx-consent">
            <input name="consent" value="yes" type="checkbox" required />
            我同意本团队仅为所选事项联系我。联系方式加密保留 30 天，我可随时撤回。
          </label>
          <label className="lx-consent">
            <input name="crm" value="yes" type="checkbox" />
            另同意将线索编号和咨询类别同步至客户系统。不会发送我的联系方式。
          </label>
          <button className="lx-btn primary" type="submit" disabled={busy}>
            {busy ? '正在提交…' : '提交联系申请'}
          </button>
        </form>
      )}
      {issue && (
        <p role="status" className="lx-info">
          {issue}
        </p>
      )}
    </div>
  );
}

export function ContactButton({ id, secret }: { id: string; secret: string }) {
  const [visible, open] = useState(false);
  return (
    <>
      <button type="button" className="lx-link" onClick={() => open(true)}>
        申请联系
      </button>
      {visible && (
        <Modal title="联系申请" close={() => open(false)}>
          <Contact storage={'lx-contact-' + id} secret={secret} />
        </Modal>
      )}
    </>
  );
}

export default function PrivateContact({ route }: { route: string }) {
  const [mode, code] = route.split('=');
  return (
    <main className="lx-private">
      <section className="lx-panel lx-stack">
        <h1>{mode === 'contact' ? '联系申请' : '管理联系授权'}</h1>
        {mode === 'contact' ? <Contact ticket={code} /> : <Contact withdraw={code} />}
      </section>
    </main>
  );
}
