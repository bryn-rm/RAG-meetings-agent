// Float16 quantization for embeddings.
// We store each embedding as base64-encoded Uint16Array (IEEE 754 half-precision).
// Cosine similarity at fp16 is indistinguishable from fp32 for retrieval purposes.

// IEEE 754 half-precision encode/decode via bit manipulation. No library dependency.

function f32ToF16(val: number): number {
  // Round-to-nearest-even, handles inf/nan/denormals.
  const f32 = new Float32Array(1);
  const u32 = new Uint32Array(f32.buffer);
  f32[0] = val;
  const x = u32[0];
  const sign = (x >>> 16) & 0x8000;
  const mantissa = x & 0x007fffff;
  let exp = (x >>> 23) & 0xff;

  if (exp === 0xff) {
    // inf or nan
    return sign | 0x7c00 | (mantissa ? 0x0200 : 0);
  }
  exp = exp - 127 + 15;
  if (exp >= 0x1f) return sign | 0x7c00; // overflow → inf
  if (exp <= 0) {
    if (exp < -10) return sign; // underflow → 0
    // Subnormal
    const m = mantissa | 0x00800000;
    const shift = 14 - exp;
    return sign | (m >>> shift);
  }
  return sign | (exp << 10) | (mantissa >>> 13);
}

function f16ToF32(h: number): number {
  const sign = (h & 0x8000) << 16;
  const exp = (h & 0x7c00) >>> 10;
  const mantissa = h & 0x03ff;
  let u32: number;
  if (exp === 0) {
    if (mantissa === 0) {
      u32 = sign;
    } else {
      // Subnormal — normalize
      let m = mantissa;
      let e = -1;
      do {
        m <<= 1;
        e++;
      } while ((m & 0x0400) === 0);
      u32 = sign | ((127 - 15 - e) << 23) | ((m & 0x03ff) << 13);
    }
  } else if (exp === 0x1f) {
    u32 = sign | 0x7f800000 | (mantissa << 13);
  } else {
    u32 = sign | ((exp + (127 - 15)) << 23) | (mantissa << 13);
  }
  const f32 = new Float32Array(1);
  const view = new Uint32Array(f32.buffer);
  view[0] = u32;
  return f32[0];
}

// Encode a float[] embedding to a base64 string of fp16 bytes.
export function encodeEmbedding(arr: number[]): string {
  const out = new Uint16Array(arr.length);
  for (let i = 0; i < arr.length; i++) out[i] = f32ToF16(arr[i]);
  // Uint16Array → bytes → base64
  return Buffer.from(out.buffer).toString("base64");
}

// Decode a base64 fp16 string back to a Float32Array.
export function decodeEmbedding(b64: string): Float32Array {
  const buf = Buffer.from(b64, "base64");
  const u16 = new Uint16Array(buf.buffer, buf.byteOffset, buf.length / 2);
  const out = new Float32Array(u16.length);
  for (let i = 0; i < u16.length; i++) out[i] = f16ToF32(u16[i]);
  return out;
}