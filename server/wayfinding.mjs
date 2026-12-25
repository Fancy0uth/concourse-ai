import { locationMatcher } from './destinations.mjs';
import {plan} from '../src/lib/publicRoute.mjs';
import { readFileSync } from 'node:fs';

export function validate(graph) {
  if (graph?.version !== 1 || !Array.isArray(graph.floors) || !graph.floors.length ||
      !Array.isArray(graph.nodes) || !Array.isArray(graph.edges) ||
      graph.nodes.length > 500 || graph.edges.length > 2000) throw Error('Invalid wayfinding schema');
  const floors = new Set(graph.floors.map(f => f.id));
  const nodes = new Map(graph.nodes.map(n => [n.id, n]));
  const validCode = id => typeof id === 'string' && /^[a-zA-Z0-9_-]{1,40}$/.test(id);
  if (!nodes.has('kiosk') || nodes.size !== graph.nodes.length ||
      new Set(graph.edges.map(e => e.id)).size !== graph.edges.length) throw Error('Missing kiosk or duplicate ID');
  for (const n of nodes.values()) {
    if (!validCode(n.id) || !floors.has(n.floor) || !Number.isInteger(n.floor) ||
        typeof n.name !== 'string' || !n.name.trim() || n.name.length > 80 ||
        [n.x, n.y].some(coord => !Number.isFinite(coord) || coord < 0 || coord > 100)) throw Error('Invalid wayfinding point');
  }
  for (const edge of graph.edges) {
    const from = nodes.get(edge.from), to = nodes.get(edge.to);
    if (!validCode(edge.id) || !from || !to || from === to ||
        !Number.isFinite(edge.meters) || edge.meters < 1 || edge.meters > 10000 ||
        (edge.kind && !['stairs', 'lift', 'walk'].includes(edge.kind)) ||
        (from.floor !== to.floor && !['stairs', 'lift'].includes(edge.kind))) throw Error('Invalid wayfinding edge');
  }
  return graph;
}

// Replacing the input file imports a floor graph without deploying a new frontend.
export const graph = validate(JSON.parse(readFileSync(process.env.LIVEX_ROUTE_FILE || new URL('./t2-network.json', import.meta.url), 'utf8').replace(/^\uFEFF/, '')));
export const validPreferences = (prefs,graphInput=graph) => prefs && ['fast', 'lift', 'accessible'].includes(prefs.mode) &&
  Array.isArray(prefs.closed) && prefs.closed.length <= graphInput.edges.length &&
  prefs.closed.every(id => graphInput.edges.some(edge => edge.id === id));

export function wayfind(target,prefs,network=graph){
  return plan(target,prefs,network);
}

// Nearby information never replaces the selected route or preferences.
export function nearbyDistance(state, session, request, stepFree) {
  const { from, to } = request;
  const a = state.venues.find(v=>v.id===from);
  const b = state.venues.find(v=>v.id===to);
  const prefs = stepFree ? { ...session.preferences, mode:'accessible' } : session.preferences;
  const result = a && b && plan(to, prefs, state.network || graph, from);
  const english = session.language === 'en-US';
  if (!result || result.unavailable) return english ?
    'There is no available walking route between the two places on the demo map.' :
    '示例地图上这两处之间暂无符合条件的步行路线。';
  const distance = result.distanceMeters;
  return english ?
    'On the demo map, ' + b.enName + ' is ' + distance + ' m on foot from ' + a.enName + ', about ' + result.walkMinutes + ' min.' :
    '按示例地图，从 ' + a.name + ' 到 ' + b.name + ' 步行约 ' + distance + ' 米，约 ' + result.walkMinutes + ' 分钟。';
}

export function relevantLocation(network,query) {
  if(!network?.custom)return {};
  const matches=locationMatcher(query);
  const valid=(network.notices||[]).filter(n=>Date.parse(n.expires)>Date.now());
  const named=valid.filter(n=>matches(n.name));
  const hits=(network.venues||[]).filter(n=>n.id!=='kiosk' &&
    [n.name,n.enName,...n.aliases].some(matches));
  const ids=[...new Set(named.length ? named.map(n=>n.target):hits.map(h=>h.id))];
  const target=ids.length===1 ? ids[0]:null;
  const atPlace=valid.filter(n=>n.target===target);
  return {target,ambiguous:ids.length>1?ids:undefined,items:(named.length?named:atPlace).slice(0,5)};
}
export function updateRoute(state, session, target) {
  const venue = state.venues.find(v => v.id === target && target !== 'kiosk');
  if (!venue) return null;
  session.activeRouteId = target;
  session.navigation = wayfind(target, session.preferences,state.network || graph);
  session.navigation.revision=state.network?.revision||0;
  if(state.network?.custom) session.navigation.notices=state.network.notices.filter(n=>n.target===target && Date.parse(n.expires)>Date.now()).slice(0,5);
  return { ...venue, ...session.navigation };
}
