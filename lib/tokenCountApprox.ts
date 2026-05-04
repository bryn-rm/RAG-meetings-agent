// Runtime-safe token estimate for context budgeting. This intentionally avoids
// tiktoken's WASM dependency so serverless API routes can run on Vercel.
export function countTokensApprox(text: string): number {
  if (!text) return 0;

  const charsEstimate = Math.ceil(text.length / 4);
  const unitEstimate = text.match(/[\w']+|[^\s\w]/g)?.length ?? 0;

  return Math.max(charsEstimate, unitEstimate);
}
