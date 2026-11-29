import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { Button, Card, Icon } from "../../components/ui";
import { EmptyState, LoadingState, PageHeader } from "../../components/page";
import { pagePath } from "../../routes/navigation";
import { useEventAlerts } from "./useEventAlerts";

export function Alerts() {
  const navigate = useNavigate();
  const { alerts, unreadCount, loading, error, refresh, markRead, markAllRead } = useEventAlerts();
  const [showPayments, setShowPayments] = useState(true);
  const [showBudgets, setShowBudgets] = useState(true);

  const visibleAlerts = alerts.filter((a) => {
    if (a.kind === "payment" && !showPayments) return false;
    if (a.kind === "budget" && !showBudgets) return false;
    return true;
  });

  return (
    <>
      <PageHeader
        page="alerts"
        action={
          <Button variant="ghost" disabled={unreadCount === 0} onClick={markAllRead}>
            Mark all as read
          </Button>
        }
      />
      <div className="alert-layout">
        <div className="alert-list">
          {loading ? (
            <LoadingState label="Checking payments and budgets..." />
          ) : error ? (
            <div role="alert">
              <EmptyState
                title="Unable to load alerts"
                message={error}
                action={<Button onClick={refresh}>Try again</Button>}
              />
            </div>
          ) : visibleAlerts.length === 0 ? (
            <EmptyState
              title="You're all caught up"
              message={
                alerts.length === 0
                  ? "No unpaid payments due within 7 days or categories over budget for this event."
                  : "All matching alerts are hidden by your filter toggles."
              }
            />
          ) : (
            visibleAlerts.map((a) => (
              <Card className={`alert-item ${a.unread ? "unread" : ""}`} key={a.id}>
                <div className={`stat-icon ${a.tone}`}>
                  <Icon name={a.icon} />
                </div>
                <div>
                  <div>
                    <h3>{a.title}</h3>
                    <span>{a.date}</span>
                  </div>
                  <p>{a.body}</p>
                  <button
                    type="button"
                    className="text-link"
                    onClick={() => {
                      markRead(a.id);
                      navigate(pagePath(a.targetPage));
                    }}
                  >
                    {a.action} <Icon name="arrow" size={14} />
                  </button>
                </div>
                {a.unread ? (
                  <button
                    type="button"
                    className="icon-btn"
                    aria-label="Mark alert as read"
                    title="Mark as read"
                    onClick={() => markRead(a.id)}
                  >
                    <Icon name="check" />
                  </button>
                ) : (
                  <span aria-hidden="true" />
                )}
              </Card>
            ))
          )}
        </div>
        <Card className="alert-settings">
          <h3>Alert filters</h3>
          <p>
            Event owners also receive a daily morning email for payments due within 7 days and
            categories over budget.
          </p>
          <label className="settings-toggle">
            <span>Payment due dates</span>
            <input
              type="checkbox"
              checked={showPayments}
              onChange={(e) => setShowPayments(e.target.checked)}
            />
          </label>
          <label className="settings-toggle">
            <span>Budget overspending</span>
            <input
              type="checkbox"
              checked={showBudgets}
              onChange={(e) => setShowBudgets(e.target.checked)}
            />
          </label>
        </Card>
      </div>
    </>
  );
}
