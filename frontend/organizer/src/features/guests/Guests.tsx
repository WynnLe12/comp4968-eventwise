import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Badge, Button, Card, Icon } from "../../components/ui";
import { EmptyState, ErrorState, LoadingState, PageHeader } from "../../components/page";
import { useResource } from "../../hooks/useResource";
import { useEvents } from "../events/EventsContext";
import {
  isRsvpStatus,
  GuestApiError,
  listGuests,
  RSVP_LABELS,
  RSVP_STATUSES,
  type GuestRecord,
  type RsvpStatus,
} from "./services/guestApi";
import { attendeeCount, peopleByStatus, totalHeadcount } from "./guestHeadcount";
import { AddGuestModal } from "./AddGuestModal";
import { EditGuestModal } from "./EditGuestModal";
import "./guests.css";

const rsvpTone: Record<RsvpStatus, string> = {
  UNINVITED: "neutral",
  PENDING: "warning",
  ACCEPTED: "success",
  REJECTED: "danger",
};

const rsvpDisplay = Object.fromEntries(
  RSVP_STATUSES.map((status) => [status, { label: RSVP_LABELS[status], tone: rsvpTone[status] }]),
) as Record<RsvpStatus, { label: string; tone: string }>;

type StatusFilter = "ALL" | RsvpStatus;

/** The guest accepted but their plus-one isn't coming (counted under "Not coming"). */
function plusOneDeclined(guest: GuestRecord): boolean {
  return guest.rsvpStatus === "ACCEPTED" && guest.plusOneAttending === false;
}

/** After an accepted RSVP (Feature 8) the tag says whether the plus-one is coming. */
function plusOneLabel(guest: GuestRecord): string {
  if (guest.rsvpStatus === "ACCEPTED" && guest.plusOneAttending === true) return "+ plus-one coming";
  if (plusOneDeclined(guest)) return "· plus-one not coming";
  return "+ plus-one";
}

function guestName(guest: GuestRecord) {
  return [guest.firstName, guest.lastName].filter(Boolean).join(" ") || guest.email || "Unnamed guest";
}

const initials = (name: string) =>
  name
    .split(/[\s@.]+/)
    .filter(Boolean)
    .map((part) => part[0].toUpperCase())
    .slice(0, 2)
    .join("");

function errorText(error: unknown) {
  return error instanceof GuestApiError ? error.message : "We couldn't load your guest list. Please try again.";
}

const retainGuests = (error: unknown) => error instanceof GuestApiError && (error.status === 0 || error.status >= 500);

type GuestToast = (message: string, tone?: "success" | "error") => void;

export function Guests({ onToast }: { onToast: GuestToast }) {
  const { selectedId, userId, status } = useEvents();
  if (!selectedId || !userId) return <>
    <PageHeader page="guests" />
    {status === "loading" ? <LoadingState label="Loading your events..." /> :
      <EmptyState title="Select an event" message="Choose an event in the sidebar to see its guest list." icon="calendar" />}
  </>;
  return <EventGuests key={JSON.stringify([userId, selectedId])} eventId={selectedId} onToast={onToast} />;
}

function EventGuests({
  eventId,
  onToast,
}: {
  eventId: string;
  onToast: GuestToast;
}) {
  const [query, setQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("ALL");
  const { userId, expireSession, reloadDetails, isCurrentEvent } = useEvents();
  const accessRevision = useRef(0);
  const loadGuests = useCallback(async () => {
    const revision = accessRevision.current;
    const guests = await listGuests(eventId);
    if (revision === accessRevision.current) setAccessError("");
    return guests;
  }, [eventId]);
  const { data, loading, error, reload } = useResource(loadGuests, retainGuests);
  const guests = useMemo(() => data ?? [], [data]);
  const [editingId, setEditingId] = useState<string | null>(null);
  const editingGuest = editingId ? guests.find((g) => g.guestId === editingId) : undefined;
  const [adding, setAdding] = useState(false);
  const [accessError, setAccessError] = useState("");

  const handleAccessError = useCallback((status: number) => {
    if ((status !== 401 && status !== 403) || !userId || !isCurrentEvent(userId, eventId)) return;
    accessRevision.current++;
    setAdding(false);
    setEditingId(null);
    if (status === 401) {
      setAccessError("Your session has expired. Please sign in again.");
      expireSession();
    } else {
      setAccessError("You no longer have access to this guest list.");
      reloadDetails();
    }
  }, [eventId, userId, isCurrentEvent, expireSession, reloadDetails]);

  useEffect(() => {
    if (error instanceof GuestApiError) handleAccessError(error.status);
  }, [error, handleAccessError]);

  function refreshGuests() {
    if (loading) return;
    reload();
  }

  const openAdd = () => setAdding(true);
  const addModal =
    adding && eventId ? (
      <AddGuestModal
        eventId={eventId}
        onClose={() => setAdding(false)}
        onReview={() => { setAdding(false); refreshGuests(); }}
        onAccessError={handleAccessError}
        onAdded={(name) => {
          if (!userId || !isCurrentEvent(userId, eventId)) return;
          setAdding(false);
          onToast(name ? `${name} added to your guest list` : "Guest added");
          reload(); // Show the guest as the backend stored it.
        }}
      />
    ) : null;

  // People per RSVP status (a guest with a plus-one counts as 2), so the cards add up
  // to the total.
  const counts = useMemo(() => peopleByStatus(guests, RSVP_STATUSES), [guests]);

  if (loading && (!data || accessError))
    return (
      <>
        <PageHeader page="guests" />
        <LoadingState label="Loading your guest list..." />
      </>
    );

  if (accessError || (error && !data))
    return (
      <>
        <PageHeader page="guests" />
        <ErrorState message={accessError || errorText(error)} onRetry={refreshGuests} />
      </>
    );

  const warning = (Boolean(error) || loading) && <div className="inline-warning" role="status">
    <span>{loading ? "Refreshing your guest list..." : "We couldn't refresh your guest list. It may be out of date."}</span>
    <Button variant="secondary" disabled={loading} onClick={refreshGuests}>Refresh guest list</Button>
  </div>;

  if (!guests.length)
    return (
      <>
        <PageHeader page="guests" />
        {warning}
        <EmptyState
          title="Your guest list is ready to grow"
          message="Add guests one by one to begin collecting RSVPs."
          action={
            <Button onClick={openAdd} icon="plus">
              Add guest
            </Button>
          }
        />
        {addModal}
      </>
    );

  const needle = query.trim().toLowerCase();
  const filtered = guests.filter(
    (g) =>
      (statusFilter === "ALL" || g.rsvpStatus === statusFilter) &&
      // Name only: first + last name. Not the email, even when it's shown in place of a name.
      (!needle ||
        [g.firstName, g.lastName].filter(Boolean).join(" ").toLowerCase().includes(needle)),
  );

  return (
    <>
      <PageHeader
        page="guests"
        action={
          <Button onClick={openAdd} icon="plus">
            Add guest
          </Button>
        }
      />
      {warning}
      <div className="guest-summary">
        <div>
          <b>{counts.ACCEPTED}</b>
          <span>Coming</span>
          <i className="green" />
        </div>
        <div>
          <b>{counts.REJECTED}</b>
          <span>Not coming</span>
          <i className="coral" />
        </div>
        <div>
          <b>{counts.PENDING}</b>
          <span>Awaiting reply</span>
          <i className="gray" />
        </div>
        <div>
          <b>{counts.UNINVITED}</b>
          <span>Not invited</span>
        </div>
        <div>
          <b>{totalHeadcount(guests)}</b>
          <span>Total people</span>
        </div>
      </div>
      <Card>
        <div className="table-toolbar">
          <div className="search-input">
            <Icon name="search" />
            <input
              placeholder="Search by name..."
              aria-label="Search guests by name"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
          <div className="toolbar-actions">
            <select
              className="guest-status-filter"
              aria-label="Filter by RSVP status"
              value={statusFilter}
              onChange={(e) =>
                setStatusFilter(isRsvpStatus(e.target.value) ? e.target.value : "ALL")
              }
            >
              <option value="ALL">All RSVP statuses</option>
              {RSVP_STATUSES.map((status) => (
                <option value={status} key={status}>
                  {rsvpDisplay[status].label}
                </option>
              ))}
            </select>
          </div>
        </div>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Guest</th>
                <th>Attendee(s)</th>
                <th>RSVP</th>
                <th>Meal choice</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {filtered.map((g) => {
                const name = guestName(g);
                const status = rsvpDisplay[g.rsvpStatus];
                const hasName = Boolean(g.firstName || g.lastName);
                return (
                  <tr key={g.guestId}>
                    <td>
                      <div className="guest-name">
                        <span>{initials(name)}</span>
                        <b>
                          {name}
                          {g.plusOneAllowed && (
                            // A declined plus-one is the "Not coming" seat in the cards above: same coral color.
                            <small className={plusOneDeclined(g) ? "plus-one-declined" : undefined}> {plusOneLabel(g)}</small>
                          )}
                          {hasName && g.email && <small> · {g.email}</small>}
                        </b>
                      </div>
                    </td>
                    <td>{attendeeCount(g) ?? "-"}</td>
                    <td>
                      <Badge tone={status.tone}>{status.label}</Badge>
                    </td>
                    <td>
                      {g.mealChoice ?? "Not selected"}
                      {g.dietaryNotes && <small className="guest-dietary">{g.dietaryNotes}</small>}
                    </td>
                    <td>
                      <button
                        className="icon-btn"
                        aria-label={`Edit ${name}`}
                        title="Edit guest"
                        onClick={() => setEditingId(g.guestId)}
                      >
                        <Icon name="more" />
                      </button>
                    </td>
                  </tr>
                );
              })}
              {filtered.length === 0 && (
                <tr>
                  <td colSpan={5} className="guest-no-match">
                    No guests match your filters.{" "}
                    <button
                      className="text-link"
                      onClick={() => {
                        setQuery("");
                        setStatusFilter("ALL");
                      }}
                    >
                      Clear filters
                    </button>
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </Card>
      {addModal}
      {editingGuest && (
        <EditGuestModal
          key={editingGuest.guestId}
          guest={editingGuest}
          eventId={eventId}
          onClose={() => setEditingId(null)}
          onReview={() => { setEditingId(null); refreshGuests(); }}
          onAccessError={handleAccessError}
          onDeleted={(name) => {
            if (!userId || !isCurrentEvent(userId, eventId)) return;
            setEditingId(null);
            onToast(`${name} removed from your guest list`);
            reload(); // Show the list as the backend now has it.
          }}
          onSaved={(name) => {
            if (!userId || !isCurrentEvent(userId, eventId)) return;
            setEditingId(null);
            onToast(name ? `${name}'s details saved` : "Guest details saved");
            reload(); // Show the guest as the backend now has it.
          }}
        />
      )}
    </>
  );
}
