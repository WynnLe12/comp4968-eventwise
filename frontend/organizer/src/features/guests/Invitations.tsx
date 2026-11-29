// Invitations & RSVP for organizers (Feature 8). Sets the RSVP deadline, start time,
// reminder and note, sends each guest a private RSVP link by email, and shows where
// responses stand. Guests answer on the public /rsvp/:token page (GuestRsvp.tsx).

import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { EmptyState, ErrorState, LoadingState, PageHeader } from "../../components/page";
import { Button, Card, Field, SelectField, TextAreaField } from "../../components/ui";
import { useEvents } from "../events/EventsContext";
import { EventSessionError, type OrganizerEvent } from "../events/services/eventApi";
import { GuestApiError, listGuests, RSVP_LABELS, RSVP_STATUSES, type GuestRecord, type RsvpStatus } from "./services/guestApi";
import {
  formatEventDate,
  formatInstant,
  formatStartTime,
  getRsvpSettings,
  RsvpApiError,
  sendInvitations,
  type RsvpSettings,
} from "./services/rsvpApi";
import "./invitations.css";

const FORM_ID = "rsvp-settings-form";
const DAY_MS = 24 * 60 * 60 * 1000;
const MESSAGE_MAX = 1000;
const REMINDER_OPTIONS = [
  { value: "0", label: "No reminder" },
  { value: "1", label: "1 day before the deadline" },
  { value: "2", label: "2 days before the deadline" },
  { value: "3", label: "3 days before the deadline" },
  { value: "7", label: "1 week before the deadline" },
];
const EMAIL = /^[^\s@]{1,64}@[^\s@]+\.[^\s@]+$/;

interface Draft {
  startTime: string;
  /** datetime-local value in the organizer's own time zone, e.g. "2026-11-30T23:59". */
  deadline: string;
  reminderDays: string;
  message: string;
  includePending: boolean;
}

interface Loaded {
  eventId: string;
  settings: RsvpSettings | null;
  guests: GuestRecord[];
}

/** "YYYY-MM-DDTHH:MM" for a datetime-local input, in the browser's time zone. */
function toLocalInput(instant: Date): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${instant.getFullYear()}-${pad(instant.getMonth() + 1)}-${pad(instant.getDate())}T${pad(instant.getHours())}:${pad(instant.getMinutes())}`;
}

/** Starting values: the saved settings, or a deadline one week before the event at 11:59 PM. */
function initialDraft(settings: RsvpSettings | null, eventDate: string | null): Draft {
  if (settings) {
    const days = settings.reminderAt ? Math.round((Date.parse(settings.deadline) - Date.parse(settings.reminderAt)) / DAY_MS) : 0;
    return {
      startTime: settings.startTime ?? "",
      deadline: toLocalInput(new Date(settings.deadline)),
      reminderDays: REMINDER_OPTIONS.some((option) => option.value === String(days)) ? String(days) : "0",
      message: settings.message ?? "",
      includePending: false,
    };
  }
  let deadline = "";
  if (eventDate) {
    const suggested = new Date(`${eventDate}T23:59:00`);
    suggested.setDate(suggested.getDate() - 7);
    if (suggested.getTime() > Date.now()) deadline = toLocalInput(suggested);
  }
  return { startTime: "", deadline, reminderDays: "2", message: "", includePending: false };
}

function submissionSummary(accepted: number, failed: number, skipped: number): string {
  const parts = ["RSVP settings saved."];
  if (accepted) parts.push(`${accepted} invitation${accepted === 1 ? " submitted." : "s submitted."}`);
  if (failed) parts.push(`We couldn't confirm submission for ${failed} invitation${failed === 1 ? "" : "s"}. Review the guest list before sending more.`);
  if (!accepted && !failed) parts.push("No new invitations to send.");
  if (skipped) parts.push(`${skipped} guest${skipped === 1 ? " was" : "s were"} skipped because their email address is missing or invalid.`);
  return parts.join(" ");
}

export function Invitations() {
  const { selectedEvent, userId } = useEvents();
  if (!selectedEvent || !userId) {
    return <>
      <PageHeader page="invitations" />
      <EmptyState title="Select an event" message="Choose an event in the sidebar to send its invitations." icon="calendar" />
    </>;
  }
  return <EventInvitations key={JSON.stringify([userId, selectedEvent.event_id])} event={selectedEvent} />;
}

function EventInvitations({ event }: { event: OrganizerEvent }) {
  const { expireSession, reloadDetails } = useEvents();
  const eventId = event.event_id;
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [loadError, setLoadError] = useState("");
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    setLoaded(null);
    setLoadError("");
    const controller = new AbortController();
    Promise.all([getRsvpSettings(eventId, controller.signal), listGuests(eventId)])
      .then(([settings, guests]) => {
        if (!controller.signal.aborted) setLoaded({ eventId, settings, guests });
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        if ((error instanceof EventSessionError && !error.unavailable) ||
            (error instanceof GuestApiError && error.status === 401)) expireSession();
        if ((error instanceof RsvpApiError || error instanceof GuestApiError) && error.status === 403) reloadDetails();
        setLoadError(error instanceof EventSessionError || error instanceof RsvpApiError || error instanceof GuestApiError
          ? error.message : "We couldn't load your invitations. Please try again.");
      });
    return () => controller.abort();
  }, [eventId, attempt, expireSession, reloadDetails]);

  if (loadError) {
    return (
      <>
        <PageHeader page="invitations" />
        <ErrorState message={loadError} onRetry={() => setAttempt((value) => value + 1)} />
      </>
    );
  }
  if (!loaded || loaded.eventId !== eventId) {
    return (
      <>
        <PageHeader page="invitations" />
        <LoadingState label="Loading your invitations..." />
      </>
    );
  }
  return (
    <InvitationBuilder
      eventId={eventId}
      eventName={event.name}
      eventDate={event.event_date}
      venue={event.venue}
      loaded={loaded}
      onSaved={(settings, guests) => setLoaded(current => current?.eventId === eventId ? { eventId, settings, guests } : current)}
      onSessionExpired={expireSession}
      onAccessRevoked={reloadDetails}
    />
  );
}

function InvitationBuilder({
  eventId,
  eventName,
  eventDate,
  venue,
  loaded,
  onSaved,
  onSessionExpired,
  onAccessRevoked,
}: {
  eventId: string;
  eventName: string;
  eventDate: string | null;
  venue: string | null;
  loaded: Loaded;
  onSaved: (settings: RsvpSettings | null, guests: GuestRecord[]) => void;
  onSessionExpired: () => void;
  onAccessRevoked: () => void;
}) {
  const { settings, guests } = loaded;
  const [draft, setDraft] = useState<Draft>(() => initialDraft(settings, settings?.eventDate ?? eventDate));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState("");
  const [notice, setNotice] = useState<{ text: string; warning: boolean } | null>(null);
  const [sending, setSending] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [staleGuests, setStaleGuests] = useState(false);
  const [review, setReview] = useState<"needed" | "ready" | null>(null);
  const [accessError, setAccessError] = useState("");
  const pending = useRef(false);

  function handleAccessError(error: unknown) {
    if ((error instanceof EventSessionError && !error.unavailable) ||
        (error instanceof GuestApiError && error.status === 401)) {
      setAccessError("Your session has expired. Please sign in again.");
      onSessionExpired();
      return true;
    }
    if ((error instanceof RsvpApiError || error instanceof GuestApiError) && error.status === 403) {
      setAccessError("You no longer have access to these invitations.");
      onAccessRevoked();
      return true;
    }
    return false;
  }

  async function refreshGuestList(nextSettings = settings) {
    setRefreshing(true);
    try {
      const latest = await listGuests(eventId);
      onSaved(nextSettings, latest);
      setStaleGuests(false);
      setReview(current => current === "needed" ? "ready" : current);
    } catch (error) {
      if (!handleAccessError(error)) setStaleGuests(true);
    } finally {
      setRefreshing(false);
    }
  }

  async function retryGuestList() {
    if (pending.current) return;
    pending.current = true;
    try { await refreshGuestList(); }
    finally { pending.current = false; }
  }

  const counts = useMemo(() => {
    const byStatus = Object.fromEntries(RSVP_STATUSES.map((status) => [status, 0])) as Record<RsvpStatus, number>;
    for (const guest of guests) byStatus[guest.rsvpStatus] += 1;
    const invitable = guests.filter((guest) => guest.rsvpStatus === "UNINVITED" || (draft.includePending && guest.rsvpStatus === "PENDING"));
    const noEmail = invitable.filter((guest) => !guest.email || !EMAIL.test(guest.email)).length;
    return { byStatus, willEmail: invitable.length - noEmail, noEmail };
  }, [guests, draft.includePending]);

  const update = useCallback(<K extends keyof Draft>(field: K, value: Draft[K]) => {
    setDraft((current) => ({ ...current, [field]: value }));
    setErrors((current) => (current[field] ? { ...current, [field]: "" } : current));
  }, []);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (pending.current || staleGuests || review || accessError) return;
    const deadline = draft.deadline ? new Date(draft.deadline) : null;
    if (!deadline || Number.isNaN(deadline.getTime())) {
      setErrors({ deadline: "Choose an RSVP deadline." });
      return;
    }
    pending.current = true;
    setSending(true);
    setFormError("");
    setNotice(null);
    try {
      const result = await sendInvitations(eventId, {
        deadline: deadline.toISOString(),
        startTime: draft.startTime || null,
        reminderDaysBefore: Number(draft.reminderDays),
        message: draft.message.trim() || null,
        includePending: draft.includePending,
      });
      setNotice({ text: submissionSummary(result.queued, result.failed, result.skippedNoEmail),
        warning: result.failed > 0 || result.skippedNoEmail > 0 });
      setDraft((current) => ({ ...current, includePending: false }));
      onSaved(result.settings, guests);
      setSending(false);
      await refreshGuestList(result.settings);
    } catch (error) {
      if (handleAccessError(error)) return;
      if (!(error instanceof EventSessionError) && (!(error instanceof RsvpApiError) ||
          error.code === "NETWORK" || error.code === "INVALID_RESPONSE" ||
          (error.status >= 500 && !["SCHEDULING_FAILED", "UPSTREAM_ERROR"].includes(error.code)))) {
        setReview("needed");
        setNotice({ warning: true, text: "We couldn't confirm whether your invitations were submitted. Refresh and review your guest list before sending more." });
        return;
      }
      if (error instanceof RsvpApiError && Object.keys(error.fields).length) {
        setErrors({
          ...error.fields,
          ...(error.fields.reminderDaysBefore ? { reminderDays: error.fields.reminderDaysBefore } : {}),
        });
      }
      setFormError(error instanceof EventSessionError || (error instanceof RsvpApiError && error.code !== "ERROR")
        ? error.message : "We couldn't submit your invitations. Please try again.");
    } finally {
      pending.current = false;
      setSending(false);
    }
  };

  const shownDate = settings?.eventDate ?? eventDate;
  const shownVenue = settings?.venue ?? venue;
  const previewDeadline = draft.deadline && !Number.isNaN(Date.parse(draft.deadline)) ? formatInstant(new Date(draft.deadline).toISOString()) : null;
  const reminderDays = Number(draft.reminderDays);
  const buttonLabel = counts.willEmail > 0
    ? `Save and send ${counts.willEmail} invitation${counts.willEmail === 1 ? "" : "s"}`
    : settings ? "Save RSVP settings" : "Save and send invitations";

  if (accessError) return <><PageHeader page="invitations" />
    <EmptyState title="Invitations unavailable" message={accessError} />
  </>;

  return (
    <>
      <PageHeader page="invitations" />

      <section className="rsvp-status" aria-label="RSVP status">
        <div className={`rsvp-status-main ${settings?.status === "CLOSED" ? "closed" : ""}`}>
          {!settings && <><b>RSVPs aren't open yet</b><span>Set a deadline and send each guest a private RSVP link.</span></>}
          {settings?.status === "OPEN" && <><b>RSVPs open until {formatInstant(settings.deadline)}</b>
            <span>
              {settings.reminderSentAt ? `Reminder requested ${formatInstant(settings.reminderSentAt)}.`
                : settings.reminderAt ? `One reminder goes to guests who haven't answered on ${formatInstant(settings.reminderAt)}.`
                : "No reminder scheduled."}
            </span></>}
          {settings?.status === "CLOSED" && <><b>RSVPs closed</b>
            <span>The deadline was {formatInstant(settings.deadline)}. Send again with a new deadline to reopen them.</span></>}
        </div>
        {RSVP_STATUSES.map((status) => (
          <div className={`rsvp-count ${status.toLowerCase()}`} key={status}>
            <b>{counts.byStatus[status]}</b>
            <span>{RSVP_LABELS[status]}</span>
          </div>
        ))}
      </section>

      <div className="invite-builder">
        <Card className="invite-preview">
          <div className="paper-invite" aria-label="Invitation preview">
            <small>YOU'RE INVITED</small>
            <h2>{settings?.eventName ?? eventName}</h2>
            {draft.message.trim() && <p className="invite-message">{draft.message.trim()}</p>}
            <strong>
              {shownDate ? formatEventDate(shownDate).toUpperCase() : "DATE TO BE ANNOUNCED"}
              {draft.startTime && ` · ${formatStartTime(draft.startTime)}`}
            </strong>
            {shownVenue && <span>{shownVenue}</span>}
            <span className="invite-deadline">{previewDeadline ? `Please reply by ${previewDeadline}` : "Choose an RSVP deadline"}</span>
            <button type="button" tabIndex={-1} aria-hidden="true">RSVP</button>
          </div>
        </Card>

        <Card className="invite-settings">
          <h3>Invitation details</h3>
          <form id={FORM_ID} onSubmit={submit} noValidate>
            {formError && <p className="guest-form-error" role="alert">{formError}</p>}
            {notice && <p className={notice.warning ? "inline-warning" : "rsvp-notice"} role="status">{notice.text}</p>}
            {(staleGuests || review === "needed") && <div className="inline-warning" role="status">
              <span>{staleGuests ? "We couldn't refresh your guest list. The guest information shown may be out of date."
                : "Refresh your guest list to check the latest guest statuses."}</span>
              <Button variant="secondary" disabled={refreshing} onClick={() => void retryGuestList()}>
                {refreshing ? "Refreshing..." : "Refresh guest list"}
              </Button>
            </div>}
            {review === "ready" && <div className="inline-warning" role="status">
              <span>Review the guest statuses before sending more invitations.</span>
              <Button variant="secondary" onClick={() => { setReview(null); setDraft(current => ({ ...current, includePending: false })); }}>Continue editing</Button>
            </div>}
            <fieldset className="guest-form-fieldset" disabled={sending}>
              <div className="form-row">
                <Field label="Event start time" type="time" value={draft.startTime} error={errors.startTime}
                  hint="Shown on the invitation" onChange={(e) => update("startTime", e.target.value)} />
                <Field label="RSVP deadline" type="datetime-local" value={draft.deadline} error={errors.deadline}
                  onChange={(e) => update("deadline", e.target.value)} />
              </div>
              <SelectField label="Reminder" options={REMINDER_OPTIONS} value={draft.reminderDays} error={errors.reminderDays}
                hint={reminderDays > 0 ? "Sent once, only to guests who haven't answered." : undefined}
                onChange={(e) => update("reminderDays", e.target.value)} />
              <TextAreaField label="Message to guests (optional)" rows={3} maxLength={MESSAGE_MAX} value={draft.message}
                error={errors.message} placeholder="We can't wait to celebrate with you!"
                onChange={(e) => update("message", e.target.value)} />
              {counts.byStatus.PENDING > 0 && (
                <label className="check-field">
                  <input type="checkbox" checked={draft.includePending} onChange={(e) => update("includePending", e.target.checked)} />
                  <div>
                    <b>Also re-send to guests who haven't answered</b>
                    <span>{counts.byStatus.PENDING} guest{counts.byStatus.PENDING === 1 ? " is" : "s are"} still pending.</span>
                  </div>
                </label>
              )}
              {counts.noEmail > 0 && (
                <p className="rsvp-hint">
                  {counts.noEmail} guest{counts.noEmail === 1 ? " has" : "s have"} no email address and won't be emailed.
                  Add one on the Guests page, or copy their RSVP link from the guest's edit form.
                </p>
              )}
            </fieldset>
          </form>
          <Button type="submit" form={FORM_ID} icon="mail" disabled={sending || refreshing || staleGuests || Boolean(review)}>
            {sending ? "Sending..." : buttonLabel}
          </Button>
        </Card>
      </div>
    </>
  );
}
