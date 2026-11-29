# Organizer hosting readiness

This checklist is for the planned AWS Amplify Hosting deployment. The repository provides the frontend build and route definitions. Confirm the actual app, branch, origin, and API stage in the team's deployment environment.

1. Use the [Node version and public build settings](../frontend/setup.md) for `frontend/organizer`. Install with `npm ci`, build with `npm run build`, and publish the `dist` directory relative to the organizer app root.
2. Configure browser API requests to reach the intended API Gateway stage through the public build-time API base or a separately configured same-origin proxy. Vite's local proxy is a development server feature.
3. Configure SPA fallback to `index.html` for client routes. Verify that asset URLs continue to serve the corresponding files. Smoke-test a fresh browser request to an organizer deep link and to public RSVP, timeline, and gallery links.
4. Confirm the organizer origin is allowed by the API CORS settings for the routes in use. Confirm guest link origins in the [RSVP](../api/rsvp-lambda.md#12-after-amplify-goes-live) and [timeline](../api/timeline-lambda.md#10-after-amplify-goes-live) deployment guides before sending test invitations.
5. Verify sign-in, event loading, and a guest link with approved test data. Run the [organizer checks](../frontend/setup.md#checks) before handing off the build.
