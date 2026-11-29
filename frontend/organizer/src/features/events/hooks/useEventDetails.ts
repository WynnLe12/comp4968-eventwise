import { useCallback, useEffect, useRef, useState } from "react";
import { Hub } from "aws-amplify/utils";
import { EventDetailsError, EventSessionError, getEventDetails, type OrganizerEvent } from "../services/eventApi";
import { isInvalidAuthSession } from "../../auth/services/authService";

type DetailState = { key: string; status: "idle" | "loading" | "ready" | "error"; event: OrganizerEvent | null; error: string; errorStatus: number | null };
const empty: DetailState = { key: "", status: "idle", event: null, error: "", errorStatus: null };
const accessErrors = new Set([401, 403, 404, 409]);

export function useEventDetails(eventId: string | null, userId: string | null, onSessionExpired: () => void) {
  const [state, setState] = useState<DetailState>(empty);
  const [retry, setRetry] = useState(0);
  const version = useRef(0);
  const pending = useRef<AbortController | null>(null);
  const sessionExpired = useRef(onSessionExpired);
  const key = userId && eventId ? `${userId}/${eventId}` : "";
  useEffect(() => { sessionExpired.current = onSessionExpired; }, [onSessionExpired]);
  useEffect(() => {
    const unsubscribe = Hub.listen("auth", ({ payload }) => {
      if (payload.event === "signedIn" || payload.event === "signedOut" ||
          (payload.event === "tokenRefresh_failure" && isInvalidAuthSession(payload.data?.error))) {
        ++version.current;
        pending.current?.abort();
        setState(empty);
      }
    });
    return unsubscribe;
  }, []);
  useEffect(() => {
    const current = ++version.current;
    pending.current?.abort();
    if (!eventId || !userId) { pending.current = null; setState(empty); return; }
    const controller = new AbortController();
    pending.current = controller;
    setState(previous => previous.key === key && (previous.event || accessErrors.has(previous.errorStatus ?? 0))
      ? previous : { ...empty, key, status: "loading" });
    void (async () => {
      try {
        const result = await getEventDetails(eventId, controller.signal);
        if (current !== version.current) return;
        if (result.userId !== userId) throw new EventDetailsError(409, "Your account changed. Please reload your events.");
        setState({ ...empty, key, status: "ready", event: result.event });
      } catch (error) {
        if (current !== version.current) return;
        const errorStatus = error instanceof EventDetailsError ? error.status :
          error instanceof EventSessionError && !error.unavailable ? 401 : null;
        setState(previous => previous.key === key && accessErrors.has(previous.errorStatus ?? 0) &&
          !accessErrors.has(errorStatus ?? 0) ? previous : ({ ...empty, key, status: "error",
          event: previous.key === key && !accessErrors.has(errorStatus ?? 0) &&
            (!(error instanceof EventSessionError) || error.unavailable) ? previous.event : null,
          error: error instanceof EventDetailsError || error instanceof EventSessionError ? error.message : "Unable to load event details. Please try again.",
          errorStatus }));
        if ((error instanceof EventSessionError && !error.unavailable) || errorStatus === 409) sessionExpired.current();
      } finally {
        if (current === version.current) pending.current = null;
      }
    })();
    return () => { ++version.current; controller.abort(); };
  }, [eventId, userId, key, retry]);

  const reloadDetails = useCallback(() => { if (!pending.current) setRetry((value) => value + 1); }, []);
  // Never expose the last selection's data, even before the new effect runs.
  const active = key && state.key === key;
  return {
    eventDetails: active ? state.event : null,
    detailsStatus: !key ? "idle" : active ? state.status : "loading",
    detailsError: active ? state.error : "",
    detailsErrorStatus: active ? state.errorStatus : null,
    reloadDetails,
  };
}
