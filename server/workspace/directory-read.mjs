// Only registered public facilities. No guest, reservation, patient or clinical API.
import { check, clean, digest, str, uuid } from './base.mjs';

const smart = 'https://r4.smarthealthit.org';
export function openDirectory(spec) {
  return (
    spec.kind === 'his' &&
    spec.driver === 'native' &&
    spec.service === 'fhir-r4' &&
    spec.mode === 'sandbox' &&
    spec.origin === smart &&
    spec.publicTest === true
  );
}
export function directorySettings(spec, b) {
  const options = spec.references;
  check(Array.isArray(options) && options.length > 0 && options.length <= 500, 400, '需登记允许核对的设施。');
  const hotel = b.kind === 'pms';
  if (hotel) {
    check(
      spec.service === 'mews' &&
        b.origin === (b.mode === 'production' ? 'https://api.mews.com' : 'https://api.mews-demo.com'),
      400,
      '酒店配置接口的地址与环境不符。'
    );
    check(typeof spec.clientEnv === 'string' && /^[A-Z][A-Z_0-9]+$/.test(spec.clientEnv));
    b.clientToken = process.env[spec.clientEnv];
    check(
      b.clientToken?.length >= 12 && b.clientToken !== b.secret,
      400,
      '请分别配置客户应用与酒店授权凭据。'
    );
    b.portfolio = spec.portfolio === true;
    check(b.portfolio || options.length === 1, 400, '单酒店凭据只能绑定一家酒店。');
  } else {
    check(spec.service === 'fhir-r4' && b.origin !== 'https://api.mews.com', 400, '仅支持行政设施目录。');
    b.base = spec.basePath ?? '';
    check(
      typeof b.base === 'string' &&
        /^(?:\/[A-Za-z0-9_-]{1,48}){0,6}$/.test(b.base) &&
        !/\/(?:Patient|Observation|Encounter|Bundle|Location|Medication|Person|Appointment)(\/|$)/i.test(
          b.base
        ),
      400,
      '无效的 FHIR 服务根路径。'
    );
    b.publicTest = openDirectory(spec);
    if (b.origin === smart || spec.publicTest != null)
      check(b.publicTest && !spec.credentialEnv && !b.base, 400, '开放测试目录不接收正式凭据。');
  }
  const refs = options.map((item) => {
    check(/^[A-Z][A-Z0-9_-]{1,46}$/.test(str(item?.reference, 47)));
    const resource = hotel ? uuid(item.enterpriseId) : str(item.locationId, 64);
    check(/^[A-Za-z0-9.-]{1,64}$/.test(resource) && !resource.includes('..') && resource !== '.');
    return { reference: item.reference, resource };
  });
  b.refs = new Map(refs.map((row) => [row.reference, row]));
  check(
    b.refs.size === refs.length && new Set(refs.map((x) => x.resource)).size === refs.length,
    400,
    '设施登记编号重复。'
  );
  b.readScope = {
    service: spec.service,
    base: b.base,
    portfolio: b.portfolio,
    publicTest: b.publicTest,
    refs,
  };
}

const accept = (ok) => check(ok, 502, '设施目录与授权记录不一致或返回格式不完整。');
async function hotelConfiguration(b, resource, send) {
  const { data } = await send(b, '/api/connector/v1/configuration/get', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      ClientToken: b.clientToken,
      AccessToken: b.secret,
      Client: 'Concourse workspace 1.0',
      ...(b.portfolio ? { EnterpriseId: resource } : {}),
    }),
  });
  const e = data?.Enterprise;
  accept(
    e?.Id === resource &&
      typeof e.Name === 'string' &&
      e.Name.trim() &&
      e.Name.length <= 110 &&
      typeof e.TimeZoneIdentifier === 'string' &&
      /^[A-Za-z0-9_+\-/]{1,80}$/.test(e.TimeZoneIdentifier) &&
      typeof e.DefaultLanguageCode === 'string' &&
      /^[a-zA-Z]{2,3}(?:-[a-zA-Z0-9]{2,8})*$/.test(e.DefaultLanguageCode) &&
      Array.isArray(e.Currencies)
  );
  const defaults = e.Currencies.filter((c) => c?.IsDefault === true && c.IsEnabled === true);
  accept(defaults.length === 1 && /^[A-Z]{3}$/.test(defaults[0].Currency));
  const summary = [clean(e.Name, 110), e.TimeZoneIdentifier, e.DefaultLanguageCode, defaults[0].Currency];
  return { status: 'configuration', info: 'Mews 酒店设置 · ' + summary.join(' · ') + '。未查房态和预订。' };
}

async function facility(b, resource, send) {
  const { data: r } = await send(b, b.base + '/Location/' + resource + '?_elements=id,name,status,mode', {
    method: 'GET',
    headers: {
      Accept: 'application/fhir+json',
      ...(b.publicTest ? {} : { Authorization: 'Bearer ' + b.secret }),
    },
  });
  const states = new Map([
    ['active', '有效'],
    ['suspended', '暂停'],
    ['inactive', '停用'],
  ]);
  accept(
    r?.resourceType === 'Location' &&
      r.id === resource &&
      !r.modifierExtension &&
      (!('mode' in r) || r.mode === 'instance') &&
      states.has(r.status) &&
      typeof r.name === 'string' &&
      r.name.trim() &&
      r.name.length <= 110
  );
  return {
    status: r.status,
    info:
      'FHIR R4 设施目录 · ' +
      clean(r.name, 110) +
      ' · 登记状态' +
      states.get(r.status) +
      '。实际开放时间请向现场核实。',
  };
}

export async function directoryRead(b, org, reference, send) {
  const entry = b.refs.get(reference);
  check(entry, 404, '没有已登记的设施编号。');
  const result = await (b.kind === 'pms' ? hotelConfiguration : facility)(b, entry.resource, send);
  const verifiedAt = new Date().toISOString();
  // A local correlation ID, never a booking receipt or vendor transaction.
  const receipt =
    'DIR-' + digest(JSON.stringify([org, b.readScope, reference, result, verifiedAt])).slice(0, 20);
  return { ...result, verifiedAt, receipt };
}
