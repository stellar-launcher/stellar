import { Component, type ReactNode } from "react";
import { EmptyState } from "@/components/ui/Controls";
import { AlertTriangle } from "@/components/icons";

/** Keeps the rest of Stellar working when one page can't be drawn; `at` is the page, so another one starts clean. */
export class ErrorBoundary extends Component<{ at: string; children: ReactNode }, { failed: string | null }> {
  state = { failed: null as string | null };

  static getDerivedStateFromError() {
    return { failed: "" };
  }

  componentDidCatch(e: Error) {
    console.error("A page couldn't be drawn", e);
    this.setState({ failed: this.props.at });
  }

  componentDidUpdate(last: { at: string }) {
    if (this.state.failed !== null && last.at !== this.props.at) this.setState({ failed: null });
  }

  render() {
    if (this.state.failed === null) return this.props.children;
    return (
      <div className="page">
        <EmptyState
          icon={<AlertTriangle size={26} />}
          title="This page couldn't be shown"
          action={
            <button className="btn btn--primary" onClick={() => this.setState({ failed: null })}>
              Try again
            </button>
          }
        >
          Everything else still works and nothing of yours was changed
        </EmptyState>
      </div>
    );
  }
}
