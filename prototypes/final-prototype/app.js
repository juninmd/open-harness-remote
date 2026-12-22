const routes = ["overview", "thread", "split", "diff", "prs", "providers", "mobile"];
const routeKeys = { Digit1: "overview", Digit2: "thread", Digit3: "split", Digit4: "diff", Digit5: "prs", Digit6: "providers", Digit7: "mobile" };
const models = ["opencode-go/kimi-k2.5", "cloud/deepseek-v4-flash", "openai/gpt-5", "mock/echo"];
let modelIndex = 0;
let toastTimer;

function escapeHtml(value) {
  const holder = document.createElement("span");
  holder.textContent = value;
  return holder.innerHTML;
}

const workspaces = {
  checkout: { project: "acme/storefront", title: "Revisar fluxo de checkout", branch: "fix/checkout-a11y", model: "opencode-go/kimi-k2.5" },
  oauth: { project: "acme/api", title: "Migrar autenticação", branch: "harness/oauth-migration", model: "cloud/deepseek-v4-flash" },
  remote: { project: "acme/harness-remote", title: "Protótipo final", branch: "feat/final-prototype", model: "openai/gpt-5" },
  billing: { project: "acme/billing", title: "Corrigir billing", branch: "harness/billing-tests", model: "opencode-go/kimi-k2.5" },
};

const diffs = {
  form: {
    title: "src/checkout/AddressForm.tsx",
    lines: [
      ["ctx", "  const [error, setError] = useState<string>();"],
      ["ctx", "  const firstField = useRef<HTMLInputElement>(null);"],
      ["del", "-  return <form aria-label=\"Endereço\">"],
      ["add", "+  return <form aria-label=\"Endereço de entrega\">"],
      ["add", "+    <p id=\"cep-help\">Formato esperado: 00000-000</p>"],
      ["ctx", "      <input"],
      ["del", "-        aria-invalid={Boolean(error)}"],
      ["add", "+        aria-invalid={Boolean(error)}"],
      ["add", "+        aria-describedby={error ? 'cep-error cep-help' : 'cep-help'}"],
      ["ctx", "      />"],
      ["add", "+      {error && <span id=\"cep-error\" role=\"alert\">{error}</span>}"],
    ],
  },
  validators: {
    title: "src/checkout/validators.ts",
    lines: [
      ["ctx", "export function validatePostalCode(value: string) {"],
      ["del", "-  return /^\\d{5}-?\\d{3}$/.test(value);"],
      ["add", "+  const digits = value.replace(/\\D/g, \"\");"],
      ["add", "+  return digits.length === 8 ? null : \"Informe um CEP com 8 dígitos.\";"],
      ["ctx", "}"],
    ],
  },
  tests: {
    title: "src/checkout/checkout.test.ts",
    lines: [
      ["ctx", "it(\"valida CEP\", () => {"],
      ["add", "+  expect(validatePostalCode(\"01310-000\")).toBeNull();"],
      ["add", "+  expect(validatePostalCode(\"0131\")).toContain(\"8 dígitos\");"],
      ["ctx", "});"],
      ["add", "+it(\"mantém foco no erro\", async () => { /* … */ });"],
    ],
  },
};

function toast(message) {
  const node = document.querySelector("#toast");
  node.textContent = message;
  node.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { node.hidden = true; }, 3200);
}

function setRoute(route) {
  const next = routes.includes(route) ? route : "overview";
  for (const item of routes) {
    document.querySelector(`#view-${item}`)?.classList.toggle("is-active", item === next);
  }
  for (const button of document.querySelectorAll("[data-route]")) {
    const active = button.dataset.route === next;
    if (button.classList.contains("nav-item") || button.closest(".segmented")) {
      button.classList.toggle("is-active", active);
      if (active) button.setAttribute("aria-current", "page");
      else button.removeAttribute("aria-current");
    }
  }
  if (location.hash !== `#/${next}`) history.replaceState(null, "", `#/${next}`);
  document.title = `${next[0].toUpperCase()}${next.slice(1)} · Harness — Protótipo final`;
  window.scrollTo({ top: 0 });
}

function selectWorkspace(key) {
  const ws = workspaces[key];
  if (!ws) return;
  for (const node of document.querySelectorAll("[data-ws-title]")) node.textContent = ws.title;
  for (const node of document.querySelectorAll("[data-ws-branch]")) node.textContent = ws.branch;
  for (const node of document.querySelectorAll("[data-crumb-project]")) node.textContent = ws.project;
  const modelLabel = document.querySelector("[data-model-label]");
  if (modelLabel) modelLabel.textContent = ws.model;
  modelIndex = Math.max(0, models.indexOf(ws.model));
  for (const button of document.querySelectorAll("[data-workspace]")) {
    button.classList.toggle("is-active", button.dataset.workspace === key);
  }
}

function renderDiff(key) {
  const diff = diffs[key];
  if (!diff) return;
  document.querySelector("#diff-title").textContent = diff.title;
  const lineNo = (start, index) => {
    let before = start;
    for (let i = 0; i < index; i++) if (diff.lines[i][0] !== "add") before++;
    return diff.lines[index][0] === "add" ? "" : before + 1;
  };
  const oldStart = 38;
  const newStart = 38;
  let oldNo = oldStart;
  let newNo = newStart;
  document.querySelector("#diff-body").innerHTML = diff.lines.map(([kind, rawText]) => {
    const left = kind === "add" ? "" : oldNo++;
    const right = kind === "del" ? "" : newNo++;
    const sign = kind === "add" ? "+" : kind === "del" ? "−" : " ";
    const text = kind === "ctx" ? rawText : rawText.replace(/^[-+]\s?/, "");
    void lineNo;
    return `<div class="diff-line ${kind}"><span class="no">${left}</span><span class="no">${right}</span><span><span class="sign">${sign}</span><code>${escapeHtml(text)}</code></span></div>`;
  }).join("");
  for (const button of document.querySelectorAll("[data-file]")) button.classList.toggle("is-active", button.dataset.file === key);
}

function appendMessage(role, text) {
  const lane = document.querySelector("#chat-lane");
  const article = document.createElement("article");
  article.className = `message ${role}`;
  const head = document.createElement("div");
  head.className = "message-head";
  const avatar = document.createElement("span");
  avatar.className = `avatar small ${role === "assistant" ? "accent" : ""}`;
  if (role === "assistant") avatar.innerHTML = '<svg class="icon"><use href="#i-spark"/></svg>';
  else avatar.textContent = "J";
  head.append(avatar, Object.assign(document.createElement("span"), { textContent: role === "assistant" ? "OpenCode" : "Você" }), Object.assign(document.createElement("time"), { textContent: "agora" }));
  article.append(head);
  const body = document.createElement(role === "user" ? "div" : "div");
  body.className = role === "user" ? "bubble" : "message-body";
  body.textContent = text;
  article.append(body);
  lane.append(article);
  document.querySelector("#thread-scroll")?.scrollTo({ top: 999999, behavior: "smooth" });
  return article;
}

function openModal(id) {
  const modal = document.querySelector(id);
  if (!modal) return;
  modal.hidden = false;
  const input = modal.querySelector("input, textarea, select");
  setTimeout(() => input?.focus(), 30);
}
function closeModal(modal) {
  if (typeof modal === "string") modal = document.querySelector(modal);
  if (modal) modal.hidden = true;
}

document.addEventListener("click", event => {
  const routeButton = event.target.closest("[data-route]");
  if (routeButton) {
    const ws = routeButton.dataset.workspaceLink;
    if (ws) selectWorkspace(ws);
    setRoute(routeButton.dataset.route);
    closeModal("#palette");
    return;
  }
  const workspaceButton = event.target.closest("[data-workspace]");
  if (workspaceButton) {
    selectWorkspace(workspaceButton.dataset.workspace);
    toast(`Workspace “${workspaces[workspaceButton.dataset.workspace]?.title}” selecionado`);
    return;
  }
  const toastButton = event.target.closest("[data-toast]");
  if (toastButton && !toastButton.dataset.route) toast(toastButton.dataset.toast);
  const insTab = event.target.closest("[data-tab]");
  if (insTab) {
    for (const button of document.querySelectorAll("[data-tab]")) button.classList.toggle("is-active", button === insTab);
    for (const panel of document.querySelectorAll("[data-panel]")) panel.classList.toggle("is-active", panel.dataset.panel === insTab.dataset.tab);
  }
  if (event.target.closest("[data-approve]")) {
    const card = document.querySelector("#approval-card");
    const choice = event.target.closest("[data-approve]").dataset.approve;
    const result = card.querySelector(".approval-result");
    result.hidden = false;
    result.textContent = choice === "reject" ? "Recusado — o agente foi avisado." : choice === "always" ? "Aprovado sempre para este padrão neste projeto." : "Aprovado uma vez — executando no workspace.";
    for (const button of card.querySelectorAll("[data-approve]")) button.disabled = true;
    toast(result.textContent);
  }
});

document.querySelectorAll("[data-workspace]").forEach(button => {
  button.addEventListener("click", () => selectWorkspace(button.dataset.workspace));
});

for (const id of ["open-new", "open-new-2", "open-new-3"]) {
  document.querySelector(`#${id}`)?.addEventListener("click", () => openModal("#new-modal"));
}
document.querySelector("#open-palette")?.addEventListener("click", () => openModal("#palette"));
document.querySelector("#close-new")?.addEventListener("click", () => closeModal("#new-modal"));
document.querySelector("#cancel-new")?.addEventListener("click", () => closeModal("#new-modal"));
for (const backdrop of document.querySelectorAll(".modal-backdrop")) {
  backdrop.addEventListener("click", event => { if (event.target === backdrop) backdrop.hidden = true; });
}
const normalizeSearch = value => value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
const searchSynonyms = { revisao: "revisar", provedores: "provider", pull: "pr", delegacao: "thread" };
document.querySelector("#palette-search")?.addEventListener("input", event => {
  const query = normalizeSearch(event.target.value.trim());
  const expanded = searchSynonyms[query] ?? query;
  for (const button of document.querySelectorAll("[data-palette-route], [data-palette-new]")) {
    const text = normalizeSearch(button.textContent);
    button.hidden = Boolean(query) && !text.includes(query) && !text.includes(expanded);
  }
});
for (const button of document.querySelectorAll("[data-palette-route]")) {
  button.addEventListener("click", () => {
    closeModal("#palette");
    setRoute(button.dataset.paletteRoute);
  });
}
document.querySelectorAll("[data-palette-new]").forEach(button => button.addEventListener("click", () => { closeModal("#palette"); openModal("#new-modal"); }));

document.querySelector("#commit-pr")?.addEventListener("click", () => { setRoute("diff"); toast("Diff pronto para revisão — nenhum push real neste protótipo."); });
document.querySelector("#open-pr-from-diff")?.addEventListener("click", () => { setRoute("prs"); toast("PR simulado criado a partir do diff."); });
document.querySelector("#save-providers")?.addEventListener("click", () => toast("Configuração de providers salva (simulado)."));
document.querySelector("#refresh-prs")?.addEventListener("click", () => toast("Checks atualizados (simulado)."));

document.querySelector("#model-picker")?.addEventListener("click", () => {
  modelIndex = (modelIndex + 1) % models.length;
  const label = document.querySelector("[data-model-label]");
  if (label) label.textContent = models[modelIndex];
  toast(`Modelo da thread: ${models[modelIndex]}`);
});

document.querySelector("#thread-composer")?.addEventListener("submit", event => {
  event.preventDefault();
  const prompt = document.querySelector("#prompt");
  const text = prompt.value.trim();
  if (!text) return;
  appendMessage("user", text);
  prompt.value = "";
  setTimeout(() => appendMessage("assistant", `Recebi: “${text}”. No protótipo final esta resposta viria do runner OpenCode com streaming e ferramentas.`), 650);
});
document.querySelector("#prompt")?.addEventListener("keydown", event => {
  if (event.key === "Enter" && !event.shiftKey) {
    event.preventDefault();
    document.querySelector("#thread-composer")?.requestSubmit();
  }
});

document.querySelector("#split-form")?.addEventListener("submit", event => {
  event.preventDefault();
  const input = document.querySelector("#split-prompt");
  const text = input.value.trim();
  if (!text) return;
  const box = document.querySelector(".mini-thread");
  const node = document.createElement("div");
  node.className = "mini-msg user";
  node.textContent = text;
  box.append(node);
  input.value = "";
  setTimeout(() => {
    const reply = document.createElement("div");
    reply.className = "mini-msg assistant";
    reply.innerHTML = `<b>OpenCode</b><p>Mensagem recebida no split: “${escapeHtml(text)}”.</p>`;
    box.append(reply);
    box.scrollTop = box.scrollHeight;
  }, 500);
});

document.querySelector("#terminal-form")?.addEventListener("submit", event => {
  event.preventDefault();
  const input = document.querySelector("#terminal-command");
  const command = input.value.trim();
  if (!command) return;
  const output = document.querySelector("#terminal-output");
  const line = document.createElement("p");
  line.innerHTML = `<span class="term-dim">$</span> ${escapeHtml(command)}`;
  output.append(line);
  const result = document.createElement("p");
  if (/test/i.test(command)) result.textContent = "✓ 27 testes passaram · 1.2s";
  else if (/status/i.test(command)) result.textContent = "## fix/checkout-a11y · 3 arquivos modificados";
  else if (/dev/i.test(command)) result.textContent = "▲ Ready in 731ms · http://localhost:5173";
  else result.textContent = `Comando simulado executado no workspace.`;
  result.className = /test|Ready|modificados/.test(result.textContent) ? "term-ok" : "";
  output.append(result);
  input.value = "";
  output.scrollTop = output.scrollHeight;
});

document.querySelector("#browser-form")?.addEventListener("submit", event => {
  event.preventDefault();
  const url = document.querySelector("#browser-url").value.trim();
  const page = document.querySelector("#browser-page");
  const title = document.querySelector("#browser-title");
  if (/cart|pagamento|pay/i.test(url)) title.textContent = "Revisar pagamento";
  else if (/docs/i.test(url)) title.textContent = "Documentação do checkout";
  else title.textContent = "Endereço de entrega";
  page.style.opacity = ".35";
  setTimeout(() => { page.style.opacity = "1"; }, 220);
  toast(`Preview recarregada: ${url || "localhost:5173/checkout"}`);
});

const designToggle = document.querySelector("#design-mode");
designToggle?.addEventListener("click", () => {
  const enabled = designToggle.getAttribute("aria-pressed") !== "true";
  designToggle.setAttribute("aria-pressed", String(enabled));
  document.querySelector("#browser-page")?.classList.toggle("design-mode", enabled);
  if (!enabled) document.querySelectorAll(".fake-field.is-selected").forEach(field => field.classList.remove("is-selected"));
  toast(enabled ? "Design mode ativo — clique em um elemento da prévia" : "Design mode desativado");
});
for (const field of document.querySelectorAll(".browser-page .fake-field")) {
  field.addEventListener("click", () => {
    if (document.querySelector("#browser-page")?.classList.contains("design-mode") !== true) return;
    for (const item of document.querySelectorAll(".fake-field.is-selected")) item.classList.remove("is-selected");
    field.classList.add("is-selected");
    const selector = field.dataset.selector ?? "elemento";
    navigator.clipboard?.writeText(selector).catch(() => {});
    toast(`Elemento selecionado: ${selector}`);
  });
}

document.querySelectorAll("[data-file]").forEach(button => button.addEventListener("click", () => renderDiff(button.dataset.file)));
document.querySelector("#comment-form")?.addEventListener("submit", event => {
  event.preventDefault();
  const input = document.querySelector("#review-comment");
  const text = input.value.trim();
  if (!text) return;
  const node = document.createElement("p");
  node.innerHTML = `<b>Você</b> ${escapeHtml(text)} <small>agora</small>`;
  document.querySelector("#review-comments").prepend(node);
  input.value = "";
  toast("Comentário enviado para a thread.");
});

document.querySelectorAll("#pr-filters button").forEach(button => {
  button.addEventListener("click", () => {
    for (const item of document.querySelectorAll("#pr-filters button")) item.classList.toggle("is-active", item === button);
    const filter = button.dataset.filter;
    for (const card of document.querySelectorAll("#pr-list .pr-card")) {
      card.hidden = filter !== "all" && card.dataset.state !== filter;
    }
  });
});

function phoneDecision(ok) {
  const result = document.querySelector("#phone-result");
  result.hidden = false;
  result.textContent = ok ? "Aprovado pelo celular — o agente continua no pod." : "Recusado pelo celular — o agente foi avisado.";
  document.querySelector("#phone-approve").disabled = true;
  document.querySelector("#phone-reject").disabled = true;
  toast(result.textContent);
}
document.querySelector("#phone-approve")?.addEventListener("click", () => phoneDecision(true));
document.querySelector("#phone-reject")?.addEventListener("click", () => phoneDecision(false));

document.querySelector("#new-form")?.addEventListener("submit", event => {
  event.preventDefault();
  const titleInput = document.querySelector("#new-title-input");
  const title = titleInput.value.trim();
  if (!title) return;
  const key = `ws-${Date.now()}`;
  workspaces[key] = { project: document.querySelector("#new-project").value, title, branch: `harness/${key.slice(-6)}`, model: document.querySelector("#new-model").value };
  const list = document.querySelector("#workspace-list");
  const button = document.createElement("button");
  button.className = "workspace";
  button.type = "button";
  button.dataset.workspace = key;
  button.innerHTML = `<span class="ws-copy"><strong></strong><small></small></span><span class="dot live"></span>`;
  button.querySelector("strong").textContent = title;
  button.querySelector("small").textContent = workspaces[key].branch;
  button.addEventListener("click", () => selectWorkspace(key));
  list.prepend(button);
  selectWorkspace(key);
  closeModal("#new-modal");
  titleInput.value = "";
  setRoute("thread");
  appendMessage("assistant", `Workspace “${title}” criado. Em produção, um pod isolado nasceria aqui com PVC, branch e conversa próprios.`);
  toast("Nova thread criada (simulado).");
});

document.addEventListener("keydown", event => {
  if (event.key === "Escape") {
    document.querySelectorAll(".modal-backdrop").forEach(modal => { modal.hidden = true; });
    return;
  }
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
    event.preventDefault();
    openModal("#palette");
    return;
  }
  if ((event.metaKey || event.ctrlKey) && routeKeys[event.code]) {
    event.preventDefault();
    setRoute(routeKeys[event.code]);
    return;
  }
  const tag = event.target?.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
  if (event.key.toLowerCase() === "n" && !event.metaKey && !event.ctrlKey && !event.altKey) {
    event.preventDefault();
    openModal("#new-modal");
  }
});

window.addEventListener("hashchange", () => setRoute(location.hash.replace("#/", "")));
renderDiff("form");
selectWorkspace("checkout");
setRoute(location.hash.replace("#/", "") || "overview");
