# Deploy the organizer to AWS Amplify Hosting

This guide connects the GitHub repository's `main` branch to Amplify Hosting. Confirm the target AWS account, API stage, and Cognito pool with the deployment owner before connecting the branch. Treat the console steps below as a deployment checklist.

## Before deploying

1. In Amplify Hosting, select the GitHub repository and the `main` branch. Choose **My app is a monorepo** and enter `frontend/organizer` as the application root. Verify `AMPLIFY_MONOREPO_APP_ROOT` matches that path, especially when reusing an existing Amplify app.
2. Use the Amazon Linux 2023 build image with Node 22. The organizer requires Node `>=22.12.0`. The [repository-root build specification](../../amplify.yml) selects Node 22, logs the active version, installs from the committed npm lockfile with `npm ci`, and runs `npm run build` (`tsc --noEmit && vite build`). Amplify publishes `dist` relative to the app root, so the repository output path is `frontend/organizer/dist`. [Amplify monorepo settings](https://docs.aws.amazon.com/amplify/latest/userguide/monorepo-configuration.html) · [Build image and Node versions](https://docs.aws.amazon.com/amplify/latest/userguide/troubleshooting-general.html)
3. In **API Gateway → REST APIs → Stages**, copy the intended stage's **Invoke URL**. Confirm that the deployed stage has the methods, integrations, and access-token authorizers used by the organizer, including the dedicated co-planner acceptance authorizer and the signed-link public RSVP, timeline, and photo routes. Check that any separately hosted catalog, guest, or photo endpoint uses compatible event IDs, data, and authentication. The Guest Lambda checks event access against a hardcoded Event API stage, so verify it matches the deployment. [Events and authorizers](../api/events-lambda.md) · [Guest endpoint](../api/guest-endpoint.md)
4. In Cognito, verify the pool Region and public organizer app client. Confirm the client has no secret, supports the SDK's SRP sign-in flow, and uses the same pool and client ID expected by API Gateway and Lambda. Verify email confirmation, account recovery, and self-registration if public signup is intended. The direct Cognito SDK flow requires no Hosted UI callback or sign-out URLs for the Amplify domain. [Cognito checks](../testing/cognito-frontend.md)
5. In Amplify, set the values below for `main`. Record the current hosting, API stage, Lambda integration targets and settings, and S3 CORS rules before changing them, if this is an update to an existing deployment.

### Build environment variables

| Variable | Purpose | Required | Value and source |
| --- | --- | --- | --- |
| `VITE_AWS_REGION` | Validates the Cognito pool Region | Yes | AWS Region such as `us-west-2` from the Cognito pool |
| `VITE_COGNITO_USER_POOL_ID` | Sign-in, signup, and recovery pool | Yes | `<region>_<pool-id>` from **Cognito → User pools → pool overview** |
| `VITE_COGNITO_CLIENT_ID` | Public organizer app client | Yes | Raw client ID from **Cognito → User pools → App clients** |
| `VITE_API_BASE_URL` | Shared REST API base | Yes for direct API access | HTTPS **Invoke URL** from **API Gateway → Stages**, including the stage path and without a resource suffix |
| `VITE_TEMPLATES_API_BASE_URL` | Separate public catalog API base | Only if separately hosted | Catalog stage invoke URL before `/event-templates`. Omit to use the shared base. |
| `VITE_GUESTS_API_URL` | Guest API endpoint | Optional in code. Set explicitly on `main`. | Guest stage invoke URL plus `/guest`. Omission uses the hardcoded guest endpoint. |
| `VITE_PHOTOS_API_BASE_URL` | Separate owner and public photo API base | Only if separately hosted | Photo stage invoke URL before `/events` or `/photo-gallery`. Omit to use the shared base. |
| `AMPLIFY_MONOREPO_APP_ROOT` | Selects the organizer app directory | Yes | `frontend/organizer`. Amplify sets it when a new app is configured as a monorepo. |

The [organizer example](../../frontend/organizer/.env.example) shows the expected formats. Its `/api` base uses the Vite development proxy. Set an explicit HTTPS stage base for this Amplify deployment. Vite embeds `VITE_*` values in the public browser build. Keep AWS credentials, client secrets, database passwords, and link-signing keys in their backend configuration. Rebuild after changing a browser variable. The `seed:demo` CLI settings belong in the CLI's local environment. [Vite environment variables](https://v8.vite.dev/guide/env-and-mode)

### SPA rewrite

In **Amplify Hosting → Rewrites and redirects**, add this rule in the JSON editor. It serves the SPA for browser refreshes and direct links while leaving generated assets available at their original URLs.

```json
[
  {
    "source": "</^[^.]+$|\\.(?!(css|gif|ico|jpg|js|png|txt|svg|woff|woff2|ttf|map|json|webp)$)([^.]+$)/>",
    "status": "200",
    "target": "/index.html",
    "condition": null
  }
]
```

[Amplify SPA rewrite reference](https://docs.aws.amazon.com/amplify/latest/userguide/redirect-rewrite-examples.html)

## After Amplify assigns the hosted domain

Use the final visitor-facing HTTPS origin, such as `https://main.<app-id>.amplifyapp.com`, without a path or trailing slash. Complete these steps before distributing invitation links or QR codes.

### API Gateway and Lambda

- Configure an unauthenticated `OPTIONS` method wherever the cross-origin API requires preflight. Allow the exact hosted origin, the methods used by the resource, and request headers such as `Authorization` and `Content-Type`. Check the headers on actual Lambda proxy responses and on API Gateway-generated responses, including `DEFAULT_4XX`, `DEFAULT_5XX`, and any explicitly overridden authorization errors. Redeploy the REST stage after updating Gateway settings. [REST API CORS](https://docs.aws.amazon.com/apigateway/latest/developerguide/how-to-cors.html) · [Gateway response types](https://docs.aws.amazon.com/apigateway/latest/developerguide/supported-gateway-response-types.html)
- Set the following Lambda environment variables on the targets serving the chosen stage. If an integration uses a version or alias, verify which version receives requests and coordinate any configuration cutover with its owner.

| Integration | Variables to set to the hosted origin |
| --- | --- |
| Events and co-planner invitations | `EVENTS_CORS_ORIGIN`, `EVENTS_ORGANIZER_ORIGIN` |
| Expenses | `EXPENSES_CORS_ORIGIN` |
| Vendors | `VENDORS_CORS_ORIGIN` |
| Tasks | `TASKS_CORS_ORIGIN` |
| Contracts | `CONTRACTS_CORS_ORIGIN` |
| Documents | `DOCUMENTS_CORS_ORIGIN` |
| RSVP API | `RSVP_CORS_ORIGIN`, `GUEST_APP_ORIGIN` |
| RSVP deadline Lambda | `GUEST_APP_ORIGIN` |
| Timeline API | `TIMELINE_CORS_ORIGIN`, `GUEST_APP_ORIGIN` |
| Timeline reminders Lambda | `GUEST_APP_ORIGIN` |
| Photo API | `PHOTO_WEB_ORIGIN` |

Documents falls back to `http://localhost:5173` when its CORS variable is unset. The checked-in Budget, Guest, and Templates Lambda handlers return wildcard CORS. The template handler currently ignores the `TEMPLATES_CORS_ORIGIN` setting referenced in its deployment guide. Verify the CORS behavior of the versions serving the chosen stage. [RSVP origin settings](../api/rsvp-lambda.md#12-after-amplify-goes-live) · [Timeline origin settings](../api/timeline-lambda.md#10-after-amplify-goes-live) · [Templates handler](../../backend/event-service/lambda/templates.ts)

### S3 bucket CORS

- For the documents bucket, allow the hosted origin to use the presigned multipart `POST`.
- For the photos bucket, allow the hosted origin to use presigned `PUT` with the upload headers returned by the API, including `Content-Type`.
- Keep the existing private bucket access controls and verify signed document views and downloads, photo thumbnails, and signed photo downloads. [S3 CORS configuration](https://docs.aws.amazon.com/AmazonS3/latest/API/API_CORSRule.html)

### Links and production smoke tests

Use approved test accounts and event data. Start in a fresh browser session, and use a phone or private window for public links.

- [ ] Open the hosted landing page, confirm JavaScript and CSS assets load, and refresh `/signup`, `/login`, `/reset-password`, and `/app/dashboard`. Complete signup and email confirmation, password recovery, and sign-in. Open a protected link such as `/app/expenses?vendorId=123` while signed out and verify that sign-in returns to the same path and query.
- [ ] Load events and the dashboard. Exercise the features used in the demo and check the Network panel for successful preflights and API responses. Verify an expected authorization error reaches the UI.
- [ ] Create a co-planner invitation and confirm the generated `/accept-invitation#token=…` URL uses the hosted origin. Check email delivery if enabled, then open and accept the link with the intended verified account. A delivery retry retains the stored link, so revoke and recreate an old localhost invitation if a new URL is needed.
- [ ] Send an event invitation. Confirm the RSVP email uses the hosted `/rsvp/:token` URL, submit a response without signing in, and verify it appears in the organizer. Check the deadline reminder flow and resend any invitations that used the previous host.
- [ ] Confirm a timeline update or scheduled reminder email arrives with the hosted `/timeline/:share` link. Scan a newly generated timeline QR code and verify the public schedule opens without organizer sign-in.
- [ ] Generate a photo gallery QR code from Amplify and verify it opens `/gallery/:share` on a phone. Upload a photo as a guest, confirm thumbnail processing and owner moderation, then verify the approved photo appears publicly and downloads.
- [ ] Upload, view, and download a document as an organizer. Check the S3 requests separately from API Gateway requests.

Previously distributed links and QR codes retain their original host. Generate replacements on Amplify where needed. The organizer Alerts page currently displays sample data. The backend payment and budget email alerts use a separate scheduled pipeline. [Alerts deployment](../api/alerts-lambda.md)

## Roll back a deployment

1. If a previous working Amplify build exists, open its build details from deployment history and choose **Redeploy this version**. Verify the deployed commit SHA and confirm the build points to the expected API stage and pool. For a first launch, keep the new endpoint out of circulation and return traffic to the previous host if there was one. [Amplify redeploy controls](https://docs.aws.amazon.com/amplify/latest/userguide/custom-build-instance.html)
2. If the cutover also changed backend settings, coordinate with the AWS owners to restore the recorded REST stage deployment, matching Lambda targets and origin settings, and S3 CORS rules. Restore the stage and Lambda targets together if the co-planner acceptance authorizer integration changed.
3. Recheck sign-in, event loading, and a public guest link on the restored host. Review which links were already distributed, since rolling back a deployment cannot rewrite sent emails or printed QR codes.
