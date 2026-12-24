import { Icon } from "../../app/Icon";
import type { ArtifactSummary } from "../../../shared/artifacts";
import { ArtifactCard } from "./artifact/ArtifactCard";
import { ArtifactViewer } from "./artifact/ArtifactViewer";
import { artifactCardFromSummary } from "./artifact/artifactKinds";
import type { ArtifactDetailResponse } from "./useSessionArtifacts";

export function ArtifactPane({
  sessionId,
  hidden = false,
  artifacts,
  loading,
  error,
  selectedSlug,
  detail,
  detailLoading,
  detailError,
  onSelectArtifact,
  onSelectVersion,
  onRefresh,
  onClose,
}: {
  sessionId: string;
  hidden?: boolean;
  artifacts: ArtifactSummary[];
  loading: boolean;
  error: string;
  selectedSlug: string;
  detail: ArtifactDetailResponse | null;
  detailLoading: boolean;
  detailError: string;
  onSelectArtifact: (slug: string) => void;
  onSelectVersion: (version: number) => void;
  onRefresh?: () => void;
  onClose?: () => void;
}) {
  const selected = artifacts.find(item => item.slug === selectedSlug) ?? artifacts[0];
  return (
    <section id="artifact-pane" className="artifact-pane" aria-label="Artefatos da sessão (Artifacts)" hidden={hidden}>
      <header className="artifact-pane-head">
        <div className="artifact-pane-heading">
          <span className="artifact-pane-icon" aria-hidden="true"><Icon name="sparkles" /></span>
          <div>
            <h2>Artefatos</h2>
            <p>{artifacts.length ? `${artifacts.length} ${artifacts.length === 1 ? "publicado" : "publicados"} pelo agente` : "Publicados pelo agente"}</p>
          </div>
        </div>
        <div className="artifact-pane-actions">
          {onRefresh && (
            <button
              id="artifact-refresh"
              type="button"
              className="icon-button"
              aria-label="Atualizar artefatos"
              title="Atualizar artefatos"
              disabled={loading}
              onClick={() => onRefresh()}
            >
              <Icon name="refresh-cw" className={loading ? "icon spin" : "icon"} />
            </button>
          )}
          {onClose && (
            <button id="artifact-close" type="button" className="icon-button" aria-label="Fechar painel de artefatos" title="Fechar" onClick={() => onClose()}>
              <Icon name="x" />
            </button>
          )}
        </div>
      </header>

      {artifacts.length > 1 && (
        <nav id="artifact-list" className="artifact-list" aria-label="Selecionar artefato">
          {artifacts.map(item => (
            <ArtifactCard
              key={item.slug}
              artifact={artifactCardFromSummary(item)}
              compact
              active={item.slug === selectedSlug}
              onOpen={onSelectArtifact}
            />
          ))}
        </nav>
      )}

      {error && <p id="artifact-error" className="artifact-inline-error" role="alert">{error}</p>}
      {loading && !artifacts.length && <p id="artifact-status" className="artifact-state" role="status">Carregando artefatos…</p>}
      {!loading && !error && !artifacts.length && (
        <div id="artifact-empty" className="artifact-empty">
          <span className="artifact-empty-icon" aria-hidden="true"><Icon name="sparkles" /></span>
          <h3>Nenhum artefato ainda</h3>
          <p>Peça ao agente para publicar um artefato com a ferramenta <code>publish_artifact</code>; ele aparece aqui com prévia isolada e histórico de versões.</p>
        </div>
      )}
      {detailError && <p id="artifact-detail-error" className="artifact-inline-error" role="alert">{detailError}</p>}
      {selected && detailLoading && !detail && <p id="artifact-status" className="artifact-state" role="status">Carregando versão do artefato…</p>}
      {selected && detail && (
        <ArtifactViewer sessionId={sessionId} artifact={detail.artifact ?? selected} detail={detail} onVersionChange={onSelectVersion} />
      )}
      {selected && !detail && !detailLoading && !detailError && !error && (
        <p id="artifact-status" className="artifact-state" role="status">Selecione um artefato para visualizar.</p>
      )}
    </section>
  );
}
