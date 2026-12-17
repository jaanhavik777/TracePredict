"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import { api } from "@/lib/api-client";
import { deliveryStates, rejectionMessages, type DeliveryEntry, type DeliveryState } from "@/lib/ops/delivery-contracts";
import { pretty, timestamp } from "@/components/ops/format";

type History = { entries: DeliveryEntry[]; hasMore: boolean; enabled: boolean };
const pageSize = 25;

export default function DeliveryHistory({ teamId, sourceId, name }: { teamId: string; sourceId: string; name: string }) {
  const [outcome, setOutcome] = useState<DeliveryState | "">("");
  const [offset, setOffset] = useState(0);
  const [revision, refresh] = useState(0);
  const [data, setData] = useState<History>();
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [retry, setRetry] = useState("");

  useEffect(() => {
    let current = true;
    setData(undefined);
    const params = new URLSearchParams({ teamId, sourceId, offset: String(offset) });
    if (outcome) params.set("status", outcome);
    api<History>(`/api/workspace/deliveries?${params}`).then((history) => {
      if (current) setData(history);
    }).catch((failure) => {
      if (current) setError(failure.message);
    });
    return () => { current = false; };
  }, [teamId, sourceId, outcome, offset, revision]);

  async function replay(id: string) {
    setRetry(id);
    setError("");
    setNotice("");
    try {
      await api("/api/workspace/deliveries", { method: "POST", body: { teamId, sourceId, deliveryId: id } });
      setNotice("Delivery requeued.");
      refresh((value) => value + 1);
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setRetry("");
    }
  }

  return <section id="delivery-history" className="card product-form">
    <h2>Delivery history · {name}</h2>
    <p className="muted">Trace signed events to their cases. Signature failures are shown by the sending tool.</p>
    <div className="row">
      <label>Outcome<select value={outcome} onChange={(event) => {
        setOutcome(event.target.value as DeliveryState | "");
        setOffset(0);
        setError("");
      }}>
        <option value="">All outcomes</option>
        {deliveryStates.map((value) => <option value={value} key={value}>{pretty(value)}</option>)}
      </select></label>
      <button type="button" className="btn btn-blue btn-sm" onClick={() => { setError(""); refresh((value) => value + 1); }}>Refresh</button>
    </div>
    {error && <p role="alert" className="error">{error}</p>}
    {notice && <p role="status" className="success">{notice}</p>}
    {!data && !error && <p role="status">Loading deliveries…</p>}
    {data && (data.entries.length === 0 ? <p className="muted">No deliveries match this filter.</p> :
      <div className="table-scroll"><table className="table">
        <thead><tr><th>Received</th><th>Outcome</th><th>Processing</th><th>Case</th><th>Action</th></tr></thead>
        <tbody>{data.entries.map((entry) => <tr key={entry.id}>
          <td>{timestamp(entry.received_at)}<details><summary>Delivery ID</summary><code>{entry.id}</code></details></td>
          <td><strong>{pretty(entry.outcome)}</strong>
            {entry.duplicate_count > 0 && <div className="muted">{entry.duplicate_count} duplicate{entry.duplicate_count === 1 ? "" : "s"}</div>}
          </td>
          <td>
            {entry.attempts > 0 && <div>{entry.attempts} attempt{entry.attempts === 1 ? "" : "s"}</div>}
            {entry.reason && <div className="muted">{rejectionMessages[entry.reason] ?? `Processing error (${entry.reason})`}</div>}
            {entry.processed_at && <div className="muted">Processed {timestamp(entry.processed_at)}</div>}
            {entry.outcome === "RETRYING" && entry.available_at && <div className="muted">Eligible after {timestamp(entry.available_at)}</div>}
          </td>
          <td>{entry.case_id ? <Link href={`/ops/cases/${entry.case_id}`}>Open case</Link> : "—"}</td>
          <td>{entry.outcome === "FAILED" && data.enabled && <button type="button" className="btn btn-blue btn-sm"
            disabled={Boolean(retry)} onClick={() => replay(entry.id)}>{retry === entry.id ? "Retrying…" : "Retry"}</button>}</td>
        </tr>)}</tbody>
      </table></div>
    )}
    {data && (offset > 0 || data.hasMore) && <div className="row">
      <button type="button" className="btn btn-blue btn-sm" disabled={offset === 0} onClick={() => setOffset(offset - pageSize)}>Previous</button>
      <button type="button" className="btn btn-blue btn-sm" disabled={!data.hasMore} onClick={() => setOffset(offset + pageSize)}>Next</button>
    </div>}
  </section>;
}
