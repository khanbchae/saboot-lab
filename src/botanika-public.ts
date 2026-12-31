/**
 * Botanika public data snapshot.
 *
 * Only facts read from Botanika's own public pages on the checked date.
 * No public Botanika API or live network-stats feed was found on that date,
 * so this is a dated snapshot with source links — never live telemetry and
 * never an invented number. Team claims are labelled as team claims.
 */

export const BOTANIKA_CHECKED_DATE = '31 December 2026';

export interface BotanikaFact {
  title: string;
  detail: string;
  kind: 'Official page' | 'Team claim on official page';
  sourceName: string;
  sourceUrl: string;
}

export const BOTANIKA_PUBLIC_FACTS: BotanikaFact[] = [
  {
    title: 'What Botanika says it is',
    detail:
      'Storage, AI and DePIN in one data infrastructure layer, connecting NIMBUS, NURA and HOA SEN. NIMBUS combines file storage with the NURA AI assistant and is managed through an app.',
    kind: 'Official page',
    sourceName: 'Botanika home page',
    sourceUrl: 'https://www.botanika.ai/',
  },
  {
    title: 'NIMBUS setup and first token',
    detail:
      'Botanika says NIMBUS sets up in under five minutes and can mine a first token in less than an hour. This is the team’s claim; Verishard has not tested a NIMBUS device.',
    kind: 'Team claim on official page',
    sourceName: 'Botanika NIMBUS page',
    sourceUrl: 'https://www.botanika.ai/nimbus',
  },
  {
    title: 'NIMBUS custody and management',
    detail:
      'The NIMBUS page describes encrypted storage, NURA AI, simple device management, self-custody of mined tokens without third-party custody, and mobile remote management.',
    kind: 'Official page',
    sourceName: 'Botanika NIMBUS page',
    sourceUrl: 'https://www.botanika.ai/nimbus',
  },
  {
    title: 'HOA SEN protocol stages',
    detail:
      'HOA SEN is described in four stages: data preparation (compress, encrypt, fragment), distribution to nearby nodes, adaptive mesh routing, and recovery with erasure coding when enough fragments remain.',
    kind: 'Official page',
    sourceName: 'Botanika HOA SEN page',
    sourceUrl: 'https://www.botanika.ai/hoasen',
  },
  {
    title: 'BONSAI is not deployed yet',
    detail:
      'Botanika warns that BONSAI has not yet been deployed on-chain and that no token, contract or airdrop claiming to be BONSAI should be trusted at this time. There is therefore no official BONSAI market price to show.',
    kind: 'Official page',
    sourceName: 'Botanika BONSAI page',
    sourceUrl: 'https://botanika.ai/bonsai',
  },
  {
    title: 'BONSAI published token parameters',
    detail:
      'Published parameters: ticker BONSAI, blockchain Solana, 8 decimals, no freeze authority from creation, mint authority revoked after fixed-supply issuance, Jupiter VRFD pending independent review.',
    kind: 'Official page',
    sourceName: 'Botanika BONSAI page',
    sourceUrl: 'https://botanika.ai/bonsai',
  },
  {
    title: 'Official channels',
    detail:
      'Official website botanika.ai and official X account @botanika_sol. Use only links reached from the official website or this account; token and airdrop lookalikes are explicitly warned against on the BONSAI page.',
    kind: 'Official page',
    sourceName: 'Botanika website / X',
    sourceUrl: 'https://x.com/botanika_sol',
  },
];

/** Things users ask for that Botanika does not publish publicly (checked date). */
export const BOTANIKA_NOT_AVAILABLE: string[] = [
  'Live network statistics (nodes online, stored petabytes, live uptime): no public API, explorer or stats feed found — not available, so no number is shown.',
  'NIMBUS price: not published on the official NIMBUS page checked; the page offers a waitlist for specifications and availability.',
  'Detailed NIMBUS hardware specifications (CPU, RAM, storage size, power use, noise): not published on the official page checked; the FAQ lists these questions and the waitlist promises specifications.',
  'BONSAI price and mining rate: BONSAI is not deployed on-chain yet, and no official mining-rate figure was published on the pages checked.',
  'B-Code itself: proprietary and not public, so it cannot be run or tested here.',
];
