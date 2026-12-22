import { Button } from "@/components/ui/button";
import { Component, type ErrorInfo, type ReactNode } from "react";
import { page } from "./styles";

interface ErrorBoundaryProps {
  children: ReactNode;
  scope?: string;
}

interface ErrorBoundaryState {
  error: Error | null;
}

/** Isolates unexpected render exceptions so the user can recover without losing the whole session. */
export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  override state: ErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error };
  }

  override componentDidCatch(error: Error, info: ErrorInfo) {
    console.error(`[Diffcheck${this.props.scope ? `:${this.props.scope}` : ""}] Render error:`, error, info.componentStack);
  }

  private reset = () => {
    this.setState({ error: null });
  };

  override render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    const scopeLabel = this.props.scope ? `in ${this.props.scope}` : "";
    return (
      <div className={page} role="alert">
        <div>
          <h2 className="text-base font-semibold text-foreground">Something went wrong {scopeLabel}</h2>
          <p className="mt-1 text-sm leading-relaxed text-muted-foreground wrap-anywhere">
            {error.message || "An unexpected display error occurred."}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" size="sm" onClick={this.reset}>
            Try again
          </Button>
          <Button variant="ghost" size="sm" onClick={() => window.location.reload()}>
            Reload page
          </Button>
        </div>
      </div>
    );
  }
}
