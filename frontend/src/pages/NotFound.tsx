import { Compass } from "lucide-react";
import { Link } from "react-router-dom";
import { EmptyState } from "../components/EmptyState";

export default function NotFound() {
  return (
    <div className="py-10" data-testid="not-found">
      <EmptyState icon={<Compass size={24} />} title="This page does not exist"
        message="The link may be out of date. Pick a page from the sidebar or start from How It Works."
        action={<Link to="/" className="mt-1 text-ui-xs font-semibold text-primary hover:underline">Go to How It Works</Link>} />
    </div>
  );
}
