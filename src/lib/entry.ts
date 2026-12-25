/** Opaque, server-resolved publication prefix. Never infer a tenant from query parameters. */
export const publication = document.querySelector('meta[name="livex-workspace"]')
  ? location.pathname.match(/^\/p\/[\w-]{24}$/)?.[0] || '' : '';
export const publicAddress = location.origin + (publication || '/');
export const visitorKey = 'visit:' + publication;
