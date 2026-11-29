# Guest list API

The organizer's [Guest client](../../frontend/organizer/src/features/guests/services/guestApi.ts) uses the `/guest` endpoint, configurable via `VITE_GUESTS_API_URL`. The [Guest Lambda entry point](../../backend/guest-service/handlers/index.mjs) verifies event access through the Events API before dispatching a request. Organizer requests carry a Cognito access token.

| Method | Input | Success |
| --- | --- | --- |
| GET | `/guest?eventId=<event-id>` | `200` and `{ count, guests }` |
| PUT | JSON with `guest.eventId`, `guest.guestId`, and the new guest fields | `201` |
| PATCH | JSON with `guest.eventId`, `guest.guestId`, and the changed fields | `200` |
| DELETE | JSON with `guest.eventId` and `guest.guestId` | `200` |

The organizer generates the guest ID for PUT. New guests begin as `UNINVITED`. The UI filters the returned list locally. For the separate guest-facing RSVP link and response API, see [Invitations and RSVP](rsvp.md).

The Lambda returns `401` for rejected authentication, `403` for denied event access, and `502` when it cannot check access. A missing guest on update or single delete returns `404`. See the [DynamoDB table design](../database/dynamodb/guests.md) for stored fields. The [original Guest API draft](guests.md) is retained as a design record.
