# Event list and switcher testing

Follow [organizer setup](../frontend/setup.md). Vite’s default API proxy targets the configured API Gateway stage. For local CRUD checks, deliberately target the [local Events API](../backend/event-service.md). Test Dashboard data and other Lambda-only routes on an approved test stage. Sign in with a Cognito user who has a membership in the target environment.

1. In browser Network tools, verify `GET /api/events` uses the Cognito **access** token in its Bearer header. Do not copy tokens into source files or logs.
2. Verify the sidebar selector contains only that user's events. It restores a still-accessible selection for the account in the same tab, or selects the first listed event.
3. Switch events in the sidebar, or open a different event from My events. Confirm the selection, dashboard banner/date/venue/budget, and profile membership role update together. The signed-in profile name must remain the same.
4. Verify both OWNER and CO_PLANNER labels using users/memberships with those roles. Event IDs and decimal budgets remain strings without precision loss. No currency is assumed by the API.
5. Sign in with a user without events: expect an empty selector and a No events state, with no sample event cards or dashboard data.
6. Simulate an event-list outage. On initial load, expect Try again. After a successful load, expect the selected event to stay visible with a refresh warning. Restore the API and retry.
7. Expire or remove the session. A definitively invalid session clears protected event data and returns to sign-in. A temporarily unavailable check should show recovery feedback.
8. Sign out during a slow request, then sign in as another account. Old results and selection must not reappear. Returning focus to the window refreshes events; a selection is retained only for the same account and only if membership still exists.
9. Open Budget, Guests, Vendors, and Tasks. Verify that data follows the selected event. Event editing is available to owners through Dashboard.

Dashboard loads event-specific budget, guest, task and payment summaries. Verify that the Tasks complete figure matches the selected event. The selected event ID is kept in session storage per account. Old event data must clear on sign-out or account changes.

Run local checks from `frontend/organizer`:

```sh
npm run typecheck
npm run build
npm test
```

Tests use mocked authentication/fetch and controlled hook lifecycle checks, plus server-rendered switcher and state views. Live Cognito, backend permissions, and browser interaction should be checked with the steps above.


## Create Event

1. Start Vite with the intended API configuration, then sign in. Choose **Create event** on the dashboard, Events page, or no-events empty state.
2. Verify the existing modal opens with blank values. Name is required (maximum 150 Unicode characters). The organizer form requires an event date. Venue is optional (maximum 255 characters), and a blank venue is sent as null. This template-preview form requires a budget; enter 0 for a zero budget (the underlying Event API still supports its existing omitted-budget default). A supplied budget must be nonnegative, at most 9999999999.99, with no more than two fractional digits.
3. Select an event type from the real template catalog. Its budget defaults load automatically and the read-only preview updates with the total budget. Missing/invalid defaults block submission. The selected `templateId` maps to `template_id`; `totalBudget` maps to `total_budget`. The browser sends no preview amounts. The server initializes categories from the selected template and event budget.
4. Submit using **Create event** or Enter. In Network tools confirm one `POST /api/events` with the current Cognito access token and only the supported event fields. Double-click while the request is slow: there must be only one POST; the form and cancel/close actions stay locked until it finishes.
5. Expect POST 201, followed by GET /api/events. The modal closes and the new event is selected in the switcher and dashboard, including when this was the user's first event. Role comes from the refreshed membership list.
6. Test an empty name, overlong values, invalid dates, negative/over-precision budgets, and an unavailable template. Validation/API errors must stay in the form without exposing SQL or credentials.
7. Simulate a successful POST followed by a failed GET. The form must say the event was created and offer **Retry loading event**. Restore GET and retry: this must issue GET only, never another POST.
8. Test a 401/expired session and signing out or switching accounts while a request is pending. Old responses must not select an event in the next account. A network failure can make the POST result uncertain; check the event list before submitting again.

Local automated tests cover API request/response shapes, validation, safe errors, duplicate submission guards, refresh-only retry, empty-account selection, logout races, and the modal's submit/loading markup. Live authenticated creation and browser interactions still need the checks above.


## Selected event details

1. Start the existing backend and Vite, sign in, and select an event. Network tools should show `GET /api/events/{eventId}` with the current Cognito access token. The response is one event object, not an envelope or list.
2. Confirm the dashboard's name, calendar date, venue, total budget, template ID (if set), and role match that detail response. The event detail endpoint supplies no template label/type; the dashboard displays the available template ID, while catalog names come from the separate template endpoints. No template is displayed when `template_id` is null. The dashboard summary request supplies the guest, budget, task and payment cards.
3. Switch quickly between two events with network throttling enabled. The old detail request is aborted; its late success or failure must never replace the selected event. Loading hides previous dashboard details and role.
4. Test both OWNER and CO_PLANNER membership: either may view details; the profile and sidebar role must match the detail response.
5. Simulate or arrange a detail 403 (membership revoked) or 404 (event removed after listing). Expect the corresponding unavailable/not-found state with no dashboard data, plus Refresh events. The sidebar and Events page remain usable to select another event. A 401 uses the existing sign-out/sign-in flow.
6. Simulate a detail 500, malformed JSON, or network failure. Expect Try again on initial load. A failed refresh can preserve the same event’s already-loaded details with a warning. No internal database details should appear. Restore the service and retry to load the real details.
7. Sign out or switch accounts during a throttled request. Details must clear; the old response cannot populate the new account, including if the same event is shared by both users.
8. Create an event through the existing form. After the list refresh selects it, verify its detail request completes before dashboard data appears.

Automated tests cover request/response shape, exact string IDs/budgets, role and template display, 401/403/404, stale requests, account changes, loading/error UI, and the existing list/create behavior. These tests use mocked API/auth responses; the live flow still requires the checks above.


## Edit Event (owners only)

1. Start Vite with the intended API configuration, sign in as an OWNER, select an event, and wait for its detail request to finish. Choose **Edit event** in the dashboard header. The modal should contain the real name, template ID, calendar date, venue, and total budget from GET by ID, with no mock defaults.
2. Change only the name and save. Inspect Network: PATCH `/api/events/{eventId}` must contain only `name`, authenticated by the Cognito access token. Neither user identity nor membership/ownership/timestamps are sent. Expect HTTP 200, then refreshed GET list/details. The same event remains selected and its new name appears in the switcher.
3. Reopen without changing anything: Save is disabled. Changing whitespace or decimal formatting alone must not send an update. Change values and choose Cancel: no PATCH is sent, and reopening restores server values.
4. Clear template or venue: changed blank optional fields send null. These forms require a date, name, and budget. Validate overlong names/venues, nonexistent template IDs, invalid/past dates, negative budgets, and budgets with more than two fractional digits. Errors remain in the modal without exposing server internals.
5. With a CO_PLANNER account, verify no Edit action appears. The backend remains the authority: if ownership changes after the modal opens, a 403 blocks additional saves and asks the user to close the editor and refresh. Test 404 similarly for an event removed after loading.
6. Under throttling, double-click Save and try closing during the request. Only one PATCH is sent, controls remain disabled, and cancellation cannot interrupt the pending save. If PATCH succeeds but refreshing fails, any Retry loading action must reload data rather than repeat PATCH.
7. Test a server/network error and retry, plus a 401 to confirm the existing authentication flow runs. Network errors can make a save result uncertain; refresh before repeating a write.
8. Switch events or accounts while a throttled save is in flight. The old editor closes; late results must not select the previous event or overwrite the new selection. Closing/unmounting aborts the browser request, though a write already received by the backend may still complete.

Focused tests cover changed-field construction, schema validation, authenticated PATCH payloads, safe status messages, expected-account guards, owner-only actions, actual prefilled values, cancellation, duplicate guards, refresh-only retry, and stale responses. See [Delete Event](#delete-event) for deletion.


## Edit Event type dropdown

1. Sign in as an OWNER, select an event, and open Edit event. Confirm the existing Event type field loads human-readable names from the same catalog service as Create Event. Its selected value must match the saved `template_id`.
2. Save with no changes: no PATCH should be sent. Change only Event type and save; Network must show only `{ "template_id": "<selected API ID>" }` in PATCH. Existing name/date/venue/budget values remain intact, and normal list/detail refresh preserves selection.
3. Choose No event type to explicitly clear the nullable field (`template_id: null`). No categories, expenses, vendors, guests, or allocations are recalculated or deleted; the backend still only updates the event row and its normal timestamp.
4. Fail the template-list request: expect a generic error and Retry event types. The saved ID stays in the form; editing another field must not send or clear `template_id`. Retry should load names without resetting the draft.
5. Simulate an empty catalog or a saved ID missing from its response. Expect an unavailable placeholder rather than a numeric-ID input or an invented name. The saved type stays unchanged unless a different available type or No event type is selected.
6. Close while loading or switch events/accounts. The catalog request is aborted and late responses are ignored. CO_PLANNER controls, duplicate-save protection, and backend OWNER authorization retain their existing behavior.

## Event form validation and reset checks

The forms reuse Expense's red summary (`expense-form-error`), inline error appearance, and required `*` markers. Event validation starts only after Create/Save is submitted: typing, focus, or blur before that must not display field errors, red borders, or the summary. After a submission attempt, changes/blur revalidate fields and correcting all errors removes the summary. Closing/reopening resets this submission flag.

1. Open Create: expect blank values, no error borders, and no summary. Submit empty: name, event type, date, and total budget show specific inline errors with exactly one summary. Correct fields individually and check each error clears; correcting all fields removes the summary.
2. With errors visible, close using Cancel, X, Escape, and the backdrop. Reopen after each: no previous errors, touched state, summary, or draft values should remain. Repeat with Edit; its saved values should be restored and unsaved changes discarded.
3. Switch between Create and Edit or between selected events/accounts. Only one Event form may be active. Edit is keyed by account/event; old values and errors must not appear in the new editor. An API request that finishes late must not update the new session.
4. Both date inputs have the user's current local date as `min`. Submit yesterday: “Event date cannot be in the past.” Today and future dates save with otherwise valid data. Empty dates show “Event date is required.” Saved past dates remain visible in Edit without immediate errors, but must be corrected before saving.
5. Force known backend 400 errors for name, date, template, venue, or budget. Expect the message beneath the corresponding field and one summary. Correct the value: the error clears. Network/server failures show a safe message without losing values. Double-click Save/Create under throttling: only one write is sent; closing remains blocked during a pending write.
6. Complete a valid save. The existing list/detail refresh and navigation run, the modal closes, and reopening starts clean. A refresh-only retry after a successful write must not repeat POST/PATCH.
7. Open Add/Edit expense: required name/amount messages, date validation, borders, and payment constraints should behave as before. Past Expense due dates remain valid.

Date-only values are compared as ISO calendar strings; browser “today” uses local year/month/day getters, never a UTC timestamp slice. The server uses its configured local timezone, which should match the browser for local development. Existing API/schema nullability and payload/response shapes remain unchanged: these organizer forms require a date, while direct API clients may still use null. Supplied past dates are rejected server-side; PATCH cannot retain an existing past date simply by omitting the date field.

Automated coverage uses controlled React state/effects, the real close-event wiring, mocked Cognito/API calls, server-rendered markup, and HTTP backend tests. Live browser appearance/focus and real Cognito sessions still require manual checks. Optional backend MySQL tests run when explicitly enabled.

## Delete Event

1. As an OWNER, open Edit Event. The red Delete Event footer action is separate from Cancel/Save; Create and CO_PLANNER views must not offer it. Choosing it must not submit/validate the edit form.
2. Confirm the dialog says **Delete Event?**, displays the saved event name, and asks “Are you sure you want to delete this event? This action cannot be undone.” Cancel, X, Escape, and backdrop dismissal must preserve the editor's draft/errors and send no DELETE.
3. Confirm deletion of a disposable event with no payment history. Network must show one authenticated `DELETE /api/events/{id}` with no body. During processing, confirmation and edit controls are disabled and closing cannot interrupt the pending write.
4. Expect 204: both dialogs close, the event disappears from the list/switcher, its selection/details clear, and the app navigates to Events with “Event deleted successfully.” If events remain, choose one explicitly. If none remain, the existing empty state offers Create. Reopen Create and verify clean values and validation.
5. Simulate 403, 404, 409, network, or server errors. Keep the confirmation/editor and event data, display a safe message, and allow retry. A 401 uses the existing expired-session flow. Switching accounts/events during a pending delete must prevent its late result from modifying the new selection.
6. Events with recorded expense payments/refunds return 409, preserving Expense's history protection. Cross-event member/document references also block deletion. Other eligible dependent SQL rows follow the existing schema; shared templates and unrelated events remain intact. See the [delete event policy](../api/delete-event.md) for Docker MySQL verification.
