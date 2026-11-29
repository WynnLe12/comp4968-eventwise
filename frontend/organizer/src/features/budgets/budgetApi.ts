import { apiUrl } from "../../services/apiConfig";
import { isInvalidAuthSession, requireAuthSession } from "../auth/services/authService";

// Represents a budget category returned by MySQL.
export interface BudgetCategory {
  categoryId: string;
  eventId: string;
  name: string;
  allocationPercentage: string | null;
  plannedAmount: string;
  sortOrder: number;
}

// Response from GET /events/:eventId/budget-categories.
export interface EventBudgetResponse {
  eventId: string;
  totalBudget: string;
  categories: BudgetCategory[];
}

// Data sent when creating or updating a category.
export interface BudgetCategoryInput {
  name: string;
  allocationPercentage: string | null;
  plannedAmount: string;
  sortOrder: number;
}

export interface BudgetTotalCategoryUpdate {
  categoryId: string;
  allocationPercentage: string;
  plannedAmount: string;
}

export interface BudgetTotalUpdateInput {
  totalBudget: string;
  categories: BudgetTotalCategoryUpdate[];
}

export class BudgetRequestError extends Error {
  constructor(readonly status: number, message: string, readonly uncertain = false) { super(message); }
}

// Shared request function for Feature 3.
async function budgetRequest<T>(
  path: string,
  method: string = "GET",
  body?: unknown,
  accountId?: string,
): Promise<T> {
  const identity = await requireAuthSession().catch(error => {
    if (isInvalidAuthSession(error)) throw new BudgetRequestError(401, "Your session has expired. Please sign in again.");
    throw new BudgetRequestError(0, "We couldn't check your sign-in. Please try again.");
  });

  const token = identity.session.tokens?.accessToken;

  if (!token || (accountId && identity.user.userId !== accountId)) {
    throw new BudgetRequestError(401, "Your session has changed. Please sign in again.");
  }

  const response = await fetch(apiUrl(path), {
    method,
    headers: {
      Authorization: `Bearer ${token.toString()}`,
      ...(body !== undefined
        ? { "Content-Type": "application/json" }
        : {}),
    },
    ...(body !== undefined
      ? { body: JSON.stringify(body) }
      : {}),
  }).catch(() => {
    throw new BudgetRequestError(0, "We couldn't connect. Check your connection and try again.", method !== "GET");
  });

  const result: unknown = await response
    .json()
    .catch(() => null);

  if (response.status === 401) {
    throw new BudgetRequestError(401, "Your session has expired. Please sign in again.");
  }

  if (!response.ok) {
    const messages: Record<number, string> = {
      400: "Check your budget amounts and category names, then try again.",
      403: method === "GET" ? "You no longer have access to this budget." : "You don't have permission to make this change.",
      404: "This budget information is no longer available. Refresh your budget.",
      409: method === "DELETE"
        ? "This category is in use. Move its linked expenses or vendors before deleting it."
        : "These changes conflict with the current budget. Check the category names and refresh the budget.",
    };
    throw new BudgetRequestError(response.status, messages[response.status] ?? "We couldn't complete this budget request.",
      method !== "GET" && response.status >= 500);
  }

  if (method !== "GET" && (!result || typeof result !== "object" || !("message" in result))) {
    throw new BudgetRequestError(response.status, "We couldn't confirm your change was saved.", true);
  }
  return result as T;
}

// GET /events/:eventId/budget-categories
export async function fetchBudgetCategories(
  eventId: string,
  accountId?: string,
): Promise<EventBudgetResponse> {
  const budget = await budgetRequest<EventBudgetResponse>(
    `/events/${encodeURIComponent(eventId)}/budget-categories`,
    "GET",
    undefined,
    accountId,
  );
  if (budget?.eventId !== eventId || !Array.isArray(budget.categories)) {
    throw new BudgetRequestError(200, "We couldn't load your budget. Please try again.");
  }
  return budget;
}

// POST /events/:eventId/budget-categories
export function addBudgetCategory(
  eventId: string,
  input: BudgetCategoryInput,
  accountId?: string,
): Promise<{ categoryId: string; message: string }> {
  return budgetRequest(
    `/events/${encodeURIComponent(eventId)}/budget-categories`,
    "POST",
    input,
    accountId,
  );
}

// PATCH /events/:eventId/budget-categories/:categoryId
export function editBudgetCategory(
  eventId: string,
  categoryId: string,
  input: BudgetCategoryInput,
  accountId?: string,
): Promise<{ message: string }> {
  return budgetRequest(
    `/events/${encodeURIComponent(eventId)}/budget-categories/${encodeURIComponent(categoryId)}`,
    "PATCH",
    input,
    accountId,
  );
}

// DELETE /events/:eventId/budget-categories/:categoryId
export function removeBudgetCategory(
  eventId: string,
  categoryId: string,
  accountId?: string,
): Promise<{ message: string }> {
  return budgetRequest(
    `/events/${encodeURIComponent(eventId)}/budget-categories/${encodeURIComponent(categoryId)}`,
    "DELETE",
    undefined,
    accountId,
  );
}

/**
 * Updates the event's total budget and existing category allocations
 * in one database transaction.
 *
 * Only the event OWNER can perform this operation.
 */
export function saveTotalBudget(
  eventId: string,
  input: BudgetTotalUpdateInput,
  accountId?: string,
): Promise<{ message: string }> {
  return budgetRequest<{ message: string }>(
    `/events/${encodeURIComponent(eventId)}/budget`,
    "PATCH",
    input,
    accountId,
  );
}
