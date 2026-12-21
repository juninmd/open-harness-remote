import type { SessionFailureCode } from "../shared/failure-codes";

export interface FailureContext {
  message: string;
  timedOut?: boolean;
  cancelled?: boolean;
}

/**
 * Classifies an executor/provisioning failure at the boundary. Stored with the
 * session so the UI can say what to fix instead of repeating a generic line.
 */
export function classifyFailure(context: FailureContext): SessionFailureCode {
  if (context.cancelled) return "unknown";
  if (context.timedOut) return "timeout";

  const message = context.message.toLowerCase();
  if (/imagepull|errimagepull|imagepullbackoff|pull access denied|manifest unknown|failed to pull/.test(message)) {
    return "image_pull";
  }
  if (/unschedulable|failedscheduling|insufficient (?:cpu|memory)|no nodes available|didn't match pod's node affinity/.test(message)) {
    return "unschedulable";
  }
  if (/createcontainerconfigerror|secret .*not found|credential|unauthorized|forbidden|invalid token|token (?:expired|revoked|invalid)|authentication (?:failed|required)|401|403/.test(message)) {
    return "credential";
  }
  if (/timed out|timeout|deadline exceeded/.test(message)) return "timeout";
  if (/workspace|local change|untracked|unpublished|branch/.test(message)) return "workspace";
  if (/kubectl|provision|pod creation|failed to create|kubernetes|executor/.test(message)) return "provisioning";
  return "unknown";
}

/** Extracts a classification hint from the pod waiting/scheduling status exposed by Kubernetes. */
export function podFailureHint(pod: {
  phase?: string;
  waitingReason?: string;
  waitingMessage?: string;
  schedulingReason?: string;
  schedulingMessage?: string;
}): { code: SessionFailureCode; message: string } | undefined {
  const benign = /^(?:ContainerCreating|PodInitializing|Pending|Running)$/i;
  const waiting = pod.waitingReason && !benign.test(pod.waitingReason) ? pod.waitingReason : undefined;
  const scheduling = pod.schedulingReason && !benign.test(pod.schedulingReason) ? pod.schedulingReason : undefined;
  const reason = waiting || scheduling;
  const detail = waiting ? pod.waitingMessage : scheduling ? pod.schedulingMessage : "";
  if (pod.phase !== "Failed" && !reason) return undefined;
  const combined = `${reason ?? ""} ${detail ?? ""}`.trim();
  const code = classifyFailure({ message: combined || "pod failed" });
  const label = reason ? `${reason}${detail ? `: ${detail}` : ""}` : detail || "pod encerrado com erro";
  return { code, message: `O pod do executor não iniciou: ${label}.` };
}
