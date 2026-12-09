import { CalendarCheck2, GitBranch, RefreshCw } from "lucide-react";
import { Link } from "react-router-dom";
import { EmptyState } from "../../components/EmptyState";
import { ErrorState } from "../../components/ErrorState";
import { PageHeader } from "../../components/PageHeader";
import { SkeletonCard, SkeletonTiles } from "../../components/Skeleton";
import { Button } from "../../components/ui";
import { DigestView } from "../../features/digest/DigestView";
import { useApi } from "../../hooks/useApi";
import type { Digest } from "../../lib/types";

/** The current weekly digest (GET /api/digests/current); null → nothing published yet. */
export default function WeeklyUpdate() {
  const api = useApi<Digest | null>("/digests/current");
  const d = api.data;
  let body;
  if (api.error && !d) {
    body = <ErrorState error={api.error} title="The weekly update could not load" onRetry={api.reload} />;
  } else if (api.loading && !d) {
    body = <div className="space-y-4" role="status" aria-label="Loading the weekly update"><SkeletonCard lines={2} /><SkeletonTiles count={4} /><SkeletonCard lines={8} /></div>;
  } else if (!d) {
    body = (
      <EmptyState icon={<CalendarCheck2 size={24} />} title="No weekly update has been published yet"
        message="The weekly job publishes a digest every Monday at 07:00 UTC (the schedule is paused in this demo). Start it from Pipelines to publish one now."
        action={<Link to="/pipelines" className="mt-1 inline-flex items-center gap-1 text-ui-xs font-semibold text-primary hover:underline" data-testid="run-job-link"><GitBranch size={13} /> Run the weekly job</Link>} />
    );
  } else {
    body = <DigestView digest={d} headerActions={<Button variant="ghost" size="sm" icon={<RefreshCw size={13} />} onClick={api.reload} aria-label="Refresh">Refresh</Button>} />;
  }
  return (
    <div data-testid="weekly-page">
      <PageHeader eyebrow="Updates" title="Weekly Update" icon={<CalendarCheck2 size={18} />} meta={api}
        why="This week's four answers per region — top and bottom sellers, active channels at zero or below, expiring contracts and legal or compliance issues — from NetSuite and Dynamics 365 revenue conformed through the Global MDM." />
      {body}
    </div>
  );
}
