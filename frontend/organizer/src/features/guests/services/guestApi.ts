import { isInvalidAuthSession, requireAuthSession } from "../../auth/services/authService";

// Guest list from the production API Gateway: GET <url>?eventId=<id> returns { count, guests }.
// The URL is public configuration; set VITE_GUESTS_API_URL to point at another stage.
const GUESTS_API_URL = (
  import.meta.env.VITE_GUESTS_API_URL ??
  "https://hd63bpgxm8.execute-api.us-west-2.amazonaws.com/prod/guest"
).replace(/\/$/, "");

async function getAuthHeaders(): Promise<Record<string, string>> {
  try {
    const session = await requireAuthSession();
    const token = session.session.tokens?.accessToken?.toString();
    if (!token) throw new GuestApiError("Your session has expired. Please sign in again.", 401);
    return {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    };
  } catch (err) {
    if (err instanceof GuestApiError) throw err;
    if (isInvalidAuthSession(err)) throw new GuestApiError("Your session has expired. Please sign in again.", 401);
    throw new GuestApiError("We couldn't check your sign-in. Check your connection and try again.");
  }
}

/** The only RSVP statuses the guest API returns. */
export const RSVP_STATUSES = ["UNINVITED", "PENDING", "ACCEPTED", "REJECTED"] as const;
export type RsvpStatus = (typeof RSVP_STATUSES)[number];

/** Display names for each RSVP status, shared by the table, filter and edit form. */
export const RSVP_LABELS: Record<RsvpStatus, string> = {
  UNINVITED: "Uninvited",
  PENDING: "Pending",
  ACCEPTED: "Accepted",
  REJECTED: "Rejected",
};

export function isRsvpStatus(value: unknown): value is RsvpStatus {
  return typeof value === "string" && (RSVP_STATUSES as readonly string[]).includes(value);
}

export interface GuestRecord {
  guestId: string;
  eventId: string;
  firstName: string | null;
  lastName: string | null;
  email: string | null;
  plusOneAllowed: boolean;
  mealChoice: string | null;
  dietaryNotes: string | null;
  rsvpStatus: RsvpStatus;
  /** From the guest's RSVP (Feature 8): whether their plus-one is coming; null before they answer. */
  plusOneAttending: boolean | null;
  /** When the guest last answered the RSVP form. */
  rsvpRespondedAt: string | null;
  createdAt: string | null;
  updatedAt: string | null;
}

export class GuestApiError extends Error {
  constructor(message: string, readonly status = 0, readonly uncertain = false) { super(message); }
}

async function guestRequest(
  method: "GET" | "PUT" | "PATCH" | "DELETE", eventId: string, guest?: object,
): Promise<Response> {
  const headers = await getAuthHeaders();
  const url = method === "GET" ? `${GUESTS_API_URL}?eventId=${encodeURIComponent(eventId)}` : GUESTS_API_URL;
  const outcome = { GET: "load your guest list", PUT: "add this guest", PATCH: "save your changes", DELETE: "remove this guest" }[method];
  const uncertainMessage = {
    GET: "We couldn't connect. Check your connection and try again.",
    PUT: "We couldn't confirm whether this guest was added. Check your guest list before adding them again.",
    PATCH: "We couldn't confirm whether your changes were saved. Check the guest list before trying again.",
    DELETE: "We couldn't confirm whether this guest was removed. Check your guest list before trying again.",
  }[method];
  const response = await fetch(url, {
    method, headers, ...(guest ? { body: JSON.stringify({ guest }) } : {}),
  }).catch(() => { throw new GuestApiError(uncertainMessage, 0, method !== "GET"); });
  if (response.ok) return response;
  const messages: Record<number, string> = {
    400: "Check the guest details and try again.",
    401: "Your session has expired. Please sign in again.",
    403: method === "GET" ? "You don't have access to this guest list." : "You don't have permission to make this change.",
    404: method === "GET" ? "This guest list is no longer available." : "This guest is no longer available. Refresh your guest list.",
    422: "Check the guest details and try again.",
    429: "There are too many requests right now. Please wait a moment and try again.",
    502: "We couldn't check your access to this event. Please try again in a moment.",
  };
  const uncertain = method !== "GET" && response.status >= 500;
  throw new GuestApiError(uncertain ? uncertainMessage : messages[response.status] ??
    `We couldn't ${outcome}. Please try again in a moment.`, response.status, uncertain);
}

const text = (value: unknown) => (typeof value === "string" && value.trim() ? value.trim() : null);

function parseGuest(row: unknown): GuestRecord {
  if (!row || typeof row !== "object") throw new GuestApiError("We couldn't read this guest's details. Refresh your guest list.");
  const guest = row as Record<string, unknown>;
  const guestId = text(guest.guestId);
  if (!guestId) throw new GuestApiError("We couldn't read this guest's details. Refresh your guest list.");
  // A guest saved without a status (the create request doesn't send one) hasn't been invited yet.
  const rsvpStatus = guest.rsvpStatus ?? "UNINVITED";
  if (!isRsvpStatus(rsvpStatus)) {
    throw new GuestApiError("We couldn't read this guest's RSVP. Refresh your guest list.");
  }
  return {
    guestId,
    eventId: text(guest.eventId) ?? "",
    firstName: text(guest.firstName),
    lastName: text(guest.lastName),
    email: text(guest.email),
    plusOneAllowed: guest.plusOneAllowed === true,
    mealChoice: text(guest.mealChoice),
    dietaryNotes: text(guest.dietaryNotes),
    rsvpStatus,
    plusOneAttending: typeof guest.plusOneAttending === "boolean" ? guest.plusOneAttending : null,
    rsvpRespondedAt: text(guest.rsvpRespondedAt),
    createdAt: text(guest.createdAt),
    updatedAt: text(guest.updatedAt),
  };
}

/** Validates a `{ count, guests }` response body. */
function parseGuestList(body: unknown): GuestRecord[] {
  const list = body as { guests?: unknown } | null;
  if (!list || !Array.isArray(list.guests)) {
    throw new GuestApiError("We couldn't load your guest list. Please try again.");
  }
  return list.guests.map(parseGuest);
}

/** Fields the "Add a guest" form collects. Empty optional fields are null. */
export interface NewGuestInput {
  firstName: string;
  lastName: string | null;
  email: string | null;
  plusOneAllowed: boolean;
}

/**
 * Creates a guest: PUT <GUESTS_API_URL> with body { guest: { eventId, guestId, ... } }.
 * The guest ID is generated here. Empty optional fields are left out of the body.
 * Returns the new guest's ID.
 */
export async function createGuest(eventId: string, input: NewGuestInput): Promise<string> {
  const guestId = crypto.randomUUID();
  const guest: Record<string, string | boolean> = {
    eventId,
    guestId,
    firstName: input.firstName,
    plusOneAllowed: input.plusOneAllowed,
  };
  if (input.lastName) guest.lastName = input.lastName;
  if (input.email) guest.email = input.email;

  await guestRequest("PUT", eventId, guest);
  return guestId;
}

/** Fields the edit form sends. A null value clears that field on the backend. */
export interface GuestChanges {
  firstName: string;
  lastName: string | null;
  email: string | null;
  plusOneAllowed: boolean;
  rsvpStatus: RsvpStatus;
  mealChoice: string | null;
  /** Set from the form's Attendee(s) field; left out to keep the guest's own RSVP answer. */
  plusOneAttending?: boolean;
}

/**
 * Updates one guest: PATCH <GUESTS_API_URL> with body { guest: { eventId, guestId, ...changes } }.
 */
export async function updateGuest(
  eventId: string,
  guestId: string,
  changes: GuestChanges,
): Promise<void> {
  await guestRequest("PATCH", eventId, { eventId, guestId, ...changes });
}

/**
 * Deletes one guest: DELETE <GUESTS_API_URL> with body { guest: { eventId, guestId } }.
 */
export async function deleteGuest(eventId: string, guestId: string): Promise<void> {
  await guestRequest("DELETE", eventId, { eventId, guestId });
}

/** Loads every guest of one event: GET <GUESTS_API_URL>?eventId=<eventId>. */
export async function listGuests(eventId: string): Promise<GuestRecord[]> {
  const response = await guestRequest("GET", eventId);
  const guests = parseGuestList(await response.json().catch(() => null));
  if (guests.some(guest => guest.eventId && guest.eventId !== eventId)) {
    throw new GuestApiError("We couldn't load your guest list. Please try again.");
  }
  return guests;
}
