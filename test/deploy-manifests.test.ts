import { expect, test } from "bun:test";

const documents = Bun.YAML.parse(await Bun.file(new URL("../deploy/kubernetes.yaml", import.meta.url)).text()) as any[];
const find = (kind: string, name: string) => documents.find(item => item?.kind === kind && item.metadata?.name === name);

test("session pods accept no inbound traffic (the manager uses exec and port-forward through the API server)", () => {
  const policy = find("NetworkPolicy", "session-default-deny-ingress");
  expect(policy.metadata.namespace).toBe("harness-sessions");
  expect(policy.spec.podSelector).toEqual({});
  expect(policy.spec.policyTypes).toEqual(["Ingress"]);
  expect(policy.spec.ingress).toBeUndefined();
});

test("session egress reaches DNS, the manager callback and the public internet, but not private ranges or the metadata service", () => {
  const policy = find("NetworkPolicy", "session-restricted-egress");
  expect(policy.metadata.namespace).toBe("harness-sessions");
  expect(policy.spec.policyTypes).toEqual(["Egress"]);
  const [dns, manager, internet] = policy.spec.egress;
  expect(dns.ports.map((port: any) => `${port.protocol}/${port.port}`).sort()).toEqual(["TCP/53", "UDP/53"]);
  expect(manager.to[0].namespaceSelector.matchLabels["kubernetes.io/metadata.name"]).toBe(find("Deployment", "harness-remote").metadata.namespace);
  expect(manager.ports).toEqual([{ protocol: "TCP", port: 3000 }]);
  expect(internet.to[0].ipBlock.cidr).toBe("0.0.0.0/0");
  for (const range of ["10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", "100.64.0.0/10", "169.254.0.0/16", "168.63.129.16/32", "0.0.0.0/8"]) {
    expect(internet.to[0].ipBlock.except).toContain(range);
  }
  expect(internet.ports).toBeUndefined();
});

test("the manager callback rule matches the manager pod label and container port", () => {
  const deployment = find("Deployment", "harness-remote");
  const labels = deployment.spec.template.metadata.labels;
  const rule = find("NetworkPolicy", "session-restricted-egress").spec.egress[1].to[0];
  expect(labels).toMatchObject(rule.podSelector.matchLabels);
  const port = deployment.spec.template.spec.containers[0].ports.find((item: any) => item.name === "http");
  expect(port.containerPort).toBe(3000);
});

test("the sessions namespace has a hard quota behind the admission limits", () => {
  const quota = find("ResourceQuota", "harness-sessions");
  expect(quota.metadata.namespace).toBe("harness-sessions");
  expect(Object.keys(quota.spec.hard)).toEqual(expect.arrayContaining(["pods", "persistentvolumeclaims", "requests.storage", "limits.cpu", "limits.memory"]));
});
