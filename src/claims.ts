/**
 * Claim Scorecard data.
 *
 * Every claim below is about Botanika's proprietary B-Code or its network.
 * B-Code is not public, so none of these claims can be tested by this tool:
 * the verdict is always "Cannot be tested here". What this tool measures
 * with standard methods (gzip, Zstandard, Reed-Solomon) is reported
 * separately and is never presented as a verdict on B-Code.
 */

export const WHITEPAPER_URL =
  'https://cdn.prod.website-files.com/666966c744f4cf949174d8a3/66cc75c4c873a90e93ffbce1_b1_whitepaper%20(4).pdf';
export const WHITEPAPER_NAME = 'Botanika B1 Whitepaper (b1_whitepaper.pdf)';
export const WHITEPAPER_NOTE =
  'Note: this whitepaper describes the older B1 device, not NIMBUS. ' +
  'Claims from it may not describe the current NIMBUS product.';

export interface Claim {
  id: string;
  claim: string;
  sourceDocument: string;
  sourceUrl: string;
  sourceNote: string;
  /** Always this exact verdict for B-Code / network claims. */
  verdict: 'Cannot be tested here';
  whyNotTestable: string;
  /** Which standard-method measurement is shown next to it, if any. */
  standardMeasure: 'compression' | 'recovery' | 'storage' | 'none';
}

export const CLAIMS: Claim[] = [
  {
    id: 'bcode-5to1',
    claim:
      'B-Code typically achieves a compression ratio of 5:1, a 5:1 reduction in storage space requirements.',
    sourceDocument: `${WHITEPAPER_NAME}, sections 3.2 and 6`,
    sourceUrl: WHITEPAPER_URL,
    sourceNote: WHITEPAPER_NOTE,
    verdict: 'Cannot be tested here',
    whyNotTestable:
      'B-Code is proprietary and not public, so this browser tool cannot run it. The standard-method numbers beside this claim are gzip/Zstandard on your files, not B-Code.',
    standardMeasure: 'compression',
  },
  {
    id: 'bcode-40-percent',
    claim:
      'B-Code ensures data can be reconstructed even if up to 40% of fragments are lost.',
    sourceDocument: `${WHITEPAPER_NAME}, section 6`,
    sourceUrl: WHITEPAPER_URL,
    sourceNote: WHITEPAPER_NOTE,
    verdict: 'Cannot be tested here',
    whyNotTestable:
      'This tool cannot run B-Code or a Botanika network. It separately shows what standard Reed-Solomon 6+4 does in the Shard Lab: any 4 of 10 shards (40%) can be lost and the file still recovers; losing 5 fails.',
    standardMeasure: 'recovery',
  },
  {
    id: 'bcode-cost-80',
    claim:
      'B-Code can lead to storage and egress cost reductions of up to 80%.',
    sourceDocument: `${WHITEPAPER_NAME}, section 6`,
    sourceUrl: WHITEPAPER_URL,
    sourceNote: WHITEPAPER_NOTE,
    verdict: 'Cannot be tested here',
    whyNotTestable:
      'Cost depends on B-Code, network pricing and egress, none of which exist in this browser. The Storage Math screen only shows stored bytes for standard methods on your file.',
    standardMeasure: 'storage',
  },
  {
    id: 'uptime-99999',
    claim:
      'The Botanika Protocol ensures 99.999% uptime (about 5.26 minutes of downtime per year).',
    sourceDocument: `${WHITEPAPER_NAME}, section 5.2 (Triple-9 Availability)`,
    sourceUrl: WHITEPAPER_URL,
    sourceNote: WHITEPAPER_NOTE,
    verdict: 'Cannot be tested here',
    whyNotTestable:
      'Uptime is a property of a running network over a year. A browser simulation cannot verify a real NIMBUS device or network, and no standard-method substitute is shown for this claim.',
    standardMeasure: 'none',
  },
  {
    id: 'bcode-near-lossless',
    claim:
      'B-Code provides efficient near-lossless data compression and near-optimal rateless erasure coding.',
    sourceDocument: `${WHITEPAPER_NAME}, sections 1.3 and 6`,
    sourceUrl: WHITEPAPER_URL,
    sourceNote: WHITEPAPER_NOTE,
    verdict: 'Cannot be tested here',
    whyNotTestable:
      'B-Code itself is not public. This tool measures lossless standard methods only, and proves losslessness of its own pipeline by SHA-256 in the Shard Lab.',
    standardMeasure: 'recovery',
  },
];
