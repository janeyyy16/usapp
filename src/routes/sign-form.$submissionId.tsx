import { createFileRoute } from "@tanstack/react-router";
import { SignCustomFormPage } from "@/components/SignCustomFormPage";

// The person's no-login link for a custom form the company signed first (migration 0536).
export const Route = createFileRoute("/sign-form/$submissionId")({
  ssr: false,
  validateSearch: (search: Record<string, unknown>) => ({ t: typeof search.t === "string" ? search.t : "" }),
  head: () => ({
    meta: [{ title: `Sign — Admin Hub Solutions` }],
  }),
  component: RouteComponent,
});

function RouteComponent() {
  const { submissionId } = Route.useParams();
  const { t } = Route.useSearch();
  return <SignCustomFormPage submissionId={submissionId} token={t} />;
}
