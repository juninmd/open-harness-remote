import { Component, type ErrorInfo, type ReactNode } from "react";

type State = { failed: boolean };

/** Last line of defence: a render error shows a recovery screen instead of a blank page. */
export class ErrorBoundary extends Component<{ children: ReactNode }, State> {
  state: State = { failed: false };

  static getDerivedStateFromError(): State {
    return { failed: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("render failed", error, info.componentStack);
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <main className="fatal-screen" role="alert">
        <h1>Algo deu errado</h1>
        <p className="muted">A tela falhou ao renderizar. Recarregue para continuar — suas sessões continuam rodando.</p>
        <button type="button" className="button" onClick={() => location.reload()}>Recarregar</button>
      </main>
    );
  }
}
