import { expect, test } from "bun:test";
import { Kubernetes } from "../src/server/kubernetes";

function stubbed(uids: { current: string }) {
  const kube = new Kubernetes("harness") as any;
  const calls: string[] = [];
  kube.kubectl = async (args: string[]) => {
    calls.push(args[0] === "exec" && args.includes("cat") ? "password" : args[0] === "exec" ? "curl" : args[0]);
    if (args[0] === "get") {
      return JSON.stringify({
        metadata: { name: "session-s1", uid: uids.current, labels: { "harness-remote/session": "s1" } },
        status: { conditions: [{ type: "Ready", status: "True" }] },
      });
    }
    if (args.includes("cat")) return "secret-password";
    return "200\n{\"ok\":true}";
  };
  return { kube, calls };
}

test("openCode reads the executor password once per pod and still verifies the pod on every call", async () => {
  const uid = { current: "pod-a" };
  const { kube, calls } = stubbed(uid);
  await kube.openCode("s1", "pod-a", "/api/session");
  expect(calls).toEqual(["get", "password", "get", "curl"]);
  calls.length = 0;
  await kube.openCode("s1", "pod-a", "/api/session");
  await kube.openCode("s1", "pod-a", "/api/session");
  // Pod uid is still verified (get) but the password is not re-read nor the pod re-confirmed.
  expect(calls).toEqual(["get", "curl", "get", "curl"]);
});

test("openCode re-reads the password when the pod is replaced", async () => {
  const uid = { current: "pod-a" };
  const { kube, calls } = stubbed(uid);
  await kube.openCode("s1", "pod-a", "/x");
  uid.current = "pod-b";
  calls.length = 0;
  await kube.openCode("s1", "pod-b", "/x");
  expect(calls).toEqual(["get", "password", "get", "curl"]);
});

test("openCode rejects a stale pod uid before touching the credential", async () => {
  const uid = { current: "pod-b" };
  const { kube, calls } = stubbed(uid);
  await expect(kube.openCode("s1", "pod-a", "/x")).rejects.toThrow("executor has changed");
  expect(calls).toEqual(["get"]);
});
