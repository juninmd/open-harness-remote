import type { AutomationSession } from "./pr-automation";
import type { AutoReviewState } from "./pr-automation-state";
import type { PrReviewRunner, ReviewPolicyOptions, ValidationStatus } from "./pr-review";

const MAX_ATTEMPTS = 3;
const MAX_POSTS = 3;
const RETRY_MS = 5 * 60_000;

export type AutoReviewInput = {
  session: AutomationSession;
  headSha: string;
  validationStatus: ValidationStatus;
  policy?: ReviewPolicyOptions;
  now: number;
  diff(): Promise<string>;
  /** Called as soon as something was posted, so a crash right after cannot post it again. */
  save(state: AutoReviewState): Promise<void>;
  onFailure(message: string): Promise<void>;
};

/**
 * Reviews each commit with the model once, posts the result once, and posts again only when a later CI result makes
 * the same review approvable.
 */
export async function runAutoReview(
  reviewer: PrReviewRunner, previous: AutoReviewState | undefined, input: AutoReviewInput,
): Promise<AutoReviewState> {
  const state: AutoReviewState = previous?.headSha === input.headSha
    ? { ...previous }
    : { headSha: input.headSha, attempts: 0, retryAt: 0, posts: 0, published: false, approved: false };
  const target = { ...input.session };
  if (!state.result) {
    if (state.attempts >= MAX_ATTEMPTS || input.now < state.retryAt) return state;
    try {
      const result = await reviewer.analyze({ target, headSha: input.headSha, diff: input.diff });
      if (!result) return state;
      state.result = result;
    } catch (failure) {
      state.attempts += 1;
      state.retryAt = input.now + state.attempts * RETRY_MS;
      const reason = failure instanceof Error ? failure.message : "failed";
      console.warn(`PR review [${input.session.id}]: ${reason}`);
      await input.save(state);
      if (state.attempts === MAX_ATTEMPTS) await input.onFailure(reason);
      return state;
    }
    // The model call is the expensive part: keep it even when posting fails.
    await input.save(state);
  }
  const review = { target, review: state.result, validationStatus: input.validationStatus, policy: input.policy };
  const decision = reviewer.decide(review);
  const wanted = state.published ? decision.approved && !state.approved : true;
  if (!wanted || state.posts >= MAX_POSTS) return state;
  state.posts += 1;
  if (await reviewer.publish({ ...review, decision })) {
    state.published = true;
    state.approved = decision.approved;
    state.posts = 0;
  }
  await input.save(state);
  return state;
}
