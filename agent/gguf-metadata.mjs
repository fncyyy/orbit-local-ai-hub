import { open, realpath, stat } from "node:fs/promises";
import { basename } from "node:path";

// llama_ftype, not ggml tensor type IDs. Unknown IDs retain filename fallback.
const FILE_TYPES = new Map([
  [0, "F32"],
  [1, "F16"],
  [2, "Q4_0"],
  [3, "Q4_1"],
  [7, "Q8_0"],
  [8, "Q5_0"],
  [9, "Q5_1"],
  [10, "Q2_K"],
  [11, "Q3_K_S"],
  [12, "Q3_K_M"],
  [13, "Q3_K_L"],
  [14, "Q4_K_S"],
  [15, "Q4_K_M"],
  [16, "Q5_K_S"],
  [17, "Q5_K_M"],
  [18, "Q6_K"],
  [19, "IQ2_XXS"],
  [20, "IQ2_XS"],
  [21, "Q2_K_S"],
  [22, "IQ3_XS"],
  [23, "IQ3_XXS"],
  [24, "IQ1_S"],
  [25, "IQ4_NL"],
  [26, "IQ3_S"],
  [27, "IQ3_M"],
  [28, "IQ2_S"],
  [29, "IQ2_M"],
  [30, "IQ4_XS"],
  [31, "IQ1_M"],
  [32, "BF16"],
  [36, "TQ1_0"],
  [37, "TQ2_0"],
  [38, "MXFP4_MOE"],
  [39, "NVFP4"],
  [40, "Q1_0"],
  [41, "Q2_0"],
]);
const WIDTHS = [1, 1, 2, 2, 4, 4, 4, 1, null, null, 8, 8, 8];
const SUFFIXES = new Set([
  "context_length",
  "block_count",
  "embedding_length",
  "attention.head_count",
  "attention.head_count_kv",
  "attention.key_length",
  "attention.value_length",
  "attention.sliding_window",
  "expert_count",
  "expert_used_count",
]);
const cache = new Map();
export const GGUF_LIMITS = Object.freeze({ maxBytesRead: 16 * 1024 ** 2, maxMetadataBytes: 256 * 1024 ** 2, maxArrayLength: 2_000_000 });

class HeaderReader {
  constructor(file, size, limits) {
    this.file = file;
    this.size = size;
    this.limits = limits;
    this.position = 0;
    this.bytesRead = 0;
    this.buffer = Buffer.alloc(32 * 1024);
    this.start = 0;
    this.length = 0;
  }
  bounds(count) {
    if (!Number.isSafeInteger(count) || count < 0) throw new Error("Invalid GGUF length");
    if (this.position + count > this.size) throw new Error("Truncated GGUF metadata");
    if (this.position + count > this.limits.maxMetadataBytes) throw new Error("GGUF metadata traversal limit exceeded");
  }
  skip(count) {
    this.bounds(count);
    this.position += count;
  }
  async take(count, guaranteed = count) {
    this.bounds(count);
    if (count > this.buffer.length) throw new Error("GGUF string exceeds materialization limit");
    const offset = this.position - this.start;
    if (offset < 0 || offset + count > this.length) {
      // Read ahead only within bytes guaranteed to belong to metadata. For a
      // string array, remaining length prefixes provide that lower bound.
      const amount = Math.min(this.buffer.length, guaranteed, this.size - this.position, this.limits.maxMetadataBytes - this.position);
      if (this.bytesRead + amount > this.limits.maxBytesRead) throw new Error("GGUF header read limit exceeded");
      this.start = this.position;
      this.length = 0;
      while (this.length < amount) {
        const { bytesRead } = await this.file.read(this.buffer, this.length, amount - this.length, this.start + this.length);
        this.bytesRead += bytesRead;
        if (!bytesRead) throw new Error("Truncated GGUF metadata");
        this.length += bytesRead;
      }
    }
    const value = this.buffer.subarray(this.position - this.start, this.position - this.start + count);
    this.position += count;
    return value;
  }
  async u32() {
    return (await this.take(4)).readUInt32LE();
  }
  async u64(guaranteed = 8) {
    const value = (await this.take(8, guaranteed)).readBigUInt64LE();
    if (value > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error("GGUF integer exceeds safe range");
    return Number(value);
  }
  async string(keep, guaranteed = 8) {
    const length = await this.u64(guaranteed);
    if (!keep) {
      this.skip(length);
      return undefined;
    }
    return (await this.take(length)).toString("utf8");
  }
  async skipStrings(count) {
    // Keep the hot tokenizer loop synchronous within each buffered block.
    // Millions of per-element promises make a 40-model scan needlessly slow.
    for (let i = 0; i < count; i++) {
      const offset = this.position - this.start;
      let data;
      if (offset >= 0 && offset + 8 <= this.length) {
        this.bounds(8);
        data = this.buffer.subarray(offset, offset + 8);
        this.position += 8;
      } else data = await this.take(8, (count - i) * 8);
      const length = data.readBigUInt64LE();
      if (length > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error("Invalid GGUF string length");
      this.skip(Number(length));
    }
  }
  async value(type, keep) {
    if (type === 8) return this.string(keep);
    if (type === 9) {
      const elementType = await this.u32();
      const count = await this.u64();
      if (count > this.limits.maxArrayLength || elementType === 9 || !(elementType in WIDTHS)) throw new Error("Invalid or oversized GGUF array");
      if (keep && count > 4096) throw new Error("GGUF per-layer array exceeds limit");
      if (!keep && elementType !== 8) {
        this.skip(count * WIDTHS[elementType]);
        return undefined;
      }
      if (!keep) {
        await this.skipStrings(count);
        return undefined;
      }
      const values = keep ? [] : null;
      for (let i = 0; i < count; i++) {
        const value = elementType === 8 ? await this.string(keep, (count - i) * 8) : await this.value(elementType, keep);
        if (keep) values.push(value);
      }
      return values ?? undefined;
    }
    const width = WIDTHS[type];
    if (!width) throw new Error(`Unknown GGUF metadata type ${type}`);
    if (!keep) {
      this.skip(width);
      return undefined;
    }
    const data = await this.take(width);
    switch (type) {
      case 0:
        return data.readUInt8();
      case 1:
        return data.readInt8();
      case 2:
        return data.readUInt16LE();
      case 3:
        return data.readInt16LE();
      case 4:
        return data.readUInt32LE();
      case 5:
        return data.readInt32LE();
      case 6:
        return data.readFloatLE();
      case 7:
        if (data[0] > 1) throw new Error("Invalid GGUF boolean");
        return Boolean(data[0]);
      case 10:
      case 11: {
        const value = type === 10 ? data.readBigUInt64LE() : data.readBigInt64LE();
        if (value > BigInt(Number.MAX_SAFE_INTEGER) || value < BigInt(Number.MIN_SAFE_INTEGER)) throw new Error("GGUF integer exceeds safe range");
        return Number(value);
      }
      case 12:
        return data.readDoubleLE();
    }
  }
}

// Inspect the tensor directory without loading weights. A vocabulary GGUF can
// have the same architecture and tokenizer metadata as the actual model.
async function inspectWeights(reader, count, alignment = 32) {
  if (!Number.isSafeInteger(alignment) || alignment < 1 || alignment > 65536 || alignment & (alignment - 1))
    throw new Error("Invalid GGUF alignment");
  if (count > 100_000) throw new Error("Invalid GGUF tensor count");
  let embeddings = false;
  let firstBlock = false;
  let dataEnd = 0;
  for (let i = 0; i < count; i++) {
    // Even a one-dimensional tensor needs at least 32 bytes of descriptors.
    const name = await reader.string(true, (count - i) * 32);
    const dimensions = await reader.u32();
    if (!name || dimensions < 1 || dimensions > 4) throw new Error("Invalid GGUF tensor descriptor");
    let elements = 1;
    for (let axis = 0; axis < dimensions; axis++) elements *= await reader.u64();
    if (!elements || !Number.isSafeInteger(elements)) throw new Error("Invalid GGUF tensor shape");
    const type = await reader.u32();
    const offset = await reader.u64();
    // Use a conservative lower bound for unknown quantizations.
    const bytes = type === 0 ? elements * 4 : type === 1 || type === 30 ? elements * 2 : Math.ceil(elements / 8);
    dataEnd = Math.max(dataEnd, offset + bytes);
    if (name === "token_embd.weight") embeddings = true;
    if (name.startsWith("blk.0.")) firstBlock = true;
  }
  if (Math.ceil(reader.position / alignment) * alignment + dataEnd > reader.size) throw new Error("Truncated GGUF weights");
  return { embeddings, firstBlock };
}

async function parse(pathname, info, limits) {
  let file;
  let reader;
  try {
    file = await open(pathname, "r");
    reader = new HeaderReader(file, info.size, limits);
    const magic = (await reader.take(4)).toString();
    if (magic === "FUGG") throw new Error("Big-endian GGUF is unsupported");
    if (magic !== "GGUF") throw new Error("Invalid GGUF magic");
    const version = await reader.u32();
    if (version === 0x02000000 || version === 0x03000000) throw new Error("Big-endian GGUF is unsupported");
    if (version !== 2 && version !== 3) throw new Error(`Unsupported GGUF version ${version}`);
    const tensorCount = await reader.u64();
    if (limits.verifyWeights && !tensorCount && !/-00001-of-\d{5}\.gguf$/i.test(pathname))
      return { metadata: null, noWeights: true, reason: "This GGUF contains no model weights.", bytesRead: reader.bytesRead };
    const count = await reader.u64();
    if (count > 100_000) throw new Error("GGUF metadata entry limit exceeded");
    const values = new Map();
    let chatTemplate = false;
    for (let i = 0; i < count; i++) {
      const key = await reader.string(true);
      if (key.length > 1024) throw new Error("GGUF metadata key exceeds limit");
      const type = await reader.u32();
      if (key === "tokenizer.chat_template" || key.startsWith("tokenizer.chat_template.")) chatTemplate = true;
      const keep =
        [
          "general.architecture",
          "general.name",
          "general.size_label",
          "general.file_type",
          "general.type",
          "general.alignment",
          "split.count",
        ].includes(key) || [...SUFFIXES].some((suffix) => key.endsWith(`.${suffix}`));
      const value = await reader.value(type, keep);
      if (keep) values.set(key, value);
    }
    const string = (key) => (typeof values.get(key) === "string" ? values.get(key) : null);
    const architecture = string("general.architecture");
    const number = (suffix) => {
      const value = values.get(`${architecture}.${suffix}`);
      return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
    };
    const headCount = number("attention.head_count");
    const embeddingLength = number("embedding_length");
    const heads = values.get(`${architecture}.attention.head_count_kv`);
    const headCountKv =
      typeof heads === "number" || (Array.isArray(heads) && heads.every((value) => Number.isInteger(value) && value >= 0)) ? heads : null;
    const fileType = values.get("general.file_type") ?? null;
    const projector = architecture === "clip" || string("general.type") === "mmproj" || /^mmproj(?:[-_.]|$)/i.test(basename(pathname));
    return {
      metadata: {
        version,
        tensorCount,
        type: string("general.type"),
        weights: limits.verifyWeights ? await inspectWeights(reader, tensorCount, values.get("general.alignment")) : undefined,
        architecture,
        name: string("general.name"),
        sizeLabel: string("general.size_label"),
        fileType,
        quantization: FILE_TYPES.get(fileType) ?? null,
        contextLength: number("context_length"),
        blockCount: number("block_count"),
        embeddingLength,
        headCount,
        headCountKv,
        keyLength: number("attention.key_length") ?? (headCount && embeddingLength != null ? embeddingLength / headCount : null),
        valueLength: number("attention.value_length") ?? (headCount && embeddingLength != null ? embeddingLength / headCount : null),
        slidingWindow: values.get(`${architecture}.attention.sliding_window`) ?? null,
        expertCount: number("expert_count"),
        expertUsedCount: number("expert_used_count"),
        chatTemplate,
        projector,
        splitCount: values.get("split.count") ?? 1,
      },
      reason: null,
      bytesRead: reader.bytesRead,
    };
  } catch (error) {
    return { metadata: null, reason: error.message, bytesRead: reader?.bytesRead ?? 0 };
  } finally {
    if (file) await file.close();
  }
}

// Store in-flight promises as well: overlapping scans reuse one header read.
export async function readGgufMetadata(pathname, options = {}) {
  try {
    const path = await realpath(pathname);
    const info = await stat(path);
    const limits = { ...GGUF_LIMITS, ...options };
    const key = `${path}\0${info.size}\0${info.mtimeMs}\0${JSON.stringify(limits)}`;
    if (!cache.has(key)) {
      if (cache.size >= 512) cache.delete(cache.keys().next().value);
      cache.set(key, parse(path, info, limits));
    }
    return await cache.get(key);
  } catch (error) {
    return { metadata: null, reason: error.message, bytesRead: 0 };
  }
}

export function applyGgufMetadata(model, result) {
  const metadata = result.metadata;
  return {
    ...model,
    metadata,
    metadataReason: result.reason,
    ...(metadata
      ? {
          name: metadata.name || model.name,
          quantization: metadata.quantization || model.quantization,
          parameters: metadata.sizeLabel || model.parameters,
          architecture: metadata.architecture,
          trainedContext: metadata.contextLength,
          projector: metadata.projector,
          vision: metadata.projector || model.vision,
        }
      : {}),
  };
}
