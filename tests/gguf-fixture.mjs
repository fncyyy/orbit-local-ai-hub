export const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };
export const u64 = (n) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b; };
const string = (value) => { const b = Buffer.from(value); return Buffer.concat([u64(b.length), b]); };
function typed(type, value) {
  if (type === 8) return string(value);
  if (type === 9) return Buffer.concat([u32(value.type), u64(value.values.length), ...value.values.map((v) => typed(value.type, v))]);
  if (type === 10) return u64(value);
  const widths = { 0: 1, 1: 1, 2: 2, 3: 2, 4: 4, 5: 4, 6: 4, 7: 1, 11: 8, 12: 8 };
  const methods = { 0: "writeUInt8", 1: "writeInt8", 2: "writeUInt16LE", 3: "writeInt16LE", 4: "writeUInt32LE", 5: "writeInt32LE", 6: "writeFloatLE", 7: "writeUInt8", 11: "writeBigInt64LE", 12: "writeDoubleLE" };
  const b = Buffer.alloc(widths[type]); b[methods[type]](type === 11 ? BigInt(value) : Number(value)); return b;
}
export function gguf(entries = llamaEntries(), { version = 3, tensorCount = 0 } = {}) {
  return Buffer.concat([Buffer.from("GGUF"), u32(version), u64(tensorCount), u64(entries.length), ...entries.map(([key, type, value]) => Buffer.concat([string(key), u32(type), typed(type, value)]))]);
}
export function llamaEntries() {
  return [
    ["general.architecture", 8, "llama"], ["general.name", 8, "Real model name"],
    ["general.size_label", 8, "8B"], ["general.file_type", 4, 15],
    ["llama.context_length", 4, 4096], ["llama.block_count", 4, 32],
    ["llama.embedding_length", 4, 4096], ["llama.attention.head_count", 4, 32],
    ["llama.attention.head_count_kv", 4, 8], ["tokenizer.chat_template", 8, "{{ messages }}"],
  ];
}

// Tiny F32 tensors for tests that exercise weight validation, not just metadata.
export function modelGguf(entries = llamaEntries(), names = ["token_embd.weight", "blk.0.attn_norm.weight"]) {
  const directory = Buffer.concat([
    gguf(entries, { tensorCount: names.length }),
    ...names.map((name, i) => Buffer.concat([string(name), u32(1), u64(8), u32(0), u64(32 * i)])),
  ]);
  return Buffer.concat([directory, Buffer.alloc((32 - directory.length % 32) % 32 + names.length * 32)]);
}
