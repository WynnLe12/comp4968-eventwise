import { useEffect, useRef, useState } from "react";
import { useEvents } from "../events/EventsContext";
import { Badge, Button, Card, Modal } from "../../components/ui";
import { EmptyState, ErrorState, LoadingState, PageHeader } from "../../components/page";
import {
  fetchBudgetCategories,
  BudgetRequestError,
  removeBudgetCategory,
  saveTotalBudget,
  type BudgetCategory,
  type EventBudgetResponse,
  type BudgetTotalUpdateInput,
} from "./budgetApi";
import { calculatePlannedCents, reconcileBudgetDraft, reviewCategoryWrite, saveCategoryChanges, type CategoryWrite } from "./budgetCategorySave";

function formatMoney(amount: number): string {
  return amount.toLocaleString("en-CA", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

type Review = CategoryWrite | { deletedId: string } | { total: BudgetTotalUpdateInput };
type Feedback = { tone: "success" | "warning" | "error"; text: string; refresh?: boolean; retryRemaining?: boolean };

export function Budget() {
  const { selectedId, userId, eventDetails, reloadDetails, expireSession } = useEvents();
  if (!selectedId || !userId) {
    return <EmptyState title="Select an event" message="Choose an event to manage its budget." />;
  }
  return <EventBudget key={JSON.stringify([userId, selectedId])} eventId={selectedId} accountId={userId}
    canEditTotalBudget={eventDetails?.role === "OWNER"} reloadDetails={reloadDetails} expireSession={expireSession} />;
}

function EventBudget({ eventId, accountId, canEditTotalBudget, reloadDetails, expireSession }: {
  eventId: string; accountId: string; canEditTotalBudget: boolean; reloadDetails: () => void; expireSession: () => void;
}) {
  const mounted = useRef(false);
  const request = useRef(false);
  // Real event budget state.
  const [budgetData, setBudgetData] = useState<EventBudgetResponse | null>(null);

  const [draftCategories, setDraftCategories] = useState<BudgetCategory[]>([]);

  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const [needsRefresh, setNeedsRefresh] = useState(false);
  const [review, setReview] = useState<Review | null>(null);
  const [reviewLoaded, setReviewLoaded] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveMessage, setSaveMessage] = useState<string | null>(null);
  const [categoryToDelete, setCategoryToDelete] = useState<{
    eventId: string;
    categoryId: string;
    name: string;
  } | null>(null);

  // Add Category form state.
  const [newCategoryName, setNewCategoryName] = useState("");
  const [showAddCategory, setShowAddCategory] = useState(false);
  const [editingTotal, setEditingTotal] = useState(false);
  const [savingTotal, setSavingTotal] = useState(false);
  const [newTotalBudget, setNewTotalBudget] = useState("");
  const [recalculationMode, setRecalculationMode] = useState<"recalculate" | "keep">("recalculate");

  const [confirmTotal, setConfirmTotal] = useState(false);
  const busy = loading || saving || savingTotal;
  const writeBlocked = busy || needsRefresh || Boolean(review);

  function reportAccess(error: unknown, reading = false): boolean {
    if (!(error instanceof BudgetRequestError) || (error.status !== 401 && error.status !== 403 && !(reading && error.status === 404))) return false;
    setBudgetData(null);
    setDraftCategories([]);
    setLoadError(error.message);
    setReview(null);
    setNeedsRefresh(false);
    if (error.status === 401) expireSession();
    return true;
  }

  async function loadBudget() {
    if (request.current) return;
    request.current = true;
    setLoading(true);
    setLoadError("");
    try {
      const updated = await fetchBudgetCategories(eventId, accountId);
      if (!mounted.current) return;
      let resolved = false;
      const resolvedIds = new Set<string>();
      if (review && "categoryId" in review && reviewCategoryWrite(updated, review)) {
        resolvedIds.add(review.categoryId);
        resolved = true;
      } else if (review && "deletedId" in review) {
        resolved = updated.categories.every(category => category.categoryId !== review.deletedId);
      } else if (review && "total" in review) {
        const { totalBudget, categories } = review.total;
        resolved = Number(updated.totalBudget) === Number(totalBudget) && updated.categories.length === categories.length &&
          categories.every(expected => updated.categories.some(category => category.categoryId === expected.categoryId &&
            Number(category.plannedAmount) === Number(expected.plannedAmount) &&
            Number(category.allocationPercentage) === Number(expected.allocationPercentage)));
      }
      setDraftCategories(budgetData ? reconcileBudgetDraft(budgetData, draftCategories, updated, resolvedIds) : updated.categories);
      setBudgetData(updated);
      setNeedsRefresh(false);
      if (review) {
        setReviewLoaded(true);
        if (resolved) {
          setReview(null);
          if ("total" in review) setEditingTotal(false);
          reloadDetails();
          setFeedback({ tone: "success", text: "We found your change in the budget. You can save any remaining edits." });
        } else {
          setFeedback({ tone: "warning", text: "We still can't confirm this change. Check your budget again or discard this edit before saving other changes." });
        }
      } else if (budgetData) {
        setFeedback({ tone: "success", text: "Budget refreshed." });
      }
    } catch (error) {
      if (!mounted.current || reportAccess(error, true)) return;
      if (budgetData) {
        setFeedback({ tone: "warning", text: "We couldn't refresh your budget. Your current changes are still here." });
      } else {
        setLoadError("We couldn't load your budget. Please try again.");
      }
    } finally {
      request.current = false;
      if (mounted.current) setLoading(false);
    }
  }

  useEffect(() => {
    mounted.current = true;
    void loadBudget();
    return () => { mounted.current = false; };
    // The keyed workspace remounts when the event or account changes.
  }, []);

  function discardUnconfirmed() {
    if (!review || !budgetData || request.current) return;
    if ("categoryId" in review) {
      const original = budgetData.categories.find(category => category.categoryId === review.categoryId);
      setDraftCategories(draftCategories.flatMap(category => category.categoryId !== review.categoryId ? [category] : original ? [original] : []));
    }
    if ("total" in review) setEditingTotal(false);
    setReview(null);
    setFeedback({ tone: "warning", text: "The unconfirmed change was removed from your edits. Any other edits are still here." });
  }

  async function refreshAfterWrite(saved: EventBudgetResponse, draft: BudgetCategory[], message: string, failure?: string) {
    try {
      const updated = await fetchBudgetCategories(eventId, accountId);
      if (!mounted.current) return;
      setBudgetData(updated);
      setDraftCategories(reconcileBudgetDraft(saved, draft, updated));
      setFeedback({ tone: failure ? "warning" : "success", text: message, retryRemaining: Boolean(failure) });
    } catch (error) {
      if (!mounted.current || reportAccess(error, true)) return;
      setNeedsRefresh(true);
      setFeedback({
        tone: "warning",
        text: failure
          ? "Some changes were saved. Your remaining changes are still here, but we couldn't refresh your budget."
          : message + " We couldn't refresh your budget.",
      });
    }
  }

  function writeFailure(error: unknown, pendingReview: Review, fallback: string) {
    if (error instanceof BudgetRequestError && error.uncertain) {
      setReview(pendingReview);
      setReviewLoaded(false);
      setFeedback({ tone: "warning", text: "We couldn't confirm whether your change was saved. Review your budget before trying again." });
    } else {
      setFeedback({
        tone: "error",
        text: error instanceof BudgetRequestError ? error.message : fallback,
        refresh: error instanceof BudgetRequestError && (error.status === 404 || error.status === 409),
      });
    }
  }

  // Update a category's percentage in local state.
  function updateAllocation(categoryId: string, percentage: string) {
    if (
      percentage !== "" &&
      (
        !/^\d{1,3}(\.\d{0,2})?$/.test(percentage) ||
        Number(percentage) > 100
      )
    ) {
      return;
    }

    setDraftCategories((previous) =>
      previous.map((category) =>
        category.categoryId === categoryId
          ? { ...category, allocationPercentage: percentage }
          : category
      )
    );

    setSaveMessage(null);
  }

  function updateCategoryName(
    categoryId: string,
    newName: string
  ) {
    if (newName.length > 100) {
      return;
    }

    setDraftCategories((previous) =>
      previous.map((category) =>
        category.categoryId === categoryId
          ? { ...category, name: newName }
          : category
      )
    );

    setSaveMessage(null);
  }

  // Add a new category locally. It is saved when Save Changes is clicked.
  function handleAddCategory() {
    const name = newCategoryName.trim();

    if (!name) {
      setSaveMessage("Please enter a category name.");
      return;
    }

    if (name.length > 100) {
      setSaveMessage("Category name must be 100 characters or less.");
      return;
    }

    if (
      draftCategories.some(
        (category) =>
          category.name.toLowerCase() === name.toLowerCase()
      )
    ) {
      setSaveMessage("A category with this name already exists.");
      return;
    }

    const newCategory: BudgetCategory = {
      categoryId: `new-${Date.now()}`,
      eventId: eventId ?? "",
      name,
      allocationPercentage: "0.00",
      plannedAmount: "0.00",
      sortOrder:
        Math.max(0, ...draftCategories.map((c) => c.sortOrder)) + 1,
    };

    setDraftCategories((previous) => [...previous, newCategory]);
    setNewCategoryName("");
    setShowAddCategory(false);
    setSaveMessage(null);
  }

  function handleDeleteCategory(categoryId: string) {
    const category = draftCategories.find(
      (item) => item.categoryId === categoryId
    );

    if (!category || writeBlocked) {
      return;
    }

    if (savingTotal) {
      setSaveMessage(
        "Please finish updating the total budget first."
      );
      return;
    }

    const hasUnsavedChanges =
      draftCategories.length !== (budgetData?.categories.length ?? 0) ||
      draftCategories.some((draft) => {
        const original = budgetData?.categories.find(
          (item) => item.categoryId === draft.categoryId
        );

        return (
          !original ||
          draft.name !== original.name ||
          draft.allocationPercentage !== original.allocationPercentage ||
          draft.sortOrder !== original.sortOrder
        );
      });

    if (
      !categoryId.startsWith("new-") &&
      hasUnsavedChanges
    ) {
      setSaveMessage(
        "Please save your category changes before deleting an existing category."
      );
      return;
    }

    // New categories do not exist in MySQL yet.
    if (categoryId.startsWith("new-")) {
      setDraftCategories((previous) =>
        previous.filter(
          (item) => item.categoryId !== categoryId
        )
      );

      setSaveMessage("Unsaved category removed.");
      return;
    }

    setCategoryToDelete({ eventId, categoryId, name: category.name });
  }

  function closeDeleteDialog() {
    if (!request.current) {
      setCategoryToDelete(null);
    }
  }

  async function confirmDeleteCategory() {
    if (!categoryToDelete || !budgetData || writeBlocked || request.current) return;
    const { categoryId } = categoryToDelete;
    request.current = true;
    setSaving(true);
    setFeedback(null);
    setSaveMessage(null);
    try {
      await removeBudgetCategory(eventId, categoryId, accountId);
      if (!mounted.current) return;
      const categories = budgetData.categories.filter(item => item.categoryId !== categoryId);
      const saved = { ...budgetData, categories };
      setBudgetData(saved);
      setDraftCategories(categories);
      setCategoryToDelete(null);
      await refreshAfterWrite(saved, categories, "Budget category deleted.");
    } catch (error) {
      if (mounted.current) {
        setCategoryToDelete(null);
        if (!reportAccess(error)) writeFailure(error, { deletedId: categoryId }, "We couldn't delete this category. Please try again.");
      }
    } finally {
      request.current = false;
      if (mounted.current) setSaving(false);
    }
  }

  const realTotal = Number(budgetData?.totalBudget ?? 0);
  const totalCents = Math.round(realTotal * 100);

  const realAllocatedCents = draftCategories.reduce(
    (sum, category) =>
      sum + calculatePlannedCents(
        totalCents,
        category.allocationPercentage
      ),
    0
  );

  const realAllocated = realAllocatedCents / 100;
  const realUnallocated = (totalCents - realAllocatedCents) / 100;

  const realAllocationPercent = draftCategories.reduce(
    (sum, category) =>
      sum + Number(category.allocationPercentage ?? 0),
    0
  );

  const isOverAllocated =
    Math.round(realAllocationPercent * 100) > 10000 ||
    realAllocatedCents > totalCents;

  const budgetPreview = editingTotal ? calculateNewBudget() : null;

  function handleEditTotalBudget() {
    if (!budgetData || writeBlocked) return;

    setNewTotalBudget(budgetData.totalBudget);
    setRecalculationMode("recalculate");
    setEditingTotal(true);
    setSaveMessage(null);
  }

  function calculateNewBudget() {
    if (!budgetData) return null;

    const value = newTotalBudget.trim();

    // MySQL supports a maximum of two decimal places.
    if (!/^(0|[1-9]\d{0,9})(\.\d{1,2})?$/.test(value)) {
      return null;
    }

    const newTotalCents = Math.round(Number(value) * 100);

    const updatedCategories = draftCategories.map((category) => {
      const oldPlannedCents = Math.round(
        Number(category.plannedAmount) * 100
      );

      if (recalculationMode === "recalculate") {
        // Keep percentages; calculate amounts from the new total.
        const plannedCents = calculatePlannedCents(
          newTotalCents,
          category.allocationPercentage
        );

        return {
          ...category,
          newPercentage: Number(category.allocationPercentage ?? 0),
          newAmount: plannedCents / 100,
        };
      }

      // Keep existing planned amounts; calculate new percentages.
      const newPercentage =
        newTotalCents > 0
          ? (oldPlannedCents / newTotalCents) * 100
          : oldPlannedCents === 0
            ? 0
            : NaN;

      return {
        ...category,
        newPercentage,
        newAmount: oldPlannedCents / 100,
      };
    });

    const totalAllocated = updatedCategories.reduce(
      (sum, category) =>
        sum + Math.round(category.newAmount * 100),
      0
    );

    return {
      newTotal: newTotalCents / 100,
      categories: updatedCategories,
      allocated: totalAllocated / 100,
      unallocated: (newTotalCents - totalAllocated) / 100,
    };
  }

  function validateBudgetPreview(): string | null {
    if (!budgetData || !eventId) {
      return "Please select an event first.";
    }

    if (!canEditTotalBudget) {
      return "Only the event owner can change the total budget.";
    }

    const preview = calculateNewBudget();

    if (!preview) {
      return "Please enter a valid total budget.";
    }

    if (preview.unallocated < 0) {
      return "Category amounts cannot exceed the total budget.";
    }

    if (
      draftCategories.some(
        (category) =>
          category.allocationPercentage === null ||
          category.allocationPercentage === ""
      )
    ) {
      return "Please complete all category percentages first.";
    }

    // Percentages are stored with a maximum of 2 decimal places.
    const newTotalCents = Math.round(preview.newTotal * 100);

    for (const category of preview.categories) {
      if (
        !Number.isFinite(category.newPercentage) ||
        category.newPercentage < 0 ||
        category.newPercentage > 100
      ) {
        return `Invalid allocation for "${category.name}".`;
      }

      const roundedPercentage =
        Math.round(category.newPercentage * 100) / 100;

      const calculatedCents = calculatePlannedCents(
        newTotalCents,
        roundedPercentage.toFixed(2)
      );

      const expectedCents = Math.round(
        category.newAmount * 100
      );

      if (Math.abs(calculatedCents - expectedCents) > 1) {
        return (
          `The amount for "${category.name}" cannot be preserved ` +
          "accurately using two-decimal percentages. " +
          "Choose Recalculate planned amounts or adjust the total."
        );
      }
    }

    return null;
  }

  async function handleSaveTotalBudget(confirmed = false) {
    if (!budgetData || writeBlocked || request.current) {
      return;
    }

    // The event owner is the only user allowed to change the total.
    if (!canEditTotalBudget) {
      setSaveMessage(
        "Only the event owner can change the total budget."
      );
      return;
    }

    // Do not overwrite unsaved category edits.
    const hasUnsavedChanges =
      draftCategories.length !== budgetData.categories.length ||
      draftCategories.some((category, index) => {
        const original = budgetData.categories[index];

        return (
          !original ||
          category.categoryId !== original.categoryId ||
          category.name !== original.name ||
          category.sortOrder !== original.sortOrder ||
          category.allocationPercentage !==
          original.allocationPercentage
        );
      });

    if (hasUnsavedChanges) {
      setSaveMessage(
        "Please save your category changes before updating the total budget."
      );
      return;
    }

    const validationError = validateBudgetPreview();

    if (validationError) {
      setSaveMessage(validationError);
      return;
    }

    const preview = calculateNewBudget();

    if (!preview) {
      setSaveMessage("Enter a valid total budget before saving.");
      return;
    }

    if (!confirmed) {
      setConfirmTotal(true);
      return;
    }
    request.current = true;
    setSavingTotal(true);
    setFeedback(null);
    setSaveMessage(null);
    const total: BudgetTotalUpdateInput = {
      totalBudget: preview.newTotal.toFixed(2),
      categories: preview.categories.map(category => ({
        categoryId: category.categoryId,
        allocationPercentage: category.newPercentage.toFixed(2),
        plannedAmount: category.newAmount.toFixed(2),
      })),
    };
    try {
      await saveTotalBudget(eventId, total, accountId);
      if (!mounted.current) return;
      const categories = budgetData.categories.map(category => ({
        ...category, ...total.categories.find(update => update.categoryId === category.categoryId),
      }));
      const saved = { ...budgetData, categories, totalBudget: total.totalBudget };
      setBudgetData(saved);
      setDraftCategories(categories);
      reloadDetails();
      setEditingTotal(false);
      setConfirmTotal(false);
      await refreshAfterWrite(saved, categories, "Your total budget and allocations were saved.");
    } catch (error) {
      if (mounted.current) {
        setConfirmTotal(false);
        if (!reportAccess(error)) writeFailure(error, { total }, "We couldn't save your total budget. Please try again.");
      }
    } finally {
      request.current = false;
      if (mounted.current) setSavingTotal(false);
    }
  }

  // Save new and edited categories through the backend API.
  async function handleSaveChanges() {
    if (!budgetData || writeBlocked || request.current) {
      return;
    }

    if (isOverAllocated) {
      setSaveMessage("Total allocation cannot exceed 100%.");
      return;
    }

    if (draftCategories.some((category) =>
      category.allocationPercentage === null ||
      category.allocationPercentage === "" ||
      !Number.isFinite(Number(category.allocationPercentage)) ||
      Number(category.allocationPercentage) < 0
    )
    ) {
      setSaveMessage("Please enter a valid percentage for every category.");
      return;
    }

    const categoryNames = draftCategories.map(
      (category) => category.name.trim()
    );

    if (categoryNames.some((name) => name.length === 0 || name.length > 100)) {
      setSaveMessage(
        "Category names must contain between 1 and 100 characters."
      );
      return;
    }

    if (new Set(categoryNames.map((name) => name.toLowerCase())).size !== categoryNames.length) {
      setSaveMessage("Category names must be unique.");
      return;
    }

    request.current = true;
    setSaving(true);
    setFeedback(null);
    setSaveMessage(null);

    try {
      const result = await saveCategoryChanges(budgetData, draftCategories, accountId, () => mounted.current);
      if (!mounted.current) return;
      const { count, failure, budget, draft } = result;
      setBudgetData(budget);
      setDraftCategories(draft);
      if (failure && reportAccess(failure.error)) return;
      if (failure && (!(failure.error instanceof BudgetRequestError) || failure.error.uncertain)) {
        setReview(failure.write);
        setReviewLoaded(false);
        setFeedback({ tone: "warning", text: count
          ? "Some changes were saved. We couldn't confirm the next change. Review your budget before trying again."
          : "We couldn't confirm whether your changes were saved. Review your budget before trying again." });
        return;
      }
      if (failure && count === 0) {
        writeFailure(failure.error, failure.write, "We couldn't save your changes. Please try again.");
        return;
      }
      if (count === 0) {
        setFeedback({ tone: "success", text: "Your budget is already up to date." });
        return;
      }
      await refreshAfterWrite(budget, draft, failure
        ? "Some changes were saved. Your remaining changes are still here."
        : "Budget changes saved successfully.", failure ? "partial" : undefined);
    } finally {
      request.current = false;
      if (mounted.current) setSaving(false);
    }
  }

  return (
    <>
      <PageHeader page="budget" />

      {loading && !budgetData ? (
        <LoadingState label="Loading your budget..." />
      ) : loadError && !budgetData ? (
        <ErrorState message={loadError} onRetry={() => void loadBudget()} />
      ) : budgetData ? (
        <>
          <div
            className={`budget-overview ${editingTotal ? "budget-overview--editing" : ""}`}
          >

            <Card>
              <span>Total event budget</span>

              <strong>${formatMoney(realTotal)}</strong>

              {!editingTotal ? (
                canEditTotalBudget ? (
                  <Button
                    variant="secondary"
                    disabled={writeBlocked}
                    onClick={handleEditTotalBudget}
                  >
                    Edit total budget
                  </Button>
                ) : (
                  <small>
                    Only the event owner can edit the total budget.
                  </small>
                )
              ) : (
                <div className="budget-edit">
                  <label htmlFor="new-total-budget">
                    New total budget ($)
                  </label>

                  <input
                    id="new-total-budget"
                    type="number"
                    min="0"
                    max="9999999999.99"
                    step="0.01"
                    value={newTotalBudget}
                    disabled={writeBlocked}
                    onChange={(event) =>
                      setNewTotalBudget(event.target.value)
                    }
                  />

                  <p>How should category allocations change?</p>

                  <label>
                    <input
                      type="radio"
                      name="recalculation-mode"
                      disabled={writeBlocked}
                      checked={recalculationMode === "recalculate"}
                      onChange={() => setRecalculationMode("recalculate")}
                    />
                    Recalculate planned amounts (keep percentages)
                  </label>

                  <label>
                    <input
                      type="radio"
                      name="recalculation-mode"
                      disabled={writeBlocked}
                      checked={recalculationMode === "keep"}
                      onChange={() => setRecalculationMode("keep")}
                    />
                    Keep planned amounts (recalculate percentages)
                  </label>

                  {budgetPreview ? (
                    <div className="budget-preview">
                      <h4>Budget Preview</h4>

                      <p>
                        New total: ${formatMoney(budgetPreview.newTotal)}
                      </p>

                      <p>
                        Allocated: ${formatMoney(budgetPreview.allocated)}
                      </p>

                      <p>
                        Unallocated: ${formatMoney(budgetPreview.unallocated)}
                      </p>

                      <div className="budget-table table-wrap">
                        <table>
                          <thead>
                            <tr>
                              <th>Category</th>
                              <th>New %</th>
                              <th>New Amount</th>
                            </tr>
                          </thead>

                          <tbody>
                            {budgetPreview.categories.map((category) => (
                              <tr key={category.categoryId}>
                                <td>{category.name}</td>
                                <td>
                                  {Number.isFinite(category.newPercentage)
                                    ? `${category.newPercentage.toFixed(2)}%`
                                    : "N/A"}
                                </td>
                                <td>${formatMoney(category.newAmount)}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>

                      {budgetPreview.unallocated < 0 && (
                        <p role="alert" className="negative">
                          Categories exceed the new total budget.
                        </p>
                      )}
                    </div>
                  ) : (
                    <p role="alert">
                      Enter a valid total budget between $0 and
                      $9,999,999,999.99.
                    </p>
                  )}

                  <Button
                    variant="primary"
                    disabled={writeBlocked}
                    onClick={() => {
                      void handleSaveTotalBudget();
                    }}
                  >
                    {savingTotal ? "Saving budget..." : "Save total budget"}
                  </Button>

                  <Button
                    variant="secondary"
                    disabled={busy}
                    onClick={() => {
                      setEditingTotal(false);
                    }}
                  >
                    Cancel
                  </Button>
                </div>
              )}
            </Card>

            <Card>
              <span>Allocated</span>
              <strong>${formatMoney(realAllocated)}</strong>
              <small>{realAllocationPercent.toFixed(2)}% allocated</small>
            </Card>

            <Card className="remaining-card">
              <span>Unallocated</span>
              <strong>${formatMoney(realUnallocated)}</strong>
              <small>
                {isOverAllocated
                  ? "Budget is over-allocated"
                  : "Available for allocation"}
              </small>
            </Card>
          </div>

          <Card>
            <div className="card-head">
              <div>
                <h3>Category allocations</h3>
                <p>
                  Edit percentages to customize your event budget.
                </p>
              </div>

              <Badge tone={isOverAllocated ? "warning" : "success"}>
                {isOverAllocated
                  ? "Over-allocated"
                  : "Within budget"}
              </Badge>
            </div>

            {/* Add Category button and form */}
            <Button
              variant="secondary"
              disabled={writeBlocked}
              onClick={() => setShowAddCategory(!showAddCategory)}
            >
              {showAddCategory ? "Cancel" : "Add category"}
            </Button>

            {showAddCategory && (
              <div className="budget-add-category">
                <input
                  type="text"
                  placeholder="Category name"
                  aria-label="New category name"
                  disabled={writeBlocked}
                  value={newCategoryName}
                  onChange={(event) =>
                    setNewCategoryName(event.target.value)
                  }
                />

                <Button disabled={writeBlocked} onClick={handleAddCategory}>
                  Add
                </Button>
              </div>
            )}

            {/* Budget category table */}
            <div className="budget-table table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Category</th>
                    <th>Allocation %</th>
                    <th>Planned Amount</th>
                    <th>Actions</th>
                  </tr>
                </thead>

                <tbody>
                  {draftCategories.map((category) => {
                    const amountCents = calculatePlannedCents(
                      totalCents,
                      category.allocationPercentage
                    );

                    return (
                      <tr key={category.categoryId}>
                        <td>
                          <input
                            type="text"
                            maxLength={100}
                            aria-label={`Edit ${category.name} name`}
                            value={category.name}
                            disabled={writeBlocked}
                            onChange={(event) =>
                              updateCategoryName(
                                category.categoryId,
                                event.target.value
                              )
                            }
                          />
                        </td>

                        <td>
                          <input
                            type="number"
                            min="0"
                            max="100"
                            step="0.01"
                            aria-label={`${category.name} percentage`}
                            value={category.allocationPercentage ?? ""}
                            disabled={writeBlocked}
                            onChange={(event) =>
                              updateAllocation(
                                category.categoryId,
                                event.target.value
                              )
                            }
                          />
                          %
                        </td>
                        <td>
                          ${formatMoney(amountCents / 100)}
                        </td>

                        <td>
                          <Button
                            variant="danger"
                            disabled={writeBlocked}
                            onClick={() => handleDeleteCategory(category.categoryId)}
                          >
                            Delete
                          </Button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {isOverAllocated && (
              <p role="alert" className="negative">
                Your category allocations exceed 100%.
                Reduce them before saving.
              </p>
            )}

            <div className="table-footer">
              <span>
                Edit category allocations, then click Save changes.
              </span>

              <Button
                variant="secondary"
                disabled={writeBlocked}
                onClick={() => {
                  void handleSaveChanges();
                }}
              >
                {saving ? "Saving..." : feedback?.retryRemaining ? "Retry remaining changes" : "Save changes"}
              </Button>
            </div>

            {saveMessage && <p className="guest-form-error" role="alert">{saveMessage}</p>}
            {feedback && (
              <div className={feedback.tone === "warning" ? "inline-warning" : feedback.tone === "error" ? "guest-form-error" : "budget-notification"}
                role={feedback.tone === "error" ? "alert" : "status"}>
                {feedback.tone === "success" && <span className="budget-notification-icon" aria-hidden="true">✓</span>}
                <span>{feedback.text}</span>
                {(review || needsRefresh || feedback.refresh) && <Button variant="secondary" disabled={busy} onClick={() => void loadBudget()}>
                  {loading ? "Refreshing..." : review ? "Review budget" : "Refresh budget"}
                </Button>}
                {review && reviewLoaded && <Button variant="ghost" disabled={busy} onClick={discardUnconfirmed}>Discard this change</Button>}
              </div>
            )}
          </Card>

          {confirmTotal && (
            <Modal title="Change the total budget?" descriptionId="budget-total-confirmation"
              onClose={() => { if (!request.current) setConfirmTotal(false); }}
              footer={<>
                <Button variant="secondary" disabled={busy} onClick={() => setConfirmTotal(false)}>Cancel</Button>
                <Button disabled={busy} onClick={() => void handleSaveTotalBudget(true)}>{savingTotal ? "Saving..." : "Save total budget"}</Button>
              </>}>
              <p id="budget-total-confirmation">Change the total budget to ${formatMoney(Number(newTotalBudget))} and save the category allocations shown in your preview?</p>
            </Modal>
          )}
          {categoryToDelete?.eventId === eventId && (
            <Modal
              title="Delete budget category?"
              descriptionId="budget-category-confirmation"
              onClose={closeDeleteDialog}
              footer={
                <>
                  <Button
                    type="button"
                    variant="secondary"
                    disabled={saving}
                    onClick={closeDeleteDialog}
                  >
                    Cancel
                  </Button>
                  <Button
                    type="button"
                    variant="danger"
                    disabled={saving || savingTotal}
                    onClick={() => { void confirmDeleteCategory(); }}
                  >
                    {saving ? "Deleting..." : "Delete category"}
                  </Button>
                </>
              }
            >
              <p><strong>{categoryToDelete.name}</strong></p>
              <p id="budget-category-confirmation">
                Are you sure you want to delete this budget category? This action cannot be undone.
              </p>
            </Modal>
          )}
        </>
      ) : (
        <Card>
          <p>No budget data available.</p>
        </Card>
      )}
    </>
  );
}
