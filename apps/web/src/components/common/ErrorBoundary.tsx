import { Component, type ErrorInfo, type ReactNode } from 'react';

interface ErrorBoundaryProps {
  children: ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = {
    hasError: false,
    message: '',
  };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      message: error.message,
    };
  }

  override componentDidCatch(_error: Error, _info: ErrorInfo): void {
    // Error boundary isolates console rendering failures without crashing the page
  }

  override render(): ReactNode {
    if (this.state.hasError) {
      return (
        <div className="m-6 rounded-lg border border-rose-500/40 bg-rose-950/30 p-6 text-rose-200">
          <h2 className="text-base font-semibold">Console Rendering Error</h2>
          <p className="mt-2 text-sm text-rose-300">{this.state.message}</p>
        </div>
      );
    }

    return this.props.children;
  }
}
