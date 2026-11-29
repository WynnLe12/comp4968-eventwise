import type { ReactNode } from "react";
import { EmptyState, LoadingState, PageHeader } from "../../components/page";
import { Button } from "../../components/ui";
import type { Page } from "../../types";
import { useEvents } from "./EventsContext";

export function EventWorkspace({
  page,
  children,
}: {
  page: Page;
  children: ReactNode;
}) {
  const {
    status,
    error,
    refreshing,
    refresh,
    openCreate,
    detailsStatus,
    detailsError,
    detailsErrorStatus,
    eventDetails,
    reloadDetails,
  } = useEvents();
  if (page === "templates") return children;
  if (status === "loading")
    return <LoadingState label="Loading your events..." />;
  if (status === "error")
    return (
      <div role="alert">
        <EmptyState
          title="Unable to load events"
          message={error}
          action={<Button disabled={refreshing} onClick={() => void refresh()}>Try again</Button>}
        />
      </div>
    );
  if (status === "empty" && page !== "coplanners")
    return (
      <EmptyState
        title="No events yet"
        message="There are no events available for your account."
        action={
          <Button onClick={openCreate} icon="plus">
            Create event
          </Button>
        }
      />
    );
  const denied = [401, 403, 404, 409].includes(detailsErrorStatus ?? 0);
  if ((page === "dashboard" || (denied && page !== "events")) && detailsStatus === "error" && !eventDetails) {
    return (
      <div role="alert">
        <EmptyState title={detailsErrorStatus === 403 ? "Event access unavailable" : detailsErrorStatus === 404
          ? "Event not found" : "We couldn't load this event"} message={detailsError}
          action={<>
            {!denied && <Button onClick={reloadDetails}>Try again</Button>}
            <Button variant="secondary" disabled={refreshing} onClick={() => void refresh().then(reloadDetails)}>Refresh events</Button>
          </>} />
      </div>
    );
  }
  if (page === "dashboard") {
    if (detailsStatus === "idle") {
      return (
        <EmptyState
          title="Select an event"
          message="Choose an event from the event switcher to view its dashboard."
        />
      );
    }
    if (detailsStatus === "loading")
      return <LoadingState label="Loading event details..." />;
  }
  // Keep unconnected feature screens from presenting sample data as this event's data.
  if (page === "alerts")
    return (
      <>
        <PageHeader page={page} />
        <EmptyState
          title="Event information unavailable"
          message="This section is not available for this event yet."
        />
      </>
    );
  const warning = status === "ready" && error;
  const detailsWarning = detailsStatus === "error" && eventDetails;
  return <>
    {warning && <div className="inline-warning" role="status">
      <span>{warning}</span>
      <Button variant="secondary" disabled={refreshing} onClick={() => void refresh()}>
        {refreshing ? "Refreshing..." : "Try again"}
      </Button>
    </div>}
    {detailsWarning && <div className="inline-warning" role="status">
      <span>We couldn't refresh this event. Some information may be out of date.</span>
      <Button variant="secondary" onClick={reloadDetails}>Refresh event</Button>
    </div>}
    {children}
  </>;
}
