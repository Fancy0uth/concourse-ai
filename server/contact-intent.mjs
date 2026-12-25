// Mentioning a role, asking about its hours or declining an offer should
// never enqueue a live conversation. The explicit handoff button stays available.
const agent =
  /人工(?!智能|成本|草坪|费|湖)|坐席|真人(?:客服|服务)|\b(?:live agent|human(?: agent)?|real (?:person|agent))\b/i;
const qualifier =
  /不要|不用|不想|不需|不必|先别|无需|取消|不能|拒绝|别.{0,6}(?:建|提交|转|接|联系|找)|不(?:建|转|提交|申请|接|联系|找)|只问|仅咨询|如何|怎么|是否|为什么|几[点时]|什么时候|营业时间|工作时间|上班|下班|do not|don['’]t|no (?:need|human|live)|never|cancel|how (?:do|can|to)|what if|when (?:is|can)|working hours/i;
const direct =
  /(?:转接?|接通|接入|联系|想找|请找|找|换成|需要|有请|叫|要|请)(?:给|到|一下|一个|一位|个|位|名)?(?:人工(?!智能)|真人|坐席)|(?:人工客服|真人客服|人工坐席)(?:接手|来处理|帮我)|^(?:请)?(?:人工|人工服务|人工客服|人工坐席|真人|真人客服|坐席)(?:谢谢)?[!！。,， ]*$|(?:talk|speak|transfer|switch|connect|escalate|want|need|request|reach)\b.{0,22}\b(?:human|live agent|real (?:agent|person))\b|^(?:human(?: agent)?|live agent|real person)(?: please)?[. !]*$/i;

export const inquiryOnly = (text) => qualifier.test(text);
export const handoffRequested = (text) => {
  const query = text.normalize('NFKC').trim();
  if (inquiryOnly(query)) return false;
  return (/^真人[.。！! ]*$/.test(query) || agent.test(query)) && direct.test(query);
};
