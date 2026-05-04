// One-time upload of the processed index files to Vercel Blob.
// Run after `npm run ingest` and `npm run summarize` finish.
//
// Reads from data/processed/, uploads each file to Blob with a stable filename,
// and prints the resulting URLs so you can drop the base URL into your env.

import { put } from "@vercel/blob";
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";

const PROCESSED_DIR = join(process.cwd(), "data", "processed");

// The files the loader needs at runtime. Keep these names stable —
// the loader fetches by exact filename.
const FILES = [
  "chunks.jsonl",
  "chunk_embeddings.jsonl",
  "meeting_summaries.jsonl",
  "summary_embeddings.jsonl",
  "bm25_chunks.json",
];

async function uploadFile(filename: string): Promise<{ filename: string; url: string } | null> {
  const path = join(PROCESSED_DIR, filename);
  if (!existsSync(path)) {
    console.warn(`  skip: ${filename} (not found — did ingestion finish?)`);
    return null;
  }
  const data = readFileSync(path);
  const sizeMB = (data.length / 1024 / 1024).toFixed(1);
  console.log(`  uploading ${filename} (${sizeMB} MB)...`);

  // addRandomSuffix: false gives us a stable, predictable URL.
  // allowOverwrite: true lets us re-upload if we re-run ingestion later.
  const blob = await put(filename, data, {
    access: "public",
    addRandomSuffix: false,
    allowOverwrite: true,
  });

  console.log(`  done: ${filename}`);
  return { filename, url: blob.url };
}

async function main() {
  if (!process.env.BLOB_READ_WRITE_TOKEN) {
    throw new Error(
      "BLOB_READ_WRITE_TOKEN not set. Add it to your .env file.",
    );
  }

  const results = await Promise.all(FILES.map(uploadFile));

  const urls: Record<string, string> = {};
  let baseUrl: string | null = null;
  for (const result of results) {
    if (!result) continue;
    urls[result.filename] = result.url;
    if (!baseUrl) {
      // Derive the base URL once. Blob URLs look like:
      //   https://abc123xyz.public.blob.vercel-storage.com/chunks.jsonl
      const u = new URL(result.url);
      baseUrl = `${u.protocol}//${u.host}`;
    }
  }

  console.log("");
  console.log("=== Upload complete ===");
  console.log("");
  console.log("Add this to your local .env AND to Vercel project env vars:");
  console.log("");
  console.log(`BLOB_BASE_URL=${baseUrl}`);
  console.log("");
  console.log("Individual URLs (for sanity checking):");
  for (const [name, url] of Object.entries(urls)) {
    console.log(`  ${name}: ${url}`);
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
