import { encoding_for_model } from "tiktoken";

// We use cl100k_base via gpt-4 encoding for token counting. This is approximate
// across providers but consistent — the goal is bounded chunks, not exact accounting.
let _enc: ReturnType<typeof encoding_for_model> | null = null;

function enc() {
  if (!_enc) _enc = encoding_for_model("gpt-4");
  return _enc;
}

export function countTokensExact(text: string): number {
  return enc().encode(text).length;
}
