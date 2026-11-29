import { useCallback, useEffect, useState } from "react";
import { getDashboard } from "../dashboard/dashboardApi";
import { EventSessionError } from "../events/services/eventApi";
import { useEvents } from "../events/EventsContext";
import {
  ALERTS_READ_EVENT,
  buildEventAlerts,
  getReadAlertIds,
  markAlertRead,
  markAllAlertsRead,
  type EventAlertItem,
} from "./alertsData";

export interface EventAlertWithState extends EventAlertItem {
  unread: boolean;
}

export function useEventAlerts() {
  const { selectedEvent } = useEvents();
  const eventId = selectedEvent?.event_id ?? null;

  const [rawAlerts, setRawAlerts] = useState<EventAlertItem[]>([]);
  const [readIds, setReadIds] = useState<Set<string>>(() => new Set());
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [version, setVersion] = useState(0);

  const refresh = useCallback(() => setVersion((v) => v + 1), []);

  useEffect(() => {
    if (!eventId) {
      setRawAlerts([]);
      setReadIds(new Set());
      setLoading(false);
      setError(null);
      return;
    }

    setReadIds(getReadAlertIds(eventId));
    const controller = new AbortController();
    setLoading(true);
    setError(null);

    getDashboard(eventId, controller.signal)
      .then((dashboard) => {
        if (controller.signal.aborted) return;
        setRawAlerts(buildEventAlerts(dashboard));
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setRawAlerts([]);
        setLoading(false);
        if (err instanceof EventSessionError) {
          setError(err.message);
        } else {
          setError(err instanceof Error ? err.message : "Unable to load alerts.");
        }
      });

    return () => controller.abort();
  }, [eventId, version]);

  useEffect(() => {
    if (!eventId) return;
    function onReadChange(event: Event) {
      const custom = event as CustomEvent<{ eventId?: string }>;
      if (!custom.detail?.eventId || custom.detail.eventId === eventId) {
        setReadIds(getReadAlertIds(eventId!));
      }
    }
    window.addEventListener(ALERTS_READ_EVENT, onReadChange);
    return () => window.removeEventListener(ALERTS_READ_EVENT, onReadChange);
  }, [eventId]);

  const alerts: EventAlertWithState[] = rawAlerts.map((item) => ({
    ...item,
    unread: !readIds.has(item.id),
  }));

  const unreadCount = alerts.filter((a) => a.unread).length;

  const markRead = useCallback(
    (alertId: string) => {
      if (!eventId) return;
      setReadIds(markAlertRead(eventId, alertId));
    },
    [eventId],
  );

  const markAllRead = useCallback(() => {
    if (!eventId) return;
    setReadIds(markAllAlertsRead(eventId, rawAlerts.map((a) => a.id)));
  }, [eventId, rawAlerts]);

  return {
    alerts,
    unreadCount,
    loading,
    error,
    refresh,
    markRead,
    markAllRead,
  };
}
