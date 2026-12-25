// Rows are interleaved R12 and R13, in milliseconds. The only missing values
// are stop times in turns without an interruption. No transcripts or IDs.
import timings from './timings.json' with { type: 'json' };

export const groups = Object.keys(timings);
function percentile(values, quantile) {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!sorted.length) throw Error('Missing measurements');
  return sorted[Math.ceil(sorted.length * quantile) - 1];
}
/**
 * @param {string} name
 * @param {string} [metric]
 * @param {number} [quantile]
 * @returns {{ count: number, faster: number, before: number, after: number, pairs: number[][] }}
 */
export function metrics(name, metric = 'sound', quantile = .95) {
  if (!groups.includes(name) || ![.5, .95, 1].includes(quantile)) throw Error('Bad group or percentile');
  const rows = timings[name];
  const pick = (row, offset) => {
    switch (metric) {
      case 'sound': return row[offset];
      case 'video': return row[2 + offset];
      case 'stop': return row[4 + offset];
      case 'gap': return Math.abs(row[2 + offset] - row[offset]);
      default: throw Error('Unknown measurement');
    }
  };
  const pairs = rows.map(r => [pick(r, 0), pick(r, 1)]).filter(pair => pair.every(Number.isFinite));
  return {
    count: pairs.length, faster: pairs.filter(([a, b]) => b < a).length,
    before: percentile(pairs.map(([v]) => v), quantile),
    after: percentile(pairs.map(([, v]) => v), quantile), pairs,
  };
}
