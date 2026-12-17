import Link from "next/link";
import type { CaseIntelligence } from "@/lib/ops/case-intelligence";
import { severityNames } from "@/lib/ops/contracts";
import { timestamp } from "./format";

export default function CaseIntelligencePanel({ intelligence, nextStep, deploymentCount, open }: {
  intelligence: CaseIntelligence;
  nextStep?: string;
  deploymentCount: number;
  open: boolean;
}) {
  const { relatedCases, severity, duration } = intelligence;
  return <section className="ops-card ops-padded" aria-labelledby="case-intelligence">
    <h2 id="case-intelligence">Case intelligence</h2>
    {open && <div className="ops-profile-grid">
      <div>
        <h3>Suggested next steps</h3>
        {nextStep || deploymentCount || relatedCases.length ? <ul>
          {deploymentCount > 0 && <li><a href="#service-impact">Review {deploymentCount} recent {deploymentCount === 1 ? "deployment" : "deployments"} for the affected service</a>.</li>}
          {relatedCases.length > 0 && <li><Link href={`/ops/cases/${relatedCases[0].caseId}`}>Compare the closest resolved case</Link> and see whether its resolution applies.</li>}
          {nextStep && <li><a href="#case-runbook">Continue the runbook</a> · {nextStep}</li>}
        </ul> : <p className="ops-muted">Add an investigation event as you confirm what changed.</p>}
      </div>
      <div>
        <h3>Historical estimates</h3>
        {severity && <p>Suggested severity <strong>{severityNames[severity.value]}</strong> <small>· {severity.similarCases} similar cases</small></p>}
        {duration && <p>Estimated time from opening to resolution <strong>{duration.value} min</strong> <small>· {duration.similarCases} similar cases</small></p>}
        {severity || duration
          ? <p className="ops-muted">Each shown estimate beat a workspace baseline on {severity?.validationCases ?? duration?.validationCases} past cases tested in chronological order.</p>
          : <p className="ops-muted">Estimates appear when enough comparable cases are available and the method beats the workspace baseline.</p>}
      </div>
    </div>}
    <h3>Similar resolved cases</h3>
    {relatedCases.length ? <ul className="ops-items">{relatedCases.map((item) => <li key={item.caseId}>
      <div><strong><Link href={`/ops/cases/${item.caseId}`}>{item.title}</Link></strong>
        <small>{item.reasons.join(" · ")} · {timestamp(String(item.resolvedAt))}</small>
        <p>{item.resolution}</p>
      </div>
    </li>)}</ul> : <p className="ops-muted">No comparable resolved cases in this workspace yet.</p>}
  </section>;
}
