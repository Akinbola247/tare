export const REVIEW_EVENTS = ["review_started", "review_returned", "review_completed", "review_exported"] as const;
export type ReviewEvent = typeof REVIEW_EVENTS[number];
export type UsageEvent = ReviewEvent | "records_exported" | "card_demo_started" | "reserve_confirmed";

const LAST_REVIEW = "tare-review-last-day";

/** Reports that an event happened. Sends only the event name and never interrupts the review. */
export function reportReview(event: ReviewEvent) {
  void fetch("/api/usage", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ event }), keepalive: true,
  }).catch(() => {});
}

/** The last review date stays in this browser, so returning visits can be counted without an identifier. */
export function reportReviewStart() {
  reportReview("review_started");
  try {
    const today = new Date().toISOString().slice(0, 10);
    const last = localStorage.getItem(LAST_REVIEW);
    if (last && last < today) reportReview("review_returned");
    localStorage.setItem(LAST_REVIEW, today);
  } catch { /* storage may be unavailable */ }
}
