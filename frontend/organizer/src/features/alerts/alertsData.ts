import { formatMoney, type EventDashboard } from "../dashboard/dashboardApi";

export type AlertKind = "payment" | "budget";

export interface EventAlertItem {
  id: string;
  kind: AlertKind;
  title: string;
  body: string;
  date: string;
  icon: "receipt" | "wallet";
  tone: "warning" | "danger";
  action: string;
  targetPage: "expenses" | "budget";
}

const MS_PER_DAY = 86_400_000;
const PAYMENT_WINDOW_DAYS = 7;
export const ALERTS_READ_EVENT = "eventwise:alerts-read-change";

function daysBetween(fromIso: string, toIso: string): number {
  const fromMs = Date.parse(`${fromIso}T00:00:00.000Z`);
  const toMs = Date.parse(`${toIso}T00:00:00.000Z`);
  return Math.round((toMs - fromMs) / MS_PER_DAY);
}

function formatShortDate(iso: string): string {
  const parsed = new Date(`${iso}T00:00:00.000Z`);
  if (Number.isNaN(parsed.valueOf())) return iso;
  return parsed.toLocaleDateString("en-CA", {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
}

function positiveOverrun(remainingBudget: string): string {
  return remainingBudget.startsWith("-") ? remainingBudget.slice(1) : remainingBudget;
}

/**
 * Derives live payment-due (within 7 days or overdue) and category over-budget
 * alerts from the selected event's dashboard snapshot.
 */
export function buildEventAlerts(dashboard: EventDashboard): EventAlertItem[] {
  const alerts: EventAlertItem[] = [];

  for (const item of dashboard.payments.items) {
    const days = daysBetween(dashboard.asOfDate, item.dueDate);
    if (!item.isOverdue && (days < 0 || days > PAYMENT_WINDOW_DAYS)) continue;

    const vendorPart = item.vendorName ? ` to ${item.vendorName}` : "";
    const dueLabel = formatShortDate(item.dueDate);

    if (item.isOverdue) {
      alerts.push({
        id: `payment-overdue:${item.expenseId}:${item.dueDate}`,
        kind: "payment",
        title: "Payment overdue",
        body: `Your ${formatMoney(item.outstandingAmount)} payment for "${item.description}"${vendorPart} [${item.categoryName}] was due ${dueLabel}.`,
        date: dueLabel,
        icon: "receipt",
        tone: "danger",
        action: "View expenses",
        targetPage: "expenses",
      });
    } else {
      const timing =
        days === 0
          ? "Payment due today"
          : days === 1
            ? "Payment due tomorrow"
            : `Payment due in ${days} days`;
      alerts.push({
        id: `payment:${item.expenseId}:${item.dueDate}`,
        kind: "payment",
        title: timing,
        body: `Your ${formatMoney(item.outstandingAmount)} payment for "${item.description}"${vendorPart} [${item.categoryName}] is due ${dueLabel}.`,
        date: dueLabel,
        icon: "receipt",
        tone: "warning",
        action: "View expenses",
        targetPage: "expenses",
      });
    }
  }

  for (const cat of dashboard.budget.categories) {
    if (!cat.isOverBudget) continue;
    const overrun = positiveOverrun(cat.remainingBudget);
    alerts.push({
      id: `budget:${cat.categoryId}:${cat.plannedAmount}:${cat.committedTotal}`,
      kind: "budget",
      title: `${cat.categoryName} is over budget`,
      body: `Committed spending (${formatMoney(cat.committedTotal)}) is ${formatMoney(overrun)} above your ${formatMoney(cat.plannedAmount)} allocation.`,
      date: formatShortDate(dashboard.asOfDate),
      icon: "wallet",
      tone: "danger",
      action: "Review budget",
      targetPage: "budget",
    });
  }

  return alerts;
}

function storageKey(eventId: string): string {
  return `eventwise:alerts:read:${eventId}`;
}

export function getReadAlertIds(eventId: string): Set<string> {
  try {
    const raw = window.localStorage.getItem(storageKey(eventId));
    if (!raw) return new Set();
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return new Set();
    return new Set(parsed.filter((v): v is string => typeof v === "string"));
  } catch {
    return new Set();
  }
}

function saveReadAlertIds(eventId: string, ids: Set<string>): void {
  try {
    window.localStorage.setItem(storageKey(eventId), JSON.stringify(Array.from(ids)));
    window.dispatchEvent(new CustomEvent(ALERTS_READ_EVENT, { detail: { eventId } }));
  } catch {
    // Ignore storage errors (private browsing / quota)
  }
}

export function markAlertRead(eventId: string, alertId: string): Set<string> {
  const next = getReadAlertIds(eventId);
  next.add(alertId);
  saveReadAlertIds(eventId, next);
  return next;
}

export function markAllAlertsRead(eventId: string, alertIds: string[]): Set<string> {
  const next = getReadAlertIds(eventId);
  for (const id of alertIds) next.add(id);
  saveReadAlertIds(eventId, next);
  return next;
}
