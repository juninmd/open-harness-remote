import type { RoutinePriority } from "./routines";

export type RoutineTemplate = {
  slug: string;
  name: string;
  description: string;
  category: string;
  scheduleCron: string;
  prompt: string;
  openPr: boolean;
  priority: RoutinePriority;
};

/** Built-in maintenance recipes; users copy one into the routine form and edit before saving. */
export const ROUTINE_TEMPLATES: readonly RoutineTemplate[] = [
  {
    slug: "dead-code-cleanup",
    name: "Limpeza de código morto",
    description: "Encontra exports, arquivos e trechos sem uso, remove o que for seguro e mantém a suíte verde.",
    category: "Manutenção",
    scheduleCron: "0 8 * * 1",
    prompt: [
      "Faça uma varredura no repositório em busca de código morto: exports sem importadores, arquivos órfãos, funções duplicadas e trechos comentados.",
      "Confirme cada candidato com busca no repositório e com a suíte de testes antes de remover; não delete APIs públicas nem código usado por configuração dinâmica.",
      "Aplique remoções pequenas e seguras, rode os checks do projeto e resuma o que foi removido, o que ficou e o motivo.",
    ].join("\n"),
    openPr: true,
    priority: "low",
  },
  {
    slug: "flaky-test-triage",
    name: "Triagem de testes instáveis",
    description: "Usa resultados recentes de CI para achar testes intermitentes, reproduzir a causa raiz e estabilizá-los.",
    category: "Qualidade",
    scheduleCron: "0 9 * * 1-5",
    prompt: [
      "Analise os resultados recentes de CI do repositório e identifique testes que falham de forma intermitente ou em retentativas.",
      "Para cada teste instável candidato, tente reproduzir localmente mais de uma vez, encontre a causa raiz (tempo, ordem, aleatoriedade, rede ou estado compartilhado) e proponha a menor correção determinística.",
      "Evite aumentar timeouts ou marcar testes como skip sem justificativa; adicione um teste de regressão para o sintoma quando possível e mostre as execuções antes e depois.",
    ].join("\n"),
    openPr: true,
    priority: "high",
  },
  {
    slug: "stale-docs-refresh",
    name: "Atualizar documentação desatualizada",
    description: "Compara README, guias e comandos documentados com o código atual e corrige divergências.",
    category: "Documentação",
    scheduleCron: "0 10 * * 3",
    prompt: [
      "Revise README, guias e documentação de operação do repositório contra o código atual.",
      "Verifique comandos, variáveis de ambiente, rotas, caminhos de arquivos e exemplos de configuração; corrija apenas o que estiver comprovadamente desatualizado.",
      "Rode validações de documentação e build quando existirem, liste as correções feitas e sinalize lacunas que dependem de decisão humana.",
    ].join("\n"),
    openPr: true,
    priority: "medium",
  },
  {
    slug: "dependency-security-hygiene",
    name: "Higiene de dependências e segurança",
    description: "Revisa avisos de dependências, lockfile e configurações sensíveis, aplicando atualizações seguras e testadas.",
    category: "Segurança",
    scheduleCron: "0 7 * * 2",
    prompt: [
      "Revise as dependências do projeto e os avisos de segurança disponíveis, consultando lockfile, versões declaradas e changelogs oficiais das versões candidatas.",
      "Aplique apenas atualizações compatíveis e mantenha o gerenciador de pacotes do repositório; se houver uma mudança incompatível, documente o impacto em vez de forçar a migração.",
      "Verifique também segredos commitados, permissões excessivas em workflows e configurações inseguras óbvias; rode a suíte completa e resuma cada mudança com risco e validação.",
    ].join("\n"),
    openPr: true,
    priority: "medium",
  },
  {
    slug: "accessibility-regression-sweep",
    name: "Varredura de acessibilidade",
    description: "Audita telas principais com teclado, contraste e leitores de tela e corrige regressões acessíveis.",
    category: "UX",
    scheduleCron: "0 14 * * 5",
    prompt: [
      "Faça uma varredura de acessibilidade nas telas principais do projeto, cobrindo navegação por teclado, foco visível, rótulos de formulário, contraste e textos alternativos.",
      "Corrija problemas objetivos com mudanças pequenas e preserve o layout responsivo em telas estreitas; valide com as ferramentas de auditoria e testes já configurados no repositório.",
      "Liste os problemas encontrados, os que foram corrigidos e os que precisam de decisão de design.",
    ].join("\n"),
    openPr: true,
    priority: "medium",
  },
];
