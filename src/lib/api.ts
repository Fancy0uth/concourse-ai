import type {
  AgentRoleType,
  AnalyticsState,
  AvatarEngineType,
  AvatarProfile,
  AvatarRuntimeConfig,
  BootstrapData,
  CartOrder,
  ChatMessage,
  ConnectorItem,
  GuardrailConfig,
  KnowledgeDoc,
  KnowledgeGap,
  LanguageCode,
  LiveSession,
  QrCodeAsset,
  SubscriptionState,
} from '../types';

export async function fetchBootstrap(): Promise<BootstrapData> {
  const res = await fetch('/api/bootstrap', { cache: 'no-store' });
  if (!res.ok) throw new Error('Failed to load Concourse platform state');
  return res.json();
}

export async function sendChat(payload: {
  sessionId?: string;
  message?: string;
  channel: 'physical-kiosk' | 'digital-web' | 'qr-connect' | 'mobile-handoff' | 'phone-agent';
  agentRole?: AgentRoleType;
  language: LanguageCode;
  visionContext?: string;
  skuScope?: string;
}): Promise<{
  sessionId: string;
  userMessage: ChatMessage;
  assistantMessage: ChatMessage | null;
  session: LiveSession;
}> {
  const res = await fetch('/api/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (res.status === 503) throw new Error('本机记录未保存，请检查存储后再试。');
  if (!res.ok) throw new Error('Chat request failed');
  return res.json();
}

export async function toggleHumanTakeover(sessionId: string, enabled: boolean): Promise<{ session: LiveSession }> {
  const res = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/takeover`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ enabled }),
  });
  if (!res.ok) throw Error((await res.json().catch(() => ({}))).error || '会话已失效，操作未确认。');
  return res.json();
}

export async function sendOperatorReply(sessionId: string, text: string, requestId: string): Promise<{ session: LiveSession }> {
  const res = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/operator-reply`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text, requestId }),
  });
  if (!res.ok) throw Error((await res.json().catch(() => ({}))).error || '会话已失效，操作未确认。');
  return res.json();
}

export async function addToCart(sku: string, promoCode?: string): Promise<{ cart: CartOrder[]; analytics: AnalyticsState }> {
  const res = await fetch('/api/cart/add', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sku, promoCode }),
  });
  if (!res.ok) throw new Error((await res.json().catch(() => null))?.error || '加购失败，请重新询价。');
  return res.json();
}

export async function triggerStripeAction(action: 'discount_50' | 'pause_30d' | 'cancel' | 'reset', revision: number): Promise<{
  receipt?: { id: string };
  replay: boolean;
  subscription: SubscriptionState;
  analytics: AnalyticsState;
}> {
  const res = await fetch('/api/stripe/action', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action, revision, operationId: crypto.randomUUID() }),
  });
  if (!res.ok) throw new Error((await res.json()).error || '操作未完成');
  return res.json();
}

export async function addKnowledgeDoc(doc: {
  audience?: 'internal' | 'public';
  venue?: string;
  title: string;
  category: string;
  tags: string;
  content: string;
  skuScope?: string;
  sourceType?: string;
  resolveGapId?: string;
}): Promise<{ item: KnowledgeDoc; knowledgeBase: KnowledgeDoc[]; knowledgeGaps: KnowledgeGap[] }> {
  const res = await fetch('/api/kb', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(doc),
  });
  if (!res.ok) throw Error((await res.json()).error || '未能更新知识库。');
  return res.json();
}

export async function deleteKnowledgeDoc(id: string): Promise<{ knowledgeBase: KnowledgeDoc[] }> {
  const res = await fetch(`/api/kb/${encodeURIComponent(id)}`, { method: 'DELETE' });
  if (!res.ok) throw Error((await res.json()).error || '未能更新知识库。');
  return res.json();
}

export async function createQrCode(payload: {
  sku: string;
  batch: string;
  title: string;
  subtitle: string;
  badge: string;
  starterPrompt: string;
}): Promise<{ item: QrCodeAsset; qrCodes: QrCodeAsset[] }> {
  const res = await fetch('/api/qrcodes', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw Error((await res.json().catch(() => ({}))).error || '包装码未保存。');
  return res.json();
}

export async function selectAvatarConfig(payload: {
  avatarId?: string;
  mediaEngine?: string;
  engine?: AvatarEngineType;
}): Promise<{ avatarRuntime: AvatarRuntimeConfig; avatars: AvatarProfile[] }> {
  const res = await fetch('/api/avatars/select', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw Error((await res.json().catch(() => ({}))).error || '形象设置未保存。');
  return res.json();
}

export async function createCustomAvatar(payload: {
  name: string;
  roleTag: string;
  engine: AvatarEngineType;
  medium: 'image' | 'video';
  consent: boolean;
  frame: string;
}) {
  const res = await fetch('/api/avatars/custom', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw Error((await res.json().catch(() => ({}))).error || '待机形象未保存。');
  return res.json();
}

export async function revokeAvatar(id: string) {
  const res = await fetch(`/api/avatars/${encodeURIComponent(id)}/revoke`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ confirmed: true }),
  });
  if (!res.ok) throw Error((await res.json().catch(() => ({}))).error || '待机形象未撤销。');
  return res.json();
}

export async function testAvatarBridge(openAvatarChatUrl: string): Promise<{
  reachable: boolean;
  detail: string;
  avatarRuntime: AvatarRuntimeConfig;
}> {
  const res = await fetch('/api/avatars/test-bridge', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ openAvatarChatUrl }),
  });
  if (!res.ok) throw Error((await res.json().catch(() => ({}))).error || '本机地址检查失败。');
  return res.json();
}

export async function testConnector(id: string): Promise<{ connector: ConnectorItem; connectors: ConnectorItem[] }> {
  const res = await fetch(`/api/connectors/${encodeURIComponent(id)}/test`, { method: 'POST' });
  return res.json();
}

export async function saveSettings(payload: {
  guardrails?: Partial<GuardrailConfig>;
  llmConfig?: { enabled: boolean; baseUrl: string; model: string; apiKey?: string };
}) {
  const res = await fetch('/api/settings', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw Error('设置未保存。');
  return res.json();
}
