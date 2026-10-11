import { CircleGauge } from "lucide-react";
import { estimateMemory } from "./memory-plan.mjs";
import type { MemoryConfig, GgufMetadata } from "./memory-plan.mjs";
import type { RemoteModel } from "./orbit-api";
import "./memory-panel.css";

const gib = (bytes: number) => `${(bytes / 1024 ** 3).toFixed(2)} GiB`;

export function ModelMetadataFacts({ metadata, reason }: { metadata?: GgufMetadata | null; reason?: string | null }) {
  if (!metadata)
    return (
      <p className="vram-fit-note">
        Header metadata unavailable{reason ? `: ${reason}` : ""}. Profile values use filename hints.
      </p>
    );
  const heads = metadata.headCountKv;
  const kvHeads = Array.isArray(heads) ? `${[...new Set(heads)].join(" / ")} (per layer)` : (heads ?? "Unknown");
  return (
    <dl>
      <div>
        <dt>Transformer layers</dt>
        <dd>{metadata.blockCount ?? "Unknown"}</dd>
      </div>
      <div>
        <dt>KV heads</dt>
        <dd>{kvHeads}</dd>
      </div>
      <div>
        <dt>Chat template</dt>
        <dd>{metadata.chatTemplate ? "Present in GGUF" : "Absent from GGUF"}</dd>
      </div>
      <div>
        <dt>Tensors</dt>
        <dd>{metadata.tensorCount.toLocaleString()}</dd>
      </div>
    </dl>
  );
}

export function MemoryPanel({
  model,
  config,
  gpuTotalBytes,
  onOverview,
}: {
  model: RemoteModel | null;
  config: MemoryConfig;
  gpuTotalBytes: number | null;
  onOverview: () => void;
}) {
  const estimate = estimateMemory({ metadata: model?.metadata, sizeBytes: model?.sizeBytes, gpuTotalBytes, config });
  const trained = model?.metadata?.contextLength;
  return (
    <aside className="data-panel vram-panel memory-plan-panel">
      <div className="panel-title">
        <div>
          <h3>Memory planning</h3>
          <p>GPU 0 measured capacity · estimated allocations</p>
        </div>
        <CircleGauge size={18} />
      </div>
      <dl className="memory-facts">
        <div>
          <dt>GPU capacity</dt>
          <dd>{gpuTotalBytes ? gib(gpuTotalBytes) : "Unavailable"}</dd>
        </div>
        <div>
          <dt>Model on disk</dt>
          <dd>{model?.sizeBytes ? gib(model.sizeBytes) : "Unavailable"}</dd>
        </div>
        {estimate.status === "estimated" && (
          <>
            <div>
              <dt>GPU weights ({Math.round(estimate.offloadedFraction * 100)}% layers)</dt>
              <dd>{gib(estimate.weightsBytes)}</dd>
            </div>
            <div>
              <dt>
                GPU KV · {estimate.context.toLocaleString()} tokens
                <br />K {estimate.cacheTypeK} / V {estimate.cacheTypeV}
                {!estimate.kvOffload && " · CPU cache"}
              </dt>
              <dd>{gib(estimate.kvBytes)}</dd>
            </div>
            <div>
              <dt>Compute overhead allowance</dt>
              <dd>{gib(estimate.overheadBytes)}</dd>
            </div>
            <div>
              <dt>Estimated total</dt>
              <dd>
                {gib(estimate.totalBytes)}
                {estimate.fits === false && <small className="memory-plan-warning">Exceeds capacity</small>}
              </dd>
            </div>
            <div>
              <dt>Largest context that fits (estimate)</dt>
              <dd>{estimate.maxContext == null ? "Unavailable" : `${estimate.maxContext.toLocaleString()} tokens`}</dd>
            </div>
          </>
        )}
        <div>
          <dt>Trained context</dt>
          <dd>{trained ? `${trained.toLocaleString()} tokens` : "Unknown"}</dd>
        </div>
      </dl>
      <p className="memory-guidance">
        {estimate.status === "unavailable" ? `Estimate unavailable: ${estimate.reason}` : estimate.note}{" "}
        {trained && config.context && config.context > trained
          ? "Requested context exceeds trained context; quality may degrade. "
          : ""}
        The fit limit is a capacity estimate, not a supported training limit. Explicit multi-GPU splits, projector and
        draft allocations require separate planning. Check launch logs and live usage.
      </p>
      <button type="button" className="ui-button full" onClick={onOverview}>
        View live GPU usage
      </button>
    </aside>
  );
}
