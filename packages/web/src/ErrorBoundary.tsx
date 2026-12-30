import { Component, type ErrorInfo, type ReactNode } from "react";

interface ErrorBoundaryProps {
  /** Human-readable name of the section (e.g. "Canvas", "Assistant", "Workspace"). */
  label?: string;
  /** Compact inline layout for side panels and sub-views. */
  compact?: boolean;
  /** Optional callback invoked when the user clicks "Try again". */
  onReset?: () => void;
  children: ReactNode;
}

interface ErrorBoundaryState {
  error: Error | null;
  copied: boolean;
}

/**
 * Catches rendering and lifecycle errors inside a subtree so a single faulty
 * panel never white-screens the entire Ezzo Low workspace.
 */
export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  override state: ErrorBoundaryState = { error: null, copied: false };

  static getDerivedStateFromError(error: Error): Partial<ErrorBoundaryState> {
    return { error, copied: false };
  }

  override componentDidCatch(error: Error, info: ErrorInfo) {
    console.error(`[ErrorBoundary:${this.props.label ?? "App"}]`, error, info.componentStack);
  }

  private handleReset = () => {
    this.setState({ error: null, copied: false });
    this.props.onReset?.();
  };

  private handleCopy = () => {
    const err = this.state.error;
    if (!err) return;
    const text = `${this.props.label ?? "App"} error: ${err.message}\n${err.stack ?? ""}`.trim();
    void navigator.clipboard?.writeText(text).then(
      () => this.setState({ copied: true }),
      () => {},
    );
  };

  override render() {
    const { error, copied } = this.state;
    if (!error) return this.props.children;
    const label = this.props.label ?? "This view";
    return (
      <div
        className={this.props.compact ? "err-boundary compact" : "err-boundary"}
        role="alert"
        aria-live="assertive"
      >
        <div className="err-boundary-card">
          <h3>{label} ran into an unexpected error</h3>
          <p className="sub">
            Your stack data is safe. You can reload just this panel without losing the rest of the
            workspace.
          </p>
          <pre className="err-boundary-msg">{error.message || String(error)}</pre>
          <div className="err-boundary-actions">
            <button type="button" className="primary" onClick={this.handleReset}>
              Reload {this.props.label ? this.props.label.toLowerCase() : "view"}
            </button>
            <button type="button" onClick={this.handleCopy}>
              {copied ? "Copied diagnostic" : "Copy error"}
            </button>
          </div>
        </div>
      </div>
    );
  }
}
