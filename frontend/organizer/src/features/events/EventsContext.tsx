import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { Hub } from "aws-amplify/utils";
import { EventSessionError, listEvents, type DeleteEventResult, type OrganizerEvent } from "./services/eventApi";
import { isInvalidAuthSession } from "../auth/services/authService";

import { EditEventModal } from "./components/EditEventModal";
import { useEventDetails } from "./hooks/useEventDetails";

type EventState = { userId: string | null; events: OrganizerEvent[]; selectedId: string | null; status: "loading" | "ready" | "empty" | "error"; error: string };
const initialState: EventState = { userId: null, events: [], selectedId: null, status: "loading", error: "" };
const refreshWarning = "We couldn't refresh your events. Some information may be out of date.";

const selectedEventKey = (userId: string) => `eventwise:selected-event:${userId}`;

function readSelectedEvent(userId: string): string | null {
  try {
    return window.sessionStorage.getItem(selectedEventKey(userId));
  } catch {
    return null;
  }
}

export function rememberSelectedEvent(userId: string, eventId: string | null) {
  try {
    if (eventId) {
      window.sessionStorage.setItem(selectedEventKey(userId), eventId);
    } else {
      window.sessionStorage.removeItem(selectedEventKey(userId));
    }
  } catch {
    // Selection still works if browser storage is unavailable.
  }
}

export function useEventList(onSessionExpired: () => void, accountId?: string) {
  const [state, setState] = useState<EventState>(initialState);
  const [refreshing, setRefreshing] = useState(false);
  const selection = useRef<{ userId: string; id: string | null } | null>(null);
  const version = useRef(0);
  const sessionExpired = useRef(onSessionExpired);
  const pending = useRef<AbortController | null>(null);
  const clear = useCallback(() => {
    ++version.current;
    pending.current?.abort();
    pending.current = null;
    selection.current = null;
    setRefreshing(false);
    setState(initialState);
  }, []);
  const refresh = useCallback(async (
    preferred?: { userId: string; id: string },
    _background = false,
  ): Promise<boolean> => {
    if (pending.current && !preferred) return false;
    const current = ++version.current;
    pending.current?.abort();
    const controller = new AbortController();
    pending.current = controller;
    setRefreshing(true);

    setState(previous => previous.status === "ready" ? previous : { ...previous, status: "loading", error: "" });

    try {
      const result = await listEvents(controller.signal);
      if (current !== version.current) return false;
      if (accountId && result.userId !== accountId) throw new EventSessionError("Your account changed. Please reload your events.");
      const preferredId = preferred?.userId === result.userId ? preferred.id : null;
      const previousId = preferredId ?? (selection.current?.userId === result.userId ? selection.current.id : null) ?? readSelectedEvent(result.userId);
      const id = result.events.find((event) => event.event_id === previousId)?.event_id ?? result.events[0]?.event_id ?? null;
      selection.current = { userId: result.userId, id };
      rememberSelectedEvent(result.userId, id);
      setState({ userId: result.userId, events: result.events, selectedId: id, status: result.events.length ? "ready" : "empty", error: "" });
      return !preferred || (preferred.userId === result.userId && id === preferred.id);
    } catch (error) {
      if (current !== version.current) return false;
      if (error instanceof EventSessionError && !error.unavailable) {
        selection.current = null;
        setState({ ...initialState, status: "error", error: error.message });
        sessionExpired.current();
      } else {
        setState(previous => previous.status === "ready"
          ? { ...previous, error: refreshWarning }
          : { ...initialState, status: "error", error: "We couldn't load your events. Please try again." });
      }
      return false;
    } finally {
      if (current === version.current) {
        pending.current = null;
        setRefreshing(false);
      }
    }
  }, [accountId]);
  useEffect(() => {
    const reload = () => { void refresh(); };
    const unsubscribe = Hub.listen("auth", ({ payload }) => {
      if (payload.event === "signedOut") clear();
      if (payload.event === "tokenRefresh_failure") {
        if (isInvalidAuthSession(payload.data?.error)) clear();
        else setState(previous => previous.status === "ready" ? { ...previous, error: refreshWarning } : previous);
      }
      if (payload.event === "signedIn") { clear(); reload(); }
    });
    const refreshOnFocus = () => {
      void refresh(undefined, true);
    };

    window.addEventListener("focus", refreshOnFocus);
    reload();
    return () => {
      ++version.current;
      pending.current?.abort();
      pending.current = null;
      selection.current = null;
      unsubscribe();
      window.removeEventListener("focus", refreshOnFocus);
    };
  }, [clear, refresh]);
  // Router callbacks may change between pages; they must not reset event selection.
  useEffect(() => { sessionExpired.current = onSessionExpired; }, [onSessionExpired]);
  const selectEvent = (id: string) => {
    if (state.status !== "ready" || !state.events.some((event) => event.event_id === id)) return;
    if (selection.current) selection.current.id = id;
    if (state.userId) rememberSelectedEvent(state.userId, id);
    setState((previous) => ({ ...previous, selectedId: id }));
  };
  const isCurrentEvent = useCallback((userId: string, id: string) => selection.current?.userId === userId && selection.current.id === id, []);
  const removeEvent = useCallback((result: DeleteEventResult) => {
    if (selection.current?.userId !== result.userId) return false;
    ++version.current;
    pending.current?.abort();
    pending.current = null;
    setRefreshing(false);
    const id = selection.current.id === result.eventId ? null : selection.current.id;
    selection.current = { userId: result.userId, id };
    rememberSelectedEvent(result.userId, id);
    setState((previous) => {
      if (previous.userId !== result.userId) return previous;
      const events = previous.events.filter((event) => event.event_id !== result.eventId);
      return { ...previous, events, selectedId: id, status: events.length ? "ready" : "empty", error: "" };
    });
    return true;
  }, []);
  const expireSession = useCallback(() => sessionExpired.current(), []);
  const hideEvent = useCallback((id: string) => {
    if (selection.current?.id === id) selection.current.id = null;
    setState(previous => ({ ...previous, events: previous.events.filter(event => event.event_id !== id) }));
  }, []);
  return { isCurrentEvent, removeEvent, expireSession, hideEvent, ...state, refreshing, selectedEvent: state.events.find((event) => event.event_id === state.selectedId) ?? null, selectEvent, refresh };
}

const EventsContext = createContext<(ReturnType<typeof useEventList> & ReturnType<typeof useEventDetails> & { openCreate: () => void; openEdit: () => void }) | null>(null);
export function EventsProvider({ children, onSessionExpired, onCreate, onEdit, onDeleted, accountId }: { children: ReactNode; onSessionExpired: () => void; onCreate: () => void; onEdit?: () => void; onDeleted?: () => void; accountId?: string }) {
  const events = useEventList(onSessionExpired, accountId);
  const details = useEventDetails(events.selectedId, events.userId, onSessionExpired);
  const denied = [401, 403, 404, 409].includes(details.detailsErrorStatus ?? 0);
  const accessibleEvents = denied ? events.events.filter(event => event.event_id !== events.selectedId) : events.events;
  const { selectedId, hideEvent } = events;
  useEffect(() => { if (denied && selectedId) hideEvent(selectedId); }, [denied, selectedId, hideEvent]);
  const [editing, setEditing] = useState<{ userId: string; event: OrganizerEvent } | null>(null);
  const visible = !denied && editing && events.isCurrentEvent(editing.userId, editing.event.event_id)
    && (!details.eventDetails || details.eventDetails.role === "OWNER");
  useEffect(() => { if (editing && !visible) setEditing(null); }, [editing, visible]);
  const openEdit = () => {
    if (events.userId && details.eventDetails?.role === "OWNER") {
      onEdit?.();
      setEditing({ userId: events.userId, event: details.eventDetails });
    }
  };
  return <EventsContext.Provider value={{ ...events, ...details, events: accessibleEvents,
    ...(denied ? { selectedEvent: null, selectedId: null } : {}),
    openCreate: () => { setEditing(null); onCreate(); }, openEdit }}>
    {children}
    {editing && visible && <EditEventModal
      key={`${editing.userId}/${editing.event.event_id}`} event={editing.event} userId={editing.userId}
      isCurrent={() => events.isCurrentEvent(editing.userId, editing.event.event_id)}
      onClose={() => setEditing(null)} onComplete={() => setEditing(null)} onSessionExpired={onSessionExpired}
      onDeleted={(result) => {
        if (!events.removeEvent(result)) return;
        setEditing(null);
        onDeleted?.();
      }}
      onUpdated={async (result) => {
        if (!events.isCurrentEvent(editing.userId, editing.event.event_id) || result.userId !== editing.userId) return false;
        const refreshed = await events.refresh({ userId: editing.userId, id: editing.event.event_id });
        if (refreshed && events.isCurrentEvent(editing.userId, editing.event.event_id)) details.reloadDetails();
        return refreshed;
      }}
    />}
  </EventsContext.Provider>;
}
export function useEvents() {
  const events = useContext(EventsContext);
  if (!events) throw new Error("EventsProvider is required");
  return events;
}
