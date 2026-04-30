// Minimal BM25 implementation for in-memory keyword search over chunks.
// We keep this dependency-free and simple. Tokenization is lowercase + word splits,
// with a small stopword list. For ~30k chunks this builds and queries in milliseconds.

const STOPWORDS = new Set([
  "a","an","and","are","as","at","be","by","for","from","has","he","in","is","it",
  "its","of","on","that","the","to","was","were","will","with","this","but","or",
  "if","not","we","you","they","them","our","us","your","their","i","me","my","so",
  "do","does","did","have","had","been","being","there","here","then","than","just",
  "about","into","over","under","up","down","out","off","also","can","could","would",
  "should","may","might","must","shall","what","when","where","which","who","why","how"
]);

export function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s'-]/gu, " ")
    .split(/\s+/)
    .filter((t) => t.length > 1 && !STOPWORDS.has(t));
}

export type BM25Doc = { id: string; tokens: string[] };

export type BM25Index = {
  // Document frequencies
  df: Map<string, number>;
  // Per-doc term frequencies and length
  docs: Map<string, { tf: Map<string, number>; len: number }>;
  // Total docs and average length
  N: number;
  avgdl: number;
  // BM25 params
  k1: number;
  b: number;
};

export function buildBM25(docs: BM25Doc[], k1 = 1.5, b = 0.75): BM25Index {
  const df = new Map<string, number>();
  const docMap = new Map<string, { tf: Map<string, number>; len: number }>();
  let totalLen = 0;

  for (const d of docs) {
    const tf = new Map<string, number>();
    for (const tok of d.tokens) {
      tf.set(tok, (tf.get(tok) || 0) + 1);
    }
    docMap.set(d.id, { tf, len: d.tokens.length });
    totalLen += d.tokens.length;
    for (const tok of tf.keys()) df.set(tok, (df.get(tok) || 0) + 1);
  }

  return {
    df,
    docs: docMap,
    N: docs.length,
    avgdl: docs.length > 0 ? totalLen / docs.length : 0,
    k1,
    b,
  };
}

export function bm25Search(
  idx: BM25Index,
  query: string,
  k: number,
): Array<{ id: string; score: number }> {
  const qTokens = tokenize(query);
  if (!qTokens.length || idx.N === 0) return [];

  const scores = new Map<string, number>();
  for (const term of qTokens) {
    const dfTerm = idx.df.get(term) || 0;
    if (!dfTerm) continue;
    // Robertson/Spärck Jones IDF (BM25's plus-one variant)
    const idf = Math.log(1 + (idx.N - dfTerm + 0.5) / (dfTerm + 0.5));
    for (const [docId, doc] of idx.docs) {
      const tf = doc.tf.get(term);
      if (!tf) continue;
      const norm = 1 - idx.b + idx.b * (doc.len / (idx.avgdl || 1));
      const tfPart = (tf * (idx.k1 + 1)) / (tf + idx.k1 * norm);
      scores.set(docId, (scores.get(docId) || 0) + idf * tfPart);
    }
  }

  return Array.from(scores.entries())
    .map(([id, score]) => ({ id, score }))
    .sort((a, b) => b.score - a.score)
    .slice(0, k);
}

// Serialization — plain JSON, Maps converted to objects.
export function serializeBM25(idx: BM25Index): string {
  return JSON.stringify({
    df: Array.from(idx.df.entries()),
    docs: Array.from(idx.docs.entries()).map(([id, d]) => [
      id,
      { tf: Array.from(d.tf.entries()), len: d.len },
    ]),
    N: idx.N,
    avgdl: idx.avgdl,
    k1: idx.k1,
    b: idx.b,
  });
}

export function deserializeBM25(json: string): BM25Index {
  const raw = JSON.parse(json);
  return {
    df: new Map(raw.df),
    docs: new Map(
      raw.docs.map(([id, d]: [string, { tf: [string, number][]; len: number }]) => [
        id,
        { tf: new Map(d.tf), len: d.len },
      ]),
    ),
    N: raw.N,
    avgdl: raw.avgdl,
    k1: raw.k1,
    b: raw.b,
  };
}
