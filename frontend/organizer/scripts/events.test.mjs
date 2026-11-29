import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";
import * as React from "react";
import * as jsxRuntime from "react/jsx-runtime";
import { renderToStaticMarkup } from "react-dom/server";
import * as router from "react-router-dom";

function loadModule(path, imports, replacements = {}) {
  let source = readFileSync(new URL(path, import.meta.url), "utf8");
  for (const [from, to] of Object.entries(replacements)) source = source.replaceAll(from, to);
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  });
  const module = { exports: {} };
  new Function("require", "module", "exports", outputText)((name) => {
    if (!(name in imports)) {
      if (name.endsWith("/utils/eventFormValidation")) return loadModule("../src/features/events/utils/eventFormValidation.ts", {});
      if (name.endsWith("/hooks/useEventValidation")) return loadModule("../src/features/events/hooks/useEventValidation.ts", { react: imports.react });
      if (name.endsWith(".css")) return {};
      if (name === "../../auth/services/authService") return authClassifier;
      if (name === "./DeleteEventDialog") return loadModule("../src/features/events/components/DeleteEventDialog.tsx", { "react/jsx-runtime": jsxRuntime, "../../../components/ui": imports["../../../components/ui"] });
    }
    assert.ok(name in imports, `Unexpected import: ${name}`);
    return imports[name];
  }, module, module.exports);
  return module.exports;
}

const authClassifier = { isInvalidAuthSession: error => ["NotAuthorizedException", "SessionExpiredError"].includes(error?.name) };

const first = {
  event_id: "9007199254740993", template_id: null, name: "First event", event_date: "2028-02-29",
  venue: "Garden", total_budget: "123.45", role: "OWNER",
  created_at: "2026-01-01T00:00:00.000Z", updated_at: "2026-01-01T00:00:00.000Z",
};
const second = { ...first, event_id: "2", name: "Second event", role: "CO_PLANNER" };
const identity = { user: { userId: "user-a" }, session: { tokens: { accessToken: { toString: () => "access-token-a" } } } };

async function withApi(fetch, run, overrides = {}) {
  const previous = globalThis.fetch;
  globalThis.fetch = fetch;
  try {
    const api = loadModule("../src/features/events/services/eventApi.ts", {
      "../../../services/apiConfig": { apiUrl: (path) => `/api${path}` },
      "../../auth/services/authService": {
        requireAuthSession: async () => identity,
        getCurrentUser: async () => identity.user,
        ...authClassifier,
        ...overrides,
      },
    });
    await run(api);
  } finally { globalThis.fetch = previous; }
}

test("list API sends the Cognito access token to GET /api/events and preserves exact IDs, amounts, roles", async () => {
  const controller = new AbortController();
  await withApi(async (url, options) => {
    assert.equal(url, "/api/events");
    assert.deepEqual(options.headers, { Authorization: "Bearer access-token-a" });
    assert.equal(options.signal, controller.signal);
    assert.equal(options.method, undefined); // fetch defaults to GET
    return Response.json([first, second]);
  }, async (api) => {
    assert.deepEqual(await api.listEvents(controller.signal), { userId: "user-a", events: [first, second] });
    assert.deepEqual(api.parseEvents([]), []);
    assert.deepEqual(api.parseEvents([{ ...first, cognito_sub: "must-not-leak" }]), [first]);
  });
});

test("empty backend results stay empty, without mock events", async () => {
  await withApi(async () => Response.json([]), async (api) => {
    assert.deepEqual(await api.listEvents(), { userId: "user-a", events: [] });
  });
});

test("delete API uses the exact event ID, Cognito token and DELETE /api/events/:id with no body", async () => {
  const controller = new AbortController();
  await withApi(async (url, options) => {
    assert.equal(url, `/api/events/${first.event_id}`); assert.equal(options.method, "DELETE");
    assert.deepEqual(options.headers, { Authorization: "Bearer access-token-a" });
    assert.equal(options.body, undefined); assert.equal(options.signal, controller.signal);
    return new Response(null, { status: 204 });
  }, async (api) => assert.deepEqual(await api.deleteEvent(first.event_id, controller.signal, "user-a"), { userId: "user-a", eventId: first.event_id }));
  await withApi(async () => assert.fail("No request allowed"), async (api) => {
    await assert.rejects(api.deleteEvent("0"), api.EventValidationError);
    await assert.rejects(api.deleteEvent(first.event_id, undefined, "other-account"), /account changed/);
  });
});

test("delete API handles 401/403/404/409/500 safely, and rejects stale account results", async () => {
  for (const status of [401, 403, 404, 409, 500]) await withApi(async () => Response.json({ error: "private SQL data" }, { status }), async (api) => {
    await assert.rejects(api.deleteEvent(first.event_id), (error) => status === 401 ? error instanceof api.EventSessionError
      : error instanceof api.EventDeleteError && error.status === status && !error.message.includes("private"));
  });
  await withApi(async () => new Response(null, { status: 204 }), async (api) => {
    await assert.rejects(api.deleteEvent(first.event_id), /account changed/);
  }, { getCurrentUser: async () => ({ userId: "other-account" }) });
});

test("expired sessions/401 never return cached events and authentication failures skip fetch", async () => {
  await withApi(async () => new Response("", { status: 401 }), async (api) => {
    await assert.rejects(api.listEvents(), api.EventSessionError);
  });
  await withApi(async () => { assert.fail("fetch must not run"); }, async (api) => {
    await assert.rejects(api.listEvents(), api.EventSessionError);
  }, { requireAuthSession: async () => { throw new Error("Expired"); } });
});

test("API, network, and malformed response failures do not produce fallback event data", async () => {
  for (const fetch of [async () => new Response("private SQL info", { status: 500 }), async () => { throw new Error("Offline"); }, async () => new Response("not JSON")]) {
    await withApi(fetch, async (api) => { await assert.rejects(api.listEvents()); });
  }
  await withApi(async () => Response.json([first]), async (api) => {
    for (const body of [{ events: [first] }, [null], [{ ...first, event_id: 42 }], [{ ...first, event_id: "18446744073709551616" }], [{ ...first, role: "ADMIN" }]]) {
      assert.throws(() => api.parseEvents(body));
    }
  });
});

test("an account change during the API request discards the old account's events", async () => {
  await withApi(async () => Response.json([first]), async (api) => {
    await assert.rejects(api.listEvents(), /account changed/);
  }, { getCurrentUser: async () => ({ userId: "user-b" }) });
});

async function withListHook(run) {
  const previousWindow = globalThis.window;
  const requests = [];
  const refs = [];
  let refIndex = 0;
  const states = [];
  let stateIndex = 0;
  const effects = [];
  const callbacks = [];
  let effectIndex = 0;
  let callbackIndex = 0;
  let pendingEffects = [];
  let onAuth;
  let focus;
  let unsubscribed = false;
  let expired = 0;
  class EventSessionError extends Error {}
  globalThis.window = {
    addEventListener: (name, listener) => { assert.equal(name, "focus"); focus = listener; },
    removeEventListener: (name, listener) => { assert.equal(name, "focus"); assert.equal(listener, focus); },
  };
  try {
    const api = loadModule("../src/features/events/EventsContext.tsx", {
      react: {
        createContext: () => ({}), useContext: () => null,
        useCallback: (callback, deps) => {
          const index = callbackIndex++;
          if (!callbacks[index] || deps.some((dep, i) => dep !== callbacks[index].deps[i])) callbacks[index] = { callback, deps };
          return callbacks[index].callback;
        },
        useState: (initial) => {
          const index = stateIndex++;
          if (!(index in states)) states[index] = initial;
          return [states[index], (next) => { states[index] = typeof next === "function" ? next(states[index]) : next; }];
        },
        useRef: (initial) => { const index = refIndex++; refs[index] ??= { current: initial }; return refs[index]; },
        useEffect: (callback, deps) => {
          const index = effectIndex++;
          const previous = effects[index];
          if (!previous || deps.some((dep, i) => dep !== previous.deps[i])) {
            pendingEffects.push(() => {
              previous?.cleanup?.();
              effects[index] = { deps, cleanup: callback() };
            });
          }
        },
      },
      "react/jsx-runtime": {},
      "aws-amplify/utils": { Hub: { listen: (channel, listener) => {
        assert.equal(channel, "auth"); onAuth = listener; return () => { unsubscribed = true; };
      } } },
      "./components/EditEventModal": { EditEventModal: () => null },
      "../auth/services/authService": authClassifier,
      "./hooks/useEventDetails": { useEventDetails: () => ({}) },
      "./services/eventApi": { EventSessionError, listEvents: (signal) => new Promise((resolve, reject) => requests.push({ resolve, reject, signal })) },
    });
    const render = () => {
      stateIndex = 0;
      refIndex = 0;
      effectIndex = 0;
      callbackIndex = 0;
      const result = api.useEventList(() => { expired++; });
      const scheduled = pendingEffects;
      pendingEffects = [];
      for (const effect of scheduled) effect();
      return result;
    };
    render();
    const cleanup = () => { for (const effect of effects) effect?.cleanup?.(); };
    const settle = () => new Promise((resolve) => setImmediate(resolve));
    const auth = (event, error) => onAuth({ payload: { event, data: { error } } });
    try { await run({ render, requests, settle, auth, focus: () => focus(), cleanup, EventSessionError, expired: () => expired }); }
    finally { cleanup(); }
    assert.ok(unsubscribed);
  } finally {
    if (previousWindow === undefined) delete globalThis.window;
    else globalThis.window = previousWindow;
  }
}

test("event selection is shared, rejects foreign IDs, and survives refresh only for the same account", async () => {
  await withListHook(async ({ render, requests, settle, auth }) => {
    assert.equal(render().status, "loading");
    requests[0].resolve({ userId: "user-a", events: [first, second] });
    await settle();
    assert.deepEqual(render().selectedEvent, first);
    render().selectEvent(second.event_id);
    assert.deepEqual(render().selectedEvent, second);
    render().selectEvent("unrelated-event");
    assert.deepEqual(render().selectedEvent, second);
    const refresh = render().refresh();
    assert.deepEqual(render().selectedEvent, second);
    requests[1].resolve({ userId: "user-a", events: [first, second] });
    await refresh;
    assert.deepEqual(render().selectedEvent, second);
    auth("signedIn");
    assert.deepEqual(render().events, []);
    requests[2].resolve({ userId: "user-b", events: [first, { ...second, role: "OWNER" }] });
    await settle();
    assert.deepEqual(render().selectedEvent, first); // account A's selected ID did not carry over
  });
});

test("confirmed deletion clears selection, removes only that user's event, and invalidates stale list requests", async () => {
  await withListHook(async ({ render, requests, settle }) => {
    requests[0].resolve({ userId: "user-a", events: [first, second] }); await settle();
    const pending = render().refresh(undefined, true);
    assert.equal(render().removeEvent({ userId: "other-account", eventId: first.event_id }), false);
    assert.deepEqual(render().events, [first, second]);
    assert.equal(render().removeEvent({ userId: "user-a", eventId: first.event_id }), true);
    assert.equal(render().selectedEvent, null); assert.equal(render().selectedId, null);
    assert.deepEqual(render().events, [second]); assert.ok(requests[1].signal.aborted);
    requests[1].resolve({ userId: "user-a", events: [first, second] }); await pending;
    assert.deepEqual(render().events, [second]);
    render().removeEvent({ userId: "user-a", eventId: second.event_id });
    assert.deepEqual(render().events, []); assert.equal(render().status, "empty");
  });
});

test("empty/error states clear events and support retry, while session errors notify the app", async () => {
  await withListHook(async ({ render, requests, settle, expired, EventSessionError }) => {
    requests[0].resolve({ userId: "user-a", events: [] });
    await settle();
    assert.equal(render().status, "empty");
    assert.deepEqual(render().events, []);
    assert.equal(render().selectedEvent, null);
    const retry = render().refresh();
    requests[1].reject(new Error("private server details"));
    await retry;
    assert.equal(render().status, "error");
    assert.doesNotMatch(render().error, /private/);
    const retryAgain = render().refresh();
    requests[2].resolve({ userId: "user-a", events: [first] });
    await retryAgain;
    assert.equal(render().status, "ready");
    const refresh = render().refresh();
    requests[3].reject(new EventSessionError("Sign in again"));
    await refresh;
    assert.equal(render().selectedEvent, null);
    assert.equal(expired(), 1);
  });
});

test("logout, refresh failures, and unmount abort requests and ignore late responses", async () => {
  await withListHook(async ({ render, requests, settle, auth, cleanup, focus }) => {
    auth("signedOut");
    assert.ok(requests[0].signal.aborted);
    requests[0].resolve({ userId: "old-user", events: [first] });
    await settle();
    assert.equal(render().selectedEvent, null);
    auth("signedIn");
    requests[1].resolve({ userId: "new-user", events: [second] });
    await settle();
    assert.deepEqual(render().selectedEvent, second);
    auth("tokenRefresh_failure", new Error("offline"));
    assert.deepEqual(render().events, [second]);
    assert.match(render().error, /out of date/);
    const rejected = new Error("expired"); rejected.name = "NotAuthorizedException";
    auth("tokenRefresh_failure", rejected);
    assert.deepEqual(render().events, []);
    assert.equal(render().status, "loading");
    focus();
    cleanup();
    assert.ok(requests[2].signal.aborted);
    requests[2].resolve({ userId: "old-user", events: [first] });
    await settle();
    assert.equal(render().selectedEvent, null);
  });
});

test("refresh removes an inaccessible selected event instead of retaining it", async () => {
  await withListHook(async ({ render, requests, settle }) => {
    requests[0].resolve({ userId: "user-a", events: [first, second] });
    await settle();
    render().selectEvent(second.event_id);
    const refresh = render().refresh();
    requests[1].resolve({ userId: "user-a", events: [first] });
    await refresh;
    assert.deepEqual(render().selectedEvent, first);
  });
});

test("a transient event-list outage preserves the selection and ignores duplicate refresh requests", async () => {
  await withListHook(async ({ render, requests, settle, expired }) => {
    requests[0].resolve({ userId: "user-a", events: [first, second] });
    await settle();
    render().selectEvent(second.event_id);
    const retry = render().refresh();
    void render().refresh();
    assert.equal(requests.length, 2);
    requests[1].reject(new Error("private network error"));
    await retry;
    assert.equal(render().status, "ready");
    assert.deepEqual(render().selectedEvent, second);
    assert.match(render().error, /out of date/);
    assert.equal(expired(), 0);
    const recovery = render().refresh();
    requests[2].resolve({ userId: "user-a", events: [] });
    await recovery;
    assert.equal(render().status, "empty");
    assert.equal(render().selectedEvent, null);
  });
});


const ui = {
  Icon: () => React.createElement("i"),
  Card: ({ children, className }) => React.createElement("div", { className }, children),
  Badge: ({ children }) => React.createElement("span", null, children),
  Button: ({ children, onClick }) => React.createElement("button", { onClick }, children),
};
const page = {
  PageHeader: ({ page, action }) => React.createElement("header", null, React.createElement("h1", null, page), action),
  LoadingState: ({ label }) => React.createElement("p", null, label),
  EmptyState: ({ title, message, action }) => React.createElement("section", null, title, message, action),
  StatCard: ({ label, value, detail }) => React.createElement("div", null, label, value, detail),
};
const presentation = loadModule("../src/features/events/eventPresentation.ts", {});
// Dashboard data loading is covered in dashboard.test.mjs; here it stays in the loading state.
const dashboardLoading = {
  react: React,
  "../../hooks/useResource": { useResource: () => ({ data: null, loading: true, error: null, reload: () => {} }) },
  "../../utils/dateFormat": { formatCalendarDate: (value) => value },
  "./dashboardApi": { formatMoney: (amount) => "$" + amount, getDashboard: async () => { throw new Error("not called"); } },
};

const member = { member_id: first.event_id, role: "OWNER", joined_at: "2026-11-21T10:00:00.000Z", is_self: true };
const coPlanner = { ...member, member_id: "2", role: "CO_PLANNER", is_self: false, displayName: "Maya Bennett" };
const navigation = loadModule("../src/routes/navigation.ts", {});

function withCollaborationApi(fetch, run, overrides = {}) {
  return withApi(fetch, eventApi => run(loadModule("../src/features/collaboration/collaborationApi.ts", {
    "../../services/apiConfig": { apiUrl: path => `/api${path}` },
    "../events/services/eventApi": eventApi,
    "../auth/services/authService": {
      getCurrentUser: async () => identity.user,
      inspectAuthSession: async () => ({ status: "active", userId: identity.user.userId }),
      ...overrides,
    },
  }), eventApi), overrides);
}

test("roster API uses the exact selected event ID, bearer token, and abort signal", async () => {
  const controller = new AbortController();
  await withCollaborationApi(async (url, options) => {
    assert.equal(url, `/api/events/${first.event_id}/members`);
    assert.equal(options.method ?? "GET", "GET");
    assert.deepEqual(options.headers, { Authorization: "Bearer access-token-a" });
    assert.equal(options.signal, controller.signal);
    assert.equal(options.body, undefined);
    return Response.json([{ ...member, cognito_sub: "private" }, { ...coPlanner, displayName: " Maya Bennett " }]);
  }, async api => {
    assert.deepEqual(await api.listEventMembers(first.event_id, identity.user.userId, controller.signal), [member, coPlanner]);
  });
});

test("roster API rejects unauthorized, invalid, or wrong-account responses and accepts an empty roster", async () => {
  for (const status of [403, 404, 500]) {
    await withCollaborationApi(async () => new Response("private error", { status }), async api => {
      await assert.rejects(api.listEventMembers(first.event_id, identity.user.userId), error =>
        !error.message.includes("private") && error instanceof api.EventMembersError && error.status === status);
    }, { inspectAuthSession: async () => assert.fail("Other statuses must not check the session") });
  }
  await withCollaborationApi(async () => Response.json([]), async api => {
    assert.deepEqual(await api.listEventMembers(first.event_id, identity.user.userId), []);
  });
  for (const bad of [{ ...member, member_id: 1 }, { ...member, joined_at: "tomorrow" },
    { ...member, role: "ADMIN" }, { ...member, is_self: "true" }]) {
    await withCollaborationApi(async () => Response.json([bad]), async api => {
      await assert.rejects(api.listEventMembers(first.event_id, identity.user.userId), { status: 502 });
    });
  }
  await withCollaborationApi(async () => assert.fail("Request must not run for another account"), async api => {
    await assert.rejects(api.listEventMembers(first.event_id, "user-b"), { status: 409 });
  });
  await withCollaborationApi(async () => Response.json([member]), async api => {
    await assert.rejects(api.listEventMembers(first.event_id, identity.user.userId), { status: 409 });
  }, { getCurrentUser: async () => ({ userId: "user-b" }) });
});

test("working event and roster reads use the same access token and Authorization header format", async () => {
  const requests = [];
  await withCollaborationApi(async (url, options) => {
    requests.push([url, options.headers.Authorization]);
    if (url.endsWith("/members")) return Response.json([member]);
    return Response.json(url.endsWith("/events") ? [first] : first);
  }, async (api, eventApi) => {
    await eventApi.listEvents();
    await eventApi.getEventDetails(first.event_id);
    await api.listEventMembers(first.event_id, identity.user.userId);
  });
  assert.deepEqual(requests, [
    ["/api/events", "Bearer access-token-a"],
    [`/api/events/${first.event_id}`, "Bearer access-token-a"],
    [`/api/events/${first.event_id}/members`, "Bearer access-token-a"],
  ]);
});

test("roster 401 rechecks Cognito and keeps gateway rejection, session expiry and lookup failures distinct", async () => {
  for (const [session, expectedStatus, message] of [
    [{ status: "active", userId: identity.user.userId }, 401, /session is still active/],
    [{ status: "active", userId: "user-b" }, 409, /account changed/],
    [{ status: "unavailable" }, 401, /Unable to verify your sign-in/],
    [{ status: "invalid" }, null, /session has expired/],
  ]) {
    let requests = 0, checks = 0;
    await withCollaborationApi(async () => {
      requests++;
      return new Response('{"message":"Unauthorized"}', { status: 401, headers: { "X-Amzn-ErrorType": "UnauthorizedException" } });
    }, async (api, eventApi) => {
      await assert.rejects(api.listEventMembers(first.event_id, identity.user.userId), error =>
        message.test(error.message) && (expectedStatus === null ? error instanceof eventApi.EventSessionError
          : error instanceof api.EventMembersError && error.status === expectedStatus));
    }, { inspectAuthSession: async () => { checks++; return session; } });
    assert.equal(requests, 1);
    assert.equal(checks, 1);
  }
});

test("an old 401 cannot expire the session after the roster request is aborted", async () => {
  const controller = new AbortController();
  await withCollaborationApi(async () => new Response(null, { status: 401 }), async api => {
    await assert.rejects(api.listEventMembers(first.event_id, identity.user.userId, controller.signal), { name: "AbortError" });
  }, { inspectAuthSession: async () => { controller.abort(); return { status: "invalid" }; } });
});

const inviteToken = Buffer.alloc(32, 11).toString("base64url");
const pendingInvite = {
  invitation_id: "9007199254740995", email: "planner@example.com", status: "PENDING",
  expires_at: "2026-11-23T10:00:00.000Z", created_at: "2026-11-21T10:00:00.000Z",
};
const createdInvite = { ...pendingInvite, acceptance_url: `https://organizer.example/accept-invitation#token=${inviteToken}` };

test("collaboration API uses the owner invitation, member removal and acceptance contracts", async () => {
  const paths = [];
  const user = identity.user.userId;
  const { event_id: event } = first;
  await withCollaborationApi(async (url, options) => {
    assert.equal(options.headers.Authorization, "Bearer access-token-a");
    paths.push([options.method ?? "GET", url, options.body ? JSON.parse(options.body) : null]);
    if (options.method === "DELETE") return new Response(null, { status: 204 });
    if (url.endsWith("/accept")) return Response.json({ event_id: event, member_id: coPlanner.member_id, role: "CO_PLANNER" });
    if (options.method === "POST") {
      assert.equal(options.headers["Content-Type"], "application/json");
      return Response.json(createdInvite, { status: 201 });
    }
    return Response.json([{ ...createdInvite, token_hash: "private" }]);
  }, async api => {
    assert.deepEqual(await api.listPendingInvitations(event, user), [pendingInvite]);
    assert.deepEqual(await api.createInvitation(event, user, ` ${pendingInvite.email} `), createdInvite);
    await api.revokeInvitation(event, pendingInvite.invitation_id, user);
    await api.removeEventMember(event, coPlanner.member_id, user);
    assert.deepEqual(await api.acceptInvitation(inviteToken), { userId: user, event_id: event, member_id: coPlanner.member_id, role: "CO_PLANNER" });
  });
  assert.deepEqual(paths, [
    ["GET", `/api/events/${event}/invitations`, null],
    ["POST", `/api/events/${event}/invitations`, { email: pendingInvite.email }],
    ["DELETE", `/api/events/${event}/invitations/${pendingInvite.invitation_id}`, null],
    ["DELETE", `/api/events/${event}/members/${coPlanner.member_id}`, null],
    ["POST", "/api/event-invitations/accept", { token: inviteToken }],
  ]);
});

test("creation reads both new invitation and email retry responses with the existing copyable link", async () => {
  for (const [status, email_status] of [[201, "retryable"], [200, "queued"]]) {
    const invitation = { ...createdInvite, email_status };
    await withCollaborationApi(async () => Response.json(invitation, { status }), async api => {
      assert.deepEqual(await api.createInvitation(first.event_id, identity.user.userId, pendingInvite.email), invitation);
    });
  }
});

test("invitation links can be copied from literal HTTP loopback origins", async () => {
  for (const origin of ["http://localhost", "http://localhost:5173", "http://127.0.0.1", "http://127.0.0.1:5173"]) {
    const invitation = { ...createdInvite, acceptance_url: `${origin}/accept-invitation#token=${inviteToken}` };
    await withCollaborationApi(async () => Response.json(invitation, { status: 201 }), async api => {
      assert.deepEqual(await api.createInvitation(first.event_id, identity.user.userId, pendingInvite.email), invitation);
    });
  }
});

test("collaboration API maps safe action errors and rejects unsafe links and malformed tokens", async () => {
  for (const [status, message] of [[400, /valid email/], [401, /session is still active/], [403, /event owner/], [409, /already exists/]]) {
    await withCollaborationApi(async () => new Response("private", { status }), async api => {
      await assert.rejects(api.createInvitation(first.event_id, identity.user.userId, pendingInvite.email), message);
    });
  }
  for (const [status, message] of [[403, /verified email/], [404, /not be found/], [409, /already accepted/], [410, /expired or been revoked/], [503, /temporarily unavailable/]]) {
    await withCollaborationApi(async () => new Response("private", { status }), async api => {
      await assert.rejects(api.acceptInvitation(inviteToken), message);
    });
  }
  await withCollaborationApi(async () => { throw new Error("private network detail"); }, async api => {
    await assert.rejects(api.createInvitation(first.event_id, identity.user.userId, pendingInvite.email), /Unable to create/);
  });
  await withCollaborationApi(async () => assert.fail("Malformed tokens must not be sent"), async api => {
    await assert.rejects(api.acceptInvitation("malformed"), /invalid/);
  });
  for (const acceptance_url of ["javascript:alert(1)", "http://organizer.example/accept-invitation#token=" + inviteToken,
    "https://organizer.example/accept-invitation?token=" + inviteToken,
    ...["localhost.evil.example", "user@localhost", "127.1", "2130706433", "%6cocalhost"].map(host =>
      `http://${host}/accept-invitation#token=${inviteToken}`),
  ]) {
    await withCollaborationApi(async () => Response.json({ ...createdInvite, acceptance_url }, { status: 201 }), async api => {
      await assert.rejects(api.createInvitation(first.event_id, identity.user.userId, pendingInvite.email), { status: 502 });
    });
  }
});

async function withRosterPage(run) {
  const states = [], refs = [], effects = [], scheduled = [], requests = [];
  let stateIndex, refIndex, effectIndex;
  let selectedEvent = first, userId = identity.user.userId;
  let expired = 0, refreshed = 0;
  const isCurrentEvent = (user, eventId) => userId === user && selectedEvent?.event_id === eventId;
  class EventSessionError extends Error {}
  class EventMembersError extends Error {
    constructor(status, message) { super(message); this.status = status; }
  }
  const pageComponents = loadModule("../src/components/page.tsx", {
    "react/jsx-runtime": jsxRuntime, "../routes/navigation": navigation, "./ui": ui,
  });
  const { CoPlanners } = loadModule("../src/features/collaboration/CoPlanners.tsx", {
    "react/jsx-runtime": jsxRuntime,
    react: {
      useState: initial => {
        const index = stateIndex++;
        if (!(index in states)) states[index] = initial;
        return [states[index], value => { states[index] = typeof value === "function" ? value(states[index]) : value; }];
      },
      useRef: initial => { const index = refIndex++; return refs[index] ??= { current: initial }; },
      useEffect: (callback, deps) => {
        const index = effectIndex++;
        if (!effects[index] || deps.some((dep, i) => dep !== effects[index].deps[i])) scheduled.push(() => {
          effects[index]?.cleanup?.();
          effects[index] = { deps, cleanup: callback() };
        });
      },
    },
    "../../components/page": pageComponents, "../../components/ui": ui,
    "../../utils/dateFormat": loadModule("../src/utils/dateFormat.ts", {}),
    "../events/eventPresentation": presentation,
    "../events/EventsContext": { useEvents: () => ({
      selectedEvent, userId, status: "ready", isCurrentEvent,
      expireSession: () => { expired++; }, refresh: () => { refreshed++; },
    }) },
    "../events/services/eventApi": { EventSessionError },
    "./OwnerCoPlanners": { OwnerCoPlanners: ({ renderRoster }) => React.createElement(React.Fragment, null,
      React.createElement(pageComponents.PageHeader, { page: "coplanners" }), renderRoster(() => {}),
      "Pending invitations") },
    "./collaborationApi": {
      EventMembersError,
      listEventMembers: (id, user, signal) => new Promise((resolve, reject) => requests.push({ id, user, signal, resolve, reject })),
    },
  });
  const render = () => {
    stateIndex = refIndex = effectIndex = 0;
    const tree = CoPlanners();
    for (const effect of scheduled.splice(0)) effect();
    return tree;
  };
  try {
    await run({
      render, html: () => renderToStaticMarkup(render()), requests, EventSessionError, EventMembersError,
      select: (event, user = userId) => { selectedEvent = event; userId = user; },
      settle: () => new Promise(resolve => setImmediate(resolve)),
      expired: () => expired, refreshed: () => refreshed,
    });
  } finally { effects.forEach(effect => effect.cleanup?.()); }
}

test("both roles see the live Planning Team with display names and no visible member IDs", async () => {
  assert.equal(navigation.navGroups.find(group => group.label === "More").items.find(item => item.id === "coplanners").label, "Co-planners");
  assert.equal(navigation.pagePath("coplanners"), "/app/coplanners");
  await withRosterPage(async ({ html, requests, select, settle }) => {
    assert.match(html(), /Loading event members/);
    requests[0].resolve([{ ...member, displayName: "Wynn Le" }, coPlanner]);
    await settle();
    assert.match(html(), /Manage the people helping plan your event\./);
    assert.match(html(), /<b>Wynn Le<\/b><p>Owner · You · Joined/);
    assert.match(html(), /<b>Maya Bennett<\/b><p>Co-planner · Joined/);
    assert.doesNotMatch(html(), /Member #/);
    assert.match(html(), /Pending invitations/);
    select(second);
    const loading = html();
    assert.match(loading, /Loading event members/);
    assert.doesNotMatch(loading, /Member #2/);
    assert.equal(requests[0].signal.aborted, true);
    assert.equal(requests[1].id, second.event_id);
    requests[1].resolve([{ ...member, is_self: false, displayName: "Wynn Le" }, { ...coPlanner, is_self: true, displayName: undefined }]);
    await settle();
    const roster = html();
    assert.match(roster, /<b>Co-planner<\/b><p>Co-planner · Joined.*Nov 21, 2026/);
    assert.match(roster, /<b>Wynn Le<\/b><p>Owner · Joined/);
    assert.doesNotMatch(roster, /Member #|Maya Bennett|Eli Carter|Jessica Wu|example\.com|Full access|Guest manager|Pending invitations|Invite co-planner|Revoke|Remove/);
  });
});

test("Planning Team displays Owner when the owner name is missing", async () => {
  await withRosterPage(async ({ html, requests, settle }) => {
    html();
    requests[0].resolve([member]);
    await settle();
    assert.match(html(), /<b>Owner<\/b><p>Owner · You · Joined/);
  });
});

test("roster supports retry, empty and denied states, and the shared expired-session flow", async () => {
  await withRosterPage(async ({ html, render, requests, select, settle, EventMembersError, EventSessionError, expired, refreshed }) => {
    select(null);
    assert.match(html(), /Select an event/);
    assert.equal(requests.length, 0);
    select(first);
    html();
    requests[0].reject(new Error("private error"));
    await settle();
    assert.match(html(), /Unable to load event members/);
    assert.match(html(), /Try again/);
    render().props.children[1].props.onRetry();
    assert.match(html(), /Loading event members/);
    requests[1].resolve([]);
    await settle();
    assert.match(html(), /No members yet/);
    select(second);
    html();
    requests[2].reject(new EventMembersError(403, "You no longer have access to this event."));
    await settle();
    assert.match(html(), /Event access unavailable/);
    assert.doesNotMatch(html(), /Try again/);
    render().props.children[1].props.children.props.action.props.onClick();
    assert.equal(refreshed(), 1);
    select(first);
    html();
    requests[3].reject(new EventSessionError("Please sign in again."));
    await settle();
    assert.equal(expired(), 1);
  });
});

test("roster ignores an old response after switching events or accounts", async () => {
  await withRosterPage(async ({ html, requests, select, settle, EventSessionError, expired }) => {
    html();
    select(second);
    html();
    requests[1].resolve([{ ...coPlanner, is_self: true }]);
    await settle();
    requests[0].resolve([member]);
    await settle();
    assert.match(html(), /Co-planner/);
    assert.doesNotMatch(html(), /Owner/);
    select(first);
    html();
    select(first, "user-b");
    assert.match(html(), /Loading event members/);
    assert.equal(requests[3].user, "user-b");
    requests[2].reject(new EventSessionError());
    await settle();
    assert.equal(expired(), 0);
    assert.match(html(), /Loading event members/);
  });
});

test("a route-specific 401 shows a retry action without calling the workspace sign-out flow", async () => {
  await withRosterPage(async ({ html, render, requests, settle, EventMembersError, expired }) => {
    html();
    requests[0].reject(new EventMembersError(401, "The Co-planners API rejected this request. Your session is still active. Please try again."));
    await settle();
    assert.match(html(), /session is still active/);
    assert.match(html(), /Try again/);
    assert.equal(expired(), 0);
    render().props.children[1].props.onRetry();
    html();
    requests[1].resolve([member]);
    await settle();
    assert.match(html(), /Planning team/);
    assert.equal(expired(), 0);
  });
});

function mountHooks() {
  const states = [], refs = [], callbacks = [], effects = [], scheduled = [];
  let stateIndex, refIndex, callbackIndex, effectIndex;
  return {
    react: {
      useState: initial => {
        const i = stateIndex++;
        if (!(i in states)) states[i] = typeof initial === "function" ? initial() : initial;
        return [states[i], value => { states[i] = typeof value === "function" ? value(states[i]) : value; }];
      },
      useRef: initial => { const i = refIndex++; return refs[i] ??= { current: initial }; },
      useCallback: (callback, deps) => {
        const i = callbackIndex++;
        if (!callbacks[i] || deps.some((dep, index) => dep !== callbacks[i].deps[index])) callbacks[i] = { callback, deps };
        return callbacks[i].callback;
      },
      useId: () => "invitation-form",
      useEffect: (callback, deps) => {
        const i = effectIndex++;
        if (!effects[i] || deps.some((dep, index) => dep !== effects[i].deps[index])) scheduled.push(() => {
          effects[i]?.cleanup?.();
          effects[i] = { deps, cleanup: callback() };
        });
      },
    },
    render: component => {
      stateIndex = refIndex = callbackIndex = effectIndex = 0;
      const result = component();
      for (const effect of scheduled.splice(0)) effect();
      return result;
    },
    unmount: () => effects.forEach(effect => effect.cleanup?.()),
  };
}

function elementWith(tree, predicate) {
  if (!React.isValidElement(tree)) return undefined;
  if (predicate(tree)) return tree;
  for (const child of React.Children.toArray(tree.props.children)) {
    const match = elementWith(child, predicate);
    if (match) return match;
  }
}

const settleCollaboration = () => new Promise(resolve => setImmediate(resolve));

test("the App routes index, trailing-slash, and unknown paths while preserving session behavior", async () => {
  const hooks = mountHooks();
  const originalWindow = globalThis.window;
  const redirects = [];
  let signOuts = 0, listen, focus;
  let session = { status: "active", userId: "user-a" };
  const Route = () => null;
  const Navigate = () => null;
  const navigate = (...args) => redirects.push(args);
  globalThis.window = {
    addEventListener: (_name, callback) => { focus = callback; }, removeEventListener() {},
    setInterval: () => 1, clearInterval() {}, clearTimeout() {},
  };
  try {
    const { default: App } = loadModule("../src/App.tsx", {
      react: { ...hooks.react, lazy: () => () => null }, "react/jsx-runtime": jsxRuntime,
      "aws-amplify/utils": { Hub: { listen: (_channel, callback) => { listen = callback; return () => {}; } } },
      "./features/auth/services/authService": {
        inspectAuthSession: async () => session,
        isInvalidAuthSession: error => error?.name === "NotAuthorizedException",
        signOut: async () => { signOuts++; },
      },
      "react-router-dom": { Route, Navigate, Routes: () => null, matchPath: router.matchPath, useNavigate: () => navigate, useLocation: () => ({ pathname: "/app/coplanners" }) },
      "./features/events/components/CreateEventModal": {}, "./components/layout": {}, "./components/page": {},
      "./features/auth/PublicPage": {}, "./features/events/EventsContext": {}, "./features/events/EventWorkspace": {},
      "./features/collaboration/AcceptInvitation": { invitationAcceptancePath: "/accept-invitation" },
      "./routes/navigation": navigation,
    });
    const appRoute = () => elementWith(hooks.render(App), node => node.type === Route && node.props.path === "/app");
    const workspace = () => appRoute().props.element;
    hooks.render(App);
    await settleCollaboration();
    const [index, ...pages] = React.Children.toArray(appRoute().props.children);
    assert.equal(index.props.index, true);
    assert.deepEqual(index.props.element.props, { to: "dashboard", replace: true });
    const routes = [{ path: "/app", children: React.Children.toArray(appRoute().props.children).map(({ props }) => props) }];
    const match = pathname => router.matchRoutes(routes, pathname).at(-1).route.element;
    assert.equal(match("/app").type, Navigate);
    assert.equal(match("/app/").type, Navigate);
    assert.equal(match("/app/tasks/").props.page, "tasks");
    assert.equal(match("/APP/TASKS").props.page, "tasks");
    assert.equal(match("/app/unknown").props.to, "/app/dashboard");
    assert.equal(match("/app/tasks/unknown").props.to, "/app/dashboard");
    assert.equal(pages.filter(route => route.props.path === "*").length, 1);
    await workspace().props.onSessionExpired();
    assert.equal(signOuts, 0);
    assert.deepEqual(redirects, []);
    session = { status: "unavailable" };
    listen({ payload: { event: "tokenRefresh_failure", data: { error: { name: "NetworkError" } } } });
    focus();
    await settleCollaboration();
    assert.notEqual(workspace().type, Navigate);
    await workspace().props.onSessionExpired();
    assert.equal(signOuts, 0);
    session = { status: "invalid" };
    await workspace().props.onSessionExpired();
    assert.equal(signOuts, 1);
    assert.deepEqual(redirects, [["/login", { replace: true, state: { returnTo: "/app/coplanners" } }]]);
    assert.equal(workspace().type, Navigate);
  } finally {
    hooks.unmount();
    globalThis.window = originalWindow;
  }
});

function ownerPage() {
  const hooks = mountHooks();
  const requests = [];
  let current = true, rosterChanges = 0, expirations = 0;
  class EventSessionError extends Error {}
  class EventMembersError extends Error {
    constructor(status, message) { super(message); this.status = status; }
  }
  const defer = operation => (...args) => new Promise((resolve, reject) => requests.push({ operation, args, resolve, reject }));
  const Modal = ({ title, children, footer }) => React.createElement("section", { "aria-label": title }, children, footer);
  const Field = ({ value, error, readOnly }) => React.createElement("label", null, React.createElement("input", { value, readOnly: true }), error);
  const ownerUi = { ...ui, Modal, Field };
  const pageComponents = loadModule("../src/components/page.tsx", {
    "react/jsx-runtime": jsxRuntime, "../routes/navigation": navigation, "./ui": ownerUi,
  });
  const { OwnerCoPlanners } = loadModule("../src/features/collaboration/OwnerCoPlanners.tsx", {
    react: hooks.react, "react/jsx-runtime": jsxRuntime,
    "../../components/page": pageComponents, "../../components/ui": ownerUi,
    "../events/services/eventApi": { EventSessionError },
    "./collaborationApi": {
      EventMembersError, listPendingInvitations: defer("list"), createInvitation: defer("create"),
      revokeInvitation: defer("revoke"), removeEventMember: defer("remove"),
    },
  });
  const props = {
    eventId: first.event_id, userId: identity.user.userId, isCurrentEvent: () => current,
    onSessionExpired: () => { expirations++; }, onRosterChange: () => { rosterChanges++; },
    renderRoster: remove => React.createElement(ui.Button, { onClick: () => remove(coPlanner) }, "Remove"),
  };
  const render = () => hooks.render(() => OwnerCoPlanners(props));
  return {
    render, requests, EventMembersError, EventSessionError,
    modal: () => elementWith(render(), node => node.type === Modal),
    field: () => elementWith(render(), node => node.type === Field),
    html: () => renderToStaticMarkup(render()),
    unmount: () => { current = false; hooks.unmount(); },
    rosterChanges: () => rosterChanges, expirations: () => expirations,
  };
}

test("owner invitation form validates, blocks duplicate submissions, preserves conflicts and clears the copied link on close", async () => {
  const f = ownerPage();
  const oldClipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");
  const copied = [];
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async value => copied.push(value) } });
  try {
    assert.match(f.html(), /Loading invitations/);
    f.requests[0].resolve([]);
    await settleCollaboration();
    assert.match(f.html(), /No pending invitations/);
    f.render().props.children[0].props.action.props.onClick();
    const submit = () => elementWith(f.modal(), node => node.type === "form").props.onSubmit({ preventDefault() {} });
    submit();
    assert.match(f.html(), /Enter a valid email address/);
    assert.equal(f.requests.length, 1);
    f.field().props.onChange({ target: { value: pendingInvite.email } });
    submit(); submit();
    assert.equal(f.requests.length, 2);
    assert.match(f.html(), /Creating/);
    f.requests[1].reject(new f.EventMembersError(409, "A pending invitation already exists for this email."));
    await settleCollaboration();
    assert.match(f.html(), /already exists/);
    assert.equal(f.field().props.value, pendingInvite.email);
    submit();
    f.requests[2].resolve(createdInvite);
    await settleCollaboration();
    assert.equal(f.field().props.value, createdInvite.acceptance_url);
    assert.ok(f.requests.some((request, index) => index > 2 && request.operation === "list"));
    assert.match(f.html(), /Copy Link/);
    assert.match(f.html(), /expires/);
    assert.doesNotMatch(f.html(), /email was sent/);
    elementWith(f.modal(), node => node.props.children === "Copy Link").props.onClick();
    await settleCollaboration();
    assert.deepEqual(copied, [createdInvite.acceptance_url]);
    f.modal().props.onClose();
    assert.doesNotMatch(f.html(), new RegExp(inviteToken));
  } finally {
    f.unmount();
    if (oldClipboard) Object.defineProperty(navigator, "clipboard", oldClipboard);
    else delete navigator.clipboard;
  }
});

test("owner revoke and removal require confirmation and refresh their separate lists after 204", async () => {
  const f = ownerPage();
  try {
    f.render();
    f.requests[0].reject(new f.EventMembersError(503, "Temporarily unavailable."));
    await settleCollaboration();
    assert.match(f.html(), /Temporarily unavailable/);
    elementWith(f.render(), node => typeof node.props.onRetry === "function").props.onRetry();
    f.render();
    f.requests[1].resolve([pendingInvite]);
    await settleCollaboration();
    assert.match(f.html(), /Pending · Expires/);
    assert.doesNotMatch(f.html(), new RegExp(inviteToken));
    elementWith(f.render(), node => node.props.children === "Revoke").props.onClick();
    assert.match(f.html(), /will stop working/);
    assert.equal(f.requests.length, 2);
    const confirm = label => elementWith(f.modal().props.footer, node => node.props.children === label).props.onClick();
    confirm("Revoke Invitation");
    assert.deepEqual(f.requests[2].args.slice(0, 2), [first.event_id, pendingInvite.invitation_id]);
    f.requests[2].resolve();
    await settleCollaboration();
    assert.equal(f.modal(), undefined);
    assert.equal(f.requests[3].operation, "list");
    elementWith(f.render(), node => node.props.children === "Remove").props.onClick();
    assert.match(f.html(), /assigned tasks will become unassigned/);
    assert.match(f.html(), /<strong>Maya Bennett<\/strong>/);
    assert.doesNotMatch(f.html(), /Member #/);
    confirm("Remove Co-planner");
    assert.deepEqual(f.requests[4].args.slice(0, 2), [first.event_id, coPlanner.member_id]);
    f.requests[4].resolve();
    await settleCollaboration();
    assert.equal(f.modal(), undefined);
    assert.equal(f.rosterChanges(), 1);
  } finally { f.unmount(); }
});

test("retrying queue delivery keeps the original copyable link and reports the queue result", async () => {
  const f = ownerPage();
  try {
    f.render().props.children[0].props.action.props.onClick();
    f.field().props.onChange({ target: { value: pendingInvite.email } });
    elementWith(f.modal(), node => node.type === "form").props.onSubmit({ preventDefault() {} });
    f.requests[1].resolve({ ...createdInvite, email_status: "retryable" });
    await settleCollaboration();
    assert.match(f.html(), /Email could not be queued/);
    assert.equal(f.field().props.value, createdInvite.acceptance_url);
    elementWith(f.modal(), node => node.props.children === "Retry Email").props.onClick();
    const retry = f.requests.at(-1);
    assert.deepEqual(retry.args.slice(0, 3), [first.event_id, identity.user.userId, pendingInvite.email]);
    retry.resolve({ ...createdInvite, email_status: "queued" });
    await settleCollaboration();
    assert.match(f.html(), /Invitation email queued/);
    assert.equal(f.field().props.value, createdInvite.acceptance_url);
    assert.doesNotMatch(f.html(), /Retry Email/);
  } finally { f.unmount(); }
});

test("owner workflows abort pending reads and writes when leaving the selected event", async () => {
  const f = ownerPage();
  f.render().props.children[0].props.action.props.onClick();
  f.field().props.onChange({ target: { value: pendingInvite.email } });
  elementWith(f.modal(), node => node.type === "form").props.onSubmit({ preventDefault() {} });
  f.unmount();
  assert.ok(f.requests[0].args[2].aborted);
  assert.ok(f.requests[1].args[3].aborted);
  f.requests[1].resolve(createdInvite);
  await settleCollaboration();
  assert.equal(f.requests.length, 2);
});

test("acceptance strips the secret from browser history, retains it through sign-in, and selects the accepted event", async () => {
  const hooks = mountHooks();
  let activeHooks = hooks.react;
  const location = { pathname: "/accept-invitation", hash: "#token=" + inviteToken };
  const redirects = [], chosen = [], accepts = [];
  const PublicApp = () => null;
  const { AcceptInvitation, readInvitationFragment } = loadModule("../src/features/collaboration/AcceptInvitation.tsx", {
    react: {
      useEffect: (...args) => activeHooks.useEffect(...args),
      useRef: (...args) => activeHooks.useRef(...args),
      useState: (...args) => activeHooks.useState(...args),
    },
    "react/jsx-runtime": jsxRuntime,
    "react-router-dom": {
      useLocation: () => location, useNavigate: () => (to, options) => { redirects.push([to, options]); location.hash = ""; },
    },
    "../../components/page": page, "../../components/ui": ui, "../auth/PublicPage": { PublicApp },
    "../auth/hooks/useUserProfile": { useUserProfile: () => ({ profile: { displayName: "Current account" } }) },
    "../events/EventsContext": { rememberSelectedEvent: (...args) => chosen.push(args) },
    "../events/services/eventApi": { EventSessionError: class extends Error {} },
    "./collaborationApi": {
      isInvitationToken: value => value === inviteToken, EventMembersError: class extends Error {},
      acceptInvitation: (token, signal) => new Promise(resolve => accepts.push({ token, signal, resolve })),
    },
  });
  const render = (authenticated, checkingSession) => hooks.render(() =>
    AcceptInvitation({ authenticated, checkingSession, onAuthenticated() {}, onSwitchAccount() {} }));
  assert.equal(readInvitationFragment("#token=" + inviteToken + "&extra=x"), null);
  assert.equal(readInvitationFragment("#token=bad"), null);
  render(false, true);
  assert.deepEqual(redirects, [[{ pathname: "/accept-invitation", hash: "" }, { replace: true }]]);
  let signIn = render(false, false);
  assert.equal(signIn.type, PublicApp);
  assert.equal(signIn.props.page, "login");
  signIn.props.setPage("signup");
  signIn = render(false, false);
  assert.equal(signIn.props.page, "signup");
  const signedIn = render(true, false);
  assert.equal(signedIn.props.token, inviteToken);
  assert.ok(!signedIn.key.includes(inviteToken));
  const innerHooks = mountHooks();
  activeHooks = innerHooks.react;
  const pageTree = innerHooks.render(() => signedIn.type(signedIn.props));
  assert.equal(accepts.length, 0);
  const action = elementWith(pageTree, node => node.props.children === "Accept Invitation");
  action.props.onClick();
  action.props.onClick();
  assert.equal(accepts.length, 1);
  assert.equal(accepts[0].token, inviteToken);
  accepts[0].resolve({ userId: identity.user.userId, event_id: first.event_id });
  await settleCollaboration();
  assert.deepEqual(chosen, [[identity.user.userId, first.event_id]]);
  assert.deepEqual(redirects[1], ["/app/dashboard", { replace: true }]);
  assert.ok(!JSON.stringify([redirects, chosen]).includes(inviteToken));
  innerHooks.unmount();
});

for (const pathname of ["/accept-invitation", "/accept-invitation/", "/ACCEPT-INVITATION"]) {
  test(`invitation account switching preserves the pending token on ${pathname}`, async t => {
    const appHooks = mountHooks();
    let invitationHooks, signedInHooks, renderedSignedInHooks, onAuth, finishSignOut;
    let account = identity;
    const invitedAccount = {
      user: { userId: "invited-user" },
      session: { tokens: { accessToken: { toString: () => "invited-access-token" } } },
    };
    let location = { pathname, hash: "#token=" + inviteToken };
    const navigationEntries = [], requests = [];
    const stored = new Map();
    const logs = ["log", "info", "warn", "error", "debug"].map(method =>
      t.mock.method(console, method, () => {}));
    const writeStorage = t.mock.fn((key, value) => stored.set(String(key), String(value)));
    const storage = {
      getItem: key => stored.get(key) ?? null,
      setItem: writeStorage,
      removeItem: key => stored.delete(key),
    };
    const previousWindow = globalThis.window;
    globalThis.window = {
      addEventListener() {}, removeEventListener() {}, setInterval: () => 1, clearInterval() {}, clearTimeout() {},
      sessionStorage: storage, localStorage: storage,
    };
    const navigate = (destination, options) => {
      navigationEntries.push([destination, options]);
      location = typeof destination === "string" ? { pathname: destination, hash: "" } : destination;
    };
    const Route = () => null;
    const PublicApp = () => null;
    const routing = { ...router, Route, useLocation: () => location, useNavigate: () => navigate };
    const auth = {
      inspectAuthSession: async () => account ? { status: "active", userId: account.user.userId } : { status: "invalid" },
      requireAuthSession: async () => account,
      getCurrentUser: async () => account.user,
      signOut: () => new Promise(resolve => { finishSignOut = resolve; }),
    };
    const fetchAcceptance = async (url, options) => {
      requests.push({ url, method: options.method, bearer: options.headers.Authorization, body: JSON.parse(options.body) });
      if (options.headers.Authorization !== "Bearer invited-access-token") return new Response(null, { status: 403 });
      return Response.json({ event_id: first.event_id, member_id: coPlanner.member_id, role: "CO_PLANNER" });
    };

    try {
      await withCollaborationApi(fetchAcceptance, async (collaborationApi, eventApi) => {
        const eventsContext = loadModule("../src/features/events/EventsContext.tsx", {
          react: React, "react/jsx-runtime": jsxRuntime, "aws-amplify/utils": {},
          "./services/eventApi": eventApi, "../auth/services/authService": auth,
          "./components/EditEventModal": {}, "./hooks/useEventDetails": {},
        });
        const invitation = loadModule("../src/features/collaboration/AcceptInvitation.tsx", {
          react: {
            useState: (...args) => (signedInHooks ?? invitationHooks).react.useState(...args),
            useRef: (...args) => signedInHooks.react.useRef(...args),
            useEffect: (...args) => (signedInHooks ?? invitationHooks).react.useEffect(...args),
          },
          "react/jsx-runtime": jsxRuntime, "react-router-dom": routing,
          "../../components/page": page, "../../components/ui": ui, "../auth/PublicPage": { PublicApp },
          "../auth/hooks/useUserProfile": { useUserProfile: () => ({ profile: { displayName: account.user.userId } }) },
          "../events/EventsContext": eventsContext, "../events/services/eventApi": eventApi,
          "./collaborationApi": collaborationApi,
        });
        const { default: App } = loadModule("../src/App.tsx", {
          react: { ...appHooks.react, lazy: () => () => null }, "react/jsx-runtime": jsxRuntime,
          "aws-amplify/utils": { Hub: { listen: (_channel, callback) => { onAuth = callback; return () => {}; } } },
          "react-router-dom": routing, "./features/auth/services/authService": auth,
          "./features/events/components/CreateEventModal": {}, "./components/layout": {}, "./components/page": page,
          "./features/auth/PublicPage": { PublicApp }, "./features/events/EventsContext": eventsContext,
          "./features/events/EventWorkspace": {}, "./features/collaboration/AcceptInvitation": invitation,
          "./routes/navigation": navigation,
        });
        const render = () => {
          const tree = appHooks.render(App);
          const route = elementWith(tree, node => node.type === Route
            && node.props.path === invitation.invitationAcceptancePath
            && router.matchPath(node.props.path, location.pathname));
          if (!route) {
            renderedSignedInHooks?.unmount();
            renderedSignedInHooks = undefined;
            invitationHooks?.unmount();
            invitationHooks = undefined;
            return tree;
          }
          invitationHooks ??= mountHooks();
          const screen = invitationHooks.render(() => invitation.AcceptInvitation(route.props.element.props));
          if (screen.type.name !== "AcceptAsSignedInUser") {
            renderedSignedInHooks?.unmount();
            renderedSignedInHooks = undefined;
            return screen;
          }
          renderedSignedInHooks ??= mountHooks();
          signedInHooks = renderedSignedInHooks;
          try {
            return signedInHooks.render(() => screen.type(screen.props));
          } finally {
            signedInHooks = undefined;
          }
        };
        const button = (tree, label) => elementWith(tree, node => node.type === ui.Button && node.props.children === label);
        const unavailable = tree => elementWith(tree, node => node.type === "h1" && node.props.children === "Invitation link unavailable");
        render();
        await settleCollaboration();
        assert.ok(button(render(), "Switch account"));
        assert.deepEqual(navigationEntries, [[{ pathname, hash: "" }, { replace: true }]]);
        assert.deepEqual(requests, []);

        navigate("/");
        render();
        navigate(pathname);
        assert.ok(unavailable(render()), "leaving the route discards the pending invitation");
        location = { pathname, hash: "#token=" + inviteToken };
        render();
        button(render(), "Accept Invitation").props.onClick();
        await settleCollaboration();
        const denied = render();
        assert.match(elementWith(denied, node => node.props.role === "alert").props.children, /verified email/);
        assert.equal(button(denied, "Accept Invitation").props.disabled, true);
        assert.equal(requests.length, 1);
        assert.equal(requests[0].bearer, "Bearer access-token-a");
        assert.deepEqual([...stored], []);

        button(denied, "Switch account").props.onClick();
        assert.equal(render().props.label, "Checking your session...");
        account = null;
        onAuth({ payload: { event: "signedOut" } });
        assert.equal(render().props.label, "Checking your session...");
        finishSignOut();
        await settleCollaboration();
        const login = render();
        assert.equal(login.type, PublicApp);
        assert.equal(login.props.page, "login");
        assert.deepEqual(location, { pathname, hash: "" });

        account = invitedAccount;
        onAuth({ payload: { event: "signedIn" } });
        login.props.enterApp();
        await settleCollaboration();
        const confirmation = button(render(), "Accept Invitation");
        assert.equal(confirmation.props.disabled, false);
        assert.equal(requests.length, 1, "sign-out and sign-in must not accept the invitation");
        confirmation.props.onClick();
        confirmation.props.onClick();
        await settleCollaboration();
        assert.equal(requests.length, 2);
        assert.deepEqual(requests[1], {
          url: "/api/event-invitations/accept", method: "POST",
          bearer: "Bearer invited-access-token", body: { token: inviteToken },
        });
        assert.deepEqual([...stored], [["eventwise:selected-event:invited-user", first.event_id]]);
        assert.deepEqual(writeStorage.mock.calls.map(call => call.arguments), [...stored]);
        assert.deepEqual(navigationEntries.at(-1), ["/app/dashboard", { replace: true }]);
        assert.ok(!JSON.stringify([navigationEntries, [...stored], logs.flatMap(log => log.mock.calls.map(call => call.arguments))]).includes(inviteToken));
      }, auth);
    } finally {
      renderedSignedInHooks?.unmount();
      invitationHooks?.unmount();
      appHooks.unmount();
      globalThis.window = previousWindow;
    }
  });
}

test("the existing switcher and profile show the selected event's name and actual role", () => {
  let state = { events: [first, second], selectedEvent: second, eventDetails: second, detailsStatus: "ready", status: "ready", selectEvent: () => {} };
  const layout = loadModule("../src/components/layout.tsx", {
    react: React, "react/jsx-runtime": jsxRuntime,
    "react-router-dom": router,
    "../routes/navigation": navigation, "./ui": ui,
    "../features/auth/hooks/useUserProfile": { useUserProfile: () => ({ profile: { displayName: "Signed-in user", initials: "SU" }, loading: false }) },
    "../features/alerts/useEventAlerts": { useEventAlerts: () => ({ unreadCount: 0 }) },
    "../features/events/EventsContext": { useEvents: () => state },
    "../features/events/eventPresentation": presentation,
  });
  // Use the actual JSX runtime so nested child arrays are rendered correctly.
  const renderSidebar = path => renderToStaticMarkup(React.createElement(router.MemoryRouter, { initialEntries: [path] },
    React.createElement(layout.Sidebar, { open: false, close: () => {} })));
  const sidebar = renderSidebar("/app/tasks/");
  assert.match(sidebar, /Second event/);
  assert.match(sidebar, /Co-planner/);
  assert.match(sidebar, /<select/);
  assert.doesNotMatch(sidebar, /Maya|68%/);
  assert.match(sidebar, /<a[^>]*aria-current="page"[^>]*href="\/app\/tasks"/);
  assert.equal((sidebar.match(/aria-current="page"/g) ?? []).length, 1);
  assert.doesNotMatch(renderSidebar("/app/tasks/unknown"), /aria-current="page"/);
  assert.doesNotMatch(sidebar, /Help center|> Settings/);
  const topbar = renderToStaticMarkup(React.createElement(layout.Topbar, { toggleMenu: () => {}, goAlerts: () => {}, exit: () => {} }));
  assert.match(topbar, /Signed-in user/);
  assert.match(topbar, /<span>SU<\/span>/);
  assert.match(topbar, /Co-planner/);
  assert.match(topbar, /aria-label="Alerts"/);
  assert.doesNotMatch(topbar, /<kbd|Search anything/);
  state = { ...state, events: [], selectedEvent: null, eventDetails: null, status: "empty" };
  const empty = renderSidebar("/app/dashboard");
  assert.match(empty, /No events/);
  assert.match(empty, /disabled/);
  assert.doesNotMatch(empty, /First event|Second event|Maya/);
});

test("profile disclosure offers sign-out and dismisses on Escape and outside pointer", () => {
  const hooks = mountHooks();
  const oldDocument = globalThis.document;
  const oldNode = globalThis.Node;
  class TestNode {}
  const handlers = new Map();
  const inside = new TestNode();
  let focuses = 0;
  let exits = 0;
  globalThis.Node = TestNode;
  globalThis.document = {
    addEventListener: (name, callback) => handlers.set(name, callback),
    removeEventListener: (name, callback) => {
      assert.equal(handlers.get(name), callback);
      handlers.delete(name);
    },
  };
  try {
    const { Topbar } = loadModule("../src/components/layout.tsx", {
      react: hooks.react, "react/jsx-runtime": jsxRuntime, "react-router-dom": router,
      "../routes/navigation": navigation, "./ui": ui,
      "../features/auth/hooks/useUserProfile": { useUserProfile: () => ({ profile: null, loading: false }) },
      "../features/alerts/useEventAlerts": { useEventAlerts: () => ({ unreadCount: 0 }) },
      "../features/events/EventsContext": { useEvents: () => ({}) },
      "../features/events/eventPresentation": presentation,
    });
    const render = () => hooks.render(() => Topbar({ exit: () => { exits++; } }));
    const trigger = tree => elementWith(tree, node => node.props.className === "profile");
    const menu = tree => elementWith(tree, node => node.props.className === "profile-menu");
    const initial = render();
    elementWith(initial, node => node.props.className === "profile-wrap").props.ref.current = {
      contains: target => target === inside,
    };
    trigger(initial).props.ref.current = { focus: () => { focuses++; } };
    assert.equal(trigger(initial).props["aria-expanded"], false);
    trigger(initial).props.onClick();
    let opened = render();
    assert.equal(trigger(opened).props["aria-expanded"], true);
    assert.equal(trigger(opened).props["aria-controls"], menu(opened).props.id);
    assert.equal(React.Children.only(menu(opened).props.children).props.children, "Sign out");
    handlers.get("pointerdown")({ target: inside });
    assert.ok(menu(render()));
    handlers.get("keydown")({ key: "Escape" });
    assert.equal(focuses, 1);
    const closed = render();
    assert.equal(trigger(closed).props["aria-expanded"], false);
    assert.equal(handlers.size, 0);
    trigger(closed).props.onClick();
    opened = render();
    elementWith(opened, node => node.props.children === "Sign out").props.onClick();
    assert.equal(exits, 1);
    handlers.get("pointerdown")({ target: new TestNode() });
    assert.equal(menu(render()), undefined);
    assert.equal(focuses, 1);
  } finally {
    hooks.unmount();
    globalThis.document = oldDocument;
    globalThis.Node = oldNode;
  }
});

test("landing keeps the Features anchor and sample illustration with one hero action", () => {
  let entered = 0;
  const { Landing } = loadModule("../src/features/auth/pages/Landing.tsx", {
    "react/jsx-runtime": jsxRuntime, "../../../components/layout": { Brand: () => null }, "../../../components/ui": ui,
  });
  const tree = Landing({ setPage() {}, enterApp: () => { entered++; } });
  const markup = renderToStaticMarkup(tree);
  assert.match(markup, /href="#features"/);
  assert.match(markup, /id="features"/);
  assert.match(markup, /Maya &amp; Eli/);
  assert.doesNotMatch(markup, /#templates|#how|Explore the demo|Start planning free/);
  const actions = elementWith(tree, node => node.props.className === "hero-actions");
  const [cta] = React.Children.toArray(actions.props.children);
  assert.equal(React.Children.count(actions.props.children), 1);
  assert.match(renderToStaticMarkup(cta), /Get started/);
  cta.props.onClick();
  assert.equal(entered, 1);
});

test("document drop rejects multiple files and still uploads one valid file", async () => {
  const hooks = mountHooks();
  const uploads = [];
  const { Documents } = loadModule("../src/features/documents/Documents.tsx", {
    react: hooks.react, "react/jsx-runtime": jsxRuntime,
    "../../components/page": page, "../../components/ui": ui,
    "../events/EventsContext": { useEvents: () => ({ selectedId: first.event_id }) },
    "./documentsApi": {
      fetchDocuments: async () => [],
      uploadDocument: async (...args) => { uploads.push(args); },
    },
  });
  const render = () => hooks.render(Documents);
  render();
  await settleCollaboration();
  const tree = render();
  const markup = renderToStaticMarkup(tree);
  assert.match(markup, /Drop a file here/);
  assert.match(markup, /Choose file</);
  const drop = elementWith(tree, node => node.props.className === "upload-zone").props.onDrop;
  const file = new File(["first"], "first.pdf", { type: "application/pdf" });
  const otherFile = new File(["second"], "second.pdf", { type: "application/pdf" });
  drop({ preventDefault() {}, dataTransfer: { files: [file, otherFile] } });
  assert.match(renderToStaticMarkup(render()), /Drop one file at a time/);
  assert.deepEqual(uploads, []);
  drop({ preventDefault() {}, dataTransfer: { files: [file] } });
  await settleCollaboration();
  assert.deepEqual(uploads, [[first.event_id, file]]);
  assert.match(renderToStaticMarkup(render()), /first.pdf uploaded successfully/);
  hooks.unmount();
});

test("event workspace renders loading, empty, retry, and unavailable states instead of mock feature data", () => {
  let state = { status: "loading", detailsStatus: "ready", error: "", refresh: () => {} };
  const api = loadModule("../src/features/events/EventWorkspace.tsx", {
    "react/jsx-runtime": jsxRuntime,
    "../../components/page": page, "../../components/ui": ui,
    "./EventsContext": { useEvents: () => state },
  });
  const render = (currentPage = "dashboard") => renderToStaticMarkup(React.createElement(api.EventWorkspace, { page: currentPage }, "LIVE CONTENT"));
  assert.match(render(), /Loading your events/);
  state = { ...state, status: "empty" };
  assert.match(render(), /No events yet/);
  assert.doesNotMatch(render(), /LIVE CONTENT/);
  state = { ...state, status: "error", error: "Unable to load events" };
  assert.match(render(), /Try again/);
  state = { ...state, status: "ready" };
  assert.match(render(), /LIVE CONTENT/);
  // Connected pages receive the workspace; unconnected sections still hide sample data.
  assert.match(render("guests"), /LIVE CONTENT/);
  assert.match(render("coplanners"), /LIVE CONTENT/);
  // Tasks (Feature 12) and Alerts (Feature 9) are connected.
  assert.match(render("tasks"), /LIVE CONTENT/);
  assert.match(render("alerts"), /LIVE CONTENT/);
  // The timeline is connected to the Timeline API (Feature 13).
  assert.match(render("timeline"), /LIVE CONTENT/);
  state = { ...state, status: "empty" };
  assert.match(render("coplanners"), /LIVE CONTENT/);
  state = { ...state, status: "ready" };
  assert.doesNotMatch(render("expenses"), /Preview: sample expenses/);
  assert.match(render("expenses"), /LIVE CONTENT/);
  assert.match(render("contracts"), /LIVE CONTENT/);
  // Vendors are live API data: no sample-data notice.
  assert.doesNotMatch(render("vendors"), /Preview: sample/);
  assert.match(render("vendors"), /LIVE CONTENT/);
});


test("route callback changes and rerenders do not refetch events or reset the chosen event", async () => {
  await withListHook(async ({ render, requests, settle }) => {
    requests[0].resolve({ userId: "user-a", events: [first, second] });
    await settle();
    render().selectEvent(second.event_id);
    for (let i = 0; i < 3; i++) assert.deepEqual(render().selectedEvent, second);
    assert.equal(requests.length, 1);
  });
});


test("create API posts only event fields with the access token and accepts the backend's role-free 201 response", async () => {
  const { role: _role, ...created } = first;
  const input = { name: "  New event  ", template_id: "2", event_date: "2028-02-29", venue: "Garden", total_budget: "123.45" };
  await withApi(async (url, options) => {
    assert.equal(url, "/api/events");
    assert.equal(options.method, "POST");
    assert.deepEqual(options.headers, { "Content-Type": "application/json", Authorization: "Bearer access-token-a" });
    assert.deepEqual(JSON.parse(options.body), { ...input, name: "New event" });
    return Response.json(created, { status: 201 });
  }, async (api) => {
    assert.deepEqual(await api.createEvent(input), { userId: "user-a", event: created });
    assert.deepEqual(api.validateCreateEvent({ name: "Only name" }), { name: "Only name", template_id: null, event_date: null, venue: null });
    assert.deepEqual(api.validateCreateEvent({ name: String.fromCodePoint(0x1f389).repeat(150), venue: "x".repeat(255), total_budget: "9999999999.99", template_id: "18446744073709551615" }).template_id, "18446744073709551615");
  });
});

test("invalid create fields and identity/ownership fields fail before authentication or fetch", async () => {
  const invalid = [null, [], {}, { name: " " }, { name: "x".repeat(151) },
    { name: "Event", template_id: "0" }, { name: "Event", template_id: "18446744073709551616" },
    { name: "Event", event_date: "2027-02-29" }, { name: "Event", event_date: "2028-04-31" },
    { name: "Event", event_date: "0999-01-01" }, { name: "Event", event_date: "2028-01-01T00:00:00Z" },
    { name: "Event", venue: "x".repeat(256) }, { name: "Event", venue: 1 },
    { name: "Event", total_budget: "-1" }, { name: "Event", total_budget: "0.001" },
    { name: "Event", total_budget: "10000000000" }, { name: "Event", total_budget: null },
    { name: "Event", cognito_sub: "someone" }, { name: "Event", role: "OWNER" }, { name: "Event", event_id: "2" }];
  await withApi(async () => { assert.fail("fetch must not run"); }, async (api) => {
    for (const body of invalid) await assert.rejects(api.createEvent(body), api.EventValidationError);
  }, { requireAuthSession: async () => { assert.fail("Authentication should follow validation"); } });
});

test("create errors are safe and useful, and expired sessions cannot create events", async () => {
  for (const status of [400, 500]) {
    await withApi(async () => Response.json({ error: "private SQL details" }, { status }), async (api) => {
      await assert.rejects(api.createEvent({ name: "Event" }), (error) => error instanceof api.EventCreateError && !error.message.includes("private"));
    });
  }
  await withApi(async () => Response.json({ error: "template_id does not exist" }, { status: 400 }), async (api) => {
    await assert.rejects(api.createEvent({ name: "Event", template_id: "4" }), /template does not exist/);
  });
  await withApi(async () => new Response("", { status: 401 }), async (api) => {
    await assert.rejects(api.createEvent({ name: "Event" }), api.EventSessionError);
  });
  await withApi(async () => { assert.fail("fetch must not run"); }, async (api) => {
    await assert.rejects(api.createEvent({ name: "Event" }), api.EventSessionError);
  }, { requireAuthSession: async () => { throw new Error("Expired"); } });
});

test("a new event is selected from the refreshed list, including from an initially empty account", async () => {
  await withListHook(async ({ render, requests, settle }) => {
    requests[0].resolve({ userId: "user-a", events: [] });
    await settle();
    const refresh = render().refresh({ userId: "user-a", id: second.event_id });
    requests[1].resolve({ userId: "user-a", events: [first, second] });
    assert.equal(await refresh, true);
    assert.deepEqual(render().selectedEvent, second);
    const failedRefresh = render().refresh({ userId: "user-a", id: "missing" });
    requests[2].resolve({ userId: "user-a", events: [first] });
    assert.equal(await failedRefresh, false);
  });
});

async function withCreateHook(run) {
  const states = [];
  const refs = [];
  let stateIndex = 0;
  let refIndex = 0;
  const effects = [];
  let effectIndex = 0;
  const scheduled = [];
  const requests = [];
  let auth;
  let completed = 0;
  let closed = 0;
  let expired = 0;
  let refreshCount = 0;
  let refreshSuccess = true;
  class EventCreateError extends Error {}
  class EventValidationError extends Error {}
  class EventSessionError extends Error {}
  const options = {
    onCreated: async (result) => { assert.equal(result.event.event_id, first.event_id); refreshCount++; return refreshSuccess; },
    onComplete: () => { completed++; }, onClose: () => { closed++; }, onSessionExpired: () => { expired++; },
  };
  const api = loadModule("../src/features/events/hooks/useCreateEvent.ts", {
    react: {
      useState: (initial) => {
        const index = stateIndex++;
        if (!(index in states)) states[index] = initial;
        return [states[index], (value) => { states[index] = value; }];
      },
      useRef: (initial) => { const index = refIndex++; refs[index] ??= { current: initial }; return refs[index]; },
      useEffect: (callback, deps) => {
        const index = effectIndex++;
        if (!effects[index] || deps.some((dep, i) => dep !== effects[index].deps[i])) scheduled.push(() => {
          effects[index]?.cleanup?.(); effects[index] = { deps, cleanup: callback() };
        });
      },
    },
    "aws-amplify/utils": { Hub: { listen: (_channel, listener) => { auth = listener; return () => {}; } } },
    "../services/eventApi": {
      EventCreateError, EventValidationError, EventSessionError,
      createEvent: (body, signal) => new Promise((resolve, reject) => requests.push({ body, signal, resolve, reject })),
    },
  });
  const render = () => {
    stateIndex = 0; refIndex = 0; effectIndex = 0;
    const result = api.useCreateEvent(options);
    while (scheduled.length) scheduled.shift()();
    return result;
  };
  const cleanup = () => { for (const effect of effects) effect?.cleanup?.(); };
  try {
    render();
    await run({ render, requests, cleanup, auth: (event) => auth({ payload: { event } }),
      counts: () => ({ completed, closed, expired, refreshCount }),
      setRefreshSuccess: (value) => { refreshSuccess = value; },
      EventValidationError, EventSessionError,
    });
  } finally { cleanup(); }
}

test("create submission blocks double-clicks and modal closing while pending", async () => {
  await withCreateHook(async ({ render, requests, counts }) => {
    const pending = render().submit({ name: "Event" });
    await render().submit({ name: "Event" });
    render().close();
    assert.equal(requests.length, 1);
    assert.equal(render().loading, true);
    assert.equal(counts().closed, 0);
    requests[0].resolve({ userId: "user-a", event: first });
    await pending;
    assert.equal(counts().completed, 1);
    assert.equal(counts().refreshCount, 1);
  });
});

test("a failed list refresh retries GET/select after creation and never repeats POST", async () => {
  await withCreateHook(async ({ render, requests, counts, setRefreshSuccess }) => {
    setRefreshSuccess(false);
    const pending = render().submit({ name: "Event" });
    requests[0].resolve({ userId: "user-a", event: first });
    await pending;
    assert.equal(render().created, true);
    assert.match(render().error, /event was created/);
    assert.equal(counts().completed, 0);
    setRefreshSuccess(true);
    await render().submit({ name: "Changed fields must not POST" });
    assert.equal(requests.length, 1);
    assert.equal(counts().refreshCount, 2);
    assert.equal(counts().completed, 1);
  });
});

test("create validation/errors stay in the modal and session failures notify the app", async () => {
  await withCreateHook(async ({ render, requests, counts, EventValidationError, EventSessionError }) => {
    let pending = render().submit({ name: "" });
    requests[0].reject(new EventValidationError("Event name is required"));
    await pending;
    assert.match(render().error, /name is required/);
    assert.equal(counts().refreshCount, 0);
    pending = render().submit({ name: "Event" });
    requests[1].reject(new Error("private connection details"));
    await pending;
    assert.doesNotMatch(render().error, /private/);
    pending = render().submit({ name: "Event" });
    requests[2].reject(new EventSessionError("Please sign in"));
    await pending;
    assert.equal(counts().expired, 1);
    assert.equal(counts().completed, 0);
  });
});

test("logout or account changes abort submission and ignore late creation results", async () => {
  await withCreateHook(async ({ render, requests, counts, auth }) => {
    const pending = render().submit({ name: "Event" });
    auth("signedOut");
    assert.equal(counts().closed, 1);
    assert.ok(requests[0].signal.aborted);
    requests[0].resolve({ userId: "old-user", event: first });
    await pending;
    assert.equal(counts().completed, 0);
    assert.equal(counts().refreshCount, 0);
  });
});


test("the reused create modal starts blank, uses a real submit form, and displays pending/retry states", () => {
  let submission = { loading: false, created: false, error: "", submit: () => {}, close: () => {} };
  const Field = loadModule("../src/components/ui/Field.tsx", { react: { useId: () => "test-field-message" }, "react/jsx-runtime": jsxRuntime }).Field;
  const Button = loadModule("../src/components/ui/Button.tsx", { "react/jsx-runtime": jsxRuntime, "./Icon": { Icon: ui.Icon } }).Button;
  const api = loadModule("../src/features/events/components/CreateEventModal.tsx", {
    react: React, "react/jsx-runtime": jsxRuntime,
    "../../../components/ui": { ...ui, Field, Button, Modal: ({ title, children, footer }) => React.createElement("div", null, title, children, footer) },
    "../../../services/eventTemplates": { listEventTemplates: async () => [], getEventTemplate: async () => null },
    "../utils/budgetPreview": loadModule("../src/features/events/utils/budgetPreview.ts", {}),
    "../hooks/useCreateEvent": { useCreateEvent: () => submission },
  });
  const render = () => renderToStaticMarkup(React.createElement(api.CreateEventModal, {}));
  assert.match(render(), /id="create-event-form"/);
  assert.match(render(), /type="submit"[^>]*form="create-event-form"/);
  assert.doesNotMatch(render(), /Maya|Test Wedding|20000/);
  assert.match(render(), /value=""/);
  submission = { ...submission, loading: true };
  assert.match(render(), /Please wait/);
  assert.match(render(), /disabled/);
  submission = { ...submission, loading: false, created: true, error: "Your event was created. Retry loading." };
  assert.match(render(), /Retry loading event/);
  assert.match(render(), /role="alert"/);
});


test("detail API requests the selected BIGINT ID with the access token and parses the single-event response", async () => {
  const controller = new AbortController();
  await withApi(async (url, options) => {
    assert.equal(url, `/api/events/${first.event_id}`);
    assert.equal(options.method, undefined);
    assert.deepEqual(options.headers, { Authorization: "Bearer access-token-a" });
    assert.equal(options.signal, controller.signal);
    return Response.json({ ...first, template_id: "7", role: "CO_PLANNER", cognito_sub: "not-exposed" });
  }, async (api) => {
    assert.deepEqual(await api.getEventDetails(first.event_id, controller.signal), {
      userId: "user-a", event: { ...first, template_id: "7", role: "CO_PLANNER" },
    });
  });
});

test("detail API maps 401, 403, 404 and server failures without exposing response internals", async () => {
  for (const status of [401, 403, 404, 500]) {
    await withApi(async () => Response.json({ error: "private SQL details" }, { status }), async (api) => {
      await assert.rejects(api.getEventDetails("1"), (error) => {
        assert.doesNotMatch(error.message, /private/);
        if (status === 401) return error instanceof api.EventSessionError;
        return error instanceof api.EventDetailsError && error.status === status;
      });
    });
  }
});

test("detail API rejects invalid IDs, unexpected response envelopes, and mismatched events", async () => {
  await withApi(async () => { assert.fail("fetch must not run"); }, async (api) => {
    for (const id of ["0", "-1", "1.5", "18446744073709551616", "1/2"]) await assert.rejects(api.getEventDetails(id), api.EventDetailsError);
  });
  for (const body of [{ event: first }, [first], second, { ...first, role: "ADMIN" }]) {
    await withApi(async () => Response.json(body), async (api) => { await assert.rejects(api.getEventDetails(first.event_id)); });
  }
  await withApi(async () => Response.json(first), async (api) => {
    await assert.rejects(api.getEventDetails(first.event_id), /account changed/);
  }, { getCurrentUser: async () => ({ userId: "user-b" }) });
});

async function withDetailsHook(run) {
  const states = [];
  const refs = [];
  const effects = [];
  const callbacks = [];
  let stateIndex = 0, refIndex = 0, effectIndex = 0, callbackIndex = 0;
  const scheduled = [];
  const requests = [];
  let onAuth;
  let expired = 0;
  let eventId = first.event_id;
  let userId = "user-a";
  class EventSessionError extends Error {}
  class EventDetailsError extends Error {
    constructor(status, message) { super(message); this.status = status; }
  }
  const api = loadModule("../src/features/events/hooks/useEventDetails.ts", {
    react: {
      useState: (initial) => {
        const index = stateIndex++;
        if (!(index in states)) states[index] = initial;
        return [states[index], (value) => { states[index] = typeof value === "function" ? value(states[index]) : value; }];
      },
      useRef: (initial) => { const index = refIndex++; refs[index] ??= { current: initial }; return refs[index]; },
      useCallback: (callback, deps) => {
        const index = callbackIndex++;
        if (!callbacks[index] || deps.some((dep, i) => dep !== callbacks[index].deps[i])) callbacks[index] = { callback, deps };
        return callbacks[index].callback;
      },
      useEffect: (callback, deps) => {
        const index = effectIndex++;
        if (!effects[index] || deps.some((dep, i) => dep !== effects[index].deps[i])) scheduled.push(() => {
          effects[index]?.cleanup?.(); effects[index] = { deps, cleanup: callback() };
        });
      },
    },
    "aws-amplify/utils": { Hub: { listen: (_channel, listener) => { onAuth = listener; return () => {}; } } },
    "../../auth/services/authService": authClassifier,
    "../services/eventApi": {
      EventSessionError, EventDetailsError,
      getEventDetails: (id, signal) => new Promise((resolve, reject) => requests.push({ id, signal, resolve, reject })),
    },
  });
  const render = () => {
    stateIndex = 0; refIndex = 0; effectIndex = 0; callbackIndex = 0;
    const result = api.useEventDetails(eventId, userId, () => { expired++; });
    while (scheduled.length) scheduled.shift()();
    return result;
  };
  const cleanup = () => { for (const effect of effects) effect?.cleanup?.(); };
  try {
    render();
    await run({ render, requests, cleanup, EventDetailsError, EventSessionError,
      select: (id, user = userId) => { eventId = id; userId = user; },
      settle: () => new Promise((resolve) => setImmediate(resolve)),
      auth: (event) => onAuth({ payload: { event } }), expired: () => expired,
    });
  } finally { cleanup(); }
}

test("event details load and switching clears previous data before the next effect completes", async () => {
  await withDetailsHook(async ({ render, requests, select, settle }) => {
    assert.equal(render().detailsStatus, "loading");
    requests[0].resolve({ userId: "user-a", event: first });
    await settle();
    assert.deepEqual(render().eventDetails, first);
    select(second.event_id);
    assert.equal(render().eventDetails, null);
    assert.ok(requests[0].signal.aborted);
    assert.equal(requests[1].id, second.event_id);
    requests[1].resolve({ userId: "user-a", event: second });
    await settle();
    assert.deepEqual(render().eventDetails, second);
  });
});

test("late responses and failures from a previous selected event cannot overwrite the current details", async () => {
  await withDetailsHook(async ({ render, requests, select, settle }) => {
    select(second.event_id);
    render();
    requests[1].resolve({ userId: "user-a", event: second });
    await settle();
    requests[0].resolve({ userId: "user-a", event: first });
    await settle();
    assert.deepEqual(render().eventDetails, second);
    render().reloadDetails(); render();
    select(first.event_id); render();
    requests[3].resolve({ userId: "user-a", event: first });
    await settle();
    requests[2].reject(new Error("late old request"));
    await settle();
    assert.deepEqual(render().eventDetails, first);
  });
});

test("detail authorization errors clear event data and support retry while 401 notifies authentication", async () => {
  await withDetailsHook(async ({ render, requests, settle, EventDetailsError, EventSessionError, expired }) => {
    requests[0].reject(new EventDetailsError(403, "You no longer have access"));
    await settle();
    assert.equal(render().detailsErrorStatus, 403);
    assert.equal(render().eventDetails, null);
    render().reloadDetails(); render();
    requests[1].reject(new EventDetailsError(404, "Event no longer exists"));
    await settle();
    assert.equal(render().detailsErrorStatus, 404);
    render().reloadDetails(); render();
    requests[2].resolve({ userId: "user-a", event: first });
    await settle();
    assert.deepEqual(render().eventDetails, first);
    render().reloadDetails(); render();
    requests[3].reject(new EventSessionError("Please sign in"));
    await settle();
    assert.equal(render().eventDetails, null);
    assert.equal(expired(), 1);
  });
});

test("event details retain the last valid result during outages but never restore it after a denial", async () => {
  await withDetailsHook(async ({ render, requests, settle, EventDetailsError, auth }) => {
    requests[0].resolve({ userId: "user-a", event: first }); await settle();
    auth("tokenRefresh_failure");
    assert.deepEqual(render().eventDetails, first);
    render().reloadDetails(); render();
    requests[1].reject(new Error("offline")); await settle();
    assert.deepEqual(render().eventDetails, first);
    assert.equal(render().detailsStatus, "error");
    render().reloadDetails(); render();
    requests[2].reject(new EventDetailsError(403, "Access revoked")); await settle();
    assert.equal(render().eventDetails, null);
    render().reloadDetails(); render();
    requests[3].reject(new Error("still offline")); await settle();
    assert.equal(render().eventDetails, null);
    assert.equal(render().detailsErrorStatus, 403);
  });
});

test("logout, account switching, and cleanup discard in-flight detail responses", async () => {
  await withDetailsHook(async ({ render, requests, select, settle, auth, cleanup }) => {
    auth("signedOut");
    assert.ok(requests[0].signal.aborted);
    requests[0].resolve({ userId: "user-a", event: first });
    await settle();
    assert.equal(render().eventDetails, null);
    select(first.event_id, "user-b"); render();
    requests[1].resolve({ userId: "user-b", event: { ...first, role: "CO_PLANNER" } });
    await settle();
    assert.equal(render().eventDetails.role, "CO_PLANNER");
    select(null, null);
    assert.equal(render().eventDetails, null);
    assert.equal(render().detailsStatus, "idle");
    select(second.event_id, "user-b"); render();
    cleanup();
    requests[2].resolve({ userId: "user-b", event: second });
    await settle();
    assert.equal(render().eventDetails, null);
  });
});

test("the dashboard uses detail data and available template ID without fabricating statistics", () => {
  const detailed = { ...first, name: "Detail response name", template_id: "7", total_budget: "456.78", venue: "Detail venue", role: "CO_PLANNER" };
  const api = loadModule("../src/features/dashboard/Dashboard.tsx", {
    "react/jsx-runtime": jsxRuntime, "../../components/ui": ui, "../../components/page": page,
    "../events/EventsContext": { useEvents: () => ({ selectedEvent: second, eventDetails: detailed, openCreate: () => {} }) },
    "../events/eventPresentation": presentation, ...dashboardLoading,
  });
  const html = renderToStaticMarkup(React.createElement(api.Dashboard, { go: () => {} }));
  assert.match(html, /Detail response name/);
  assert.match(html, /Detail venue/);
  assert.match(html, /456.78/);
  assert.match(html, /Template ID: 7/);
  assert.match(html, /Co-planner/);
  assert.doesNotMatch(html, /Second event|35000|120 guests|68%/);
  assert.match(html, /Loading\.\.\./);
});


test("detail loading and authorization errors hide dashboard content but keep event switching accessible", () => {
  let state = { status: "ready", detailsStatus: "loading", detailsError: "", detailsErrorStatus: null, refresh: () => {}, reloadDetails: () => {} };
  const api = loadModule("../src/features/events/EventWorkspace.tsx", {
    "react/jsx-runtime": jsxRuntime, "../../components/page": page, "../../components/ui": ui,
    "./EventsContext": { useEvents: () => state },
  });
  const render = (currentPage = "dashboard") => renderToStaticMarkup(React.createElement(api.EventWorkspace, { page: currentPage }, "EVENT CONTENT"));
  assert.match(render(), /Loading event details/);
  assert.doesNotMatch(render(), /EVENT CONTENT/);
  state = { ...state, detailsStatus: "idle" };
  assert.match(render(), /Select an event/);
  assert.doesNotMatch(render(), /Loading event details|EVENT CONTENT/);
  for (const status of [403, 404]) {
    state = { ...state, detailsStatus: "error", detailsErrorStatus: status, detailsError: "Select another event or refresh your events." };
    assert.match(render(), /Refresh events/);
    assert.match(render(), /role="alert"/);
    assert.doesNotMatch(render(), /EVENT CONTENT/);
    assert.match(render("events"), /EVENT CONTENT/);
  }
});


test("edit API PATCHes only changed allowed fields with the current access token", async () => {
  const changed = { ...first, name: "Renamed event", venue: null };
  await withApi(async (url, options) => {
    assert.equal(url, `/api/events/${first.event_id}`);
    assert.equal(options.method, "PATCH");
    assert.deepEqual(options.headers, { "Content-Type": "application/json", Authorization: "Bearer access-token-a" });
    assert.deepEqual(JSON.parse(options.body), { name: "Renamed event", venue: null });
    return Response.json(changed);
  }, async (api) => {
    const draft = { ...api.eventEditDraft(first), name: "Renamed event", venue: "" };
    const patch = api.buildEventPatch(first, draft);
    assert.deepEqual(await api.updateEvent(first.event_id, patch, undefined, "user-a"), { userId: "user-a", event: changed });
  });
});

test("edit draft preserves actual values and unchanged fields including decimal formatting are omitted", async () => {
  await withApi(async () => { assert.fail("No request expected"); }, async (api) => {
    const draft = api.eventEditDraft(first);
    assert.deepEqual(draft, { name: first.name, template_id: "", event_date: "2028-02-29", venue: "Garden", total_budget: "123.45" });
    assert.deepEqual(api.buildEventPatch(first, draft), {});
    assert.deepEqual(api.buildEventPatch(first, { ...draft, name: ` ${first.name} ` }), {});
    assert.deepEqual(api.buildEventPatch({ ...first, total_budget: "123.40" }, { ...draft, total_budget: "123.4" }), {});
    assert.throws(() => api.buildEventPatch(first, { ...draft, event_date: "" }), /Event date is required\./);
    assert.deepEqual(api.buildEventPatch(first, { ...draft, venue: "", template_id: "7" }), { template_id: "7", venue: null });
    await assert.rejects(api.updateEvent(first.event_id, {}), api.EventValidationError);
  });
});

test("edit validation rejects invalid/protected fields and event IDs before requests", async () => {
  const invalid = [null, [], {}, { name: " " }, { name: null }, { name: "x".repeat(151) },
    { template_id: "0" }, { template_id: "18446744073709551616" }, { event_date: "2027-02-29" },
    { event_date: "2028-04-31" }, { event_date: "0999-01-01" }, { venue: "x".repeat(256) },
    { total_budget: null }, { total_budget: "-1" }, { total_budget: "0.001" }, { total_budget: "10000000000" },
    { event_id: "1" }, { cognito_sub: "attacker" }, { role: "OWNER" }, { updated_at: "2028-01-01" }];
  await withApi(async () => { assert.fail("fetch must not run"); }, async (api) => {
    for (const patch of invalid) await assert.rejects(api.updateEvent(first.event_id, patch), api.EventValidationError);
    for (const id of ["0", "-1", "1.5", "18446744073709551616"]) await assert.rejects(api.updateEvent(id, { name: "New" }), api.EventValidationError);
  });
});

test("edit API maps 400/401/403/404/500 safely and rejects account changes before PATCH", async () => {
  for (const status of [400, 401, 403, 404, 500]) {
    await withApi(async () => Response.json({ error: "private SQL details" }, { status }), async (api) => {
      await assert.rejects(api.updateEvent(first.event_id, { name: "New" }), (error) => {
        assert.doesNotMatch(error.message, /private/);
        return status === 401 ? error instanceof api.EventSessionError : error instanceof api.EventUpdateError && error.status === status;
      });
    });
  }
  await withApi(async () => Response.json({ error: "template_id does not exist" }, { status: 400 }), async (api) => {
    await assert.rejects(api.updateEvent(first.event_id, { template_id: "7" }), /template does not exist/);
  });
  await withApi(async () => { assert.fail("fetch must not run for another account"); }, async (api) => {
    await assert.rejects(api.updateEvent(first.event_id, { name: "New" }, undefined, "user-b"), /account changed/);
  });
});

async function withEditHook(run, original = first) {
  const states = [], refs = [], effects = [];
  let stateIndex = 0, refIndex = 0, effectIndex = 0;
  const scheduled = [], requests = [];
  let onAuth, completed = 0, closed = 0, expired = 0, refreshed = 0;
  let current = true, refreshSuccess = true;
  class EventSessionError extends Error {}
  class EventValidationError extends Error {}
  class EventUpdateError extends Error {
    constructor(status, message) { super(message); this.status = status; }
  }
  const options = {
    userId: "user-a", isCurrent: () => current,
    onUpdated: async (result) => { assert.equal(result.userId, "user-a"); refreshed++; return refreshSuccess; },
    onComplete: () => { completed++; }, onClose: () => { closed++; }, onSessionExpired: () => { expired++; },
  };
  const api = loadModule("../src/features/events/hooks/useEditEvent.ts", {
    react: {
      useState: (initial) => {
        const index = stateIndex++;
        if (!(index in states)) states[index] = initial;
        return [states[index], (value) => { states[index] = value; }];
      },
      useRef: (initial) => { const index = refIndex++; refs[index] ??= { current: initial }; return refs[index]; },
      useEffect: (callback, deps) => {
        const index = effectIndex++;
        if (!effects[index] || deps.some((dep, i) => dep !== effects[index].deps[i])) scheduled.push(() => {
          effects[index]?.cleanup?.(); effects[index] = { deps, cleanup: callback() };
        });
      },
    },
    "aws-amplify/utils": { Hub: { listen: (_channel, callback) => { onAuth = callback; return () => {}; } } },
    "../services/eventApi": {
      EventSessionError, EventValidationError, EventUpdateError,
      buildEventPatch: (_event, draft) => draft,
      updateEvent: (id, patch, signal, userId) => new Promise((resolve, reject) => requests.push({ id, patch, signal, userId, resolve, reject })),
    },
  });
  const render = () => {
    stateIndex = 0; refIndex = 0; effectIndex = 0;
    const result = api.useEditEvent(original, options);
    while (scheduled.length) scheduled.shift()();
    return result;
  };
  const cleanup = () => { for (const effect of effects) effect?.cleanup?.(); };
  try {
    render();
    await run({ render, requests, cleanup, auth: (event) => onAuth({ payload: { event } }),
      counts: () => ({ completed, closed, expired, refreshed }), setCurrent: (value) => { current = value; },
      setRefreshSuccess: (value) => { refreshSuccess = value; }, EventSessionError, EventUpdateError,
    });
  } finally { cleanup(); }
}

test("edit saves once, prevents duplicate clicks, and refreshes before closing", async () => {
  await withEditHook(async ({ render, requests, counts }) => {
    const pending = render().submit({ name: "New" });
    await render().submit({ name: "New" });
    render().close();
    assert.equal(requests.length, 1);
    assert.equal(requests[0].id, first.event_id);
    assert.equal(requests[0].userId, "user-a");
    assert.equal(render().loading, true);
    assert.equal(counts().closed, 0);
    requests[0].resolve({ userId: "user-a", event: { ...first, name: "New" } });
    await pending;
    assert.equal(counts().refreshed, 1);
    assert.equal(counts().completed, 1);
  });
});

test("cancel and unchanged values send no PATCH, and co-planners cannot submit", async () => {
  await withEditHook(async ({ render, requests, counts }) => {
    render().close();
    assert.equal(counts().closed, 1);
    await render().submit({});
    assert.match(render().error, /No changes/);
    assert.equal(requests.length, 0);
  });
  await withEditHook(async ({ render, requests }) => {
    await render().submit({ name: "New" });
    assert.equal(requests.length, 0);
    assert.equal(render().blocked, true);
  }, second);
});

test("saved changes retry refresh only without repeating PATCH", async () => {
  await withEditHook(async ({ render, requests, counts, setRefreshSuccess }) => {
    setRefreshSuccess(false);
    const pending = render().submit({ name: "New" });
    requests[0].resolve({ userId: "user-a", event: first });
    await pending;
    assert.equal(render().saved, true);
    assert.match(render().error, /changes were saved/);
    setRefreshSuccess(true);
    await render().submit({ name: "Different" });
    assert.equal(requests.length, 1);
    assert.equal(counts().refreshed, 2);
    assert.equal(counts().completed, 1);
  });
});

test("edit 403/404 block more saves, while 401 notifies authentication and server errors stay safe", async () => {
  for (const status of [403, 404]) await withEditHook(async ({ render, requests, EventUpdateError }) => {
    const pending = render().submit({ name: "New" });
    requests[0].reject(new EventUpdateError(status, "Not allowed"));
    await pending;
    assert.equal(render().blocked, true);
    await render().submit({ name: "Retry" });
    assert.equal(requests.length, 1);
  });
  await withEditHook(async ({ render, requests, counts, EventSessionError }) => {
    let pending = render().submit({ name: "New" });
    requests[0].reject(new Error("private SQL details"));
    await pending;
    assert.doesNotMatch(render().error, /private/);
    pending = render().submit({ name: "New" });
    requests[1].reject(new EventSessionError("Sign in again"));
    await pending;
    assert.equal(counts().expired, 1);
  });
});

test("switching events/accounts prevents late edit results from refreshing or replacing current data", async () => {
  await withEditHook(async ({ render, requests, counts, setCurrent }) => {
    const pending = render().submit({ name: "New" });
    setCurrent(false);
    requests[0].resolve({ userId: "user-a", event: first });
    await pending;
    assert.equal(counts().refreshed, 0);
    assert.equal(counts().completed, 0);
  });
  await withEditHook(async ({ render, requests, counts, auth }) => {
    const pending = render().submit({ name: "New" });
    auth("signedOut");
    assert.ok(requests[0].signal.aborted);
    requests[0].resolve({ userId: "user-a", event: first });
    await pending;
    assert.equal(counts().closed, 1);
    assert.equal(counts().refreshed, 0);
  });
});

test("only OWNER details display an Edit action, and the edit form uses real prefilled values", async () => {
  let event = first;
  const dashboard = loadModule("../src/features/dashboard/Dashboard.tsx", {
    "react/jsx-runtime": jsxRuntime, "../../components/ui": ui, "../../components/page": page,
    "../events/EventsContext": { useEvents: () => ({ eventDetails: event, openCreate: () => {}, openEdit: () => {} }) },
    "../events/eventPresentation": presentation, ...dashboardLoading,
  });
  assert.match(renderToStaticMarkup(React.createElement(dashboard.Dashboard, { go: () => {} })), /Edit event/);
  event = second;
  assert.doesNotMatch(renderToStaticMarkup(React.createElement(dashboard.Dashboard, { go: () => {} })), /Edit event/);
  await withApi(async () => { assert.fail(); }, async (api) => {
    const Field = loadModule("../src/components/ui/Field.tsx", { react: { useId: () => "test-field-message" }, "react/jsx-runtime": jsxRuntime }).Field;
    const Button = loadModule("../src/components/ui/Button.tsx", { "react/jsx-runtime": jsxRuntime, "./Icon": { Icon: ui.Icon } }).Button;
    const modal = loadModule("../src/features/events/components/EditEventModal.tsx", {
      react: React, "react/jsx-runtime": jsxRuntime,
      "../../../components/ui": { ...ui, Field, Button, Modal: ({ title, children, footer }) => React.createElement("div", null, title, children, footer) },
      "../services/eventApi": api,
      "../../../services/eventTemplates": { listEventTemplates: async () => [] },
      "../hooks/useEditEvent": { useEditEvent: () => ({ loading: false, saved: false, blocked: false, error: "", submit: () => {}, close: () => {} }) },
    });
    const html = renderToStaticMarkup(React.createElement(modal.EditEventModal, { event: first }));
    assert.match(html, /value="First event"/);
    assert.match(html, /value="2028-02-29"/);
    assert.match(html, /value="Garden"/);
    assert.match(html, /value="123.45"/);
    assert.match(html, /form="edit-event-form"/);
    assert.match(html, /disabled/); // unchanged Save is disabled
    assert.equal(renderToStaticMarkup(React.createElement(modal.EditEventModal, { event: second })), "");
  });
});


function templateForm(draft, details, submit, overrides = {}) {
  const values = [draft, [{ templateId: "42", templateKey: "birthday", name: "Birthday", description: null }], false, 0, details, null, 0,
    { attempted: false, touched: {}, errors: {} }];
  let index = 0;
  const form = loadModule("../src/features/events/components/CreateEventModal.tsx", {
    react: { ...React, useEffect: () => {}, useState: () => [values[index++], () => {}] },
    "react/jsx-runtime": jsxRuntime,
    "../../../components/ui": { ...ui, Field: loadModule("../src/components/ui/Field.tsx", { react: React, "react/jsx-runtime": jsxRuntime }).Field, Modal: ({ children, footer }) => React.createElement("div", null, children, footer) },
    "../../../services/eventTemplates": { listEventTemplates: async () => [], getEventTemplate: async () => null },
    "../utils/budgetPreview": loadModule("../src/features/events/utils/budgetPreview.ts", {}),
    "../hooks/useCreateEvent": { useCreateEvent: () => ({ loading: false, created: false, error: "", close: () => {}, submit, ...overrides }) },
  });
  return { module: form, element: form.CreateEventModal({}) };
}
const previewTemplate = {
  templateId: "42", templateKey: "birthday", name: "Birthday", description: null,
  categories: [
    { templateCategoryId: "100", name: "Venue", defaultPercentage: "42.00", sortOrder: 1 },
    { templateCategoryId: "101", name: "Food", defaultPercentage: "58.00", sortOrder: 2 },
  ],
};

test("merged template dropdown draft submits the chosen templateId and totalBudget using the event API contract", async () => {
  const draft = { name: "Birthday dinner", templateId: "42", eventDate: "2028-02-29", venue: " Garden ", totalBudget: "100.01" };
  const { role: _role, ...created } = { ...first, name: draft.name, template_id: "42", total_budget: "100.01" };
  let submitted;
  await withApi(async (url, options) => {
    assert.equal(url, "/api/events");
    assert.equal(options.method, "POST");
    assert.deepEqual(JSON.parse(options.body), { name: "Birthday dinner", template_id: "42", event_date: "2028-02-29", venue: "Garden", total_budget: "100.01" });
    return Response.json(created, { status: 201 });
  }, async (api) => {
    const form = templateForm(draft, previewTemplate, (body) => { submitted = api.createEvent(body); });
    form.element.props.children.props.onSubmit({ preventDefault() {} });
    assert.equal((await submitted).event.template_id, "42");
    const html = renderToStaticMarkup(form.element);
    assert.match(html, /<select/);
    assert.match(html, /Birthday/);
    assert.match(html, /42%/);
    assert.match(html, /42.00/);
    assert.match(html, /58.01/);
    assert.doesNotMatch(html, /Preview only/);
  });
});

test("stale, missing, or invalid template defaults cannot submit and saved-event retries remain available", () => {
  const draft = { name: "Birthday", templateId: "42", eventDate: "", venue: "", totalBudget: "0.01" };
  for (const details of [null, { ...previewTemplate, templateId: "other" }, { ...previewTemplate, categories: [] }]) {
    const form = templateForm(draft, details, () => { assert.fail("Cannot submit before valid defaults load"); });
    form.element.props.children.props.onSubmit({ preventDefault() {} });
  }
  let retried = false;
  const saved = templateForm(draft, null, () => { retried = true; }, { created: true });
  saved.element.props.children.props.onSubmit({ preventDefault() {} });
  assert.ok(retried);
});

test("template and event clients share the configured API base and preserve template response envelopes", async () => {
  const config = loadModule("../src/services/apiConfig.ts", {}, { "import.meta.env": JSON.stringify({ VITE_API_BASE_URL: "https://example.invalid/api/" }) });
  assert.equal(config.apiUrl("/events"), "https://example.invalid/api/events");
  const previous = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url) => {
    calls.push(url);
    return Response.json(url.endsWith("/42") ? { template: previewTemplate } : { templates: [previewTemplate] });
  };
  try {
    const client = loadModule("../src/services/eventTemplates.ts", { "./apiConfig": config }, { "import.meta.env": "{}" });
    assert.deepEqual(await client.listEventTemplates(), [previewTemplate]);
    assert.deepEqual(await client.getEventTemplate("42"), previewTemplate);
    assert.deepEqual(calls, ["https://example.invalid/api/event-templates", "https://example.invalid/api/event-templates/42"]);
  } finally { globalThis.fetch = previous; }
});


function findElement(element, type) {
  if (!element || typeof element !== "object") return null;
  if (Array.isArray(element)) {
    for (const child of element) { const found = findElement(child, type); if (found) return found; }
    return null;
  }
  return element.type === type ? element : findElement(element.props?.children, type);
}

async function withEditTemplateForm(api, original, submit, run) {
  const states = [], effects = [], requests = [];
  let stateIndex = 0, effectIndex = 0;
  const scheduled = [];
  const Field = loadModule("../src/components/ui/Field.tsx", { react: { useId: () => "test-field-message" }, "react/jsx-runtime": jsxRuntime }).Field;
  const Button = loadModule("../src/components/ui/Button.tsx", { "react/jsx-runtime": jsxRuntime, "./Icon": { Icon: ui.Icon } }).Button;
  const modal = loadModule("../src/features/events/components/EditEventModal.tsx", {
    react: {
      useState: (initial) => {
        const index = stateIndex++;
        if (!(index in states)) states[index] = typeof initial === "function" ? initial() : initial;
        return [states[index], (value) => { states[index] = typeof value === "function" ? value(states[index]) : value; }];
      },
      useEffect: (callback, deps) => {
        const index = effectIndex++;
        if (!effects[index] || deps.some((dep, i) => dep !== effects[index].deps[i])) scheduled.push(() => {
          effects[index]?.cleanup?.(); effects[index] = { deps, cleanup: callback() };
        });
      },
    },
    "react/jsx-runtime": jsxRuntime,
    "../../../components/ui": { ...ui, Field, Button, Modal: ({ children, footer }) => React.createElement("div", null, children, footer) },
    "../services/eventApi": api,
    "../../../services/eventTemplates": { listEventTemplates: (signal) => new Promise((resolve, reject) => requests.push({ signal, resolve, reject })) },
    "../hooks/useEditEvent": { useEditEvent: () => ({ loading: false, saved: false, blocked: false, error: "", submit, close: () => {} }) },
  });
  const render = () => {
    stateIndex = 0; effectIndex = 0;
    const result = modal.EditEventModal({ event: original });
    while (scheduled.length) scheduled.shift()();
    return result;
  };
  const cleanup = () => { for (const effect of effects) effect?.cleanup?.(); };
  try {
    render();
    await run({ render, requests, cleanup, settle: () => new Promise((resolve) => setImmediate(resolve)) });
  } finally { cleanup(); }
}
const editTemplateCatalog = [
  { templateId: "701", templateKey: "first-type", name: "API event type A", description: null },
  { templateId: "902", templateKey: "second-type", name: "API event type B", description: null },
];

test("Edit preselects the saved template and changing the dropdown PATCHes its real ID only", async () => {
  const original = { ...first, template_id: "701" };
  let inFlight;
  let count = 0;
  await withApi(async (url, options) => {
    count++;
    assert.equal(url, `/api/events/${original.event_id}`);
    assert.equal(options.method, "PATCH");
    assert.deepEqual(JSON.parse(options.body), { template_id: "902" });
    return Response.json({ ...original, template_id: "902" });
  }, async (api) => {
    await withEditTemplateForm(api, original, (draft) => {
      const patch = api.buildEventPatch(original, draft);
      if (Object.keys(patch).length) inFlight = api.updateEvent(original.event_id, patch);
    }, async ({ render, requests, settle }) => {
      assert.equal(findElement(render(), "select").props.disabled, true);
      requests[0].resolve(editTemplateCatalog);
      await settle();
      let element = render();
      let select = findElement(element, "select");
      assert.equal(select.props.value, "701");
      const html = renderToStaticMarkup(element);
      assert.match(html, /value="701" selected=""/);
      assert.match(html, /API event type A/);
      assert.match(html, /API event type B/);
      assert.doesNotMatch(html, /Event type \(template ID\)/);
      findElement(element, "form").props.onSubmit({ preventDefault() {} });
      assert.equal(count, 0); // all fields, including the preselected template, are unchanged
      select.props.onChange({ target: { value: "902" } });
      element = render();
      assert.equal(findElement(element, "select").props.value, "902");
      findElement(element, "form").props.onSubmit({ preventDefault() {} });
      await inFlight;
      assert.equal(count, 1);
    });
  });
});

test("Edit keeps unchanged templates through catalog errors and retries without resetting other fields", async () => {
  const original = { ...first, template_id: "701" };
  let inFlight;
  await withApi(async (_url, options) => {
    assert.deepEqual(JSON.parse(options.body), { name: "Renamed while catalog unavailable" });
    return Response.json({ ...original, name: "Renamed while catalog unavailable" });
  }, async (api) => {
    await withEditTemplateForm(api, original, (draft) => {
      inFlight = api.updateEvent(original.event_id, api.buildEventPatch(original, draft));
    }, async ({ render, requests, settle }) => {
      requests[0].reject(new Error("private catalog details"));
      await settle();
      let element = render();
      assert.match(renderToStaticMarkup(element), /load event types/);
      assert.doesNotMatch(renderToStaticMarkup(element), /private catalog details/);
      assert.equal(findElement(element, "select").props.value, "701");
      const form = findElement(element, "form");
      const nameField = form.props.children.find((child) => child?.props?.label === "Event name *");
      nameField.props.onChange({ target: { value: "Renamed while catalog unavailable" } });
      element = render();
      findElement(element, "form").props.onSubmit({ preventDefault() {} });
      await inFlight;
      // Retry button is in the form error block; it reuses the same template API.
      const alert = findElement(element, "form").props.children.find((child) => child?.props?.role === "alert");
      alert.props.children[1].props.onClick();
      render();
      assert.ok(requests[0].signal.aborted);
      requests[1].resolve(editTemplateCatalog);
      await settle();
      element = render();
      assert.equal(findElement(element, "select").props.value, "701");
      assert.match(renderToStaticMarkup(element), /Renamed while catalog unavailable/);
    });
  });
});

test("Edit handles deleted templates and an empty catalog without silently clearing the saved ID", async () => {
  const original = { ...first, template_id: "555" };
  await withApi(async () => { assert.fail("No request expected"); }, async (api) => {
    const drafts = [];
    await withEditTemplateForm(api, original, (draft) => drafts.push(draft), async ({ render, requests, settle }) => {
      requests[0].resolve([]);
      await settle();
      let element = render();
      assert.equal(findElement(element, "select").props.value, "555");
      assert.match(renderToStaticMarkup(element), /Current event type unavailable/);
      assert.match(renderToStaticMarkup(element), /No event types are available/);
      findElement(element, "form").props.onSubmit({ preventDefault() {} });
      assert.deepEqual(api.buildEventPatch(original, drafts[0]), {});
      findElement(element, "select").props.onChange({ target: { value: "" } });
      element = render();
      findElement(element, "form").props.onSubmit({ preventDefault() {} });
      assert.deepEqual(api.buildEventPatch(original, drafts[1]), { template_id: null });
    });
  });
});

test("Edit aborts catalog loading when closed and ignores late results", async () => {
  await withApi(async () => { assert.fail(); }, async (api) => {
    await withEditTemplateForm(api, first, () => {}, async ({ render, requests, cleanup, settle }) => {
      cleanup();
      requests[0].resolve(editTemplateCatalog);
      await settle();
      assert.ok(requests[0].signal.aborted);
      assert.equal(findElement(render(), "select").props.disabled, true);
    });
  });
});
