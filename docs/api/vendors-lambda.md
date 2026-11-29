# Vendors Lambda packaging and verification

The [Vendors handler](../../backend/vendor-service/lambda/vendors.ts) expects REST API Gateway Lambda proxy payloads. It routes by the Gateway resource pattern and method. Compare Gateway configuration with the [route definitions](../../backend/vendor-service/handlers/vendorRoutes.ts) and the [Vendor API contract](vendors.md).

Build the ZIP from the repository root.

```sh
npm --prefix backend run package:vendors
```

The package is written to `backend/build/eventwise-vendors.zip`. Its handler is `vendor-service/lambda/vendors.handler`. The adapter expects Cognito access-token authorizer claims on protected requests, handles OPTIONS preflight, and reads `VENDORS_CORS_ORIGIN` for cross-origin responses. Confirm authorization, CORS, MySQL connectivity, and the artifact target in the team's intended environment before deploying.

[Adapter tests](../../backend/tests/vendors/vendors.lambda.test.ts) exercise routing and authentication with fixtures. The `test:vendors:db` package script cites a MySQL verification entry point that is absent from this checkout. Use the documented vendor tests until that entry point is restored.
