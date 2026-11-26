const BEAMS = 4;
const EOS = 3;

interface Beam {
  tokens: number[];
  score: number;
  /** Its place among the beams it was continued from. */
  parent: number;
}

/** The likeliest next tokens of each beam, best first, and the logarithms of their likelihoods. */
export interface MangaNextTokens {
  tokens: BigInt64Array;
  scores: Float32Array;
}

// MangaOCR's generation config: four beams, length penalty 2, no repeated
// trigrams, early stopping, and at most 300 tokens including the start token.
export const decodeMangaText = async (
  /** Reads the last token of each beam, after what its parent has read. */
  readTokens: (
    tokens: readonly number[],
    parents: readonly number[],
    position: number,
  ) => Promise<MangaNextTokens>,
  signal?: AbortSignal,
): Promise<{ tokens: number[]; confidence: number }> => {
  let active: Beam[] = [{ tokens: [2], score: 0, parent: 0 }];
  const finished: Array<Beam & { rank: number; length: number }> = [];
  const finish = (beam: Beam, length: number) => {
    finished.push({ ...beam, length, rank: beam.score / length ** 2 });
    finished.sort((a, b) => b.rank - a.rank);
    if (finished.length > BEAMS) finished.pop();
  };
  for (let length = 1; length < 300; length++) {
    signal?.throwIfAborted();
    const next = await readTokens(
      active.map(({ tokens }) => tokens.at(-1)!),
      active.map(({ parent }) => parent),
      length - 1,
    );
    signal?.throwIfAborted();
    const choices = next.scores.length / active.length;
    if (
      !Number.isInteger(choices) ||
      choices < BEAMS ||
      next.tokens.length !== next.scores.length
    ) {
      throw new Error('MangaOCR returned invalid decoder output');
    }
    const candidates: Array<{ parent: number; token: number; score: number }> = [];
    for (const [parent, { tokens: ids, score }] of active.entries()) {
      const banned = new Set<number>();
      for (let i = 0; i + 2 < ids.length; i++) {
        if (ids[i] === ids.at(-2) && ids[i + 1] === ids.at(-1)) banned.add(ids[i + 2]!);
      }
      for (let choice = parent * choices; choice < (parent + 1) * choices; choice++) {
        const token = Number(next.tokens[choice]);
        if (banned.has(token)) continue;
        candidates.push({ parent, token, score: score + next.scores[choice]! });
      }
    }
    candidates.sort((a, b) => b.score - a.score);
    const continued: Beam[] = [];
    for (const [rank, { parent, token, score }] of candidates.slice(0, BEAMS * 2).entries()) {
      const beam = { tokens: active[parent]!.tokens, score, parent };
      if (token === EOS) {
        if (rank < BEAMS) finish(beam, length);
      } else {
        continued.push({ ...beam, tokens: [...beam.tokens, token] });
        if (continued.length === BEAMS) break;
      }
    }
    if (finished.length === BEAMS || !continued.length) break;
    active = continued;
    if (length === 299) for (const beam of active) finish(beam, length);
  }
  const best = finished[0];
  if (!best) throw new Error('MangaOCR could not decode the text crop');
  return {
    tokens: best.tokens.slice(1),
    // Mean token likelihood, not a calibrated probability of correct OCR.
    confidence: Math.exp(best.score / best.length) * 100,
  };
};
