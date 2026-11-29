import type { Page } from "../types";

export const navGroups: { label: string; items: { id: Page; label: string; icon: string }[] }[] = [
  {
    label: "Plan",
    items: [
      { id: "dashboard", label: "Dashboard", icon: "grid" },
      { id: "events", label: "My events", icon: "calendar" },
      { id: "tasks", label: "Tasks", icon: "check" },
      { id: "timeline", label: "Timeline", icon: "clock" },
    ],
  },
  {
    label: "Manage",
    items: [
      { id: "budget", label: "Budget", icon: "wallet" },
      { id: "expenses", label: "Expenses", icon: "receipt" },
      { id: "vendors", label: "Vendors", icon: "store" },
      { id: "guests", label: "Guests", icon: "users" },
      { id: "invitations", label: "Invitations & RSVP", icon: "mail" },
      { id: "documents", label: "Documents", icon: "file" },
    ],
  },
  {
    label: "More",
    items: [
      { id: "templates", label: "Templates", icon: "spark" },
      { id: "coplanners", label: "Co-planners", icon: "userplus" },
      { id: "photos", label: "Photo gallery", icon: "image" },
      { id: "contracts", label: "Contract Extraction", icon: "scan" },
      { id: "alerts", label: "Alerts", icon: "bell" },
    ],
  },
];

export const pageTitles: Record<Exclude<Page, "dashboard">, [string, string]> = {
  events: ["My events", "Create, edit, and switch between all your celebrations."],
  coplanners: ["Co-planners", "Manage the people helping plan your event."],
  budget: ["Budget", "Keep every dollar intentional and your plans on track."],
  expenses: ["Expenses", "Track deposits, balances, and every payment in one place."],
  vendors: ["Vendors", "Keep contacts, quotes, contracts, and due dates organized."],
  documents: ["Documents", "All your event files, neatly organized and ready to share."],
  guests: ["Guest list", "Manage households, plus-ones, meals, and RSVPs."],
  invitations: ["Invitations & RSVP", "Design your invitation and collect guest responses."],
  alerts: ["Alerts", "Important payment reminders and budget updates."],
  templates: ["Event templates", "Start with smart defaults, then make the plan your own."],
  tasks: ["Tasks", "A shared checklist to keep planning moving forward."],
  timeline: ["Event timeline", "Build a smooth schedule for your team and guests."],
  photos: ["QR photo gallery", "Collect guest photos and approve the best moments."],
  contracts: ["Contract Extraction", "Turn vendor contracts into clear dates, costs, and actions."],
};

export const pagePath = (page: Page) => `/app/${page}`;

export function workspaceDestination(value: unknown): string {
  const dashboard = pagePath("dashboard");
  if (typeof value !== "string" || /[\\\s\u0000-\u001f\u007f]/.test(value)) return dashboard;
  const path = value.split(/[?#]/, 1)[0].toLowerCase().replace(/\/+$/, "");
  return navGroups.some(group => group.items.some(item => pagePath(item.id) === path)) ? value : dashboard;
}

/**
 * Public guest pages opened from a shared link or QR code. They render without
 * signing in, so App skips the organizer session check for them.
 */
export function isPublicGuestPage(pathname: string): boolean {
  return /^\/(gallery|timeline|rsvp)\/[^/]+\/?$/i.test(pathname);
}

export const guestTimelinePath = (share: string) => `/timeline/${encodeURIComponent(share)}`;
