export type LanguageCode = 'zh-CN' | 'en-US' | 'ja-JP' | 'es-ES';

export type AvatarEngineType = 'lam' | 'lite_avatar' | 'musetalk';

export type AgentRoleType = 'discovery' | 'sales' | 'support' | 'retention' | 'phone' | 'hr';

export interface AvatarProfile {
  id: string;
  name: string;
  roleTag: string;
  provider: string;
  engine: AvatarEngineType;
  recommendedFps: string;
  voice: string;
  image: string;
  isPreset: boolean;
  grantedAt?: string;
  medium?: 'image' | 'video';
}

export interface AvatarRuntimeConfig {
  mediaEngine?: string;
  activeEngine: AvatarEngineType;
  openAvatarChatUrl: string;
  webrtcSignalingUrl: string;
  connected: boolean;
  activeAvatarId: string;
  voiceModel: string;
  asrModel: string;
  duplexInterruptMs: number;
}

export interface ConnectorItem {
  id: string;
  name: string;
  ecosystem: 'Global' | 'China' | 'Dual';
  category: string;
  status: 'connected' | 'disconnected' | 'simulated';
  endpoint: string;
  capabilities: string[];
  lastTested: string;
}

export interface QrCodeAsset {
  id: string;
  sku: string;
  batch: string;
  title: string;
  subtitle: string;
  badge: string;
  starterPrompt: string;
  scans: number;
  outcomes: { resolved: number; assistance: number };
}

export interface Venue {
  id: string;
  name: string;
  enName: string;
  x: number;
  y: number;
  type: 'origin' | 'dining' | 'retail' | 'gate' | 'lounge' | 'medical';
  walkMinutes: number;
  distanceMeters: number;
  zone: string;
  path?: [number, number][];
}

export interface InventoryItem {
  source?: string;
  stockSources?: Record<string,string>;
  stockTimes?: Record<string,string>;
  finishes?: Record<string,string>;
  dimensions?: Record<string, { widthMm?: number; lengthMm?: number; centerBackSleeveMm?: number }>;
  baseSize?: string;
  dimensionSource?: string;
  dimensionReference?: { id: string; url: string; sha256: string; readAt: string };
  updatedAt?: string;
  version?: number;
  family?: string;
  color?: string;
  tint?: string;
  sku: string;
  name: string;
  category: string;
  price: number;
  currency: string;
  aisle: string;
  stockBySize: Record<string, number>;
  highlight: string;
  rating: number;
  badge: string;
}

export interface CartOrder {
  id: string;
  sku: string;
  name: string;
  originalPrice: number;
  finalPrice: number;
  promoCode: string | null;
  addedAt: string;
}

export interface KnowledgeDoc {
  id: string;
  title: string;
  category: string;
  skuScope?: string;
  sourceType?: string;
  audience?: 'internal' | 'public';
  venue?: string;
  index?: 'keyword' | 'hybrid';
  pageCount?: number;
  emptyPages?: number;
  ocrPages?: number[];
  reviewPages?: number[];
  chunkCount?: number;
  importMs?: number;
  tags: string[];
  content: string;
  updatedAt: string;
}

export interface KnowledgeGap {
  id: string;
  query: string;
  count: number;
  channel: string;
}

export interface SubscriptionState {
  revision: number;
  cycle: number;
  customerId: string;
  customerName: string;
  planName: string;
  monthlyPrice: number;
  status: 'active' | 'discounted_50' | 'paused' | 'canceled';
  discountNote: string | null;
  nextBillingDate: string;
}

export interface ZendeskTicket {
  sample?: boolean;
  id: string;
  subject: string;
  channel: string;
  status: 'open' | 'solved';
  priority: 'normal' | 'high';
  resolvedBy: string;
  createdAt: string;
}

export interface HrRequest {
  sample?: boolean;
  id: string;
  employee: string;
  type: string;
  channel: string;
  status: 'approved' | 'pending';
  approver: string;
  createdAt: string;
}

export interface AnalyticsState {
  billing?: { discountCost: number; projectedRetention: number; captured: number; monthlyRecurring: number; operations: number };
  totalInteractions: number;
  physicalKioskInteractions: number;
  digitalInteractions: number;
  phoneInteractions: number;
  qrConnectInteractions: number;
  hrInteractions: number;
  selfResolvedCount: number;
  qrHandoffs: number;
  claimedVisits: number;
  continuedVisits: number;
  issuedVisits: number;
  churnSavedDollars: number;
  salesAssistedYuan: number;
  piiRedactions: number;
  avgLatencyMs: number;
  recentEvents: {
    id: string;
    time: string;
    channel: string;
    action: string;
    status: string;
  }[];
}

export interface GuardrailConfig {
  piiRedaction: boolean;
  brandSafety: boolean;
  maxAutonomousDiscountPct: number;
  maxAutonomousRefundYuan: number;
  requireCitation: boolean;
  complianceMode: string;
}

export interface LLMConfig {
  enabled: boolean;
  baseUrl: string;
  model: string;
  hasKey: boolean;
}

export interface ToolCallLog {
  tool: string;
  input: Record<string, unknown>;
  output: Record<string, unknown>;
  durationMs: number;
}

export interface RagHit {
  media?:{kind:'image'|'video';alt:string};
  ocr?: boolean;
  method?: 'hybrid' | 'keyword';
  page?: number;
  quote?: string;
  id: string;
  title: string;
  category: string;
  content: string;
  confidence: number;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  originalRedacted?: boolean;
  redactions?: { type: string; originalLength: number }[];
  channel?: string;
  ragHits?: RagHit[];
  suggestion?:{question:string;label:string;model:string;ms:number};
  options?: { question: string; label: string }[];
  toolCalls?: ToolCallLog[];
  uiPayload?: {
    type:
      | 'tasks'
      | 'wayfinding'
      | 'inventory'
      | 'handoff'
      | 'retention_offer'
      | 'ticket'
      | 'troubleshoot'
      | 'sales_offer'
      | 'phone_booking'
      | 'hr_workflow';
    venue?: Venue;
    items?: InventoryItem[];
    promoCode?: string;
    discountYuan?: number;
    sessionId?: string;
    subscription?: SubscriptionState;
    ticket?: ZendeskTicket;
    caption?: string;
    steps?: string[];
    request?: HrRequest;
    booking?: {
      leadScore?: number;
      slot: string;
      summary: string;
      smsConfirmed: boolean;
    };
  } | null;
  latencyMs?: number;
  usedExternalLLM?: boolean;
  timestamp: string;
}

export type RoutePrefs = { mode: 'fast' | 'lift' | 'accessible'; closed: string[] };
export type VenueNotice={id:string;kind:'flight'|'event'|'queue'|'notice';name:string;target:string;status:string;time?:string|null;expires:string;minutes?:number};
export type NetworkNode = {destination?:boolean;aliases?:string[];zone?:string;enName?:string; id: string; x: number; y: number; floor: number; name: string };
export type Network = {
  hkTravel?: boolean;
  name?:string;custom?:boolean;version?:number;revision?:number;sample?:boolean;
  updated?:string;source?:string;venues?:Venue[];notices?:VenueNotice[];
  zones?: {name:string; x:number;y:number;floor:number;width:number;depth:number;height:number}[];
  floors: { id: number; name: string }[];
  nodes: NetworkNode[];
  edges: { id: string; from: string; to: string; meters: number; kind?: 'walk' | 'lift' | 'stairs'; closed?: boolean;oneWay?:boolean;accessible?:boolean }[];
};
export type Navigation = {
  revision?:number;
  notices?:VenueNotice[];
  target: string;
  unavailable?: boolean;
  distanceMeters?: number;
  walkMinutes?: number;
  path?: [number, number][];
  steps: { turn?:'up'|'down'|'left'|'right'|'straight'|'around';edge: string; to: string; name: string; floor: number; kind: 'walk' | 'lift' | 'stairs'; meters: number }[];
};

export interface LiveSession {
  mapRevision?:number;
  routeChange?: 'preference' | 'network' | 'withdrawn';
  guidance?: {id:string;text:string}[];
  confirmTarget?: string;
  navigation?: Navigation;
  preferences?: RoutePrefs;
  purchase?: boolean;
  id: string;
  channel: string;
  language: LanguageCode;
  activeRouteId: string | null;
  selectedSize?: string | null;
  activeProducts: InventoryItem[];
  handoffActive: boolean;
  humanTakeover?: boolean;
  customerLabel?: string;
  previousPackage?: boolean;
  productOutcome?: { outcome: 'resolved' | 'assistance'; replyId: string; ticketId?: string };
  updatedAt?: string;
  messages: ChatMessage[];
}

export interface PromptSuggestion { label: string; text: string }

export interface BootstrapData {
  publicQuestions?: PromptSuggestion[];
  venues: Venue[];
  inventory: InventoryItem[];
  knowledgeBase: KnowledgeDoc[];
  qrCodes: QrCodeAsset[];
  avatars: AvatarProfile[];
  avatarRuntime: AvatarRuntimeConfig;
  connectors: ConnectorItem[];
  subscription: SubscriptionState;
  cart: CartOrder[];
  tickets: ZendeskTicket[];
  hrRequests: HrRequest[];
  knowledgeGaps: KnowledgeGap[];
  analytics: AnalyticsState;
  guardrails: GuardrailConfig;
  activeSessions: LiveSession[];
  llmConfig: LLMConfig;
}
