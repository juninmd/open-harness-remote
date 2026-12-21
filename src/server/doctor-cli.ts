#!/usr/bin/env bun
/**
 * CLI wrapper around GET /api/doctor.
 *
 * Requires HARNESS_PUBLIC_URL and either HARNESS_API_TOKEN (Bearer) or
 * HARNESS_SESSION_COOKIE (the `harness_session` cookie value). The report only
 * contains booleans, counts and versions.
 */
import { formatDoctorReport, type OpenCodeDoctorReport } from "./opencode-doctor";

export type DoctorCliOptions = {
  origin: string;
  apiToken?: string;
  sessionCookie?: string;
  fetchImpl?: typeof fetch;
};

export async function fetchDoctorReport(options: DoctorCliOptions): Promise<OpenCodeDoctorReport> {
  const headers = new Headers({ Accept: "application/json" });
  if (options.apiToken) headers.set("Authorization", `Bearer ${options.apiToken}`);
  if (options.sessionCookie) headers.set("Cookie", `harness_session=${options.sessionCookie}`);
  const response = await (options.fetchImpl ?? fetch)(`${options.origin.replace(/\/+$/, "")}/api/doctor`, {
    headers,
    redirect: "error",
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) {
    const payload = await response.json().catch(() => null) as { error?: unknown } | null;
    const message = typeof payload?.error === "string" ? payload.error : `HTTP ${response.status}`;
    throw new Error(`Diagnóstico indisponível: ${message}`);
  }
  return await response.json() as OpenCodeDoctorReport;
}

export function doctorExitCode(report: OpenCodeDoctorReport): number {
  return report.checks.some(item => item.status === "error") ? 1 : 0;
}

if (import.meta.main) {
  const origin = process.env.HARNESS_PUBLIC_URL?.trim();
  const apiToken = process.env.HARNESS_API_TOKEN?.trim();
  const sessionCookie = process.env.HARNESS_SESSION_COOKIE?.trim();
  if (!origin || (!apiToken && !sessionCookie)) {
    console.error("Configure HARNESS_PUBLIC_URL e HARNESS_API_TOKEN ou HARNESS_SESSION_COOKIE.");
    process.exit(2);
  }
  try {
    const report = await fetchDoctorReport({ origin, apiToken, sessionCookie });
    console.log(formatDoctorReport(report));
    process.exit(doctorExitCode(report));
  } catch (failure) {
    console.error(failure instanceof Error ? failure.message : "Falha ao consultar o diagnóstico.");
    process.exit(2);
  }
}
